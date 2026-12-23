// The hub: the scene, the stream and the panes. Tests for src/plugin/hub.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub, normalizeScene, SNAPSHOT_MS } from '../src/plugin/hub.js';
import { messagesToRecord, recordToMessages } from '../src/core/stream.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'ps-hub-'));

function setup(userDir = tmp(), settings: Record<string, unknown> = {}, start?: number) {
  const red = fakeRed({ userDir });
  const clock = fakeClock(start);
  const hub = createHub(red.RED, { userDir, settings: readSettings(settings, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network in this test'); } });
  return { red, clock, hub, userDir };
}

const arm = { id: 'arm', product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } };
const box = { id: 'box', product: 'physical-sandbox/crate:1', owner: 'viewer', parent: 'site', type: 'item', shape: { sizeM: [0.2, 0.2, 0.2] }, pose: { xyz: [1, 0, 0], rpy: [0, 0, 0] } };
const states = (published: { topic: string; data: any }[]) => published.filter((p) => p.topic === 'ps-pane/state').map((p) => p.data);

test('settings: defaults, settings.js values, and PS_CATALOG_URL winning', () => {
  assert.deepEqual(readSettings(undefined, { userDir: '/u', env: {} }), { catalogBase: 'https://physicalsandbox.com', localMachineDirs: [], site: 'local' });
  assert.deepEqual(
    readSettings({ catalogBase: 'https://ps.test/', localMachineDirs: ['robots', '/abs', 3], site: 'yard' }, { userDir: '/u', env: {} }),
    { catalogBase: 'https://ps.test', localMachineDirs: ['/u/robots', '/abs'], site: 'yard' },
  );
  assert.equal(readSettings({ catalogBase: 'https://a.test' }, { userDir: '/u', env: { PS_CATALOG_URL: 'https://b.test' } }).catalogBase, 'https://b.test');
  assert.equal(readSettings({ site: 'a/b' }, { userDir: '/u', env: {} }).site, 'local');
});

test('a new hub has an empty scene on the configured site and tells the panes at once', () => {
  const { red, hub } = setup(tmp(), { site: 'yard' });
  assert.deepEqual(hub.scene(), { site: 'yard', siteFrameId: null, background: null, camera: null, floor: null, devices: [], names: {} });
  assert.deepEqual(red.retained('ps-pane/scene'), hub.scene());
  assert.deepEqual(red.retained('ps-pane/snapshot'), []);
  assert.deepEqual(red.retained('ps-pane/status'), {
    login: { signedIn: false, handle: null }, unsent: [], playing: null, agentFrames: false, recorded: 0, opened: null, defaultSite: 'yard', full: false,
    collision: { mode: 'notify', pairs: [], stopped: [], paused: false, solid: [], stops: [] },
    tabs: [{ id: 'tab-1', n: 1 }], shown: 'tab-1', feed: null,
    // The shown scene's site, and the latest message not shown for another site (2026-12-15)
    site: 'yard', otherSite: null,
    // What this hub can do for a pane that asks before it offers (2026-12-13): comparing two records
    // and the pane's 「エージェントに映像を渡す」 (2026-12-15)
    can: { open: true, compare: true, trials: true, pscom: true, agent: true },
  });
});

test('the status tells the shown scene\'s site and the latest message not shown for another site, sent at most once per site in 30 s', () => {
  const { red, hub, clock } = setup();
  const statusCount = () => red.published.filter((p) => p.topic === 'ps-pane/status').length;
  assert.equal(hub.status().site, 'local');
  assert.equal(hub.status().otherSite, null);
  const t0 = clock.now();
  /** How many times the status goes out while `fn` runs. */
  const sent = (fn: () => void): number => { const before = statusCount(); fn(); return statusCount() - before; };
  const yard = (at: number) => hub.take({ topic: 'ps/yard/arm/state', payload: { at, joints: { j: 1 } } }, 'mqtt');
  let taken: unknown;
  assert.equal(sent(() => { taken = yard(1); }), 1, 'the panes are told at once');
  assert.deepEqual(taken, { ok: false, reason: 'other-site', site: 'yard', paneSite: 'local' });
  assert.deepEqual(hub.status().otherSite, { site: 'yard', at: t0 });
  assert.deepEqual(red.retained('ps-pane/status').otherSite, { site: 'yard', at: t0 });
  // A stream of that site's states: the status holds the latest, but is not sent for it again within 30 s
  clock.advance(1000);
  assert.equal(sent(() => yard(2)), 0, 'not sent again for the same site within 30 s');
  assert.deepEqual(hub.status().otherSite, { site: 'yard', at: t0 + 1000 });
  // Another site is told at once
  clock.advance(1000);
  assert.equal(sent(() => hub.take({ topic: 'ps/farm/arm/state', payload: { at: 3, joints: { j: 1 } } }, 'mqtt')), 1);
  assert.deepEqual(red.retained('ps-pane/status').otherSite, { site: 'farm', at: t0 + 2000 });
  // 30 s after the site was last told, it is told again
  clock.advance(27_999);
  assert.equal(sent(() => yard(4)), 0, 'still within 30 s of the first');
  clock.advance(1);
  assert.equal(sent(() => yard(5)), 1);
  assert.deepEqual(red.retained('ps-pane/status').otherSite, { site: 'yard', at: t0 + 30_000 });
  // A message of the pane's site leaves it as it is; once the scene is on that site, it is not another site's
  hub.take({ topic: 'ps/local/arm/state', payload: { at: 6, joints: { j: 1 } } }, 'mqtt');
  assert.deepEqual(hub.status().otherSite, { site: 'yard', at: t0 + 30_000 });
  hub.setSite('yard');
  assert.equal(hub.status().site, 'yard');
  assert.equal(hub.status().otherSite, null);
  assert.equal(red.retained('ps-pane/status').site, 'yard');
});

test('push drops bad topics and payloads without throwing', () => {
  const { red, hub, clock } = setup();
  const bad: unknown[] = [
    null, 'ps/local/arm/state', {}, { topic: 1, payload: { at: 1 } },
    { topic: 'ps/local/arm', payload: { at: 1, joints: { j: 1 } } },
    { topic: 'xx/local/arm/state', payload: { at: 1, joints: { j: 1 } } },
    { topic: 'ps/local/arm/other', payload: { at: 1, joints: { j: 1 } } },
    { topic: 'ps/local/$arm/state', payload: { at: 1, joints: { j: 1 } } },
    { topic: `ps/local/${'a'.repeat(81)}/state`, payload: { at: 1, joints: { j: 1 } } },
    { topic: 'ps/local/__proto__/state', payload: { at: 1, joints: { j: 1 } } },
    { topic: 'ps/local/arm/state', payload: [1, 2] },
    { topic: 'ps/local/arm/state', payload: { joints: { j: 1 } } },
    { topic: 'ps/local/arm/state', payload: { at: 'soon', joints: { j: 1 } } },
    { topic: 'ps/local/arm/state', payload: 'not json' },
    { topic: 'ps/local/arm/state', payload: '[1]' },
    { topic: 'ps/local/arm/state', payload: { at: 1 } }, // a state with nothing to apply
    { topic: 'ps/local/arm/state', payload: { at: 1, big: 10n } },
  ];
  for (const message of bad) assert.equal(hub.push(message, 'mqtt'), false, JSON.stringify(message, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)));
  assert.deepEqual(states(red.published), []);
  assert.deepEqual(hub.streamBuffer(), []);
  // JSON text and a Buffer are taken as the payload they hold (their at on the hub's clock: relative-at.test.ts)
  const t0 = clock.now();
  assert.equal(hub.push({ topic: 'ps/local/arm/state', payload: '{"at":5,"joints":{"j":1}}' }, 'mqtt'), true);
  assert.equal(hub.push({ topic: 'ps/local/arm/state', payload: Buffer.from('{"at":6,"joints":{"j":2}}') }, 'mqtt'), true);
  assert.deepEqual(states(red.published).map((m) => [m.topic, m.payload, m.at, m.from]), [
    // the same sender sent { at: 1 } above (nothing to apply): 5 and 6 keep their spacing from it
    ['ps/local/arm/state', { at: t0 + 4, joints: { j: 1 } }, t0 + 4, 'mqtt'],
    ['ps/local/arm/state', { at: t0 + 5, joints: { j: 2 } }, t0 + 5, 'mqtt'],
  ]);
});

// 2026-12-03: an outside at is relative (relative-at.test.ts): an older one is shown too, the last to come wins
test('an older at from outside is still shown and kept: the last state to come is the one the panes have', () => {
  const { red, hub, clock } = setup();
  const t0 = clock.now();
  assert.equal(hub.push({ topic: 'ps/local/arm/state', payload: { at: 2000, joints: { j: 2 } } }, 'mqtt'), true);
  assert.equal(hub.push({ topic: 'ps/local/arm/state', payload: { at: 1000, joints: { j: 1 } } }, 'mqtt'), true);
  clock.advance(SNAPSHOT_MS);
  assert.equal(states(red.published).length, 2);
  assert.equal(hub.streamBuffer().length, 2);
  assert.deepEqual(red.retained('ps-pane/snapshot'), [{ topic: 'ps/local/arm/state', payload: { at: t0, joints: { j: 1 } }, at: t0 }]);
});

test('commands and events reach the panes but are neither kept in the stream nor in the snapshot', () => {
  const { red, hub, clock } = setup();
  assert.equal(hub.push({ topic: 'ps/local/arm/command', payload: { at: 1, go: 'home' } }, 'agent'), true);
  assert.equal(hub.push({ topic: 'ps/local/arm/event', payload: { at: 2, done: true } }, 'mqtt'), true);
  clock.advance(SNAPSHOT_MS);
  assert.deepEqual(states(red.published).map((m) => m.topic), ['ps/local/arm/command', 'ps/local/arm/event']);
  assert.deepEqual(hub.streamBuffer(), []);
  assert.deepEqual(red.retained('ps-pane/snapshot'), []);
});

test('the snapshot holds the latest state of every device, merged as the pane merges, at most ten times a second', () => {
  const { red, hub, clock } = setup();
  hub.setScene({ devices: [arm, box] as any, names: { arm: 'arm', box: 'box' } });
  const snapshots = () => red.published.filter((p) => p.topic === 'ps-pane/snapshot').length;
  const before = snapshots();
  const t0 = clock.now();
  hub.push({ topic: 'ps/local/arm/state', payload: { at: 10, joints: { a: 1, b: 2 } } }, 'mqtt');
  assert.equal(snapshots(), before + 1, 'the first change goes at once');
  hub.push({ topic: 'ps/local/arm/state', payload: { at: 20, joints: { b: 3 }, position: [1, 2, 0], yaw: 0.5 } }, 'mqtt');
  hub.push({ topic: 'ps/local/box/state', payload: { at: 30, parent: 'site', xyz: [1, 1, 0] } }, 'mqtt');
  assert.equal(snapshots(), before + 1, 'the next ones wait for the 100 ms');
  clock.advance(SNAPSHOT_MS);
  assert.equal(snapshots(), before + 2);
  assert.deepEqual(red.retained('ps-pane/snapshot'), [
    // each sender on the hub's clock from its first message: arm's 10 → t0, 20 → t0 + 10; box's 30 → t0
    { topic: 'ps/local/arm/state', payload: { at: t0 + 10, position: [1, 2, 0], yaw: 0.5, joints: { a: 1, b: 3 } }, at: t0 + 10 },
    { topic: 'ps/local/box/state', payload: { at: t0, parent: 'site', xyz: [1, 1, 0], type: 'item' }, at: t0 },
  ]);
  // with the stream count in the status
  assert.equal(red.retained('ps-pane/status').recorded, 3);
  hub.clearStream();
  assert.equal(red.retained('ps-pane/status').recorded, 0);
  assert.deepEqual(red.retained('ps-pane/snapshot'), [], 'clearing the stream forgets the latest states too');
  assert.equal(hub.push({ topic: 'ps/local/arm/state', payload: { at: 5, joints: { a: 0 } } }, 'mqtt'), true, 'an earlier at than before the clear is taken again');
});

test('two panes see the same scene and stream; a pane opened late gets the scene and the latest state at once', () => {
  const { red, hub, clock } = setup();
  const early = red.pane();
  hub.setScene({ devices: [arm] as any, names: { arm: 'arm' } });
  const t0 = clock.now();
  hub.push({ topic: 'ps/local/arm/state', payload: { at: 10, joints: { a: 1 } } }, 'mqtt');
  hub.push({ topic: 'ps/local/arm/state', payload: { at: 20, joints: { a: 2 } } }, 'mqtt');
  clock.advance(SNAPSHOT_MS);

  const late = red.pane();
  assert.deepEqual(late.latest('ps-pane/scene'), hub.scene());
  assert.deepEqual(late.latest('ps-pane/snapshot'), [{ topic: 'ps/local/arm/state', payload: { at: t0 + 10, joints: { a: 2 } }, at: t0 + 10 }]);
  assert.equal(late.latest('ps-pane/status').recorded, 2);
  assert.deepEqual(early.latest('ps-pane/scene'), late.latest('ps-pane/scene'));

  hub.push({ topic: 'ps/local/arm/state', payload: { at: 30, joints: { a: 3 } } }, 'mqtt');
  for (const pane of [early, late]) assert.deepEqual(pane.latest('ps-pane/state').payload, { at: t0 + 20, joints: { a: 3 } });
});

test('the scene survives a restart: a new hub on the same user directory has it, written atomically', () => {
  const userDir = tmp();
  const first = setup(userDir);
  first.hub.setScene({ site: 'yard', siteFrameId: 'sf-1', devices: [arm] as any, names: { outside: 'arm' }, streamNames: { arm: 'arm' } });
  first.hub.close();
  const dir = join(userDir, 'physical-sandbox');
  assert.deepEqual(readdirSync(dir), ['scene.json']);
  const second = setup(userDir);
  assert.deepEqual(second.hub.scene(), first.hub.scene());
  assert.deepEqual(second.red.retained('ps-pane/scene'), first.hub.scene());
});

// 2026-11-26: a record that says where it is (PS.com's anchor) brings its public background
test('opening a record with an anchor brings its public background and the orbit camera back', () => {
  const { hub } = setup(tmp());
  hub.setScene({ background: { kind: 'still', name: 'x.png' }, camera: { intr: { fx: 1 }, extr: { R: [] } } });
  const scene = hub.open({ ...twoDeviceRecord, anchor: { lat: 42.65132, lon: 143.18545, bearingDeg: 90 } }, { file: 'placed', record: twoDeviceRecord });
  assert.deepEqual(scene.background, { kind: 'geo', lat: 42.65132, lon: 143.18545, bearingDeg: 90 });
  assert.equal(scene.camera, null);
});

test('a background whose file is gone is not restored; one whose file is there is', () => {
  const userDir = tmp();
  const first = setup(userDir);
  first.hub.setScene({ background: { kind: 'still', name: 'site.png' } });
  assert.equal(setup(userDir).hub.scene().background, null);
  mkdirSync(join(userDir, 'physical-sandbox', 'backgrounds'), { recursive: true });
  writeFileSync(join(userDir, 'physical-sandbox', 'backgrounds', 'site.png'), 'png');
  assert.deepEqual(setup(userDir).hub.scene().background, { kind: 'still', name: 'site.png' });
});

test('a scene kept with a splat or usd background comes back after a restart, and is dropped when its file is gone', () => {
  const userDir = tmp();
  const dir = join(userDir, 'physical-sandbox', 'backgrounds');
  mkdirSync(dir, { recursive: true });
  for (const background of [{ kind: 'splat', name: 'room.spz' }, { kind: 'usd', name: 'aisle.usdz' }] as const) {
    writeFileSync(join(dir, background.name), 'bytes');
    setup(userDir).hub.setScene({ background });
    const again = setup(userDir).hub;
    assert.deepEqual(again.scene().background, background);
    assert.deepEqual(again.backgroundsInUse(), [background.name]);
    rmSync(join(dir, background.name));
    assert.equal(setup(userDir).hub.scene().background, null);
  }
  // A kind the hub does not know is not restored
  setup(userDir).hub.setScene({ background: { kind: 'mesh', name: 'x.obj' } as any });
  assert.equal(setup(userDir).hub.scene().background, null);
});

test('a scene.json that is not one gives an empty scene', () => {
  const userDir = tmp();
  mkdirSync(join(userDir, 'physical-sandbox'), { recursive: true });
  writeFileSync(join(userDir, 'physical-sandbox', 'scene.json'), '{not json');
  assert.deepEqual(setup(userDir).hub.scene().devices, []);
});

const twoDeviceRecord = {
  schemaVersion: 3,
  frame: { frameId: 'site', up: '+Y', unit: 'm' },
  markers: [],
  equipment: { site: { id: 'local' }, devices: [arm, box] },
  names: { arm: 'arm', box: 'box' },
  traces: [
    { deviceId: 'arm', samples: [{ t: 0, joints: { j: 0 } }, { t: 0.5, joints: { j: 0.5 } }, { t: 1, joints: { j: 1 } }] },
    { deviceId: 'box', samples: [{ t: 0, position: [1, 0, 0] }, { t: 0.25, position: [1.5, 0, 0] }] },
  ],
  routes: [],
};

test('playing a record sends its states in time order, each when it falls due, then ends', () => {
  const { red, hub, clock } = setup();
  hub.open(twoDeviceRecord, { file: 'two.record.json', record: twoDeviceRecord });
  const start = clock.now();
  const played = hub.play(twoDeviceRecord, { source: 'two.record.json' });
  assert.deepEqual(played, { count: 5, duration: 1 });
  assert.deepEqual(red.retained('ps-pane/status').playing, { source: 'two.record.json', t: 0, duration: 1 });
  const sent = () => states(red.published).map((m) => [m.topic.split('/')[2], m.at - start, m.from]);
  assert.deepEqual(sent(), [['arm', 0, 'record'], ['box', 0, 'record']]);
  clock.advance(249);
  assert.equal(sent().length, 2, 'nothing before it falls due');
  clock.advance(1);
  assert.deepEqual(sent().slice(2), [['box', 250, 'record']]);
  clock.advance(750);
  assert.deepEqual(sent(), [
    ['arm', 0, 'record'], ['box', 0, 'record'], ['box', 250, 'record'], ['arm', 500, 'record'], ['arm', 1000, 'record'],
  ]);
  assert.equal(red.retained('ps-pane/status').playing, null);
  assert.equal(clock.pending(), 0, 'nothing is left waiting');
  // the stream holds the opened record on its own time (loaded when it was opened), never what was played
  assert.deepEqual(hub.streamBuffer(), recordToMessages(twoDeviceRecord).messages);
  assert.deepEqual(messagesToRecord(hub.scene(), hub.streamBuffer()).record.traces, twoDeviceRecord.traces);
  assert.deepEqual(states(red.published)[4].payload, { at: start + 1000, joints: { j: 1 } });
});

test('stop ends a play; loop goes round again; speed 2 plays in half the time', () => {
  const { red, hub, clock } = setup();
  hub.open(twoDeviceRecord, { file: 'two', record: twoDeviceRecord });
  hub.play(twoDeviceRecord, { speed: 2 });
  clock.advance(250);
  assert.equal(states(red.published).length, 4, 'arm at 0.5 s is due at 250 ms');
  hub.stop();
  clock.advance(5000);
  assert.equal(states(red.published).length, 4);
  assert.equal(red.retained('ps-pane/status').playing, null);

  const count = states(red.published).length;
  hub.play(twoDeviceRecord, { loop: true });
  clock.advance(1000);
  assert.equal(states(red.published).length - count, 5 + 2, 'one round, and the next has begun');
  assert.notEqual(red.retained('ps-pane/status').playing, null);
  hub.stop();
  hub.close();
  assert.equal(clock.pending(), 0);
});

test('opening a record takes its devices, names and floor, keeps the background, loads its states as the stream', () => {
  const { red, hub } = setup();
  hub.setScene({ background: { kind: 'still', name: 'x.png' }, camera: { intr: { fx: 1 }, extr: { R: [] } } });
  hub.push({ topic: 'ps/local/old/state', payload: { at: 1, joints: { j: 1 } } }, 'mqtt');
  const floor = { source: 'corners', corners: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: 3 }, { x: 0, y: 0, z: 3 }] };
  const scene = hub.open({ ...twoDeviceRecord, floor, siteFrameId: 'sf-9' }, { ref: 'ada/walk', version: '2', latest: '2', own: true, record: twoDeviceRecord });
  assert.deepEqual(scene.devices.map((d) => d.id), ['arm', 'box']);
  assert.deepEqual(scene.names, { arm: 'arm', box: 'box' });
  assert.deepEqual(scene.background, { kind: 'still', name: 'x.png' });
  assert.equal(scene.camera, null, 'a camera fitted to another floor no longer fits');
  assert.deepEqual(scene.floor?.edgesM, [4, 3]);
  assert.equal(scene.siteFrameId, 'sf-9');
  assert.equal(hub.floorIsKnown(), true);
  assert.deepEqual(hub.streamBuffer(), recordToMessages(twoDeviceRecord).messages, 'the old stream is gone; the record\'s states are on its own time');
  assert.equal(red.retained('ps-pane/status').recorded, 5);
  assert.deepEqual(red.retained('ps-pane/snapshot'), []);
  assert.deepEqual(red.retained('ps-pane/status').opened, { ref: 'ada/walk', version: '2', own: true });
});

