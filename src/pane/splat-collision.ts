/**
 * A 3DGS's collision mesh (2026-12-11): the `.collision.glb` PlayCanvas's splat-transform
 * (`--collision-mesh`) makes from a 3DGS, a triangle mesh of its solid voxels. A 3DGS has no faces
 * of its own; with this beside it, a robot hits what is in it and is put on its table tops as on a
 * USD's (mesh-shapes.ts). Not drawn: only the surface pointed at is shown.
 *
 * splat-transform writes the mesh in its own convention, the file's coordinates turned 180° about
 * Z (x → -x, y → -y; seen with 3.13.1 on a .ply and the .spz made from it). Spark draws the splats
 * in the file's own coordinates, so the mesh is turned back. One whose middle is not among the
 * splats was made from another 3DGS, and is refused.
 *
 * The mesh is fatter than what is seen (5–7.5 cm), so a surface's height is taken from the splats
 * there when they are given (splat-heights.ts): the robot stands on what is seen.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createMeshShapes, type MeshShapes } from './mesh-shapes.js';
import { createSplatHeights, type SplatHeights } from './splat-heights.js';
import type { Background3D } from './background-3d.js';

/** How far beyond the splats' box (a share of its size) a mesh's middle may stand. */
const MATCH_MARGIN = 0.1;
/**
 * A robot stands on the splats, and the mesh is fatter (5–7.5 cm, more where a frame stands it up
 * larger): its box is checked from the mesh's surface under it, when one is within this much above
 * its feet [m, the robot's own]. A surface higher than that is a thing it meets, not its floor.
 */
const FAT_FLOOR_M = 0.3;
const DOWN = new THREE.Vector3(0, -1, 0);

/** Where a robot standing at `at` (world) stands on the mesh under `holder`: lifted onto its surface within FAT_FLOOR_M. */
function onMesh(holder: any, at: any, scale: number): any {
  const reach = FAT_FLOOR_M * (scale > 0 ? scale : 1);
  // From a little above the reach, so a surface right at it is met; one above it is not taken
  const above = reach * 1.05;
  const caster = new THREE.Raycaster(at.clone().add(new THREE.Vector3(0, above, 0)), DOWN, 0, above);
  const hit = caster.intersectObject(holder, true).find((h: any) => h.point.y <= at.y + reach * 1.01);
  return hit && hit.point.y > at.y ? new THREE.Vector3(at.x, hit.point.y, at.z) : at;
}

export interface SplatCollision {
  /** Read a .collision.glb and take it (replacing one taken before). Rejects 'not-glb' or 'mismatch'. */
  use(bytes: Uint8Array): Promise<{ triangles: number }>;
  /** The shapes to hit, once a mesh is there. */
  readonly shapes: Background3D['shapes'];
  /** The surfaces, once a mesh is there (none before: a 3DGS alone places on the floor). */
  readonly surfaceAt: Background3D['surfaceAt'];
  standAgain(): void;
  dispose(): void;
}

const isGlb = (bytes: Uint8Array): boolean => bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'glTF';

/**
 * The meshes of `group`, under it in the 3DGS's own coordinates; `splatBox` is where its splats
 * are, `splatCentres` the splats' centres in the same coordinates (flat x, y, z), when known.
 */
export function createSplatCollision(group: any, splatBox: () => any | null, splatCentres: () => Float32Array | null = () => null): SplatCollision {
  let taken: { holder: any; shapes: MeshShapes } | null = null;
  // The splats in world coordinates, put in cells when first asked, and again after a new frame
  let heights: SplatHeights | null | undefined;
  const heightsNow = (): SplatHeights | null => {
    if (heights !== undefined) return heights;
    const centres = splatCentres();
    if (!centres) { heights = null; return heights; }
    group.updateWorldMatrix(true, false);
    const e = group.matrixWorld.elements;
    const world = new Float32Array(centres.length);
    for (let p = 0; p + 2 < centres.length; p += 3) {
      const [x, y, z] = [centres[p], centres[p + 1], centres[p + 2]];
      world[p] = e[0] * x + e[4] * y + e[8] * z + e[12];
      world[p + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      world[p + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    }
    heights = createSplatHeights(world);
    return heights;
  };
  const drop = () => {
    if (!taken) return;
    taken.shapes.dispose();
    taken.holder.removeFromParent();
    taken.holder.traverse((o: any) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
    taken = null;
  };
  return {
    async use(bytes) {
      if (!isGlb(bytes)) throw new Error('not-glb');
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const gltf: any = await new Promise((resolve, reject) => new GLTFLoader().parse(buffer, '', resolve, () => reject(new Error('not-glb'))));
      const holder = new THREE.Group();
      holder.name = 'splat-collision';
      holder.rotation.z = Math.PI;
      holder.add(gltf.scene);
      holder.updateMatrixWorld(true);
      const meshes: any[] = [];
      let triangles = 0;
      holder.traverse((o: any) => {
        if (!o.isMesh || !o.geometry?.attributes?.position) return;
        o.visible = false;
        meshes.push(o);
        triangles += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
      });
      // Made from this 3DGS: its middle stands among the splats
      const box = new THREE.Box3();
      for (const mesh of meshes) box.union(new THREE.Box3().setFromObject(mesh));
      const splats = splatBox();
      const middle = box.isEmpty() ? null : box.getCenter(new THREE.Vector3());
      const room = splats && !splats.isEmpty() ? splats.clone().expandByVector(splats.getSize(new THREE.Vector3()).multiplyScalar(MATCH_MARGIN)) : null;
      if (!middle || !room || !room.containsPoint(middle)) {
        holder.traverse((o: any) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
        throw new Error('mismatch');
      }
      drop();
      group.add(holder);
      const shapes = createMeshShapes(holder);
      shapes.add(meshes);
      taken = { holder, shapes };
      return { triangles: Math.round(triangles) };
    },
    get shapes() {
      const mine = taken;
      if (!mine) return undefined;
      const { solidOf, tend } = mine.shapes.shapes;
      return {
        solidOf: (size: unknown, pose: { at: any; forward: any }) => solidOf(size, { at: onMesh(mine.holder, pose.at, pose.forward.length()), forward: pose.forward }),
        tend,
      };
    },
    get surfaceAt() {
      const shapes = taken?.shapes;
      if (!shapes) return undefined;
      return (raycaster: any, radiusM: number | null) => {
        const found = shapes.surfaceAt(raycaster, radiusM);
        if (!found?.level) return found;
        const seen = heightsNow()?.at(found.point.x, found.point.z, found.point.y) ?? null;
        return seen === null ? found : { ...found, point: { ...found.point, y: seen } };
      };
    },
    standAgain() {
      heights = undefined;
      taken?.shapes.standAgain();
    },
    dispose: drop,
  };
}
