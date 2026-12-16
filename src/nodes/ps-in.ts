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
 *   with `from: 'record'` (hub.onPlayed). A held one (its robot stopped on a hit) is not sent;
 * - what came into the pane from outside it (2026-12-16: whatever moved a robot in the pane comes
 *   out here): a message a `ps out` brought (a function's, MQTT's) with `from: 'flow'`, and a state
 *   the agent plays with `from: 'agent'` (hub.onCame), their `at` on the hub's clock.
 * They are in the hub already; sent on to a broker and back through `mqtt in` and `ps out`, they
 * are known as their echoes and not kept twice.
 *
 * The second output sends the hub's collision events (`ps/<site>/<name>/event` with
 * `{at, event: 'hit' | 'clear', with}`, and `stopped: true` on the robot a stop held). Every `ps in`
 * sends them: two nodes send each event twice. What to do on a hit is the pane's one 衝突時.
 *
 * Every message is on the site of the scene shown (the pane's site): the node has no site of its
 * own (2026-12-15; a `site` an older flow kept is not read). A flow takes one site's by its topic.
 * The node works on the scene of the pane's tab it names (`tab`, hub.joinTab, 2026-12-15; none named:
 * the leftmost): what it sends is the shown scene's, so it sends only while its tab is shown. Its tab
 * removed, it says so in red and sends nothing.
 */
import type { Node, NodeAPI, NodeDef } from 'node-red';
import type { Hub } from '../plugin/hub.js';

export default function psInNode(RED: NodeAPI): void {
  const hubOf = (): Hub | undefined => (RED as any).plugins?.get?.('physical-sandbox')?.hub;

  function PsIn(this: Node, config: NodeDef): void {
    RED.nodes.createNode(this, config);
    const node = this;
    if (!hubOf()) node.status({ fill: 'red', shape: 'ring', text: RED._('ps-in.status.notLoaded') });

    // The scene of the pane's tab this node names (an older hub has one scene for all)
    const tab = hubOf()?.joinTab?.((config as any).tab, node.id);
    let saidNoTab = false;
    /** Whether the scene shown is this node's (what it sends is the shown scene's); its tab removed, never. */
    const shown = (): boolean => {
      if (!tab) return true;
      const id = tab.id();
      if (id === null) {
        if (!saidNoTab) node.status({ fill: 'red', shape: 'ring', text: RED._('ps-in.status.noTab') });
        saidNoTab = true;
        return false;
      }
      if (saidNoTab) node.status({});
      saidNoTab = false;
      return hubOf()?.shownTab?.() === id;
    };
    // Said at once too (the flag stays down, so the first message it holds back says it again)
    if (tab && tab.id() === null) node.status({ fill: 'red', shape: 'ring', text: RED._('ps-in.status.noTab') });

    // The hub's hits and clears on the second output
    const stopHearing = hubOf()?.onEvent?.((event) => {
      if (!shown()) return;
      node.send([null, { topic: event.topic, payload: { ...event.payload } }]);
    });
    // What the hand does in a pane on the first output, marked `from: 'pane'`
    const stopHand = hubOf()?.onHand?.((message) => {
      if (!shown()) return;
      node.send([{ topic: message.topic, payload: { ...message.payload }, from: 'pane' }, null]);
    });
    // The states of a record the pane plays on the first output, marked `from: 'record'` (an older hub has no onPlayed)
    const stopPlayed = hubOf()?.onPlayed?.((message) => {
      if (!shown()) return;
      node.send([{ topic: message.topic, payload: { ...message.payload }, from: 'record' }, null]);
    });

    // What a ps out or the agent brought into the pane on the first output, marked `from: 'flow'` or `from: 'agent'` (an older hub has no onCame)
    const stopCame = hubOf()?.onCame?.((message) => {
      if (!shown()) return;
      node.send([{ topic: message.topic, payload: { ...message.payload }, from: message.from }, null]);
    });

    node.on('close', () => { stopHearing?.(); stopHand?.(); stopPlayed?.(); stopCame?.(); tab?.leave(); });
  }
  RED.nodes.registerType('ps in', PsIn);
}