test('a kept copy shows in the status as unsent', () => {
  const userDir = tmp();
  const dir = join(userDir, 'physical-sandbox', 'unsent');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'walk.record.json'), '{}');
  writeFileSync(join(dir, 'walk.send.json'), JSON.stringify({ ref: 'walk', mode: 'new', base: null }));
  const { red } = setup(userDir);
  assert.deepEqual(red.retained('ps-pane/status').unsent, [{ name: 'walk', ref: 'walk', mode: 'new', file: join(dir, 'walk.record.json') }]);
  assert.ok(existsSync(join(dir, 'walk.send.json')));
});

test('played messages never go into the stream again: half a play, speed 2 and loops leave the opened record as it was', () => {
  const { hub, clock } = setup();
  hub.open(twoDeviceRecord, { file: 'two', record: twoDeviceRecord });
  const loaded = hub.streamBuffer();
  hub.play(twoDeviceRecord);
  clock.advance(400);
  hub.stop();
  assert.deepEqual(hub.streamBuffer(), loaded, 'half a play');
  hub.play(twoDeviceRecord, { speed: 2 });
  clock.advance(2000);
  assert.deepEqual(hub.streamBuffer(), loaded, 'speed 2');
  hub.play(twoDeviceRecord, { loop: true });
  clock.advance(3500);
  hub.stop();
  assert.deepEqual(hub.streamBuffer(), loaded, 'three rounds and a half');
  // a record's message pushed from outside is a played one as well
  assert.equal(hub.push({ topic: 'ps/local/arm/state', payload: { at: clock.now() + 1, joints: { j: 9 } } }, 'record'), true);
  assert.deepEqual(hub.streamBuffer(), loaded);
  hub.close();
});

