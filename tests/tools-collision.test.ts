// The collision tools (src/plugin/tools/collision.ts), through an MCP client on the plugin's route of a small Node-RED.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHub } from '../src/plugin/hub.js';
import { mountMcp, MCP_ROUTE } from '../src/plugin/mcp.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';

const require = createRequire(import.meta.url);
const helper = require('node-red-node-test-helper');
before(() => helper.init(require.resolve('node-red')));
after(async () => { await helper.unload(); });

const UNREACHABLE = 'http://127.0.0.1:9';
const so101 = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'so101-bundle.json'), 'utf8'));

/** A psbx cache holding so101. */
function cache(): string {
  const root = mkdtempSync(join(tmpdir(), 'ps-tools-collision-cache-'));
  const dir = join(root, 'catalog', 'physical-sandbox', 'so101', '1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'bundle.json'), JSON.stringify(so101));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ kind: 'machine', display: { ja: 'SO-101' } }));
  writeFileSync(join(root, 'catalog', 'physical-sandbox', 'so101', 'latest'), '1');
  return root;
}

async function small(o: { catalogBase?: string; adminJsonParser?: boolean; fetchImpl?: (url: string, init?: any) => Promise<any> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ps-tools-collision-'));
  const settings = readSettings({ catalogBase: o.catalogBase ?? UNREACHABLE }, { userDir: dir, env: {} });
  const red = fakeRed({ userDir: dir, adminJsonParser: o.adminJsonParser });
  const clock = fakeClock();
  const hub = createHub(red.RED, { userDir: dir, settings, clock, pollMs: 0 });
  mountMcp(red.RED, hub, { userDir: dir, cacheRoot: cache(), fetchImpl: o.fetchImpl });
  const url = await red.listen();
  const key = readFileSync(join(dir, 'physical-sandbox', 'mcp-key'), 'utf8').trim();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url + MCP_ROUTE), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  return { red, hub, clock, client, async close() { await client.close(); hub.close(); await red.close(); } };
}

const call = async (client: Client, name: string, args: Record<string, unknown> = {}): Promise<any> => client.callTool({ name, arguments: args });
const json = (answer: any) => {
  assert.equal(answer.isError, undefined, answer.content?.[0]?.text);
  return JSON.parse(answer.content[0].text);
};

const DELIVERY = 'physical-sandbox/delivery:1';
const robot = (id: string, xyz: number[]) =>
  ({ id, product: DELIVERY, owner: 'viewer', parent: 'site', pose: { xyz, rpy: [0, 0, 0] } });

/** Two delivery robots, a at the origin and b 1 m along x, their sizes read. */
async function twoRobots() {
  const s = await small();
  s.hub.setScene({ devices: [robot('a', [0, 0, 0]), robot('b', [1, 0, 0])] as any, names: { a: 'a', b: 'b' } });
  s.hub.useBundles(async () => ({ dimensions: { lengthM: 0.89, widthM: 0.58, heightM: 0.353 } }));
  await s.hub.sizesReady();
  return s;
}

function crossing(): any[] {
  const messages: any[] = [{ topic: 'ps/local/b/state', payload: { at: 0, position: [0, 0, 0], yaw: 0 } }];
  for (let i = 0; i <= 60; i += 1) {
    messages.push({ topic: 'ps/local/a/state', payload: { at: i * 100, position: [Math.round((-3 + i * 0.1) * 10) / 10, 0, 0], yaw: 0 } });
  }
  return messages;
}

test('the agent sees the collision tools, and ps_stream_play says a stopped robot is kept but not shown', async () => {
  const s = await small();
  try {
    const { tools } = await s.client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    for (const name of ['ps_collisions', 'ps_scene_collision', 'ps_stream_resume']) assert.ok(byName[name], name);
    assert.match(byName.ps_stream_play.description ?? '', /stopped robot/);
    assert.deepEqual((byName.ps_scene_collision.inputSchema as any).required, ['mode']);
  } finally { await s.close(); }
});

test('ps_collisions answers when the record has robots overlapping, and fails with no states', async () => {
  const s = await twoRobots();
  try {
    const none = await call(s.client, 'ps_collisions');
    assert.equal(none.isError, true);
    json(await call(s.client, 'ps_stream_play', { messages: crossing() }));
    s.clock.advance(7000);
    const answer = json(await call(s.client, 'ps_collisions'));
    assert.equal(answer.duration, 6);
    assert.equal(answer.collisions.length, 1);
    assert.deepEqual([answer.collisions[0].a, answer.collisions[0].b], ['a', 'b']);
    assert.ok(answer.collisions[0].from >= 2.1 && answer.collisions[0].from <= 2.3);
    assert.ok(answer.collisions[0].to >= 3.7 && answer.collisions[0].to <= 3.9);
  } finally { await s.close(); }
});

test('ps_scene_collision sets the mode and answers the status; a value that is not a mode fails', async () => {
  const s = await small();
  try {
    const set = json(await call(s.client, 'ps_scene_collision', { mode: 'stopAll' }));
    assert.equal(set.mode, 'stopAll');
    assert.equal(set.status.collision.mode, 'stopAll');
    assert.equal(s.hub.collisionMode(), 'stopAll');
    const bad = await call(s.client, 'ps_scene_collision', { mode: 'stop' });
    assert.equal(bad.isError, true);
    assert.equal(s.hub.collisionMode(), 'stopAll');
  } finally { await s.close(); }
});

test('ps_stream_resume goes on after a pause, and answers the status when nothing is paused', async () => {
  const s = await twoRobots();
  try {
    assert.equal(json(await call(s.client, 'ps_stream_resume')).status.collision.paused, false);
    s.hub.setCollisionMode('stopAll');
    json(await call(s.client, 'ps_stream_play', { messages: crossing() }));
    s.clock.advance(3000);
    assert.equal(s.hub.status().collision.paused, true);
    assert.equal(json(await call(s.client, 'ps_stream_resume')).status.collision.paused, false);
  } finally { await s.close(); }
});
