// The plugin's routes on the admin app. Tests for src/plugin/routes.ts (with the hub behind them).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createHub, STREAM_MAX } from '../src/plugin/hub.js';
import { BACKGROUND_LIMIT, registerRoutes, safeName, SCENE_FILE_LIMIT, WORDS } from '../src/plugin/routes.js';
import { WORDS as PANE_WORDS, setLang } from '../src/pane/words.js';
import { PLAIN } from '../src/plugin/actions.js';

setLang('ja'); // the pane's sentences checked here are the Japanese ones
import { exportedText, fullLine, savedText, STREAM_MAX as PANE_STREAM_MAX } from '../src/pane/records-ui.js';
import { readSettings } from '../src/plugin/settings.js';
import { pending } from '../src/core/unsent.js';
import { intrinsicsFromFov, extrinsicsFromPose, projectPoint } from '../src/pscom/camera-model.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';
import { FakePsCom } from './helpers/fake-pscom.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'ps-routes-'));
const UNREACHABLE = 'http://127.0.0.1:9';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a png')]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(16)]);
// A 3DGS (.spz, version 4: NGSP bare) and a USD (.usda) as their first bytes and a little more
const SPZ = Buffer.concat([Buffer.from('NGSP'), Buffer.from([4, 0, 0, 0, 2, 0, 0, 0]), Buffer.alloc(32, 7)]);
const USDA = Buffer.from('#usda 1.0\n(\n    metersPerUnit = 0.01\n    upAxis = "Z"\n)\n\ndef Xform "World" {}\n');

function makeBundle(dir: string, id: string, extra: Record<string, unknown> = {}): void {
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'bundle.json'), JSON.stringify({
    id, displayName: `${id} name`, rootLink: 'base',
    links: { base: { visuals: [{ mesh: 'assets/base.bin', origin: {} }] } }, joints: [], ...extra,
  }));
  writeFileSync(join(dir, 'assets', 'base.bin'), `mesh of ${id}`);
}

/** The catalog side of PS.com, counting what is asked; with `hold`, every answer waits for it. */
function catalogFetch(calls: string[] = [], hold?: () => Promise<void>) {
  return async (url: string) => {
    const u = new URL(url);
    calls.push(u.pathname);
    if (hold) await hold();
    const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(body)).buffer });
    if (u.pathname === '/api/catalog/search') {
      const kind = u.searchParams.get('kind');
      return json({ items: kind === 'machine' ? [{ handle: 'physical-sandbox', name: 'so101', latest_version: '1', display: { ja: 'SO-101' }, kind }] : [] });
    }
    if (u.pathname.endsWith('/manifest') && !u.pathname.includes('/nothing/')) return json({ bundle: 'bundle.json', kind: 'machine' });
    if (u.pathname.endsWith('/files/bundle.json')) return json({ id: 'so101', links: { base: { visuals: [{ mesh: 'assets/a.bin' }, { mesh: 'assets/b.bin' }] } } });
    if (u.pathname.endsWith('/files/assets/a.bin') || u.pathname.endsWith('/files/assets/b.bin')) {
      return { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => new TextEncoder().encode(`bytes ${u.pathname.slice(-5)}`).buffer };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

async function setup(o: { catalogBase?: string; localDirs?: string[]; cacheRoot?: string; paneDir?: string; calls?: string[]; userDir?: string; hold?: () => Promise<void>; limits?: { media: number; scene: number } } = {}) {
  const userDir = o.userDir ?? tmp();
  const settings = readSettings({ catalogBase: o.catalogBase ?? UNREACHABLE, localMachineDirs: o.localDirs ?? [] }, { userDir, env: {} });
  const red = fakeRed({ userDir });
  const clock = fakeClock();
  const hub = createHub(red.RED, { userDir, settings, clock, pollMs: 0 });
  registerRoutes(red.RED, hub, { paneDir: o.paneDir ?? tmp(), cacheRoot: o.cacheRoot ?? tmp(), fetchImpl: catalogFetch(o.calls, o.hold) as any, backgroundLimits: o.limits });
  const base = await red.listen();
  // The pane's header goes with every call unless `pane: false`
  const call = async (method: string, path: string, body?: unknown, init: { type?: string; raw?: Buffer; pane?: boolean; headers?: Record<string, string> } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined || init.raw ? { 'Content-Type': init.type ?? (init.raw ? 'application/octet-stream' : 'application/json') } : {}),
        ...(init.pane === false ? {} : { 'X-PS-Pane': '1' }),
        ...init.headers,
      },
      body: init.raw ? new Uint8Array(init.raw) : body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text, type: res.headers.get('content-type') ?? '', referrer: res.headers.get('referrer-policy') };
  };
  return { red, hub, clock, base, call, userDir, close: async () => { hub.close(); await red.close(); } };
}

test('reads ask for flows.read and everything that changes something for flows.write', async () => {
  const s = await setup();
  try {
    const routes: [string, string, string][] = [
      ['GET', '/physical-sandbox/records/mine', 'flows.read'],
      ['GET', '/physical-sandbox/records/get', 'flows.read'],
      ['GET', '/physical-sandbox/records/search', 'flows.read'],
      ['GET', '/physical-sandbox/scene', 'flows.read'],
      ['GET', '/physical-sandbox/scene/background', 'flows.read'],
      ['GET', '/physical-sandbox/scene/background-collision', 'flows.read'],
      ['POST', '/physical-sandbox/scene/background-collision', 'flows.write'],
      ['GET', '/physical-sandbox/machines', 'flows.read'],
      ['GET', '/physical-sandbox/lists', 'flows.read'],
      ['GET', '/physical-sandbox/lists/a1', 'flows.read'],
      ['GET', '/physical-sandbox/bundles/resolve', 'flows.read'],
      ['GET', '/physical-sandbox/bundles/local/0/x/bundle.json', 'flows.read'],
      ['POST', '/physical-sandbox/scene/background', 'flows.write'],
      ['POST', '/physical-sandbox/scene/site', 'flows.write'],
      ['POST', '/physical-sandbox/scene/background-geo', 'flows.write'],
      ['POST', '/physical-sandbox/scene/background-camera', 'flows.write'],
      ['POST', '/physical-sandbox/scene/background-off', 'flows.write'],
      ['POST', '/physical-sandbox/scene/floor', 'flows.write'],
      ['POST', '/physical-sandbox/scene/camera', 'flows.write'],
      ['POST', '/physical-sandbox/scene/fixed-site', 'flows.write'],
      ['POST', '/physical-sandbox/scene/place', 'flows.write'],
      ['POST', '/physical-sandbox/scene/remove', 'flows.write'],
      ['POST', '/physical-sandbox/scene/goto', 'flows.write'],
      ['POST', '/physical-sandbox/scene/render', 'flows.write'],
      ['POST', '/physical-sandbox/login/logout', 'flows.write'],
      ['GET', '/physical-sandbox/login/status', 'flows.read'],
      ['POST', '/physical-sandbox/frames/feed', 'flows.write'],
      ['GET', '/physical-sandbox/pane/status', 'flows.read'],
      ['GET', '/physical-sandbox/record/opened', 'flows.read'],
      ['GET', '/physical-sandbox/trials', 'flows.read'],
      ['GET', '/physical-sandbox/trials/record', 'flows.read'],
      ['POST', '/physical-sandbox/collision/mode', 'flows.write'],
      ['POST', '/physical-sandbox/agent-frames', 'flows.write'],
      ['POST', '/physical-sandbox/stream/play', 'flows.write'],
      ['POST', '/physical-sandbox/stream/stop', 'flows.write'],
      ['POST', '/physical-sandbox/stream/resume', 'flows.write'],
      ['POST', '/physical-sandbox/stream/clear', 'flows.write'],
      ['POST', '/physical-sandbox/record/save', 'flows.write'],
      ['POST', '/physical-sandbox/record/export', 'flows.write'],
      ['POST', '/physical-sandbox/unsent/send', 'flows.write'],
      ['POST', '/physical-sandbox/unsent/remove', 'flows.write'],
      ['GET', '/physical-sandbox/unsent/record', 'flows.read'],
      ['POST', '/physical-sandbox/login/start', 'flows.write'],
      ['GET', '/physical-sandbox/login/poll', 'flows.write'],
    ];
    for (const [method, path] of routes) await s.call(method, path, method === 'POST' && !path.endsWith('background') ? {} : undefined);
    for (const [method, path, permission] of routes) assert.equal(s.red.permissions.get(`${method} ${path}`), permission, `${method} ${path}`);
    // The page and its code are static, like the editor's own files: they ask for no permission,
    // so the pane loads under adminAuth without a token in its address
    for (const path of ['/physical-sandbox/pane', '/physical-sandbox/pane/static/main.js']) {
      await s.call('GET', path);
      assert.equal(s.red.permissions.has(`GET ${path}`), false, path);
    }
  } finally { await s.close(); }
});

test('GET scene answers the scene', async () => {
  const s = await setup();
  try {
    const { status, json } = await s.call('GET', '/physical-sandbox/scene');
    assert.equal(status, 200);
    assert.deepEqual(json, s.hub.scene());
  } finally { await s.close(); }
});

test('a background still or video is kept in the user directory, set on the scene and served back', async () => {
  const s = await setup();
  try {
    let r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': encodeURIComponent('../../site photo.png') } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.background, { kind: 'still', name: 'site photo.png' });
    assert.deepEqual(s.hub.scene().background, { kind: 'still', name: 'site photo.png' });
    const dir = join(s.userDir, 'physical-sandbox', 'backgrounds');
    assert.deepEqual(readdirSync(dir), ['site photo.png']);
    const got = await fetch(`${s.base}/physical-sandbox/scene/background`);
    assert.equal(got.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), PNG);

    r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: MP4, type: 'video/mp4', headers: { 'X-PS-Name': 'walk.mp4' } });
    assert.deepEqual(r.json.background, { kind: 'video', name: 'walk.mp4' });
    assert.deepEqual(readdirSync(dir), ['walk.mp4'], 'only the picture in use is kept');
    assert.equal(s.red.retained('ps-pane/scene').background.kind, 'video');
  } finally { await s.close(); }
});

// 2026-11-26: a public background by latitude and longitude (PS.com geo-background.js)
test('a public background is set by its place: the camera goes back to the orbit, the picture file is not touched', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': 'yard.png' } });
    s.hub.setScene({ camera: { intr: { fx: 1 }, extr: { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] } } });
    let r = await s.call('POST', '/physical-sandbox/scene/background-geo', { text: '42.65132, 143.18545' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.background, { kind: 'geo', lat: 42.65132, lon: 143.18545, bearingDeg: 90 });
    assert.deepEqual(s.hub.scene().background, { kind: 'geo', lat: 42.65132, lon: 143.18545, bearingDeg: 90 });
    assert.equal(s.hub.scene().camera, null, 'a camera solved on the picture does not look at the town');
    assert.equal(s.red.retained('ps-pane/scene').background.kind, 'geo');
    // nothing to send as a file
    assert.equal((await fetch(`${s.base}/physical-sandbox/scene/background`)).status, 404);
    // numbers given as numbers, and the way back to no background
    r = await s.call('POST', '/physical-sandbox/scene/background-geo', { lat: 35.68, lon: 139.76 });
    assert.deepEqual(r.json.background, { kind: 'geo', lat: 35.68, lon: 139.76, bearingDeg: 90 });
    r = await s.call('POST', '/physical-sandbox/scene/background-geo', { off: true });
    assert.equal(r.status, 200);
    assert.equal(s.hub.scene().background, null);
  } finally { await s.close(); }
});

// 2026-12-13: 「背景を外す」 took only a town or the camera away; a picture or a 3D file stayed and nothing was said
test('背景を外す takes the background away whatever it is: a picture goes with the camera solved on it, the floor stays', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': 'yard.png' } });
    s.hub.setScene({ camera: { intr: { fx: 1 }, extr: { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] } } });
    const floor = s.hub.scene().floor;
    let r = await s.call('POST', '/physical-sandbox/scene/background-off', {});
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { background: null });
    assert.equal(s.hub.scene().background, null);
    assert.equal(s.hub.scene().camera, null, 'a camera solved on the picture has nothing to look at');
    assert.deepEqual(s.hub.scene().floor, floor);
    assert.equal(s.red.retained('ps-pane/scene').background, null);
    assert.equal((await fetch(`${s.base}/physical-sandbox/scene/background`)).status, 404);
    // nothing to take away: no fault; a town and the camera go the same way
    r = await s.call('POST', '/physical-sandbox/scene/background-off', {});
    assert.deepEqual([r.status, r.json], [200, { background: null }]);
    await s.call('POST', '/physical-sandbox/scene/background-geo', { lat: 35.68, lon: 139.76 });
    r = await s.call('POST', '/physical-sandbox/scene/background-off', {});
    assert.equal(s.hub.scene().background, null);
    await s.call('POST', '/physical-sandbox/scene/background-camera', { on: true });
    r = await s.call('POST', '/physical-sandbox/scene/background-off', {});
    assert.equal(s.hub.scene().background, null);
  } finally { await s.close(); }
});

// 2026-12-12: this computer's camera as the background (PS.com 「カメラを使う」): no file, kept over a restart
test("the pane's camera is a background of no file: the floor and the camera solved stay, the old picture goes, off takes it away", async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': 'yard.png' } });
    const solved = { intr: { fx: 1 }, extr: { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] } };
    s.hub.setScene({ camera: solved });
    let r = await s.call('POST', '/physical-sandbox/scene/background-camera', { on: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.background, { kind: 'camera' });
    assert.deepEqual(s.hub.scene().camera, solved, 'a camera on a stand is decided once');
    assert.deepEqual(s.red.retained('ps-pane/scene').background, { kind: 'camera' });
    assert.deepEqual(s.hub.backgroundsInUse(), [], 'the camera has no file to keep');
    // nothing to send as a file
    assert.equal((await fetch(`${s.base}/physical-sandbox/scene/background`)).status, 404);
    // a town's off does not take the camera away; the camera's off does
    r = await s.call('POST', '/physical-sandbox/scene/background-geo', { off: true });
    assert.deepEqual(s.hub.scene().background, { kind: 'camera' });
    r = await s.call('POST', '/physical-sandbox/scene/background-camera', {});
    assert.equal(r.status, 400);
    assert.equal(r.json.reason, 'bad-camera');
    assert.ok(r.json.message.ja && r.json.message.en);
    r = await s.call('POST', '/physical-sandbox/scene/background-camera', { off: true });
    assert.equal(r.status, 200);
    assert.equal(s.hub.scene().background, null);
  } finally { await s.close(); }
});

test('a place that cannot be read is refused in both languages, and the background stays', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/scene/background-geo', { text: '42.65132, 143.18545' });
    for (const body of [{ text: 'here' }, { text: '95, 10' }, { lat: '42', lon: 143 }, {}]) {
      const r = await s.call('POST', '/physical-sandbox/scene/background-geo', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.reason, 'bad-place');
      assert.ok(r.json.message.ja && r.json.message.en);
    }
    assert.equal(s.hub.scene().background?.kind, 'geo');
  } finally { await s.close(); }
});

test('a background that is not a picture or a video, or is over 50 MB, is refused in Japanese', async () => {
  const s = await setup();
  try {
    let r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: Buffer.from('just some text, not a picture') });
    assert.equal(r.status, 415);
    assert.equal(r.json.error, WORDS.notPicture);
    r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: Buffer.concat([PNG, Buffer.alloc(50 * 1024 * 1024)]) });
    assert.equal(r.status, 413);
    assert.equal(r.json.error, WORDS.backgroundTooLarge);
    assert.equal(s.hub.scene().background, null);
    assert.equal((await s.call('GET', '/physical-sandbox/scene/background')).status, 404);
  } finally { await s.close(); }
});

test('a 3DGS or USD background is kept, set on the scene with kind splat or usd, and served back', async () => {
  const s = await setup();
  try {
    const dir = join(s.userDir, 'physical-sandbox', 'backgrounds');
    for (const [bytes, name, kind] of [[SPZ, 'living room.spz', 'splat'], [USDA, 'aisle.usda', 'usd']] as const) {
      const r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: bytes, headers: { 'X-PS-Name': encodeURIComponent(name), 'X-PS-Want': kind } });
      assert.equal(r.status, 200, r.text);
      // What the file is, kept with it: a frame (.frame.json) is matched to it by these
      const fingerprint = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
      assert.deepEqual(r.json.background, { kind, name, ...fingerprint });
      assert.deepEqual(s.hub.scene().background, { kind, name, ...fingerprint });
      assert.deepEqual(readdirSync(dir), [name], 'only the background in use is kept, and no temporary file is left');
      const got = await fetch(`${s.base}/physical-sandbox/scene/background`);
      assert.equal(got.headers.get('content-type'), 'application/octet-stream');
      assert.deepEqual(Buffer.from(await got.arrayBuffer()), bytes);
    }
    // The bytes say what it is, not the menu it came from
    const r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: SPZ, headers: { 'X-PS-Name': 'room.spz' } });
    assert.equal(r.json.background.kind, 'splat');
  } finally { await s.close(); }
});

test('choosing a 3DGS or USD takes the solved camera away', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': 'site.png' } });
    let r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: pixelsOf(NEW_FLOOR), edgesM: [4, 3], width: WIDTH, height: HEIGHT });
    assert.equal(r.status, 200, r.text);
    assert.ok(s.hub.scene().camera);
    r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: SPZ, headers: { 'X-PS-Name': 'room.spz', 'X-PS-Want': 'splat' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(s.hub.scene().camera, null);
    assert.equal(s.hub.scene().floor, null, 'a floor decided on a picture does not stand in a 3DGS');
  } finally { await s.close(); }
});

