/**
 * A 3DGS background (.ply, .spz) drawn by Spark (@sparkjsdev/spark, MIT). The only file that knows
 * Spark. The bytes are fetched by the pane from Node-RED with its token (Spark is never given an
 * address: it would fetch without the token) and handed over here.
 */
import * as THREE from 'three';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import type { Background3D } from './background-3d.js';

export function createSplatBackground({ renderer, scene, bytes, fileName }: { renderer: any; scene: any; bytes: Uint8Array; fileName: string }): Background3D {
  // One SparkRenderer draws every splat of the scene; it goes with this background
  const spark = new SparkRenderer({ renderer });
  scene.add(spark);
  const mesh = new SplatMesh({ fileBytes: bytes, fileName });
  const group = new THREE.Group();
  group.name = 'splat-background';
  group.add(mesh);
  const ready = mesh.initialized.then(() => undefined);
  return {
    group,
    ready,
    pointAt(raycaster) {
      const hits = raycaster.intersectObject(mesh, false);
      const p = hits[0]?.point;
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    },
    bounds() {
      try { return mesh.getBoundingBox(true); } catch { return null; }
    },
    dispose() {
      group.removeFromParent();
      scene.remove(spark);
      mesh.dispose?.();
      spark.dispose?.();
    },
  };
}