test('a live or agent state while a record is open takes the place of that device\'s loaded states only', () => {
  const { hub, clock } = setup();
  hub.open(twoDeviceRecord, { file: 'two', record: twoDeviceRecord });
  const at = clock.now();
  hub.push({ topic: 'ps/local/arm/state', payload: { at, joints: { j: 2 } } }, 'mqtt');
  hub.push({ topic: 'ps/local/arm/state', payload: { at: at + 500, joints: { j: 3 } } }, 'agent');
  const buffer = hub.streamBuffer();
  assert.deepEqual(buffer.filter((m) => m.topic === 'ps/local/box/state'), recordToMessages(twoDeviceRecord).messages.filter((m) => m.topic === 'ps/local/box/state'));
  assert.deepEqual(buffer.filter((m) => m.topic === 'ps/local/arm/state').map((m) => m.at), [at, at + 500]);
  const traces = messagesToRecord(hub.scene(), buffer).record.traces;
  assert.deepEqual(traces, [
    { deviceId: 'arm', samples: [{ t: 0, joints: { j: 2 } }, { t: 0.5, joints: { j: 3 } }] },
    twoDeviceRecord.traces[1],
  ]);
});

test('the status keeps the unsent list and the login it last read, until it is told to read them again', () => {
  const userDir = tmp();
  const { red, hub } = setup(userDir);
  const dir = join(userDir, 'physical-sandbox', 'unsent');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'walk.record.json'), '{}');
  writeFileSync(join(dir, 'walk.send.json'), JSON.stringify({ ref: 'walk', mode: 'new', base: null }));
  hub.push({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } } }, 'mqtt'); // publishes the status
  assert.equal(red.retained('ps-pane/status').recorded, 1);
  assert.deepEqual(red.retained('ps-pane/status').unsent, [], 'no file is read for a status about the stream');
  hub.refreshStatus();
  assert.deepEqual(red.retained('ps-pane/status').unsent, [{ name: 'walk', ref: 'walk', mode: 'new', file: join(dir, 'walk.record.json') }]);
});

test('a scene\'s background name with a path separator or .. is not taken', () => {
  for (const name of ['../x.png', 'a/b.png', 'a\\b.png', '..', 'x..png']) {
    assert.equal(normalizeScene({ background: { kind: 'still', name } }, 'local').background, null, name);
  }
  assert.deepEqual(normalizeScene({ background: { kind: 'still', name: 'site photo.png' } }, 'local').background, { kind: 'still', name: 'site photo.png' });
});

test("the pane's camera as a background is kept as the kind alone", () => {
  assert.deepEqual(normalizeScene({ background: { kind: 'camera', name: 'x', deviceId: 'abc' } }, 'local').background, { kind: 'camera' });
});

test('a public background is taken by its place, checked; anything else on it is dropped', () => {
  assert.deepEqual(normalizeScene({ background: { kind: 'geo', lat: 42.65132, lon: 143.18545, bearingDeg: 450, name: 'x' } }, 'local').background,
    { kind: 'geo', lat: 42.65132, lon: 143.18545, bearingDeg: 90 });
  for (const bg of [{ kind: 'geo', lat: 95, lon: 0 }, { kind: 'geo', lat: '42', lon: 143 }, { kind: 'geo' }]) {
    assert.equal(normalizeScene({ background: bg }, 'local').background, null, JSON.stringify(bg));
  }
});

test('a message for another site than the scene\'s moves nothing: not sent, not counted, not kept, not in the snapshot', () => {
  const { red, hub, clock } = setup(tmp(), { site: 'yard' });
  for (const kind of ['state', 'command', 'event']) {
    assert.equal(hub.push({ topic: `ps/local/arm/${kind}`, payload: { at: 1, joints: { j: 1 } } }, 'mqtt'), false, kind);
  }
  clock.advance(SNAPSHOT_MS);
  assert.deepEqual(states(red.published), []);
  assert.deepEqual(hub.streamBuffer(), []);
  assert.equal(hub.status().recorded, 0);
  assert.deepEqual(red.retained('ps-pane/snapshot'), []);
  assert.equal(hub.push({ topic: 'ps/yard/arm/state', payload: { at: 1, joints: { j: 1 } } }, 'mqtt'), true);
  assert.equal(hub.status().defaultSite, 'yard', 'the status says the plugin\'s site');
});

test('a full stream says so in the status: later live states move the panes but are not kept', () => {
  const userDir = tmp();
  const red = fakeRed({ userDir });
  const clock = fakeClock();
  const hub = createHub(red.RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock, streamMax: 3, fetchImpl: async () => { throw new Error('no network'); } });
  for (let at = 1; at <= 3; at += 1) hub.push({ topic: 'ps/local/arm/state', payload: { at, joints: { j: at } } }, 'mqtt');
  assert.equal(hub.status().full, true);
  assert.equal(hub.push({ topic: 'ps/local/arm/state', payload: { at: 4, joints: { j: 4 } } }, 'mqtt'), true);
  assert.equal(hub.streamBuffer().length, 3);
  assert.equal(states(red.published).at(-1).payload.joints.j, 4);
  clock.advance(SNAPSHOT_MS);
  assert.equal(red.retained('ps-pane/status').full, true);
  hub.clearStream();
  assert.equal(hub.status().full, false);
});

// ---- the agent's messages (playMessages) ----

test('playMessages plays the agent\'s messages from now, their at taken from the first one; bad ones by index, another site\'s skipped', () => {
  const { red, hub, clock } = setup();
  hub.open(twoDeviceRecord, { file: 'two', record: twoDeviceRecord });
  const start = clock.now();
  const played = hub.playMessages([
    { topic: 'ps/local/arm/state', payload: { at: 5066, joints: { j: 0.2 } } },
    { topic: 'ps/local/arm/state', payload: { at: 5000, joints: { j: 0.1 } } },
    'not a message',
    { topic: 'ps/local/arm', payload: { at: 1, joints: { j: 1 } } },
    { topic: 'ps/local/arm/state', payload: { joints: { j: 1 } } },
    { topic: 'ps/local/arm/state', payload: { at: 5033, joints: 'up' } },
    { topic: 'ps/yard/arm/state', payload: { at: 5000, joints: { j: 1 } } },
    { topic: 'ps/local/box/state', payload: JSON.stringify({ at: 5033, type: 'item', parent: 'site', xyz: [2, 0, 0] }) },
    { topic: 'ps/local/ghost/state', payload: { at: 5066, joints: { j: 1 } } },
  ], {});
  assert.deepEqual(played.invalid.map((p) => p.index), [2, 3, 4, 5]);
  for (const p of played.invalid) assert.ok(typeof p.reason === 'string' && p.reason.length > 5, JSON.stringify(p));
  assert.match(played.invalid[1].reason, /topic/);
  assert.match(played.invalid[2].reason, /\bat\b/);
  assert.match(played.invalid[3].reason, /joints|position/);
  assert.deepEqual(played.otherSite, [{ index: 6, site: 'yard' }]);
  assert.deepEqual(played.unknownNames, ['ghost'], 'no device answers to it: it is played, and said');
  assert.deepEqual([played.count, played.duration], [4, 0.066]);
  assert.deepEqual(red.retained('ps-pane/status').playing, { source: 'agent', t: 0, duration: 0.066 });
  const sent = () => states(red.published).map((m) => [m.topic.split('/')[2], m.at - start, m.from]);
  assert.deepEqual(sent(), [['arm', 0, 'agent']]);
  clock.advance(33);
  assert.deepEqual(sent().slice(1), [['box', 33, 'agent']]);
  clock.advance(33);
  assert.deepEqual(sent().slice(2), [['arm', 66, 'agent'], ['ghost', 66, 'agent']]);
  assert.equal(red.retained('ps-pane/status').playing, null, 'it ends');
  // the agent's states are kept, on the clock, and take the place of the opened record's traces
  assert.deepEqual(hub.liveBuffer().map((m) => [m.topic, m.at - start]), [
    ['ps/local/arm/state', 0], ['ps/local/box/state', 33], ['ps/local/arm/state', 66], ['ps/local/ghost/state', 66],
  ]);
  assert.deepEqual(hub.streamBuffer().length, 4);
});

