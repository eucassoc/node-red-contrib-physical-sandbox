// 0.5.3 (2026-12-03): the pane has no settings node. What to do on a hit is ps play's own setting
// for the robots it plays; since 0.8.0 the robots ps out brings in from MQTT follow the pane's one
// 衝突時 (the hub's own setting), and ps in has none. A pair of robots under two settings takes the
// stronger (off < notify < stopRobot < stopAll). A stop of a ps out robot holds it where it hit:
// its later states are kept in the record but not shown, until one would not hit, a `release`
// message, or a deploy. The agent's frames are the ps account node's switch. An old ps pane node
// still loads, and says where its settings went.
import { test, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import psInNode from '../src/nodes/ps-in.js';
import psOutNode from '../src/nodes/ps-out.js';
import psPlayNode from '../src/nodes/ps-play.js';
import psAccountNode from '../src/nodes/ps-account.js';
import psPaneNode from '../src/nodes/ps-pane.js';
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
  return [psInNode, psOutNode, psPlayNode, psAccountNode, psPaneNode].map((fn) => (red: any) => {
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

// ---- ps play ----

const crash = {
  schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [], routes: [],
  equipment: { site: { id: 'local' }, devices: [robot('a', 0), robot('b', 3), robot('c', 6)] }, names: { a: 'a', b: 'b', c: 'c' },
  traces: [{ deviceId: 'a', samples: [{ t: 0, position: [0, 0, 0], yaw: 0 }, { t: 2, position: [3, 0, 0], yaw: 0 }] }],
};
const playNode = (extra: Record<string, unknown> = {}) => [{ id: 'play', type: 'ps play', name: 'crash', source: 'inline', record: JSON.stringify(crash), loop: false, speed: 1, wires: [['out']], ...extra }, { id: 'out', type: 'helper' }];
async function playOut(clock: any) { for (let i = 0; i < 40; i += 1) { clock.advance(100); await tick(); } }

test('ps play with 全体を止める stops its robot and pauses; its button (toggle) goes on', async () => {
  const { hub, clock } = await realHub();
  hub.setCollisionMode('off');
  await helper.load(withHub(hub), playNode({ collision: 'stopAll' }));
  helper.getNode('play').receive({ payload: 'start' }); await settle();
  await playOut(clock);
  assert.deepEqual(hub.status().collision.stopped.map((s: any) => s.name), ['a']);
  assert.equal(hub.status().collision.paused, true);
  assert.equal(hub.commandPlay('play', 'toggle'), true);
  await settle();
  assert.equal(hub.status().collision.paused, false, 'the button goes on from a pause');
  hub.close();
});

test('ps play with 知らせるだけ plays through, whatever the hub\'s own setting', async () => {
  const { hub, clock } = await realHub();
  hub.setCollisionMode('stopAll');
  await helper.load(withHub(hub), playNode({ collision: 'notify' }));
  helper.getNode('play').receive({ payload: 'start' }); await settle();
  await playOut(clock);
  assert.deepEqual(hub.status().collision.stopped, []);
  assert.equal(shownX(hub, 'a'), 3);
  hub.close();
});

test('a ps play node from 0.5.2 (no setting) takes the setting 0.5.2 kept (collision.json)', async () => {
  const { hub, clock } = await realHub();
  hub.setCollisionMode('stopRobot');
  const events: any[] = [];
  hub.onEvent((e) => events.push(e));
  await helper.load(withHub(hub), playNode());
  helper.getNode('play').receive({ payload: 'start' }); await settle();
  await playOut(clock);
  assert.ok(events.some((e) => e.topic === 'ps/local/a/event' && e.payload.event === 'hit' && e.payload.stopped === true), 'the play\'s robot stopped');
  assert.equal(shownX(hub, 'a'), 0, 'not shown in b');
  hub.close();
});

// ---- ps account: the agent's frames ----

test('ps account\'s switch lets the agent have the frames while deployed; off by default and when it goes', async () => {
  const { hub } = await realHub();
  await helper.load(withHub(hub), [{ id: 'acc', type: 'ps account', name: '' }]);
  assert.equal(hub.status().agentFrames, false, 'off by default');
  await helper.unload();
  await helper.load(withHub(hub), [{ id: 'acc', type: 'ps account', name: '', agentFrames: true }, { id: 'acc2', type: 'ps account', name: '', agentFrames: false }]);
  assert.equal(hub.status().agentFrames, true, 'one switched on is enough');
  await helper.unload();
  assert.equal(hub.status().agentFrames, false);
  hub.close();
});

// ---- ps pane from 0.5.2 ----

test('a ps pane node left from 0.5.2 loads without an error, changes nothing and says its settings moved', async () => {
  const { hub } = await realHub();
  hub.setCollisionMode('notify');
  await helper.load(withHub(hub), [{ id: 'pane', type: 'ps pane', name: '', collision: 'stopAll', agentFrames: true }]);
  const pane = helper.getNode('pane');
  assert.ok(pane, 'loaded');
  assert.equal(hub.collisionMode(), 'notify');
  assert.equal(hub.status().agentFrames, false);
  hub.close();
});

// ---- the editor ----

const html = (name: string) => readFileSync(join(repoRoot, 'src', 'nodes', `${name}.html`), 'utf8');

test('ps play keeps its four hit settings; ps in and ps out have none (the pane\'s 衝突時); ps account has the agent switch and the agent\'s play, no sign-in; nothing chooses a ps pane', () => {
  const play = html('ps-play');
  assert.match(play, /collision: \{ value: 'notify'/);
  for (const mode of ['off', 'notify', 'stopRobot', 'stopAll']) assert.match(play, new RegExp(`<option value="${mode}"`), mode);
  for (const name of ['ps-play', 'ps-in', 'ps-out']) assert.doesNotMatch(html(name), /type: 'ps pane'/, `${name}: no ps pane`);
  for (const name of ['ps-in', 'ps-out']) {
    assert.doesNotMatch(html(name), /collision|<option/, `${name}: no hit setting`);
  }
  const account = html('ps-account');
  assert.match(account, /agentFrames: \{ value: false \}/);
  for (const id of ['node-config-input-agentFrames', 'ps-account-playing', 'ps-account-stop', 'ps-account-resume']) assert.match(account, new RegExp(`id="${id}"`), id);
  assert.doesNotMatch(account, /siteReset|scene\/site/, 'no site in the settings');
  assert.doesNotMatch(account, /login\/(start|poll|logout|status)|ps-account-login|ps-account-logout/, 'signing in is the pane\'s');
  assert.match(account, /data-i18n="ps-account\.tip\.signIn"/);
  const pane = html('ps-pane');
  assert.match(pane, /ps-pane\.moved/);
});
