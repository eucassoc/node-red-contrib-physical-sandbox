/**
 * The "ps in" node: takes MQTT messages into the pane.
 *
 * Each `ps/<site>/<id>/<kind>` message (its payload an object, JSON text or a Buffer, as `mqtt in`
 * gives it by its Output setting) goes to the plugin's hub as a live (`mqtt`) message, with the
 * broker's `retain` flag, and on to the node's output unchanged. Anything else is dropped, never
 * thrown, and the status turns yellow. The status also says why the pane did not show a message
 * (another site's, older than the robot's last state, nothing to move, no robot of that name in the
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
 */
import type { Node, NodeAPI, NodeDef } from 'node-red';
import { validMessage, type Hub, type Taken } from '../plugin/hub.js';
import { isTopicName, parseTopic } from '../pscom/state.js';

interface PsInDef extends NodeDef { site?: string }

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
      const key = { 'other-site': 'otherSite', older: 'older', nothing: 'nothing', held: 'held', invalid: 'unreadable' }[taken.reason];
      say(RED._(`ps-in.status.${key}`, { site: taken.site ?? '', pane: taken.paneSite ?? '', name: taken.name ?? '' }));
    }
    if (badSite) node.status({ fill: 'red', shape: 'ring', text: RED._('ps-in.status.badSite') });

    // The hub's hits and clears on the second output, until the node is closed
    const stopHearing = badSite ? undefined : hubOf()?.onEvent?.((event) => {
      if (site && parseTopic(event.topic)?.site !== site) return;
      node.send([null, { topic: event.topic, payload: { ...event.payload } }]);
    });
    // What the hand does in a pane (a robot driven to a floor click, put somewhere, turned) on the
    // first output, as MQTT's messages come out of it, marked `from: 'pane'`
    const stopHand = badSite ? undefined : hubOf()?.onHand?.((message) => {
      if (site && parseTopic(message.topic)?.site !== site) return;
      node.send([{ topic: message.topic, payload: { ...message.payload }, from: 'pane' }, null]);
    });
    node.on('close', () => { stopHearing?.(); stopHand?.(); });

    node.on('input', (msg: any, send: (m: any) => void, done: (err?: Error) => void) => {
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
        const opts = { retained: msg.retain === true };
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
