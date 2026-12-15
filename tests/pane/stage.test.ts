// The pane's stage (src/pane/stage.ts), with the WebGL renderer stubbed as PS.com's record page tests do.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as robotBuild from '../../src/pscom/robot-build.js';
import { frustumOf, projectPoint } from '../../src/pscom/camera-model.js';
import { defaultOrbit, orbitEye, orbitFromCamera } from '../../src/pscom/orbit.js';
import { createPaneStage, type PaneScene, type SolvedCamera } from '../../src/pane/stage.js';
import { armBundle, catalogFetch } from '../pscom/helpers/robot-bundle.js';

function fakeRenderer() {
  const calls = { render: 0, dispose: 0, loop: [] as any[], viewport: [] as number[][], size: [] as number[][] };
  return {
    calls,
    setPixelRatio() {},
    getPixelRatio: () => 1,
    setSize(w: number, h: number) { calls.size.push([w, h]); },
    setViewport(x: number, y: number, w: number, h: number) { calls.viewport.push([x, y, w, h]); },
    setAnimationLoop(fn: any) { calls.loop.push(fn); },
    render() { calls.render += 1; },
    dispose() { calls.dispose += 1; },
  };
}

function fakeCanvas(width = 640, height = 480) {
  const listeners: Record<string, any[]> = {};
  return {
    clientWidth: width,
    clientHeight: height,
    listeners,
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
    addEventListener(type: string, fn: any) { (listeners[type] ??= []).push(fn); },
    removeEventListener(type: string, fn: any) { listeners[type] = (listeners[type] ?? []).filter((f) => f !== fn); },
  };
}

const ARM = '/api/catalog/physical-sandbox/arm/1';
const armResolve = async () => ({ bundleUrl: `${ARM}/files/bundle.json`, meshUrl: (relative: string) => `${ARM}/files/${relative}` });

function makeStage(options: Record<string, any> = {}) {
  const renderer = fakeRenderer();
  const canvas = fakeCanvas();
  const stage = createPaneStage(canvas, {
    resolveBundle: armResolve,
    fetchImpl: catalogFetch(),
    robotBuild: robotBuild as any,
    renderer: () => renderer,
    now: () => 0,
    ...options,
  });
  return { stage, renderer, canvas };
}

const arm = (extra: Record<string, unknown> = {}) => ({ id: 'arm-1', product: 'physical-sandbox/arm:1', owner: 'viewer', parent: 'site', ...extra });

function scene(devices: any[], extra: Partial<PaneScene> = {}): PaneScene {
  return { site: 'local', devices, names: Object.fromEntries(devices.map((d) => [d.id, d.id])), ...extra };
}

const holders = (stage: any) => {
  const found: string[] = [];
  stage.scene.traverse((node: any) => { if (String(node.name).startsWith('device:')) found.push(node.name); });
  return found.sort();
};

const close = (actual: number, expected: number, what: string, eps = 1e-6) =>
  assert.ok(Math.abs(actual - expected) < eps, `${what}: ${actual} is not ${expected}`);

test('a scene builds one holder per device: a robot from its bundle, an item as a box of its size and colour; an item with no size is not drawn', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([
    arm({ pose: { xyz: [1, 2, 0], rpy: [0, 0, 0.5] } }),
    { id: 'crate', type: 'item', parent: 'site', shape: { sizeM: [0.4, 0.3, 0.2] }, render: { colorHex: '#ff0000' }, pose: { xyz: [0, 1, 0.1], rpy: [0, 0, 0] } },
    { id: 'plain', type: 'item', parent: 'site' },
  ]));
  // a thing with no size (psbx's trial records before 2026-12-14) is not drawn, as on PS.com: no size is made up
  assert.deepEqual(holders(stage), ['device:arm-1', 'device:crate']);
  assert.deepEqual(stage.unsizedItems(), ['plain']);
  assert.deepEqual(stage.placeOf('arm-1')?.position, [1, 2, 0]);
  close(stage.placeOf('arm-1')!.rpy[2], 0.5, 'yaw');
  const holder = stage.scene.getObjectByName('device:arm-1');
  assert.equal(holder.rotation.order, 'ZYX');
  assert.ok(holder.getObjectByName('lift'), 'the robot hangs on a lift');
  assert.equal(holder.parent.name, 'site');

  const crate = stage.scene.getObjectByName('device:crate').getObjectByName('box');
  assert.deepEqual([crate.geometry.parameters.width, crate.geometry.parameters.height, crate.geometry.parameters.depth], [0.4, 0.3, 0.2]);
  assert.equal(crate.material.color.getHex(), 0xff0000);
  assert.equal(stage.scene.getObjectByName('device:plain'), undefined);
  // given a size later, it is drawn
  await stage.setScene(scene([arm(), { id: 'plain', type: 'item', parent: 'site', shape: { sizeM: [0.2, 0.2, 0.2] } }]));
  assert.equal(stage.scene.getObjectByName('device:plain').getObjectByName('box').material.color.getHex(), 0x8a8a8a);
  assert.deepEqual(stage.unsizedItems(), []);
  assert.deepEqual(stage.missing(), []);
});

test('a scene again drops the devices it no longer has and keeps the others as they are', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm(), { id: 'box', type: 'item', parent: 'site', shape: { sizeM: [0.2, 0.2, 0.2] } }]));
  const before = stage.scene.getObjectByName('device:arm-1');
  await stage.setScene(scene([arm()]));
  assert.deepEqual(holders(stage), ['device:arm-1']);
  assert.equal(stage.scene.getObjectByName('device:arm-1'), before, 'not built again');
});

test('a robot whose bundle cannot be had is listed as missing, and the others are drawn', async () => {
  const { stage } = makeStage({ resolveBundle: async (product: string) => { if (product === 'gone/robot:1') throw new Error('no such robot'); return armResolve(); } });
  await stage.setScene(scene([arm(), { id: 'ghost', product: 'gone/robot:1', parent: 'site' }]));
  assert.deepEqual(stage.missing().map((m) => [m.deviceId, m.product]), [['ghost', 'gone/robot:1']]);
  assert.ok(stage.scene.getObjectByName('device:arm-1').getObjectByName('lift'));
});

test('a state moves the joints and the place; an unknown id, another site, a command or an older state moves nothing', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm()]));
  assert.equal(stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 10, joints: { shoulder: 0.5 }, position: [1, -2, 0], yaw: 0.3 } }), true);
  close(stage.jointOf('arm-1', 'shoulder')!, 0.5, 'shoulder');
  assert.deepEqual(stage.placeOf('arm-1')!.position, [1, -2, 0]);
  close(stage.placeOf('arm-1')!.rpy[2], 0.3, 'yaw');

  assert.equal(stage.applyState({ topic: 'ps/local/nobody/state', payload: { at: 11, joints: { shoulder: 1 } } }), false);
  assert.equal(stage.applyState({ topic: 'ps/other/arm-1/state', payload: { at: 11, joints: { shoulder: 1 } } }), false);
  assert.equal(stage.applyState({ topic: 'ps/local/arm-1/command', payload: { at: 11, joints: { shoulder: 1 } } }), false);
  assert.equal(stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 9, joints: { shoulder: -1 } } }), false);
  close(stage.jointOf('arm-1', 'shoulder')!, 0.5, 'shoulder unchanged');

  // joints only: the place stays where the last state put it
  assert.equal(stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 12, joints: { shoulder: -0.25 } } }), true);
  close(stage.jointOf('arm-1', 'shoulder')!, -0.25, 'shoulder');
  assert.deepEqual(stage.placeOf('arm-1')!.position, [1, -2, 0]);
});

test('a state comes by the outside name the scene gives a device', async () => {
  const { stage } = makeStage();
  await stage.setScene({ site: 'lab', devices: [arm()], names: { left: 'arm-1' }, streamNames: { solo: 'arm-1' } });
  assert.equal(stage.applyState({ topic: 'ps/lab/arm-1/state', payload: { at: 1, joints: { shoulder: 0.2 } } }), false, 'the id itself is not a name here');
  assert.equal(stage.applyState({ topic: 'ps/lab/left/state', payload: { at: 2, joints: { shoulder: 0.4 } } }), true);
  close(stage.jointOf('arm-1', 'shoulder')!, 0.4, 'by names');
  assert.equal(stage.applyState({ topic: 'ps/lab/solo/state', payload: { at: 3, joints: { shoulder: 0.6 } } }), true);
  close(stage.jointOf('arm-1', 'shoulder')!, 0.6, 'by streamNames');
});

test('a state that comes before the robot is built is shown once it is (a pane opened late)', async () => {
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  const { stage } = makeStage({ resolveBundle: async () => { await held; return armResolve(); } });
  const built = stage.setScene(scene([arm()]));
  assert.equal(stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 5, joints: { shoulder: 0.7 }, position: [0.5, 0, 0] } }), true);
  assert.deepEqual(stage.placeOf('arm-1')!.position, [0.5, 0, 0], 'the place at once');
  release();
  await built;
  close(stage.jointOf('arm-1', 'shoulder')!, 0.7, 'the joints once built');
});

test('an item state moves its box, and clearStates puts everything back at its pose', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm({ pose: { xyz: [1, 0, 0], rpy: [0, 0, 0] } }), { id: 'crate', type: 'item', parent: 'site', shape: { sizeM: [0.2, 0.2, 0.2] }, pose: { xyz: [0, 0, 0.1], rpy: [0, 0, 0] } }]));
  assert.equal(stage.applyState({ topic: 'ps/local/crate/state', payload: { at: 1, type: 'item', parent: 'site', xyz: [2, 3, 0.1] } }), true);
  assert.deepEqual(stage.placeOf('crate')!.position, [2, 3, 0.1]);
  // carried by the arm: hung on its holder
  assert.equal(stage.applyState({ topic: 'ps/local/crate/state', payload: { at: 2, type: 'item', parent: 'arm-1', xyz: [0, 0, 0.3] } }), true);
  assert.equal(stage.scene.getObjectByName('device:crate').parent.name, 'device:arm-1');
  stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 3, joints: { shoulder: 0.5 }, position: [4, 4, 0] } });

  stage.clearStates();
  assert.deepEqual(stage.placeOf('arm-1')!.position, [1, 0, 0]);
  assert.equal(stage.jointOf('arm-1', 'shoulder'), 0);
  assert.deepEqual(stage.placeOf('crate')!.position, [0, 0, 0.1]);
  assert.equal(stage.scene.getObjectByName('device:crate').parent.name, 'site');
  // and an old state counts again after it
  assert.equal(stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 1, joints: { shoulder: 0.1 } } }), true);
});

