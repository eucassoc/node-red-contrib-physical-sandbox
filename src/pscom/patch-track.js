// Copied from app/src/patch-track.js of ps-com (commit 533b010).
// Copied 2026-12-12, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
// Follow the small grey picture around each fixed point from frame to frame, by
// normalised cross-correlation (NCC). Pure: typed arrays and numbers only.
import { PATCH_PX, SEARCH_PX, DRIFT_PX, LOST_AFTER } from './fixed-points.js';

export const MATCH_MIN = 0.6; // lowest NCC score that still counts as "the same picture"
const FLAT_STD = 2; // a patch flatter than this (grey levels) cannot be told apart from its surroundings

/** RGBA bytes to one grey byte per pixel (0.299 R + 0.587 G + 0.114 B, rounded). */
export function toGray(rgba, width, height) {
  const n = width * height;
  const out = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    out[i] = Math.round(0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]);
  }
  return out;
}

/**
 * Cut a size x size square centred on the integer pixel nearest (u, v). The square
 * covers [c - size/2, c + size/2) on each axis. Returns null when it would leave the
 * picture or when it is too flat to be found again (std < 2).
 */
export function takePatch(gray, width, height, u, v, size = PATCH_PX) {
  const half = size >> 1;
  const x0 = Math.round(u) - half;
  const y0 = Math.round(v) - half;
  if (x0 < 0 || y0 < 0 || x0 + size > width || y0 + size > height) return null;
  const data = new Uint8Array(size * size);
  let sum = 0;
  let sumSq = 0;
  for (let y = 0; y < size; y++) {
    const row = (y0 + y) * width + x0;
    for (let x = 0; x < size; x++) {
      const g = gray[row + x];
      data[y * size + x] = g;
      sum += g;
      sumSq += g * g;
    }
  }
  const n = size * size;
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  if (std < FLAT_STD) return null;
  return { size, data, mean, std };
}

// NCC of the patch against the window whose centre is (cu, cv); 0 for a flat window.
function nccAt(gray, width, patch, cu, cv) {
  const { size, data, mean: pm, std: ps } = patch;
  const half = size >> 1;
  const x0 = cu - half;
  const y0 = cv - half;
  let sw = 0;
  let sww = 0;
  let spw = 0;
  for (let y = 0; y < size; y++) {
    const row = (y0 + y) * width + x0;
    const prow = y * size;
    for (let x = 0; x < size; x++) {
      const w = gray[row + x];
      sw += w;
      sww += w * w;
      spw += data[prow + x] * w;
    }
  }
  const n = size * size;
  const wm = sw / n;
  const wvar = sww / n - wm * wm;
  if (wvar <= 1e-9 || ps <= 0) return 0;
  const cov = spw / n - pm * wm;
  const score = cov / (ps * Math.sqrt(wvar));
  return score > 1 ? 1 : score < -1 ? -1 : score;
}

// Vertex offset of the parabola through three equally spaced scores, limited to +-0.5.
function parabola(a, b, c) {
  const d = a - 2 * b + c;
  if (d >= -1e-12) return 0; // not a peak
  const off = 0.5 * (a - c) / d;
  return off > 0.5 ? 0.5 : off < -0.5 ? -0.5 : off;
}

/**
 * Look for the patch within +-radius pixels of `around`, over integer centres clipped
 * to where the patch fits. Returns the best centre refined to sub-pixel by a parabola
 * through the scores either side of the peak, and its NCC score (-1..1).
 */
