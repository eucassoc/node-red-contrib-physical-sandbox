// Copied from app/src/solids.js of ps-com (commit 418b2b2).
// Copied 2026-12-09, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * Shapes a robot's box can hit: the buildings and street furniture of a public background
 * (geo-background.js) and, in AR, the meshes a device gives of the real room (xr-solids.js).
 * The two never mix: a stage's background is not the real place.
 *
 * A shape is a triangle mesh standing somewhere in the world (three's frame, +Y up). A robot is
 * the box of its bundle's dimensions (collision.js's sizeOf), standing at a world point and
 * heading along a world direction. **The box is tested against the shapes' faces** (a bounding
 * volume hierarchy per shape, three-mesh-bvh): a box wholly inside a closed shape touches no
 * face and is not a hit; it hits as it goes through a wall.
 *
 * **The bottom of the box is lifted** (LIFT_M), so the ground itself, a kerb and the few
 * centimetres a building's feet are off the flat ground are not hits.
 *
 * The hierarchies are built a few at a time (`tend`), never all in the frame their tiles came in.
 * A shape's own geometry is never changed (`indirect`), and nothing is hung on it.
 *
 * Uses three.js; no DOM. collision.js stays free of three: what this answers is handed to its
 * stop gate as a function.
 */

import * as THREE from 'three';
import { MeshBVH } from '../vendor/bvh.js';

/** How far the bottom of a robot's box is lifted off its feet before it is tested [m]. */
export const LIFT_M = 0.15;

/** What a shape is, strongest first: with two hit at once the first is told. */
export const SOLID_KINDS = ['building', 'furniture', 'real'];

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Where a robot's box stands in the world, from its place on the site (ROS: yaw about +z) and
 * the stage's `toWorld([x, y, z]) → THREE.Vector3`: the point, and where one metre ahead of it
 * lands (so a stage drawn smaller than life gives a shorter `forward`, and a smaller box).
 */
export function poseOf(place, toWorld) {
  const [x, y, z = 0] = place.position;
  const yaw = Number.isFinite(place.yaw) ? place.yaw : 0;
  const at = toWorld([x, y, z]).clone();
  const forward = toWorld([x + Math.cos(yaw), y + Math.sin(yaw), z]).clone().sub(at);
  return { at, forward };
}

/** The least height the unseen camera stands above the robots [m], and the angle it sees [deg]. */
export const WATCH_MIN_M = 60;
export const WATCH_FOV_DEG = 50;
/** How far round the outermost robot the camera still sees [m]. */
const WATCH_MARGIN_M = 25;

/**
 * Where a camera that draws nothing stands so the tiles round the robots are loaded whatever
 * the person looks at (a tile set loads for every camera it is given): over the middle of
 * `points` (world, THREE.Vector3), looking straight down, high enough to see them all with a
 * margin, never lower than WATCH_MIN_M. **The height decides how fine the shapes are**, so a
 * hit does not depend on where the screen's own camera is. Null with no point.
 * @returns {{ x: number, y: number, z: number, heightM: number } | null}
 */
export function watchOver(points) {
  if (!points.length) return null;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, top = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    top = Math.max(top, p.y);
  }
  const reach = Math.max(maxX - minX, maxZ - minZ) / 2 + WATCH_MARGIN_M;
  const heightM = Math.max(WATCH_MIN_M, reach / Math.tan((WATCH_FOV_DEG / 2) * Math.PI / 180));
  return { x: (minX + maxX) / 2, y: top, z: (minZ + maxZ) / 2, heightM };
}