test('a scene that moves a device puts it at its new pose; one that does not keeps the state on it', async () => {
  const { stage } = makeStage();
  const first = scene([arm({ pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } })]);
  await stage.setScene(first);
  stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 1, joints: { shoulder: 0.5 }, position: [3, 3, 0] } });
  await stage.setScene({ ...first, floor: null });
  assert.deepEqual(stage.placeOf('arm-1')!.position, [3, 3, 0], 'the state stays');
  close(stage.jointOf('arm-1', 'shoulder')!, 0.5, 'joints stay');
});

/** A camera 3 m from the origin, turned a little about x and y, with an off-centre principal point. */
function knownCamera(): SolvedCamera {
  const turn = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.4, -0.3, 0.1, 'XYZ'));
  const e = turn.elements; // column-major
  const R = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]];
  return {
    intr: { fx: 900, fy: 880, cx: 660, cy: 340, width: 1280, height: 720, dist: [0, 0, 0, 0, 0] },
    extr: { R, t: [0.2, -0.4, 3] },
  };
}

test('a solved camera is applied as PS.com applies it: position −Rᵀt, basis (r0,r1,r2) (−r3,−r4,−r5) (−r6,−r7,−r8), the lens through frustumOf', () => {
  const { stage } = makeStage();
  const cam = knownCamera();
  // over a picture of its shape (2026-12-15: with none, the orbit starts from it instead)
  stage.setBackground({ style: {} }, { width: 1280, height: 720 });
  stage.setCamera(cam);
  const r = cam.extr.R;
  const t = cam.extr.t;
  const camera = stage.camera;
  close(camera.position.x, -(r[0] * t[0] + r[3] * t[1] + r[6] * t[2]), 'x');
  close(camera.position.y, -(r[1] * t[0] + r[4] * t[1] + r[7] * t[2]), 'y');
  close(camera.position.z, -(r[2] * t[0] + r[5] * t[1] + r[8] * t[2]), 'z');
  const basis = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(r[0], r[1], r[2]), new THREE.Vector3(-r[3], -r[4], -r[5]), new THREE.Vector3(-r[6], -r[7], -r[8]),
  );
  const expected = new THREE.Quaternion().setFromRotationMatrix(basis);
  close(Math.abs(camera.quaternion.dot(expected)), 1, 'quaternion');
  const f = frustumOf(cam.intr);
  close(camera.fov, f.fovDeg, 'fov');
  close(camera.aspect, f.aspect, 'aspect');
  assert.deepEqual([camera.near, camera.far], [0.05, 600]);
  assert.deepEqual(
    [camera.view.fullWidth, camera.view.fullHeight, camera.view.offsetX, camera.view.offsetY, camera.view.width, camera.view.height],
    [f.view.fullWidth, f.view.fullHeight, f.view.offsetX, f.view.offsetY, f.view.width, f.view.height],
  );

  // and so three draws a point where the camera model puts it
  for (const p of [{ x: 0, y: 0, z: 0 }, { x: 0.5, y: 0.2, z: -0.4 }, { x: -0.3, y: 0, z: 0.6 }]) {
    const want = projectPoint(cam.intr, cam.extr, p)!;
    const ndc = new THREE.Vector3(p.x, p.y, p.z).project(camera);
    close((ndc.x + 1) / 2 * 1280, want.u, `u of ${JSON.stringify(p)}`, 1e-6 * 1280);
    close((1 - ndc.y) / 2 * 720, want.v, `v of ${JSON.stringify(p)}`, 1e-6 * 720);
  }
});

// 2026-12-15: a record keeps the camera its floor was decided with
test('with no background the scene\'s camera starts the orbit, where it stood looking where it looked; a drag stays the person\'s', () => {
  const { stage } = makeStage();
  const cam = knownCamera();
  stage.setCamera(cam);
  const start = orbitFromCamera(cam)!;
  const eye = orbitEye(start);
  close(stage.camera.position.x, eye.x, 'x');
  close(stage.camera.position.y, eye.y, 'y');
  close(stage.camera.position.z, eye.z, 'z');
  close(stage.camera.fov, 50, 'the orbit\'s lens');
  // the same camera again (the next scene) does not undo a turn of the orbit
  const before = stage.camera.position.clone();
  stage.setCamera({ ...cam });
  close(stage.camera.position.x, before.x, 'kept');
});

test('over a picture of another shape the scene\'s camera is not looked through', () => {
  const { stage } = makeStage();
  stage.setBackground({ style: {} }, { width: 1280, height: 960 });
  stage.setCamera(knownCamera());
  assert.equal(stage.camera.view === null || stage.camera.view.enabled === false, true, 'no view offset');
  close(stage.camera.fov, 50, 'the orbit\'s lens');
});

test('with no camera the orbit camera of orbit.js is used', () => {
  const { stage } = makeStage();
  stage.setBackground({ style: {} }, { width: 1280, height: 720 });
  stage.setCamera(knownCamera());
  stage.setCamera(null);
  const eye = orbitEye(defaultOrbit());
  assert.equal(stage.camera.view === null || stage.camera.view.enabled === false, true, 'no view offset');
  close(stage.camera.position.x, eye.x, 'x');
  close(stage.camera.position.y, eye.y, 'y');
  close(stage.camera.position.z, eye.z, 'z');
  close(stage.camera.fov, 50, 'fov');
});

test('over a background the 3D is drawn only into the picture\'s rectangle (fitRect), and the picture is laid there', () => {
  const overlay = { style: {} as Record<string, string> };
  const { stage, renderer } = makeStage({ overlay });
  const media = { style: {} as Record<string, string> };
  stage.setBackground(media, { width: 1280, height: 720 });
  // 640 × 480 box, 16:9 picture: 640 × 360 from y = 60
  assert.deepEqual(media.style, { left: '0px', top: '60px', width: '640px', height: '360px' });
  assert.deepEqual(overlay.style, media.style);
  assert.deepEqual(renderer.calls.viewport.at(-1), [0, 60, 640, 360]);
  assert.equal(stage.scene.background, null, 'no sky over a picture');
  stage.setBackground(null, null);
  assert.deepEqual(renderer.calls.viewport.at(-1), [0, 0, 640, 480]);
  assert.ok(stage.scene.background, 'the sky again');
});

test('a point of the page is a pixel of the picture and, through the solved camera, a point on the floor in ROS', () => {
  const { stage } = makeStage();
  const cam = knownCamera();
  stage.setBackground({ style: {} }, { width: 1280, height: 720 });
  stage.setCamera(cam);
  assert.deepEqual(stage.pixelAt(320, 240), { u: 640, v: 360 });
  assert.equal(stage.pixelAt(320, 30), null, 'above the picture');
  // A floor point (site frame, y = 0) seen by the camera, back from the page
  const site = { x: 0.4, y: 0, z: -0.3 };
  const px = projectPoint(cam.intr, cam.extr, site)!;
  const ros = stage.floorPointAt(px.u / 2, px.v / 2 + 60)!;
  close(ros[0], 0.4, 'ROS x', 1e-6);
  close(ros[1], 0.3, 'ROS y (= −z)', 1e-6);
});

test('with no camera a point of the page meets the floor through the orbit camera', () => {
  const { stage } = makeStage();
  // the middle of the view looks through the orbit's target and meets the floor beyond it
  const orbit = defaultOrbit();
  const eye = orbitEye(orbit);
  const dir = { x: orbit.target.x - eye.x, y: orbit.target.y - eye.y, z: orbit.target.z - eye.z };
  const s = -eye.y / dir.y;
  const ros = stage.floorPointAt(320, 240)!;
  close(ros[0], eye.x + dir.x * s, 'ROS x', 1e-6);
  close(ros[1], -(eye.z + dir.z * s), 'ROS y', 1e-6);
  assert.equal(stage.floorPointAt(700, 240), null, 'off the stage');
});

test('frame() draws the picture and then the 3D into one PNG at the picture\'s size', async () => {
  const drawn: any[] = [];
  const made: any = {
    getContext: () => ({ drawImage: (...args: any[]) => drawn.push(args) }),
    toBlob: (done: (b: Blob) => void, type: string) => done(new Blob(['png'], { type })),
  };
  const { stage, renderer, canvas } = makeStage({ makeCanvas: () => made });
  const media = { style: {} };
  stage.setBackground(media, { width: 1280, height: 720 });
  const before = renderer.calls.render;
  const blob = await stage.frame();
  assert.equal(blob.type, 'image/png');
  assert.deepEqual([made.width, made.height], [1280, 720]);
  assert.equal(drawn[0][0], media);
  assert.deepEqual(drawn[1], [canvas, 0, 60, 640, 360, 0, 0, 1280, 720]);
  assert.equal(renderer.calls.render, before + 1, 'rendered right before it was copied');
});

test('frame() with maxSide makes the picture smaller so its longest side fits, keeping its shape', async () => {
  const drawn: any[] = [];
  const made: any = {
    getContext: () => ({ drawImage: (...args: any[]) => drawn.push(args) }),
    toBlob: (done: (b: Blob) => void, type: string) => done(new Blob(['png'], { type })),
  };
  const { stage, canvas } = makeStage({ makeCanvas: () => made });
  const media = { style: {} };
  stage.setBackground(media, { width: 1920, height: 1080 });
  await stage.frame({ maxSide: 1280 });
  assert.deepEqual([made.width, made.height], [1280, 720]);
  assert.deepEqual(drawn[0], [media, 0, 0, 1280, 720]);
  assert.deepEqual(drawn[1], [canvas, 0, 60, 640, 360, 0, 0, 1280, 720]);
  // a smaller picture stays at its own size
  stage.setBackground(media, { width: 800, height: 600 });
  await stage.frame({ maxSide: 1280 });
  assert.deepEqual([made.width, made.height], [800, 600]);
});