// A floor in a 3DGS file, half a unit to the metre, +Y up; clicked clockwise as seen from the eye
const SPLAT_POINTS = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 0, z: 1.5 }, { x: 0, y: 0, z: 1.5 }];
const SPLAT_EYE = { x: 0.5, y: 0.8, z: 2.5 };
const SITE_CORNERS = [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y: 0, z: 3 }, { x: 0, y: 0, z: 3 }];
const roundedCorners = (corners: { x: number; y: number; z: number }[]) => corners.map(({ x, y, z }) => ({ x: Math.round(x * 1e6) / 1e6 + 0, y: Math.round(y * 1e6) / 1e6 + 0, z: Math.round(z * 1e6) / 1e6 + 0 }));

test('POST scene/floor with points sets the floor, writes the frame and answers as the picture\'s floor does; refusals use the same words', async () => {
  const s = await setup();
  try {
    const dir = join(s.userDir, 'physical-sandbox', 'backgrounds');
    // Points on a picture are not taken
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': 'site.png' } });
    let r = await s.call('POST', '/physical-sandbox/scene/floor', { points: SPLAT_POINTS, edgesM: [2, 3], eye: SPLAT_EYE });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, WORDS.badFloor);

    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: SPZ, headers: { 'X-PS-Name': 'room.spz', 'X-PS-Want': 'splat' } });
    assert.equal((await s.call('GET', '/physical-sandbox/scene/background-frame')).status, 204, 'no frame yet: nothing (no error in the browser)');
    r = await s.call('POST', '/physical-sandbox/scene/floor', { points: [SPLAT_POINTS[0], SPLAT_POINTS[3], SPLAT_POINTS[2], SPLAT_POINTS[1]], edgesM: [3, 2], eye: SPLAT_EYE });
    assert.deepEqual([r.status, r.json.error, r.json.reason], [422, WORDS.newReversed, 'mirrored']);
    const off = [...SPLAT_POINTS]; off[2] = { x: 1, y: 0.4, z: 1.5 };
    r = await s.call('POST', '/physical-sandbox/scene/floor', { points: off, edgesM: [2, 3], eye: SPLAT_EYE });
    assert.deepEqual([r.status, r.json.error, r.json.reason], [422, WORDS.notPlane, 'not-plane']);
    assert.equal(r.json.message.en, 'The 4 floor corners are not on one plane. Click corners on the floor again, clockwise from corner 1');
    r = await s.call('POST', '/physical-sandbox/scene/floor', { points: SPLAT_POINTS, edgesM: [0, 3], eye: SPLAT_EYE });
    assert.deepEqual([r.status, r.json.error], [400, WORDS.badFloor]);
    assert.equal(s.hub.scene().floor, null, 'nothing refused sets a floor');
    assert.ok(!existsSync(join(dir, 'room.spz.frame.json')));

    r = await s.call('POST', '/physical-sandbox/scene/floor', { points: SPLAT_POINTS, edgesM: [2, 9], eye: SPLAT_EYE });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { edgesM: [2, 3], derived: true });
    assert.deepEqual(roundedCorners(s.hub.scene().floor!.corners), SITE_CORNERS);
    assert.deepEqual(s.hub.scene().floor!.edgesM, [2, 3]);
    assert.equal(s.hub.scene().camera, null);
    const frame = JSON.parse(readFileSync(join(dir, 'room.spz.frame.json'), 'utf8'));
    assert.equal(frame.v, 1);
    assert.equal(frame.matrix.length, 16);
    assert.deepEqual(frame.points, SPLAT_POINTS);
    assert.deepEqual(frame.edgesM, [2, 3]);
    assert.deepEqual([frame.sha256, frame.bytes], [createHash('sha256').update(SPZ).digest('hex'), SPZ.length]);
    r = await s.call('GET', '/physical-sandbox/scene/background-frame');
    assert.deepEqual(r.json, frame);
  } finally { await s.close(); }
});

test('uploading another background keeps the frame files, and the same file opened again stands on its frame', async () => {
  const s = await setup();
  try {
    const dir = join(s.userDir, 'physical-sandbox', 'backgrounds');
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: SPZ, headers: { 'X-PS-Name': 'room.spz', 'X-PS-Want': 'splat' } });
    await s.call('POST', '/physical-sandbox/scene/floor', { points: SPLAT_POINTS, edgesM: [2, 3], eye: SPLAT_EYE });
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': 'site.png' } });
    assert.deepEqual(readdirSync(dir).sort(), ['room.spz.frame.json', 'site.png']);

    let r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: SPZ, headers: { 'X-PS-Name': 'room.spz', 'X-PS-Want': 'splat' } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(roundedCorners(s.hub.scene().floor!.corners), SITE_CORNERS, 'no clicking again');
    assert.equal((await s.call('GET', '/physical-sandbox/scene/background-frame')).status, 200);

    // Another file under the same name: the frame is not its own
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': 'site.png' } });
    const other = Buffer.concat([SPZ, Buffer.from('another room')]);
    r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: other, headers: { 'X-PS-Name': 'room.spz', 'X-PS-Want': 'splat' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(s.hub.scene().floor, null);
    assert.equal((await s.call('GET', '/physical-sandbox/scene/background-frame')).status, 204);
  } finally { await s.close(); }
});

/** A binary glTF (what splat-transform's --collision-mesh writes): its header and a JSON chunk. */
function glb(json: object = { asset: { version: '2.0' } }): Buffer {
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.write('glTF', 0, 'latin1');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + text.length, 8);
  head.writeUInt32LE(text.length, 12);
  head.write('JSON', 16, 'latin1');
  return Buffer.concat([head, text]);
}

test('a 3DGS takes its collision mesh, kept by the 3DGS file itself, and handed back when it is opened again', async () => {
  const s = await setup();
  try {
    const dir = join(s.userDir, 'physical-sandbox', 'backgrounds');
    const mesh = glb();
    let r = await s.call('GET', '/physical-sandbox/scene/background-collision');
    assert.equal(r.status, 204, 'no background: nothing');
    // Not while the background is no 3DGS
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': 'site.png' } });
    r = await s.call('POST', '/physical-sandbox/scene/background-collision', undefined, { raw: mesh });
    assert.deepEqual([r.status, r.json.error, r.json.reason], [409, WORDS.collisionNeedsSplat, 'not-splat']);
    assert.equal(r.json.message.en, 'Open a 3DGS background first');

    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: SPZ, headers: { 'X-PS-Name': 'room.spz', 'X-PS-Want': 'splat' } });
    assert.equal((await s.call('GET', '/physical-sandbox/scene/background-collision')).status, 204);
    // What is not a binary glTF is refused, and nothing is kept
    r = await s.call('POST', '/physical-sandbox/scene/background-collision', undefined, { raw: PNG });
    assert.deepEqual([r.status, r.json.error, r.json.reason], [415, WORDS.notCollisionMesh, 'not-collision-mesh']);
    assert.equal(r.json.message.en, 'Choose a .collision.glb (binary glTF)');
    r = await s.call('POST', '/physical-sandbox/scene/background-collision', undefined, { raw: mesh });
    assert.equal(r.status, 200, r.text);
    const sha = createHash('sha256').update(SPZ).digest('hex');
    assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.glb')), [`${sha}.collision.glb`]);
    r = await s.call('GET', '/physical-sandbox/scene/background-collision');
    assert.equal(r.status, 200);
    assert.ok(r.text.startsWith('glTF'));
    assert.equal(r.type, 'model/gltf-binary');

    // Another background, then the same 3DGS again (under another name): its mesh is there still
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': 'site.png' } });
    assert.ok(existsSync(join(dir, `${sha}.collision.glb`)), 'kept as frames are');
    assert.equal((await s.call('GET', '/physical-sandbox/scene/background-collision')).status, 204);
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: SPZ, headers: { 'X-PS-Name': 'same-room.spz', 'X-PS-Want': 'splat' } });
    assert.equal((await s.call('GET', '/physical-sandbox/scene/background-collision')).status, 200);
    // Another 3DGS has none
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: Buffer.concat([SPZ, Buffer.from('x')]), headers: { 'X-PS-Name': 'room.spz', 'X-PS-Want': 'splat' } });
    assert.equal((await s.call('GET', '/physical-sandbox/scene/background-collision')).status, 204);
  } finally { await s.close(); }
});

test('a collision mesh past its limit is refused before it is read', async () => {
  const s = await setup({ limits: { media: 1000, scene: 1000 } });
  try {
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: SPZ, headers: { 'X-PS-Name': 'room.spz', 'X-PS-Want': 'splat' } });
    const r = await s.call('POST', '/physical-sandbox/scene/background-collision', undefined, { raw: glb({ asset: { version: '2.0' }, pad: 'x'.repeat(2000) }) });
    assert.deepEqual([r.status, r.json.error], [413, WORDS.collisionTooLarge]);
  } finally { await s.close(); }
});

test('a USD with outside references is refused naming them, and nothing is kept', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: USDA, headers: { 'X-PS-Name': 'aisle.usda', 'X-PS-Want': 'usd' } });
    const refs = Buffer.from('#usda 1.0\n(\n    subLayers = [@base.usda@, @lights.usda@]\n)\ndef "Rack" (\n    references = @props/rack.usd@\n) {}\ndef "Far" (\n    payload = @omniverse://server/far.usd@\n) {}\n');
    const r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: refs, headers: { 'X-PS-Name': 'refs.usda', 'X-PS-Want': 'usd' } });
    assert.equal(r.status, 422);
    assert.equal(r.json.reason, 'usd-refs');
    assert.equal(r.json.error, 'この USD は、ほかのファイル（base.usda、lights.usda、props/rack.usd ほか 1 つ）を参照しているので開けません。1 つのファイルにまとめて書き出してください');
    assert.equal(r.json.message.en, 'This USD refers to other files (base.usda, lights.usda, props/rack.usd and 1 more), so it cannot be opened. Export it as one file');
    assert.deepEqual(r.json.files, ['base.usda', 'lights.usda', 'props/rack.usd', 'omniverse://server/far.usd']);
    assert.equal((s.hub.scene().background as any).name, 'aisle.usda', 'the background stays');
    assert.deepEqual(readdirSync(join(s.userDir, 'physical-sandbox', 'backgrounds')), ['aisle.usda'], 'nothing of it is kept');
    // A 3DGS is not looked through
    assert.equal((await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: SPZ, headers: { 'X-PS-Name': 'r.spz' } })).status, 200);
  } finally { await s.close(); }
});

test('a picture or a video over 50 MB is still refused; a 3DGS or USD may be up to 1 GB', async () => {
  assert.equal(BACKGROUND_LIMIT, 50 * 1024 * 1024);
  assert.equal(SCENE_FILE_LIMIT, 1024 * 1024 * 1024);
  const s = await setup({ limits: { media: 1000, scene: 4000 } });
  try {
    const call = (raw: Buffer, want?: string) => s.call('POST', '/physical-sandbox/scene/background', undefined, { raw, headers: { 'X-PS-Name': 'x', ...(want ? { 'X-PS-Want': want } : {}) } });
    let r = await call(Buffer.concat([PNG, Buffer.alloc(1200)]));
    assert.equal(r.status, 413);
    assert.equal(r.json.error, WORDS.backgroundTooLarge);
    r = await call(Buffer.concat([PNG, Buffer.alloc(1200)]), 'splat');
    assert.equal(r.status, 413, 'a picture is held to the picture limit whatever menu it came from');
    assert.equal(r.json.error, WORDS.backgroundTooLarge);
    r = await call(Buffer.concat([SPZ, Buffer.alloc(3000)]), 'splat');
    assert.equal(r.status, 200, r.text);
    r = await call(Buffer.concat([USDA, Buffer.alloc(3000, 0x20)]), 'usd');
    assert.equal(r.status, 200, r.text);
    r = await call(Buffer.concat([SPZ, Buffer.alloc(5000)]), 'splat');
    assert.equal(r.status, 413);
    assert.equal(r.json.error, WORDS.sceneFileTooLarge);
    assert.equal(r.json.message.en, 'A 3DGS or USD file can be 1 GB at most');
    assert.deepEqual([s.hub.scene().background?.kind, (s.hub.scene().background as any)?.name], ['usd', 'x'], 'a refused file leaves the background as it was');
    assert.deepEqual(readdirSync(join(s.userDir, 'physical-sandbox', 'backgrounds')), ['x'], 'and leaves no temporary file');
  } finally { await s.close(); }
});

test('the refusal names what was wanted: notSplat, notUsd, notPicture', async () => {
  const s = await setup();
  try {
    const text = Buffer.from('just some text, not a background');
    for (const [want, error, en] of [
      ['splat', WORDS.notSplat, 'Choose a .ply or .spz file for a 3DGS'],
      ['usd', WORDS.notUsd, 'Choose a .usd, .usda, .usdc or .usdz file for a USD'],
      ['media', WORDS.notPicture, null],
      [null, WORDS.notPicture, null],
    ] as const) {
      const r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: text, headers: want ? { 'X-PS-Want': want } : {} });
      assert.equal(r.status, 415, String(want));
      assert.equal(r.json.error, error);
      if (en) assert.equal(r.json.message.en, en);
    }
    assert.equal(WORDS.notSplat, '3DGS には .ply か .spz のファイルを選択してください');
    assert.equal(WORDS.notUsd, 'USD には .usd・.usda・.usdc・.usdz のファイルを選択してください');
    assert.equal(WORDS.sceneFileTooLarge, '3DGS と USD のファイルは 1 GB までです');
    assert.equal(s.hub.scene().background, null);
  } finally { await s.close(); }
});

// A camera 2.5 m up looking down 35°, as in PS.com's pose-solve tests, and floors in front of it
const WIDTH = 1920;
const HEIGHT = 1080;
const truth = () => ({
  intr: intrinsicsFromFov(60, WIDTH, HEIGHT),
  extr: extrinsicsFromPose({ fovDeg: 60, pitchDeg: 35, rollDeg: 0, heightM: 2.5 }, { origin: { x: 0, y: 0, z: 0 }, yaw: 0 }),
});
const pixelsOf = (worlds: { x: number; y: number; z: number }[]) => {
  const { intr, extr } = truth();
  return worlds.map((w) => { const p = projectPoint(intr, extr, w)!; return { u: p.u, v: p.v }; });
};
const NEW_FLOOR = [{ x: -2, y: 0, z: -5 }, { x: 2, y: 0, z: -5 }, { x: 2, y: 0, z: -2 }, { x: -2, y: 0, z: -2 }];
const TURNED_FLOOR = NEW_FLOOR.map(({ x, z }) => {
  const a = (30 * Math.PI) / 180;
  return { x: (x - 0) * Math.cos(a) - (z + 3.5) * Math.sin(a), y: 0, z: -3.5 + x * Math.sin(a) + (z + 3.5) * Math.cos(a) };
});

test('floor: four clicks and the length of 1→2 decide a new floor and the camera', async () => {
  const s = await setup();
  try {
    const r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: pixelsOf(TURNED_FLOOR), edgesM: [4, 9], width: WIDTH, height: HEIGHT });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.mirrored, false);
    assert.equal(r.json.derived, true, 'the depth comes from the picture, not the typed 9 m');
    assert.ok(r.json.residualPx < 0.1, `residualPx ${r.json.residualPx}`);
    assert.ok(Math.abs(r.json.edgesM[1] - 3) < 0.05, `depth ${r.json.edgesM[1]}`);
    const scene = s.hub.scene();
    assert.ok(scene.camera);
    assert.deepEqual(scene.floor?.corners[0], { x: 0, y: 0, z: 0 });
    assert.deepEqual(scene.floor?.edgesM, r.json.edgesM);
    assert.deepEqual(s.red.retained('ps-pane/scene').floor, scene.floor);
  } finally { await s.close(); }
});

test('floor: a new floor or a record\'s floor clicked the other way round is refused in Japanese', async () => {
  const s = await setup();
  try {
    const [p1, p2, p3, p4] = pixelsOf(NEW_FLOOR);
    let r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: [p1, p4, p3, p2], edgesM: [3, 4], width: WIDTH, height: HEIGHT });
    assert.equal(r.status, 422, r.text);
    assert.equal(r.json.reason, 'mirrored');
    assert.equal(r.json.error, WORDS.newReversed);
    assert.equal(WORDS.newReversed, '床の角の順番が逆回りです。映像の上で、角 1 から時計回りにもう一度指定してください');
    assert.equal(s.hub.scene().floor, null);
    assert.equal(s.hub.scene().camera, null);
    r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: [p1, p2, p3, p4], edgesM: [4, 3], width: WIDTH, height: HEIGHT });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.mirrored, false, 'clockwise on the picture');

    // The opened record has its own floor: its corners in its order
    const square = [{ x: -2, y: 0, z: -2 }, { x: 2, y: 0, z: -2 }, { x: 2, y: 0, z: -6 }, { x: -2, y: 0, z: -6 }];
    const record = { schemaVersion: 3, floor: { source: 'corners', corners: square }, equipment: { site: { id: 'local' }, devices: [] }, names: {}, traces: [], routes: [] };
    await s.call('POST', '/physical-sandbox/stream/play', { record, file: 'square.record.json' });
    assert.equal(s.hub.scene().camera, null);
    const [q1, q2, q3, q4] = pixelsOf(square);
    r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: [q1, q4, q3, q2], edgesM: [4, 4], width: WIDTH, height: HEIGHT });
    assert.equal(r.status, 422);
    assert.equal(r.json.reason, 'mirrored');
    assert.equal(r.json.error, '角の順番が逆です。角 1 から、同じ回り方でもう一度指定してください');
    assert.equal(s.hub.scene().camera, null);
    r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: [q1, q2, q3, q4], width: WIDTH, height: HEIGHT });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.mirrored, false);
    assert.deepEqual(s.hub.scene().floor?.corners, square, 'the record\'s floor stays');
    assert.ok(s.hub.scene().camera);
  } finally { await s.close(); }
});

