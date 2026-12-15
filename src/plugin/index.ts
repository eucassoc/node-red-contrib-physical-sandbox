// Runtime side of the Physical Sandbox plugin: the hub (scene, stream, PS.com), its routes on the
// admin app, the link to the open editors and panes, the MCP route for an agent on this machine,
// and the plugin record through which the nodes reach the hub (RED.plugins.get('physical-sandbox')?.hub).
import type { NodeAPI } from 'node-red';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHub, type Hub } from './hub.js';
import { registerRoutes } from './routes.js';
import { createActions, untranslated } from './actions.js';
import { createEditorLink } from './editor-link.js';
import { mountMcp } from './mcp.js';
import { readSettings, settingsOf } from './settings.js';
import { removeAllOwnRoutes } from './unmount.js';

export const PLUGIN_ID = 'physical-sandbox';
export type { Hub };

export default function physicalSandboxPlugin(RED: NodeAPI): void {
  const red = RED as any;
  const userDir: string = red.settings?.userDir || join(homedir(), '.node-red');
  const settings = readSettings(settingsOf(red), { userDir });
  // Routes a load before this one left on the admin app would answer before this load's (0.7.0 and
  // before had no onremove). Node keeps a module's code once loaded, so a copy taken off and installed
  // again runs that code again: a fixed copy helps only once Node-RED was started with it.
  const left = removeAllOwnRoutes(red.httpAdmin);
  if (left > 0) red.log?.warn?.(`physical-sandbox: the routes of a load before this one were taken off (${left}); restart Node-RED to stop it fully`);
  const hub = createHub(red, { userDir, settings });
  // A refusal whose sentence has no English is said in Japanese and noted in Node-RED's log
  untranslated.warn = (message) => red.log?.warn?.(message);
  // This file is bundled to dist/plugin/index.js; the pane is built into dist/pane
  // One set of actions for the pane's routes and the agent's tools (the catalog cache, the robots listed)
  const actions = createActions(hub);
  // The robots' sizes for the collision check come from their bundle.json, read as the pane reads them
  hub.useBundles(actions.bundleJson);
  registerRoutes(red, hub, { paneDir: join(__dirname, '..', 'pane'), actions });
  const link = createEditorLink(red);
  // An MCP route that cannot be mounted (the key file cannot be made) turns MCP off, not the plugin
  try {
    mountMcp(red, hub, { userDir, link, actions });
  } catch (e) {
    red.log?.warn?.(`physical-sandbox: MCP is off: ${(e as Error)?.message ?? e}`);
  }
  const onFlowsStarted = () => hub.flowsStarted();
  const definition = {
    type: PLUGIN_ID,
    onadd(): void {},
    // Taken off in "Manage palette": Node-RED keeps its admin app, so the routes go now, with the
    // hub's timers; a copy installed again then answers from its own hub (2026-12-10)
    onremove(): void {
      removeAllOwnRoutes(red.httpAdmin);
      try { red.events?.off?.('flows:started', onFlowsStarted); } catch { /* an older Node-RED */ }
      hub.close();
    },
    hub,
    // The pane's own actions, for a node that does what the pane does (ps out plays a record as 記録 ▾ does)
    actions,
  };
  RED.plugins.registerPlugin(PLUGIN_ID, definition);
  // After each deploy: the flow tabs' labels are read again, and a shown tab with no PS node left gives way
  try {
    red.events?.on?.('flows:started', onFlowsStarted);
  } catch (e) {
    red.log?.warn?.(`physical-sandbox: flows:started: ${(e as Error)?.message ?? e}`);
  }
  // Copies kept while PS.com could not be reached go now, as psbx stage does at start
  hub.sendUnsent().catch((e) => red.log?.warn?.(`physical-sandbox: unsent: ${(e as Error)?.message ?? e}`));
}