test('picture() draws once and encodes as often as asked (PNG, JPEG at a quality), with its size', async () => {
  const asked: any[] = [];
  const made: any = { getContext: () => ({ drawImage() {} }), toBlob: (done: (b: Blob) => void, type: string, quality?: number) => { asked.push([type, quality]); done(new Blob(['x'], { type })); } };
  const { stage, renderer } = makeStage({ makeCanvas: () => made });
  stage.setBackground({ style: {} }, { width: 1920, height: 1080 });
  const before = renderer.calls.render;
  const picture = stage.picture({ maxSide: 1280 });
  assert.deepEqual([picture.width, picture.height], [1280, 720]);
  assert.equal((await picture.encode('image/png')).type, 'image/png');
  assert.equal((await picture.encode('image/jpeg', 0.6)).type, 'image/jpeg');
  assert.deepEqual(asked, [['image/png', undefined], ['image/jpeg', 0.6]]);
  assert.equal(renderer.calls.render, before + 1, 'drawn once');
});

test('frame() with states draws them on the stage\'s own copy, then puts back what it showed (the live states, an item\'s parent)', async () => {
  const made: any = { getContext: () => ({ drawImage() {} }), toBlob: (done: (b: Blob) => void, type: string) => done(new Blob(['png'], { type })) };
  const seen: any[] = [];
  let stage: any;
  const renderer = { ...fakeRenderer(), render() { if (stage) seen.push({ shoulder: stage.jointOf('arm-1', 'shoulder'), arm: stage.placeOf('arm-1').position, crate: stage.scene.getObjectByName('device:crate').parent.name }); } };
  stage = createPaneStage(fakeCanvas(), { resolveBundle: armResolve, fetchImpl: catalogFetch(), robotBuild: robotBuild as any, renderer: () => renderer, makeCanvas: () => made });
  await stage.setScene(scene([arm({ pose: { xyz: [1, 0, 0], rpy: [0, 0, 0] } }), { id: 'crate', type: 'item', parent: 'site', shape: { sizeM: [0.2, 0.2, 0.2] }, pose: { xyz: [0, 0, 0.1], rpy: [0, 0, 0] } }]));
  // live: the arm has moved and holds the crate
  stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 50, joints: { shoulder: 0.5 }, position: [4, 4, 0] } });
  stage.applyState({ topic: 'ps/local/crate/state', payload: { at: 50, type: 'item', parent: 'arm-1', xyz: [0, 0, 0.3] } });
  seen.length = 0;

  // at an earlier stream time (older `at` than the live ones): only the arm's joints are known then
  await stage.frame({ states: [{ topic: 'ps/local/arm-1/state', payload: { at: 10, joints: { shoulder: -0.3 } } }] });
  assert.equal(seen.length, 1);
  close(seen[0].shoulder, -0.3, 'shoulder drawn at the time');
  assert.deepEqual(seen[0].arm, [1, 0, 0], 'no place then: the pose');
  assert.equal(seen[0].crate, 'site', 'the crate not carried then');

  close(stage.jointOf('arm-1', 'shoulder'), 0.5, 'live shoulder back');
  assert.deepEqual(stage.placeOf('arm-1').position, [4, 4, 0]);
  assert.equal(stage.scene.getObjectByName('device:crate').parent.name, 'device:arm-1');
  // the live view goes on: an older state than the live one still does not win
  assert.equal(stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 20, joints: { shoulder: 1 } } }), false);
  // no states: drawn as it is
  seen.length = 0;
  await stage.frame();
  close(seen[0].shoulder, 0.5, 'as it is');
});

test('dispose stops the loop and lets the renderer go', () => {
  const { stage, renderer, canvas } = makeStage();
  stage.dispose();
  assert.equal(renderer.calls.loop.at(-1), null);
  assert.equal(renderer.calls.dispose, 1);
  assert.equal((canvas.listeners.pointerdown ?? []).length, 0);
});

test('the site hangs in the camera\'s world as PS.com\'s video stage hangs it: ROS (x, y, z) is the site frame\'s (x, z, −y)', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene(
    [{ id: 'crate', type: 'item', parent: 'site', shape: { sizeM: [0.2, 0.2, 0.2] }, pose: { xyz: [1, -2, 0.5], rpy: [0, 0, 0] } }],
    { floor: { corners: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, { x: 3, y: 0, z: 4 }, { x: 0, y: 0, z: 4 }], edgesM: [3, 4] } },
  ));
  stage.scene.updateMatrixWorld(true);
  const at = stage.scene.getObjectByName('device:crate').getWorldPosition(new THREE.Vector3());
  close(at.x, 1, 'site x'); close(at.y, 0.5, 'site y (up)'); close(at.z, 2, 'site z');
  // the floor's line runs through the site corners the camera was solved on
  const line = stage.scene.getObjectByName('floor');
  const positions = line.geometry.getAttribute('position');
  const corner = (i: number) => new THREE.Vector3(positions.getX(i), positions.getY(i), positions.getZ(i)).applyMatrix4(line.matrixWorld);
  for (const [i, [x, z]] of [[0, 0], [3, 0], [3, 4], [0, 4]].entries()) {
    close(corner(i).x, x, `corner ${i + 1} x`); close(corner(i).z, z, `corner ${i + 1} z`); close(corner(i).y, 0.004, `corner ${i + 1} just above`);
  }
  // and a point picked on the floor is that place in ROS
  const cam = knownCamera();
  stage.setBackground({ style: {} }, { width: 1280, height: 720 });
  stage.setCamera(cam);
  const px = projectPoint(cam.intr, cam.extr, { x: 1, y: 0, z: 2 })!;
  const ros = stage.floorPointAt(px.u / 2, px.v / 2 + 60)!;
  close(ros[0], 1, 'ROS x', 1e-6); close(ros[1], -2, 'ROS y', 1e-6);
});

/** The materials of a device's robot body (not the mark, not what it carries), one per mesh. */
const bodyMaterials = (stage: any, id: string): any[] => {
  const found: any[] = [];
  stage.scene.getObjectByName(`device:${id}`).getObjectByName('lift').traverse((node: any) => { if (node.isMesh) found.push(node.material); });
  return found;
};
const markOf = (stage: any, id: string) => stage.scene.getObjectByName(`device:${id}`).getObjectByName('collision-mark');
const isRed = (material: any) => material.color.r > 0.2 && material.color.g < material.color.r / 4 && material.color.b < material.color.r / 4;
/** The very same material objects, one by one. */
const same = (a: any[], b: any[], what: string) => assert.ok(a.length === b.length && a.every((m, i) => m === b[i]), what);

test('setCollision reddens the named robots and puts them back', async () => {
  const { stage } = makeStage();
  await stage.setScene({ site: 'local', devices: [arm(), arm({ id: 'arm-2' })], names: { left: 'arm-1', right: 'arm-2' } });
  const before = bodyMaterials(stage, 'arm-1');
  const beforeRight = bodyMaterials(stage, 'arm-2');
  assert.ok(before.length > 1 && before.every((m) => !isRed(m)), 'drawn in its own colours');
  assert.equal(before[0], before[1], 'one material shared by the meshes of a robot');

  stage.setCollision({ hit: ['left'], stopped: [] });
  assert.ok(bodyMaterials(stage, 'arm-1').every(isRed), 'the hit robot is red');
  assert.ok(markOf(stage, 'arm-1'), 'a mark on the ground at its feet');
  // a shared material is never changed in place: the other robot keeps its own
  same(bodyMaterials(stage, 'arm-2'), beforeRight, 'the other robot as it was');
  assert.equal(markOf(stage, 'arm-2'), undefined);
  assert.ok(before.every((m) => !isRed(m)), 'the original materials are not touched');

  // a stopped robot is red too
  stage.setCollision({ hit: [], stopped: ['right'] });
  assert.ok(bodyMaterials(stage, 'arm-2').every(isRed));
  assert.ok(markOf(stage, 'arm-2'));
  same(bodyMaterials(stage, 'arm-1'), before, 'the first one back exactly as it was');
  assert.equal(markOf(stage, 'arm-1'), undefined);

  stage.setCollision({ hit: [], stopped: [] });
  same(bodyMaterials(stage, 'arm-1'), before, 'arm-1 back');
  same(bodyMaterials(stage, 'arm-2'), beforeRight, 'arm-2 back');
  assert.equal(markOf(stage, 'arm-2'), undefined);

  // a name no robot answers to does nothing
  const names = () => { const all: string[] = []; stage.scene.traverse((n: any) => all.push(n.name)); return all.sort(); };
  const shape = names();
  stage.setCollision({ hit: ['nobody', 'arm-1'], stopped: ['ghost'] });
  assert.deepEqual(names(), shape);
  same(bodyMaterials(stage, 'arm-1'), before, 'nothing changed');
});

test('setCollision again with the same marks changes nothing and stacks no second mark', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm()]));
  stage.setCollision({ hit: ['arm-1'], stopped: [] });
  const red = bodyMaterials(stage, 'arm-1');
  const mark = markOf(stage, 'arm-1');
  for (let i = 0; i < 3; i += 1) stage.setCollision({ hit: ['arm-1'], stopped: [] });
  same(bodyMaterials(stage, 'arm-1'), red, 'the same red');
  assert.equal(markOf(stage, 'arm-1'), mark, 'the same mark');
  let marks = 0;
  stage.scene.traverse((n: any) => { if (n.name === 'collision-mark') marks += 1; });
  assert.equal(marks, 1);
});