test('floor: clicks on one line, or no lengths, are refused', async () => {
  const s = await setup();
  try {
    const line = [0, 1, 2, 3].map((i) => ({ u: 200 + 300 * i, v: 700 }));
    let r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: line, edgesM: [4, 3], width: WIDTH, height: HEIGHT });
    assert.equal(r.status, 422);
    assert.equal(r.json.reason, 'flat');
    r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: pixelsOf(TURNED_FLOOR), width: WIDTH, height: HEIGHT });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, WORDS.badFloor);
    r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: pixelsOf(TURNED_FLOOR), edgesM: [4, 3] });
    assert.equal(r.status, 400);
  } finally { await s.close(); }
});

test('machines: the catalog, the cache and local folders, each row with where its bundle is served from', async () => {
  const local = tmp();
  makeBundle(join(local, 'myarm'), 'myarm');
  const cacheRoot = tmp();
  makeBundle(join(cacheRoot, 'catalog', 'physical-sandbox', 'g1', '3'), 'g1');
  const s = await setup({ localDirs: [local], cacheRoot });
  try {
    const r = await s.call('GET', '/physical-sandbox/machines');
    assert.equal(r.status, 200);
    assert.equal(r.json.offline, false);
    assert.deepEqual(r.json.machines.map((m: any) => [m.ref, m.source, m.bundle?.bundleUrl]), [
      ['physical-sandbox/so101:1', 'catalog', '/physical-sandbox/bundles/catalog/physical-sandbox/so101/1/bundle.json'],
      ['physical-sandbox/g1:3', 'cache', '/physical-sandbox/bundles/cache/physical-sandbox/g1/3/bundle.json'],
      ['myarm', 'local', '/physical-sandbox/bundles/local/0/myarm/bundle.json'],
    ]);
    const resolved = await s.call('GET', '/physical-sandbox/bundles/resolve?product=myarm');
    assert.deepEqual(resolved.json, r.json.machines[2].bundle);
    assert.equal((await s.call('GET', r.json.machines[1].bundle.bundleUrl)).json.id, 'g1');
    const missing = await s.call('GET', '/physical-sandbox/bundles/resolve?product=nothing');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, WORDS.noProduct);
  } finally { await s.close(); }
});

test('bundle files: a local file is served, anything outside the bundle is not; catalog files come through a cache', async () => {
  const local = tmp();
  makeBundle(join(local, 'myarm'), 'myarm');
  writeFileSync(join(local, 'secret.txt'), 'secret');
  const calls: string[] = [];
  const s = await setup({ localDirs: [local], calls });
  try {
    let r = await s.call('GET', '/physical-sandbox/bundles/local/0/myarm/assets/base.bin');
    assert.equal(r.status, 200);
    assert.equal(r.text, 'mesh of myarm');
    for (const bad of ['/physical-sandbox/bundles/local/0/myarm/%2e%2e/secret.txt', '/physical-sandbox/bundles/local/0/%2e%2e/secret.txt', '/physical-sandbox/bundles/local/0/myarm/secret.txt']) {
      assert.equal((await s.call('GET', bad)).status, 404, bad);
    }
    r = await s.call('GET', '/physical-sandbox/bundles/catalog/physical-sandbox/so101/1/assets/a.bin');
    assert.equal(r.status, 200);
    assert.equal(r.text, 'bytes a.bin');
    r = await s.call('GET', '/physical-sandbox/bundles/catalog/physical-sandbox/so101/1/assets/b.bin');
    assert.equal(r.text, 'bytes b.bin');
    assert.equal(calls.filter((c) => c.endsWith('/manifest')).length, 1, 'the manifest is asked once');
    assert.equal(calls.filter((c) => c.endsWith('/bundle.json')).length, 1, 'bundle.json is asked once');
    assert.equal((await s.call('GET', '/physical-sandbox/bundles/catalog/physical-sandbox/so101/1/assets/c.bin')).status, 404);
  } finally { await s.close(); }
});

test('place takes a height: a robot\'s feet at it, a box half its own height above it; none is 0; a move with one takes it', async () => {
  const local = tmp();
  makeBundle(join(local, 'myarm'), 'myarm');
  makeBundle(join(local, 'crate'), 'crate', { kind: 'object', links: {}, dimensions: { length: 0.6, width: 0.4, height: 0.3 } });
  const s = await setup({ localDirs: [local] });
  try {
    let r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'myarm', xyz: [1, 2, 0.74] });
    assert.deepEqual(r.json.device.pose.xyz, [1, 2, 0.74], 'on a table top 0.74 m up');
    r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'crate', xyz: [3, 0, 0.74] });
    assert.deepEqual(r.json.device.pose.xyz, [3, 0, 0.89]);
    r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'myarm', xyz: [0, 0] });
    assert.deepEqual(r.json.device.pose.xyz, [0, 0, 0], 'no height: on the floor');
    r = await s.call('POST', '/physical-sandbox/scene/place', { id: 'myarm-1', product: 'myarm', xyz: [5, 5] });
    assert.deepEqual(r.json.device.pose.xyz, [5, 5, 0.74], 'moved with none: kept');
    r = await s.call('POST', '/physical-sandbox/scene/place', { id: 'myarm-1', product: 'myarm', xyz: [6, 5, 0] });
    assert.deepEqual(r.json.device.pose.xyz, [6, 5, 0], 'moved down onto the floor');
    r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'myarm', xyz: [0, 0, Number.NaN] });
    assert.equal(r.status, 400);
  } finally { await s.close(); }
});

test('an object whose bundle draws something is placed as its own shape, as PS.com places it; one that draws nothing is a box of its size', async () => {
  const local = tmp();
  makeBundle(join(local, 'statue'), 'statue', { kind: 'object', dimensions: { lengthM: 10.3, widthM: 6.8, heightM: 4.3 } });
  makeBundle(join(local, 'block'), 'block', { kind: 'object', links: {}, dimensions: { lengthM: 1.2, widthM: 0.8, heightM: 0.5 } });
  const s = await setup({ localDirs: [local] });
  try {
    let r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'statue', xyz: [1, 2] });
    assert.deepEqual(r.json.device, { id: 'statue-1', product: 'statue', owner: 'viewer', parent: 'site', pose: { xyz: [1, 2, 0], rpy: [0, 0, 0] } }, 'no box: the pane draws its bundle, standing on the floor');
    r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'block', xyz: [0, 0] });
    assert.deepEqual([r.json.device.type, r.json.device.shape, r.json.device.pose.xyz], ['item', { sizeM: [1.2, 0.8, 0.5] }, [0, 0, 0.25]], 'the size as bundle.json writes it (lengthM, widthM, heightM)');
  } finally { await s.close(); }
});

test('place adds robots and boxes with ids <name>-<n>; placing an id again moves it; remove takes it away', async () => {
  const local = tmp();
  makeBundle(join(local, 'myarm'), 'myarm');
  makeBundle(join(local, 'crate'), 'crate', { kind: 'object', links: {}, dimensions: { length: 0.6, width: 0.4, height: 0.3 } });
  makeBundle(join(local, 'pallet'), 'pallet', { kind: 'object', links: {} });
  const s = await setup({ localDirs: [local] });
  try {
    let r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'myarm', xyz: [1, 2, 5], yaw: 0.5 });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.device, { id: 'myarm-1', product: 'myarm', owner: 'viewer', parent: 'site', pose: { xyz: [1, 2, 5], rpy: [0, 0, 0.5] } }, 'a third value is the height its feet stand at (2026-12-11)');
    r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'myarm', xyz: [0, 0] });
    assert.equal(r.json.device.id, 'myarm-2');
    r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'crate', xyz: [3, 0] });
    assert.deepEqual(r.json.device, {
      id: 'crate-1', product: 'crate', owner: 'viewer', parent: 'site', pose: { xyz: [3, 0, 0.15], rpy: [0, 0, 0] },
      type: 'item', shape: { sizeM: [0.6, 0.4, 0.3] },
    }, 'a box stands on the floor: its middle half its height up');
    r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'pallet', xyz: [4, 0, 9] });
    assert.deepEqual(r.json.device.shape, { sizeM: [0.2, 0.2, 0.2] });
    assert.deepEqual(r.json.device.pose.xyz, [4, 0, 9.1], 'a box on a surface 9 m up: its middle half its height above it');
    // a catalog robot the listing called a machine is placed without fetching anything
    await s.call('GET', '/physical-sandbox/machines');
    r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'physical-sandbox/so101:1', xyz: [5, 0], id: 'left' });
    assert.equal(r.json.device.id, 'left');
    assert.equal(r.json.device.type, undefined);

    r = await s.call('POST', '/physical-sandbox/scene/place', { id: 'myarm-1', product: 'myarm', xyz: [7, 8], yaw: 1 });
    assert.deepEqual(r.json.device.pose, { xyz: [7, 8, 5], rpy: [0, 0, 1] }, 'moved with no height: its height kept');
    const scene = s.hub.scene();
    assert.deepEqual(scene.devices.map((d) => d.id), ['myarm-1', 'myarm-2', 'crate-1', 'pallet-1', 'left']);
    assert.deepEqual(scene.names, { 'myarm-1': 'myarm-1', 'myarm-2': 'myarm-2', 'crate-1': 'crate-1', 'pallet-1': 'pallet-1', left: 'left' });

    assert.equal((await s.call('POST', '/physical-sandbox/scene/place', { product: 'myarm', xyz: [0, 0], id: 'crate-1' })).status, 200, 'an id there moves that device');
    assert.equal((await s.call('POST', '/physical-sandbox/scene/place', { product: 'myarm', xyz: ['a', 0] })).status, 400);
    assert.equal((await s.call('POST', '/physical-sandbox/scene/place', { product: 'a/b/c', xyz: [0, 0] })).status, 400);

    r = await s.call('POST', '/physical-sandbox/scene/remove', { id: 'myarm-2' });
    assert.equal(r.status, 200);
    assert.deepEqual(s.hub.scene().devices.map((d) => d.id), ['myarm-1', 'crate-1', 'pallet-1', 'left']);
    assert.equal(Object.hasOwn(s.hub.scene().names, 'myarm-2'), false);
    assert.equal((await s.call('POST', '/physical-sandbox/scene/remove', { id: 'myarm-2' })).status, 404);
  } finally { await s.close(); }
});

test('scene/render gives a placed robot one colour (render.colorHex) and null takes it away; it is kept through moving, export and opening again', async () => {
  const local = tmp();
  makeBundle(join(local, 'myarm'), 'myarm');
  const s = await setup({ localDirs: [local] });
  try {
    await s.call('POST', '/physical-sandbox/scene/place', { product: 'myarm', xyz: [1, 0] });
    let r = await s.call('POST', '/physical-sandbox/scene/render', { id: 'myarm-1', colorHex: '#2FBF71' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.device.render, { colorHex: '#2fbf71' }, 'written in lower case');
    assert.deepEqual(s.hub.scene().devices[0].render, { colorHex: '#2fbf71' });
    assert.deepEqual(s.red.retained('ps-pane/scene').devices[0].render, { colorHex: '#2fbf71' }, 'the panes are told');
    // moved and turned: the colour stays
    await s.call('POST', '/physical-sandbox/scene/place', { id: 'myarm-1', product: 'myarm', xyz: [2, 0], yaw: 1 });
    assert.deepEqual(s.hub.scene().devices[0].render, { colorHex: '#2fbf71' });

    const exported = await s.call('POST', '/physical-sandbox/record/export', { name: 'coloured' });
    const record = JSON.parse(readFileSync(exported.json.file, 'utf8'));
    assert.deepEqual(record.equipment.devices[0].render, { colorHex: '#2fbf71' });
    await s.call('POST', '/physical-sandbox/scene/render', { id: 'myarm-1', colorHex: null });
    assert.equal('render' in s.hub.scene().devices[0], false, '色なし: no render');
    r = await s.call('POST', '/physical-sandbox/stream/play', { record });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(s.hub.scene().devices[0].render, { colorHex: '#2fbf71' }, 'opened again: coloured');

    // what else a render holds stays; null takes the colour only
    s.hub.setScene({ devices: [{ ...s.hub.scene().devices[0], render: { colorHex: '#2fbf71', opacity: 0.5 } }] });
    r = await s.call('POST', '/physical-sandbox/scene/render', { id: 'myarm-1', colorHex: null });
    assert.deepEqual(r.json.device.render, { opacity: 0.5 });

    for (const bad of [{ id: 'myarm-1', colorHex: 'green' }, { id: 'myarm-1', colorHex: '#12345' }, { id: 'myarm-1' }, { id: 'myarm-1', colorHex: 5 }]) {
      r = await s.call('POST', '/physical-sandbox/scene/render', bad);
      assert.deepEqual([r.status, r.json.reason, r.json.error], [400, 'bad-render', WORDS.badRender], JSON.stringify(bad));
    }
    r = await s.call('POST', '/physical-sandbox/scene/render', { id: 'nobody', colorHex: '#000000' });
    assert.deepEqual([r.status, r.json.reason], [404, 'no-device']);
  } finally { await s.close(); }
});

test('scene/render takes kind plain (render {kind: "plain"}) or product (no render); a colour then replaces the kind; plain is kept through export and opening again', async () => {
  const local = tmp();
  makeBundle(join(local, 'myarm'), 'myarm');
  const s = await setup({ localDirs: [local] });
  try {
    await s.call('POST', '/physical-sandbox/scene/place', { product: 'myarm', xyz: [1, 0] });
    assert.equal('render' in s.hub.scene().devices[0], false, 'placed: no render (product colours)');
    let r = await s.call('POST', '/physical-sandbox/scene/render', { id: 'myarm-1', kind: 'plain' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.device.render, { kind: 'plain' });
    assert.deepEqual(s.red.retained('ps-pane/scene').devices[0].render, { kind: 'plain' }, 'the panes are told');

    const exported = await s.call('POST', '/physical-sandbox/record/export', { name: 'plain' });
    const record = JSON.parse(readFileSync(exported.json.file, 'utf8'));
    assert.deepEqual(record.equipment.devices[0].render, { kind: 'plain' });

    r = await s.call('POST', '/physical-sandbox/scene/render', { id: 'myarm-1', colorHex: '#E5484D' });
    assert.deepEqual(r.json.device.render, { colorHex: '#e5484d' }, 'a colour replaces the kind');
    r = await s.call('POST', '/physical-sandbox/scene/render', { id: 'myarm-1', kind: 'plain' });
    assert.deepEqual(r.json.device.render, { kind: 'plain' }, 'plain replaces the colour');
    r = await s.call('POST', '/physical-sandbox/scene/render', { id: 'myarm-1', kind: 'product' });
    assert.equal(r.status, 200, r.text);
    assert.equal('render' in r.json.device, false, 'product: render taken away');
    assert.equal('render' in s.hub.scene().devices[0], false);

    r = await s.call('POST', '/physical-sandbox/stream/play', { record });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(s.hub.scene().devices[0].render, { kind: 'plain' }, 'opened again: plain');

    for (const bad of [{ id: 'myarm-1', kind: 'surface' }, { id: 'myarm-1', kind: 5 }, { id: 'myarm-1', kind: null }, { id: 'myarm-1', kind: 'plain', colorHex: '#000000' }]) {
      r = await s.call('POST', '/physical-sandbox/scene/render', bad);
      assert.deepEqual([r.status, r.json.reason, r.json.error], [400, 'bad-render-kind', WORDS.badRenderKind], JSON.stringify(bad));
    }
    r = await s.call('POST', '/physical-sandbox/scene/render', { id: 'nobody', kind: 'plain' });
    assert.deepEqual([r.status, r.json.reason], [404, 'no-device']);
  } finally { await s.close(); }
});

test('goto sends a placed robot to a floor point by hand; moving one by place says where it now stands', async () => {
  const local = tmp();
  makeBundle(join(local, 'myarm'), 'myarm');
  const s = await setup({ localDirs: [local] });
  try {
    await s.call('POST', '/physical-sandbox/scene/place', { product: 'myarm', xyz: [0, 0] });
    let r = await s.call('POST', '/physical-sandbox/scene/goto', { id: 'myarm-1', to: [1, 0] });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.kind, 'drive');
    assert.equal(r.json.defaults, true, 'a bundle that says nothing of how it drives: driven on assumed figures');
    assert.equal((await s.call('POST', '/physical-sandbox/scene/goto', { id: 'myarm-1', to: ['a', 0] })).status, 400);
    r = await s.call('POST', '/physical-sandbox/scene/goto', { id: 'nobody', to: [1, 0] });
    assert.deepEqual([r.status, r.json.reason], [404, 'no-device']);
    // put somewhere by hand: one state from the hand where it stands now
    await s.call('POST', '/physical-sandbox/scene/place', { id: 'myarm-1', product: 'myarm', xyz: [5, 6], yaw: 1 });
    const last = s.hub.streamBuffer().filter((m) => m.topic === 'ps/local/myarm-1/state').at(-1)!;
    assert.deepEqual([last.payload.position, last.payload.yaw], [[5, 6, 0], 1]);
  } finally { await s.close(); }
});

const walkRecord = {
  schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [],
  equipment: { site: { id: 'local' }, devices: [{ id: 'arm', product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } }] },
  names: { arm: 'arm' },
  traces: [{ deviceId: 'arm', samples: [{ t: 0, joints: { j: 0 } }, { t: 1, joints: { j: 1 } }] }],
  routes: [],
};

