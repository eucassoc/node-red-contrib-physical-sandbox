// A robot sent by hand: a click on the floor drives it there (or turns a machine that does not
// drive to face it), as PS.com's floor click does; a robot moved by hand says where it now is.
// The hub's states from the hand are `from: 'hand'` and go out of `ps in` as MQTT's do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub, DRIVE_TOPIC, HAND_STEP_MS } from '../src/plugin/hub.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';

const BUNDLES: Record<string, unknown> = {
  'physical-sandbox/scout:1': { locomotion: 'WheeledDifferential', motion: { steering: 'differential', maxLinearVel: 1.0, maxLinearAcc: 1.0, maxYawRate: 1.5, maxYawAcc: 2.0 } },
  'physical-sandbox/so101:1': { locomotion: 'Static', motion: { maxLinearVel: 0 } },
  'local-rover': {},
  // A car-like robot: it cannot turn on the spot (PS.com drive-path.js canPivot)
  'physical-sandbox/car:1': { locomotion: 'WheeledAckermann', motion: { minTurnRadiusM: 1.5 } },
};

function setup() {
  const userDir = mkdtempSync(join(tmpdir(), 'ps-hand-'));
  const red = fakeRed({ userDir });
  const clock = fakeClock();
  const hub = createHub(red.RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network in this test'); } });
  hub.useBundles(async (product) => BUNDLES[product] ?? null);
  const device = (id: string, product: string, xyz: [number, number, number] = [0, 0, 0], yaw = 0) => ({ id, product, owner: 'viewer', parent: 'site', pose: { xyz, rpy: [0, 0, yaw] as [number, number, number] } });
  hub.setScene({
    devices: [device('scout-1', 'physical-sandbox/scout:1'), device('arm-1', 'physical-sandbox/so101:1', [2, 0, 0]), device('rover-1', 'local-rover', [0, 2, 0])],
    names: { 'scout-1': 'scout-1', 'arm-1': 'arm-1', 'rover-1': 'rover-1' },
  });
  const heard: { topic: string; payload: any }[] = [];
  hub.onHand((m) => heard.push(m));
  const states = () => red.published.filter((p) => p.topic === 'ps-pane/state' && p.data.from === 'hand' && p.data.topic.endsWith('/state')).map((p) => p.data);
  /** Run the clock on until no drive is left (at most `maxS` seconds). */
  const runOut = (maxS = 30) => {
    for (let t = 0; t < maxS * 1000; t += HAND_STEP_MS) {
      clock.advance(HAND_STEP_MS);
      if (Object.keys(red.retained(DRIVE_TOPIC) ?? {}).length === 0) return;
    }
  };
  return { red, clock, hub, heard, states, runOut };
}

const near = (a: number, b: number, eps = 1e-3) => Math.abs(a - b) < eps;

test('a click on the floor drives a wheeled robot there: its states from the hand, ten a second, then arrived', async () => {
  const { red, hub, heard, states, runOut } = setup();
  const answer = await hub.goto('scout-1', [1.5, 0]) as { kind: string; defaults: boolean; durationS: number };
  assert.equal(answer.kind, 'drive');
  assert.equal(answer.defaults, false);
  assert.ok(answer.durationS > 1);
  // Every pane draws where it goes until it is there
  const drive = red.retained(DRIVE_TOPIC)['scout-1'];
  assert.deepEqual(drive.target, [1.5, 0]);
  assert.ok(drive.path.length >= 2);
  runOut();
  const said = states();
  assert.ok(said.length >= answer.durationS * 10 - 1, `${said.length} states`);
  for (const m of said) {
    assert.equal(m.topic, 'ps/local/scout-1/state');
    assert.deepEqual(Object.keys(m.payload).sort(), ['at', 'position', 'type', 'yaw']);
    assert.equal(m.payload.type, 'mover');
  }
  const last = said[said.length - 1].payload;
  assert.ok(near(last.position[0], 1.5) && near(last.position[1], 0), JSON.stringify(last));
  // arrived, as PS.com says it
  const arrived = red.published.filter((p) => p.topic === 'ps-pane/state' && p.data.topic === 'ps/local/scout-1/event');
  assert.deepEqual(arrived.map((p) => p.data.payload.event), ['arrived']);
  // ps in hears the same messages, states and the event
  assert.equal(heard.length, said.length + 1);
  assert.deepEqual(heard[heard.length - 1].payload.event, 'arrived');
  // and they are kept in the stream (a save writes them)
  assert.equal(hub.streamBuffer().filter((m) => m.topic === 'ps/local/scout-1/state').length, said.length);
  assert.deepEqual(red.retained(DRIVE_TOPIC), {});
});

test('a robot that says nothing of how it drives is driven as a wheeled one, and the answer says the figures are assumed', async () => {
  const { hub, states, runOut } = setup();
  const answer = await hub.goto('rover-1', [1, 2]) as { kind: string; defaults: boolean; durationS: number };
  assert.deepEqual([answer.kind, answer.defaults], ['drive', true]);
  runOut();
  const last = states().at(-1)!.payload;
  assert.ok(near(last.position[0], 1) && near(last.position[1], 2));
});

test('a machine that does not drive (Static) turns on the spot to face the point', async () => {
  const { hub, states, runOut } = setup();
  const answer = await hub.goto('arm-1', [2, 1]) as { kind: string; defaults: boolean; durationS: number };
  assert.equal(answer.kind, 'face');
  runOut();
  const said = states();
  assert.ok(said.length >= 2);
  for (const m of said) assert.deepEqual(m.payload.position, [2, 0, 0]);
  assert.ok(near(said.at(-1)!.payload.yaw, Math.PI / 2));
});

test('a position from MQTT takes the robot over: the hand drive stops', async () => {
  const { clock, hub, states } = setup();
  await hub.goto('scout-1', [3, 0]);
  clock.advance(HAND_STEP_MS * 5);
  const before = states().length;
  assert.equal(hub.push({ topic: 'ps/local/scout-1/state', payload: { at: clock.now() + 1, position: [5, 5, 0] } }, 'mqtt'), true);
  clock.advance(HAND_STEP_MS * 10);
  assert.equal(states().length, before);
});

test('nothing is driven while a record plays, an item is not driven, an unknown robot is not', async () => {
  const { hub } = setup();
  hub.play({
    schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [], routes: [],
    equipment: { site: { id: 'local' }, devices: hub.scene().devices }, names: hub.scene().names,
    traces: [{ deviceId: 'scout-1', samples: [{ t: 0, position: [0, 0, 0], yaw: 0 }, { t: 5, position: [1, 0, 0], yaw: 0 }] }],
  });
  assert.deepEqual(await hub.goto('scout-1', [1, 0]), { problem: 'playing' });
  hub.stop();
  assert.deepEqual(await hub.goto('nobody', [1, 0]), { problem: 'no-device' });
});

test('a robot put somewhere by hand says so: one state from the hand where it now stands, and a drive under way stops', async () => {
  const { clock, hub, states, heard } = setup();
  await hub.goto('scout-1', [3, 0]);
  clock.advance(HAND_STEP_MS * 3);
  const scene = hub.scene();
  hub.setScene({ devices: scene.devices.map((d) => (d.id === 'scout-1' ? { ...d, pose: { xyz: [-1, -1, 0], rpy: [0, 0, 1] } } : d)) });
  hub.handMoved('scout-1');
  const last = states().at(-1)!;
  assert.deepEqual([last.payload.position, last.payload.yaw], [[-1, -1, 0], 1]);
  assert.equal(heard.at(-1)!.payload.yaw, 1);
  const count = states().length;
  clock.advance(HAND_STEP_MS * 10);
  assert.equal(states().length, count);
});

test('a hand state coming back from the broker (ps in → mqtt out → mqtt in → ps in) is not kept twice', async () => {
  const { clock, hub } = setup();
  hub.handMoved('scout-1');
  const kept = hub.streamBuffer().length;
  const echo = hub.streamBuffer().at(-1)!;
  hub.push({ topic: echo.topic, payload: { ...echo.payload } }, 'mqtt');
  clock.advance(HAND_STEP_MS);
  assert.equal(hub.streamBuffer().length, kept);
});

test('a robot that cannot take a corner (a car sent behind it) is still driven, and the answer and the panes\' marks say where it cannot turn', async () => {
  const { red, hub, runOut } = setup();
  const scene = hub.scene();
  const car = { id: 'car-1', product: 'physical-sandbox/car:1', owner: 'viewer', parent: 'site', pose: { xyz: [0, -2, 0], rpy: [0, 0, 0] } };
  hub.setScene({ devices: [...scene.devices, car] as any, names: { ...scene.names, 'car-1': 'car-1' } });
  const answer = await hub.goto('car-1', [-2, -2]) as { kind: string; defaults: boolean; cannot: number };
  assert.equal(answer.kind, 'drive');
  assert.equal(answer.cannot, 1, 'the start: it faces away and cannot turn on the spot');
  // The red ring is where it sets off (PS.com showPaths: corner index −1 is the start)
  assert.deepEqual(red.retained(DRIVE_TOPIC)['car-1'].cannot, [[0, -2]]);
  runOut();
  // One it can take says none
  const ahead = await hub.goto('scout-1', [1, 0]) as { cannot: number };
  assert.equal(ahead.cannot, 0);
  assert.deepEqual(red.retained(DRIVE_TOPIC)['scout-1'].cannot, []);
});
