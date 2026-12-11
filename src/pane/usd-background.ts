/**
 * A USD background (.usda, .usdc, .usdz made into one file) read by three's USDLoader, mended first
 * (usd-mend.ts: a .usdc's inlined doubles, OmniPBR materials). The only file that reads USD.
 * metersPerUnit and upAxis are three's to apply (its USDComposer does, as the warehouse prototype
 * showed): the content comes in metres with +Y up, and that is "the file's own coordinates" its
 * frame (.frame.json) and its floor's points are in. Its meshes are shapes a robot can hit
 * (pscom/solids.js, as a town's buildings are), kept there as `furniture`; the stage tells them as
 * `object` (2026-12-11).
 */
import * as THREE from 'three';
import { USDLoader } from 'three/examples/jsm/loaders/USDLoader.js';
import { mendUsd } from './usd-mend.js';
import { createSolids } from '../pscom/solids.js';
import { findSurfaces, type FoundSurfaces } from './surfaces.js';
import type { Background3D } from './background-3d.js';

/** What is drawn over a surface: its triangles, a little above it, and its outline (its edges used once). */
function overlayOf(world: Float32Array, index: ArrayLike<number> | null, triangles: number[]): any {
  const vertex = (t: number, k: number) => (index ? index[t * 3 + k] : t * 3 + k);
  const LIFT = 0.006;
  const fill: number[] = [];
  const edges = new Map<string, [number[], number[], number]>();
  const key = (p: number[]) => p.map((v) => Math.round(v * 1e4)).join(',');
  for (const t of triangles) {
    const corners = [0, 1, 2].map((k) => { const v = vertex(t, k); return [world[v * 3], world[v * 3 + 1] + LIFT, world[v * 3 + 2]]; });
    for (const c of corners) fill.push(...c);
    for (let k = 0; k < 3; k++) {
      const [p, q] = [corners[k], corners[(k + 1) % 3]];
      const [kp, kq] = [key(p), key(q)];
      const edge = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
      const seen = edges.get(edge);
      if (seen) seen[2] += 1; else edges.set(edge, [p, q, 1]);
    }
  }
  const lines: number[] = [];
  for (const [p, q, n] of edges.values()) if (n === 1) lines.push(...p, ...q);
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

export function createUsdBackground({ bytes, fileName }: { renderer: any; scene: any; bytes: Uint8Array; fileName: string }): Background3D {
  const group = new THREE.Group();
  group.name = 'usd-background';
  let box: any = null;
  const solids = createSolids();
  const meshes: any[] = [];
  // The surfaces of each mesh in world coordinates (up the world's +Y: the site's, or the file's
  // own before its floor is decided), cut out when first asked and again after a new frame
  let surfaces = new Map<any, { found: FoundSurfaces; world: Float32Array; overlays: Map<number, any> }>();
  const surfacesOf = (mesh: any) => {
    let got = surfaces.get(mesh);
    if (!got) {
      mesh.updateWorldMatrix(true, false);
      const world = mesh.geometry.attributes.position.clone().applyMatrix4(mesh.matrixWorld).array as Float32Array;
      got = { found: findSurfaces(world, mesh.geometry.index?.array ?? null, [0, 1, 0]), world, overlays: new Map() };
      surfaces.set(mesh, got);
    }
    return got;
  };
  const dropSurfaces = () => {
    for (const { overlays } of surfaces.values()) for (const o of overlays.values()) { o.removeFromParent(); o.traverse((x: any) => { x.geometry?.dispose?.(); x.material?.dispose?.(); }); }
    surfaces = new Map();
  };
  const ready = Promise.resolve().then(() => {
    mendUsd();
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const content = new USDLoader().parse(buffer, fileName);
    content.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(content);
    group.add(content);
    // Every mesh a shape, standing where it stands in the world now (its holder's frame included)
    group.updateWorldMatrix(true, true);
    content.traverse((o: any) => { if (o.isMesh && o.geometry?.attributes?.position) meshes.push(o); });
    for (const mesh of meshes) solids.add(mesh.uuid, { kind: 'furniture', geometry: mesh.geometry, positions: undefined, indices: undefined, matrixWorld: mesh.matrixWorld });
  });
  return {
    group,
    ready,
    pointAt(raycaster) {
      const p = raycaster.intersectObject(group, true)[0]?.point;
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    },
    bounds: () => box,
    shapes: { solidOf: (size, pose) => solids.hitOf(size, pose), tend: (budgetMs) => solids.tend(budgetMs) },
    standAgain() {
      group.updateWorldMatrix(true, true);
      for (const mesh of meshes) solids.place(mesh.uuid, mesh.matrixWorld);
      dropSurfaces();
    },
    surfaceAt(raycaster, radiusM) {
      const hit = raycaster.intersectObject(group, true)[0];
      if (!hit || !hit.object?.isMesh || hit.faceIndex === undefined || hit.faceIndex === null) return null;
      const mesh = hit.object;
      const { found, world, overlays } = surfacesOf(mesh);
      const id = found.surfaceOf[hit.faceIndex] ?? -1;
      if (id < 0) return { point: { x: hit.point.x, y: hit.point.y, z: hit.point.z }, level: false, fits: false, overlay: null };
      const height = found.surfaces[id].height;
      const point = { x: hit.point.x, y: height, z: hit.point.z };
      // A footprint fits when the surface is under it all round (8 rays straight down at its edge)
      let fits = true;
      if (radiusM && radiusM > 0) {
        const down = new THREE.Raycaster();
        for (let k = 0; k < 8 && fits; k++) {
          const a = (k * Math.PI) / 4;
          down.set(new THREE.Vector3(point.x + radiusM * Math.cos(a), height + 0.5, point.z + radiusM * Math.sin(a)), new THREE.Vector3(0, -1, 0));
          const under = down.intersectObject(group, true)[0];
          const sameMesh = under?.object === mesh;
          fits = Boolean(under) && sameMesh && found.surfaceOf[under.faceIndex] === id;
        }
      }
      let overlay = overlays.get(id);
      if (!overlay) { overlay = overlayOf(world, mesh.geometry.index?.array ?? null, found.surfaces[id].triangles); overlays.set(id, overlay); }
      return { point, level: true, fits, overlay };
    },
    dispose() {
      dropSurfaces();
      solids.clear();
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
