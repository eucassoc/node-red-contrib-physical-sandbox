/**
 * The height a robot is put at on a 3DGS (2026-12-11). Its collision mesh (splat-collision.ts) is
 * fatter than what is seen (the splats' spread and a voxel: 5–7.5 cm on a synthetic table), so the
 * surface is chosen by the mesh and the height taken from the splats there: those within RADIUS_M
 * across, from DEPTH_M under the mesh's surface up to it (a floater above is not taken, nor a table
 * top's underside or the floor), their QUANTILE height. With fewer than MIN_SPLATS, none (the mesh's).
 */
export const RADIUS_M = 0.1;
export const DEPTH_M = 0.2;
export const QUANTILE = 0.9;
export const MIN_SPLATS = 5;
const CELL_M = 0.1;

export interface SplatHeights {
  /** The splats' height under world (x, z) below the mesh's surface at `meshY`; null for too few. */
  at(x: number, z: number, meshY: number): number | null;
}

/** Splat centres in world coordinates (x, y up, z; flat), put in cells across. */
export function createSplatHeights(world: Float32Array): SplatHeights {
  const cells = new Map<string, number[]>();
  const keyOf = (i: number, k: number) => `${i},${k}`;
  for (let p = 0; p + 2 < world.length; p += 3) {
    const [x, y, z] = [world[p], world[p + 1], world[p + 2]];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const key = keyOf(Math.floor(x / CELL_M), Math.floor(z / CELL_M));
    let cell = cells.get(key);
    if (!cell) { cell = []; cells.set(key, cell); }
    cell.push(x, y, z);
  }
  return {
    at(x, z, meshY) {
      const found: number[] = [];
      const reach = Math.ceil(RADIUS_M / CELL_M);
      const [ci, ck] = [Math.floor(x / CELL_M), Math.floor(z / CELL_M)];
      for (let i = ci - reach; i <= ci + reach; i++) for (let k = ck - reach; k <= ck + reach; k++) {
        const cell = cells.get(keyOf(i, k));
        if (!cell) continue;
        for (let p = 0; p < cell.length; p += 3) {
          const y = cell[p + 1];
          if (y > meshY || y < meshY - DEPTH_M) continue;
          if (Math.hypot(cell[p] - x, cell[p + 2] - z) > RADIUS_M) continue;
          found.push(y);
        }
      }
      if (found.length < MIN_SPLATS) return null;
      found.sort((a, b) => a - b);
      return found[Math.min(found.length - 1, Math.floor(QUANTILE * (found.length - 1)))];
    },
  };
}
