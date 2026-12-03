// 2026-12-03: `at` from outside (ps in / MQTT) is relative. The pane shows the last state that came,
// whatever its `at`; the record keeps each sender's spacing, on the time the hub took the first one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub, REBASE_DRIFT_MS } from '../src/plugin/hub.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';

const START = 1_800_000_000_000;

function setup() {
  const userDir = mkdtempSync(join(tmpdir(), 'ps-at-'));
  const red = fakeRed({ userDir });
  const clock = fakeClock(START);
  const hub = createHub(red.RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network'); } });
  hub.setScene({ devices: [{ id: 'arm', product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } }], names: { arm: 'arm' } });
  const shown = () => red.published.filter((p) => p.topic === 'ps-pane/state').map((p) => p.data);
  const kept = () => hub.streamBuffer().map((m) => [m.at - START, (m.payload.joints as Record<string, number> | undefined)?.j]);
  const send = (at: number | undefined, j: number) => hub.take({ topic: 'ps/local/arm/state', payload: { ...(at === undefined ? {} : { at }), joints: { j } } }, 'mqtt');
  return { red, clock, hub, shown, kept, send };
}

test('a state with an at long past is shown and kept at the time it came', () => {
  const { send, shown, kept } = setup();
  assert.deepEqual(send(1000, 0.5), { ok: true });
  assert.equal(shown().at(-1).payload.joints.j, 0.5);
  assert.deepEqual(kept(), [[0, 0.5]]);
});

test('a state with an at far in the future is shown and kept at the time it came', () => {
  const { send, kept } = setup();
  assert.deepEqual(send(START + 10_000_000_000, 0.7), { ok: true });
  assert.deepEqual(kept(), [[0, 0.7]]);
});

test('the spacing of a sender\'s at is kept, on the time the first one came', () => {
  const { clock, send, kept } = setup();
  send(1000, 0.1);
  clock.advance(80);
  send(1100, 0.2);
  clock.advance(120);
  send(1300, 0.3);
  assert.deepEqual(kept(), [[0, 0.1], [100, 0.2], [300, 0.3]]);
});

test('an at that goes back is shown, and the spacing starts again from the time it came', () => {
  const { clock, send, kept, shown } = setup();
  send(5000, 0.1);
  clock.advance(100);
  assert.deepEqual(send(1000, 0.2), { ok: true }, 'an earlier at than the last one is shown, never dropped');
  assert.equal(shown().at(-1).payload.joints.j, 0.2);
  clock.advance(50);
  send(1050, 0.3);
  assert.deepEqual(kept(), [[0, 0.1], [100, 0.2], [150, 0.3]]);
});

test('an at that drifts from the time it comes by more than a few seconds starts the spacing again', () => {
  const { clock, send, kept } = setup();
  send(0, 0.1);
  clock.advance(100);
  send(REBASE_DRIFT_MS + 500, 0.2); // 3.5 s ahead of the time it came: taken again from now
  assert.deepEqual(kept(), [[0, 0.1], [100, 0.2]]);
});

test('after a play, a state with the play\'s own at (older than the play\'s last) still moves the robot', () => {
  const { clock, hub, send, shown } = setup();
  hub.play({
    schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [], routes: [],
    equipment: { site: { id: 'local' }, devices: hub.scene().devices }, names: hub.scene().names,
    traces: [{ deviceId: 'arm', samples: [{ t: 0, joints: { j: 0 } }, { t: 1, joints: { j: 1 } }] }],
  });
  const playedAt = shown()[0].at;
  clock.advance(2000);
  assert.deepEqual(send(playedAt, 0.505), { ok: true });
  assert.equal(shown().at(-1).payload.joints.j, 0.505);
  clock.advance(100);
  assert.deepEqual(send(playedAt, 0.6), { ok: true }, 'the same at again is shown too');
  assert.equal(shown().at(-1).payload.joints.j, 0.6);
});
