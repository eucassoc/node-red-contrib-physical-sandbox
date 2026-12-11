// Copied from app/src/bg3d/usd-background.js of ps-com (commit 533b010).
// Copied 2026-12-11, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * A USD background (.usda, .usdc, .usdz made into one file) read by three's USDLoader, mended first
 * (usd-mend.js: a .usdc's inlined doubles, OmniPBR materials). The only file that reads USD.
 * metersPerUnit and upAxis are three's to apply (its USDComposer does, as the warehouse prototype
 * showed): the content comes in metres with +Y up, and that is "the file's own coordinates" its
 * frame (.frame.json) and its floor's points are in. Its meshes are shapes a robot can hit and
 * surfaces it can be put on (mesh-shapes.js), the stage telling a hit as `object` (2026-12-11).
 */
import * as THREE from 'three';
import { USDLoader } from '../../vendor/usd.js';
import { mendUsd } from './usd-mend.js';
import { createMeshShapes } from './mesh-shapes.js';
export function createUsdBackground({ bytes, fileName }) {
    const group = new THREE.Group();
    group.name = 'usd-background';
    let box = null;
    const meshShapes = createMeshShapes(group);
    const ready = Promise.resolve().then(() => {
        mendUsd();
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        const content = new USDLoader().parse(buffer, fileName);
        content.updateMatrixWorld(true);
        box = new THREE.Box3().setFromObject(content);
        group.add(content);
        // Every mesh a shape, standing where it stands in the world now (its holder's frame included)
        const meshes = [];
        content.traverse((o) => { if (o.isMesh && o.geometry?.attributes?.position)
            meshes.push(o); });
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
            group.traverse((o) => {
                if (!o.isMesh)
                    return;
                o.geometry?.dispose?.();
                for (const m of [].concat(o.material ?? [])) {
                    for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap'])
                        m[key]?.dispose?.();
                    m.dispose?.();
                }
            });
        },
    };
}
