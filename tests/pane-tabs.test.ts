// The pane's tabs (src/plugin/hub.ts, 2026-12-15, the owner): added, renamed and removed in the pane,
// each with a scene of its own; one is shown at a time, the others are parked. `ps in` and `ps out`
// name the tab they work on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub, FLOW_QUIET_MS } from '../src/plugin/hub.js';
import { registerRoutes } from '../src/plugin/routes.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'ps-tabs-'));

function setup(userDir = tmp()) {
  const red = fakeRed({ userDir });
  const clock = fakeClock();
  const hub = createHub(red.RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network in this test'); } });
  return { red, clock, hub, userDir };
}

const robot = (id: string, x = 0) => ({ id, product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [x, 0, 0], rpy: [0, 0, 0] } });
const state = (name: string, at: number, j = 1) => ({ topic: `ps/local/${name}/state`, payload: { at, joints: { j } } });
const drawn = (published: { topic: string; data: any }[]) => published.filter((p) => p.topic === 'ps-pane/state').map((p) => p.data.topic);
const ids = (hub: { scene(): { devices: { id: string }[] } }) => hub.scene().devices.map((d) => d.id);

test('there is always a tab: タブ 1 at first, shown, holding the scene there was', () => {
  const userDir = tmp();
  mkdirSync(join(userDir, 'physical-sandbox'), { recursive: true });
  writeFileSync(join(userDir, 'physical-sandbox', 'scene.json'), JSON.stringify({ site: 'yard', devices: [robot('arm')], names: { arm: 'arm' } }));
  // a flow-scenes.json of the flow tabs is not read
  writeFileSync(join(userDir, 'physical-sandbox', 'flow-scenes.json'), JSON.stringify({ shown: 'A', scenes: { B: { devices: [robot('cart')] } } }));
  const { hub, red } = setup(userDir);
  assert.deepEqual(hub.status().tabs, [{ id: 'tab-1', n: 1 }]);
  assert.equal(hub.status().shown, 'tab-1');
  assert.deepEqual(red.retained('ps-pane/status').tabs, [{ id: 'tab-1', n: 1 }]);
  assert.equal(hub.scene().site, 'yard');
  assert.deepEqual(ids(hub), ['arm']);
  assert.equal('flows' in hub.status(), false);
});

test('a tab added is タブ 2, shown at once, with an empty scene; the numbers are not used again', () => {
  const { hub } = setup();
  hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  assert.equal(hub.addTab(), 'tab-2');
  assert.equal(hub.status().shown, 'tab-2');
  assert.deepEqual(ids(hub), []);
  assert.equal(hub.addTab(), 'tab-3');
  assert.equal(hub.removeTab('tab-3'), true);
  assert.equal(hub.addTab(), 'tab-4');
  assert.deepEqual(hub.status().tabs.map((t: any) => [t.id, t.n]), [['tab-1', 1], ['tab-2', 2], ['tab-4', 3]]);
  assert.equal(hub.showTab('tab-1'), true);
  assert.deepEqual(ids(hub), ['arm']);
});

test('a tab is renamed, trimmed to 40 characters; an empty name gives its own back', () => {
  const { hub } = setup();
  assert.equal(hub.renameTab('tab-1', '  倉庫  '), true);
  assert.deepEqual(hub.status().tabs, [{ id: 'tab-1', n: 1, label: '倉庫' }]);
  hub.renameTab('tab-1', 'x'.repeat(60));
  assert.equal(hub.status().tabs[0].label!.length, 40);
  hub.renameTab('tab-1', '   ');
  assert.deepEqual(hub.status().tabs, [{ id: 'tab-1', n: 1 }]);
  assert.equal(hub.renameTab('nowhere', 'a'), false);
});

test('a tab is removed with its scene; the last one is not; the one shown gives way to the tab on its left, or its right', () => {
  const { hub } = setup();
  hub.addTab();
  hub.setScene({ devices: [robot('cart')] as any, names: { cart: 'cart' } });
  hub.addTab();
  hub.showTab('tab-2');
  assert.equal(hub.removeTab('tab-2'), true);
  assert.equal(hub.status().shown, 'tab-1');
  assert.deepEqual(hub.status().tabs.map((t: any) => t.id), ['tab-1', 'tab-3']);
  hub.removeTab('tab-1');
  assert.equal(hub.status().shown, 'tab-3', 'no tab on its left: the one on its right');
  assert.equal(hub.removeTab('tab-3'), 'last');
  assert.equal(hub.removeTab('nowhere'), false);
  assert.deepEqual(hub.status().tabs.map((t: any) => t.id), ['tab-3']);
});