test('a robot still being built when it is marked is red once built; a marked robot taken away takes its mark', async () => {
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  const { stage } = makeStage({ resolveBundle: async () => { await held; return armResolve(); } });
  const built = stage.setScene(scene([arm()]));
  stage.setCollision({ hit: ['arm-1'], stopped: [] });
  release();
  await built;
  assert.ok(bodyMaterials(stage, 'arm-1').length > 0);
  assert.ok(bodyMaterials(stage, 'arm-1').every(isRed), 'red once built');
  assert.ok(markOf(stage, 'arm-1'));

  await stage.setScene(scene([]));
  let marks = 0;
  stage.scene.traverse((n: any) => { if (n.name === 'collision-mark') marks += 1; });
  assert.equal(marks, 0);
});

test('a marked robot is drawn red in picture() too', async () => {
  const made: any = { getContext: () => ({ drawImage() {} }), toBlob: (done: (b: Blob) => void, type: string) => done(new Blob(['png'], { type })) };
  let stage: any;
  const seen: boolean[] = [];
  const renderer = { ...fakeRenderer(), render() { if (stage) seen.push(bodyMaterials(stage, 'arm-1').every(isRed) && Boolean(markOf(stage, 'arm-1'))); } };
  stage = createPaneStage(fakeCanvas(), { resolveBundle: armResolve, fetchImpl: catalogFetch(), robotBuild: robotBuild as any, renderer: () => renderer, makeCanvas: () => made });
  await stage.setScene(scene([arm()]));
  stage.setCollision({ hit: ['arm-1'], stopped: [] });
  seen.length = 0;
  stage.picture({ states: [{ topic: 'ps/local/arm-1/state', payload: { at: 1, joints: { shoulder: 0.2 } } }] });
  assert.deepEqual(seen, [true]);
});

// 2026-11-17: a robot is picked by a click on it, as on PS.com's screen: the page point of where it stands
test('a point on the floor is a point of the page, the way back from floorPointAt, with a camera and without', () => {
  const solvedStage = makeStage().stage;
  solvedStage.setBackground({ style: {} }, { width: 1280, height: 720 });
  solvedStage.setCamera(knownCamera());
  const orbitStage = makeStage().stage;
  for (const stage of [solvedStage, orbitStage]) {
    const page = stage.pagePointOf([0.4, 0.3])!;
    const back = stage.floorPointAt(page.x, page.y)!;
    close(back[0], 0.4, 'ROS x', 1e-6);
    close(back[1], 0.3, 'ROS y', 1e-6);
  }
});

const named = (root: any, name: string) => { const out: any[] = []; root.traverse((o: any) => { if (o.name === name) out.push(o); }); return out; };

test('the robots on their way by hand: an orange dotted ring where each goes and the way it takes, as faces, gone when it is there', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm()]));
  stage.setDriveMarks({ 'arm-1': { target: [1, 2], path: [[0, 0], [0.5, 1], [1, 2]], defaults: false } });
  const [target] = named(stage.scene, 'drive-target');
  assert.ok(target, 'a ring where it goes');
  assert.ok(target.isMesh, 'faces: a line is one pixel wide and cannot be seen');
  assert.equal(target.material.color.getHex(), 0xff9a3c);
  assert.equal(target.material.depthTest, false, 'over a background\'s ground too');
  assert.deepEqual([target.position.x, target.position.y], [1, 2], 'in ROS, on the site');
  const [way] = named(stage.scene, 'drive-path');
  assert.ok(way?.isMesh && way.geometry.index.count === 12, 'a band of two stretches');
  stage.setDriveMarks({});
  assert.equal(named(stage.scene, 'drive-target').length, 0);
  assert.equal(named(stage.scene, 'drive-path').length, 0);
});

test('a corner a robot cannot take: a red dotted ring there, with the way and where it goes', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm()]));
  stage.setDriveMarks({ 'arm-1': { target: [1, 2], path: [[0, 0], [0.5, 1], [1, 2]], defaults: false, cannot: [[0, 0]] } });
  const [blocked] = named(stage.scene, 'drive-cannot');
  assert.ok(blocked?.isMesh, 'faces');
  assert.equal(blocked.material.color.getHex(), 0xff5a3c, 'PS.com COLOR_BLOCKED');
  assert.deepEqual([blocked.position.x, blocked.position.y], [0, 0]);
  assert.equal(named(stage.scene, 'drive-target')[0].material.color.getHex(), 0xff9a3c, 'the ring where it goes keeps its orange');
  assert.equal(named(stage.scene, 'drive-path').length, 1);
  assert.equal((stage as any).setPathsShown, undefined, 'the paths are always drawn (2026-12-14)');
});

test('a place pointed at for the picked robot: a dotted ring there and a dotted way from its feet, gone when nothing is pointed at', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm({ pose: { xyz: [1, 0, 0], rpy: [0, 0, 0] } })]));
  stage.setAim('arm-1', [3, 0]);
  const [ring] = named(stage.scene, 'aim-ring');
  assert.ok(ring?.isMesh);
  assert.deepEqual([ring.position.x, ring.position.y], [3, 0]);
  const [way] = named(stage.scene, 'aim-path');
  assert.ok(way?.isMesh && way.geometry.index.count / 6 === Math.ceil(2 / 0.19), 'dotted, from the feet to the point');
  // Moved: one ring, one way
  stage.setAim('arm-1', [3, 1]);
  assert.equal(named(stage.scene, 'aim-ring').length, 1);
  assert.equal(named(stage.scene, 'aim-path').length, 1);
  // Too near to need a way
  stage.setAim('arm-1', [1.1, 0]);
  assert.equal(named(stage.scene, 'aim-ring').length, 1);
  assert.equal(named(stage.scene, 'aim-path').length, 0);
  stage.setAim(null, null);
  assert.equal(named(stage.scene, 'aim-ring').length + named(stage.scene, 'aim-path').length, 0);
  stage.setAim('nobody', [1, 1]);
  assert.equal(named(stage.scene, 'aim-ring').length, 0);
});

test('a click on the drawn shape of a robot finds it; a click away from it finds none', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm({ pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } })]));
  stage.layout();
  // The fixture arm's meshes are single triangles at its links: one lies under its feet
  const feet = stage.pagePointOf([0, 0])!;
  assert.equal(stage.robotAt(feet.x, feet.y), 'arm-1');
  assert.equal(stage.robotAt(5, 5), null);
  // It follows the robot where a state puts it
  stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 1, position: [3, 3, 0], yaw: 0 } });
  assert.equal(stage.robotAt(feet.x, feet.y), null);
});

function cartFetch() {
  const bundle = { ...armBundle(), locomotion: 'WheeledDifferential', motion: {}, wheels: { radius: 0.1, halfTrack: 0.2, joints: [{ name: 'shoulder', spin: 1, turn: -1 }] } };
  bundle.joints = bundle.joints.map((j: any) => (j.name === 'shoulder' ? { ...j, type: 'continuous' } : j));
  return catalogFetch({ bundle });
}

test('a robot that drives rolls its wheels while states move it, between the states too; one put elsewhere does not', async () => {
  let t = 0;
  const { stage, renderer } = makeStage({ fetchImpl: cartFetch(), now: () => t });
  await stage.setScene(scene([arm()]));
  const draw = renderer.calls.loop.at(-1);
  const seen: number[] = [];
  for (let i = 0; i <= 5; i += 1) {
    stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: i, position: [i * 0.1, 0, 0], yaw: 0 } });
    for (let f = 0; f < 5; f += 1) { t += 20; draw(); seen.push(stage.jointOf('arm-1', 'shoulder')!); }
  }
  assert.ok(seen.at(-1)! > 3, `0.5 m on a 0.1 m wheel is about 5 rad: ${seen.at(-1)}`);
  assert.ok(new Set(seen.slice(5).map((v) => v.toFixed(3))).size > 15, 'it turns every frame');
  // Put back by the scene (置き直す): no state, no rolling
  const before = stage.jointOf('arm-1', 'shoulder');
  t += 2000; draw();
  stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 10, position: [9, 9, 0], yaw: 0 } });
  t += 20; draw(); t += 20; draw();
  assert.equal(stage.jointOf('arm-1', 'shoulder'), 0, 'stood, and not rolled by the jump');
  assert.ok(before !== 0);
});

test('a picked robot has a solid orange ring at its feet, a hovered one a dashed one; ghosted while carried; whereIs says where it is drawn now', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm({ pose: { xyz: [1, 0, 0], rpy: [0, 0, 0] } })]));
  stage.setPicked('arm-1');
  assert.equal(named(stage.scene, 'picked-ring').length, 1);
  stage.setHovered('arm-1');
  assert.equal(named(stage.scene, 'hover-ring').length, 0, 'the picked one has its own ring');
  stage.setPicked(null);
  assert.equal(named(stage.scene, 'hover-ring').length, 1);
  stage.setHovered(null);
  assert.equal(named(stage.scene, 'picked-ring').length + named(stage.scene, 'hover-ring').length, 0);
  assert.deepEqual(stage.whereIs('arm-1'), [1, 0]);
  stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 5, position: [2, 3, 0], yaw: 0 } });
  assert.deepEqual(stage.whereIs('arm-1'), [2, 3]);
  assert.equal(stage.headingOf('arm-1'), 0);
  stage.applyState({ topic: 'ps/local/arm-1/state', payload: { at: 6, position: [2, 3, 0], yaw: 1.25 } });
  assert.equal(stage.headingOf('arm-1'), 1.25);
  assert.equal(stage.whereIs('nobody'), null);
  // carried: drawn see-through where the pointer is, then put back as it was
  stage.carry('arm-1', [4, 4]);
  assert.deepEqual(stage.whereIs('arm-1'), [4, 4]);
  const meshes: any[] = [];
  stage.scene.getObjectByName('device:arm-1').traverse((o: any) => { if (o.isMesh && o.name !== 'picked-ring') meshes.push(o); });
  assert.ok(meshes.length > 0 && meshes.every((m) => m.material.opacity === 0.45 && m.material.transparent));
  // carried over a table top 0.74 m high: drawn standing on it
  stage.carry('arm-1', [4, 4], 0.74);
  assert.equal(stage.scene.getObjectByName('device:arm-1').position.z, 0.74);
  stage.carry('arm-1', null);
  assert.deepEqual(stage.whereIs('arm-1'), [2, 3]);
  assert.equal(stage.scene.getObjectByName('device:arm-1').position.z, 0);
  assert.ok(meshes.every((m) => m.material.opacity !== 0.45));
});

