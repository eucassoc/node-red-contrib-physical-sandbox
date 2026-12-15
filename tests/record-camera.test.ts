// 2026-12-15 (the owner): a record keeps the camera its floor was decided with — the lens and the pose, no pixels
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cameraOf, cameraToSite } from '../src/core/record-camera.js';
import { messagesToRecord, recordToMessages } from '../src/core/stream.js';
import { fromSite } from '../src/pscom/roundtrip.js';

const CAMERA = { intr: { fx: 800, fy: 800, cx: 640, cy: 360, width: 1280, height: 720, dist: [] as number[] }, extr: { R: [1, 0, 0, 0, -1, 0, 0, 0, -1], t: [0.5, 2, 4] } };

test('cameraOf keeps the lens and the pose only, and nothing that is not whole', () => {
  assert.deepEqual(cameraOf({ ...CAMERA, method: 'eye', pixels: [[1, 2]] }), CAMERA);
  assert.equal(cameraOf(null), null);
  assert.equal(cameraOf({ intr: { fx: 800 }, extr: CAMERA.extr }), null);
  assert.equal(cameraOf({ intr: CAMERA.intr, extr: { R: [1, 0, 0], t: [0, 0, 0] } }), null);
  assert.equal(cameraOf({ intr: { ...CAMERA.intr, height: 0 }, extr: CAMERA.extr }), null);
});

test('cameraToSite: a point of the site is seen where the world camera saw it', () => {
  const frame = { origin: { x: 1, y: 0.2, z: -2 }, yaw: 0.7, spanM: 3 };
  const site = cameraToSite(CAMERA, frame);
  const seen = (cam: typeof CAMERA, p: number[]) => [0, 1, 2].map((i) => cam.extr.R[i * 3] * p[0] + cam.extr.R[i * 3 + 1] * p[1] + cam.extr.R[i * 3 + 2] * p[2] + cam.extr.t[i]);
  for (const s of [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0.5, z: -1 }]) {
    const w = fromSite(s, frame);
    const a = seen(CAMERA, [w.x, w.y, w.z]);
    const b = seen(site, [s.x, s.y, s.z]);
    a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${v} vs ${b[i]}`));
  }
  assert.deepEqual(site.intr, CAMERA.intr);
});

const SCENE = (background: any, camera: any = CAMERA) => ({
  site: 'local', siteFrameId: null, background, camera,
  floor: { corners: [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y: 0, z: 1 }, { x: 0, y: 0, z: 1 }], edgesM: [2, 1] as [number, number] },
  devices: [], names: {},
});

test('a record keeps the camera of a picture, a video or the camera lined up; none on a 3D, a town or nothing', () => {
  for (const kind of ['still', 'video', 'camera']) {
    const { record } = messagesToRecord(SCENE(kind === 'camera' ? { kind } : { kind, name: 'a' }) as any, []);
    assert.ok(cameraOf(record.camera), kind);
  }
  for (const background of [{ kind: 'splat', name: 'a' }, { kind: 'usd', name: 'a' }, { kind: 'geo', lat: 35, lon: 139, bearingDeg: 90 }, null]) {
    const { record } = messagesToRecord(SCENE(background) as any, []);
    assert.equal('camera' in record, false, JSON.stringify(background));
  }
  assert.equal('camera' in messagesToRecord(SCENE({ kind: 'still', name: 'a' }, null) as any, []).record, false);
});

test('a record\'s camera comes back as the scene\'s, in the record\'s site, as it was written', () => {
  const { record } = messagesToRecord(SCENE({ kind: 'still', name: 'a' }) as any, []);
  const { scene } = recordToMessages(record);
  assert.deepEqual(scene.camera, record.camera);
  assert.equal(recordToMessages({ ...record, camera: { intr: {}, extr: {} } }).scene.camera, null);
});

test('a save over an opened record writes the camera lined up now, and keeps the record\'s own on an empty stage', async () => {
  const { mergeStreamInto } = await import('../src/core/stream.js');
  const { record } = messagesToRecord(SCENE({ kind: 'still', name: 'a' }) as any, []);
  const moved = { ...CAMERA, extr: { R: CAMERA.extr.R, t: [1, 1, 1] } };
  assert.deepEqual(mergeStreamInto(record, SCENE({ kind: 'still', name: 'a' }, moved) as any, []).camera.extr.t, [1, 1, 1]);
  assert.deepEqual(mergeStreamInto(record, SCENE(null) as any, []).camera, record.camera);
});
