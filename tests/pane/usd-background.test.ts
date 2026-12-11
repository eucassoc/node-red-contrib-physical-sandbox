// A USD background (src/pscom/bg3d/usd-background.js, from PS.com) read by three r187's USDLoader, in Node.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as robotBuild from '../../src/pscom/robot-build.js';
import { createPaneStage } from '../../src/pane/stage.js';
import { createUsdBackground } from '../../src/pscom/bg3d/usd-background.js';

// A box 100 × 100 × 200 units (centimetres: metersPerUnit 0.01), standing on z = 0 with Z up
const BOX = `#usda 1.0
(
    metersPerUnit = 0.01
    upAxis = "Z"
)

def Xform "World"
{
    def Mesh "Box"
    {
        int[] faceVertexCounts = [4, 4, 4, 4, 4, 4]
        int[] faceVertexIndices = [0, 1, 3, 2, 4, 6, 7, 5, 0, 4, 5, 1, 2, 3, 7, 6, 0, 2, 6, 4, 1, 5, 7, 3]
        point3f[] points = [(-50, -50, 0), (50, -50, 0), (-50, 50, 0), (50, 50, 0), (-50, -50, 200), (50, -50, 200), (-50, 50, 200), (50, 50, 200)]
    }
}
`;
const bytes = new TextEncoder().encode(BOX);
const round = (v: any) => v.toArray().map((n: number) => Math.round(n * 1e6) / 1e6 + 0);

test('metersPerUnit 0.01 and upAxis Z give a box of the right size standing on +Y', async () => {
  const made = createUsdBackground({ renderer: {}, scene: new THREE.Scene(), bytes, fileName: 'box.usda' } as any);
  await made.ready;
  const box = made.bounds();
  assert.deepEqual(round(box.getSize(new THREE.Vector3())), [1, 2, 1]);
  assert.equal(Math.round(box.min.y * 1e6) / 1e6 + 0, 0, 'standing on the floor');
  made.dispose();
  assert.equal(made.group.parent, null);
});

test('a .usdc with an inlined double3 scale is read mended', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const usdc = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'usdc-inlined-double3.usdc'));
  const made = createUsdBackground({ renderer: {}, scene: new THREE.Scene(), bytes: new Uint8Array(usdc), fileName: 'tri.usdc' } as any);
  await made.ready;
  assert.ok(made.bounds().getSize(new THREE.Vector3()).length() < 10, 'not 65793 times too large');
});

function fakeRenderer() {
  const calls = { loop: [] as any[] };
  return { calls, setPixelRatio() {}, getPixelRatio: () => 1, setSize() {}, setViewport() {}, setAnimationLoop(fn: any) { calls.loop.push(fn); }, render() {}, dispose() {} };
}
const fakeCanvas = () => ({ clientWidth: 640, clientHeight: 480, getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }), addEventListener() {}, removeEventListener() {} });

test('a frame moves it onto the site, and a point on the box is read in the file\'s own coordinates', async () => {
  const renderer = fakeRenderer();
  const stage = createPaneStage(fakeCanvas(), {
    resolveBundle: async () => { throw new Error('no robots here'); },
    robotBuild: robotBuild as any,
    renderer: () => renderer,
    now: () => 0,
    make3D: (_kind, args) => createUsdBackground(args),
  });
  assert.equal(await stage.setBackground3D('usd', bytes, 'box.usda'), true);
  // file → site: moved 3 m along +x
  stage.setBackgroundFrame([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 1]);
  let content: any = null;
  stage.scene.traverse((o: any) => { if (o.name === 'background-3d') content = o; });
  content.updateMatrixWorld(true);
  const world = new THREE.Box3().setFromObject(content);
  assert.deepEqual(round(world.min), [2.5, 0, -0.5]);
  assert.deepEqual(round(world.max), [3.5, 2, 0.5]);
  stage.fit();
  renderer.calls.loop.at(-1)();
  const p = stage.backgroundPointAt(320, 240);
  assert.ok(p, 'the middle of the view meets the box');
  assert.ok(p!.x >= -0.5 - 1e-6 && p!.x <= 0.5 + 1e-6 && p!.y >= -1e-6 && p!.y <= 2 + 1e-6, `in the file's coordinates: ${JSON.stringify(p)}`);
  stage.dispose();
});