// ---- stage 2: a robot's state into a building of the background (2026-12-09) ----

test('a state that puts a robot into a building is told to the hub once; under a stopping setting it is not drawn', async () => {
  let wall: string | null = null;
  const asked: any[] = [];
  const told: any[] = [];
  const { stage } = makeStage({
    solidSource: () => ({ solidOf: (size: unknown, pose: any) => { asked.push(pose); return wall; } }),
    onSolid: (name: string, kind: string | null, at: number) => told.push([name, kind, at]),
  });
  await stage.setScene({ site: 'local', devices: [arm()], names: { left: 'arm-1' } });
  const holder = stage.scene.getObjectByName('device:arm-1');
  const move = (x: number, at: number) => stage.applyState({ topic: 'ps/local/left/state', payload: { at, position: [x, 0, 0], yaw: 0 } });

  assert.equal(move(1, 1), true);
  assert.deepEqual(told, [], 'clear of everything: nothing to tell');
  assert.ok(asked[0].at.isVector3 && Math.abs(asked[0].forward.length() - 1) < 1e-9, 'asked where it would stand, in the world, a metre a metre');

  wall = 'building';
  assert.equal(move(2, 2), true, 'drawn: nothing stops this robot');
  assert.deepEqual(told, [['left', 'building', 2]]);
  assert.equal(holder.position.x, 2);
  move(2.1, 3);
  assert.equal(told.length, 1, 'still in it: told once');

  stage.setSolidStops(['left']);
  wall = 'furniture';
  assert.equal(move(3, 4), false, 'a robot whose setting stops is not drawn into it');
  assert.equal(holder.position.x, 2.1, 'it stays where it was');
  assert.deepEqual(told.at(-1), ['left', 'furniture', 4]);

  wall = null;
  assert.equal(move(0, 5), true);
  assert.deepEqual(told.at(-1), ['left', null, 5]);
});

test('with no shapes (no background) nothing is asked or told', async () => {
  const told: any[] = [];
  const { stage } = makeStage({ solidSource: () => null, onSolid: (...a: any[]) => told.push(a) });
  await stage.setScene({ site: 'local', devices: [arm()], names: { left: 'arm-1' } });
  stage.applyState({ topic: 'ps/local/left/state', payload: { at: 1, position: [5, 0, 0], yaw: 0 } });
  assert.deepEqual(told, []);
});

test('the shapes are asked to stay loaded round the robots (the unseen camera), at most twice a second', async () => {
  const watched: any[][] = [];
  let t = 0;
  const { stage } = makeStage({
    now: () => t,
    solidSource: () => ({ solidOf: () => null, watch: (points: any[]) => watched.push(points) }),
  });
  await stage.setScene({ site: 'local', devices: [arm(), arm({ id: 'arm-2' })], names: { left: 'arm-1', right: 'arm-2' } });
  stage.applyState({ topic: 'ps/local/left/state', payload: { at: 1, position: [3, 0, 0], yaw: 0 } });
  assert.equal(watched.length, 1);
  assert.equal(watched[0].length, 2, 'every robot on the site');
  assert.ok(watched[0].every((p: any) => p.isVector3));
  stage.applyState({ topic: 'ps/local/left/state', payload: { at: 2, position: [4, 0, 0], yaw: 0 } });
  assert.equal(watched.length, 1, 'not again within half a second');
  t = 600;
  stage.applyState({ topic: 'ps/local/right/state', payload: { at: 3, position: [0, 4, 0], yaw: 0 } });
  assert.equal(watched.length, 2);
});

// ---- a 3D background (a 3DGS or a USD; 2026-12-10) ----

/** A 3D background of one 1 m box standing on the file's origin, as the stage's maker would give. */
function fake3D() {
  const made: any[] = [];
  const make = (kind: string, args: { bytes: Uint8Array; fileName: string }) => {
    const group = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    box.position.set(0, 0.5, 0);
    group.add(box);
    let disposed = 0;
    const one = {
      kind, args, group, get disposed() { return disposed; },
      ready: Promise.resolve(),
      pointAt(raycaster: any) { const p = raycaster.intersectObject(group, true)[0]?.point; return p ? { x: p.x, y: p.y, z: p.z } : null; },
      bounds: () => new THREE.Box3(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5)),
      dispose() { disposed += 1; group.removeFromParent(); },
    };
    made.push(one);
    return one;
  };
  return { made, make };
}
const gridOf = (stage: any) => stage.scene.children.find((c: any) => c.type === 'GridHelper');
const drawOnce = (renderer: any) => renderer.calls.loop.at(-1)?.();

test('a 3D background is added with its frame, hides the grid and the picture, and goes when another background comes', async () => {
  const three = fake3D();
  const { stage } = makeStage({ make3D: three.make });
  stage.setBackground({ style: {} }, { width: 800, height: 600 });
  assert.ok(stage.pixelAt(320, 240), 'a picture is shown');
  const bytes = new Uint8Array([1, 2, 3]);
  await stage.setBackground3D('splat', bytes, 'room.spz');
  assert.equal(three.made.length, 1);
  assert.deepEqual([three.made[0].kind, three.made[0].args.bytes, three.made[0].args.fileName], ['splat', bytes, 'room.spz']);
  let found = false;
  stage.scene.traverse((o: any) => { if (o === three.made[0].group) found = true; });
  assert.ok(found, 'the content is in the scene');
  assert.equal(gridOf(stage).visible, false);
  assert.equal(stage.pixelAt(320, 240), null, 'no picture under it');

  // Its frame: file → site, twice as large and moved 1 m along +x
  const matrix = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 0, 0, 1];
  stage.setBackgroundFrame(matrix);
  three.made[0].group.updateWorldMatrix(true, false);
  const corner = new THREE.Vector3(0.5, 0, 0.5).applyMatrix4(three.made[0].group.matrixWorld);
  assert.deepEqual(corner.toArray(), [2, 0, 1]);
  stage.setBackgroundFrame(null);
  three.made[0].group.updateWorldMatrix(true, false);
  assert.deepEqual(new THREE.Vector3(0.5, 0, 0.5).applyMatrix4(three.made[0].group.matrixWorld).toArray(), [0.5, 0, 0.5], 'no frame: as the file is');

  // Another 3D background takes its place; a picture takes it away
  await stage.setBackground3D('usd', new Uint8Array([4]), 'aisle.usdz');
  assert.equal(three.made[0].disposed, 1);
  stage.setBackground({ style: {} }, { width: 800, height: 600 });
  assert.equal(three.made[1].disposed, 1);
  assert.equal(three.made[1].group.parent, null);
  assert.equal(gridOf(stage).visible, false, 'over a picture the grid stays hidden as before');
  await stage.setBackground3D('splat', bytes, 'room.spz');
  await stage.setBackground3D(null);
  assert.equal(three.made[2].disposed, 1);
  stage.setBackground(null, null);
  assert.equal(gridOf(stage).visible, true, 'nothing at all: the grid again');
});

test('a point is read only after one frame is drawn, in the file\'s own coordinates', async () => {
  const three = fake3D();
  const { stage, renderer } = makeStage({ make3D: three.make });
  // (a USD: fitted from outside, so the middle of the view meets the box; a 3DGS is looked at from within)
  const shown = stage.setBackground3D('usd', new Uint8Array([1]), 'box.usda');
  assert.equal(stage.backgroundPointAt(320, 240), null, 'not there yet');
  await shown;
  assert.equal(stage.backgroundPointAt(320, 240), null, 'there, but not drawn yet');
  drawOnce(renderer);
  // The view was fitted to it: the middle of the canvas looks at the box
  const p = stage.backgroundPointAt(320, 240);
  assert.ok(p, 'drawn: the point is read');
  const inBox = (q: any) => q.x >= -0.5 - 1e-6 && q.x <= 0.5 + 1e-6 && q.y >= -1e-6 && q.y <= 1 + 1e-6 && q.z >= -0.5 - 1e-6 && q.z <= 0.5 + 1e-6;
  assert.ok(inBox(p), JSON.stringify(p));
  // With a frame the same click is still a point of the file (not of the site)
  stage.setBackgroundFrame([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 0, 0, 1]);
  stage.fit();
  drawOnce(renderer);
  const q = stage.backgroundPointAt(320, 240);
  assert.ok(q && inBox(q), JSON.stringify(q));
  // The eye, in the file's coordinates: above the box's floor
  const eye = stage.backgroundEye();
  assert.ok(eye && eye.y > 0, JSON.stringify(eye));
  const world = new THREE.Vector3(eye!.x, eye!.y, eye!.z).applyMatrix4(new THREE.Matrix4().fromArray([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 0, 0, 1]));
  assert.ok(world.distanceTo(stage.camera.position) < 1e-9);
  // Off the content: nothing
  assert.equal(stage.backgroundPointAt(2, 2), null);
});

