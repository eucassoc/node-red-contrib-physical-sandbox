// Why the hub did or did not show a message `ps in` gave it (hub.take): the node's status says it.
// 2026-12-03: after a play a state through ps in did not move the arm, and nothing said why.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/plugin/hub.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';

function setup(site = 'site') {
  const userDir = mkdtempSync(join(tmpdir(), 'ps-take-'));
  const red = fakeRed({ userDir });
  const clock = fakeClock();
  const hub = createHub(red.RED, { userDir, settings: readSettings({ site }, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network'); } });
  hub.setScene({
    devices: [{ id: 'so101-1', product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } }],
    names: { 'so101-1': 'so101-1' },
  });
  return { hub, clock };
}

const state = (name: string, at: number, site = 'site') => ({ topic: `ps/${site}/${name}/state`, payload: { at, joints: { shoulder_pan: 0.5 } } });

test('a state the pane shows is taken plainly', () => {
  const { hub } = setup();
  assert.deepEqual(hub.take(state('so101-1', 1000), 'mqtt'), { ok: true });
});

test('another site\'s message is not shown, and the answer names both sites', () => {
  const { hub } = setup('local');
  assert.deepEqual(hub.take(state('so101-1', 1000, 'site'), 'mqtt'), { ok: false, reason: 'other-site', site: 'site', paneSite: 'local' });
});

test('a state older than the robot\'s last is shown all the same (an outside at is relative: relative-at.test.ts)', () => {
  const { hub } = setup();
  hub.take(state('so101-1', 2000), 'mqtt');
  assert.deepEqual(hub.take(state('so101-1', 1000), 'mqtt'), { ok: true });
});

test('a state with nothing a robot takes is not shown', () => {
  const { hub } = setup();
  assert.deepEqual(hub.take({ topic: 'ps/site/so101-1/state', payload: { at: 1000, colour: 'red' } }, 'mqtt'), { ok: false, reason: 'nothing', name: 'so101-1' });
});

test('a state for a name no robot of the pane answers to is kept, with a warning naming it', () => {
  const { hub } = setup();
  assert.deepEqual(hub.take(state('so101-2', 1000), 'mqtt'), { ok: true, warning: { reason: 'no-device', name: 'so101-2' } });
});

test('a state for a robot a play moves now is shown, with a warning that the play writes over it', () => {
  const { hub, clock } = setup();
  hub.play({
    schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [], routes: [],
    equipment: { site: { id: 'site' }, devices: hub.scene().devices }, names: hub.scene().names,
    traces: [{ deviceId: 'so101-1', samples: [{ t: 0, joints: { shoulder_pan: 0 } }, { t: 5, joints: { shoulder_pan: 1 } }] }],
  });
  assert.deepEqual(hub.take(state('so101-1', clock.now() + 1), 'mqtt'), { ok: true, warning: { reason: 'overridden', name: 'so101-1' } });
  hub.stop();
  assert.deepEqual(hub.take(state('so101-1', clock.now() + 2), 'mqtt'), { ok: true });
});

test('push still answers true or false, as take does', () => {
  const { hub } = setup('local');
  assert.equal(hub.push(state('so101-1', 1000, 'site'), 'mqtt'), false);
  assert.equal(hub.push(state('so101-1', 1000, 'local'), 'mqtt'), true);
});
