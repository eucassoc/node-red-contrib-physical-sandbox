// 2026-12-03 (0.5.3): records opened one after another (the pane's 記録 ▾, or ps out with the position): each
// time the pane is the record's — its site, robots, background and floor. A background or floor that
// an earlier record brought does not stay for a record that has none; one the person chose does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/plugin/hub.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';

function setup(userDir = mkdtempSync(join(tmpdir(), 'ps-switch-'))) {
  const red = fakeRed({ userDir });
  const hub = createHub(red.RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock: fakeClock(), fetchImpl: async () => { throw new Error('no network in this test'); } });
  return { red, hub, userDir };
}

const device = (id: string, product: string) => ({ id, product, owner: 'viewer', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } });
const record = (site: string, ids: string[], extra: Record<string, unknown> = {}) => ({
  schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [], routes: [],
  equipment: { site: { id: site }, devices: ids.map((id) => device(id, 'physical-sandbox/scout:1')) },
  names: Object.fromEntries(ids.map((id) => [id, id])),
  traces: ids.map((id) => ({ deviceId: id, samples: [{ t: 0, position: [0, 0, 0], yaw: 0 }, { t: 1, position: [1, 0, 0], yaw: 0 }] })),
  ...extra,
});
// As PS.com's so101-pickplace (no place, no floor) and tokyo-station-crossing (a place: a public background)
const arm = record('site', ['so101-1']);
const tokyo = record('local', ['delivery-a', 'delivery-b'], { anchor: { lat: 35.68156, lon: 139.76522, bearingDeg: 90 } });
const tokyoBackground = { kind: 'geo', lat: 35.68156, lon: 139.76522, bearingDeg: 90 };
const floor = { source: 'corners', corners: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: 3 }, { x: 0, y: 0, z: 3 }] };

test('arm → Tokyo → arm → Tokyo: each time the site, the robots and the background are the record\'s', () => {
  const { hub, red } = setup();
  for (let round = 0; round < 2; round += 1) {
    let scene = hub.open(arm, { file: 'arm', record: arm });
    assert.equal(scene.site, 'site');
    assert.deepEqual(scene.devices.map((d) => d.id), ['so101-1']);
    assert.equal(scene.background, null, `round ${round}: Tokyo's background does not stay for the arm`);
    assert.equal(red.retained('ps-pane/scene').background, null, 'and the panes are told');
    scene = hub.open(tokyo, { file: 'tokyo', record: tokyo });
    assert.equal(scene.site, 'local');
    assert.deepEqual(scene.devices.map((d) => d.id), ['delivery-a', 'delivery-b']);
    assert.deepEqual(scene.background, tokyoBackground);
  }
  hub.close();
});

test('a floor an earlier record brought does not stay for a record without one; the camera fitted to it goes too', () => {
  const { hub } = setup();
  let scene = hub.open(record('local', ['a'], { floor }), { file: 'with-floor', record: arm });
  assert.deepEqual(scene.floor?.edgesM, [4, 3]);
  hub.setScene({ camera: { intr: { fx: 1 }, extr: { R: [] } } });
  scene = hub.open(arm, { file: 'arm', record: arm });
  assert.equal(scene.floor, null);
  assert.equal(scene.camera, null);
  hub.close();
});

test('a background and a floor the person chose stay for a record that has none, also after another record', () => {
  const { hub } = setup();
  hub.setScene({ background: { kind: 'still', name: 'desk.png' } });
  hub.setScene({ floor: { corners: floor.corners, edgesM: [4, 3] } });
  let scene = hub.open(arm, { file: 'arm', record: arm });
  assert.deepEqual(scene.background, { kind: 'still', name: 'desk.png' });
  assert.deepEqual(scene.floor?.edgesM, [4, 3]);
  scene = hub.open(record('local', ['b']), { file: 'b', record: arm });
  assert.deepEqual(scene.background, { kind: 'still', name: 'desk.png' });
  assert.deepEqual(scene.floor?.edgesM, [4, 3]);
  hub.close();
});

test('a background the person chooses after a record brought one is the person\'s: it stays for the next record', () => {
  const { hub } = setup();
  hub.open(tokyo, { file: 'tokyo', record: tokyo });
  hub.setScene({ background: { kind: 'geo', lat: 42.65132, lon: 143.18545, bearingDeg: 0 } });
  const scene = hub.open(arm, { file: 'arm', record: arm });
  assert.deepEqual(scene.background, { kind: 'geo', lat: 42.65132, lon: 143.18545, bearingDeg: 0 });
  hub.close();
});

test('what a record brought is still known after a restart (scene.json)', () => {
  const first = setup();
  first.hub.open(tokyo, { file: 'tokyo', record: tokyo });
  first.hub.close();
  const second = setup(first.userDir);
  assert.deepEqual(second.hub.scene().background, tokyoBackground);
  assert.equal(second.hub.open(arm, { file: 'arm', record: arm }).background, null);
  second.hub.close();
});