test('a node joins the tab it names; with none named, the tab leftmost at the time; a tab removed leaves it with none', () => {
  const { hub } = setup();
  hub.addTab();
  assert.equal(hub.joinTab('tab-2', 'n2').id(), 'tab-2');
  const loose = hub.joinTab('', 'n0');
  assert.equal(loose.id(), 'tab-1');
  assert.equal(hub.joinTab(undefined, 'n9').id(), 'tab-1');
  const gone = hub.joinTab('tab-7', 'n7');
  assert.equal(gone.id(), null);
  hub.removeTab('tab-1');
  assert.equal(loose.id(), 'tab-2', 'the leftmost now');
  const named = hub.joinTab('tab-2', 'n3');
  hub.addTab();
  hub.removeTab('tab-2');
  assert.equal(named.id(), null);
});

test('what the hand and the tools do goes to the scene shown; a switch brings each tab\'s scene, stream and latest states back', () => {
  const { hub, red, clock } = setup();
  hub.addTab();
  hub.showTab('tab-1');
  hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  assert.equal(hub.take(state('arm', 1), 'mqtt', { source: 'n1', tab: 'tab-1' }).ok, true);
  clock.advance(200);
  assert.equal(hub.status().recorded, 1);
  hub.showTab('tab-2');
  assert.equal(hub.status().recorded, 0);
  assert.equal(red.retained('ps-pane/status').recorded, 0);
  assert.deepEqual(hub.latestStates(), []);
  assert.deepEqual(red.retained('ps-pane/snapshot'), []);
  assert.deepEqual(hub.streamBuffer(), []);
  hub.setScene({ devices: [robot('cart')] as any, names: { cart: 'cart' } });
  hub.showTab('tab-1');
  assert.deepEqual(ids(hub), ['arm']);
  assert.equal(hub.status().recorded, 1);
  assert.deepEqual(hub.latestStates().map((m) => m.topic), ['ps/local/arm/state']);
  assert.deepEqual(red.retained('ps-pane/snapshot').map((m: any) => m.topic), ['ps/local/arm/state']);
  hub.showTab('tab-2');
  assert.deepEqual(ids(hub), ['cart']);
});

test('a switch sends the panes an empty snapshot, then the scene, its snapshot and the status', () => {
  const { hub, red } = setup();
  hub.addTab();
  hub.showTab('tab-1');
  hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  hub.push(state('arm', 1), 'agent');
  hub.showTab('tab-2');
  hub.showTab('tab-1');
  const from = red.published.map((p) => p.topic).lastIndexOf('ps-pane/scene');
  assert.deepEqual(red.published[from - 1], { topic: 'ps-pane/snapshot', data: [], retain: true }, 'the other scene\'s states are let go first');
  const after = red.published.slice(from).map((p) => p.topic);
  assert.ok(after.indexOf('ps-pane/snapshot') > 0 && after.lastIndexOf('ps-pane/status') > after.indexOf('ps-pane/snapshot'));
  assert.equal(red.retained('ps-pane/snapshot').length, 1);
});

test('a state of a ps out whose tab is not shown is neither drawn nor kept, unless its tab was quiet for 5 s; one with no tab is not taken', () => {
  const { hub, red, clock } = setup();
  hub.addTab();
  hub.showTab('tab-1');
  hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  hub.take(state('arm', 1), 'mqtt', { source: 'n1', tab: 'tab-1' });
  clock.advance(100);
  assert.deepEqual(hub.take(state('cart', 1), 'mqtt', { source: 'n2', tab: 'tab-2' }), { ok: true, warning: { reason: 'no-device', name: 'cart' } });
  assert.equal(hub.status().shown, 'tab-2');
  const before = red.published.length;
  for (let i = 2; i < 12; i += 1) {
    clock.advance(1000);
    assert.deepEqual(hub.take(state('arm', i), 'mqtt', { source: 'n1', tab: 'tab-1' }), { ok: true });
    hub.take(state('cart', i), 'mqtt', { source: 'n2', tab: 'tab-2' });
  }
  assert.equal(hub.status().shown, 'tab-2');
  assert.deepEqual([...new Set(drawn(red.published.slice(before)))], ['ps/local/cart/state']);
  hub.showTab('tab-1');
  assert.equal(hub.status().recorded, 1, 'only the state that came while tab 1 was shown');
  clock.advance(1000);
  hub.take(state('cart', 20), 'mqtt', { source: 'n2', tab: 'tab-2' });
  clock.advance(FLOW_QUIET_MS - 1);
  hub.take(state('cart', 30), 'mqtt', { source: 'n2', tab: 'tab-2' });
  assert.equal(hub.status().shown, 'tab-1');
  clock.advance(FLOW_QUIET_MS);
  hub.take(state('cart', 40), 'mqtt', { source: 'n2', tab: 'tab-2' });
  assert.equal(hub.status().shown, 'tab-2');
  assert.equal(drawn(red.published).at(-1), 'ps/local/cart/state');
  // a node whose tab was removed: nothing is taken
  const now = red.published.length;
  assert.equal(hub.take(state('cart', 50), 'mqtt', { source: 'n9', tab: null }).ok, false);
  assert.deepEqual(drawn(red.published.slice(now)), []);
});

