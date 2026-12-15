/**
 * The "ps pane" config node of 0.5.2, kept so that a flow that still has one loads (0.5.3). It does
 * nothing: the pane has no settings node any more (there is one pane, and a settings node looked as
 * if there could be several). What to do on a hit is each ps play node's and the pane's (0.8.0), and the agent's
 * frames are the ps account node's switch. A deployed one says so once.
 */
import type { Node, NodeAPI, NodeDef } from 'node-red';

export default function psPaneNode(RED: NodeAPI): void {
  function PsPane(this: Node, config: NodeDef): void {
    RED.nodes.createNode(this, config);
    const loaded = Boolean((RED as any).plugins?.get?.('physical-sandbox')?.hub);
    this.warn((RED as any)._(loaded ? 'ps-pane.moved' : 'ps-pane.status.notLoaded'));
  }
  RED.nodes.registerType('ps pane', PsPane);
}
