/**
 * The "ps in" node: what the pane gives out, as Node-RED's `mqtt in` is where a flow begins. It has
 * no input: messages for the pane go into `ps out`.
 *
 * The first output sends, in the same form as MQTT's messages:
 * - what the hand does in a pane, with `from: 'pane'`: a robot driven to a floor click says
 *   `ps/<site>/<name>/state` `{at, type: 'mover', position, yaw}` ten times a second, then
 *   `ps/<site>/<name>/event` `{at, event: 'arrived'}`; one put somewhere or turned by hand says one
 *   state (hub.onHand);
 * - the states of a record the pane plays (opened from its 記録 ▾, `stream/play`, or a `ps out`),
 *   with `from: 'record'` (hub.onPlayed). A held one (its robot stopped on a hit) is not sent.
 * They are in the hub already; sent on to a broker and back through `mqtt in` and `ps out`, they
 * are known as their echoes and not kept twice.
 *
 * The second output sends the hub's collision events (`ps/<site>/<name>/event` with
 * `{at, event: 'hit' | 'clear', with}`, and `stopped: true` on the robot a stop held). Every `ps in`
 * sends them: two nodes send each event twice. What to do on a hit is the pane's one 衝突時.
 *
 * With a site set, only that site's messages are sent; a site that is not a site name sends nothing
 * and says so in red. The node works on the scene of its flow tab (hub.joinFlow, 2026-12-08): what
 * it sends is the shown scene's, so it sends only while its tab is shown.
 */
import type { Node, NodeAPI, NodeDef } from 'node-red';
import type { Hub } from '../plugin/hub.js';
import { isTopicName, parseTopic } from '../pscom/state.js';

interface PsInDef extends NodeDef {
  site?: string;
}

export default function psInNode(RED: NodeAPI): void {
  const hubOf = (): Hub | undefined => (RED as any).plugins?.get?.('physical-sandbox')?.hub;

  function PsIn(this: Node, config: PsInDef): void {
    RED.nodes.createNode(this, config);
    const node = this;
    const site = typeof config.site === 'string' ? config.site.trim() : '';
    const badSite = site !== '' && !isTopicName(site);
    if (badSite) node.status({ fill: 'red', shape: 'ring', text: RED._('ps-in.status.badSite') });
    else if (!hubOf()) node.status({ fill: 'red', shape: 'ring', text: RED._('ps-in.status.notLoaded') });

    // The scene of this node's flow tab (an older hub has one scene for all)
    const flow = badSite ? undefined : hubOf()?.joinFlow?.((node as any).z, node.id);
    /** Whether the scene shown is this node's (what it sends is the shown scene's). */
    const shown = (): boolean => {
      const now = hubOf()?.shownFlow?.();
      return !flow?.id || now === undefined || now === null || now === flow.id;
    };
    /** Whether a message is for this node to send: its tab shown, its site's. */
    const ours = (topic: string): boolean => shown() && (!site || parseTopic(topic)?.site === site);

    // The hub's hits and clears on the second output
    const stopHearing = badSite ? undefined : hubOf()?.onEvent?.((event) => {
      if (!ours(event.topic)) return;
      node.send([null, { topic: event.topic, payload: { ...event.payload } }]);
    });
    // What the hand does in a pane on the first output, marked `from: 'pane'`
    const stopHand = badSite ? undefined : hubOf()?.onHand?.((message) => {
      if (!ours(message.topic)) return;
      node.send([{ topic: message.topic, payload: { ...message.payload }, from: 'pane' }, null]);
    });
    // The states of a record the pane plays on the first output, marked `from: 'record'` (an older hub has no onPlayed)
    const stopPlayed = badSite ? undefined : hubOf()?.onPlayed?.((message) => {
      if (!ours(message.topic)) return;
      node.send([{ topic: message.topic, payload: { ...message.payload }, from: 'record' }, null]);
    });

    node.on('close', () => { stopHearing?.(); stopHand?.(); stopPlayed?.(); flow?.leave(); });
  }
  RED.nodes.registerType('ps in', PsIn);
}
