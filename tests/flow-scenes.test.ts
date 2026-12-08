// A scene per flow tab (src/plugin/hub.ts): one is shown at a time, the others are parked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub, FLOW_QUIET_MS } from '../src/plugin/hub.js';
import { registerRoutes } from '../src/plugin/routes.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'ps-flows-'));

const TABS = [
  { id: 'A', type: 'tab', label: 'Flow A' },
  { id: 'B', type: 'tab', label: 'Flow B' },
  { id: 'C', type: 'tab', label: '' },
  { id: 'sub-1', type: 'subflow:abc', z: 'B' },
  { id: 'n1', type: 'ps in', z: 'A' },
];

function setup(userDir = tmp(), config: Record<string, unknown>[] = TABS) {
  const red = fakeRed({ userDir });
  const held = { config };
  (red.RED as any).nodes = { eachNode: (cb: (n: unknown) => void) => { for (const n of held.config) cb(n); } };
  const clock = fakeClock();
  const hub = createHub(red.RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network in this test'); } });
  return { red, clock, hub, userDir, held };
}

const robot = (id: string, x = 0) => ({ id, product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [x, 0, 0], rpy: [0, 0, 0] } });
const state = (name: string, at: number, j = 1) => ({ topic: `ps/local/${name}/state`, payload: { at, joints: { j } } });
const drawn = (published: { topic: string; data: any }[]) => published.filter((p) => p.topic === 'ps-pane/state').map((p) => p.data.topic);
const ids = (hub: { scene(): { devices: { id: string }[] } }) => hub.scene().devices.map((d) => d.id);

test('with no flow tab joined there is one scene as before: no flows, none shown', () => {
  const { hub, red } = setup();
  assert.deepEqual(hub.status().flows, []);
  assert.equal(hub.status().shown, null);
  assert.deepEqual(red.retained('ps-pane/status').flows, []);
  assert.equal(hub.showFlow('A'), false, 'a flow tab with no scene cannot be shown');
});

test('the first flow tab to join adopts the scene there was; the next one starts empty', () => {
  const { hub, red } = setup();
  hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  assert.equal(hub.joinFlow('A', 'n1').id, 'A');
  assert.equal(hub.status().shown, 'A');
  assert.deepEqual(ids(hub), ['arm']);
  hub.joinFlow('B', 'n2');
  assert.deepEqual(hub.status().flows, [{ id: 'A', label: 'Flow A' }, { id: 'B', label: 'Flow B' }]);
  assert.deepEqual(red.retained('ps-pane/status').flows, [{ id: 'A', label: 'Flow A' }, { id: 'B', label: 'Flow B' }]);
  assert.equal(hub.status().shown, 'A', 'a second tab joining does not take the view');
  assert.equal(hub.showFlow('B'), true);
  assert.equal(hub.status().shown, 'B');
  assert.deepEqual(hub.scene(), { site: 'local', siteFrameId: null, background: null, camera: null, floor: null, devices: [], names: {} });
  assert.deepEqual(red.retained('ps-pane/scene'), hub.scene());
  assert.equal(red.retained('ps-pane/status').shown, 'B');
  assert.equal(hub.showFlow('A'), true);
  assert.deepEqual(ids(hub), ['arm']);
});

test('the tabs are listed in the order of the flow tabs, labelled by them, by their id when they have no label', () => {
  const { hub } = setup();
  hub.joinFlow('C', 'n3');
  hub.joinFlow('X', 'n4');
  hub.joinFlow('B', 'n2');
  hub.joinFlow('A', 'n1');
  assert.deepEqual(hub.status().flows, [{ id: 'A', label: 'Flow A' }, { id: 'B', label: 'Flow B' }, { id: 'C', label: 'C' }, { id: 'X', label: 'X' }]);
});

test('a node inside a subflow works on the scene of the flow tab its subflow instance sits in', () => {
  const { hub } = setup();
  assert.equal(hub.joinFlow('sub-1', 'inner').id, 'B');
  assert.deepEqual(hub.status().flows, [{ id: 'B', label: 'Flow B' }]);
  assert.equal(hub.joinFlow(undefined, 'loose').id, null, 'a node with no flow works on the scene shown');
});