test('the broker\'s retained message and a message for another site than the tab\'s do not show a tab', () => {
  const { hub, clock } = setup();
  hub.addTab();
  hub.showTab('tab-1');
  clock.advance(10_000);
  hub.take(state('cart', 1), 'mqtt', { source: 'n2', tab: 'tab-2', retained: true });
  assert.equal(hub.status().shown, 'tab-1');
  hub.take({ topic: 'ps/elsewhere/cart/state', payload: { at: 1, joints: { j: 1 } } }, 'mqtt', { source: 'n2', tab: 'tab-2' });
  assert.equal(hub.status().shown, 'tab-1');
  hub.take({ topic: 'ps/local/cart/state', payload: 'rubbish' }, 'mqtt', { source: 'n2', tab: 'tab-2' });
  assert.equal(hub.status().shown, 'tab-1');
});

test('a switch stops the hub\'s own playback and leaves no playing line, drive marks, hits or count of the scene left', async () => {
  const { hub, red, clock } = setup();
  hub.addTab();
  hub.showTab('tab-1');
  const cart = (id: string, x: number) => ({ id, product: 'physical-sandbox/delivery:1', owner: 'viewer', parent: 'site', pose: { xyz: [x, 0, 0], rpy: [0, 0, 0] } });
  hub.setScene({ devices: [cart('a', 0), cart('b', 0.2)] as any, names: { a: 'a', b: 'b' } });
  hub.useBundles(async () => ({ dimensions: { lengthM: 0.89, widthM: 0.58, heightM: 0.353 } }));
  await hub.sizesReady();
  assert.equal(hub.status().collision.pairs.length, 1);
  hub.playMessages([{ topic: 'ps/local/a/state', payload: { at: 0, joints: { j: 0 } } }, { topic: 'ps/local/a/state', payload: { at: 60_000, joints: { j: 1 } } }], {});
  assert.ok(hub.status().playing);
  hub.showTab('tab-2');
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
  hub.showTab('tab-1');
  await hub.sizesReady();
  assert.equal(hub.status().playing, null, 'the play that was stopped does not come back');
  assert.equal(hub.status().collision.pairs.length, 1, 'the robots of tab 1 overlap as they stand');
  hub.close();
});

test('each tab keeps its own opened record; a save that ends after a switch is noted on the tab it was made for', async () => {
  const { hub } = setup();
  hub.addTab();
  hub.showTab('tab-1');
  const record = { schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, equipment: { site: { id: 'local' }, devices: [robot('arm')] }, names: { arm: 'arm' }, traces: [], markers: [], routes: [] };
  hub.open(record, { file: 'walk.json', record });
  assert.deepEqual(hub.status().opened, { file: 'walk.json' });
  hub.showTab('tab-2');
  assert.equal(hub.status().opened, null);
  hub.showTab('tab-1');
  assert.deepEqual(hub.status().opened, { file: 'walk.json' });
  await hub.exclusiveSave(async () => {
    hub.showTab('tab-2');
    hub.rebase({ ref: 'ada/walk', version: '1', latest: '1', own: true, record });
  });
  assert.equal(hub.status().opened, null, 'tab 2 did not get tab 1\'s record');
  hub.showTab('tab-1');
  assert.deepEqual(hub.status().opened, { ref: 'ada/walk', version: '1', own: true });
});

