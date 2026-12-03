/**
 * The "ps in" node: takes MQTT messages into the pane.
 *
 * Each `ps/<site>/<id>/<kind>` message (its payload an object, JSON text or a Buffer, as `mqtt in`
 * gives it by its Output setting) goes to the plugin's hub as a live (`mqtt`) message, with the
 * broker's `retain` flag, and on to the node's output unchanged. Anything else is dropped, never
 * thrown: the first one turns the status yellow. With a site set, other sites' messages are dropped;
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
import { validMessage, type Hub } from '../plugin/hub.js';
import { isTopicName, parseTopic } from '../pscom/state.js';

interface PsInDef extends NodeDef { site?: string }

export default function psInNode(RED: NodeAPI): void {
  const hubOf = (): Hub | undefined => (RED as any).plugins?.get?.('physical-sandbox')?.hub;

  function PsIn(this: Node, config: PsInDef): void {
    RED.nodes.createNode(this, config);
    const node = this;
    const site = typeof config.site === 'string' ? config.site.trim() : '';
    const badSite = site !== '' && !isTopicName(site);
    let saidUnreadable = false;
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
        if (!saidUnreadable) {
          saidUnreadable = true;
          node.status({ fill: 'yellow', shape: 'ring', text: RED._('ps-in.status.unreadable') });
        }
        done();
        return;
      }
      if (site && parseTopic(message.topic)?.site !== site) {
        done();
        return;
      }
      const hub = hubOf();
      if (hub) hub.push({ topic: msg.topic, payload: msg.payload }, 'mqtt', { retained: msg.retain === true });
      else node.status({ fill: 'red', shape: 'ring', text: RED._('ps-in.status.notLoaded') });
      send(msg);
      done();
    });
  }
  RED.nodes.registerType('ps in', PsIn);
}