test('playMessages looping keeps the agent\'s messages once; stop ends it, and a record played or opened stops it too', () => {
  const { red, hub, clock } = setup();
  const wave = [0, 100, 200].map((at, i) => ({ topic: 'ps/local/arm/state', payload: { at, joints: { j: i / 10 } } }));
  const played = hub.playMessages(wave, { loop: true });
  assert.equal(played.count, 3);
  clock.advance(1000);
  assert.ok(states(red.published).length >= 12, 'several rounds have gone to the panes');
  assert.equal(hub.streamBuffer().length, 3, 'kept once, not once a round');
  assert.equal(hub.status().playing?.source, 'agent');
  hub.stop();
  assert.equal(hub.status().playing, null);
  const count = states(red.published).length;
  clock.advance(1000);
  assert.equal(states(red.published).length, count, 'nothing after stop');

  hub.playMessages(wave, { loop: true, speed: 2 });
  clock.advance(60);
  assert.equal(states(red.published).length - count, 2, 'at speed 2, the state at 100 ms goes at 50 ms');
  hub.play(twoDeviceRecord);
  assert.equal(hub.status().playing?.source, 'record');
  hub.stop();
  hub.playMessages(wave, { loop: true });
  hub.open(twoDeviceRecord, { file: 'two', record: twoDeviceRecord });
  assert.equal(hub.status().playing, null);
  hub.close();
  assert.equal(clock.pending(), 0);
});

test('playMessages with nothing playable plays nothing and leaves a play under way as it is', () => {
  const { hub } = setup();
  hub.playMessages([{ topic: 'ps/local/arm/state', payload: { at: 0, joints: { j: 0 } } }, { topic: 'ps/local/arm/state', payload: { at: 1000, joints: { j: 1 } } }], {});
  const played = hub.playMessages([{ topic: 'nope' }], {});
  assert.deepEqual([played.count, played.duration, played.invalid.length], [0, 0, 1]);
  assert.equal(hub.status().playing?.source, 'agent');
  hub.close();
});

test('a 60 s stream of 30 states a second with 16 joints is scheduled without holding the event loop for more than 50 ms at a time', () => {
  // Measured so that a busy machine (the whole suite in parallel, a GC pause) does not decide it:
  // three tries, and the best one counts: its scheduling and its longest tick must each be under
  // 50 ms (a stall of the process in one try is not the hub's).
  const joints = (k: number) => Object.fromEntries(Array.from({ length: 16 }, (_, j) => [`joint_${j + 1}`, Math.round(Math.sin(k / 10 + j) * 1000) / 1000]));
  const messages = Array.from({ length: 60 * 30 }, (_, k) => ({ topic: 'ps/local/openarm-1/state', payload: { at: Math.round(k * 1000 / 30), joints: joints(k) } }));
  let scheduling = Infinity;
  let longest = Infinity;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const userDir = tmp();
    const red = fakeRed({ userDir });
    const clock = fakeClock();
    // Every timer the hub sets is timed while it runs
    const timed: number[] = [];
    const timedClock: typeof clock = {
      ...clock,
      setTimeout: (fn: () => void, ms: number) => clock.setTimeout(() => {
        const t0 = performance.now();
        fn();
        timed.push(performance.now() - t0);
      }, ms),
    };
    const hub = createHub(red.RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock: timedClock, fetchImpl: async () => { throw new Error('no network'); } });
    const t0 = performance.now();
    const played = hub.playMessages(messages, {});
    const took = performance.now() - t0;
    assert.equal(played.count, 1800);
    for (let t = 0; t <= 60_000; t += 33) clock.advance(33);
    assert.equal(hub.status().playing, null, 'played to the end');
    assert.equal(hub.streamBuffer().length, 1800);
    hub.close();
    assert.ok(timed.length > 100, 'the ticks were timed');
    scheduling = Math.min(scheduling, took);
    longest = Math.min(longest, Math.max(...timed));
  }
  assert.ok(scheduling < 50, `scheduling held the loop for ${scheduling.toFixed(1)} ms (best of three)`);
  assert.ok(longest < 50, `one tick held the loop for ${longest.toFixed(1)} ms (the smallest longest tick of three tries)`);
});

test('each playMessages takes the place of the agent\'s last attempt (live and loaded states stay); append keeps both', () => {
  const { hub, clock } = setup();
  hub.open(twoDeviceRecord, { file: 'two', record: twoDeviceRecord });
  const loaded = recordToMessages(twoDeviceRecord).messages;
  const at = clock.now();
  hub.push({ topic: 'ps/local/live/state', payload: { at, joints: { j: 7 } } }, 'mqtt');
  const attempt = (topic: string, j: number) => [{ topic, payload: { at: 0, joints: { j } } }, { topic, payload: { at: 100, joints: { j: j + 1 } } }];
  hub.playMessages(attempt('ps/local/arm/state', 1), {});
  clock.advance(200);
  assert.deepEqual(hub.streamBuffer().filter((m) => m.topic === 'ps/local/arm/state').map((m) => m.payload.joints), [{ j: 1 }, { j: 2 }]);

  // attempt B moves another device: A is gone, the arm's record trace is back, the live state stays
  hub.playMessages([{ topic: 'ps/local/box/state', payload: { at: 0, type: 'item', parent: 'site', xyz: [3, 0, 0] } }], {});
  clock.advance(200);
  const buffer = hub.streamBuffer();
  assert.deepEqual(buffer.filter((m) => m.topic === 'ps/local/arm/state'), loaded.filter((m) => m.topic === 'ps/local/arm/state'));
  assert.deepEqual(hub.liveBuffer().map((m) => m.topic), ['ps/local/live/state', 'ps/local/box/state']);

  // append: both attempts are kept
  hub.playMessages(attempt('ps/local/arm/state', 5), { append: true });
  clock.advance(200);
  assert.deepEqual(hub.liveBuffer().map((m) => m.topic), ['ps/local/live/state', 'ps/local/box/state', 'ps/local/arm/state', 'ps/local/arm/state']);
  // a call with nothing to play changes nothing
  hub.playMessages([{ topic: 'nope' }], {});
  assert.equal(hub.liveBuffer().length, 4);
  hub.close();
});

test('the agent\'s states are kept on the times it wrote, whatever the speed they were played at', () => {
  const { hub, clock } = setup();
  const start = clock.now();
  hub.playMessages([0, 100, 200].map((at) => ({ topic: 'ps/local/arm/state', payload: { at, joints: { j: at } } })), { speed: 2 });
  clock.advance(100);
  assert.equal(hub.status().playing, null, 'played in half the time');
  assert.deepEqual(hub.liveBuffer().map((m) => [m.at - start, m.payload.at - start]), [[0, 0], [100, 100], [200, 200]]);
  hub.close();
});

// ---- collisions (2026-12-01) ----

const DELIVERY = 'physical-sandbox/delivery:1';
const deliverySize = async () => ({ dimensions: { lengthM: 0.89, widthM: 0.58, heightM: 0.353 } });
const robot = (id: string, xyz: number[], extra: Record<string, unknown> = {}) =>
  ({ id, product: DELIVERY, owner: 'viewer', parent: 'site', pose: { xyz, rpy: [0, 0, 0] }, ...extra });

/** Two delivery robots, a at the origin and b 1 m along x (apart), their sizes read, every event heard. */
async function twoRobots(extra: { devices?: unknown[]; names?: Record<string, string> } = {}) {
  // From 0: moveTo's at is then the hub's own time (see moveTo)
  const s = setup(tmp(), {}, 0);
  s.hub.setScene({ devices: [robot('a', [0, 0, 0]), robot('b', [1, 0, 0]), ...(extra.devices ?? [])] as any, names: { a: 'a', b: 'b', ...extra.names } });
  s.hub.useBundles(deliverySize);
  await s.hub.sizesReady();
  const events: any[] = [];
  s.hub.onEvent((e) => events.push(e));
  return { ...s, events };
}
/**
 * A live state from a robot whose clock is the hub's: the hub's clock is moved on to `at` first, so the
 * at it keeps (an outside at is put on the hub's clock: relative-at.test.ts) is `at` itself.
 */
const moveTo = (hub: any, name: string, at: number, position: number[]) => {
  if (at > hub.clock.now()) hub.clock.advance(at - hub.clock.now());
  return hub.push({ topic: `ps/local/${name}/state`, payload: { at, position, yaw: 0 } }, 'mqtt');
};

test('a live state that moves a robot into another makes a hit for both, and a clear when it leaves', async () => {
  const { hub, events } = await twoRobots();
  assert.equal(moveTo(hub, 'b', 500, [1, 0, 0]), true);
  assert.deepEqual(events, [], 'apart: nothing');
  assert.equal(moveTo(hub, 'a', 1000, [0.3, 0, 0]), true);
  assert.deepEqual(events, [
    { topic: 'ps/local/a/event', payload: { at: 1000, event: 'hit', with: 'b', kind: 'robot' } },
    { topic: 'ps/local/b/event', payload: { at: 1000, event: 'hit', with: 'a', kind: 'robot' } },
  ]);
  assert.deepEqual(hub.status().collision.pairs, [['a', 'b']]);
  events.length = 0;
  moveTo(hub, 'a', 2000, [5, 0, 0]);
  assert.deepEqual(events, [
    { topic: 'ps/local/a/event', payload: { at: 2000, event: 'clear', with: 'b', kind: 'robot' } },
    { topic: 'ps/local/b/event', payload: { at: 2000, event: 'clear', with: 'a', kind: 'robot' } },
  ]);
  assert.deepEqual(hub.status().collision.pairs, []);
});

test('a robot that has had no state yet is hit where it was placed', async () => {
  const { hub, events } = await twoRobots();
  moveTo(hub, 'a', 1000, [0.3, 0, 0]);
  assert.deepEqual(events, [
    { topic: 'ps/local/a/event', payload: { at: 1000, event: 'hit', with: 'b', kind: 'robot' } },
    { topic: 'ps/local/b/event', payload: { at: 1000, event: 'hit', with: 'a', kind: 'robot' } },
  ]);
  assert.deepEqual(hub.status().collision.pairs, [['a', 'b']]);
});

test('mode off checks nothing', async () => {
  const { hub, events } = await twoRobots();
  assert.equal(hub.setCollisionMode('off'), 'off');
  assert.equal(hub.collisionMode(), 'off');
  moveTo(hub, 'a', 1000, [0.3, 0, 0]);
  assert.deepEqual(events, []);
  assert.deepEqual(hub.status().collision.pairs, []);
  assert.equal(hub.status().collision.mode, 'off');
});

test('a robot whose size cannot be read is left out', async () => {
  const { hub, events } = await twoRobots();
  hub.useBundles(async () => null);
  await hub.sizesReady();
  moveTo(hub, 'a', 1000, [0.3, 0, 0]);
  assert.deepEqual(events, []);
  assert.deepEqual(hub.status().collision.pairs, []);
});