test('stream/play opens a record (sent, or from PS.com) and plays it to the panes; stop and clear', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'walk', '3', walkRecord, { visibility: 'public' });
  const s = await setup({ catalogBase: fake.base });
  try {
    let r = await s.call('POST', '/physical-sandbox/stream/play', { record: walkRecord, file: 'walk.record.json' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.source, r.json.count, r.json.duration], ['walk.record.json', 2, 1]);
    assert.deepEqual(s.hub.scene().devices.map((d) => d.id), ['arm']);
    assert.deepEqual(s.red.retained('ps-pane/status').opened, { file: 'walk.record.json' });
    // 2026-12-13: the pane compares another record with the opened one, so it is given the record itself
    const opened = await s.call('GET', '/physical-sandbox/record/opened');
    assert.equal(opened.status, 200);
    assert.deepEqual(opened.json, { record: walkRecord, source: { file: 'walk.record.json' } });
    assert.equal(s.red.retained('ps-pane/status').can.compare, true);
    assert.equal(s.red.published.filter((p) => p.topic === 'ps-pane/state').length, 1, 'the sample at t = 0 at once');
    s.clock.advance(1000);
    assert.equal(s.red.published.filter((p) => p.topic === 'ps-pane/state').length, 2);

    r = await s.call('POST', '/physical-sandbox/stream/play', { ref: 'ada/walk', loop: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.source, 'ada/walk:3');
    assert.deepEqual(s.red.retained('ps-pane/status').opened, { ref: 'ada/walk', version: '3', own: false });
    assert.notEqual(s.red.retained('ps-pane/status').playing, null);
    r = await s.call('POST', '/physical-sandbox/stream/stop');
    assert.equal(r.json.status.playing, null);
    assert.equal(s.hub.streamBuffer().length, 2, 'the opened record\'s states, however much was played');
    r = await s.call('POST', '/physical-sandbox/stream/clear');
    assert.equal(r.json.status.recorded, 0);
    r = await s.call('POST', '/physical-sandbox/record/export', { name: 'after-clear' });
    const exported = JSON.parse(readFileSync(r.json.file, 'utf8'));
    assert.deepEqual([exported.traces, exported.equipment.devices.map((d: any) => d.id)], [[], ['arm']], '記録を空にする lets the opened record\'s traces go: a save writes only what comes after');

    assert.equal((await s.call('POST', '/physical-sandbox/stream/play', { ref: 'ada/none' })).status, 404);
    assert.equal((await s.call('POST', '/physical-sandbox/stream/play', {})).status, 400);
    await fake.stop();
    r = await s.call('POST', '/physical-sandbox/stream/play', { ref: 'ada/walk' });
    assert.equal(r.status, 503);
    assert.equal(r.json.error, WORDS.offline);
  } finally { await s.close(); await fake.stop(); }
});

// 2026-12-15: the two boxes of PS.com's 記録を開く (record-send.js), as psbx's stage hub answers them
const moveRecord = {
  schemaVersion: 3, name: 'Move', frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [],
  equipment: {
    site: { id: 'local' },
    devices: [
      { id: 'left', product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [2, 0, 0], rpy: [0, 0, 0] } },
      { id: 'scout-1', product: 'physical-sandbox/scout:1', owner: 'viewer', parent: 'site', pose: { xyz: [0, 3, 0], rpy: [0, 0, 0] } },
    ],
  },
  names: { left: 'left', 'scout-1': 'scout-1' },
  traces: [
    { deviceId: 'left', samples: [{ t: 0, joints: { j: 0 } }, { t: 1, joints: { j: 1 } }] },
    { deviceId: 'scout-1', samples: [{ t: 0, position: [0, 3, 0] }, { t: 1, position: [1, 3, 0] }] },
  ],
  routes: [],
};

test('stream/play with its position alone stands the record and plays nothing; with neither box it is refused in both languages', async () => {
  const s = await setup();
  try {
    let r = await s.call('POST', '/physical-sandbox/stream/play', { record: walkRecord, file: 'walk.record.json', position: true, motion: false });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.count, r.json.unmatched, r.json.status.playing], [0, [], null]);
    assert.deepEqual(s.red.retained('ps-pane/status').opened, { file: 'walk.record.json' });
    assert.deepEqual(s.hub.scene().devices.map((d) => d.id), ['arm']);
    assert.equal(s.red.published.filter((p) => p.topic === 'ps-pane/state').length, 0, 'nothing played');
    // played again from the hub's copy, both boxes by default
    r = await s.call('POST', '/physical-sandbox/stream/play', { replay: true });
    assert.deepEqual([r.status, r.json.count, r.json.unmatched], [200, 2, []]);
    for (const bad of [{ record: walkRecord, position: false, motion: false }, { replay: true, position: false, motion: false }]) {
      r = await s.call('POST', '/physical-sandbox/stream/play', bad);
      assert.deepEqual([r.status, r.json.reason, r.json.message], [400, 'nothing', { ja: '「位置」か「動き」を選んでください', en: 'Choose Position or Motion' }], JSON.stringify(bad));
    }
    assert.equal((await s.call('POST', '/physical-sandbox/stream/play', { position: false, motion: false })).json.reason, 'no-record', 'no record is said first');
  } finally { await s.close(); }
});

test('stream/play with its motion alone moves what stands from where it was put, names the robots with none to move, and opens the record as laid on what stands', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'move', '2', moveRecord, { visibility: 'public' });
  const s = await setup({ catalogBase: fake.base });
  try {
    await s.call('POST', '/physical-sandbox/stream/play', { record: twoRecord, file: 'two.record.json', motion: false });
    let r = await s.call('POST', '/physical-sandbox/stream/play', { record: moveRecord, file: 'move.record.json', position: false, motion: true });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.source, r.json.count, r.json.unmatched], ['move.record.json', 2, ['scout-1']]);
    // 2026-12-16 (the owner): the record laid is the one open (its name in 記録 ▾, 比べる's A, what a save writes)
    assert.deepEqual(r.json.status.opened, { file: 'move.record.json', laid: true }, 'the record laid is the opened one');
    assert.deepEqual(s.hub.scene().devices.map((d) => [d.id, d.pose?.xyz]), [['arm', [0, 0, 0]], ['box', [1, 0, 0]]], 'what stands stays where it was put');
    let opened = await s.call('GET', '/physical-sandbox/record/opened');
    assert.deepEqual(opened.json.source, { file: 'move.record.json' });
    assert.deepEqual(opened.json.record.equipment.devices.map((d: any) => [d.id, d.pose?.xyz]), [['arm', [0, 0, 0]], ['box', [1, 0, 0]]], '比べる\'s A: what stands, as it stands');
    assert.deepEqual(opened.json.record.traces.map((t: any) => [t.deviceId, t.samples.length]), [['arm', 2]], 'with the motion laid on it, and none of the record stood before');
    const played = s.red.published.filter((p) => p.topic === 'ps-pane/state').map((p) => p.data.topic);
    assert.deepEqual(played, ['ps/local/arm/state'], 'left\'s motion moves the arm of the same product');
    s.clock.advance(1000);
    // played again: the record last played, on what stands
    r = await s.call('POST', '/physical-sandbox/stream/play', { replay: true, position: false, motion: true });
    assert.deepEqual([r.json.source, r.json.count, r.json.unmatched], ['move.record.json', 2, ['scout-1']]);
    assert.deepEqual(r.json.status.opened, { file: 'move.record.json', laid: true });
    // what a save writes: what stands, the motion laid, the record's name; nothing of two.record.json
    r = await s.call('POST', '/physical-sandbox/record/export', { name: 'laid' });
    const saved = JSON.parse(readFileSync(r.json.file, 'utf8'));
    assert.deepEqual(saved.equipment.devices.map((d: any) => [d.id, d.pose?.xyz]), [['arm', [0, 0, 0]], ['box', [1, 0, 0]]]);
    assert.deepEqual(saved.traces.map((t: any) => [t.deviceId, t.samples.length]), [['arm', 2]]);
    assert.equal(saved.name, moveRecord.name);
    // with its position it is stood
    r = await s.call('POST', '/physical-sandbox/stream/play', { replay: true, position: true, motion: true });
    assert.deepEqual([r.json.count, r.json.unmatched, r.json.status.opened], [4, [], { file: 'move.record.json' }]);
    assert.deepEqual(s.hub.scene().devices.map((d) => d.id), ['left', 'scout-1']);
    // a record of PS.com by its name, its motion alone: PS.com is asked, the stage is not stood as it
    await s.call('POST', '/physical-sandbox/stream/play', { record: twoRecord, file: 'two.record.json', motion: false });
    r = await s.call('POST', '/physical-sandbox/stream/play', { ref: 'ada/move', position: false });
    assert.deepEqual([r.status, r.json.source, r.json.count, r.json.unmatched], [200, 'ada/move:2', 2, ['scout-1']]);
    assert.deepEqual(r.json.status.opened, { ref: 'ada/move', version: '2', own: false, laid: true });
    opened = await s.call('GET', '/physical-sandbox/record/opened');
    assert.deepEqual(opened.json.source, { ref: 'ada/move', version: '2', own: false });
    assert.deepEqual(s.hub.scene().devices.map((d) => d.id), ['arm', 'box'], 'the stage is not stood as the record');
    // another record opened since: 再生 plays the opened one, not the one played on what stood
    s.hub.open(walkRecord, { file: 'walk.record.json', record: walkRecord });
    r = await s.call('POST', '/physical-sandbox/stream/play', { replay: true });
    assert.deepEqual([r.json.source, r.json.count], ['walk.record.json', 2]);
  } finally { await s.close(); await fake.stop(); }
});

// 2026-12-16: on psbx the floor fitted on a strip of tape (0.061 m) stopped a dataset from playing: the record
// laid carried the stage's floor and was read back as a record, whose floor must be 0.2 m across
test('a record is laid on a stage whose floor is smaller than a record may bring', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/stream/play', { record: twoRecord, file: 'two.record.json', motion: false });
    const small = [{ x: 0, y: 0, z: 0 }, { x: 0.061, y: 0, z: 0 }, { x: 0.061, y: 0, z: 0.129 }, { x: 0, y: 0, z: 0.129 }];
    s.hub.setScene({ floor: { corners: small, edgesM: [0.061, 0.129] } } as any);
    let r = await s.call('POST', '/physical-sandbox/stream/play', { record: moveRecord, file: 'move.record.json', position: false, motion: true });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.count, r.json.status.opened], [2, { file: 'move.record.json', laid: true }]);
    r = await s.call('POST', '/physical-sandbox/stream/play', { replay: true, position: false, motion: true });
    assert.deepEqual([r.status, r.json.count], [200, 2]);
    assert.equal(r.json.status.playing.source, 'move.record.json');
  } finally { await s.close(); }
});

// 2026-12-16 (the owner): a small floor is a floor: what stands on it is written as a record (export, save)
test('a stage whose floor is a strip of tape (6 cm by 13 cm) is exported as a record with that floor', async () => {
  const s = await setup();
  try {
    const small = [{ x: 0, y: 0, z: 0 }, { x: 0.061, y: 0, z: 0 }, { x: 0.061, y: 0, z: 0.129 }, { x: 0, y: 0, z: 0.129 }];
    s.hub.setScene({ devices: twoRecord.equipment.devices, floor: { corners: small, edgesM: [0.061, 0.129] } } as any);
    const r = await s.call('POST', '/physical-sandbox/record/export', { name: 'tape' });
    assert.equal(r.status, 200, r.text);
    const saved = JSON.parse(readFileSync(r.json.file, 'utf8'));
    assert.deepEqual(saved.floor.corners, small);
    assert.deepEqual(saved.markers.map((m: any) => [m.x, m.y, m.z]), [[0, 0, 0], [0.061, 0, 0]]);
  } finally { await s.close(); }
});

// 2026-12-16 (the owner): 「開いている記録の表示を直して、保存や比べるも確かめて」
test('a record laid on what stands (its motion alone) is saved as it stands: over it when it is one\'s own, as new based on it; then it is the record saved, no longer laid', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'move', '2', moveRecord);
  fake.seed('bob', 'theirs', '1', moveRecord, { visibility: 'public' });
  const s = await setup({ catalogBase: fake.base });
  try {
    await s.hub.client.loginStart();
    await s.hub.client.loginPoll();
    await s.call('POST', '/physical-sandbox/stream/play', { record: twoRecord, file: 'two.record.json', motion: false });
    let r = await s.call('POST', '/physical-sandbox/stream/play', { ref: 'ada/move', position: false });
    assert.deepEqual(r.json.status.opened, { ref: 'ada/move', version: '2', own: true, laid: true });
    // saved as new: what stands with the motion laid, based on the record laid
    r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'move-here' });
    assert.deepEqual([r.json.saved, r.json.ref, r.json.version], [true, 'ada/move-here', '1'], JSON.stringify(r.json));
    const asNew = fake.record('ada', 'move-here', '1');
    assert.equal(asNew.basedOn, 'ada/move:2');
    assert.deepEqual(asNew.equipment.devices.map((d: any) => [d.id, d.pose?.xyz]), [['arm', [0, 0, 0]], ['box', [1, 0, 0]]]);
    assert.deepEqual(asNew.traces.map((t: any) => [t.deviceId, t.samples.length]), [['arm', 2]]);
    assert.deepEqual(s.red.retained('ps-pane/status').opened, { ref: 'ada/move-here', version: '1', own: true }, 'the record saved is the opened one, as it stands');
    // laid again and saved over: the record's next version is what stands
    r = await s.call('POST', '/physical-sandbox/stream/play', { ref: 'ada/move', position: false });
    r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.deepEqual([r.json.saved, r.json.ref, r.json.version, r.json.mode], [true, 'ada/move', '3', 'over'], JSON.stringify(r.json));
    assert.deepEqual(fake.record('ada', 'move', '3').equipment.devices.map((d: any) => d.id), ['arm', 'box']);
    assert.deepEqual(fake.record('ada', 'move', '3').traces.map((t: any) => t.deviceId), ['arm']);
    // someone else's laid: not saved over
    await s.call('POST', '/physical-sandbox/stream/play', { ref: 'bob/theirs', position: false });
    r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.deepEqual([r.status, r.json.reason], [409, 'not-own']);
  } finally { await s.close(); await fake.stop(); }
});

// 2026-12-15 (the owner): PS.com の公開記録 finds a record by its name as well as by handle/name
test('GET records/search: PS.com\'s public records found by words, newest first, 20 at most; one\'s own private ones are not among them', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('physical-sandbox', 'rec-a', '1', walkRecord, { visibility: 'public', title: 'G1_Node-RED_Test', updatedAt: '2026-12-10T00:00:00.000Z' });
  fake.seed('physical-sandbox', 'rec-b', '2', walkRecord, { visibility: 'public', title: 'G1 walk', updatedAt: '2026-12-11T00:00:00.000Z' });
  fake.seed('ada', 'g1-private', '1', walkRecord, { title: 'G1 mine' });
  fake.seed('physical-sandbox', 'g1', '1', {}, { kind: 'machine', visibility: 'public', title: 'G1' });
  const s = await setup({ catalogBase: fake.base });
  try {
    await s.hub.client.loginStart();
    await s.hub.client.loginPoll();
    let r = await s.call('GET', '/physical-sandbox/records/search?q=g1');
    assert.deepEqual([r.status, r.json], [200, { rows: [
      { ref: 'physical-sandbox/rec-b', version: '2', title: 'G1 walk', updated: '2026-12-11' },
      { ref: 'physical-sandbox/rec-a', version: '1', title: 'G1_Node-RED_Test', updated: '2026-12-10' },
    ] }]);
    const asked = new URL(fake.calls.at(-1)!.path, 'http://x').searchParams;
    assert.deepEqual([asked.get('kind'), asked.get('q'), asked.get('limit')], ['record', 'g1', '20']);
    assert.equal(fake.calls.at(-1)!.auth, undefined, 'asked as anyone: public records alone');
    const before = fake.calls.length;
    r = await s.call('GET', '/physical-sandbox/records/search?q=%20');
    assert.deepEqual(r.json, { rows: [] });
    assert.equal(fake.calls.length, before, 'no words: PS.com is not asked');
    await fake.stop();
    r = await s.call('GET', '/physical-sandbox/records/search?q=g1');
    assert.deepEqual(r.json, { rows: [], offline: true });
  } finally { await s.close(); await fake.stop(); }
});

test('GET records/mine: the signed-in person\'s own PS.com records, newest first; signed out, none', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'walk', '3', walkRecord, { title: '散歩', updatedAt: '2026-12-01T00:00:00.000Z' });
  fake.seed('ada', 'plain', '1', walkRecord, { updatedAt: '2026-12-02T00:00:00.000Z' });
  fake.seed('ada', 'so101', '1', {}, { kind: 'machine' });
  fake.seed('bob', 'theirs', '1', walkRecord, { visibility: 'public' });
  const s = await setup({ catalogBase: fake.base });
  try {
    let r = await s.call('GET', '/physical-sandbox/records/mine');
    assert.deepEqual([r.status, r.json], [200, { signedIn: false, rows: [] }]);
    assert.equal(fake.calls.length, 0, 'PS.com is not asked signed out');
    await s.hub.client.loginStart();
    await s.hub.client.loginPoll();
    r = await s.call('GET', '/physical-sandbox/records/mine');
    assert.deepEqual(r.json, { signedIn: true, rows: [{ ref: 'ada/plain', version: '1' }, { ref: 'ada/walk', version: '3', title: '散歩' }] });
    assert.equal(new URL(fake.calls.at(-1)!.path, 'http://x').searchParams.get('owner'), 'me');
    // the pane offers マイカタログ
    assert.equal(s.red.retained('ps-pane/status').can.pscom, true);
    // one of them read for 比べる, nothing opened
    r = await s.call('GET', '/physical-sandbox/records/get?ref=ada%2Fwalk');
    assert.deepEqual([r.status, r.json.ref, r.json.version, r.json.latest, r.json.own, r.json.record], [200, 'ada/walk', '3', '3', true, walkRecord]);
    assert.equal(s.hub.openedRecord(), null);
    r = await s.call('GET', '/physical-sandbox/records/get?ref=ada%2Fnone');
    assert.deepEqual([r.status, r.json.reason], [404, 'not-found']);
    await fake.stop();
    r = await s.call('GET', '/physical-sandbox/records/mine');
    assert.deepEqual(r.json, { signedIn: true, rows: [] }, 'PS.com out of reach: none');
  } finally { await s.close(); await fake.stop(); }
});