test('on a 3D background with no frame yet, Shift-drag can turn the view under its floor; once it stands on the site it cannot', async () => {
  const three = fake3D();
  const { stage, canvas } = makeStage({ make3D: three.make });
  await stage.setBackground3D('splat', new Uint8Array([1]), 'room.spz');
  const fire = (type: string, e: Record<string, unknown>) => { for (const fn of canvas.listeners[type] ?? []) fn({ button: 0, clientX: 320, clientY: 240, preventDefault() {}, ...e }); };
  const turnDown = () => {
    fire('pointerdown', { shiftKey: true, clientY: 240 });
    fire('pointermove', { clientY: 240 - 600 }); // far up: the eye goes down
    fire('pointerup', {});
  };
  // Up is not known before its floor is decided (a 3DGS is often -Y up): the eye may go under it
  turnDown();
  const target = new THREE.Vector3();
  stage.camera.getWorldDirection(target);
  assert.ok(stage.camera.position.y < 0, `under: ${stage.camera.position.y}`);
  // With its frame, up is the site's: as everywhere else, the eye stays above the floor (at most a little under)
  stage.setBackgroundFrame([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  stage.fit();
  assert.ok(stage.camera.position.y > 0.5, `standing on the site, the eye looks down on it again: ${stage.camera.position.y}`);
  turnDown();
  assert.ok(stage.camera.position.y > -1, `above: ${stage.camera.position.y}`);
});

test('a 3DGS is first seen from inside its box (a room is looked round from within); a USD from outside', async () => {
  const room = () => {
    const group = new THREE.Group();
    return { group, ready: Promise.resolve(), pointAt: () => null, bounds: () => new THREE.Box3(new THREE.Vector3(-3, 0, -4), new THREE.Vector3(3, 2.6, 4)), dispose() { group.removeFromParent(); } };
  };
  const inside = (p: any) => p.x > -3 && p.x < 3 && p.y > 0 && p.y < 2.6 && p.z > -4 && p.z < 4;
  const { stage } = makeStage({ make3D: room });
  await stage.setBackground3D('splat', new Uint8Array([1]), 'room.spz');
  assert.ok(inside(stage.camera.position), `inside: ${stage.camera.position.toArray()}`);
  await stage.setBackground3D('usd', new Uint8Array([1]), 'room.usdz');
  assert.ok(!inside(stage.camera.position), `outside: ${stage.camera.position.toArray()}`);
});

// ---- collision with a USD background (2026-12-11) ----

/** A 3D background whose shapes answer `hit()`, counting how often they are tended and stood again. */
function shaped3D(hit: () => string | null, has: () => boolean = () => true) {
  const counts = { tend: 0, standAgain: 0 };
  const make = () => {
    const group = new THREE.Group();
    return {
      group, ready: Promise.resolve(), pointAt: () => null, bounds: () => new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 1, 1)),
      dispose() { group.removeFromParent(); },
      get shapes() { return has() ? { solidOf: () => hit(), tend: () => { counts.tend += 1; } } : undefined; },
      standAgain: () => { counts.standAgain += 1; },
    };
  };
  return { make, counts };
}

test('a USD background offers its meshes as shapes to hit, kind object; a 3DGS only once its collision mesh is there', async () => {
  let answer: string | null = null;
  let meshThere = true;
  const told: any[] = [];
  const three = shaped3D(() => answer, () => meshThere);
  const { stage, renderer } = makeStage({ make3D: three.make, onSolid: (name: string, kind: string | null, at: number) => told.push([name, kind, at]) });
  await stage.setScene({ site: 'local', devices: [arm()], names: { left: 'arm-1' } });
  const move = (x: number, at: number) => stage.applyState({ topic: 'ps/local/left/state', payload: { at, position: [x, 0, 0], yaw: 0 } });

  await stage.setBackground3D('usd', new Uint8Array([1]), 'aisle.usdz');
  answer = 'furniture'; // what solids.js answers for a USD's mesh, inside
  move(1, 1);
  assert.deepEqual(told, [['left', 'object', 1]], 'told to the hub as an object');
  answer = null;
  move(0, 2);
  assert.deepEqual(told.at(-1), ['left', null, 2]);
  // Tended a little every frame, and stood again with its frame (not built again)
  renderer.calls.loop.at(-1)();
  assert.ok(three.counts.tend >= 1);
  stage.setBackgroundFrame([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1]);
  assert.equal(three.counts.standAgain, 1);

  // A 3DGS: no shapes until its collision mesh is there (splat-collision.ts), then the same
  told.length = 0;
  meshThere = false;
  await stage.setBackground3D('splat', new Uint8Array([1]), 'room.spz');
  answer = 'furniture';
  move(1, 3);
  assert.deepEqual(told, [], 'a 3DGS alone is not asked (as with no background)');
  meshThere = true;
  move(1, 4);
  assert.deepEqual(told.at(-1), ['left', 'object', 4]);
});

test('the default maker (USD read when opened) hands on the USD\'s shapes and their new frame', async () => {
  const usda = `#usda 1.0
(
    metersPerUnit = 1
    upAxis = "Y"
)

def Mesh "Shelf"
{
    int[] faceVertexCounts = [4, 4, 4, 4, 4, 4]
    int[] faceVertexIndices = [0, 1, 3, 2, 4, 6, 7, 5, 0, 4, 5, 1, 2, 3, 7, 6, 0, 2, 6, 4, 1, 5, 7, 3]
    point3f[] points = [(2, 0, -1), (3, 0, -1), (2, 2, -1), (3, 2, -1), (2, 0, 1), (3, 0, 1), (2, 2, 1), (3, 2, 1)]
}
`;
  const told: any[] = [];
  // A robot with a size (the shapes are asked only about one)
  const { stage, renderer } = makeStage({
    fetchImpl: catalogFetch({ bundle: { ...armBundle(), dimensions: { lengthM: 0.6, widthM: 0.4, heightM: 0.5 } } as any }),
    onSolid: (name: string, kind: string | null, at: number) => told.push([name, kind, at]),
  });
  await stage.setScene({ site: 'local', devices: [arm()], names: { left: 'arm-1' } });
  assert.equal(await stage.setBackground3D('usd', new TextEncoder().encode(usda), 'shelf.usda'), true);
  for (let i = 0; i < 5; i++) renderer.calls.loop.at(-1)(); // tended a little a frame
  const move = (x: number, at: number) => stage.applyState({ topic: 'ps/local/left/state', payload: { at, position: [x, 0, 0], yaw: 0 } });
  move(0, 1);
  assert.deepEqual(told, []);
  // Its front going through the shelf's face at x 2 (a box wholly inside a closed shape touches no face)
  move(1.8, 2);
  assert.deepEqual(told.at(-1), ['left', 'object', 2]);
  // The shelf stood 10 m along +x by a frame: x 1.8 is clear of it, 11.8 goes into it
  stage.setBackgroundFrame([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1]);
  move(1.8, 3);
  assert.deepEqual(told.at(-1), ['left', null, 3]);
  move(11.8, 4);
  assert.deepEqual(told.at(-1), ['left', 'object', 4]);
});

test('床を表示: over a picture the floor\'s frame is drawn only when asked; on the empty stage always', async () => {
  const { stage } = makeStage();
  const floor = { corners: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, { x: 3, y: 0, z: 4 }, { x: 0, y: 0, z: 4 }], edgesM: [3, 4] as [number, number] };
  await stage.setScene(scene([], { floor }));
  const line = () => (stage as any).scene.getObjectByName('floor');
  assert.equal(line().visible, true);
  stage.setFloorShown(false);
  assert.equal(line().visible, true, 'the empty stage always shows its floor');
  stage.setBackground({ style: {} }, { width: 1280, height: 720 });
  assert.equal(line().visible, false);
  // Drawn again with the scene: still as asked
  await stage.setScene(scene([], { floor }));
  assert.equal(line().visible, false);
  stage.setFloorShown(true);
  assert.equal(line().visible, true);
  stage.dispose();
});

// 2026-12-13: the picked robot's menu has 「移動」 only for one that drives, by the hub's own rule
// (plugin/hand-drive.ts handSpecOf): a kind with driving figures, or none said (driven on assumed ones)
test('whether a robot drives is told by its bundle\'s locomotion; not before it is drawn, and not for a thing', async () => {
  const withLocomotion = (locomotion: unknown) => {
    const inner = catalogFetch() as (url: string) => Promise<any>;
    return async (url: string) => {
      const response = await inner(url);
      if (!String(url).endsWith('bundle.json')) return response;
      const bundle = await response.json();
      if (locomotion === undefined) delete bundle.locomotion; else bundle.locomotion = locomotion;
      return { ok: true, status: 200, json: async () => bundle } as any;
    };
  };
  for (const [locomotion, drives] of [['WheeledDifferential', true], ['Flying', true], ['QuadrupedLegged', true], ['Static', false], ['Teleport', false], [undefined, true], ['', true], [3, true]] as const) {
    const { stage } = makeStage({ fetchImpl: withLocomotion(locomotion) });
    assert.equal(stage.drives('arm-1'), null, 'not drawn yet');
    await stage.setScene(scene([arm(), { id: 'crate', type: 'item', parent: 'site', shape: { sizeM: [0.2, 0.2, 0.2] } }]));
    assert.equal(stage.drives('arm-1'), drives, String(locomotion));
    assert.equal(stage.drives('crate'), null);
    assert.equal(stage.drives('nobody'), null);
  }
});

// ---- 「比べる」: two see-through robots beside the scene's (2026-12-13) ----

const ghostMeshes = (stage: any, key: string) => {
  const meshes: any[] = [];
  stage.scene.getObjectByName(`ghost:${key}`)?.traverse((o: any) => { if (o.isMesh) meshes.push(o); });
  return meshes;
};