test('after a restart the tabs, their names and scenes are back and the same one is shown; scene.json stays the scene shown', () => {
  const first = setup();
  first.hub.setScene({ devices: [robot('arm')] as any, names: { arm: 'arm' } });
  first.hub.addTab();
  first.hub.renameTab('tab-2', '広場');
  first.hub.setScene({ devices: [robot('cart')] as any, names: { cart: 'cart' } });
  first.hub.addTab();
  first.hub.removeTab('tab-3');
  first.hub.showTab('tab-2');
  first.hub.close();
  const kept = JSON.parse(readFileSync(join(first.userDir, 'physical-sandbox', 'scene.json'), 'utf8'));
  assert.deepEqual(kept.devices.map((d: any) => d.id), ['cart']);
  assert.ok(existsSync(join(first.userDir, 'physical-sandbox', 'pane-tabs.json')));

  const { hub, red } = setup(first.userDir);
  assert.deepEqual(hub.status().tabs, [{ id: 'tab-1', n: 1 }, { id: 'tab-2', n: 2, label: '広場' }]);
  assert.equal(hub.status().shown, 'tab-2');
  assert.deepEqual(ids(hub), ['cart']);
  assert.deepEqual(red.retained('ps-pane/scene').devices.map((d: any) => d.id), ['cart']);
  hub.showTab('tab-1');
  assert.deepEqual(ids(hub), ['arm']);
  assert.equal(hub.addTab(), 'tab-4', 'a number used before is not used again');
});

test('the background files of every tab\'s scene are the ones in use', () => {
  const { hub, userDir } = setup();
  mkdirSync(join(userDir, 'physical-sandbox', 'backgrounds'), { recursive: true });
  hub.setScene({ background: { kind: 'still', name: 'a.png' } });
  hub.addTab();
  hub.setScene({ background: { kind: 'still', name: 'b.png' } });
  assert.deepEqual(hub.backgroundsInUse().sort(), ['a.png', 'b.png']);
  hub.removeTab('tab-2');
  assert.deepEqual(hub.backgroundsInUse(), ['a.png'], 'a tab removed takes its background with it');
});

test('the routes add, rename, show and remove tabs; GET tabs lists them; refusals in both languages', async () => {
  const { hub, red } = setup();
  registerRoutes(red.RED, hub, { paneDir: tmp(), cacheRoot: tmp() });
  const base = await red.listen();
  try {
    const post = async (path: string, body: unknown = {}) => {
      const r = await fetch(`${base}/physical-sandbox/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, json: await r.json() };
    };
    let r = await post('tabs/add');
    assert.deepEqual([r.status, r.json.id, r.json.status.shown], [200, 'tab-2', 'tab-2']);
    r = await post('tabs/rename', { id: 'tab-2', label: '広場' });
    assert.deepEqual(r.json.status.tabs[1], { id: 'tab-2', n: 2, label: '広場' });
    r = await post('tabs/show', { id: 'tab-1' });
    assert.equal(r.json.status.shown, 'tab-1');
    const listed = await (await fetch(`${base}/physical-sandbox/tabs`)).json();
    assert.deepEqual(listed, { tabs: [{ id: 'tab-1', n: 1 }, { id: 'tab-2', n: 2, label: '広場' }], shown: 'tab-1' });
    r = await post('tabs/remove', { id: 'tab-2' });
    assert.deepEqual(r.json.status.tabs, [{ id: 'tab-1', n: 1 }]);
    for (const [path, body, code, reason] of [
      ['tabs/show', { id: 'nowhere' }, 404, 'no-tab'], ['tabs/rename', { id: 'nowhere', label: 'a' }, 404, 'no-tab'],
      ['tabs/remove', { id: 'nowhere' }, 404, 'no-tab'], ['tabs/remove', { id: 'tab-1' }, 409, 'last-tab'], ['tabs/rename', { id: 'tab-1', label: 3 }, 400, 'bad-tab-name'],
    ] as const) {
      r = await post(path, body);
      assert.deepEqual([r.status, r.json.reason], [code, reason], path);
      assert.ok(r.json.message.ja && r.json.message.en);
    }
    for (const path of ['tabs/add', 'tabs/rename', 'tabs/show', 'tabs/remove']) assert.equal(red.permissions.get(`POST /physical-sandbox/${path}`), 'flows.write', path);
    assert.equal(red.permissions.get('GET /physical-sandbox/tabs'), 'flows.read');
    assert.equal(red.permissions.has('POST /physical-sandbox/flow/show'), false);
  } finally {
    await red.close();
    hub.close();
  }
});