test('saving: signed out keeps an unsent copy; after signing in it is sent; new, over, and the refusals', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('bob', 'theirs', '1', walkRecord, { visibility: 'public' });
  const s = await setup({ catalogBase: fake.base });
  try {
    await s.call('POST', '/physical-sandbox/stream/play', { record: walkRecord, file: 'walk.record.json' });
    s.clock.advance(1000);

    // signed out: kept, shown as unsent
    let r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'walk', title: '歩く' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.saved, false);
    assert.equal(r.json.unsent, 'walk');
    assert.deepEqual(s.red.retained('ps-pane/status').unsent, [{ name: 'walk', ref: 'walk', mode: 'new', title: '歩く', file: join(s.hub.dirs.unsent, 'walk.record.json') }]);

    // signing in sends what was kept
    r = await s.call('POST', '/physical-sandbox/login/start');
    assert.deepEqual(r.json, { userCode: '123456', url: `${fake.base}/app/?new` });
    r = await s.call('GET', '/physical-sandbox/login/poll');
    assert.equal(r.json.status, 'approved');
    for (let i = 0; i < 50 && pending(s.hub.dirs.unsent).length; i += 1) await new Promise((done) => setTimeout(done, 10));
    assert.deepEqual(pending(s.hub.dirs.unsent), []);
    assert.equal(fake.record('ada', 'walk', '1').name, '歩く');
    assert.deepEqual(fake.record('ada', 'walk', '1').traces, walkRecord.traces);
    assert.deepEqual(s.red.retained('ps-pane/status').login, { signedIn: true, handle: 'ada' });
    assert.deepEqual(s.red.retained('ps-pane/status').unsent, []);

    // opened from PS.com, saved as new (based on it), then over that as the next version
    r = await s.call('POST', '/physical-sandbox/stream/play', { ref: 'ada/walk' });
    assert.deepEqual(r.json.status.opened, { ref: 'ada/walk', version: '1', own: true });
    s.clock.advance(1000);
    r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'walk-two' });
    assert.deepEqual([r.json.saved, r.json.ref, r.json.version], [true, 'ada/walk-two', '1']);
    assert.equal(fake.record('ada', 'walk-two', '1').basedOn, 'ada/walk:1', 'basedOn the opened PS.com record');
    assert.deepEqual(s.red.retained('ps-pane/status').opened, { ref: 'ada/walk-two', version: '1', own: true });
    s.hub.push({ topic: 'ps/local/arm/state', payload: { at: s.clock.now() + 5000, joints: { j: 2 } } }, 'mqtt');
    r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.deepEqual([r.json.saved, r.json.ref, r.json.version, r.json.mode], [true, 'ada/walk-two', '2', 'over']);
    assert.deepEqual(fake.record('ada', 'walk-two', '2').traces[0].samples, [{ t: 0, joints: { j: 2 } }], 'the live state took the place of the arm\'s trace');

    // refusals
    r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'Bad Name' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, WORDS.badName);
    r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'walk' });
    assert.equal(r.status, 409);
    assert.equal(r.json.reason, 'taken');
    await s.call('POST', '/physical-sandbox/stream/play', { ref: 'bob/theirs' });
    r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.equal(r.status, 409);
    assert.equal(r.json.error, WORDS.notOwn);
  } finally { await s.close(); await fake.stop(); }
});

test('a record naming a robot only this machine has is kept, not sent', async () => {
  const fake = await new FakePsCom().start();
  const local = tmp();
  makeBundle(join(local, 'myarm'), 'myarm');
  const s = await setup({ catalogBase: fake.base, localDirs: [local] });
  try {
    await s.hub.client.loginStart();
    await s.hub.client.loginPoll();
    await s.call('POST', '/physical-sandbox/scene/place', { product: 'myarm', xyz: [0, 0] });
    const r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'mine' });
    assert.deepEqual([r.json.saved, r.json.code, r.json.unsent], [false, 'local-machine', 'mine']);
    assert.match(r.json.reason, /手元のロボット myarm/);
    assert.match(r.json.reason, /psbx push/);
    assert.equal(fake.calls.some((c) => c.method === 'PUT'), false);
    // the red line says which robot keeps it here and where it is (growth pending 39)
    const [line] = s.red.retained('ps-pane/status').unsent;
    assert.deepEqual([line.name, line.local, line.file], ['mine', ['myarm'], join(s.hub.dirs.unsent, 'mine.record.json')]);
    // and it can be taken out as it would have gone
    const got = await s.call('GET', '/physical-sandbox/unsent/record?name=mine');
    assert.equal(got.status, 200, got.text);
    assert.equal(got.json.file, 'mine.record.json');
    assert.deepEqual(got.json.record.equipment.devices.map((d: any) => d.product), ['myarm']);
    assert.deepEqual(got.json.record, JSON.parse(readFileSync(line.file, 'utf8')));
  } finally { await s.close(); await fake.stop(); }
});

test('unsent/record gives one kept copy by its name only: another name or a path is 404', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/stream/play', { record: walkRecord });
    await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'kept' });
    let r = await s.call('GET', '/physical-sandbox/unsent/record?name=kept');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.name, 'kept');
    assert.equal(s.red.retained('ps-pane/status').unsent[0].local, undefined, 'no local robot, none said');
    for (const name of ['other', '../scene', '', 'kept.record.json']) {
      r = await s.call('GET', `/physical-sandbox/unsent/record?name=${encodeURIComponent(name)}`);
      assert.equal(r.status, 404, name);
      assert.equal(r.json.error, WORDS.noUnsent);
    }
    assert.equal(PANE_WORDS.downloadUnsent.ja, 'ダウンロード');
  } finally { await s.close(); }
});

test('unsent/send sends the kept copies', async () => {
  const fake = await new FakePsCom().start();
  const s = await setup({ catalogBase: fake.base });
  try {
    await s.call('POST', '/physical-sandbox/stream/play', { record: walkRecord });
    await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'kept' });
    assert.equal(pending(s.hub.dirs.unsent).length, 1);
    let r = await s.call('POST', '/physical-sandbox/unsent/send');
    assert.deepEqual(r.json.left.map((p: any) => p.name), ['kept'], 'still signed out');
    await s.hub.client.loginStart();
    await s.hub.client.loginPoll();
    r = await s.call('POST', '/physical-sandbox/unsent/send');
    assert.deepEqual(r.json.sent.map((p: any) => p.ref), ['ada/kept']);
    assert.deepEqual(s.red.retained('ps-pane/status').unsent, []);
  } finally { await s.close(); await fake.stop(); }
});

test('record/export writes the record into the exports folder, never over an earlier one', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/stream/play', { record: walkRecord });
    s.clock.advance(1000);
    let r = await s.call('POST', '/physical-sandbox/record/export', { name: 'walk' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.file, join(s.userDir, 'physical-sandbox', 'exports', 'walk.record.json'));
    assert.deepEqual(JSON.parse(readFileSync(r.json.file, 'utf8')).traces, walkRecord.traces);
    r = await s.call('POST', '/physical-sandbox/record/export', { name: 'walk' });
    assert.equal(r.json.name, 'walk-2.record.json');
    r = await s.call('POST', '/physical-sandbox/record/export', {});
    assert.equal(r.json.name, 'record.record.json');
  } finally { await s.close(); }
});

test('a JSON body Node-RED did not read (text/plain) is read here; one that is not an object is refused', async () => {
  const s = await setup();
  try {
    let r = await s.call('POST', '/physical-sandbox/stream/play', JSON.stringify({ record: walkRecord }), { type: 'text/plain' });
    assert.equal(r.status, 400, 'a JSON string is not an object');
    const res = await fetch(`${s.base}/physical-sandbox/stream/play`, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-PS-Pane': '1' }, body: JSON.stringify({ record: walkRecord }) });
    assert.equal(res.status, 200);
    r = await s.call('POST', '/physical-sandbox/scene/place', undefined, { raw: Buffer.from('[1,2]'), type: 'application/json' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, WORDS.notJson);
  } finally { await s.close(); }
});

test('the pane has no old scene/collision (the hit setting is collision/mode, 2026-12-15)', async () => {
  const s = await setup();
  try {
    const r = await s.call('POST', '/physical-sandbox/scene/collision', { mode: 'stopAll' });
    assert.equal(r.status, 404);
    assert.equal(s.hub.collisionMode(), 'notify');
  } finally { await s.close(); }
});

test('POST agent-frames is the pane\'s 「エージェントに映像を渡す」: kept in agent-frames.json, in the status; anything but a boolean is refused in both languages', async () => {
  const s = await setup();
  try {
    assert.equal(s.hub.status().agentFrames, false, 'off by default');
    assert.equal(s.hub.status().can.agent, true, 'this hub offers the button');
    let r = await s.call('POST', '/physical-sandbox/agent-frames', { on: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.status.agentFrames, true);
    assert.equal(s.hub.status().agentFrames, true);
    assert.deepEqual(JSON.parse(readFileSync(join(s.userDir, 'physical-sandbox', 'agent-frames.json'), 'utf8')), { on: true });
    assert.equal(s.red.retained('ps-pane/status').agentFrames, true);
    for (const body of [{}, { on: 'yes' }, { on: 1 }]) {
      r = await s.call('POST', '/physical-sandbox/agent-frames', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.reason, 'bad-agent-frames');
      assert.equal(r.json.error, WORDS.badAgentFrames);
      assert.deepEqual(r.json.message, PLAIN.badAgentFrames);
    }
    assert.equal(s.hub.status().agentFrames, true, 'a refused body changes nothing');
    r = await s.call('POST', '/physical-sandbox/agent-frames', { on: false });
    assert.equal(r.json.status.agentFrames, false);
    assert.equal(s.red.retained('ps-pane/status').agentFrames, false);
    // the old place under pane/ is not one
    assert.equal((await s.call('POST', '/physical-sandbox/pane/agent-frames', { on: true })).status, 404);
  } finally { await s.close(); }
});

test('POST collision/mode sets what to do on a hit, kept in collision.json; a mode that is not one is refused in both languages', async () => {
  const s = await setup();
  try {
    let r = await s.call('POST', '/physical-sandbox/collision/mode', { mode: 'stopAll' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.status.collision.mode, 'stopAll');
    assert.equal(s.hub.collisionMode(), 'stopAll');
    assert.deepEqual(JSON.parse(readFileSync(join(s.userDir, 'physical-sandbox', 'collision.json'), 'utf8')), { mode: 'stopAll' });
    assert.equal(s.red.retained('ps-pane/status').collision.mode, 'stopAll');
    for (const body of [{ mode: 'dance' }, {}, { mode: 3 }]) {
      r = await s.call('POST', '/physical-sandbox/collision/mode', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.reason, 'bad-mode');
      assert.equal(r.json.error, WORDS.badCollisionMode);
      assert.deepEqual(r.json.message, PLAIN.badCollisionMode);
    }
    assert.equal(s.hub.collisionMode(), 'stopAll', 'a refused mode changes nothing');
    r = await s.call('POST', '/physical-sandbox/collision/mode', { mode: 'off' });
    assert.equal(r.json.status.collision.mode, 'off');
  } finally { await s.close(); }
});

/** A trial folder `<folder>/<name>` as psbx writes it, its episodes recording walkRecord. */
function makeTrial(folder: string, name: string, lines: Record<string, unknown>[]): void {
  mkdirSync(join(folder, name, 'episodes'), { recursive: true });
  writeFileSync(join(folder, name, 'episodes.jsonl'), lines.map((line) => JSON.stringify(line) + '\n').join(''));
  for (const line of lines) writeFileSync(join(folder, name, String(line.record)), JSON.stringify(walkRecord));
}

test('GET trials lists the episodes of the trial folders; trials/record gives one; stream/play {trial, episode} opens and plays it', async () => {
  const s = await setup();
  try {
    assert.equal(s.red.retained('ps-pane/status').can.trials, true);
    let r = await s.call('GET', '/physical-sandbox/trials');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { episodes: [] });
    makeTrial(join(s.userDir, 'physical-sandbox', 'trials'), 'pick', [
      { episode: 0, seed: 7, result: 'success', reason: null, record: 'episodes/0000.record.json' },
      { episode: 1, seed: 8, result: 'fail', reason: 'dropped', record: 'episodes/0001.record.json' },
    ]);
    const other = tmp();
    makeTrial(other, 'pick', [{ episode: 9, seed: 1, result: 'success', record: 'episodes/0009.record.json' }]);
    makeTrial(other, 'aside', [{ episode: 0, seed: 1, result: 'unknown', record: 'episodes/0000.record.json' }]);
    const leave = s.hub.useTrialFolder('trial-node', other);
    r = await s.call('GET', '/physical-sandbox/trials');
    assert.deepEqual(r.json, { episodes: [
      { trial: 'aside', episode: 0, result: 'unknown' },
      { trial: 'pick', episode: 0, result: 'success' },
      { trial: 'pick', episode: 1, result: 'fail', reason: 'dropped' },
    ] }, 'the default folder\'s pick wins over the other folder\'s');

    r = await s.call('GET', '/physical-sandbox/trials/record?trial=pick&episode=1');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.file, 'pick #1');
    assert.equal(r.json.record.name, 'pick #1');
    assert.deepEqual(r.json.record.traces, walkRecord.traces);
    assert.equal(s.hub.openedRecord(), null, 'nothing is opened or played');
    for (const query of ['trial=pick&episode=9', 'trial=pick&episode=x', 'trial=pick', 'trial=../pick&episode=0', 'trial=a%2Fpick&episode=0', 'trial=..&episode=0', 'episode=0']) {
      r = await s.call('GET', `/physical-sandbox/trials/record?${query}`);
      assert.equal(r.status, 404, query);
      assert.equal(r.json.reason, 'no-record');
      assert.deepEqual(r.json.message, PLAIN.noEpisode);
    }

    r = await s.call('POST', '/physical-sandbox/stream/play', { trial: 'aside', episode: 0 });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.source, r.json.count], ['aside #0', 2]);
    assert.deepEqual(s.red.retained('ps-pane/status').opened, { file: 'aside #0' });
    assert.equal(s.hub.openedRecord()!.record.name, 'aside #0');
    assert.notEqual(s.red.retained('ps-pane/status').playing, null);
    for (const body of [{ trial: 'aside', episode: 3 }, { trial: 'aside', episode: '0' }, { trial: '../aside', episode: 0 }]) {
      r = await s.call('POST', '/physical-sandbox/stream/play', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.reason, 'no-record');
      assert.deepEqual(r.json.message, PLAIN.noEpisode);
    }
    assert.deepEqual(s.red.retained('ps-pane/status').opened, { file: 'aside #0' }, 'a refused episode opens nothing');

    leave();
    r = await s.call('GET', '/physical-sandbox/trials');
    assert.deepEqual(r.json.episodes.map((e: any) => e.trial), ['pick', 'pick'], 'a node taken away takes its folder away');
  } finally { await s.close(); }
});

test('GET pane/status gives what the pane is now: its site, the plugin\'s site, what plays, the hits', async () => {
  const s = await setup();
  try {
    let r = await s.call('GET', '/physical-sandbox/pane/status');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.site, 'local');
    assert.equal(r.json.status.defaultSite, 'local');
    assert.equal(r.json.status.playing, null);
    assert.equal(r.json.status.collision.mode, 'notify');
    await s.call('POST', '/physical-sandbox/scene/site', { site: 'yard' });
    r = await s.call('GET', '/physical-sandbox/pane/status');
    assert.equal(r.json.site, 'yard');
  } finally { await s.close(); }
});

test('the pane page and its files are served from the pane folder only', async () => {
  const paneDir = tmp();
  const outside = tmp();
  writeFileSync(join(outside, 'secret.js'), 'secret');
  const s = await setup({ paneDir });
  try {
    let r = await s.call('GET', '/physical-sandbox/pane');
    assert.equal(r.status, 404);
    assert.equal(r.json.error, WORDS.noPane);
    writeFileSync(join(paneDir, 'index.html'), '<!doctype html><title>pane</title>');
    writeFileSync(join(paneDir, 'main.js'), 'export {}');
    r = await s.call('GET', '/physical-sandbox/pane');
    assert.equal(r.status, 200);
    assert.match(r.type, /text\/html/);
    assert.equal(r.referrer, 'no-referrer');
    r = await s.call('GET', '/physical-sandbox/pane/static/main.js');
    assert.equal(r.text, 'export {}');
    assert.equal(r.referrer, 'no-referrer');
    assert.equal((await s.call('GET', '/physical-sandbox/pane/static/%2e%2e/' + encodeURIComponent(outside.split('/').pop()!) + '/secret.js')).status, 404);
    assert.equal(existsSync(join(paneDir, 'missing.js')), false);
    assert.equal((await s.call('GET', '/physical-sandbox/pane/static/missing.js')).status, 404);
  } finally { await s.close(); }
});

/** A promise and the function that settles it. */
function gate(): { wait: () => Promise<void>; open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((done) => { open = done; });
  return { wait: () => opened, open };
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200 && !check(); i += 1) await new Promise((done) => setTimeout(done, 5));
  assert.ok(check(), `waited for ${what}`);
}

