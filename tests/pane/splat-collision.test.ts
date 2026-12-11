// A 3DGS's collision mesh (src/pscom/bg3d/splat-collision.js, from PS.com): splat-transform's .collision.glb, read back
// into the 3DGS file's own coordinates, checked against its splats, and used as a USD's meshes are.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { createSplatCollision } from '../../src/pscom/bg3d/splat-collision.js';
import * as robotBuild from '../../src/pscom/robot-build.js';
import { createPaneStage } from '../../src/pane/stage.js';
import { tableCollisionGlb } from '../helpers/glb.js';

// splat-transform 3.13.1 made this from a 3DGS whose splats fill x 0.5..1.0, y -1.0..-0.6, z 0.2..0.6
const LOPSIDED = new Uint8Array(readFileSync(join(import.meta.dirname, '..', 'fixtures', 'lopsided.collision.glb')));
const LOPSIDED_SPLATS = new THREE.Box3(new THREE.Vector3(0.5, -1, 0.2), new THREE.Vector3(1, -0.6, 0.6));
const r2 = (v: number) => Math.round(v * 100) / 100 + 0;

test('splat-transform\'s mesh is turned back into the 3DGS file\'s coordinates (180° about Z)', async () => {
  const group = new THREE.Group();
  const collision = createSplatCollision(group, () => LOPSIDED_SPLATS);
  const got = await collision.use(LOPSIDED);
  assert.ok(got.triangles > 0);
  group.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(group);
  assert.deepEqual([box.min.toArray().map(r2), box.max.toArray().map(r2)], [[0.45, -1.05, 0.15], [1.05, -0.55, 0.65]]);
  // Not drawn, but met by rays
  group.traverse((o: any) => { if (o.isMesh) assert.equal(o.visible, false); });
  assert.ok(collision.shapes, 'shapes to hit once it is there');
});

test('a mesh that does not stand among the 3DGS\'s splats is refused, and nothing is kept', async () => {
  const group = new THREE.Group();
  const elsewhere = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(0, 0, 0));
  const collision = createSplatCollision(group, () => elsewhere);
  await assert.rejects(collision.use(LOPSIDED), /mismatch/);
  assert.equal(group.children.length, 0);
  assert.equal(collision.shapes, undefined);
  assert.equal(collision.surfaceAt, undefined);
});

test('what is not a binary glTF is refused', async () => {
  const collision = createSplatCollision(new THREE.Group(), () => LOPSIDED_SPLATS);
  await assert.rejects(collision.use(new TextEncoder().encode('not a glb at all')), /not-glb/);
});

test('a table\'s top is a surface at its height once the mesh is there; a second mesh replaces the first', async () => {
  const group = new THREE.Group();
  const splats = new THREE.Box3(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 1, 5));
  const collision = createSplatCollision(group, () => splats);
  await collision.use(tableCollisionGlb());
  group.updateWorldMatrix(true, true);
  const ray = new THREE.Raycaster(new THREE.Vector3(0.2, 3, 0.3), new THREE.Vector3(0, -1, 0));
  const top = collision.surfaceAt!(ray, 0.3);
  assert.ok(top?.level);
  assert.equal(r2(top!.point.y), 0.74);
  assert.equal(top!.fits, true);
  const floor = collision.surfaceAt!(new THREE.Raycaster(new THREE.Vector3(3, 3, 3), new THREE.Vector3(0, -1, 0)), 0.3);
  assert.equal(r2(floor!.point.y), 0);
  await collision.use(tableCollisionGlb());
  let meshes = 0;
  group.traverse((o: any) => { if (o.isMesh) meshes += 1; });
  assert.equal(meshes, 1);
  collision.dispose();
  assert.equal(group.children.length, 0);
});

function fakeRenderer() {
  const calls = { loop: [] as any[] };
  return { calls, setPixelRatio() {}, getPixelRatio: () => 1, setSize() {}, setViewport() {}, setAnimationLoop(fn: any) { calls.loop.push(fn); }, render() {}, dispose() {} };
}
const fakeCanvas = () => ({ clientWidth: 640, clientHeight: 480, getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }), addEventListener() {}, removeEventListener() {} });

/** A stage whose 3DGS is a table's splats (no Spark: their box only) taking a collision mesh. */
function splatStage() {
  const renderer = fakeRenderer();
  const splats = new THREE.Box3(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 1, 5));
  const make3D = () => {
    const group = new THREE.Group();
    const collision = createSplatCollision(group, () => splats);
    return {
      group, ready: Promise.resolve(), pointAt: () => null, bounds: () => splats,
      get shapes() { return collision.shapes; },
      get surfaceAt() { return collision.surfaceAt; },
      standAgain: () => collision.standAgain(),
      useCollision: (bytes: Uint8Array) => collision.use(bytes),
      dispose() { collision.dispose(); group.removeFromParent(); },
    };
  };
  const stage = createPaneStage(fakeCanvas() as any, {
    resolveBundle: async () => { throw new Error('no robots here'); },
    robotBuild: robotBuild as any,
    renderer: () => renderer as any,
    now: () => 0,
    make3D: make3D as any,
  });
  return { stage, renderer };
}