export function createSolids({ liftM = LIFT_M } = {}) {
  /** key → { kind, matrixWorld, inverse, bounds (world), geometry, own, bvh | null } */
  const shapes = new Map();
  const waiting = [];

  // Scratch
  const box = new THREE.Box3();
  const boxWorld = new THREE.Box3();
  const boxToWorld = new THREE.Matrix4();
  const boxToShape = new THREE.Matrix4();
  const x = new THREE.Vector3();
  const zAxis = new THREE.Vector3();
  const yAxis = new THREE.Vector3();

  function drop(key) {
    const shape = shapes.get(key);
    if (!shape) return;
    shapes.delete(key);
    const i = waiting.indexOf(key);
    if (i >= 0) waiting.splice(i, 1);
    if (shape.own) shape.geometry.dispose();
  }

  return {
    /**
     * A shape under `key` (again: it replaces the one there). Either a three `geometry` (a
     * tile's own, left untouched) or plain `positions` (xyz…) and `indices`, with the
     * `matrixWorld` it stands by (copied) and its `kind` (SOLID_KINDS). Met only once tended.
     */
    add(key, { kind, geometry, positions, indices, matrixWorld }) {
      drop(key);
      let own = false;
      let shapeGeometry = geometry;
      if (!shapeGeometry) {
        own = true;
        shapeGeometry = new THREE.BufferGeometry();
        shapeGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        if (indices) shapeGeometry.setIndex(new THREE.BufferAttribute(indices, 1));
      }
      const world = new THREE.Matrix4().copy(matrixWorld);
      shapes.set(key, { kind, geometry: shapeGeometry, own, matrixWorld: world, inverse: world.clone().invert(), bounds: null, bvh: null });
      waiting.push(key);
    },
    /**
     * Stand the shape under `key` by another `matrixWorld`, without building it again. True
     * when it moved; false when there is no such shape or it stands there already.
     */
    place(key, matrixWorld) {
      const shape = shapes.get(key);
      if (!shape || shape.matrixWorld.equals(matrixWorld)) return false;
      shape.matrixWorld.copy(matrixWorld);
      shape.inverse.copy(matrixWorld).invert();
      if (shape.bvh) shape.bounds.copy(shape.geometry.boundingBox).applyMatrix4(shape.matrixWorld);
      return true;
    },
    remove: drop,
    clear() { for (const key of [...shapes.keys()]) drop(key); },
    get size() { return shapes.size; },
    /** How many shapes are not yet tended. */
    get pending() { return waiting.length; },
    /**
     * Build the hierarchies of the shapes waiting, oldest first, until `budgetMs` is spent (at
     * least one). A geometry that cannot be built (no faces) is dropped.
     */
    tend(budgetMs = 4) {
      const started = performance.now();
      while (waiting.length) {
        const key = waiting.shift();
        const shape = shapes.get(key);
        try {
          shape.bvh = new MeshBVH(shape.geometry, { indirect: true });
          shape.geometry.computeBoundingBox();
          shape.bounds = new THREE.Box3().copy(shape.geometry.boundingBox).applyMatrix4(shape.matrixWorld);
        } catch {
          drop(key);
        }
        if (performance.now() - started >= budgetMs) break;
      }
    },
    /**
     * The kind of the strongest shape the box of `size` ({ lengthM, widthM, heightM }) hits,
     * standing at `at` and heading along `forward` (poseOf), or null. `forward`'s length is the
     * world's metres to one of the robot's.
     */
    hitOf(size, { at, forward }) {
      if (!size || shapes.size === 0) return null;
      const scale = forward.length();
      if (!(scale > 0)) return null;
      x.copy(forward).multiplyScalar(1 / scale);
      zAxis.crossVectors(x, UP).normalize();
      yAxis.crossVectors(zAxis, x).normalize();
      boxToWorld.makeBasis(x.multiplyScalar(scale), yAxis.multiplyScalar(scale), zAxis.multiplyScalar(scale)).setPosition(at);
      // A flat robot (a hovering drone) keeps the upper half of its own height
      const bottom = Math.min(liftM, size.heightM / 2);
      box.min.set(-size.lengthM / 2, bottom, -size.widthM / 2);
      box.max.set(size.lengthM / 2, size.heightM, size.widthM / 2);
      boxWorld.copy(box).applyMatrix4(boxToWorld);
      let best = null;
      for (const shape of shapes.values()) {
        if (!shape.bvh || !shape.bounds.intersectsBox(boxWorld)) continue;
        if (best !== null && SOLID_KINDS.indexOf(shape.kind) >= SOLID_KINDS.indexOf(best)) continue;
        boxToShape.multiplyMatrices(shape.inverse, boxToWorld);
        if (shape.bvh.intersectsBox(box, boxToShape)) {
          best = shape.kind;
          if (best === SOLID_KINDS[0]) break;
        }
      }
      return best;
    },
  };
}