test('place: two places at once get two ids, and a record opened while one waits for the catalog stays opened', { timeout: 20_000 }, async () => {
  const calls: string[] = [];
  const held = gate();
  const s = await setup({ calls, hold: held.wait });
  try {
    const one = s.call('POST', '/physical-sandbox/scene/place', { product: 'physical-sandbox/so101:1', xyz: [0, 0] });
    const two = s.call('POST', '/physical-sandbox/scene/place', { product: 'physical-sandbox/so101:1', xyz: [1, 0] });
    await until(() => calls.length >= 2, 'both places asking the catalog');
    held.open();
    const ids = [(await one).json.device.id, (await two).json.device.id].sort();
    assert.deepEqual(ids, ['so101-1', 'so101-2']);
    assert.deepEqual(s.hub.scene().devices.map((d) => d.id).sort(), ['so101-1', 'so101-2']);
  } finally { await s.close(); }

  const calls2: string[] = [];
  const held2 = gate();
  const t = await setup({ calls: calls2, hold: held2.wait });
  try {
    const placing = t.call('POST', '/physical-sandbox/scene/place', { product: 'physical-sandbox/so101:1', xyz: [2, 0] });
    await until(() => calls2.length >= 1, 'the place asking the catalog');
    assert.equal((await t.call('POST', '/physical-sandbox/stream/play', { record: walkRecord, file: 'walk.record.json' })).status, 200);
    held2.open();
    assert.equal((await placing).status, 200);
    assert.deepEqual(t.hub.scene().devices.map((d) => d.id), ['arm', 'so101-1'], 'the opened record\'s devices and the placed one');
    assert.deepEqual(t.red.retained('ps-pane/status').opened, { file: 'walk.record.json' });
  } finally { await t.close(); }
});

/** Sign the hub in to the fake PS.com and open `ada/<name>` from it. */
async function signedInWith(fake: FakePsCom, s: Awaited<ReturnType<typeof setup>>, name: string): Promise<void> {
  await s.hub.client.loginStart();
  await s.hub.client.loginPoll();
  const r = await s.call('POST', '/physical-sandbox/stream/play', { ref: `ada/${name}` });
  assert.equal(r.status, 200, r.text);
  s.hub.stop();
}

test('saving: a save while another is under way is refused as busy; saving over twice makes one new version', { timeout: 20_000 }, async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'walk', '1', walkRecord);
  const s = await setup({ catalogBase: fake.base });
  try {
    await signedInWith(fake, s, 'walk');
    const live = (j: number) => s.hub.push({ topic: 'ps/local/arm/state', payload: { at: s.clock.now() + j * 1000, joints: { j } } }, 'mqtt');
    live(5);
    const held = gate();
    fake.holdPuts = held.wait();
    const first = s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    await until(() => fake.putsWaiting === 1, 'the first save at PS.com');
    const second = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.equal(second.status, 409);
    assert.deepEqual(second.json, { error: '保存中です。終わるまでお待ちください', message: PLAIN.busy, reason: 'busy' });
    assert.equal((await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'other' })).json.reason, 'busy');
    held.open();
    fake.holdPuts = null;
    const r = await first;
    assert.deepEqual([r.status, r.json.saved, r.json.version], [200, true, '2']);
    assert.equal(fake.record('ada', 'walk', '3'), undefined);
    assert.deepEqual([...fake.items.keys()].sort(), ['ada/walk'], 'no walk-2 record');
    // the next save goes on from the saved version
    live(6);
    const again = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.deepEqual([again.json.saved, again.json.version], [true, '3']);
  } finally { await s.close(); await fake.stop(); }
});

test('saving: a record opened while a save is under way stays the opened one', { timeout: 20_000 }, async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'walk', '1', walkRecord);
  const s = await setup({ catalogBase: fake.base });
  try {
    await signedInWith(fake, s, 'walk');
    const held = gate();
    fake.holdPuts = held.wait();
    const saving = s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    await until(() => fake.putsWaiting === 1, 'the save at PS.com');
    assert.equal((await s.call('POST', '/physical-sandbox/stream/play', { record: twoRecord, file: 'other.record.json' })).status, 200);
    held.open();
    fake.holdPuts = null;
    assert.equal((await saving).json.saved, true);
    assert.deepEqual(s.red.retained('ps-pane/status').opened, { file: 'other.record.json' });
    assert.deepEqual(s.hub.scene().devices.map((d) => d.id), ['arm', 'box']);
  } finally { await s.close(); await fake.stop(); }
});

const twoRecord = {
  schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [],
  equipment: {
    site: { id: 'local' },
    devices: [
      { id: 'arm', product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } },
      { id: 'box', product: 'physical-sandbox/crate:1', owner: 'viewer', parent: 'site', type: 'item', shape: { sizeM: [0.2, 0.2, 0.2] }, pose: { xyz: [1, 0, 0], rpy: [0, 0, 0] } },
    ],
  },
  names: { arm: 'arm', box: 'box' },
  traces: [
    { deviceId: 'arm', samples: [{ t: 0, joints: { j: 0 } }, { t: 0.5, joints: { j: 0.5 } }, { t: 1, joints: { j: 1 } }, { t: 2, joints: { j: 2 } }] },
    { deviceId: 'box', samples: [{ t: 0, position: [1, 0, 0] }, { t: 0.25, position: [1.5, 0, 0] }, { t: 1.5, position: [2, 0, 0] }] },
  ],
  routes: [],
};

test('saving over a record after half a play, a play at speed 2 or a loop keeps its traces as they were', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'two', '1', twoRecord);
  const s = await setup({ catalogBase: fake.base });
  try {
    await signedInWith(fake, s, 'two');
    const plays: [Record<string, unknown>, number][] = [[{}, 600], [{ speed: 2 }, 3000], [{ loop: true }, 5300]];
    for (const [how, ms] of plays) {
      const r = await s.call('POST', '/physical-sandbox/stream/play', { ref: 'ada/two', ...how });
      assert.equal(r.status, 200, r.text);
      s.clock.advance(ms);
      await s.call('POST', '/physical-sandbox/stream/stop');
      const saved = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
      // PS.com answers a body equal to its latest version with that version: nothing changed at all
      assert.deepEqual([saved.json.saved, saved.json.version, saved.json.unchanged], [true, '1', true], JSON.stringify(how));
      assert.deepEqual(fake.record('ada', 'two', '1').traces, twoRecord.traces, JSON.stringify(how));
    }
    // and an export says the same
    const exported = await s.call('POST', '/physical-sandbox/record/export', { name: 'two' });
    assert.deepEqual(JSON.parse(readFileSync(exported.json.file, 'utf8')).traces, twoRecord.traces);
  } finally { await s.close(); await fake.stop(); }
});

test('saving: a live state while a record is open changes that device\'s trace only; saving as new keeps the rest and notes basedOn', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'two', '1', { ...twoRecord, name: '二台' });
  const s = await setup({ catalogBase: fake.base });
  try {
    await signedInWith(fake, s, 'two');
    const at = s.clock.now();
    s.hub.push({ topic: 'ps/local/box/state', payload: { at, parent: 'site', xyz: [3, 0, 0] } }, 'mqtt');
    s.hub.push({ topic: 'ps/local/box/state', payload: { at: at + 1000, parent: 'site', xyz: [4, 0, 0] } }, 'mqtt');
    const r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'two-live', title: '箱だけ' });
    assert.deepEqual([r.json.saved, r.json.ref], [true, 'ada/two-live']);
    const saved = fake.record('ada', 'two-live', '1');
    assert.equal(saved.basedOn, 'ada/two:1');
    assert.equal(saved.name, '箱だけ');
    assert.deepEqual(saved.traces, [twoRecord.traces[0], { deviceId: 'box', samples: [{ t: 0, position: [3, 0, 0] }, { t: 1, position: [4, 0, 0] }] }]);
    assert.deepEqual(saved.equipment, twoRecord.equipment);
  } finally { await s.close(); await fake.stop(); }
});

test('writes come from the pane only: JSON, or the X-PS-Pane header; a cross-site simple request is refused', async () => {
  const s = await setup();
  try {
    const post = (path: string, headers: Record<string, string>, body?: string | Uint8Array) => fetch(`${s.base}/physical-sandbox/${path}`, { method: 'POST', headers, body: body as any });
    const record = JSON.stringify({ record: walkRecord });
    let r = await post('stream/play', { 'Content-Type': 'text/plain' }, record);
    assert.equal(r.status, 403);
    assert.deepEqual(await r.json(), { error: WORDS.notPane, message: PLAIN.notPane, reason: 'not-pane' });
    assert.deepEqual(s.hub.scene().devices, [], 'nothing was opened');
    assert.equal((await post('stream/play', { 'Content-Type': 'application/x-www-form-urlencoded' }, 'record=1')).status, 403);
    assert.equal((await post('stream/stop', {})).status, 403, 'no body and no header');
    assert.equal((await post('scene/background', { 'Content-Type': 'application/octet-stream' }, new Uint8Array(PNG))).status, 403);
    assert.equal(s.hub.scene().background, null);

    assert.equal((await post('stream/play', { 'Content-Type': 'application/json' }, record)).status, 200, 'JSON alone');
    assert.equal((await post('stream/play', { 'Content-Type': 'text/plain', 'X-PS-Pane': '1' }, record)).status, 200, 'text with the header');
    assert.equal((await post('stream/stop', { 'X-PS-Pane': '1' })).status, 200);
    assert.equal((await post('scene/background', { 'Content-Type': 'application/octet-stream', 'X-PS-Pane': '1' }, new Uint8Array(PNG))).status, 200);
  } finally { await s.close(); }
});

/** A raw request: the headers, then the chunks `chunks()` gives until null; the answer, how much was written, and whether the connection was closed. */
function rawPost(base: string, path: string, headers: Record<string, string | number>, chunks: () => Buffer | null): Promise<{ status: number; body: string; written: number; closed: boolean }> {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    let written = 0;
    let closed = false;
    let ended = false;
    let done = () => {};
    const req = http.request({ hostname, port, path, method: 'POST', headers }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c) => parts.push(c));
      // the server cuts the connection a while after its answer: done when both have happened
      res.on('end', () => { ended = true; done(); });
      done = () => {
        if (!(ended && closed)) return;
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8'), written, closed });
      };
    });
    // writing on after the answer fails once the server cuts the connection: that is expected
    req.on('error', (e) => { if (!/EPIPE|ECONNRESET/.test(String((e as NodeJS.ErrnoException).code))) reject(e); });
    req.on('socket', (socket) => socket.on('close', () => { closed = true; done(); }));
    const pump = () => {
      for (;;) {
        const chunk = chunks();
        if (!chunk) { req.end(); return; }
        written += chunk.length;
        if (!req.write(chunk)) { req.once('drain', pump); return; }
      }
    };
    pump();
  });
}

test('a body over the limit is answered 413 at once and no more of it is read', { timeout: 20_000 }, async () => {
  // The server's timer that cuts a refused connection is unref'd (it never keeps Node-RED from
  // stopping), and a paused socket keeps no process alive: this keeps the test's alive meanwhile
  const alive = setInterval(() => {}, 100);
  const s = await setup();
  try {
    // Content-Length already over: answered before the body is sent
    let r = await rawPost(s.base, '/physical-sandbox/scene/background', { 'Content-Type': 'application/octet-stream', 'X-PS-Pane': '1', 'Content-Length': 60 * 1024 * 1024 }, () => null);
    assert.equal(r.status, 413);
    assert.equal(JSON.parse(r.body).error, WORDS.backgroundTooLarge);
    assert.equal(r.closed, true, 'the connection is closed');

    // no length given: the reading stops once the limit is passed
    const mb = Buffer.alloc(1024 * 1024, 0x20);
    let sent = 0;
    r = await rawPost(s.base, '/physical-sandbox/stream/play', { 'Content-Type': 'text/plain', 'X-PS-Pane': '1', 'Transfer-Encoding': 'chunked' }, () => (sent++ < 200 ? mb : null));
    assert.equal(r.status, 413);
    assert.equal(JSON.parse(r.body).error, WORDS.tooLarge);
    assert.equal(r.closed, true);
    assert.ok(sent < 200, `the server stopped reading (${sent} MB offered)`);
  } finally { await s.close(); clearInterval(alive); }
});

test('a body over 1 GB by Content-Length is refused at once', { timeout: 20_000 }, async () => {
  const alive = setInterval(() => {}, 100);
  const s = await setup();
  try {
    for (const want of ['splat', 'usd']) {
      const r = await rawPost(s.base, '/physical-sandbox/scene/background', { 'Content-Type': 'application/octet-stream', 'X-PS-Pane': '1', 'X-PS-Want': want, 'Content-Length': 1024 * 1024 * 1024 + 1 }, () => null);
      assert.equal(r.status, 413);
      assert.equal(JSON.parse(r.body).error, WORDS.sceneFileTooLarge);
      assert.equal(r.closed, true);
    }
  } finally { await s.close(); clearInterval(alive); }
});

test('the upload is written to a temporary file as it comes, not held whole', { timeout: 20_000 }, async () => {
  const s = await setup();
  try {
    const dir = join(s.userDir, 'physical-sandbox', 'backgrounds');
    const piece = Buffer.alloc(256 * 1024, 1);
    const seen: number[] = [];
    let sent = 0;
    const { hostname, port } = new URL(s.base);
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ hostname, port, path: '/physical-sandbox/scene/background', method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-PS-Pane': '1', 'X-PS-Want': 'splat', 'X-PS-Name': 'big.spz', 'Transfer-Encoding': 'chunked' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
      req.on('error', reject);
      const next = () => {
        if (sent === 8) { req.end(); return; }
        req.write(sent === 0 ? Buffer.concat([SPZ, piece]) : piece);
        sent++;
        setTimeout(() => {
          const partial = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.upload')) : [];
          seen.push(partial.length ? readFileSync(join(dir, partial[0])).length : 0);
          next();
        }, 60);
      };
      next();
    });
    assert.equal(status, 200);
    assert.ok(seen.some((n) => n > 0), `a temporary file grew while the upload came: ${seen}`);
    assert.ok(seen.filter((n) => n > 0).some((n, i, all) => i > 0 && n > all[i - 1]), `and it grew more than once: ${seen}`);
    assert.deepEqual(readdirSync(dir), ['big.spz']);
    assert.equal(readFileSync(join(dir, 'big.spz')).length, SPZ.length + 8 * piece.length);
  } finally { await s.close(); }
});

test('a background name keeps no .. in it, and at most 200 bytes of UTF-8', () => {
  assert.equal(safeName('../../a..b.png'), 'a.b.png');
  assert.equal(safeName('..'), 'background');
  const long = safeName(`${'現場の写真'.repeat(30)}.png`);
  assert.ok(Buffer.byteLength(long) <= 200, `${Buffer.byteLength(long)} bytes`);
  assert.ok(long.startsWith('現場の写真'));
  assert.equal(safeName('🙂'.repeat(60)), '🙂'.repeat(50), 'never half a character');
});

test('every sentence shown to people keeps the package\'s wording (no 直す・決める・読む・機体・絵・版; キー not 鍵, ペイン not 右ペイン, no internal 流れに・場に置いた)', async () => {
  const banned = /直す|直し|決め|決ま|読む|読ん|機体|絵|版|鍵|右ペイン|流れに|場に置|断られ|人がエディタ/;
  const japanese = /[぀-ヿ一-鿿]/;
  const sentences: [string, string][] = Object.entries(WORDS).map(([k, v]) => [`WORDS.${k}`, v]);
  for (const [k, v] of Object.entries(PANE_WORDS)) sentences.push([`pane WORDS.${k}`, v.ja]);
  for (const [file, mod] of [['unsent', await import('../src/core/unsent.js')], ['pscom-client', await import('../src/core/pscom-client.js')]] as const) {
    for (const [k, v] of Object.entries(mod)) if (typeof v === 'string' && japanese.test(v)) sentences.push([`${file}.${k}`, v]);
  }
  // and every Japanese string literal in the plugin's own sources (comments left out)
  for (const dir of ['src/core', 'src/plugin', 'src/plugin/tools', 'src/nodes', 'src/pane', 'src/bin']) {
    const root = join(import.meta.dirname, '..', dir);
    if (!existsSync(root)) continue;
    for (const file of readdirSync(root).filter((f) => f.endsWith('.ts'))) {
      const code = readFileSync(join(root, file), 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
      for (const m of code.matchAll(/'[^'\n]*'|`[^`]*`/g)) if (japanese.test(m[0])) sentences.push([`${dir}/${file}`, m[0]]);
    }
  }
  // and every Japanese line of the nodes' editor templates and help
  const nodesDir = join(import.meta.dirname, '..', 'src/nodes');
  for (const file of readdirSync(nodesDir).filter((f) => f.endsWith('.html'))) {
    for (const line of readFileSync(join(nodesDir, file), 'utf8').split('\n')) if (japanese.test(line)) sentences.push([`src/nodes/${file}`, line.trim()]);
  }
  // and the nodes' Japanese catalogs and help
  for (const file of readdirSync(join(nodesDir, 'locales', 'ja'))) {
    for (const line of readFileSync(join(nodesDir, 'locales', 'ja', file), 'utf8').split('\n')) if (japanese.test(line)) sentences.push([`src/nodes/locales/ja/${file}`, line.trim()]);
  }
  // and every Japanese line of the plugin's editor side
  const pluginDir = join(import.meta.dirname, '..', 'src/plugin');
  for (const file of readdirSync(pluginDir).filter((f) => f.endsWith('.html'))) {
    for (const line of readFileSync(join(pluginDir, file), 'utf8').split('\n')) if (japanese.test(line)) sentences.push([`src/plugin/${file}`, line.trim()]);
  }
  // and every Japanese line of README.ja.md
  for (const line of readFileSync(join(import.meta.dirname, '..', 'README.ja.md'), 'utf8').split('\n')) if (japanese.test(line)) sentences.push(['README.ja.md', line.trim()]);
  assert.ok(sentences.length > 30, `${sentences.length} sentences found`);
  // 置き直す is PS.com's own word for putting a robot somewhere else (2026-11-17): the one 直す kept
  for (const [where, sentence] of sentences) assert.doesNotMatch(sentence.replaceAll('読み込', '').replaceAll('置き直', '').replaceAll('作業の決まり', ''), banned, `${where}: ${sentence}`);
});

test('a retained state moves the panes but does not take the place of the opened record\'s trace', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'two', '1', twoRecord);
  const s = await setup({ catalogBase: fake.base });
  try {
    await signedInWith(fake, s, 'two');
    assert.equal(s.hub.push({ topic: 'ps/local/arm/state', payload: { at: s.clock.now() + 10_000, joints: { j: 7 } } }, 'mqtt', { retained: true }), true);
    // an outside at is put on the hub's clock (relative-at.test.ts): this one at the time it came
    assert.deepEqual(s.red.published.filter((p) => p.topic === 'ps-pane/state').at(-1)?.data.payload, { at: s.clock.now(), joints: { j: 7 } });
    s.clock.advance(100);
    assert.ok(s.red.retained('ps-pane/snapshot').some((m: any) => m.payload.joints?.j === 7), 'the latest state has it');
    const saved = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.deepEqual([saved.json.saved, saved.json.version, saved.json.unchanged], [true, '1', true]);
  } finally { await s.close(); await fake.stop(); }
});