test('on the stage, a 3DGS places on the floor until its collision mesh is there, then on the table top', async () => {
  const { stage, renderer } = splatStage();
  assert.equal(await stage.setBackgroundCollision(tableCollisionGlb()), null, 'no 3DGS: nothing taken');
  await stage.setBackground3D('splat', new Uint8Array([1]), 'table.spz');
  renderer.calls.loop.at(-1)();
  assert.equal(stage.surfaceAt(320, 240, 0.3), null, 'a 3DGS alone: the floor, as before');
  assert.deepEqual(await stage.setBackgroundCollision(tableCollisionGlb()), { triangles: 12 });
  const top = stage.surfaceAt(320, 240, 0.3);
  assert.ok(top?.level, JSON.stringify(top));
  assert.equal(r2(top!.xyz![2]), 0.74, 'ROS z: the table top');
  assert.equal(await stage.setBackgroundCollision(new TextEncoder().encode('no')), 'not-glb');
  assert.equal(r2(stage.surfaceAt(320, 240, 0.3)!.xyz![2]), 0.74, 'the mesh taken before stays');
  stage.dispose();
});

test('a robot driving into the table of a 3DGS hits it through its collision mesh', async () => {
  const group = new THREE.Group();
  const collision = createSplatCollision(group, () => new THREE.Box3(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 1, 5)));
  await collision.use(tableCollisionGlb());
  for (let i = 0; i < 20; i++) collision.shapes!.tend(1000);
  const size = { lengthM: 0.6, widthM: 0.4, heightM: 0.5 };
  const at = (x: number) => ({ at: new THREE.Vector3(x, 0, 0), forward: new THREE.Vector3(1, 0, 0) });
  assert.equal(collision.shapes!.solidOf(size, at(-3)), null, 'on the floor, clear of the table (the floor is no hit)');
  assert.equal(collision.shapes!.solidOf(size, at(-1.1)), 'furniture', 'its front edge in the table');
});

test('given its splats, a 3DGS\'s table top is put at the splats\' height, not the fatter mesh\'s; stood again with its frame', async () => {
  // The mesh made 7.5 cm fat, as splat-transform's is: its top at 0.775 over splats at 0.70
  const fat = tableCollisionGlb(0.775);
  const centres: number[] = [];
  for (let x = -0.9; x <= 0.9; x += 0.03) for (let z = -0.9; z <= 0.9; z += 0.03) centres.push(x, 0.70, z);
  const outer = new THREE.Group();
  const group = new THREE.Group();
  outer.add(group);
  const collision = createSplatCollision(group, () => new THREE.Box3(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 1, 5)), (() => new Float32Array(centres)) as any);
  await collision.use(fat);
  outer.updateWorldMatrix(true, true);
  const down = (x: number, z: number) => new THREE.Raycaster(new THREE.Vector3(x, 3, z), new THREE.Vector3(0, -1, 0));
  assert.equal(r2(collision.surfaceAt!(down(0.2, 0.3), 0.3)!.point.y), 0.7);
  // The floor has no splats here: the mesh's height stays
  assert.equal(r2(collision.surfaceAt!(down(3, 3), 0.3)!.point.y), 0);
  // Its frame lifts it 1 m: the splats go with it
  outer.position.y = 1;
  outer.updateWorldMatrix(true, true);
  collision.standAgain();
  assert.equal(r2(collision.surfaceAt!(down(0.2, 0.3), 0.3)!.point.y), 1.7);
});

test('a fat floor of the mesh is no hit: the box is checked from the mesh\'s surface under the robot, the table\'s side still is', async () => {
  // A mesh as splat-transform makes one, its floor 0.3 m above the splats' (a fat voxel floor stood
  // up larger by its frame, say), its table top at 1.04: the robot's own lift (0.15) is not enough
  const group = new THREE.Group();
  const collision = createSplatCollision(group, () => new THREE.Box3(new THREE.Vector3(-5, 0, -5), new THREE.Vector3(5, 1, 5)));
  await collision.use(tableCollisionGlb(1.04, 0.3));
  group.updateWorldMatrix(true, true);
  for (let i = 0; i < 20; i++) collision.shapes!.tend(1000);
  const size = { lengthM: 0.6, widthM: 0.4, heightM: 0.5 };
  const at = (x: number, y = 0) => ({ at: new THREE.Vector3(x, y, 0), forward: new THREE.Vector3(1, 0, 0) });
  assert.equal(collision.shapes!.solidOf(size, at(-3)), null, 'on the floor, clear of the table');
  assert.equal(collision.shapes!.solidOf(size, at(-1.1)), 'furniture', 'its front edge in the table');
  assert.equal(collision.shapes!.solidOf(size, at(0.2, 0.74)), null, 'on the table top (the splats\' height), under the mesh\'s fat top');
});
