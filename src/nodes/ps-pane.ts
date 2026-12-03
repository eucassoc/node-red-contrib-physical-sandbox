/**
 * The "ps pane" config node: the Physical Sandbox pane's settings, chosen in the settings of
 * `ps in` and `ps play` (0.5.2: they were in the pane's bar, 「再生 ▾」 and 「PS.com ▾」).
 *
 * - `collision`: what the hub does on a hit (off, notify, stopRobot, stopAll), set when the node is
 *   deployed. The hub keeps it (`collision.json`) after the node goes; the agent may change it until
 *   the next deploy.
 * - `agentFrames`: the agent (`ps-nodered-mcp`) may have the stage's frames. Off when the node goes.
 *
 * The pane is one per Node-RED: the first `ps pane` node deployed sets it; another one deployed with
 * it changes nothing and warns. Its settings dialog also shows what the pane is now (the site, what
 * plays, a pause after a hit) with 「現地をもとに戻す」, 「停止」 and 「続ける」.
 */
import type { Node, NodeAPI, NodeDef } from 'node-red';
import type { Hub } from '../plugin/hub.js';

interface PsPaneDef extends NodeDef {
  collision?: string;
  agentFrames?: boolean;
}

export default function psPaneNode(RED: NodeAPI): void {
  const hubOf = (): Hub | undefined => (RED as any).plugins?.get?.('physical-sandbox')?.hub;

  function PsPane(this: Node, config: PsPaneDef): void {
    RED.nodes.createNode(this, config);
    const node = this;
    const hub = hubOf();
    // An older plugin has no usePaneSettings: nothing is set
    const use = hub?.usePaneSettings?.(node.id, { collision: config.collision, agentFrames: config.agentFrames === true });
    if (use && !use.used) node.warn((RED as any)._('ps-pane.warn.another'));
    if (use?.used && use.badCollision) node.warn((RED as any)._('ps-pane.warn.badCollision', { mode: String(config.collision) }));
    node.on('close', () => { use?.release(); });
  }
  RED.nodes.registerType('ps pane', PsPane);
}