test('what the hand and the tools do goes to the scene shown; a switch brings each tab\'s scene, stream and latest states back', () => {
  const { hub, red, clock } = setup();
  hub.joinFlow('A', 'n1');
  hub.joinFlow('B', 'n2');
  hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  assert.equal(hub.take(state('arm', 1), 'mqtt', { source: 'n1', flow: 'A' }).ok, true);
  clock.advance(200);
  assert.equal(hub.status().recorded, 1);
  hub.showFlow('B');
  assert.equal(hub.status().recorded, 0);
  assert.equal(red.retained('ps-pane/status').recorded, 0);
  assert.deepEqual(hub.latestStates(), []);
  assert.deepEqual(red.retained('ps-pane/snapshot'), []);
  assert.deepEqual(hub.streamBuffer(), []);
  hub.setScene({ devices: [robot('cart')] as any, names: { cart: 'cart' } });
  hub.showFlow('A');
  assert.deepEqual(ids(hub), ['arm']);
  assert.equal(hub.status().recorded, 1);
  assert.deepEqual(hub.latestStates().map((m) => m.topic), ['ps/local/arm/state']);
  assert.deepEqual(red.retained('ps-pane/snapshot').map((m: any) => m.topic), ['ps/local/arm/state']);
  hub.showFlow('B');
  assert.deepEqual(ids(hub), ['cart']);
});

test('a switch sends the panes an empty snapshot, then the scene, its snapshot and the status', () => {
  const { hub, red } = setup();
  hub.joinFlow('A', 'n1');
  hub.joinFlow('B', 'n2');
  hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  hub.push(state('arm', 1), 'agent');
  hub.showFlow('B');
  hub.showFlow('A');
  const from = red.published.map((p) => p.topic).lastIndexOf('ps-pane/scene');
  assert.deepEqual(red.published[from - 1], { topic: 'ps-pane/snapshot', data: [], retain: true }, 'the other scene\'s states are let go first');
  const after = red.published.slice(from).map((p) => p.topic);
  assert.ok(after.indexOf('ps-pane/snapshot') > 0 && after.lastIndexOf('ps-pane/status') > after.indexOf('ps-pane/snapshot'));
  assert.equal(red.retained('ps-pane/snapshot').length, 1);
});

test('a state of a ps in whose flow tab is not shown is neither drawn nor kept, unless its tab was quiet for 5 s', () => {
  const { hub, red, clock } = setup();
  hub.joinFlow('A', 'n1');
  hub.joinFlow('B', 'n2');
  hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  hub.take(state('arm', 1), 'mqtt', { source: 'n1', flow: 'A' });
  // B was never heard: its first state shows its tab
  clock.advance(100);
  assert.deepEqual(hub.take(state('cart', 1), 'mqtt', { source: 'n2', flow: 'B' }), { ok: true, warning: { reason: 'no-device', name: 'cart' } });
  assert.equal(hub.status().shown, 'B');
  // A goes on streaming: it was not quiet, so it does not take the view back, and nothing of it is drawn or kept
  const before = red.published.length;
  for (let i = 2; i < 12; i += 1) {
    clock.advance(1000);
    assert.deepEqual(hub.take(state('arm', i), 'mqtt', { source: 'n1', flow: 'A' }), { ok: true });
    hub.take(state('cart', i), 'mqtt', { source: 'n2', flow: 'B' });
  }
  assert.equal(hub.status().shown, 'B');
  assert.deepEqual([...new Set(drawn(red.published.slice(before)))], ['ps/local/cart/state']);
  // the person chooses A: B, streaming on, does not take the view back either
  hub.showFlow('A');
  assert.equal(hub.status().recorded, 1, 'only the state that came while A was shown');
  clock.advance(1000);
  hub.take(state('cart', 20), 'mqtt', { source: 'n2', flow: 'B' });
  clock.advance(FLOW_QUIET_MS - 1);
  hub.take(state('cart', 30), 'mqtt', { source: 'n2', flow: 'B' });
  assert.equal(hub.status().shown, 'A');
  // quiet for 5 s, then a state: its tab is shown
  clock.advance(FLOW_QUIET_MS);
  hub.take(state('cart', 40), 'mqtt', { source: 'n2', flow: 'B' });
  assert.equal(hub.status().shown, 'B');
  assert.equal(drawn(red.published).at(-1), 'ps/local/cart/state');
});

test('the broker\'s retained message and a message for another site than the tab\'s do not show a tab', () => {
  const { hub, clock } = setup();
  hub.joinFlow('A', 'n1');
  hub.joinFlow('B', 'n2');
  clock.advance(10_000);
  hub.take(state('cart', 1), 'mqtt', { source: 'n2', flow: 'B', retained: true });
  assert.equal(hub.status().shown, 'A');
  hub.take({ topic: 'ps/elsewhere/cart/state', payload: { at: 1, joints: { j: 1 } } }, 'mqtt', { source: 'n2', flow: 'B' });
  assert.equal(hub.status().shown, 'A');
  hub.take({ topic: 'ps/local/cart/state', payload: 'rubbish' }, 'mqtt', { source: 'n2', flow: 'B' });
  assert.equal(hub.status().shown, 'A');
});