test('an item and a robot on its parent are left out', async () => {
  const { hub, events } = await twoRobots({
    devices: [
      { id: 'crate', product: 'physical-sandbox/crate:1', owner: 'viewer', parent: 'site', type: 'item', pose: { xyz: [0.3, 0, 0], rpy: [0, 0, 0] } },
      robot('rider', [0, 0, 0], { parent: 'a' }), // on a from the start
    ],
    names: { crate: 'crate', rider: 'rider' },
  });
  // b far away: only the item and the robot on a are where a goes (or is)
  moveTo(hub, 'b', 500, [5, 0, 0]);
  moveTo(hub, 'a', 1000, [0.3, 0, 0]);
  assert.deepEqual(events, []);
  assert.deepEqual(hub.status().collision.pairs, []);
});

test('events are not kept in the record', async () => {
  const { hub, events } = await twoRobots();
  moveTo(hub, 'a', 1000, [0.3, 0, 0]);
  assert.equal(events.length, 2);
  assert.deepEqual(hub.liveBuffer().filter((m) => m.topic.endsWith('/event')), []);
  assert.deepEqual(hub.liveBuffer().map((m) => m.topic), ['ps/local/a/state']);
});

test('the mode is kept across a restart, and a bad one is refused', () => {
  const userDir = tmp();
  const first = setup(userDir);
  assert.equal(first.hub.collisionMode(), 'notify');
  assert.equal(first.hub.setCollisionMode('stopAll'), 'stopAll');
  assert.throws(() => first.hub.setCollisionMode('stop'), RangeError);
  assert.equal(first.hub.collisionMode(), 'stopAll');
  first.hub.close();
  assert.deepEqual(JSON.parse(readFileSync(join(userDir, 'physical-sandbox', 'collision.json'), 'utf8')), { mode: 'stopAll' });
  const second = setup(userDir);
  assert.equal(second.hub.collisionMode(), 'stopAll');
  // A collision.json that is not one gives the default
  writeFileSync(join(userDir, 'physical-sandbox', 'collision.json'), '{ broken');
  assert.equal(setup(userDir).hub.collisionMode(), 'notify');
});

test('opening a record of another site clears the pairs on the site they were on', async () => {
  const { hub, events } = await twoRobots();
  moveTo(hub, 'a', 1000, [0.3, 0, 0]);
  events.length = 0;
  const { record } = messagesToRecord({ ...hub.scene(), site: 'yard', devices: [], names: {} }, []);
  hub.open(record, { file: 'yard.record.json', record });
  assert.equal(hub.scene().site, 'yard');
  assert.deepEqual(events.map((e) => [e.topic, e.payload.event, e.payload.with]), [
    ['ps/local/a/event', 'clear', 'b'],
    ['ps/local/b/event', 'clear', 'a'],
  ]);
  assert.deepEqual(hub.status().collision.pairs, []);
});

test('switching the mode to off sends the clears', async () => {
  const { hub, events } = await twoRobots();
  moveTo(hub, 'a', 1000, [0.3, 0, 0]);
  events.length = 0;
  hub.setCollisionMode('off');
  assert.deepEqual(events.map((e) => [e.topic, e.payload.event, e.payload.with]), [
    ['ps/local/a/event', 'clear', 'b'],
    ['ps/local/b/event', 'clear', 'a'],
  ]);
  assert.deepEqual(hub.status().collision.pairs, []);
});

test('a size reader that throws means no size, with no unhandled rejection', async () => {
  const rejections: unknown[] = [];
  const note = (e: unknown) => rejections.push(e);
  process.on('unhandledRejection', note);
  try {
    const { hub } = setup();
    hub.setScene({ devices: [robot('a', [0, 0, 0]), robot('b', [1, 0, 0])] as any, names: { a: 'a', b: 'b' } });
    hub.useBundles(async () => { throw new Error('catalog down'); });
    await hub.sizesReady();
    const events: any[] = [];
    hub.onEvent((e) => events.push(e));
    moveTo(hub, 'a', 1000, [0.3, 0, 0]);
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(events, []);
    assert.deepEqual(rejections, []);
  } finally {
    process.off('unhandledRejection', note);
  }
});

test('a failed read keeps the size already known for that robot', async () => {
  const { hub, events } = await twoRobots();
  hub.useBundles(async () => { throw new Error('catalog down'); });
  await hub.sizesReady();
  moveTo(hub, 'a', 1000, [0.3, 0, 0]);
  assert.deepEqual(events.map((e) => [e.topic, e.payload.event]), [['ps/local/a/event', 'hit'], ['ps/local/b/event', 'hit']]);
});

test('a size read that ends after close does nothing', async () => {
  const { hub } = setup();
  hub.setScene({ devices: [robot('a', [0, 0, 0]), robot('b', [0.3, 0, 0])] as any, names: { a: 'a', b: 'b' } });
  let finish!: () => void;
  const gate = new Promise<void>((done) => { finish = done; });
  hub.useBundles(async () => { await gate; return deliverySize(); });
  const events: any[] = [];
  hub.onEvent((e) => events.push(e));
  hub.close();
  finish();
  await hub.sizesReady();
  assert.deepEqual(events, [], 'the overlapping robots are not checked after close');
  assert.deepEqual(hub.status().collision.pairs, []);
});

// ---- stopRobot (2026-12-01) ----

/** a at x −3 and b at the origin (as in the tests above), c 5 m off along y; mode stopRobot, sizes read, every event heard. */
async function threeRobots(a: number[] = [-3, 0, 0], b: number[] = [0, 0, 0]) {
  const s = setup(tmp(), {}, 0);
  s.hub.setScene({ devices: [robot('a', a), robot('b', b), robot('c', [0, 5, 0])] as any, names: { a: 'a', b: 'b', c: 'c' } });
  s.hub.useBundles(deliverySize);
  await s.hub.sizesReady();
  s.hub.setCollisionMode('stopRobot');
  const events: any[] = [];
  s.hub.onEvent((e) => events.push(e));
  return { ...s, events };
}
const r1 = (v: number) => Math.round(v * 10) / 10;
/** a moving along x from −3 to 3 and c from 0 to 6 (y 5), every 0.1 s, 0.1 m a step. */
function crossingRecord(scene: any) {
  const messages: any[] = [];
  for (let i = 0; i <= 60; i += 1) {
    messages.push({ topic: 'ps/local/a/state', payload: { at: i * 100, position: [r1(-3 + i * 0.1), 0, 0], yaw: 0 }, at: i * 100 });
    messages.push({ topic: 'ps/local/c/state', payload: { at: i * 100, position: [r1(i * 0.1), 5, 0], yaw: 0 }, at: i * 100 });
  }
  return messagesToRecord(scene, messages).record;
}
const lastX = (published: { topic: string; data: any }[], name: string) =>
  states(published).filter((m) => m.topic === `ps/local/${name}/state` && Array.isArray(m.payload.position)).at(-1)?.payload.position[0];

test('a played robot stops just before the one it would hit, and the others play to the end', async () => {
  const { red, hub, clock } = await threeRobots();
  hub.play(crossingRecord(hub.scene()));
  clock.advance(7000);
  assert.ok(lastX(red.published, 'a') < -0.89, `a stopped at ${lastX(red.published, 'a')}`);
  assert.equal(lastX(red.published, 'c'), 6);
  assert.equal(hub.status().playing, null);
});

test('the stop is told once, with stopped on the one that stopped', async () => {
  const { hub, clock, events } = await threeRobots();
  hub.play(crossingRecord(hub.scene()));
  clock.advance(3000);
  assert.deepEqual(events.map((e) => [e.topic, e.payload.event, e.payload.with, e.payload.stopped]), [
    ['ps/local/a/event', 'hit', 'b', true],
    ['ps/local/b/event', 'hit', 'a', undefined],
  ]);
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }]);
  clock.advance(4000);
  assert.deepEqual(events.slice(2).map((e) => [e.topic, e.payload.event, e.payload.with]), [
    ['ps/local/a/event', 'clear', 'b'],
    ['ps/local/b/event', 'clear', 'a'],
  ]);
  assert.deepEqual(hub.status().collision.stopped, []);
});

test('a played state with joints only is held too once its robot is stopped', async () => {
  const { red, hub, clock } = await threeRobots();
  hub.play(crossingRecord(hub.scene()));
  clock.advance(3000);
  const before = states(red.published).length;
  assert.equal(hub.push({ topic: 'ps/local/a/state', payload: { at: clock.now(), joints: { j: 1 } } }, 'record'), true);
  assert.equal(hub.push({ topic: 'ps/local/c/state', payload: { at: clock.now(), joints: { j: 1 } } }, 'record'), true);
  assert.deepEqual(states(red.published).slice(before).map((m) => [m.topic, m.payload.joints]), [['ps/local/c/state', { j: 1 }]]);
  // A state that is not one is refused, stopped robot or not
  assert.equal(hub.push({ topic: 'ps/local/a/state', payload: { at: clock.now() } }, 'record'), false);
  hub.close();
});

test('a live state is never held', async () => {
  const { red, hub, events } = await threeRobots();
  assert.equal(moveTo(hub, 'a', 1000, [0.3, 0, 0]), true);
  assert.deepEqual(states(red.published).at(-1).payload.position, [0.3, 0, 0]);
  assert.deepEqual(events, [
    { topic: 'ps/local/a/event', payload: { at: 1000, event: 'hit', with: 'b', kind: 'robot' } },
    { topic: 'ps/local/b/event', payload: { at: 1000, event: 'hit', with: 'a', kind: 'robot' } },
  ]);
  assert.deepEqual(hub.status().collision.stopped, []);
});

test('two robots placed overlapping are both free to play', async () => {
  const { red, hub, clock } = await threeRobots([0, 0, 0], [0, 0, 0]);
  const messages: any[] = [];
  for (let i = 0; i <= 30; i += 1) {
    messages.push({ topic: 'ps/local/a/state', payload: { at: i * 100, position: [r1(i * 0.1), 0, 0], yaw: 0 }, at: i * 100 });
    messages.push({ topic: 'ps/local/b/state', payload: { at: i * 100, position: [r1(-i * 0.1), 0, 0], yaw: 0 }, at: i * 100 });
  }
  hub.play(messagesToRecord(hub.scene(), messages).record);
  clock.advance(4000);
  assert.equal(lastX(red.published, 'a'), 3);
  assert.equal(lastX(red.published, 'b'), -3);
  assert.deepEqual(hub.status().collision.stopped, []);
});

test('playing again frees the stopped robot', async () => {
  const { red, hub, clock } = await threeRobots();
  const record = crossingRecord(hub.scene());
  hub.play(record);
  clock.advance(3000);
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }]);
  hub.play(record);
  assert.equal(lastX(red.published, 'a'), -3);
  assert.deepEqual(hub.status().collision.stopped, []);
  hub.close();
});