export function findPatch(gray, width, height, patch, around, radius = SEARCH_PX) {
  const half = patch.size >> 1;
  const minU = Math.max(half, Math.round(around.u) - radius);
  const maxU = Math.min(width - patch.size + half, Math.round(around.u) + radius);
  const minV = Math.max(half, Math.round(around.v) - radius);
  const maxV = Math.min(height - patch.size + half, Math.round(around.v) + radius);
  if (minU > maxU || minV > maxV) return { u: around.u, v: around.v, score: -1 };
  let best = -2;
  let bu = minU;
  let bv = minV;
  for (let cv = minV; cv <= maxV; cv++) {
    for (let cu = minU; cu <= maxU; cu++) {
      const s = nccAt(gray, width, patch, cu, cv);
      if (s > best) { best = s; bu = cu; bv = cv; }
    }
  }
  let u = bu;
  let v = bv;
  // Only interpolate when both neighbours exist inside the searched range.
  if (bu > minU && bu < maxU) {
    u += parabola(nccAt(gray, width, patch, bu - 1, bv), best, nccAt(gray, width, patch, bu + 1, bv));
  }
  if (bv > minV && bv < maxV) {
    v += parabola(nccAt(gray, width, patch, bu, bv - 1), best, nccAt(gray, width, patch, bu, bv + 1));
  }
  return { u, v, score: best };
}

/**
 * Find every tracked point in a new grey frame, searching around where it was last seen.
 * tracked: [{ id, patch, last: {u, v} }]. found is true when score >= MATCH_MIN.
 */
export function trackPoints(gray, width, height, tracked) {
  return tracked.map(({ id, patch, last }) => {
    const hit = findNearFirst(gray, width, height, patch, last);
    return { id, u: hit.u, v: hit.v, score: hit.score, found: hit.score >= MATCH_MIN };
  });
}

/** How far from where a point was last seen it is looked for first [px]. */
export const NEAR_PX = 8;
/** A match this good near where it was is taken without searching further. */
export const SURE_SCORE = 0.9;

/**
 * **Near where it was first, the whole search window only when that fails.** A camera that has
 * not moved finds every point within a pixel or two, and a search of ±SEARCH_PX for each point
 * holds the page for tens of milliseconds twice a second (a replay over the picture stutters).
 * The near look is taken only when it is sure (SURE_SCORE) and its peak is inside the near
 * window, not on its edge, which is where a point that moved further would leave it.
 */
function findNearFirst(gray, width, height, patch, last) {
  const near = findPatch(gray, width, height, patch, last, NEAR_PX);
  const inside = Math.abs(near.u - last.u) < NEAR_PX - 1 && Math.abs(near.v - last.v) < NEAR_PX - 1;
  if (near.score >= SURE_SCORE && inside) return near;
  return findPatch(gray, width, height, patch, last);
}

/**
 * Fold one round of trackPoints results into the running state.
 *
 * State shape (the contract with the screen):
 *   prev = { ref: Record<id, {u, v}>, lostStreak: Record<id, number> }
 * `ref` holds each point's pixel position at line-up time; it is passed through
 * unchanged, and the caller replaces it after re-solving the pose. `prev` may be
 * null/undefined on the first call (then every streak starts at 0 and ref is empty).
 *
 * Returns { lostIds, maxShiftPx, moved, lostStreak, ref }:
 *  - lostStreak[id] counts frames in a row without a match (reset to 0 on a match)
 *  - lostIds are the ids whose streak is at least LOST_AFTER
 *  - maxShiftPx is the largest distance of a found point from its ref (0 if none)
 *  - moved is maxShiftPx > DRIFT_PX
 * The result can be fed back in as the next `prev`.
 */
export function driftState(prev, results) {
  const ref = (prev && prev.ref) || {};
  const before = (prev && prev.lostStreak) || {};
  const lostStreak = {};
  const lostIds = [];
  let maxShiftPx = 0;
  for (const r of results) {
    const streak = r.found ? 0 : (before[r.id] || 0) + 1;
    lostStreak[r.id] = streak;
    if (streak >= LOST_AFTER) lostIds.push(r.id);
    const at = ref[r.id];
    if (r.found && at) {
      const d = Math.hypot(r.u - at.u, r.v - at.v);
      if (d > maxShiftPx) maxShiftPx = d;
    }
  }
  return { lostIds, maxShiftPx, moved: maxShiftPx > DRIFT_PX, lostStreak, ref };
}
