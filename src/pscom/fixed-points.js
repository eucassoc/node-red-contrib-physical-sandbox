// Copied from app/src/fixed-points.js of ps-com (commit 533b010).
// Copied 2026-12-12, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
// Fixed points ("基準点"): four points on fixed objects of the site that define its coordinate frame.
// The rules only: the shape of a point, whether a set of them can be decided, and the words for a
// line-up's quality. Pure maths on {x,y,z} (y up, metres). No three.js, no DOM.
import { MAX_NOTE } from './floor-frame.js';

export const MIN_ANCHORS = 4;
export const COLLINEAR_M = 0.05;
export const MIN_SPREAD_M = 0.3;

/**
 * How far apart the fixed points of a place have to be [m]. A room keeps MIN_SPREAD_M; a floor
 * smaller than that asks would never fit four points (a sheet of paper on a desk), so it asks
 * for half its shorter edge. `corners`: the floor's four corners in order, or null.
 */
export function spreadFor(corners) {
  if (!corners || corners.length < 4) return MIN_SPREAD_M;
  const edge = (a, b) => Math.hypot(a.x - b.x, (a.y ?? 0) - (b.y ?? 0), a.z - b.z);
  const shortest = Math.min(...corners.map((c, i) => edge(c, corners[(i + 1) % corners.length])));
  return shortest > 0 ? Math.min(MIN_SPREAD_M, mm(shortest / 2)) : MIN_SPREAD_M;
}

// Tracking constants (read by the patch tracker and the screen).
export const DRIFT_PX = 6; // a patch further than this from its prediction counts as drifted
export const LOST_AFTER = 3; // frames in a row without a match before a point is lost
export const PATCH_PX = 32; // side of the small image kept around each point
export const SEARCH_PX = 48; // how far from the prediction a match is looked for

const ANCHOR_KINDS = ['floor', 'raised'];
const mm = (v) => Math.round(v * 1000) / 1000 + 0;

/** Adds a point on the floor. Returns a new array; the input is untouched. */
export function addFloorPoint(points, { site, pixel, note }) {
  const point = {
    id: `k${points.length + 1}`,
    kind: 'floor',
    site: { x: site.x, y: site.y, z: site.z },
    pixel: { u: pixel.u, v: pixel.v },
    note: String(note ?? '').slice(0, MAX_NOTE),
  };
  return [...points, point];
}

/**
 * Moves a floor point to where it was put again (a dot dragged on the picture), keeping its id
 * and note. **The points raised above it go with it**, at the same heights, each to the pixel
 * `raisedPixels[id]` gives (projected by the caller, which knows the camera). Null when the id
 * is not a floor point.
 */
export function moveFloorPoint(points, id, { site, pixel }, raisedPixels = {}) {
  const base = points.find((p) => p.id === id && p.kind === 'floor');
  if (!base) return null;
  return points.map((p) => {
    if (p.id === id) return { ...p, site: { x: site.x, y: site.y, z: site.z }, pixel: { u: pixel.u, v: pixel.v } };
    if (p.kind === 'raised' && p.baseId === id) {
      const heightM = p.site.y - base.site.y;
      const at = raisedPixels[p.id] ?? p.pixel;
      return { ...p, site: { x: site.x, y: mm(site.y + heightM), z: site.z }, pixel: { u: at.u, v: at.v } };
    }
    return p;
  });
}

/** Adds a point straight above an existing floor point. Null when the base is missing or heightM <= 0. */
export function addRaisedPoint(points, baseId, heightM, pixel) {
  const base = points.find((p) => p.id === baseId && p.kind === 'floor');
  if (!base || !Number.isFinite(heightM) || heightM <= 0) return null;
  const point = {
    id: `k${points.length + 1}`,
    kind: 'raised',
    baseId,
    site: { x: base.site.x, y: mm(base.site.y + heightM), z: base.site.z },
    pixel: { u: pixel.u, v: pixel.v },
    note: '',
  };
  return [...points, point];
}

// True when every (x, z) lies within tol of one line (the line through the farthest pair).
function allOnOneLine(xz, tol) {
  if (xz.length < 3) return false;
  let a = xz[0];
  let b = xz[1];
  let far = -1;
  for (let i = 0; i < xz.length; i++) {
    for (let j = i + 1; j < xz.length; j++) {
      const d = Math.hypot(xz[i].x - xz[j].x, xz[i].z - xz[j].z);
      if (d > far) { far = d; a = xz[i]; b = xz[j]; }
    }
  }
  if (far < 1e-9) return true;
  return xz.every((p) => Math.abs((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x)) / far <= tol);
}

/**
 * Whether a set of fixed points can be decided. Only anchors count ('floor' and 'raised'); a
 * 'scale' point (a floor corner clicked only for the scale) never does. `tooClose` lists the
 * anchors (by index in `points`) under `minSpreadM` from another (spreadFor), a raised point
 * and its own base excepted.
 *
 * @returns {{ tooFew: boolean, collinear: boolean, tooClose: number[], decidable: boolean }}
 */
export function pointProblems(points, minSpreadM = MIN_SPREAD_M) {
  const anchors = points.map((p, index) => ({ p, index })).filter(({ p }) => ANCHOR_KINDS.includes(p.kind));
  const tooFew = anchors.length < MIN_ANCHORS;
  const collinear = allOnOneLine(anchors.filter(({ p }) => p.kind === 'floor').map(({ p }) => p.site), COLLINEAR_M);
  // A raised point stands straight above its base by design: that pair is never "too close"
  const ownBase = (a, b) => a.baseId === b.id || b.baseId === a.id;
  const tooClose = anchors
    .filter(({ p, index }) => anchors.some((o) => o.index !== index && !ownBase(p, o.p)
      && Math.hypot(p.site.x - o.p.site.x, p.site.y - o.p.site.y, p.site.z - o.p.site.z) < minSpreadM))
    .map(({ index }) => index);
  return { tooFew, collinear, tooClose, decidable: !tooFew && !collinear && tooClose.length === 0 };
}

/** The quality record of a line-up. By eye there is no residual to report. */
export function lineup({ method, residualPx, residualM, at }) {
  const eye = method === 'eye';
  return { method, residualPx: eye ? null : (residualPx ?? null), residualM: eye ? null : (residualM ?? null), at };
}

/** The message key (and params) that says how good a line-up is. */
export function lineupWords(l) {
  if (l.method === 'eye') return { key: 'lineup.eye' };
  const cm = Number.isFinite(l.residualM) ? (l.residualM * 100).toFixed(1) : '?';
  return { key: l.method === 'cameraInfo' ? 'lineup.cameraInfo' : 'lineup.tracked', params: { cm } };
}