test('a ps play\'s states for a tab that is not shown are sent on but not drawn, and never take the view', () => {
  const { hub, red, clock } = setup();
  hub.joinFlow('A', 'n1');
  hub.joinFlow('B', 'n2');
  clock.advance(10_000);
  const before = red.published.length;
  assert.deepEqual(hub.pushPlayed(state('cart', 1), { source: 'n2', flow: 'B' }), { held: false });
  assert.equal(hub.status().shown, 'A');
  assert.deepEqual(drawn(red.published.slice(before)), []);
  // its round and its end are not the shown scene's: the hand may still send a robot there
  hub.playStarted({}, { flow: 'B' });
  hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  return hub.goto('arm', [1, 0]).then((answer) => {
    assert.notDeepEqual(answer, { problem: 'playing' });
    hub.playEnded({ flow: 'B' });
    hub.close();
  });
});

test('a switch stops the hub\'s own playback and leaves no playing line, drive marks, hits or count of the scene left', async () => {
  const { hub, red, clock } = setup();
  hub.joinFlow('A', 'n1');
  hub.joinFlow('B', 'n2');
  const cart = (id: string, x: number) => ({ id, product: 'physical-sandbox/delivery:1', owner: 'viewer', parent: 'site', pose: { xyz: [x, 0, 0], rpy: [0, 0, 0] } });
  hub.setScene({ devices: [cart('a', 0), cart('b', 0.2)] as any, names: { a: 'a', b: 'b' } });
  hub.useBundles(async () => ({ dimensions: { lengthM: 0.89, widthM: 0.58, heightM: 0.353 } }));
  await hub.sizesReady();
  assert.equal(hub.status().collision.pairs.length, 1);
  hub.playMessages([{ topic: 'ps/local/a/state', payload: { at: 0, joints: { j: 0 } } }, { topic: 'ps/local/a/state', payload: { at: 60_000, joints: { j: 1 } } }], {});
  assert.ok(hub.status().playing);
  hub.showFlow('B');
  const status = red.retained('ps-pane/status');
  assert.equal(status.playing, null);
  assert.equal(status.recorded, 0);
  assert.deepEqual(status.collision.pairs, []);
  assert.deepEqual(red.retained('ps-pane/drive'), {});
  const before = red.published.length;
  clock.advance(120_000);
  assert.deepEqual(drawn(red.published.slice(before)), [], 'nothing plays on into the other scene');
  await hub.sizesReady();
  assert.deepEqual(hub.status().collision.pairs, []);
  hub.showFlow('A');
  await hub.sizesReady();
  assert.equal(hub.status().playing, null, 'the play that was stopped does not come back');
  assert.equal(hub.status().collision.pairs.length, 1, 'the robots of A overlap as they stand');
  hub.close();
});

test('each tab keeps its own opened record; a save that ends after a switch is noted on the tab it was made for', async () => {
  const { hub } = setup();
  hub.joinFlow('A', 'n1');
  hub.joinFlow('B', 'n2');
  const record = { schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, equipment: { site: { id: 'local' }, devices: [robot('arm')] }, names: { arm: 'arm' }, traces: [], markers: [], routes: [] };
  hub.open(record, { file: 'walk.json', record });
  assert.deepEqual(hub.status().opened, { file: 'walk.json' });
  hub.showFlow('B');
  assert.equal(hub.status().opened, null);
  hub.showFlow('A');
  assert.deepEqual(hub.status().opened, { file: 'walk.json' });
  await hub.exclusiveSave(async () => {
    hub.showFlow('B');
    hub.rebase({ ref: 'ada/walk', version: '1', latest: '1', own: true, record });
  });
  assert.equal(hub.status().opened, null, 'B did not get A\'s record');
  hub.showFlow('A');
  assert.deepEqual(hub.status().opened, { ref: 'ada/walk', version: '1', own: true });
});

test('after a restart each tab\'s scene is back and the same one is shown; scene.json stays the scene shown', () => {
  const first = setup();
  first.hub.joinFlow('A', 'n1');
  first.hub.joinFlow('B', 'n2');
  first.hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  first.hub.showFlow('B');
  first.hub.setScene({ devices: [robot('cart')] as any, names: { cart: 'cart' } });
  first.hub.close();
  const kept = JSON.parse(readFileSync(join(first.userDir, 'physical-sandbox', 'scene.json'), 'utf8'));
  assert.deepEqual(kept.devices.map((d: any) => d.id), ['cart']);

  const { hub, red } = setup(first.userDir);
  assert.deepEqual(ids(hub), ['cart']);
  assert.deepEqual(red.retained('ps-pane/scene').devices.map((d: any) => d.id), ['cart']);
  hub.joinFlow('A', 'n1');
  hub.joinFlow('B', 'n2');
  assert.equal(hub.status().shown, 'B');
  assert.deepEqual(ids(hub), ['cart']);
  hub.showFlow('A');
  assert.deepEqual(ids(hub), ['arm']);
});

