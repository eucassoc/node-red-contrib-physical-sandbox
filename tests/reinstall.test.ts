// The package taken off in "Manage palette" and installed again, Node-RED not restarted (2026-12-10):
// the button of a `ps play` node deployed after that said "could not play or stop" (404 no-play).
// Node-RED runs the plugin's code again on the same admin app; the routes of the first load came
// first and answered from the first hub, which knew none of the nodes deployed later.
// Here Node-RED's registry takes the module off and adds it again, as its installer does. (Node
// keeps the code it loaded: the copy installed again runs the first copy's code, so 0.7.0 itself
// needs a restart; a copy with this fix needs none once Node-RED was started with it.)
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

const playFlow = (id: string) => [
  { id: 't1', type: 'tab', label: 'Flow 1' },
  { id, type: 'ps play', z: 't1', source: 'record', ref: 'rec-r-1796891905737-tderwg', speed: 1, loop: false, wires: [['d1']] },
  { id: 'd1', type: 'debug', z: 't1', wires: [] },
];

/** The node's button, as the editor sends it (the flows start just after the deploy is answered: tried for 2 s). */
async function press(id: string): Promise<{ status: number; body: any }> {
  for (let tries = 0; ; tries += 1) {
    const res = await fetch(`${base}/physical-sandbox/plays/command`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, command: 'stop' }) });
    const got = { status: res.status, body: await res.json() };
    if (got.status !== 404 || tries >= 20) return got;
    await new Promise((done) => setTimeout(done, 100));
  }
}

/** Taken off and added again by Node-RED's registry, as "Manage palette" does (npm aside). */
async function reinstall(opts: { withoutOnremove?: boolean } = {}): Promise<void> {
  const registry = nodeRedRequire('@node-red/registry');
  const plugins = nodeRedRequire('@node-red/registry/lib/plugins');
  // 0.7.0 and before had no onremove: their routes stayed on the admin app
  if (opts.withoutOnremove) delete registry.getPlugin('physical-sandbox').onremove;
  await deploy([{ id: 't1', type: 'tab', label: 'Flow 1' }]);
  plugins.removeModule(MODULE);
  registry.removeModule(MODULE);
  await registry.addModule(MODULE);
}

/** How many routes for the button the admin apps hold (the runtime's app, which the plugin is given). */
async function routeCount(): Promise<number> {
  const count = (app: any): number => {
    const stack: any[] = (app?._router ?? app?.router)?.stack ?? [];
    return stack.reduce((n, layer) => n
      + (layer.route?.path === '/physical-sandbox/plays/command' ? 1 : 0), 0);
  };
  return count(nodeRedRequire('@node-red/runtime').httpAdmin);
}

test('before: the button of a deployed ps play node is answered', async () => {
  await deploy(playFlow('p1'));
  const { status } = await press('p1');
  assert.equal(status, 200);
  assert.equal(await routeCount(), 1);
});

test('taken off and installed again without a restart: the button of a node deployed after is answered by the new copy', async () => {
  await reinstall();
  await deploy(playFlow('p2'));
  const { status, body } = await press('p2');
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.plays.map((p: any) => p.id), ['p2']);
  assert.equal(await routeCount(), 1, 'the first copy\'s routes were taken off');
  // The hub the nodes reach is the one the routes answer from
  const hub = nodeRedRequire('@node-red/registry').getPlugin('physical-sandbox').hub;
  assert.deepEqual(hub.plays().map((p: any) => p.id), ['p2']);
});

test('a load before that left its routes (no onremove, as 0.7.0): the next load takes them off and answers', async () => {
  await reinstall({ withoutOnremove: true });
  await deploy(playFlow('p3'));
  const { status, body } = await press('p3');
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(await routeCount(), 1);
});
