/**
 * A 3DGS background (.ply, .spz) drawn by Spark (@sparkjsdev/spark, MIT). The only file that knows
 * Spark. The bytes are fetched by the pane from Node-RED with its token (Spark is never given an
 * address: it would fetch without the token) and handed over here.
 */
import * as THREE from 'three';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import type { Background3D } from './background-3d.js';
import { centralBox } from './central-box.js';
import { createSplatCollision } from './splat-collision.js';

// The view is fitted to the central 90 % of the splats, from at most this many of them
const BOX_SAMPLES = 50_000;
// The splats' centres kept for the height a robot is put at (splat-heights.ts), from at most this many
const CENTRE_SAMPLES = 2_000_000;
const BOX_SHARE = 0.05;

export function createSplatBackground({ renderer, scene, bytes, fileName }: { renderer: any; scene: any; bytes: Uint8Array; fileName: string }): Background3D {
  // One SparkRenderer draws every splat of the scene; it goes with this background
  const spark = new SparkRenderer({ renderer });
  scene.add(spark);
  const mesh = new SplatMesh({ fileBytes: bytes, fileName });
  const group = new THREE.Group();
  group.name = 'splat-background';
  group.add(mesh);
  let box: any = null;
  // Where all the splats are (a collision mesh is checked against it: splat-collision.ts)
  let all: any = null;
  let centres: Float32Array | null = null;
  const collision = createSplatCollision(group, () => all, () => centres);
  const ready = mesh.initialized.then(() => {
    // A 3DGS carries floaters far off its room: the box of all of them puts the eye far outside
    let count = 0;
    mesh.forEachSplat(() => { count += 1; });
    const step = Math.max(1, Math.ceil(count / BOX_SAMPLES));
    const xyz: number[] = [];
    all = new THREE.Box3();
    const every = Math.max(1, Math.ceil(count / CENTRE_SAMPLES));
    const kept = new Float32Array(Math.ceil(count / every) * 3);
    let n = 0;
    mesh.forEachSplat((index, center) => {
      all.expandByPoint(center);
      if (index % step === 0) xyz.push(center.x, center.y, center.z);
      if (index % every === 0 && n + 2 < kept.length) { kept[n] = center.x; kept[n + 1] = center.y; kept[n + 2] = center.z; n += 3; }
    });
    centres = kept.subarray(0, n);
    const central = centralBox(xyz, BOX_SHARE);
    box = central ? new THREE.Box3(new THREE.Vector3(...central.min), new THREE.Vector3(...central.max)) : null;
  });
  return {
    group,
    ready,
    pointAt(raycaster) {
      const hits = raycaster.intersectObject(mesh, false);
      const p = hits[0]?.point;
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    },
    bounds() {
      if (box) return box;
      try { return mesh.getBoundingBox(true); } catch { return null; }
    },
    get shapes() { return collision.shapes; },
    get surfaceAt() { return collision.surfaceAt; },
    standAgain: () => collision.standAgain(),
    useCollision: (bytes) => collision.use(bytes),
    dispose() {
      collision.dispose();
      group.removeFromParent();
      scene.remove(spark);
      mesh.dispose?.();
      spark.dispose?.();
    },
  };
}