test('the agent\'s states of a stopped robot are still kept, so a save has the whole motion', async () => {
  const { red, hub, clock } = await threeRobots();
  const messages: any[] = [];
  for (let i = 0; i <= 60; i += 1) {
    messages.push({ topic: 'ps/local/a/state', payload: { at: i * 100, position: [r1(-3 + i * 0.1), 0, 0], yaw: 0 }, at: i * 100 });
  }
  hub.playMessages(messages, {});
  clock.advance(7000);
  assert.ok(lastX(red.published, 'a') < -0.89, `a stopped at ${lastX(red.published, 'a')}`);
  const kept = hub.liveBuffer().filter((m) => m.topic === 'ps/local/a/state');
  assert.equal(kept.length, 61);
  assert.equal((kept.at(-1)!.payload as any).position[0], 3);
  const trace = (hub.recordNow().record as any).traces.find((t: any) => t.deviceId === 'a');
  assert.equal(trace.samples.at(-1).position[0], 3);
  hub.close();
});

// ---- playing again: the first state puts a robot at its start (2026-12-01 final review) ----

/** a at x −3 and b at x 3 on stopRobot; the swap: a goes to 3 by y = +3 and b to −3 by y = −3, never meeting. */
async function swapRobots() {
  const s = setup();
  s.hub.setScene({ devices: [robot('a', [-3, 0, 0]), robot('b', [3, 0, 0])] as any, names: { a: 'a', b: 'b' } });
  s.hub.useBundles(deliverySize);
  await s.hub.sizesReady();
  s.hub.setCollisionMode('stopRobot');
  const events: any[] = [];
  s.hub.onEvent((e) => events.push(e));
  const messages: any[] = [];
  for (let i = 0; i <= 60; i += 1) {
    const x = r1(-3 + i * 0.1);
    const y = 3 * Math.sin((Math.PI * i) / 60);
    // b first at each time: whichever comes first, its start is where the other one ended
    messages.push({ topic: 'ps/local/b/state', payload: { at: i * 100, position: [-x, -y, 0], yaw: 0 }, at: i * 100 });
    messages.push({ topic: 'ps/local/a/state', payload: { at: i * 100, position: [x, y, 0], yaw: 0 }, at: i * 100 });
  }
  return { ...s, events, messages, record: messagesToRecord(s.hub.scene(), messages).record };
}
const lastPosition = (published: { topic: string; data: any }[], name: string) =>
  states(published).filter((m) => m.topic === `ps/local/${name}/state`).at(-1)?.payload.position.map((v: number) => r1(v) + 0);

test('playing a record again does not stop the robots at its start, where the others ended', async () => {
  const { red, hub, clock, events, record } = await swapRobots();
  hub.play(record);
  clock.advance(7000);
  assert.deepEqual(lastPosition(red.published, 'a'), [3, 0, 0]);
  hub.play(record);
  clock.advance(7000);
  assert.deepEqual(events, [], 'no hit at the start of the second play');
  assert.deepEqual(hub.status().collision.stopped, []);
  assert.deepEqual(lastPosition(red.published, 'a'), [3, 0, 0]);
  assert.deepEqual(lastPosition(red.published, 'b'), [-3, 0, 0]);
  hub.close();
});

test('a looped play\'s next round does not stop the robots at its start', async () => {
  const { red, hub, clock, events, record } = await swapRobots();
  hub.play(record, { loop: true });
  clock.advance(6100);
  assert.deepEqual(events, [], 'no hit at the start of round 2');
  assert.deepEqual(hub.status().collision.stopped, []);
  clock.advance(5800); // round 2 at 5.9 s: near the end, nothing held on the way
  assert.deepEqual(events, []);
  assert.deepEqual(lastPosition(red.published, 'a').map((v: number) => Math.round(v)), [3, 0, 0]);
  hub.stop();
  hub.close();
});

test('the agent\'s play again does not stop the robots at their start', async () => {
  const { red, hub, clock, events, messages } = await swapRobots();
  const agent = messages.map((m: any) => ({ topic: m.topic, payload: m.payload }));
  hub.playMessages(agent, {});
  clock.advance(7000);
  hub.playMessages(agent, {});
  clock.advance(7000);
  assert.deepEqual(events, [], 'the agent\'s second play');
  assert.deepEqual(lastPosition(red.published, 'b'), [-3, 0, 0]);
  assert.deepEqual(hub.status().collision.stopped, []);
  hub.close();
});

test('after the first state, a robot played again still stops before the one it would hit', async () => {
  const { red, hub, clock } = await threeRobots();
  const record = crossingRecord(hub.scene());
  hub.play(record);
  clock.advance(7000);
  hub.play(record);
  clock.advance(7000);
  assert.ok(lastX(red.published, 'a') < -0.89, `a stopped at ${lastX(red.published, 'a')}`);
  assert.equal(lastX(red.published, 'c'), 6);
  hub.close();
});

// ---- a robot whose played trace starts late is checked from the start (2026-12-01 re-review) ----

/** a along x from −3 to 3 in 0–6 s (unless `withoutA`), c alongside, and b's trace one state where it stands, at 7 s. */
function lateBRecord(scene: any, withoutA = false) {
  const messages: any[] = [];
  for (let i = 0; i <= 60; i += 1) {
    if (!withoutA) messages.push({ topic: 'ps/local/a/state', payload: { at: i * 100, position: [r1(-3 + i * 0.1), 0, 0], yaw: 0 }, at: i * 100 });
    messages.push({ topic: 'ps/local/c/state', payload: { at: i * 100, position: [r1(i * 0.1), 5, 0], yaw: 0 }, at: i * 100 });
  }
  messages.push({ topic: 'ps/local/b/state', payload: { at: 7000, position: [0, 0, 0], yaw: 0 }, at: 7000 });
  const record = messagesToRecord(scene, messages).record as any;
  for (const t of record.traces) if (t.deviceId === 'b') for (const sample of t.samples) sample.t = 7;
  return record;
}

test('a played robot stops before one whose trace starts later, where that one stands', async () => {
  const { red, hub, clock, events } = await threeRobots();
  hub.play(lateBRecord(hub.scene()));
  clock.advance(6100);
  assert.ok(lastX(red.published, 'a') < -0.89, `a stopped at ${lastX(red.published, 'a')}`);
  assert.deepEqual(events.slice(0, 2).map((e) => [e.topic, e.payload.event, e.payload.with, e.payload.stopped]), [
    ['ps/local/a/event', 'hit', 'b', true],
    ['ps/local/b/event', 'hit', 'a', undefined],
  ]);
  hub.close();
});

test('on notify, a played robot driving through one whose trace starts later is told', async () => {
  const { hub, clock, events } = await threeRobots();
  hub.setCollisionMode('notify');
  hub.play(lateBRecord(hub.scene()));
  clock.advance(6100);
  assert.deepEqual(events.filter((e) => e.payload.event === 'hit').map((e) => [e.topic, e.payload.with]), [
    ['ps/local/a/event', 'b'],
    ['ps/local/b/event', 'a'],
  ]);
  hub.close();
});

test('the agent\'s robot stops before one whose only state comes later, where that one stands', async () => {
  const { red, hub, clock, events } = await threeRobots();
  const messages: any[] = [];
  for (let i = 0; i <= 60; i += 1) messages.push({ topic: 'ps/local/a/state', payload: { at: i * 100, position: [r1(-3 + i * 0.1), 0, 0], yaw: 0 } });
  messages.push({ topic: 'ps/local/b/state', payload: { at: 8000, position: [0, 0, 0], yaw: 0 } });
  hub.playMessages(messages, {});
  clock.advance(6100);
  assert.ok(lastX(red.published, 'a') < -0.89, `a stopped at ${lastX(red.published, 'a')}`);
  assert.deepEqual(events.slice(0, 1).map((e) => [e.topic, e.payload.event, e.payload.with]), [['ps/local/a/event', 'hit', 'b']]);
  hub.close();
});

test('a live robot driving into one whose played trace has not started yet is told', async () => {
  const { hub, clock, events } = await threeRobots();
  hub.setCollisionMode('notify');
  hub.play(lateBRecord(hub.scene(), true));
  clock.advance(1000);
  moveTo(hub, 'a', clock.now(), [0.3, 0, 0]);
  assert.deepEqual(events.map((e) => [e.topic, e.payload.event, e.payload.with]), [
    ['ps/local/a/event', 'hit', 'b'],
    ['ps/local/b/event', 'hit', 'a'],
  ]);
  hub.close();
});

// ---- the review's minor items (2026-12-01) ----

test('a state with a position and no yaw keeps the yaw the robot was placed with', async () => {
  const s = setup();
  // a turned a quarter is 0.58 m along x, apart from b 0.8 m away; unturned it would overlap b
  s.hub.setScene({ devices: [robot('a', [0, 0, 0], { pose: { xyz: [0, 0, 0], rpy: [0, 0, Math.PI / 2] } }), robot('b', [0.8, 0, 0])] as any, names: { a: 'a', b: 'b' } });
  s.hub.useBundles(deliverySize);
  await s.hub.sizesReady();
  const events: any[] = [];
  s.hub.onEvent((e) => events.push(e));
  assert.deepEqual(s.hub.status().collision.pairs, [], 'apart where placed');
  assert.equal(s.hub.push({ topic: 'ps/local/a/state', payload: { at: 1000, position: [0, 0, 0] } }, 'mqtt'), true);
  assert.deepEqual(events, []);
  assert.deepEqual(s.hub.status().collision.pairs, []);
  s.hub.close();
});

test('a robot riding another is not checked: its placed pose is on its host, not on the site', async () => {
  // rider is 1 m along x from its host a: on the site, that is where b stands
  const { hub, events } = await twoRobots({ devices: [robot('rider', [1, 0, 0], { parent: 'a' })], names: { rider: 'rider' } });
  assert.deepEqual(hub.status().collision.pairs, []);
  moveTo(hub, 'b', 500, [1, 0, 0]);
  assert.deepEqual(events, []);
  assert.deepEqual(hub.status().collision.pairs, []);
  hub.close();
});

test('a stopped robot taken out of the scene is no longer stopped, and its stop is cleared', async () => {
  const { hub, clock, events } = await threeRobots();
  hub.play(crossingRecord(hub.scene()));
  clock.advance(3000);
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }]);
  events.length = 0;
  const scene = hub.scene();
  hub.setScene({ devices: scene.devices.filter((d: any) => d.id !== 'a'), names: { b: 'b', c: 'c' } });
  await hub.sizesReady();
  assert.deepEqual(hub.status().collision.stopped, []);
  assert.deepEqual(events.map((e) => [e.topic, e.payload.event, e.payload.with]), [
    ['ps/local/a/event', 'clear', 'b'],
    ['ps/local/b/event', 'clear', 'a'],
  ]);
  hub.close();
});

