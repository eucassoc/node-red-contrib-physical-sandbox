// Copied from app/src/path-band.js of ps-com (commit 43e0642).
// Copied 2026-12-09, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * A path drawn as a band of faces.
 *
 * WebGL's lines are one pixel wide in nearly every implementation, too thin to see from
 * across a room, so a path is laid out as short quads with real width — the same as
 * app.js's dashedPathGeometry, generalised to arcs and to a whole path. Numbers only:
 * app.js wraps them in a BufferGeometry.
 */

import { pointOnArc } from './drive-geometry.js';

/** An arc is folded this often. Fewer and it reads as a polygon. */
const FOLD_RAD = Math.PI / 12;

/**
 * @param {{x:number,y:number,z:number}[]} points
 * @param {{ width: number, dash?: number, gap?: number, lift?: number }} style
 */
export function bandFromPolyline(points, style) {
  const band = new Band(style);
  for (let i = 1; i < points.length; i++) band.straight(points[i - 1], points[i]);
  return band.result();
}

/**
 * @param {object[]} segments  drive-path.js's segments
 * @param {{ width: number, dash?: number, gap?: number, lift?: number }} style
 */
export function bandFromSegments(segments, style) {
  const band = new Band(style);
  for (const seg of segments) {
    if (seg.kind === 'line') {
      band.straight({ x: seg.from.x, y: seg.y0, z: seg.from.z }, { x: seg.to.x, y: seg.y1, z: seg.to.z });
    } else if (seg.kind === 'arc') {
      const folds = Math.max(1, Math.ceil(Math.abs(seg.turnRad) / FOLD_RAD));
      let prev = null;
      for (let k = 0; k <= folds; k++) {
        const s = seg.lengthM * (k / folds);
        const p = pointOnArc(seg, s);
        const point = { x: p.x, y: seg.y0 + (seg.y1 - seg.y0) * (k / folds), z: p.z };
        if (prev) band.straight(prev, point);
        prev = point;
      }
    }
    // A pivot has no length: nothing to draw
  }
  return band.result();
}

class Band {
  constructor({ width, dash = 0, gap = 0, lift = 0.01 }) {
    this.width = width; this.dash = dash; this.gap = gap; this.lift = lift;
    this.positions = []; this.indices = [];
  }

  /** One straight stretch, solid or dotted. Heights interpolate between the ends. */
  straight(from, to) {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const length = Math.hypot(dx, dz);
    if (length <= 0) return;
    const ux = dx / length;
    const uz = dz / length;
    const sx = -uz * this.width / 2;
    const sz = ux * this.width / 2;

    const pieces = this.dash > 0 ? dashes(length, this.dash, this.gap) : [[0, length]];
    for (const [a, b] of pieces) {
      const base = this.positions.length / 3;
      for (const d of [a, b]) {
        const y = from.y + (to.y - from.y) * (d / length) + this.lift;
        const x = from.x + ux * d;
        const z = from.z + uz * d;
        this.positions.push(x - sx, y, z - sz, x + sx, y, z + sz);
      }
      this.indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }

  result() { return { positions: this.positions, indices: this.indices }; }
}

function dashes(length, dash, gap) {
  const out = [];
  for (let start = 0; start < length; start += dash + gap) out.push([start, Math.min(start + dash, length)]);
  return out;
}
