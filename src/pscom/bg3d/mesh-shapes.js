// Copied from app/src/bg3d/mesh-shapes.js of ps-com (commit 533b010).
// Copied 2026-12-11, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * What a robot can hit in a 3D background's meshes, and the surfaces it can be put on (2026-12-11):
 * a USD's own meshes (usd-background.js), or a 3DGS's collision mesh from splat-transform
 * (splat-background.js). The shapes are pscom/solids.js's (three-mesh-bvh), told as `object` by
 * the stage; the surfaces are surfaces.js's, cut out of each mesh in world coordinates (up the
 * world's +Y: the site's, or the file's own before its floor is decided) when first pointed at.
 */
import * as THREE from 'three';
import { createSolids } from '../solids.js';
import { findSurfaces } from './surfaces.js';
/** What is drawn over a surface: its triangles, a little above it, and its outline (its edges used once). */
function overlayOf(world, index, triangles) {
    const vertex = (t, k) => (index ? index[t * 3 + k] : t * 3 + k);
    const LIFT = 0.006;
    const fill = [];
    const edges = new Map();
    const key = (p) => p.map((v) => Math.round(v * 1e4)).join(',');
    for (const t of triangles) {
        const corners = [0, 1, 2].map((k) => { const v = vertex(t, k); return [world[v * 3], world[v * 3 + 1] + LIFT, world[v * 3 + 2]]; });
        for (const c of corners)
            fill.push(...c);
        for (let k = 0; k < 3; k++) {
            const [p, q] = [corners[k], corners[(k + 1) % 3]];
            const [kp, kq] = [key(p), key(q)];
            const edge = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
            const seen = edges.get(edge);
            if (seen)
                seen[2] += 1;
            else
                edges.set(edge, [p, q, 1]);
        }
    }
    const lines = [];
    for (const [p, q, n] of edges.values())
        if (n === 1)
            lines.push(...p, ...q);
    const area = new THREE.BufferGeometry();
    area.setAttribute('position', new THREE.Float32BufferAttribute(fill, 3));
    const outline = new THREE.BufferGeometry();
    outline.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    const group = new THREE.Group();
    group.name = 'surface-highlight';
    group.add(new THREE.Mesh(area, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide })));
    group.add(new THREE.LineSegments(outline, new THREE.LineBasicMaterial({ depthTest: false })));
    return group;
}
/** The shapes and surfaces of meshes under `root` (what a surface's rays are cast at). */
export function createMeshShapes(root) {
    const solids = createSolids();
    const meshes = [];
    let surfaces = new Map();
    const surfacesOf = (mesh) => {
        let got = surfaces.get(mesh);
        if (!got) {
            mesh.updateWorldMatrix(true, false);
            const world = mesh.geometry.attributes.position.clone().applyMatrix4(mesh.matrixWorld).array;
            got = { found: findSurfaces(world, mesh.geometry.index?.array ?? null, [0, 1, 0]), world, overlays: new Map() };
            surfaces.set(mesh, got);
        }
        return got;
    };
    const dropSurfaces = () => {
        for (const { overlays } of surfaces.values())
            for (const o of overlays.values()) {
                o.removeFromParent();
                o.traverse((x) => { x.geometry?.dispose?.(); x.material?.dispose?.(); });
            }
        surfaces = new Map();
    };
    return {
        add(more) {
            root.updateWorldMatrix(true, true);
            for (const mesh of more) {
                meshes.push(mesh);
                solids.add(mesh.uuid, { kind: 'furniture', geometry: mesh.geometry, positions: undefined, indices: undefined, matrixWorld: mesh.matrixWorld });
            }
        },
        shapes: { solidOf: (size, pose) => solids.hitOf(size, pose), tend: (budgetMs) => solids.tend(budgetMs) },
        standAgain() {
            root.updateWorldMatrix(true, true);
            for (const mesh of meshes)
                solids.place(mesh.uuid, mesh.matrixWorld);
            dropSurfaces();
        },
        surfaceAt(raycaster, radiusM) {
            const hit = raycaster.intersectObject(root, true)[0];
            if (!hit || !hit.object?.isMesh || hit.faceIndex === undefined || hit.faceIndex === null)
                return null;
            const mesh = hit.object;
            const { found, world, overlays } = surfacesOf(mesh);
            const id = found.surfaceOf[hit.faceIndex] ?? -1;
            if (id < 0)
                return { point: { x: hit.point.x, y: hit.point.y, z: hit.point.z }, level: false, fits: false, overlay: null };
            const height = found.surfaces[id].height;
            const point = { x: hit.point.x, y: height, z: hit.point.z };
            // A footprint fits when the surface is under it all round (8 rays straight down at its edge)
            let fits = true;
            if (radiusM && radiusM > 0) {
                const down = new THREE.Raycaster();
                for (let k = 0; k < 8 && fits; k++) {
                    const a = (k * Math.PI) / 4;
                    down.set(new THREE.Vector3(point.x + radiusM * Math.cos(a), height + 0.5, point.z + radiusM * Math.sin(a)), new THREE.Vector3(0, -1, 0));
                    const under = down.intersectObject(root, true)[0];
                    const sameMesh = under?.object === mesh;
                    fits = Boolean(under) && sameMesh && found.surfaceOf[under.faceIndex] === id;
                }
            }
            let overlay = overlays.get(id);
            if (!overlay) {
                overlay = overlayOf(world, mesh.geometry.index?.array ?? null, found.surfaces[id].triangles);
                overlays.set(id, overlay);
            }
            return { point, level: true, fits, overlay };
        },
        dispose() {
            dropSurfaces();
            solids.clear();
        },
    };
}
