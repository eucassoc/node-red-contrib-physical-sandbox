// The package taken off in "Manage palette" and installed again, Node-RED not restarted (2026-12-10):
// Node-RED runs the plugin's code again on the same admin app; the routes of the first load came
// first and answered from the first hub, which knew none of the nodes deployed later. Here the pane's
// status (`pane/status`) must name the flow tab of a `ps out` deployed after the reinstall.
// Here Node-RED's registry takes the module off and adds it again, as its installer does. (Node
// keeps the code it loaded: the copy installed again runs the first copy's code, so a copy without
// this fix needs a restart; a copy with it needs none once Node-RED was started with it.)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installBuiltPackage } from './helpers/built-package.js';

const require = createRequire(import.meta.url);
const nodeRedName = process.env.PS_NODE_RED || 'node-red';
const nodeRedRequire = createRequire(require.resolve(`${nodeRedName}/package.json`));
const MODULE = 'node-red-contrib-physical-sandbox';

let RED: any;
let server: http.Server;
let base: string;
let userDir: string;

before(async () => {
  userDir = await mkdtemp(join(tmpdir(), 'ps-nr-reinstall-'));
  await installBuiltPackage(userDir);
  RED = require(nodeRedName);
  server = http.createServer();
  RED.init(server, {
    userDir,
    httpAdminRoot: '/',
    httpNodeRoot: false,
    uiPort: 0,
    flowFile: 'flows.json',
    credentialSecret: false,
    logging: { console: { level: 'off', metrics: false, audit: false } },
    telemetry: { enabled: false },
    editorTheme: { tours: false },
    physicalSandbox: { site: 'reinstall', catalogBase: 'http://127.0.0.1:9' },
  });
  server.on('request', RED.httpAdmin);
  await RED.start();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await RED?.stop();
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  if (userDir) await rm(userDir, { recursive: true, force: true });
});

async function deploy(flows: unknown[]): Promise<void> {
  const res = await fetch(`${base}/flows`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Node-RED-Deployment-Type': 'full' }, body: JSON.stringify(flows) });
  assert.ok(res.status === 200 || res.status === 204, `deploy: ${res.status} ${await res.text()}`);
}

/** A flow tab of its own with a `ps out` on it. */
const outFlow = (tab: string) => [
  { id: tab, type: 'tab', label: `Flow ${tab}` },
  { id: `${tab}-out`, type: 'ps out', z: tab, wires: [] },
];

/** The pane's status as the routes answer it. */
async function look(): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/physical-sandbox/pane/status`);
  return { status: res.status, body: await res.json() };
}

/** A tab added through the routes: its id. */
async function addTab(): Promise<string> {
  const res = await fetch(`${base}/physical-sandbox/tabs/add`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 200);
  return (await res.json()).id;
}

const tabsOf = (body: any): string[] => body.status.tabs.map((t: any) => t.id);

/** Taken off and added again by Node-RED's registry, as "Manage palette" does (npm aside). */
async function reinstall(opts: { withoutOnremove?: boolean } = {}): Promise<void> {
  const registry = nodeRedRequire('@node-red/registry');
  const plugins = nodeRedRequire('@node-red/registry/lib/plugins');
  // A copy with no onremove leaves its routes on the admin app
  if (opts.withoutOnremove) delete registry.getPlugin('physical-sandbox').onremove;
  await deploy([{ id: 't1', type: 'tab', label: 'Flow 1' }]);
  plugins.removeModule(MODULE);
  registry.removeModule(MODULE);
  await registry.addModule(MODULE);
}

/** How many routes for the pane's status the admin apps hold (the runtime's app, which the plugin is given). */
async function routeCount(): Promise<number> {
  const count = (app: any): number => {
    const stack: any[] = (app?._router ?? app?.router)?.stack ?? [];
    return stack.reduce((n, layer) => n
      + (layer.route?.path === '/physical-sandbox/pane/status' ? 1 : 0), 0);
  };
  return count(nodeRedRequire('@node-red/runtime').httpAdmin);
}

test('before: the pane\'s status answers, with its tabs', async () => {
  await deploy(outFlow('t1'));
  const { status, body } = await look();
  assert.equal(status, 200);
  assert.ok(tabsOf(body).length >= 1, JSON.stringify(body.status.tabs));
  assert.equal(await routeCount(), 1);
});

test('taken off and installed again without a restart: a tab added through the routes is the hub\'s the nodes reach', async () => {
  await reinstall();
  await deploy(outFlow('t2'));
  const id = await addTab();
  const { status, body } = await look();
  assert.equal(status, 200, JSON.stringify(body));
  assert.ok(tabsOf(body).includes(id), JSON.stringify(body.status.tabs));
  assert.equal(await routeCount(), 1, 'the first copy\'s routes were taken off');
  // The hub the nodes reach is the one the routes answer from
  const hub = nodeRedRequire('@node-red/registry').getPlugin('physical-sandbox').hub;
  assert.deepEqual(hub.status().tabs, body.status.tabs);
});

test('a load before that left its routes (no onremove): the next load takes them off and answers', async () => {
  await reinstall({ withoutOnremove: true });
  await deploy(outFlow('t3'));
  const id = await addTab();
  const { status, body } = await look();
  assert.equal(status, 200, JSON.stringify(body));
  assert.ok(tabsOf(body).includes(id), JSON.stringify(body.status.tabs));
  assert.equal(await routeCount(), 1);
});
