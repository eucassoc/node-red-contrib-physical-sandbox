/**
 * The "ps in" node: takes MQTT messages into the pane.
 *
 * A payload without `at` is given the time the node took it (the hub's clock, in ms), on a copy of
 * the message, which is also what goes on to the output; one with `at` keeps its own.
 *
 * Each `ps/<site>/<id>/<kind>` message (its payload an object, JSON text or a Buffer, as `mqtt in`
 * gives it by its Output setting) goes to the plugin's hub as a live (`mqtt`) message, with the
 * broker's `retain` flag, and on to the node's output unchanged. Anything else is dropped, never
 * thrown, and the status turns yellow. The status also says why the pane did not show a message
 * (another site's, nothing to move, no robot of that name in the
 * pane, a play writing over it: hub.take), and goes blank again with the next one it shows. With a site set, other sites' messages are dropped;
 * a site that is not a site name takes nothing and says so in red. Without the plugin the
 * messages still go on to the output (the status says the plugin is missing).
 *
 * What the hand does in a pane goes out of the first output too, in the same form as MQTT's
 * messages, with `from: 'pane'`: a robot driven to a floor click says `ps/<site>/<name>/state`
 * `{at, type: 'mover', position, yaw}` ten times a second, then `ps/<site>/<name>/event`
 * `{at, event: 'arrived'}`; one put somewhere or turned by hand says one state. It is in the hub
 * already (`from: 'hand'`); sent on to a broker and back through `mqtt in`, it is known as its
 * echo and not kept twice.
 *
 * The second output sends the hub's collision events (`ps/<site>/<name>/event` with
 * `{at, event: 'hit' | 'clear', with}`, and `stopped: true` on the robot a stop held), only its own site's when a site is set. Every `ps in`
 * sends them: two nodes send each event twice.
 *
 * The node works on the scene of its flow tab (hub.joinFlow, 2026-12-08): its states are given to
 * the hub with that tab, and the hub takes them only while that tab's scene is the one shown (or
 * shows it, when the tab was quiet for 5 s). They go on to the output either way. The hand's
 * messages and the hits are the shown scene's: the node sends them on only while its tab is shown.
 */
import type { Node, NodeAPI, NodeDef } from 'node-red';
import { validMessage, type Hub, type Taken } from '../plugin/hub.js';
import { isTopicName, parseTopic } from '../pscom/state.js';

interface PsInDef extends NodeDef {
  site?: string;
  /** What to do when a robot this node brings in hits another (off, notify, stopRobot, stopAll); none (0.5.2): the hub's kept one. */
  collision?: string;
}

/** The payload as an object (as it is, or read from JSON text or a Buffer), or null. */
function payloadObject(payload: unknown): Record<string, unknown> | null {
  let value = payload;
  if (Buffer.isBuffer(value)) value = value.toString('utf8');
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * The message with `at` (ms) given to a payload that has none: a copy whose payload is the object
 * read, `at` added. A payload with an `at` (a number or not) is left as it came.
 */
export function withTime(msg: any, nowMs: number): any {
  const payload = payloadObject(msg?.payload);
  if (!payload || payload.at !== undefined) return msg;
  return { ...msg, payload: { ...payload, at: nowMs } };
}

export default function psInNode(RED: NodeAPI): void {
  const hubOf = (): Hub | undefined => (RED as any).plugins?.get?.('physical-sandbox')?.hub;

  function PsIn(this: Node, config: PsInDef): void {
    RED.nodes.createNode(this, config);
    const node = this;
    const site = typeof config.site === 'string' ? config.site.trim() : '';
    const badSite = site !== '' && !isTopicName(site);
    /** What the status says now: cleared only when it said something. */
    let saying = '';
    function say(text: string): void {
      if (text === saying) return;
      saying = text;
      node.status(text ? { fill: 'yellow', shape: 'ring', text } : {});
    }
    /** The hub's answer on the status: nothing when the pane shows it, else why not. */
    function showTaken(taken: Taken): void {
      if (taken.ok) {
        const w = taken.warning;
        say(w ? RED._(w.reason === 'no-device' ? 'ps-in.status.noDevice' : 'ps-in.status.overridden', { name: w.name }) : '');
        return;
      }
      const key = { 'other-site': 'otherSite', nothing: 'nothing', held: 'held', invalid: 'unreadable' }[taken.reason];
      say(RED._(`ps-in.status.${key}`, { site: taken.site ?? '', pane: taken.paneSite ?? '', name: taken.name ?? '' }));
    }
    if (badSite) node.status({ fill: 'red', shape: 'ring', text: RED._('ps-in.status.badSite') });

    // The scene of this node's flow tab (an older hub has one scene for all)
    const flow = badSite ? undefined : hubOf()?.joinFlow?.((node as any).z, node.id);
    /** Whether the scene shown is this node's (what the hand does and the hits are the shown scene's). */
    const shown = (): boolean => {
      const now = hubOf()?.shownFlow?.();
      return !flow?.id || now === undefined || now === null || now === flow.id;
    };

    // The hub's hits and clears on the second output, until the node is closed
    const stopHearing = badSite ? undefined : hubOf()?.onEvent?.((event) => {
      if (!shown()) return;
      if (site && parseTopic(event.topic)?.site !== site) return;
      node.send([null, { topic: event.topic, payload: { ...event.payload } }]);
    });
    // What the hand does in a pane (a robot driven to a floor click, put somewhere, turned) on the
    // first output, as MQTT's messages come out of it, marked `from: 'pane'`
    const stopHand = badSite ? undefined : hubOf()?.onHand?.((message) => {
      if (!shown()) return;
      if (site && parseTopic(message.topic)?.site !== site) return;
      node.send([{ topic: message.topic, payload: { ...message.payload }, from: 'pane' }, null]);
    });
    // What to do when a robot this node brings in hits another: 止める holds it where it hit (its
    // later states are kept, not shown) until one would not hit, a `release` message, or a deploy
    const collision = badSite ? undefined : hubOf()?.useCollisionMode?.(node.id, config.collision, 'live');
    node.on('close', () => { stopHearing?.(); stopHand?.(); collision?.release(); flow?.leave(); });

    node.on('input', (given: any, send: (m: any) => void, done: (err?: Error) => void) => {
      // `release`: the robots this node's stops hold go on (the flow stopped the real ones and lets them go)
      if (given?.topic === 'release') {
        hubOf()?.releaseStopsOf?.(node.id);
        done();
        return;
      }
      // A payload without `at` is given the time it came, on a copy (the hub's clock, else this one's)
      const msg = withTime(given, hubOf()?.clock?.now?.() ?? Date.now());
      if (badSite) {
        node.status({ fill: 'red', shape: 'ring', text: RED._('ps-in.status.badSite') });
        done();
        return;
      }
      const message = validMessage(msg);
      if (!message) {
        say(RED._('ps-in.status.unreadable'));
        done();
        return;
      }
      if (site && parseTopic(message.topic)?.site !== site) {
        done();
        return;
      }
      const hub = hubOf();
      if (hub) {
        const given = { topic: msg.topic, payload: msg.payload };
        const opts = { retained: msg.retain === true, source: node.id, ...(flow?.id ? { flow: flow.id } : {}) };
        // Why the pane did or did not show it, on the status (an older hub only says true or false)
        if (typeof hub.take === 'function') showTaken(hub.take(given, 'mqtt', opts));
        else hub.push(given, 'mqtt', opts);
      } else node.status({ fill: 'red', shape: 'ring', text: RED._('ps-in.status.notLoaded') });
      send(msg);
      done();
    });
  }
  RED.nodes.registerType('ps in', PsIn);
}
