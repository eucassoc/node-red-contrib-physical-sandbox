/**
 * The "ps account" config node: the PS.com account of this Node-RED, chosen in the settings of
 * `ps play` and `ps in`. Its settings sign in (a code entered in the PS.com app) and sign out.
 *
 * There is one sign-in per Node-RED: the token is kept in `<userDir>/physical-sandbox/ps-com-token.json`
 * (pscom-client.ts tokenFileIn) and the hub's client uses it for every PS.com call (the pane's saves,
 * `ps play`'s PS.com records, the agent). Two `ps account` nodes show the same account; the node
 * itself holds nothing.
 */
import type { Node, NodeAPI, NodeDef } from 'node-red';

export default function psAccountNode(RED: NodeAPI): void {
  function PsAccount(this: Node, config: NodeDef): void {
    RED.nodes.createNode(this, config);
  }
  RED.nodes.registerType('ps account', PsAccount);
}
