// What to do on a hit is the pane's one 衝突時 (the hub's own setting): the robots ps out brings in
// from MQTT follow it, and no node has a setting of its own. A stop of a ps out robot holds it where
// it hit: its later states are kept in the record but not shown, until one would not hit, a
// `release` message, or a deploy.
import { test, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import psInNode from '../src/nodes/ps-in.js';
import psOutNode from '../src/nodes/ps-out.js';
import { createHub } from '../src/plugin/hub.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';
import { catalogUnderscore } from './helpers/node-catalog.js';
import { repoRoot } from './helpers/built-package.js';

const require = createRequire(import.meta.url);
const helper = require('node-red-node-test-helper');
before(() => helper.init(require.resolve('node-red')));
afterEach(async () => { await helper.unload(); });

const PRODUCT = 'physical-sandbox/delivery:1';
const robot = (id: string, x: number) => ({ id, product: PRODUCT, owner: 'viewer', parent: 'site', pose: { xyz: [x, 0, 0], rpy: [0, 0, 0] } });

/** A real hub with robots a (at 0), b (at 3) and c (at 6), 0.89 × 0.58 m each, their sizes read. */
async function realHub() {
  const userDir = mkdtempSync(join(tmpdir(), 'ps-node-collision-'));
  const clock = fakeClock(0);
  const hub = createHub(fakeRed({ userDir }).RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network in this test'); } });
  hub.setScene({ devices: [robot('a', 0), robot('b', 3), robot('c', 6)] as any, names: { a: 'a', b: 'b', c: 'c' } });
  hub.useBundles(async () => ({ dimensions: { lengthM: 0.89, widthM: 0.58, heightM: 0.353 } }));
  await hub.sizesReady();
  return { hub, clock, userDir };
}

function withHub(hub: unknown) {
  return [psInNode, psOutNode].map((fn) => (red: any) => {
    red._ = catalogUnderscore('ja');
    red.plugins.get = (id: string) => (id === 'physical-sandbox' && hub ? { type: 'physical-sandbox', hub } : undefined);
    return fn(red);
  });
}

const tick = () => new Promise((done) => setImmediate(done));
async function settle(): Promise<void> { for (let i = 0; i < 5; i += 1) await tick(); }
const state = (name: string, x: number, at: number) => ({ topic: `ps/local/${name}/state`, payload: { at, position: [x, 0, 0], yaw: 0 } });
/** A ps out that takes the states (`id`), and a ps in whose second output (`<id>-events`) sends the hits. */
const psOut = (id: string, events = `${id}-events`) => [
  { id, type: 'ps out', name: '', site: '', wires: [] },
  { id: `${id}-in`, type: 'ps in', name: '', site: '', wires: [[], [events]] },
  { id: events, type: 'helper' },
];
const shownX = (hub: any, name: string) => hub.latestStates().find((m: any) => m.topic === `ps/local/${name}/state`)?.payload.position[0];

test('a ps out robot under the pane\'s 当たったロボットを止める stops where it hits: hit with stopped:true, later states kept but not shown', async () => {
  const { hub, clock } = await realHub();
  hub.setCollisionMode('stopRobot');
  await helper.load(withHub(hub), psOut('out'));
  const events: any[] = [];
  helper.getNode('out-events').on('input', (m: any) => events.push(m));
  const input = helper.getNode('out');
  input.receive(state('a', 1, 1000)); clock.advance(1000);
  input.receive(state('a', 2.5, 2000)); await settle();
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }]);
  assert.equal(shownX(hub, 'a'), 1, 'shown where it stopped');
  const hit = events.find((m) => m.topic === 'ps/local/a/event');
  assert.deepEqual([hit.payload.event, hit.payload.with, hit.payload.stopped], ['hit', 'b', true]);
  // still into b: still held, and kept for the record
  input.receive(state('a', 2.6, 3000)); await settle();
  assert.equal(shownX(hub, 'a'), 1);
  assert.ok(hub.streamBuffer().some((m: any) => m.topic === 'ps/local/a/state' && m.payload.position[0] === 2.6), 'kept in the record');
  hub.close();
});

test('a ps out robot that stopped goes on by itself once its state would not hit; a clear for both', async () => {
  const { hub } = await realHub();
  hub.setCollisionMode('stopRobot');
  await helper.load(withHub(hub), psOut('out'));
  const events: any[] = [];
  helper.getNode('out-events').on('input', (m: any) => events.push(m));
  const input = helper.getNode('out');
  input.receive(state('a', 2.5, 1000)); await settle();
  assert.equal(hub.status().collision.stopped.length, 1);
  input.receive(state('a', 0.5, 2000)); await settle();
  assert.deepEqual(hub.status().collision.stopped, []);
  assert.equal(shownX(hub, 'a'), 0.5);
  assert.ok(events.some((m) => m.topic === 'ps/local/a/event' && m.payload.event === 'clear'));
  hub.close();
});

test('a release message to ps out frees its stopped robots; a deploy (closing the node) does too', async () => {
  const { hub } = await realHub();
  hub.setCollisionMode('stopRobot');
  await helper.load(withHub(hub), psOut('out'));
  const input = helper.getNode('out');
  input.receive(state('a', 2.5, 1000)); await settle();
  assert.equal(hub.status().collision.stopped.length, 1);
  input.receive({ topic: 'release' }); await settle();
  assert.deepEqual(hub.status().collision.stopped, []);
  input.receive(state('a', 2.6, 2000)); await settle();
  assert.equal(hub.status().collision.stopped.length, 1, 'stopped again on the next hit');
  await helper.unload();
  assert.deepEqual(hub.status().collision.stopped, []);
  hub.close();
});

test('ps out robots under the pane\'s 知らせるだけ are told and not stopped; under 調べない nothing is told; a change after the deploy counts', async () => {
  for (const [mode, told] of [['notify', true], ['off', false]] as const) {
    const { hub } = await realHub();
    hub.setCollisionMode('stopAll');
    await helper.load(withHub(hub), psOut('out'));
    hub.setCollisionMode(mode); // changed in the pane after the deploy
    const events: any[] = [];
    helper.getNode('out-events').on('input', (m: any) => events.push(m));
    helper.getNode('out').receive(state('a', 2.5, 1000)); await settle();
    assert.equal(shownX(hub, 'a'), 2.5, `${mode}: shown`);
    assert.deepEqual(hub.status().collision.stopped, []);
    assert.equal(hub.status().collision.paused, false);
    assert.equal(events.some((m) => m.payload.event === 'hit'), told, mode);
    await helper.unload();
    hub.close();
  }
});

// ---- the editor ----

const html = (name: string) => readFileSync(join(repoRoot, 'src', 'nodes', `${name}.html`), 'utf8');

test('ps in and ps out have no hit setting (the pane\'s 衝突時); there is no ps account node any more (2026-12-15)', () => {
  for (const name of ['ps-in', 'ps-out']) {
    assert.doesNotMatch(html(name), /collision|stopRobot|stopAll/, `${name}: no hit setting`);
  }
  for (const file of ['ps-account.html', 'ps-account.ts']) assert.equal(existsSync(join(repoRoot, 'src', 'nodes', file)), false, file);
  const nodes = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))['node-red'].nodes;
  assert.equal(Object.hasOwn(nodes, 'ps-account'), false);
});
