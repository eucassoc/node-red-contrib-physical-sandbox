/**
 * The "ps account" config node: the PS.com account of this Node-RED, chosen in the settings of
 * `ps play`. Signing in is the pane's 「PS.com ログイン」 at the end of its bar (0.8.0); its settings
 * say so.
 *
 * There is one sign-in per Node-RED: the token is kept in `<userDir>/physical-sandbox/ps-com-token.json`
 * (pscom-client.ts tokenFileIn) and the hub's client uses it for every PS.com call (the pane's saves,
 * `ps play`'s PS.com records, the agent). Two `ps account` nodes show the same account.
 *
 * Its switch `agentFrames` (「エージェントに映像を渡す」, 0.5.3) lets the agent (`ps-nodered-mcp`)
 * have the pane's frames while it is deployed on (off by default; any one ps account on is enough).
 * Its settings also show what the agent plays, with 「停止」 and 「続ける」 after a hit pauses it.
 */
import type { Node, NodeAPI, NodeDef } from 'node-red';
import type { Hub } from '../plugin/hub.js';

interface PsAccountDef extends NodeDef { agentFrames?: boolean }

export default function psAccountNode(RED: NodeAPI): void {
  const hubOf = (): Hub | undefined => (RED as any).plugins?.get?.('physical-sandbox')?.hub;

  function PsAccount(this: Node, config: PsAccountDef): void {
    RED.nodes.createNode(this, config);
    // An older plugin has no useAgentFrames: nothing is switched on
    const stop = hubOf()?.useAgentFrames?.(this.id, config.agentFrames === true);
    this.on('close', () => { stop?.(); });
  }
  RED.nodes.registerType('ps account', PsAccount);
}