test('a scene.json of before the tabs still loads, and the first tab adopts it', () => {
  const userDir = tmp();
  mkdirSync(join(userDir, 'physical-sandbox'), { recursive: true });
  writeFileSync(join(userDir, 'physical-sandbox', 'scene.json'), JSON.stringify({ site: 'yard', devices: [robot('arm')], names: { arm: 'arm' } }));
  const { hub } = setup(userDir);
  assert.equal(hub.scene().site, 'yard');
  assert.equal(hub.status().shown, null);
  assert.equal(existsSync(join(userDir, 'physical-sandbox', 'flow-scenes.json')), false);
  hub.joinFlow('B', 'n2');
  assert.equal(hub.status().shown, 'B');
  assert.deepEqual(ids(hub), ['arm']);
});

test('a flow tab that has no PS node after a deploy loses its tab; its scene is kept for when one comes back', () => {
  const { hub } = setup();
  hub.joinFlow('A', 'n1');
  const b = hub.joinFlow('B', 'n2');
  hub.showFlow('B');
  hub.setScene({ devices: [robot('cart')] as any, names: { cart: 'cart' } });
  hub.showFlow('A');
  b.leave();
  hub.flowsStarted();
  assert.deepEqual(hub.status().flows, [{ id: 'A', label: 'Flow A' }]);
  assert.equal(hub.status().shown, 'A');
  hub.joinFlow('B', 'n2b');
  hub.flowsStarted();
  hub.showFlow('B');
  assert.deepEqual(ids(hub), ['cart']);
});

test('when the tab shown has no PS node after a deploy, another tab is shown: a new one adopts its scene, one with a scene shows its own', () => {
  const { hub } = setup();
  const a = hub.joinFlow('A', 'n1');
  hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  // the PS nodes moved from tab A to tab B: B takes the scene over
  a.leave();
  const b = hub.joinFlow('B', 'n2');
  hub.flowsStarted();
  assert.equal(hub.status().shown, 'B');
  assert.deepEqual(ids(hub), ['arm']);
  // C has its own scene: when B goes, C's is shown
  hub.joinFlow('C', 'n3');
  hub.showFlow('C');
  hub.showFlow('B');
  b.leave();
  hub.flowsStarted();
  assert.equal(hub.status().shown, 'C');
  assert.deepEqual(ids(hub), []);
});

test('a deploy in between (every node leaves, then joins again) changes nothing; a renamed tab is read again', () => {
  const { hub, held } = setup();
  const a = hub.joinFlow('A', 'n1');
  const b = hub.joinFlow('B', 'n2');
  hub.showFlow('B');
  a.leave();
  b.leave();
  assert.deepEqual(hub.status().flows, []);
  held.config = [{ id: 'A', type: 'tab', label: 'Yard' }, { id: 'B', type: 'tab', label: 'Flow B' }];
  hub.joinFlow('A', 'n1');
  hub.joinFlow('B', 'n2');
  hub.flowsStarted();
  assert.equal(hub.status().shown, 'B');
  assert.deepEqual(hub.status().flows, [{ id: 'A', label: 'Yard' }, { id: 'B', label: 'Flow B' }]);
});

test('the background files of every tab\'s scene are the ones in use', () => {
  const { hub, userDir } = setup();
  hub.joinFlow('A', 'n1');
  hub.joinFlow('B', 'n2');
  mkdirSync(join(userDir, 'physical-sandbox', 'backgrounds'), { recursive: true });
  hub.setScene({ background: { kind: 'still', name: 'a.png' } });
  hub.showFlow('B');
  hub.setScene({ background: { kind: 'still', name: 'b.png' } });
  assert.deepEqual(hub.backgroundsInUse().sort(), ['a.png', 'b.png']);
});

test('POST flow/show shows a tab\'s scene; one that has none is refused in both languages', async () => {
  const { hub, red } = setup();
  registerRoutes(red.RED, hub, { paneDir: tmp(), cacheRoot: tmp() });
  const base = await red.listen();
  try {
    hub.joinFlow('A', 'n1');
    hub.joinFlow('B', 'n2');
    const post = (id: unknown) => fetch(`${base}/physical-sandbox/flow/show`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    const ok = await post('B');
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).status.shown, 'B');
    assert.equal(hub.status().shown, 'B');
    assert.equal(red.permissions.get('POST /physical-sandbox/flow/show'), 'flows.write');
    const none = await post('nowhere');
    assert.equal(none.status, 404);
    const body = await none.json();
    assert.equal(body.reason, 'no-flow');
    assert.ok(body.message.ja && body.message.en);
  } finally {
    await red.close();
    hub.close();
  }
});