test('sending kept copies waits for a save under way, and a save waits for nothing but is refused while they are sent', { timeout: 20_000 }, async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'walk', '1', walkRecord);
  const s = await setup({ catalogBase: fake.base });
  try {
    await signedInWith(fake, s, 'walk');
    // a copy kept earlier, over the same record
    mkdirSync(s.hub.dirs.unsent, { recursive: true });
    writeFileSync(join(s.hub.dirs.unsent, 'walk.record.json'), JSON.stringify({ ...walkRecord, name: 'kept' }));
    writeFileSync(join(s.hub.dirs.unsent, 'walk.send.json'), JSON.stringify({ ref: 'ada/walk', mode: 'over', base: '1' }));
    s.hub.push({ topic: 'ps/local/arm/state', payload: { at: s.clock.now(), joints: { j: 5 } } }, 'mqtt');

    let held = gate();
    fake.holdPuts = held.wait();
    const saving = s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    await until(() => fake.putsWaiting === 1, 'the save at PS.com');
    const sending = s.hub.sendUnsent();
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(fake.putsWaiting, 1, 'the kept copy waits for the save');
    held.open();
    fake.holdPuts = null;
    assert.deepEqual([(await saving).json.saved, (await saving).json.version], [true, '2']);
    await sending;
    // the save went alone: the older kept copy over the same record was dropped by it, never sent
    assert.equal(fake.calls.filter((c) => c.method === 'PUT').length, 1);
    assert.deepEqual(pending(s.hub.dirs.unsent), []);
    assert.equal(fake.record('ada', 'walk', '2').traces[0].samples[0].joints.j, 5, 'version 2 is the save');
    assert.equal(fake.record('ada', 'walk', '3'), undefined);

    // while kept copies are being sent, a save is refused as busy
    writeFileSync(join(s.hub.dirs.unsent, 'again.record.json'), JSON.stringify(walkRecord));
    writeFileSync(join(s.hub.dirs.unsent, 'again.send.json'), JSON.stringify({ ref: 'again', mode: 'new', base: null }));
    held = gate();
    fake.holdPuts = held.wait();
    const sendingAgain = s.call('POST', '/physical-sandbox/unsent/send');
    await until(() => fake.putsWaiting === 1, 'the kept copy at PS.com');
    const refused = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.equal(refused.json.reason, 'busy');
    held.open();
    fake.holdPuts = null;
    assert.equal((await sendingAgain).status, 200);
  } finally { await s.close(); await fake.stop(); }
});

/** A record psbx could write: 50 samples a second, starting late, full precision, a field of its own; yaw-only and same-t samples. */
const fastRecord = {
  schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [],
  equipment: { site: { id: 'local' }, devices: [
    { id: 'arm', product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } },
    { id: 'cart', product: 'physical-sandbox/scout:1', owner: 'viewer', parent: 'site', pose: { xyz: [1, 0, 0], rpy: [0, 0, 0] } },
  ] },
  names: { arm: 'arm', cart: 'cart' },
  traces: [
    { deviceId: 'arm', samples: Array.from({ length: 50 }, (_, i) => ({ t: 0.5 + i * 0.02, joints: { j: 0.123456789 + i }, effort: i })) },
    { deviceId: 'cart', samples: [{ t: 0.25, position: [1, 0, 0], yaw: 0.1 }, { t: 0.25, position: [1.1, 0, 0] }, { t: 0.75, yaw: 0.987654321 }] },
  ],
  routes: [],
};

test('saving over an opened record that nothing live changed is unchanged: every trace, sample, precision and field as it was', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'fast', '1', fastRecord);
  const s = await setup({ catalogBase: fake.base });
  try {
    await signedInWith(fake, s, 'fast');
    const r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.deepEqual([r.json.saved, r.json.version, r.json.unchanged], [true, '1', true], r.text);
    // 再生 plays it again, and nothing it plays is kept: still unchanged
    assert.equal((await s.call('POST', '/physical-sandbox/stream/play', { replay: true })).status, 200);
    s.clock.advance(2000);
    const again = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.deepEqual([again.json.version, again.json.unchanged], ['1', true]);
    const exported = await s.call('POST', '/physical-sandbox/record/export', { name: 'fast' });
    assert.deepEqual(JSON.parse(readFileSync(exported.json.file, 'utf8')).traces, fastRecord.traces);
  } finally { await s.close(); await fake.stop(); }
});

test('a live state for one device of an opened record replaces that device\'s trace only, over, as new and in an export', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'fast', '1', fastRecord);
  const s = await setup({ catalogBase: fake.base });
  try {
    await signedInWith(fake, s, 'fast');
    const at = s.clock.now();
    s.hub.push({ topic: 'ps/local/cart/state', payload: { at, position: [2, 0, 0], yaw: 1 } }, 'mqtt');
    s.hub.push({ topic: 'ps/local/cart/state', payload: { at: at + 1000, position: [3, 0, 0], yaw: 1 } }, 'mqtt');
    const cart = { deviceId: 'cart', samples: [{ t: 0, position: [2, 0, 0], yaw: 1 }, { t: 1, position: [3, 0, 0], yaw: 1 }] };

    const exported = await s.call('POST', '/physical-sandbox/record/export', { name: 'fast' });
    assert.deepEqual(JSON.parse(readFileSync(exported.json.file, 'utf8')).traces, [fastRecord.traces[0], cart]);
    const asNew = await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'fast-cart' });
    assert.deepEqual([asNew.json.saved, asNew.json.ref], [true, 'ada/fast-cart'], asNew.text);
    assert.deepEqual(fake.record('ada', 'fast-cart', '1').traces, [fastRecord.traces[0], cart]);

    await s.call('POST', '/physical-sandbox/stream/play', { ref: 'ada/fast' });
    s.hub.stop();
    s.hub.push({ topic: 'ps/local/cart/state', payload: { at, position: [2, 0, 0], yaw: 1 } }, 'mqtt');
    s.hub.push({ topic: 'ps/local/cart/state', payload: { at: at + 1000, position: [3, 0, 0], yaw: 1 } }, 'mqtt');
    const over = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.deepEqual([over.json.saved, over.json.version, over.json.unchanged], [true, '2', false], over.text);
    const saved = fake.record('ada', 'fast', '2');
    assert.deepEqual(saved.traces, [fastRecord.traces[0], cart]);
    assert.deepEqual({ ...saved, traces: null }, { ...fastRecord, traces: null }, 'everything else as it was');
  } finally { await s.close(); await fake.stop(); }
});

test('stream/play {replay: true} plays the opened record from the hub\'s copy: no PS.com, the live recording and the opened record stay', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'walk', '1', walkRecord);
  const s = await setup({ catalogBase: fake.base });
  try {
    let r = await s.call('POST', '/physical-sandbox/stream/play', { replay: true });
    assert.equal(r.status, 400, 'nothing is open');
    assert.equal(r.json.error, WORDS.noRecord);

    await signedInWith(fake, s, 'walk');
    s.hub.push({ topic: 'ps/local/arm/state', payload: { at: s.clock.now(), joints: { j: 5 } } }, 'mqtt');
    const r2 = await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'walk-live' });
    assert.equal(r2.json.ref, 'ada/walk-live');
    await fake.stop();
    const asked = fake.calls.length;

    r = await s.call('POST', '/physical-sandbox/stream/play', { replay: true });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.source, r.json.count], ['ada/walk-live:1', 1]);
    assert.equal(fake.calls.length, asked, 'PS.com is not asked (it is out of reach)');
    assert.deepEqual(s.red.retained('ps-pane/status').opened, { ref: 'ada/walk-live', version: '1', own: true }, 'still the record saved as new');
    assert.equal(s.hub.liveBuffer().length, 1, 'the live recording stays');
    assert.equal(s.red.published.filter((p) => p.topic === 'ps-pane/state').at(-1)?.data.from, 'record');

    // a file's record plays again the same way
    await s.call('POST', '/physical-sandbox/stream/play', { record: walkRecord, file: 'walk.record.json' });
    r = await s.call('POST', '/physical-sandbox/stream/play', { replay: true, speed: 2 });
    assert.deepEqual([r.json.source, r.json.duration], ['walk.record.json', 1]);
  } finally { await s.close(); await fake.stop(); }
});

test('a record saved from the pane opens again on its floor with the camera kept', async () => {
  const fake = await new FakePsCom().start();
  const s = await setup({ catalogBase: fake.base });
  try {
    let r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: pixelsOf(TURNED_FLOOR), edgesM: [4, 9], width: WIDTH, height: HEIGHT });
    assert.equal(r.json.derived, true, 'the depth comes from the picture');
    const camera = s.hub.scene().camera;
    assert.ok(camera);
    r = await s.call('POST', '/physical-sandbox/scene/place', { product: 'physical-sandbox/so101:1', xyz: [1, 1] });
    assert.equal(r.status, 200, r.text);
    await s.hub.client.loginStart();
    await s.hub.client.loginPoll();
    r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'yard' });
    assert.deepEqual([r.json.saved, r.json.ref], [true, 'ada/yard'], r.text);

    r = await s.call('POST', '/physical-sandbox/stream/play', { ref: 'ada/yard' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(s.hub.scene().camera, camera, 'the same floor, to the millimetre: the camera still fits');
    assert.equal(s.hub.floorIsKnown(), true);
  } finally { await s.close(); await fake.stop(); }
});

test('scene/site changes the site or takes it back to the plugin\'s; the stream of the other site is emptied', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/stream/play', { record: { ...walkRecord, equipment: { ...walkRecord.equipment, site: { id: 'yard' } } }, file: 'yard.json' });
    assert.equal(s.hub.scene().site, 'yard', 'opening a record takes its site');
    assert.equal(s.hub.push({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } } }, 'mqtt'), false, 'the plugin\'s site moves nothing now');

    let r = await s.call('POST', '/physical-sandbox/scene/site', {});
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.site, 'local');
    assert.equal(s.hub.scene().site, 'local');
    assert.equal(s.red.retained('ps-pane/scene').site, 'local');
    assert.equal(s.hub.status().recorded, 0, 'the yard\'s states are gone from the stream');
    assert.deepEqual(s.red.retained('ps-pane/status').opened, { file: 'yard.json' }, 'the record stays open');
    assert.equal(s.hub.push({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } } }, 'mqtt'), true);

    r = await s.call('POST', '/physical-sandbox/scene/site', { site: 'dock' });
    assert.equal(s.hub.scene().site, 'dock');
    r = await s.call('POST', '/physical-sandbox/scene/site', { site: 'a/b' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, WORDS.badSite);
    assert.equal(s.hub.scene().site, 'dock');
  } finally { await s.close(); }
});

test('record/save answers the names no robot answers to, and the pane says them once in Japanese', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/stream/play', { record: walkRecord, file: 'walk.record.json' });
    s.hub.push({ topic: 'ps/local/ghost/state', payload: { at: 1, joints: { j: 1 } } }, 'mqtt');
    s.hub.push({ topic: 'ps/local/ghost/state', payload: { at: 2, joints: { j: 2 } } }, 'mqtt');
    const r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'walk' });
    assert.deepEqual([r.json.saved, r.json.skipped], [false, ['ghost']], r.text);
    assert.equal(savedText(r.json), 'PS.com に保存できなかったため、このパソコンに残しました（PS.com にログインすると送れます） ghost はどのロボットの名前でもないため、記録に入れませんでした');
    assert.equal(savedText({ saved: true, ref: 'ada/walk', version: '2', unchanged: false, skipped: [] }), '保存しました: ada/walk（バージョン 2）');
    const exported = await s.call('POST', '/physical-sandbox/record/export', { name: 'walk' });
    assert.deepEqual(exported.json.skipped, ['ghost']);
    assert.match(exportedText(exported.json), /^エクスポートしました: .*walk\.record\.json ghost はどのロボットの名前でもないため、記録に入れませんでした$/);
  } finally { await s.close(); }
});

test('a save over kept offline and sent later moves the opened record on: the next save over is the next version, not -2', async () => {
  const fake = await new FakePsCom().start();
  fake.seed('ada', 'walk', '1', walkRecord);
  const s = await setup({ catalogBase: fake.base });
  try {
    await signedInWith(fake, s, 'walk');
    s.hub.push({ topic: 'ps/local/arm/state', payload: { at: s.clock.now(), joints: { j: 5 } } }, 'mqtt');
    const port = fake.port;
    await fake.stop();
    let r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.deepEqual([r.json.saved, r.json.unsent], [false, 'walk'], r.text);
    await fake.start(port);
    r = await s.call('POST', '/physical-sandbox/unsent/send');
    assert.deepEqual(r.json.sent.map((c: any) => [c.ref, c.version, c.mode]), [['ada/walk', '2', 'over']]);
    assert.deepEqual(s.red.retained('ps-pane/status').opened, { ref: 'ada/walk', version: '2', own: true });

    s.hub.push({ topic: 'ps/local/arm/state', payload: { at: s.clock.now() + 1000, joints: { j: 6 } } }, 'mqtt');
    r = await s.call('POST', '/physical-sandbox/record/save', { mode: 'over' });
    assert.deepEqual([r.json.saved, r.json.ref, r.json.version, r.json.mode, r.json.note], [true, 'ada/walk', '3', 'over', undefined], r.text);
    assert.equal(fake.items.has('ada/walk-2'), false);
  } finally { await s.close(); await fake.stop(); }
});

test('bundle files go out with their own type and nosniff; a bundle naming a page or a script under assets/ gets nothing', async () => {
  const local = tmp();
  makeBundle(join(local, 'myarm'), 'myarm', { links: { base: { visuals: [
    { mesh: 'assets/base.bin', texture: 'assets/skin.png' }, { mesh: 'assets/x.html' }, { mesh: 'assets/x.js' }, { texture: 'assets/x.svg' },
  ] } } });
  writeFileSync(join(local, 'myarm', 'assets', 'skin.png'), PNG);
  for (const name of ['x.html', 'x.js', 'x.svg']) writeFileSync(join(local, 'myarm', 'assets', name), '<script>alert(1)</script>');
  const cacheRoot = tmp();
  makeBundle(join(cacheRoot, 'catalog', 'physical-sandbox', 'g1', '3'), 'g1');
  const s = await setup({ localDirs: [local], cacheRoot });
  try {
    const head = async (path: string) => {
      const res = await fetch(s.base + path);
      await res.arrayBuffer();
      return { status: res.status, type: res.headers.get('content-type') ?? '', sniff: res.headers.get('x-content-type-options') };
    };
    assert.deepEqual(await head('/physical-sandbox/bundles/local/0/myarm/assets/base.bin'), { status: 200, type: 'application/octet-stream', sniff: 'nosniff' });
    assert.deepEqual(await head('/physical-sandbox/bundles/local/0/myarm/assets/skin.png'), { status: 200, type: 'image/png', sniff: 'nosniff' });
    const json = await head('/physical-sandbox/bundles/local/0/myarm/bundle.json');
    assert.deepEqual([json.status, json.type.split(';')[0], json.sniff], [200, 'application/json', 'nosniff']);
    assert.deepEqual(await head('/physical-sandbox/bundles/cache/physical-sandbox/g1/3/assets/base.bin'), { status: 200, type: 'application/octet-stream', sniff: 'nosniff' });
    const catalog = await head('/physical-sandbox/bundles/catalog/physical-sandbox/so101/1/assets/a.bin');
    assert.deepEqual([catalog.status, catalog.type.split(';')[0], catalog.sniff], [200, 'application/octet-stream', 'nosniff']);
    for (const name of ['x.html', 'x.js', 'x.svg']) {
      assert.equal((await head(`/physical-sandbox/bundles/local/0/myarm/assets/${name}`)).status, 404, name);
    }
  } finally { await s.close(); }
});

test('the pane page and its files may be framed by the editor only', async () => {
  const paneDir = tmp();
  writeFileSync(join(paneDir, 'index.html'), '<!doctype html><title>pane</title>');
  writeFileSync(join(paneDir, 'main.js'), 'export {}');
  const s = await setup({ paneDir });
  try {
    for (const path of ['/physical-sandbox/pane', '/physical-sandbox/pane/static/main.js']) {
      const res = await fetch(s.base + path);
      await res.text();
      assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'self'", path);
    }
  } finally { await s.close(); }
});