test('a ghost is a robot built from its bundle at a pose, see-through in one colour, posed by joints, and taken away', async () => {
  const { stage } = makeStage();
  const bundle = await stage.addGhost('a', { product: 'physical-sandbox/arm:1', pose: { xyz: [1, 2, 0.5], rpy: [0, 0, 0.7] }, colour: '#ff8a3d' });
  assert.deepEqual(bundle.joints.map((j: any) => j.name), armBundle().joints.map((j) => j.name), 'the robot\'s own bundle is handed back');
  const holder = stage.scene.getObjectByName('ghost:a');
  assert.equal(holder.parent.name, 'site');
  assert.deepEqual(holder.position.toArray(), [1, 2, 0.5]);
  assert.equal(holder.rotation.order, 'ZYX');
  close(holder.rotation.z, 0.7, 'yaw');
  assert.ok(holder.getObjectByName('lift'), 'lifted onto the floor as a device is');
  const meshes = ghostMeshes(stage, 'a');
  assert.ok(meshes.length > 0);
  for (const mesh of meshes) {
    assert.equal(mesh.material.color.getHexString(), 'ff8a3d');
    assert.equal(mesh.material.transparent, true);
    assert.ok(mesh.material.opacity > 0 && mesh.material.opacity < 1);
  }
  assert.deepEqual(holders(stage), [], 'not one of the scene\'s devices');

  stage.setGhostJoints('a', { shoulder: 0.5, gripper: 0.02, nobody: 1, elbow: NaN });
  close(stage.ghostJointOf('a', 'shoulder')!, 0.5, 'shoulder');
  close(stage.ghostJointOf('a', 'gripper')!, 0.02, 'gripper');
  assert.equal(stage.ghostJointOf('a', 'nobody'), undefined);

  stage.setGhostColour('a', '#3d8bff');
  assert.ok(ghostMeshes(stage, 'a').every((m) => m.material.color.getHexString() === '3d8bff'));
  stage.setGhostColour('a', 'blue');
  assert.ok(ghostMeshes(stage, 'a').every((m) => m.material.color.getHexString() === '3d8bff'), 'a colour that is not one is not taken');

  stage.removeGhost('a');
  assert.equal(stage.scene.getObjectByName('ghost:a'), undefined);
  stage.removeGhost('a');
  stage.setGhostJoints('a', { shoulder: 1 });
  stage.setGhostColour('a', '#000000');
  assert.equal(stage.ghostJointOf('a', 'shoulder'), undefined);
});

test('a ghost\'s bundle is the stage\'s own when it holds that product (a version apart is the same), else fetched as a device\'s is', async () => {
  const calls: string[] = [];
  const resolved: string[] = [];
  const { stage } = makeStage({ fetchImpl: catalogFetch({ calls } as any), resolveBundle: async (product: string) => { resolved.push(product); return armResolve(); } });
  const bundles = () => calls.filter((url) => url.endsWith('bundle.json')).length;
  await stage.addGhost('alone', { product: 'physical-sandbox/arm', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] }, colour: '#ff8a3d' });
  assert.equal(bundles(), 1, 'fetched: the stage holds no such robot');
  assert.deepEqual(resolved, ['physical-sandbox/arm']);

  await stage.setScene(scene([arm()]));
  assert.equal(bundles(), 2);
  const own = stage.scene.getObjectByName('device:arm-1');
  const ownMaterials: any[] = [];
  own.traverse((o: any) => { if (o.isMesh) ownMaterials.push(o.material); });
  const bundle = await stage.addGhost('a', { product: 'physical-sandbox/arm', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] }, colour: '#ff8a3d' });
  assert.equal(bundles(), 2, 'not fetched again');
  assert.equal(resolved.at(-1), 'physical-sandbox/arm:1', 'its files are the standing robot\'s');
  assert.equal(bundle.rootLink, 'base');
  // the scene's robot keeps its own look and its own joints
  stage.setGhostJoints('a', { shoulder: 0.9 });
  close(stage.jointOf('arm-1', 'shoulder')!, 0, 'the device\'s shoulder');
  const after: any[] = [];
  own.traverse((o: any) => { if (o.isMesh) after.push(o.material); });
  assert.deepEqual(after, ownMaterials);
  assert.ok(after.every((m) => !ghostMeshes(stage, 'a').some((g) => g.material === m)));
});

test('a ghost asked for again under its key takes the place of the one before; one that cannot be had leaves nothing', async () => {
  const { stage } = makeStage({ resolveBundle: async (product: string) => { if (product === 'gone/robot:1') throw new Error('no such robot'); return armResolve(); } });
  const pose = { xyz: [0, 0, 0] as [number, number, number], rpy: [0, 0, 0] as [number, number, number] };
  await stage.addGhost('a', { product: 'physical-sandbox/arm:1', pose, colour: '#ff8a3d' });
  await stage.addGhost('a', { product: 'physical-sandbox/arm:1', pose: { ...pose, xyz: [3, 0, 0] }, colour: '#ff8a3d' });
  const found: any[] = [];
  stage.scene.traverse((o: any) => { if (o.name === 'ghost:a') found.push(o); });
  assert.equal(found.length, 1);
  assert.equal(found[0].position.x, 3);
  await assert.rejects(stage.addGhost('b', { product: 'gone/robot:1', pose, colour: '#3d8bff' }), /no such robot/);
  assert.equal(stage.scene.getObjectByName('ghost:b'), undefined);
  assert.deepEqual(stage.missing(), [], 'a ghost is not a device that is missing');
});

test('a ghost taken away while it is being built is not drawn', async () => {
  let release!: () => void;
  const gate = new Promise<void>((done) => { release = done; });
  const { stage } = makeStage({ resolveBundle: async () => { await gate; return armResolve(); } });
  const building = stage.addGhost('a', { product: 'physical-sandbox/arm:1', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] }, colour: '#ff8a3d' });
  stage.removeGhost('a');
  release();
  await building;
  assert.equal(ghostMeshes(stage, 'a').length, 0);
  assert.equal(stage.scene.getObjectByName('ghost:a'), undefined);
});

test('a device can be hidden and shown again: hidden it is not drawn and not found by a click, also after the scene comes again', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm({ pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } })]));
  stage.layout();
  const feet = stage.pagePointOf([0, 0])!;
  stage.setHidden('arm-1');
  assert.equal(stage.scene.getObjectByName('device:arm-1').visible, false);
  assert.equal(stage.robotAt(feet.x, feet.y), null);
  // built again (its look changed): still hidden
  await stage.setScene(scene([arm({ pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] }, render: { tint: 1 } })]));
  assert.equal(stage.scene.getObjectByName('device:arm-1').visible, false);
  stage.setHidden(null);
  assert.equal(stage.scene.getObjectByName('device:arm-1').visible, true);
  assert.equal(stage.robotAt(feet.x, feet.y), 'arm-1');
  stage.setHidden('nobody');
  assert.equal(stage.scene.getObjectByName('device:arm-1').visible, true);
});

test('the stage says which robot is picked', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm()]));
  assert.equal(stage.picked(), null);
  stage.setPicked('arm-1');
  assert.equal(stage.picked(), 'arm-1');
  stage.setPicked(null);
  assert.equal(stage.picked(), null);
});

// ---- a placed robot's own colour (2e, 2026-12-14): render.colorHex, as an item's box has it ----

test('a robot with render.colorHex is drawn in that one opaque colour; another colour repaints it in place; none gives its own materials back', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm()]));
  const holder = stage.scene.getObjectByName('device:arm-1');
  const own = bodyMaterials(stage, 'arm-1');
  assert.ok(own.length > 1);

  await stage.setScene(scene([arm({ render: { colorHex: '#2fbf71' } })]));
  assert.equal(stage.scene.getObjectByName('device:arm-1'), holder, 'not built again for a colour');
  const painted = bodyMaterials(stage, 'arm-1');
  assert.ok(painted.every((m) => m.color.getHexString() === '2fbf71' && m.opacity === 1 && !m.transparent), 'one opaque colour');
  assert.ok(painted.every((m) => !own.includes(m)), 'its own materials are not changed in place');
  assert.ok(own.every((m) => m.color.getHexString() !== '2fbf71'));

  await stage.setScene(scene([arm({ render: { colorHex: '#E5484D' } })]));
  assert.ok(bodyMaterials(stage, 'arm-1').every((m) => m.color.getHexString() === 'e5484d'), 'repainted');
  let disposed = 0;
  const paint = bodyMaterials(stage, 'arm-1')[0];
  const dispose = paint.dispose.bind(paint);
  paint.dispose = () => { disposed += 1; dispose(); };

  await stage.setScene(scene([arm()]));
  same(bodyMaterials(stage, 'arm-1'), own, 'its own materials back, the very same');
  assert.equal(disposed, 1, 'the colour\'s material is let go');
  assert.equal(stage.scene.getObjectByName('device:arm-1'), holder);

  // a colour that is not one is not drawn
  await stage.setScene(scene([arm({ render: { colorHex: 'green' } })]));
  same(bodyMaterials(stage, 'arm-1'), own, 'not a colour: as it is');
});

test('a coloured robot built later is drawn in its colour; a hit reddens it and gives its colour back; carried it is see-through and then coloured again', async () => {
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  const { stage } = makeStage({ resolveBundle: async () => { await held; return armResolve(); } });
  const built = stage.setScene(scene([arm({ render: { colorHex: '#a25ddc' } })]));
  release();
  await built;
  const coloured = () => bodyMaterials(stage, 'arm-1').every((m) => m.color.getHexString() === 'a25ddc' && m.opacity === 1);
  assert.ok(coloured(), 'coloured once built');

  stage.setCollision({ hit: ['arm-1'], stopped: [] });
  assert.ok(bodyMaterials(stage, 'arm-1').every(isRed));
  // the colour changed while it is red: red still, then the new colour
  await stage.setScene(scene([arm({ render: { colorHex: '#17b8be' } })]));
  assert.ok(bodyMaterials(stage, 'arm-1').every(isRed), 'red while it is marked');
  stage.setCollision({ hit: [], stopped: [] });
  assert.ok(bodyMaterials(stage, 'arm-1').every((m) => m.color.getHexString() === '17b8be'), 'the new colour after the hit');

  stage.carry('arm-1', [1, 1]);
  assert.ok(bodyMaterials(stage, 'arm-1').every((m) => m.opacity === 0.45 && m.color.getHexString() === '17b8be'), 'see-through in its colour');
  stage.carry('arm-1', null);
  assert.ok(bodyMaterials(stage, 'arm-1').every((m) => m.opacity === 1 && m.color.getHexString() === '17b8be'), 'coloured again');
});