// ---- stopAll (2026-12-01) ----

/** As threeRobots, on stopAll, with any more robots given. */
async function stopAllRobots(more: unknown[] = []) {
  const s = setup();
  const names: Record<string, string> = { a: 'a', b: 'b', c: 'c' };
  for (const d of more as any[]) names[d.id] = d.id;
  s.hub.setScene({ devices: [robot('a', [-3, 0, 0]), robot('b', [0, 0, 0]), robot('c', [0, 5, 0]), ...more] as any, names });
  s.hub.useBundles(deliverySize);
  await s.hub.sizesReady();
  s.hub.setCollisionMode('stopAll');
  const events: any[] = [];
  s.hub.onEvent((e) => events.push(e));
  return { ...s, events };
}

test('stopAll pauses the play when a robot stops, and resume lets the others finish', async () => {
  const { red, hub, clock } = await stopAllRobots();
  hub.play(crossingRecord(hub.scene()));
  clock.advance(3000);
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }]);
  assert.equal(hub.status().collision.paused, true);
  const a = lastX(red.published, 'a');
  const c = lastX(red.published, 'c');
  assert.ok(a < -0.89, `a stopped at ${a}`);
  const t = hub.status().playing!.t;
  clock.advance(2000);
  assert.equal(lastX(red.published, 'c'), c, 'c does not move while paused');
  assert.equal(hub.status().playing!.t, t, 'the play stays, its time held');
  hub.resume();
  assert.equal(hub.status().collision.paused, false);
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }], 'the stopped robot stays stopped');
  clock.advance(7000);
  assert.equal(lastX(red.published, 'c'), 6);
  assert.equal(lastX(red.published, 'a'), a);
  assert.equal(hub.status().playing, null);
  hub.close();
});

test('a second robot that stops pauses it again', async () => {
  const { red, hub, clock } = await stopAllRobots([robot('d', [5, 5, 0])]);
  hub.play(crossingRecord(hub.scene()));
  clock.advance(3000);
  assert.equal(hub.status().collision.paused, true);
  hub.resume();
  clock.advance(3000);
  assert.equal(hub.status().collision.paused, true);
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }, { name: 'c', with: 'd', kind: 'robot' }]);
  const c = lastX(red.published, 'c');
  assert.ok(c < 5 - 0.89, `c stopped at ${c}`);
  hub.close();
});

test('stop and a new play end the pause', async () => {
  const { hub, clock } = await stopAllRobots();
  const record = crossingRecord(hub.scene());
  const pauseIt = () => {
    hub.play(record);
    clock.advance(3000);
    assert.equal(hub.status().collision.paused, true);
  };
  pauseIt();
  hub.stop();
  assert.equal(hub.status().collision.paused, false);
  pauseIt();
  hub.play(record);
  assert.equal(hub.status().collision.paused, false);
  clock.advance(3000);
  assert.equal(hub.status().collision.paused, true);
  hub.stop();
  assert.equal(hub.status().collision.paused, false);
  hub.close();
});

test('resume while not paused does nothing', async () => {
  const { red, hub, clock } = await stopAllRobots();
  hub.resume();
  hub.play(crossingRecord(hub.scene()));
  clock.advance(1000);
  const c = lastX(red.published, 'c');
  hub.resume();
  assert.equal(lastX(red.published, 'c'), c);
  assert.equal(hub.status().collision.paused, false);
  hub.close();
});

test('two robots that stop in the same tick leave it paused', async () => {
  // d in c's way: a and c stop in the same tick
  const { hub, clock } = await stopAllRobots([robot('d', [3, 5, 0])]);
  hub.play(crossingRecord(hub.scene()));
  clock.advance(3000);
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }]);
  hub.resume();
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }, { name: 'c', with: 'd', kind: 'robot' }]);
  assert.equal(hub.status().collision.paused, true);
  hub.close();
});

test('setting the same mode again keeps the pause; another mode ends it', async () => {
  const { hub, clock } = await stopAllRobots();
  hub.play(crossingRecord(hub.scene()));
  clock.advance(3000);
  hub.setCollisionMode('stopAll');
  assert.equal(hub.status().collision.paused, true);
  hub.setCollisionMode('stopRobot');
  assert.equal(hub.status().collision.paused, false);
  hub.close();
});

test('clearStream ends the pause', async () => {
  const { hub, clock } = await stopAllRobots();
  const record = crossingRecord(hub.scene());
  hub.play(record);
  clock.advance(3000);
  assert.equal(hub.status().collision.paused, true);
  hub.clearStream();
  assert.equal(hub.status().collision.paused, false);
  hub.close();
});

test('a site change while paused replays nothing into the old site', async () => {
  const { red, hub, clock } = await stopAllRobots();
  hub.play(crossingRecord(hub.scene()));
  clock.advance(3000);
  assert.equal(hub.status().collision.paused, true);
  const before = states(red.published).length;
  hub.setScene({ site: 'yard' } as any);
  assert.equal(hub.status().collision.paused, false);
  assert.equal(states(red.published).length, before, 'the leftover local states are not shown');
  hub.close();
});

// ---- collisionsNow (2026-12-01) ----

function crossingStates(): any[] {
  const messages: any[] = [{ topic: 'ps/local/b/state', payload: { at: 0, position: [0, 0, 0], yaw: 0 }, at: 0 }];
  for (let i = 0; i <= 60; i += 1) {
    messages.push({ topic: 'ps/local/a/state', payload: { at: i * 100, position: [r1(-3 + i * 0.1), 0, 0], yaw: 0 }, at: i * 100 });
  }
  return messages;
}

test('collisionsNow finds when two traces overlap', async () => {
  const { hub, clock, events } = await twoRobots();
  hub.playMessages(crossingStates(), {});
  clock.advance(7000);
  hub.stop();
  const before = JSON.stringify(hub.status());
  const count = events.length;
  const answer = hub.collisionsNow()!;
  assert.equal(answer.duration, 6);
  assert.equal(answer.collisions.length, 1);
  const [c] = answer.collisions;
  assert.deepEqual([c.a, c.b], ['a', 'b']);
  assert.ok(c.from >= 2.1 && c.from <= 2.3, `from ${c.from}`);
  assert.ok(c.to >= 3.7 && c.to <= 3.9, `to ${c.to}`);
  assert.equal(events.length, count, 'no event');
  assert.equal(JSON.stringify(hub.status()), before, 'the status is not changed');
  hub.setCollisionMode('off');
  assert.equal(hub.collisionsNow()!.collisions.length, 1, 'answers by the record whatever the mode');
  hub.close();
});

test('collisionsNow is null with no states', async () => {
  const { hub } = await twoRobots();
  assert.equal(hub.collisionsNow(), null);
  hub.close();
});

test('collisionsNow checks at most 20000 times: a huge duration widens the step, and the answer says it', async () => {
  const { hub, clock } = await twoRobots();
  hub.playMessages([
    { topic: 'ps/local/b/state', payload: { at: 0, position: [0, 0, 0], yaw: 0 }, at: 0 },
    { topic: 'ps/local/a/state', payload: { at: 0, position: [0.1, 0, 0], yaw: 0 }, at: 0 },
    { topic: 'ps/local/a/state', payload: { at: 1e9, position: [0.1, 0, 0], yaw: 0 }, at: 1e9 },
  ], { speed: 10 });
  clock.advance(1e8 + 10);
  assert.equal(hub.statesAt([0])!.duration, 1e6, 'the record is that long');
  const answer = hub.collisionsNow(0.1)!;
  assert.ok(answer.stepS > 0.1, `step ${answer.stepS}`);
  assert.ok(answer.duration / answer.stepS <= 20000, 'no more than 20000 times');
  assert.equal(answer.collisions.length, 1);
  assert.equal(answer.collisions[0].from, 0);
  assert.ok(hub.collisionsNow(1e-9)!.stepS >= answer.stepS - 1e-6, 'a tiny step is clamped too');
  hub.close();
});

test('collisionsNow gives the step it used when the record is short', async () => {
  const { hub, clock } = await twoRobots();
  hub.playMessages(crossingStates(), {});
  clock.advance(7000);
  assert.equal(hub.collisionsNow()!.stepS, 0.1);
  assert.equal(hub.collisionsNow(0.5)!.stepS, 0.5);
  hub.close();
});

test('collisionsNow puts a robot with no state in the record where it was placed, not where live traffic put it', async () => {
  const { hub, clock } = await twoRobots();
  // the record moves only b, to 0.3 m: a has no state in it and stands where it was placed (the origin), so they overlap
  hub.playMessages([
    { topic: 'ps/local/b/state', payload: { at: 0, position: [0.3, 0, 0], yaw: 0 }, at: 0 },
    { topic: 'ps/local/b/state', payload: { at: 1000, position: [0.3, 0, 0], yaw: 0 }, at: 1000 },
  ], {});
  clock.advance(2000);
  // a retained state (shown, never kept in the record) puts a far away: the record's own answer must not follow it
  hub.push({ topic: 'ps/local/a/state', payload: { at: clock.now(), position: [50, 0, 0], yaw: 0 } }, 'mqtt', { retained: true });
  const answer = hub.collisionsNow()!;
  assert.equal(answer.collisions.length, 1);
  assert.deepEqual([answer.collisions[0].a, answer.collisions[0].b], ['a', 'b']);
  hub.close();
});

test('collisionsNow gives two entries for a pair that overlaps, parts and overlaps again, sorted by from, a, b', async () => {
  const s = setup();
  s.hub.setScene({ devices: [robot('a', [0, 0, 0]), robot('b', [0, 5, 0]), robot('c', [0, 0, 0]), robot('d', [0, 8, 0])] as any, names: { a: 'a', b: 'b', c: 'c', d: 'd' } });
  s.hub.useBundles(deliverySize);
  await s.hub.sizesReady();
  const state = (name: string, at: number, x: number, y: number) =>
    ({ topic: `ps/local/${name}/state`, payload: { at, position: [x, y, 0], yaw: 0 }, at });
  // c and a start together, a leaves along x and comes back; b and d start apart and meet at the end of the record together with a and c
  s.hub.playMessages([
    state('a', 0, 0, 0), state('a', 300, 5, 0), state('a', 600, 5, 0), state('a', 800, 0, 0), state('a', 1000, 0, 0),
    state('c', 0, 0, 0), state('c', 1000, 0, 0),
    state('b', 0, 0, 5), state('b', 1000, 0, 0),
    state('d', 0, 0, 8), state('d', 1000, 0, 0),
  ], {});
  s.clock.advance(2000);
  const { collisions } = s.hub.collisionsNow()!;
  assert.equal(collisions.filter((c) => c.a === 'a' && c.b === 'c').length, 2, 'overlap, part, overlap again: two entries');
  const sorted = [...collisions].sort((p, q) => p.from - q.from || (p.a < q.a ? -1 : p.a > q.a ? 1 : 0) || (p.b < q.b ? -1 : p.b > q.b ? 1 : 0));
  assert.deepEqual(collisions, sorted);
  assert.deepEqual(collisions.filter((c) => c.from === 0).map((c) => [c.a, c.b]), [['a', 'c']], 'the ones that start together sort by a, then b');
  s.hub.close();
});

