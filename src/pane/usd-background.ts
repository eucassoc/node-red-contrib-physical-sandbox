/**
 * A USD background (.usda, .usdc, .usdz made into one file) read by three's USDLoader, mended first
 * (usd-mend.ts: a .usdc's inlined doubles, OmniPBR materials). The only file that reads USD.
 * metersPerUnit and upAxis are three's to apply (its USDComposer does, as the warehouse prototype
 * showed): the content comes in metres with +Y up, and that is "the file's own coordinates" its
 * frame (.frame.json) and its floor's points are in. Its meshes are shapes a robot can hit and
 * surfaces it can be put on (mesh-shapes.ts), the stage telling a hit as `object` (2026-12-11).
 */
import * as THREE from 'three';
import { USDLoader } from 'three/examples/jsm/loaders/USDLoader.js';
import { mendUsd } from './usd-mend.js';
import { createMeshShapes } from './mesh-shapes.js';
import type { Background3D } from './background-3d.js';

export function createUsdBackground({ bytes, fileName }: { renderer: any; scene: any; bytes: Uint8Array; fileName: string }): Background3D {
  const group = new THREE.Group();
  group.name = 'usd-background';
  let box: any = null;
  const meshShapes = createMeshShapes(group);
  const ready = Promise.resolve().then(() => {
    mendUsd();
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const content = new USDLoader().parse(buffer, fileName);
    content.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(content);
    group.add(content);
    // Every mesh a shape, standing where it stands in the world now (its holder's frame included)
    const meshes: any[] = [];
    content.traverse((o: any) => { if (o.isMesh && o.geometry?.attributes?.position) meshes.push(o); });
    meshShapes.add(meshes);
  });
  return {
    group,
    ready,
    pointAt(raycaster) {
      const p = raycaster.intersectObject(group, true)[0]?.point;
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    },
    bounds: () => box,
    shapes: meshShapes.shapes,
    standAgain: () => meshShapes.standAgain(),
    surfaceAt: (raycaster, radiusM) => meshShapes.surfaceAt(raycaster, radiusM),
    dispose() {
      meshShapes.dispose();
      group.removeFromParent();
      group.traverse((o: any) => {
        if (!o.isMesh) return;
        o.geometry?.dispose?.();
        for (const m of [].concat(o.material ?? [])) {
          for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap']) (m as any)[key]?.dispose?.();
          (m as any).dispose?.();
        }
      });
    },
  };
}
