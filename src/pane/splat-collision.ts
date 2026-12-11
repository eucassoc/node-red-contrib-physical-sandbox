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
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createMeshShapes, type MeshShapes } from './mesh-shapes.js';
import type { Background3D } from './background-3d.js';

/** How far beyond the splats' box (a share of its size) a mesh's middle may stand. */
const MATCH_MARGIN = 0.1;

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

/** The meshes of `group`, under it in the 3DGS's own coordinates; `splatBox` is where its splats are. */
export function createSplatCollision(group: any, splatBox: () => any | null): SplatCollision {
  let taken: { holder: any; shapes: MeshShapes } | null = null;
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
    get shapes() { return taken?.shapes.shapes; },
    get surfaceAt() {
      const shapes = taken?.shapes;
      return shapes ? (raycaster: any, radiusM: number | null) => shapes.surfaceAt(raycaster, radiusM) : undefined;
    },
    standAgain: () => taken?.shapes.standAgain(),
    dispose: drop,
  };
}