// ---- stage 2: a pane tells the hub a robot hit a building or street furniture (2026-12-09) ----

test('a pane\'s building hit is told once for the robot alone, with kind, and cleared when it ends', async () => {
  const { hub, events } = await twoRobots();
  assert.deepEqual(hub.solidHit({ name: 'a', kind: 'building', at: 1000 }), { accepted: true, held: false });
  assert.deepEqual(events, [{ topic: 'ps/local/a/event', payload: { at: 1000, event: 'hit', with: 'building', kind: 'building' } }]);
  assert.deepEqual(hub.status().collision.solid, [{ name: 'a', kind: 'building' }]);
  hub.solidHit({ name: 'a', kind: 'building', at: 1001 });
  assert.equal(events.length, 1, 'a second pane telling the same hit adds nothing');
  hub.solidHit({ name: 'a', kind: 'furniture', at: 1100 });
  assert.deepEqual(events.slice(1), [
    { topic: 'ps/local/a/event', payload: { at: 1100, event: 'clear', with: 'building', kind: 'building' } },
    { topic: 'ps/local/a/event', payload: { at: 1100, event: 'hit', with: 'furniture', kind: 'furniture' } },
  ]);
  hub.solidHit({ name: 'a', kind: null, at: 1200 });
  assert.deepEqual(events.at(-1), { topic: 'ps/local/a/event', payload: { at: 1200, event: 'clear', with: 'furniture', kind: 'furniture' } });
  assert.deepEqual(hub.status().collision.solid, []);
});

test('robot pairs now carry kind robot', async () => {
  const { hub, events } = await twoRobots();
  moveTo(hub, 'a', 1000, [0.3, 0, 0]);
  assert.deepEqual(events.map((e) => e.payload.kind), ['robot', 'robot']);
});

test('a building hit is not taken for a robot the hub does not know, a bad kind, or with the setting off', async () => {
  const { hub, events } = await twoRobots();
  assert.deepEqual(hub.solidHit({ name: 'nobody', kind: 'building', at: 1 }), { accepted: false, held: false });
  assert.deepEqual(hub.solidHit({ name: 'a', kind: 'robot', at: 1 }), { accepted: false, held: false });
  hub.setCollisionMode('off');
  assert.deepEqual(hub.solidHit({ name: 'a', kind: 'building', at: 1 }), { accepted: false, held: false });
  assert.deepEqual(events, []);
});

test('stopRobot: a played robot a pane says hit a building is stopped there: its next states reach neither the panes nor the status', async () => {
  const { red, hub, clock, events } = await threeRobots([-3, 0, 0], [0, 50, 0]);
  hub.play(crossingRecord(hub.scene()));
  clock.advance(1000);
  const at = lastX(red.published, 'a');
  assert.deepEqual(hub.solidHit({ name: 'a', kind: 'building', at: clock.now() }), { accepted: true, held: true });
  assert.deepEqual(events.at(-1), { topic: 'ps/local/a/event', payload: { at: clock.now(), event: 'hit', with: 'building', kind: 'building', stopped: true } });
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'building', kind: 'building' }]);
  assert.deepEqual(hub.status().collision.stops, ['a', 'b', 'c'], 'the robots whose setting stops: the pane holds their drawing on a hit');
  clock.advance(6000);
  assert.equal(lastX(red.published, 'a'), at, 'a stays where it hit');
  assert.equal(lastX(red.published, 'c'), 6, 'c plays to the end');
  assert.deepEqual(events.at(-1), { topic: 'ps/local/a/event', payload: { at: events.at(-1).payload.at, event: 'clear', with: 'building', kind: 'building' } }, 'the end of the play frees it');
  assert.deepEqual(hub.status().collision.stopped, []);
});

test('stopAll: a pane\'s building hit pauses the play', async () => {
  const { red, hub, clock } = await threeRobots([-3, 0, 0], [0, 50, 0]);
  hub.setCollisionMode('stopAll');
  hub.play(crossingRecord(hub.scene()));
  clock.advance(1000);
  hub.solidHit({ name: 'a', kind: 'furniture', at: clock.now() });
  assert.equal(hub.status().collision.paused, true);
  const c = lastX(red.published, 'c');
  clock.advance(3000);
  assert.equal(lastX(red.published, 'c'), c, 'everything waits');
  hub.resume();
  clock.advance(6000);
  assert.equal(lastX(red.published, 'c'), 6);
});

test('notify: a building hit stops nothing, and stops is empty', async () => {
  const { red, hub, clock } = await threeRobots([-3, 0, 0], [0, 50, 0]);
  hub.setCollisionMode('notify');
  hub.play(crossingRecord(hub.scene()));
  clock.advance(1000);
  assert.deepEqual(hub.solidHit({ name: 'a', kind: 'building', at: clock.now() }), { accepted: true, held: false });
  assert.deepEqual(hub.status().collision.stops, []);
  clock.advance(6000);
  assert.equal(lastX(red.published, 'a'), 3);
});

test('a new scene (another record opened) clears the building hits there were', async () => {
  const { hub, events } = await twoRobots();
  hub.solidHit({ name: 'a', kind: 'building', at: 1000 });
  hub.setScene({ devices: [], names: {} });
  await hub.sizesReady();
  assert.equal(events.at(-1).payload.event, 'clear');
  assert.deepEqual(hub.status().collision.solid, []);
});

test('object (a thing of a USD background) is a solid kind: told with kind object, and stopRobot holds the robot', async () => {
  const { red, hub, clock, events } = await threeRobots([-3, 0, 0], [0, 50, 0]);
  hub.play(crossingRecord(hub.scene()));
  clock.advance(1000);
  const at = lastX(red.published, 'a');
  assert.deepEqual(hub.solidHit({ name: 'a', kind: 'object', at: clock.now() }), { accepted: true, held: true });
  assert.deepEqual(events.at(-1), { topic: 'ps/local/a/event', payload: { at: clock.now(), event: 'hit', with: 'object', kind: 'object', stopped: true } });
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'object', kind: 'object' }]);
  clock.advance(2000);
  assert.equal(lastX(red.published, 'a'), at, 'a stays where it hit');
  // Anything else is still refused
  assert.deepEqual(hub.solidHit({ name: 'b', kind: 'shelf' as any, at: clock.now() }), { accepted: false, held: false });
});

test('normalizeScene keeps the fixed points\' site only as a site file without pixels, and only with a camera', () => {
  const camera = { intr: { fx: 1000, fy: 1000, cx: 960, cy: 540, width: 1920, height: 1080, dist: [0, 0, 0, 0, 0] }, extr: { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] } };
  const site = {
    id: 's-1765500000000', createdAt: 1, updatedAt: 2, floor: null,
    fixedPoints: [{ id: 'k1', kind: 'floor', site: { x: 1, y: 0, z: 2 }, note: 'pillar' }],
    lineups: [{ at: 3, method: 'tracked', residualPx: 0.5, residualM: 0.01, device: null }],
    camera: { width: 1920, height: 1080 },
  };
  assert.deepEqual(normalizeScene({ camera, fixedSite: site }, 'local').fixedSite, site);
  // Without the camera it was decided on, it is nothing
  assert.equal('fixedSite' in normalizeScene({ fixedSite: site }, 'local'), false);
  // A pixel, a patch or a thumbnail is never kept; nor anything that is not a site file
  for (const key of ['pixel', 'patch', 'thumb']) {
    const carrying = { ...site, fixedPoints: [{ ...site.fixedPoints[0], [key]: { u: 1, v: 2 } }] };
    assert.equal('fixedSite' in normalizeScene({ camera, fixedSite: carrying }, 'local'), false, key);
  }
  for (const bad of [{ ...site, id: 'x' }, { ...site, fixedPoints: 'k1' }, 'site', 7]) {
    assert.equal('fixedSite' in normalizeScene({ camera, fixedSite: bad }, 'local'), false, JSON.stringify(bad));
  }
  // Only the named keys come through
  const extra = normalizeScene({ camera, fixedSite: { ...site, secret: 'x', fixedPoints: [{ ...site.fixedPoints[0], colour: 'red' }] } }, 'local').fixedSite as any;
  assert.equal(extra.secret, undefined);
  assert.equal(extra.fixedPoints[0].colour, undefined);
});

// 2026-12-15 (the owner): a record keeps the camera its floor was decided with; opened, it is the scene's
test('opening a record with a camera takes it as the scene\'s (without the fixed points); one with a town does not', () => {
  const camera = { intr: { fx: 800, fy: 800, cx: 640, cy: 360, width: 1280, height: 720, dist: [] }, extr: { R: [1, 0, 0, 0, -1, 0, 0, 0, -1], t: [0, 2, 4] } };
  const floor = { source: 'corners', corners: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: 3 }, { x: 0, y: 0, z: 3 }] };
  const { hub } = setup();
  hub.setScene({ background: { kind: 'still', name: 'x.png' }, camera: { intr: { fx: 1 }, extr: { R: [] } } });
  const scene = hub.open({ ...twoDeviceRecord, floor, camera }, { file: 'a.json', record: {} });
  assert.deepEqual(scene.camera, camera);
  assert.deepEqual(scene.background, { kind: 'still', name: 'x.png' }, 'the picture stays');
  assert.equal('fixedSite' in scene, false);
  // a record that says where it is brings its town, looked round freely
  const town = hub.open({ ...twoDeviceRecord, floor, camera, anchor: { lat: 35.68, lon: 139.76, bearingDeg: 90 } }, { file: 'b.json', record: {} });
  assert.equal(town.camera, null);
  // one with no camera opens as before
  hub.setScene({ background: { kind: 'still', name: 'x.png' }, camera });
  assert.equal(hub.open({ ...twoDeviceRecord, floor }, { file: 'c.json', record: {} }).camera, null, 'a camera fitted to another floor no longer fits');
});