test('unsent/remove takes away one kept copy; one that is not there is 404; the pane line has 「取り除く」', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/stream/play', { record: walkRecord });
    await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'kept' });
    await s.call('POST', '/physical-sandbox/record/save', { mode: 'new', name: 'other' });
    assert.deepEqual(s.red.retained('ps-pane/status').unsent.map((u: any) => u.name), ['kept', 'other']);
    let r = await s.call('POST', '/physical-sandbox/unsent/remove', { name: 'kept' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(s.red.retained('ps-pane/status').unsent.map((u: any) => u.name), ['other']);
    assert.deepEqual(readdirSync(s.hub.dirs.unsent).sort(), ['other.record.json', 'other.send.json']);
    r = await s.call('POST', '/physical-sandbox/unsent/remove', { name: 'kept' });
    assert.equal(r.status, 404);
    assert.equal(r.json.error, WORDS.noUnsent);
    assert.equal((await s.call('POST', '/physical-sandbox/unsent/remove', { name: '../scene' })).status, 404);
    assert.equal(PANE_WORDS.remove.ja, '取り除く');
  } finally { await s.close(); }
});

test('a background with a long Japanese name is kept; the name comes in X-PS-Name, never in the address', async () => {
  const s = await setup();
  try {
    const name = `${'現場の写真'.repeat(30)}.png`;
    let r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': encodeURIComponent(name) } });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.json.background.name.startsWith('現場の写真'));
    assert.deepEqual(readdirSync(join(s.userDir, 'physical-sandbox', 'backgrounds')), [r.json.background.name]);
    r = await s.call('POST', '/physical-sandbox/scene/background?name=other.png', undefined, { raw: PNG });
    assert.equal(r.json.background.name, 'background', 'an address is not read for the name');
    r = await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': '%E0%A4%A' } });
    assert.equal(r.json.background.name, 'background', 'a name that is not URI-encoded text');
  } finally { await s.close(); }
});

test('placing a robot that is nowhere is refused 404 in Japanese and places nothing', async () => {
  const s = await setup();
  try {
    for (const product of ['nothing', 'ada/nothing:1']) {
      const r = await s.call('POST', '/physical-sandbox/scene/place', { product, xyz: [0, 0] });
      assert.equal(r.status, 404, product);
      assert.equal(r.json.error, WORDS.noProduct);
    }
    assert.deepEqual(s.hub.scene().devices, []);
  } finally { await s.close(); }
});

test('a full stream says so in the status; later states still reach the panes', () => {
  assert.equal(PANE_STREAM_MAX, STREAM_MAX, 'the pane says the hub\'s number');
  assert.equal(fullLine({ full: true }), `記録できる上限（${STREAM_MAX} 件）に達しました。これより後の動きは表示されますが、記録されません`);
  assert.equal(fullLine({ full: false }), null);
});

test('POST stream/resume goes on', async () => {
  const s = await setup();
  try {
    const robot = (id: string, xyz: number[]) => ({ id, product: 'physical-sandbox/delivery:1', owner: 'viewer', parent: 'site', pose: { xyz, rpy: [0, 0, 0] } });
    s.hub.setScene({ devices: [robot('a', [-3, 0, 0]), robot('b', [0, 0, 0])] as any, names: { a: 'a', b: 'b' } });
    s.hub.useBundles(async () => ({ dimensions: { lengthM: 0.89, widthM: 0.58, heightM: 0.353 } }));
    await s.hub.sizesReady();
    s.hub.setCollisionMode('stopAll');
    const messages: any[] = [];
    for (let i = 0; i <= 60; i += 1) messages.push({ topic: 'ps/local/a/state', payload: { at: i * 100, position: [Math.round((-3 + i * 0.1) * 10) / 10, 0, 0], yaw: 0 } });
    s.hub.playMessages(messages);
    s.clock.advance(3000);
    assert.equal(s.hub.status().collision.paused, true);
    const r = await s.call('POST', '/physical-sandbox/stream/resume');
    assert.equal(r.status, 200);
    assert.equal(r.json.status.collision.paused, false);
    assert.deepEqual(r.json.status.collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }]);
    assert.notEqual(r.json.status.playing, null);
  } finally { await s.close(); }
});

test('the sign-in for the nodes\' settings: its status, and signing out forgets the token', async () => {
  const s = await setup();
  try {
    const tokenFile = join(s.userDir, 'physical-sandbox', 'ps-com-token.json');
    mkdirSync(join(s.userDir, 'physical-sandbox'), { recursive: true });
    writeFileSync(tokenFile, JSON.stringify({ base: s.hub.settings.catalogBase, token: 'fake', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), handle: 'ada' }));
    let r = await s.call('GET', '/physical-sandbox/login/status');
    assert.deepEqual(r.json, { signedIn: true, handle: 'ada' });
    r = await s.call('POST', '/physical-sandbox/login/logout', {});
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.login, { signedIn: false, handle: null });
    assert.equal(existsSync(tokenFile), false);
    assert.deepEqual(s.hub.status().login, { signedIn: false, handle: null });
  } finally { await s.close(); }
});

test('POST scene/solid-hit: a pane tells the hub a robot is in a building, or in none; anything else is refused', async () => {
  const s = await setup();
  try {
    const robot = (id: string, xyz: number[]) => ({ id, product: 'physical-sandbox/delivery:1', owner: 'viewer', parent: 'site', pose: { xyz, rpy: [0, 0, 0] } });
    s.hub.setScene({ devices: [robot('a', [0, 0, 0])] as any, names: { a: 'a' } });
    s.hub.useBundles(async () => ({ dimensions: { lengthM: 0.89, widthM: 0.58, heightM: 0.353 } }));
    await s.hub.sizesReady();
    const events: any[] = [];
    s.hub.onEvent((e) => events.push(e));
    let r = await s.call('POST', '/physical-sandbox/scene/solid-hit', { name: 'a', kind: 'building', at: 5 });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { accepted: true, held: false });
    assert.deepEqual(events, [{ topic: 'ps/local/a/event', payload: { at: 5, event: 'hit', with: 'building', kind: 'building' } }]);
    r = await s.call('POST', '/physical-sandbox/scene/solid-hit', { name: 'a', kind: null, at: 6 });
    assert.equal(events.at(-1)?.payload.event, 'clear');
    r = await s.call('POST', '/physical-sandbox/scene/solid-hit', { name: 'a', kind: 'object', at: 6.5 });
    assert.deepEqual([r.json, events.at(-1)?.payload], [{ accepted: true, held: false }, { at: 6.5, event: 'hit', with: 'object', kind: 'object' }]);
    r = await s.call('POST', '/physical-sandbox/scene/solid-hit', { name: 'a', kind: 'robot', at: 7 });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { accepted: false, held: false });
    r = await s.call('POST', '/physical-sandbox/scene/solid-hit', undefined, { raw: Buffer.from('[1]'), type: 'application/json' });
    assert.equal(r.status, 400);
  } finally { await s.close(); }
});

// ---- a camera lined up by eye, and the fixed points' site (2026-12-12) ----

const eyeCamera = () => ({ intr: intrinsicsFromFov(60, WIDTH, HEIGHT), extr: extrinsicsFromPose({ fovDeg: 60, pitchDeg: 30, rollDeg: 5, heightM: 2.5 }, null) });
const aSite = (extra: Record<string, unknown> = {}) => ({
  id: 's-1765500000000', createdAt: 1765500000000, updatedAt: 1765500000000, floor: null,
  fixedPoints: [{ id: 'c1', kind: 'scale', site: { x: 0, y: 0, z: 0 }, note: '' }, { id: 'k1', kind: 'floor', site: { x: 1, y: 0, z: 2 }, note: 'pillar' }],
  lineups: [{ at: 1765500000000, method: 'tracked', residualPx: null, residualM: null, device: null }],
  camera: { width: WIDTH, height: HEIGHT }, ...extra,
});

test('POST scene/camera takes a camera lined up by eye on a picture, checked, and keeps the floor', async () => {
  const s = await setup();
  try {
    // No picture: nothing to line up on
    let r = await s.call('POST', '/physical-sandbox/scene/camera', { camera: eyeCamera() });
    assert.equal(r.status, 409);
    assert.equal(r.json.reason, 'not-picture');
    assert.ok(r.json.message.ja && r.json.message.en);
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': 'site.png' } });
    r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: pixelsOf(NEW_FLOOR), edgesM: [4, 3], width: WIDTH, height: HEIGHT });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.json.camera?.intr && r.json.camera?.extr, 'the floor\'s answer carries the camera it solved');
    assert.deepEqual(r.json.floor, s.hub.scene().floor, 'and the floor');
    const floor = s.hub.scene().floor;
    r = await s.call('POST', '/physical-sandbox/scene/camera', { camera: eyeCamera() });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(s.hub.scene().camera, eyeCamera());
    assert.deepEqual(s.hub.scene().floor, floor, 'a camera alone leaves the floor');
    assert.deepEqual(s.red.retained('ps-pane/scene').camera, eyeCamera());
    // With a floor: both are set
    const corners = [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y: 0, z: 1 }, { x: 0, y: 0, z: 1 }];
    r = await s.call('POST', '/physical-sandbox/scene/camera', { camera: eyeCamera(), floor: { corners, edgesM: [2, 1] } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(s.hub.scene().floor, { corners, edgesM: [2, 1] });
    // What is not a camera is refused in both languages, and nothing changes
    const bad = [
      {}, { camera: { intr: eyeCamera().intr } }, { camera: { ...eyeCamera(), intr: { ...eyeCamera().intr, fx: -1 } } },
      { camera: { ...eyeCamera(), intr: { ...eyeCamera().intr, dist: [0, 0] } } },
      { camera: { ...eyeCamera(), extr: { R: [2, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] } } },
      { camera: { ...eyeCamera(), extr: { R: [-1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] } } }, // a mirror
      { camera: { ...eyeCamera(), extr: { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 'x', 0] } } },
      { camera: eyeCamera(), floor: { corners: corners.slice(0, 3), edgesM: [2, 1] } },
      { camera: eyeCamera(), floor: { corners, edgesM: [2, 0] } },
    ];
    for (const body of bad) {
      r = await s.call('POST', '/physical-sandbox/scene/camera', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.reason, 'bad-camera');
      assert.ok(r.json.message.ja && r.json.message.en);
    }
    assert.deepEqual(s.hub.scene().floor, { corners, edgesM: [2, 1] });
    // A town is no picture
    await s.call('POST', '/physical-sandbox/scene/background-geo', { text: '42.65132, 143.18545' });
    r = await s.call('POST', '/physical-sandbox/scene/camera', { camera: eyeCamera() });
    assert.equal(r.status, 409);
  } finally { await s.close(); }
});

test('POST scene/fixed-site keeps the fixed points\' site with the scene, never a pixel, and names it as the site frame', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/scene/background', undefined, { raw: PNG, headers: { 'X-PS-Name': 'site.png' } });
    // Before a camera there is nothing to keep it on
    let r = await s.call('POST', '/physical-sandbox/scene/fixed-site', { site: aSite() });
    assert.equal(r.status, 409);
    r = await s.call('POST', '/physical-sandbox/scene/floor', { pixels: pixelsOf(NEW_FLOOR), edgesM: [4, 3], width: WIDTH, height: HEIGHT });
    assert.equal(r.status, 200, r.text);
    r = await s.call('POST', '/physical-sandbox/scene/fixed-site', { site: aSite() });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(s.hub.scene().fixedSite, aSite());
    assert.equal(s.hub.scene().siteFrameId, 's-1765500000000');
    assert.deepEqual(s.red.retained('ps-pane/scene').fixedSite, aSite());
    // A site that carries a pixel, a patch or a thumbnail, or is not one, is refused and the kept one stays
    const withPixel = aSite({ fixedPoints: [{ id: 'k1', kind: 'floor', site: { x: 1, y: 0, z: 2 }, note: '', pixel: { u: 1, v: 2 } }] });
    const withPatch = aSite({ fixedPoints: [{ id: 'k1', kind: 'floor', site: { x: 1, y: 0, z: 2 }, note: '', patch: [1, 2, 3] }] });
    for (const site of [withPixel, withPatch, aSite({ id: 'nope' }), aSite({ lineups: [{ method: 'guess', at: 1 }] }), null]) {
      r = await s.call('POST', '/physical-sandbox/scene/fixed-site', { site });
      assert.equal(r.status, 400, JSON.stringify(site));
      assert.equal(r.json.reason, 'bad-site');
      assert.ok(r.json.message.ja && r.json.message.en);
    }
    assert.deepEqual(s.hub.scene().fixedSite, aSite());
    // Kept across a restart of the hub (scene.json), and checked again there
    const kept = JSON.parse(readFileSync(join(s.userDir, 'physical-sandbox', 'scene.json'), 'utf8'));
    assert.deepEqual(kept.fixedSite, aSite());
    // A camera lined up again by eye is not the camera the points were decided on: they go
    r = await s.call('POST', '/physical-sandbox/scene/camera', { camera: eyeCamera() });
    assert.equal(r.status, 200, r.text);
    assert.equal(s.hub.scene().fixedSite, undefined);
    assert.equal(s.hub.scene().siteFrameId, null);
    // {off: true} takes it away
    await s.call('POST', '/physical-sandbox/scene/fixed-site', { site: aSite() });
    r = await s.call('POST', '/physical-sandbox/scene/fixed-site', { off: true });
    assert.equal(r.status, 200);
    assert.equal(s.hub.scene().fixedSite, undefined);
    // So does a floor decided again
    await s.call('POST', '/physical-sandbox/scene/fixed-site', { site: aSite() });
    await s.call('POST', '/physical-sandbox/scene/floor', { pixels: pixelsOf(NEW_FLOOR), edgesM: [4, 3], width: WIDTH, height: HEIGHT });
    assert.equal(s.hub.scene().fixedSite, undefined);
  } finally { await s.close(); }
});


// 2026-12-14: PS.com's lists, for 配置 (the design's 7 節「ペイン」)
test('GET lists: the signed-in account\'s lists through the hub; signed out, none and signedIn false', async () => {
  const fake = await new FakePsCom().start();
  const s = await setup({ catalogBase: fake.base });
  try {
    let r = await s.call('GET', '/physical-sandbox/lists');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { signedIn: false, lists: [], auto: [] });
    mkdirSync(join(s.userDir, 'physical-sandbox'), { recursive: true });
    writeFileSync(join(s.userDir, 'physical-sandbox', 'ps-com-token.json'), JSON.stringify({ base: fake.base, token: fake.token, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), handle: 'ada' }));
    fake.lists = { lists: [{ id: 'a1', name: '', default: true, count: 1 }], auto: [{ id: 'auto:own', count: 0 }] };
    fake.listItems.set('a1', [{ item: 'physical-sandbox/so101', version: '2', status: 'ok', ref: 'physical-sandbox/so101:2' }]);
    r = await s.call('GET', '/physical-sandbox/lists');
    assert.deepEqual(r.json, { signedIn: true, lists: fake.lists.lists, auto: fake.lists.auto });
    r = await s.call('GET', '/physical-sandbox/lists/a1');
    assert.deepEqual(r.json.items.map((i: any) => i.ref), ['physical-sandbox/so101:2']);
    r = await s.call('GET', '/physical-sandbox/lists/nope');
    assert.equal(r.status, 404);
  } finally { await s.close(); await fake.stop(); }
});

test('GET lists with PS.com out of reach says offline', async () => {
  const s = await setup();
  try {
    mkdirSync(join(s.userDir, 'physical-sandbox'), { recursive: true });
    writeFileSync(join(s.userDir, 'physical-sandbox', 'ps-com-token.json'), JSON.stringify({ base: s.hub.settings.catalogBase, token: 't', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), handle: 'ada' }));
    const r = await s.call('GET', '/physical-sandbox/lists');
    assert.equal(r.status, 200);
    assert.equal(r.json.offline, true);
  } finally { await s.close(); }
});

// 2026-12-15 (the owner, case A): a record read from a dataset (device: 'lerobot') says no place; with a robot of its
// product standing it goes with its motion alone, onto that robot where it was put
const datasetRecord = {
  schemaVersion: 3, name: 'lerobot/demo #3', device: 'lerobot', siteFrameId: 'local', frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [],
  equipment: { site: { id: 'local' }, devices: [{ id: 'so101-1', product: 'physical-sandbox/so101:1', owner: 'external', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } }] },
  names: { 'so101-1': 'so101-1' },
  traces: [{ deviceId: 'so101-1', samples: [{ t: 0, joints: { j: 0 } }, { t: 1, joints: { j: 1 } }] }],
  source: { huggingFace: 'lerobot/demo', episode: 3 },
};

test('stream/play: a dataset\'s episode with both boxes goes onto a robot of its product standing, which stays where it was put; with none, it is stood', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/physical-sandbox/stream/play', { record: twoRecord, file: 'two.record.json', motion: false });
    s.hub.setScene({ devices: s.hub.scene().devices.map((d) => (d.id === 'arm' ? { ...d, pose: { xyz: [0.3, 0.4, 0], rpy: [0, 0, 0.5] } } : d)) as any });
    let r = await s.call('POST', '/physical-sandbox/stream/play', { record: datasetRecord, file: 'lerobot/demo#3', position: true, motion: true });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.json.count, r.json.unmatched, r.json.status.opened], [2, [], { file: 'lerobot/demo#3', laid: true }]);
    assert.deepEqual(s.hub.scene().devices.map((d) => [d.id, d.pose?.xyz]), [['arm', [0.3, 0.4, 0]], ['box', [1, 0, 0]]], 'the arm stays where it was put');
    // with nothing of its product standing it is stood, as before
    s.hub.setScene({ devices: [] });
    r = await s.call('POST', '/physical-sandbox/stream/play', { record: datasetRecord, file: 'lerobot/demo#3', position: true, motion: true });
    assert.deepEqual([r.json.status.opened, s.hub.scene().devices.map((d) => d.id)], [{ file: 'lerobot/demo#3' }, ['so101-1']]);
  } finally { await s.close(); }
});
