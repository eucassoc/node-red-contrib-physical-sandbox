// What the pane gives out (0.8.0): the hub's own play (the pane's 記録 ▾, stream/play, a ps out)
// is heard by `onPlayed`, which `ps in` sends on as MQTT's messages; its states coming back through
// a broker are echoes, not kept twice. The robots a `ps out` brings in follow the pane's one
// 衝突時 (useLiveSource). The status says the pane may open records (`can.open`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/plugin/hub.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';

const PRODUCT = 'physical-sandbox/delivery:1';
const robot = (id: string, x: number) => ({ id, product: PRODUCT, owner: 'viewer', parent: 'site', pose: { xyz: [x, 0, 0], rpy: [0, 0, 0] } });

function setup() {
  const userDir = mkdtempSync(join(tmpdir(), 'ps-pane-out-'));
  const clock = fakeClock(0);
  const hub = createHub(fakeRed({ userDir }).RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network in this test'); } });
  hub.setScene({ devices: [robot('a', 0), robot('b', 3)] as any, names: { a: 'a', b: 'b' } });
  return { hub, clock };
}

const record = {
  schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [], routes: [],
  equipment: { site: { id: 'local' }, devices: [robot('a', 0), robot('b', 3)] }, names: { a: 'a', b: 'b' },
  traces: [{ deviceId: 'a', samples: [{ t: 0, position: [0, 0, 0], yaw: 0 }, { t: 0.5, position: [0.5, 0, 0], yaw: 0 }] }],
};

async function playOut(clock: ReturnType<typeof fakeClock>): Promise<void> {
  for (let i = 0; i < 20; i += 1) { clock.advance(100); await new Promise((done) => setImmediate(done)); }
}

test('the status says the pane may open records (can.open), beside compare and trials', () => {
  const { hub } = setup();
  assert.deepEqual(hub.status().can, { open: true, compare: true, trials: true, pscom: true, agent: true });
  hub.close();
});

test('onPlayed hears each state the hub\'s own play shows, as MQTT\'s messages; it stops hearing when asked', async () => {
  const { hub, clock } = setup();
  const heard: any[] = [];
  const stop = hub.onPlayed((m) => heard.push(m));
  hub.play(record, { source: 'walk' });
  await playOut(clock);
  assert.deepEqual(heard.map((m) => m.topic), ['ps/local/a/state', 'ps/local/a/state']);
  assert.deepEqual(heard.map((m) => m.payload.position[0]), [0, 0.5]);
  assert.ok(heard.every((m) => typeof m.payload.at === 'number'));
  // a live state is not the hub's play: not heard
  hub.push({ topic: 'ps/local/b/state', payload: { at: 1, position: [3, 1, 0] } }, 'mqtt');
  assert.equal(heard.length, 2);
  stop();
  hub.play(record);
  await playOut(clock);
  assert.equal(heard.length, 2, 'no more once stopped hearing');
  hub.close();
});

test('a state the hub\'s play gave out that comes back through a broker moves the panes but is not kept twice', async () => {
  const { hub, clock } = setup();
  const heard: any[] = [];
  hub.onPlayed((m) => heard.push(m));
  hub.play(record);
  await playOut(clock);
  const recorded = hub.status().recorded;
  for (const m of heard) hub.push({ topic: m.topic, payload: { ...m.payload } }, 'mqtt');
  assert.equal(hub.status().recorded, recorded, 'the echoes are not kept');
  hub.close();
});

test('the robots a live source brings in follow the hub\'s own setting, also when it changes after; release and the end free them', async () => {
  const { hub } = setup();
  hub.useBundles(async () => ({ dimensions: { lengthM: 0.89, widthM: 0.58, heightM: 0.353 } }));
  await hub.sizesReady();
  hub.setCollisionMode('notify');
  const live = hub.useLiveSource('out1');
  const into = (x: number, at: number) => hub.take({ topic: 'ps/local/a/state', payload: { at, position: [x, 0, 0], yaw: 0 } }, 'mqtt', { source: 'out1' });
  into(2.5, 1000);
  assert.deepEqual(hub.status().collision.stopped, [], 'notify: told, not held');
  assert.equal(hub.status().collision.pairs.length, 1);
  into(0, 2000);
  hub.setCollisionMode('stopRobot');
  into(2.5, 3000);
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }], 'the pane\'s new setting holds it');
  assert.equal(hub.releaseStopsOf('out1'), true);
  assert.deepEqual(hub.status().collision.stopped, []);
  into(2.6, 4000);
  assert.equal(hub.status().collision.stopped.length, 1);
  live.release();
  assert.deepEqual(hub.status().collision.stopped, [], 'the node closing frees its robots');
  hub.close();
});