test('a coloured robot hidden under the ghosts keeps its colour; the ghosts keep theirs', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([arm({ render: { colorHex: '#f2c037' } })]));
  stage.setHidden('arm-1');
  await stage.addGhost('a', { product: 'physical-sandbox/arm:1', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] }, colour: '#ff8a3d' });
  await stage.addGhost('b', { product: 'physical-sandbox/arm:1', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] }, colour: '#3d8bff' });
  assert.ok(ghostMeshes(stage, 'a').every((m) => m.material.color.getHexString() === 'ff8a3d' && m.material.transparent));
  assert.ok(ghostMeshes(stage, 'b').every((m) => m.material.color.getHexString() === '3d8bff'));
  // the scene comes again meanwhile (a state, a save): nothing of the colour is lost
  await stage.setScene(scene([arm({ render: { colorHex: '#f2c037' } })]));
  stage.removeGhost('a');
  stage.removeGhost('b');
  stage.setHidden(null);
  assert.equal(stage.scene.getObjectByName('device:arm-1').visible, true);
  assert.ok(bodyMaterials(stage, 'arm-1').every((m) => m.color.getHexString() === 'f2c037'));
});

// ---- 色なし・色あり・好きな色 (2026-12-14, design §14): the product's colours from its bundle ----

/** The arm with product colours: the base yellow, link1 a see-through black, the finger with none. */
function colouredBundle() {
  const bundle: any = armBundle();
  bundle.links.base.visuals[0].colorHex = '#ffd400';
  Object.assign(bundle.links.link1.visuals[0], { colorHex: '#1a1a1a', opacity: 0.5 });
  return bundle;
}
/** The materials of the base, link1 and finger meshes, in that order. */
const partMaterials = (stage: any, id: string) => ['base', 'link1', 'finger'].map((link) => {
  const group = stage.scene.getObjectByName(`device:${id}`).getObjectByName(link);
  return group.children.find((c: any) => c.isMesh).material;
});
const PLAIN_HEX = 'c6cad0';

test('a robot is drawn in its product colours with no render or kind product, all plain with kind plain, and in one colour with colorHex; none of it builds it again', async () => {
  const { stage } = makeStage({ fetchImpl: catalogFetch({ bundle: colouredBundle() }) });
  await stage.setScene(scene([arm()]));
  const holder = stage.scene.getObjectByName('device:arm-1');
  const productLook = () => {
    const [base, link1, finger] = partMaterials(stage, 'arm-1');
    return base.color.getHexString() === 'ffd400' && base.opacity === 1 && !base.transparent
      && link1.color.getHexString() === '1a1a1a' && link1.opacity === 0.5 && link1.transparent
      && finger.color.getHexString() === PLAIN_HEX && !finger.map;
  };
  assert.ok(productLook(), 'no render: the product colours (色あり)');
  assert.equal(stage.hasProductLook('arm-1'), true);

  await stage.setScene(scene([arm({ render: { kind: 'plain' } })]));
  assert.equal(stage.scene.getObjectByName('device:arm-1'), holder, 'not built again');
  const plain = partMaterials(stage, 'arm-1');
  assert.ok(plain.every((m) => m.color.getHexString() === PLAIN_HEX && m.opacity === 1 && !m.transparent && !m.map), '色なし: all plain');
  let disposed = 0;
  const dispose = plain[0].dispose.bind(plain[0]);
  plain[0].dispose = () => { disposed += 1; dispose(); };

  await stage.setScene(scene([arm({ render: { kind: 'product' } })]));
  assert.equal(stage.scene.getObjectByName('device:arm-1'), holder);
  assert.ok(productLook(), 'kind product: the product colours');
  assert.equal(disposed, 1, 'the plain material made for it is let go');

  await stage.setScene(scene([arm({ render: { colorHex: '#3d8bff' } })]));
  assert.ok(partMaterials(stage, 'arm-1').every((m) => m.color.getHexString() === '3d8bff' && m.opacity === 1 && !m.transparent), '好きな色: one opaque colour');
  await stage.setScene(scene([arm()]));
  assert.ok(productLook(), 'back to the product colours');
  assert.equal(stage.scene.getObjectByName('device:arm-1'), holder);

  // the materials made for this robot are let go with it
  const made = partMaterials(stage, 'arm-1').slice(0, 2);
  let gone = 0;
  for (const m of made) { const was = m.dispose.bind(m); m.dispose = () => { gone += 1; was(); }; }
  await stage.setScene(scene([]));
  assert.ok(gone >= 2, 'removed: its colours\' materials are let go');
});

test('a robot without colours in its bundle cannot show product colours (hasProductLook false), and is drawn plain either way; one not drawn is not known', async () => {
  const { stage } = makeStage();
  assert.equal(stage.hasProductLook('arm-1'), null);
  await stage.setScene(scene([arm()]));
  assert.equal(stage.hasProductLook('arm-1'), false);
  assert.ok(bodyMaterials(stage, 'arm-1').every((m) => m.color.getHexString() === PLAIN_HEX));
  await stage.setScene(scene([arm({ render: { kind: 'plain' } })]));
  assert.ok(bodyMaterials(stage, 'arm-1').every((m) => m.color.getHexString() === PLAIN_HEX));
});

test('a textured robot shows its texture with product colours and none when plain; the texture is never let go by a change of look', async () => {
  const loader = THREE.TextureLoader.prototype as any;
  const loadAsync = loader.loadAsync;
  const texture = new THREE.Texture();
  let textureDisposed = 0;
  texture.dispose = () => { textureDisposed += 1; };
  loader.loadAsync = async () => texture;
  try {
    const bundle: any = armBundle();
    bundle.links.base.visuals[0].texture = 'meshes/skin.png';
    // a part with both a texture and a colour shows its texture, as PS.com's robot-build.js draws it
    bundle.links.base.visuals[0].colorHex = '#123456';
    const { stage } = makeStage({ fetchImpl: catalogFetch({ bundle }) });
    await stage.setScene(scene([arm()]));
    assert.equal(stage.hasProductLook('arm-1'), true, 'a texture is product colours');
    const own = partMaterials(stage, 'arm-1');
    assert.equal(own[0].map, texture, '色あり: the texture');

    await stage.setScene(scene([arm({ render: { kind: 'plain' } })]));
    assert.ok(partMaterials(stage, 'arm-1').every((m) => !m.map && m.color.getHexString() === PLAIN_HEX), '色なし: no texture');
    await stage.setScene(scene([arm({ render: { colorHex: '#2fbf71' } })]));
    assert.ok(partMaterials(stage, 'arm-1').every((m) => !m.map));
    await stage.setScene(scene([arm()]));
    same(partMaterials(stage, 'arm-1'), own, 'its own materials back, the texture with them');
    assert.equal(textureDisposed, 0, 'the texture is not let go by a change of look');
  } finally {
    loader.loadAsync = loadAsync;
  }
});

test('a robot in product colours is reddened by a hit and given its colours back; carried, each part is see-through and then as before', async () => {
  const { stage } = makeStage({ fetchImpl: catalogFetch({ bundle: colouredBundle() }) });
  await stage.setScene(scene([arm()]));
  const before = partMaterials(stage, 'arm-1');
  stage.setCollision({ hit: ['arm-1'], stopped: [] });
  assert.ok(bodyMaterials(stage, 'arm-1').every(isRed));
  // the look changed while it is red: red still, then plain
  await stage.setScene(scene([arm({ render: { kind: 'plain' } })]));
  assert.ok(bodyMaterials(stage, 'arm-1').every(isRed), 'red while it is marked');
  stage.setCollision({ hit: [], stopped: [] });
  assert.ok(partMaterials(stage, 'arm-1').every((m) => m.color.getHexString() === PLAIN_HEX), 'plain after the hit');
  await stage.setScene(scene([arm()]));
  stage.setCollision({ hit: ['arm-1'], stopped: [] });
  stage.setCollision({ hit: [], stopped: [] });
  const back = partMaterials(stage, 'arm-1');
  assert.deepEqual(back.map((m) => m.color.getHexString()), before.map((m) => m.color.getHexString()), 'its colours back after the hit');

  stage.carry('arm-1', [1, 1]);
  const carried = partMaterials(stage, 'arm-1');
  assert.ok(carried.every((m) => m.transparent && m.opacity <= 0.45), 'carried: every part see-through');
  assert.deepEqual(carried.map((m) => m.color.getHexString()), ['ffd400', '1a1a1a', PLAIN_HEX], 'in its own colours');
  stage.carry('arm-1', null);
  same(partMaterials(stage, 'arm-1'), back, 'put down: as before');
});

test('the ghosts of a robot with product colours keep their one colour each', async () => {
  const { stage } = makeStage({ fetchImpl: catalogFetch({ bundle: colouredBundle() }) });
  await stage.setScene(scene([arm()]));
  await stage.addGhost('a', { product: 'physical-sandbox/arm:1', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] }, colour: '#ff8a3d' });
  assert.ok(ghostMeshes(stage, 'a').every((m) => m.material.color.getHexString() === 'ff8a3d' && m.material.transparent));
  await stage.setScene(scene([arm({ render: { kind: 'plain' } })]));
  assert.ok(ghostMeshes(stage, 'a').every((m) => m.material.color.getHexString() === 'ff8a3d'));
});

// 2026-12-14 (the owner): dragging the background near a robot took hold of it. Only its own shape
// answers now — not the cylinder round it, which reached well past its body
test('a press beside a thing, inside the old pick cylinder but off its shape, finds nothing', async () => {
  const { stage } = makeStage();
  await stage.setScene(scene([{ id: 'crate', type: 'item', parent: 'site', shape: { sizeM: [0.4, 0.3, 0.2] }, render: { colorHex: '#ff0000' }, pose: { xyz: [0, 1, 0.1], rpy: [0, 0, 0] } }]));
  stage.layout();
  const on = stage.pagePointOf([0, 1])!;
  assert.equal(stage.robotAt(on.x, on.y), 'crate');
  // 0.18 m in front of its middle: inside the 0.2 m cylinder of before, on the floor before its side
  const beside = stage.pagePointOf([0, 0.82])!;
  assert.equal(stage.robotAt(beside.x, beside.y), null);
});
