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
  // a live state is not the hub's play: onPlayed does not hear it (onCame does)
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

test('an echo says what its state said: keys in another order are the same echo, not kept', async () => {
  const { hub, clock } = setup();
  const heard: any[] = [];
  hub.onPlayed((m) => heard.push(m));
  hub.play(record);
  await playOut(clock);
  const recorded = hub.status().recorded;
  // a broker and a JSON parse may give the keys back in another order
  for (const m of heard) {
    const reordered = Object.fromEntries(Object.entries(m.payload).reverse());
    hub.push({ topic: m.topic, payload: JSON.stringify(reordered) }, 'mqtt');
  }
  assert.equal(hub.status().recorded, recorded, 'the echoes are not kept');
  hub.close();
});

test('a state with the topic and at of a played one that says something else is no echo: it is kept (growth pending 34)', async () => {
  const { hub, clock } = setup();
  const heard: any[] = [];
  hub.onPlayed((m) => heard.push(m));
  hub.play(record);
  await playOut(clock);
  const recorded = hub.status().recorded;
  // a real robot answers with the at it was sent, from where it really stands
  const last = heard.at(-1)!;
  hub.push({ topic: last.topic, payload: { ...last.payload, position: [0.48, 0.01, 0] } }, 'mqtt');
  assert.equal(hub.status().recorded, recorded + 1, 'the answer is kept');
  const kept = hub.streamBuffer().filter((m) => m.topic === last.topic).at(-1)!;
  assert.deepEqual(kept.payload.position, [0.48, 0.01, 0]);
  hub.close();
});

test('a state onCame gave out that comes back changed is no echo: it is heard and kept', () => {
  const { hub, clock } = setup();
  const heard: any[] = [];
  clock.advance(5000);
  hub.onCame((m) => heard.push(m));
  hub.push({ topic: 'ps/local/a/state', payload: { at: 100, position: [1, 0, 0] } }, 'mqtt');
  const out = heard[0];
  // a function on the way moves it 10 cm, with the at it came with
  clock.advance(50);
  hub.push({ topic: out.topic, payload: { ...out.payload, position: [1.1, 0, 0] } }, 'mqtt');
  assert.equal(heard.length, 2, 'heard as a state of its own');
  assert.equal(hub.status().recorded, 2, 'and kept');
  hub.close();
});

test('onCame hears each state a ps out brings in, on the hub\'s clock and marked from: flow; a held one, another site\'s and an invalid one are not heard', async () => {
  const { hub, clock } = setup();
  const heard: any[] = [];
  const stop = hub.onCame((m) => heard.push(m));
  clock.advance(5000);
  hub.take({ topic: 'ps/local/a/state', payload: { at: 100, position: [1, 0, 0], yaw: 0 } }, 'mqtt', { source: 'out1' });
  hub.push({ topic: 'ps/yard/a/state', payload: { at: 200, position: [1, 0, 0] } }, 'mqtt');
  hub.push({ topic: 'nothing', payload: {} }, 'mqtt');
  assert.deepEqual(heard, [{ topic: 'ps/local/a/state', payload: { at: 5000, position: [1, 0, 0], yaw: 0 }, from: 'flow' }]);
  // a robot a stop holds takes nothing: not heard
  hub.useBundles(async () => ({ dimensions: { lengthM: 0.89, widthM: 0.58, heightM: 0.353 } }));
  await hub.sizesReady();
  hub.setCollisionMode('stopRobot');
  hub.useLiveSource('out1');
  clock.advance(100);
  hub.take({ topic: 'ps/local/a/state', payload: { at: 300, position: [2.5, 0, 0], yaw: 0 } }, 'mqtt', { source: 'out1' });
  assert.equal(hub.status().collision.stopped.length, 1);
  assert.equal(heard.length, 1, 'the held state is not heard');
  stop();
  hub.setCollisionMode('off');
  hub.push({ topic: 'ps/local/b/state', payload: { at: 400, position: [3, 1, 0] } }, 'mqtt');
  assert.equal(heard.length, 1, 'no more once stopped hearing');
  hub.close();
});

test('a state onCame gave out that comes back (ps in wired to ps out, or through a broker) moves the panes once more but is neither heard again nor kept twice', () => {
  const { hub, clock } = setup();
  const heard: any[] = [];
  // the loop itself: what is heard goes straight back in
  hub.onCame((m) => { heard.push(m); hub.push({ topic: m.topic, payload: { ...m.payload } }, 'mqtt'); });
  clock.advance(5000);
  hub.push({ topic: 'ps/local/a/state', payload: { at: 100, position: [1, 0, 0] } }, 'mqtt');
  clock.advance(100);
  hub.push({ topic: 'ps/local/a/state', payload: { at: 200, position: [1.1, 0, 0] } }, 'mqtt');
  assert.deepEqual(heard.map((m) => m.payload.position[0]), [1, 1.1], 'each state heard once');
  assert.equal(hub.status().recorded, 2, 'the echoes are not kept');
  hub.close();
});

test('with no one hearing, live states are not noted: the same topic and at twice are both kept', () => {
  const { hub } = setup();
  hub.push({ topic: 'ps/local/a/state', payload: { at: 100, position: [1, 0, 0] } }, 'mqtt');
  hub.push({ topic: 'ps/local/a/state', payload: { at: 100, position: [1.1, 0, 0] } }, 'mqtt');
  assert.equal(hub.status().recorded, 2);
  hub.close();
});

test('onCame hears the states the agent plays, marked from: agent', async () => {
  const { hub, clock } = setup();
  const heard: any[] = [];
  hub.onCame((m) => heard.push(m));
  hub.playMessages([
    { topic: 'ps/local/a/state', payload: { at: 0, position: [0, 0, 0], yaw: 0 } },
    { topic: 'ps/local/a/state', payload: { at: 500, position: [0.5, 0, 0], yaw: 0 } },
  ]);
  await playOut(clock);
  assert.deepEqual(heard.map((m) => [m.topic, m.from, m.payload.position[0]]), [['ps/local/a/state', 'agent', 0], ['ps/local/a/state', 'agent', 0.5]]);
  assert.ok(heard.every((m) => typeof m.payload.at === 'number'));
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