test('a robot\'s box going into a thing of the USD is a hit; standing on its floor is not', async () => {
  const layer = `#usda 1.0
(
    metersPerUnit = 1
    upAxis = "Y"
)

def Xform "World"
{
    def Mesh "Floor"
    {
        int[] faceVertexCounts = [4]
        int[] faceVertexIndices = [0, 3, 2, 1]
        point3f[] points = [(-10, 0, -10), (10, 0, -10), (10, 0, 10), (-10, 0, 10)]
    }
    def Mesh "Shelf"
    {
        int[] faceVertexCounts = [4, 4, 4, 4, 4, 4]
        int[] faceVertexIndices = [0, 1, 3, 2, 4, 6, 7, 5, 0, 4, 5, 1, 2, 3, 7, 6, 0, 2, 6, 4, 1, 5, 7, 3]
        point3f[] points = [(2, 0, -1), (3, 0, -1), (2, 2, -1), (3, 2, -1), (2, 0, 1), (3, 0, 1), (2, 2, 1), (3, 2, 1)]
    }
}
`;
  const made = createUsdBackground({ renderer: {}, scene: new THREE.Scene(), bytes: new TextEncoder().encode(layer), fileName: 'aisle.usda' } as any);
  const holder = new THREE.Group();
  holder.add(made.group);
  await made.ready;
  for (let i = 0; i < 20; i++) made.shapes!.tend(1000);
  const size = { lengthM: 0.8, widthM: 0.6, heightM: 0.4 };
  const at = (x: number) => ({ at: new THREE.Vector3(x, 0, 0), forward: new THREE.Vector3(1, 0, 0) });
  assert.equal(made.shapes!.solidOf(size, at(0)), null, 'on the floor, clear of the shelf');
  assert.equal(made.shapes!.solidOf(size, at(1.8)), 'furniture', 'its front edge in the shelf');
  // Stood 5 m along +x by its frame: the shelf goes with it
  holder.matrixAutoUpdate = false;
  holder.matrix.makeTranslation(5, 0, 0);
  holder.updateMatrixWorld(true);
  made.standAgain!();
  assert.equal(made.shapes!.solidOf(size, at(1.8)), null);
  assert.equal(made.shapes!.solidOf(size, at(6.8)), 'furniture');
  made.dispose();
});

// ---- the surface under the pointer (2026-12-11) ----

// A floor 10 m square and a table 2 m square, its top 0.74 m up (no legs: its sides down to the floor)
const TABLE = `#usda 1.0
(
    metersPerUnit = 1
    upAxis = "Y"
)

def Xform "World"
{
    def Mesh "Floor"
    {
        int[] faceVertexCounts = [4]
        int[] faceVertexIndices = [0, 3, 2, 1]
        point3f[] points = [(-5, 0, -5), (5, 0, -5), (5, 0, 5), (-5, 0, 5)]
    }
    def Mesh "Table"
    {
        int[] faceVertexCounts = [4, 4, 4, 4, 4]
        int[] faceVertexIndices = [4, 5, 6, 7, 0, 1, 5, 4, 1, 2, 6, 5, 2, 3, 7, 6, 3, 0, 4, 7]
        point3f[] points = [(-1, 0, 1), (1, 0, 1), (1, 0, -1), (-1, 0, -1), (-1, 0.74, 1), (1, 0.74, 1), (1, 0.74, -1), (-1, 0.74, -1)]
    }
}
`;

function tableStage() {
  const renderer = fakeRenderer();
  const stage = createPaneStage(fakeCanvas(), {
    resolveBundle: async () => { throw new Error('no robots here'); },
    robotBuild: robotBuild as any,
    renderer: () => renderer,
    now: () => 0,
    make3D: (_kind, args) => createUsdBackground(args),
  });
  return { stage, renderer };
}
const highlight = (stage: any) => stage.scene.getObjectByName('surface-highlight');

test('the surface under the pointer is drawn and its height given; a table top and the floor are told apart', async () => {
  const { stage, renderer } = tableStage();
  await stage.setBackground3D('usd', new TextEncoder().encode(TABLE), 'table.usda');
  renderer.calls.loop.at(-1)();
  // The view looks at the middle of the table from above
  const top = stage.surfaceAt(320, 240, 0.3);
  assert.ok(top && top.level, JSON.stringify(top));
  assert.equal(Math.round(top!.xyz![2] * 1000) / 1000, 0.74, 'ROS z: the table top');
  assert.equal(top!.fits, true);
  assert.ok(highlight(stage)?.visible, 'drawn');
  // Too big a robot for the table: still level, but it does not fit (drawn yellow)
  assert.equal(stage.surfaceAt(320, 240, 1.5)!.fits, false);
  // Somewhere the floor shows (near the bottom of the view)
  let floor: any = null;
  for (let y = 470; y > 240 && !floor; y -= 10) for (let x = 10; x < 640 && !floor; x += 30) { const s = stage.surfaceAt(x, y, 0.3); if (s?.level && Math.abs(s.xyz![2]) < 1e-3) floor = s; }
  assert.ok(floor, 'the floor is a surface too, at 0');
  stage.clearSurface();
  assert.ok(!highlight(stage)?.visible, 'gone');
  stage.dispose();
});

test('a side of the table is no surface: nothing drawn; a picture or a 3DGS has no surfaces (null: place on the floor)', async () => {
  const { stage, renderer } = tableStage();
  await stage.setBackground3D('usd', new TextEncoder().encode(TABLE), 'table.usda');
  renderer.calls.loop.at(-1)();
  let side: any = null;
  for (let y = 250; y < 480 && !side; y += 5) { const s = stage.surfaceAt(320, y, 0.3); if (s && !s.level) side = s; }
  assert.ok(side, 'a point on a side: not level');
  assert.ok(!highlight(stage)?.visible);
  await stage.setBackground3D(null);
  assert.equal(stage.surfaceAt(320, 240, 0.3), null);
  stage.dispose();
});
