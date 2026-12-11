/**
 * The surfaces a robot can be put on, cut out of a mesh's triangles by their shape (no learning,
 * as SAM would need for a picture: a USD has its faces and their facing). A surface is a set of
 * triangles that face up (within MAX_TILT_DEG of `up`) and join each other across shared edges,
 * each one's far corner within JOIN_M of the other's plane: a table top, a shelf board, the floor.
 * A wall, a slope, a face pointing down (a table's underside) is none. **Pure.**
 */
export const MAX_TILT_DEG = 10;
export const JOIN_M = 0.02;

export interface Surface {
  /** Its height along `up` (area-weighted). */
  height: number;
  area: number;
  /** Its triangles (indices into the mesh's triangles). */
  triangles: number[];
}

export interface FoundSurfaces {
  /** For each triangle, the index of its surface, or -1. */
  surfaceOf: Int32Array;
  surfaces: Surface[];
}

/**
 * The surfaces of a mesh: `positions` xyz per vertex, `index` three per triangle or null (every
 * three vertices a triangle, as three's USD loader gives them), `up` a unit vector in the same
 * coordinates. Vertices at the same place (to the tenth of a millimetre) are one, so a mesh that
 * repeats its vertices per triangle still joins.
 */
export function findSurfaces(positions: ArrayLike<number>, index: ArrayLike<number> | null, up: [number, number, number]): FoundSurfaces {
  const count = index ? Math.floor(index.length / 3) : Math.floor(positions.length / 9);
  const vertexOf = (t: number, k: number) => (index ? index[t * 3 + k] : t * 3 + k);
  const at = (v: number): [number, number, number] => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
  const minCos = Math.cos((MAX_TILT_DEG * Math.PI) / 180);

  // Each triangle: its corners, normal (by its winding), area, height; facing up or not
  const corners: [number, number, number][][] = [];
  const normals: [number, number, number][] = [];
  const areas = new Float64Array(count);
  const heights = new Float64Array(count);
  const facingUp = new Uint8Array(count);
  for (let t = 0; t < count; t++) {
    const [a, b, c] = [at(vertexOf(t, 0)), at(vertexOf(t, 1)), at(vertexOf(t, 2))];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: [number, number, number] = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const length = Math.hypot(n[0], n[1], n[2]);
    corners.push([a, b, c]);
    areas[t] = length / 2;
    const unit: [number, number, number] = length > 0 ? [n[0] / length, n[1] / length, n[2] / length] : [0, 0, 0];
    normals.push(unit);
    heights[t] = ((a[0] + b[0] + c[0]) * up[0] + (a[1] + b[1] + c[1]) * up[1] + (a[2] + b[2] + c[2]) * up[2]) / 3;
    facingUp[t] = length > 0 && unit[0] * up[0] + unit[1] * up[1] + unit[2] * up[2] >= minCos ? 1 : 0;
  }

  // Up-facing triangles joined across shared edges (by place, not by vertex number)
  const key = (p: [number, number, number]) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)},${Math.round(p[2] * 1e4)}`;
  const byEdge = new Map<string, number[]>();
  for (let t = 0; t < count; t++) {
    if (!facingUp[t]) continue;
    const ks = corners[t].map(key);
    for (let k = 0; k < 3; k++) {
      const [p, q] = [ks[k], ks[(k + 1) % 3]];
      const edge = p < q ? `${p}|${q}` : `${q}|${p}`;
      const list = byEdge.get(edge);
      if (list) list.push(t); else byEdge.set(edge, [t]);
    }
  }
  const parent = new Int32Array(count).map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  /** How far a point is from triangle t's plane. */
  const off = (t: number, p: [number, number, number]) => {
    const [a] = corners[t];
    const n = normals[t];
    return Math.abs((p[0] - a[0]) * n[0] + (p[1] - a[1]) * n[1] + (p[2] - a[2]) * n[2]);
  };
  const farCorner = (t: number, edge: Set<string>) => corners[t].find((p) => !edge.has(key(p))) ?? corners[t][0];
  for (const [edge, list] of byEdge) {
    const ends = new Set(edge.split('|'));
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [s, t] = [list[i], list[j]];
        if (off(s, farCorner(t, ends)) <= JOIN_M && off(t, farCorner(s, ends)) <= JOIN_M) parent[find(s)] = find(t);
      }
    }
  }

  const surfaceOf = new Int32Array(count).fill(-1);
  const surfaces: Surface[] = [];
  const idOfRoot = new Map<number, number>();
  const weighted: number[] = [];
  for (let t = 0; t < count; t++) {
    if (!facingUp[t]) continue;
    const root = find(t);
    let id = idOfRoot.get(root);
    if (id === undefined) {
      id = surfaces.length;
      idOfRoot.set(root, id);
      surfaces.push({ height: 0, area: 0, triangles: [] });
      weighted.push(0);
    }
    surfaceOf[t] = id;
    surfaces[id].triangles.push(t);
    surfaces[id].area += areas[t];
    weighted[id] += areas[t] * heights[t];
  }
  surfaces.forEach((s, i) => { s.height = s.area > 0 ? weighted[i] / s.area : heights[s.triangles[0]]; });
  return { surfaceOf, surfaces };
}
