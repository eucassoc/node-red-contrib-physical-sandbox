// Copied from app/src/drive-speed.js of ps-com (commit d9bf4a9).
// Copied 2026-12-03, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * How fast a machine goes along its path: trapezoids under a ceiling and an acceleration.
 *
 * One shape serves everything — a straight, an arc (a lower ceiling), a pivot (the length is
 * an angle, the ceiling a yaw rate). Nothing here knows what a segment is.
 */

/**
 * A trapezoid (or triangle) covering `length` from speed vIn to vOut under vMax and acc.
 *
 * When the stretch is too short to get from vIn to vOut at all, the profile does what it can
 * and reports the average — a path is never refused for that, it is just quicker than the
 * machine's book says. speedLimits() keeps that from happening except at the ends.
 */
export function profile(length, vIn, vOut, vMax, acc) {
  if (length <= 0) return { length: 0, vIn, vOut, vPeak: Math.max(vIn, vOut), tAcc: 0, tCruise: 0, tDec: 0, duration: 0 };

  // The highest speed a triangle over this length can reach from vIn and still land on vOut
  const reachable = Math.sqrt((2 * acc * length + vIn * vIn + vOut * vOut) / 2);
  let vPeak = Math.min(vMax, reachable);

  if (vPeak < Math.max(vIn, vOut)) {
    // Cannot change speed enough within the length
    vPeak = Math.max(vIn, vOut);
    const average = (vIn + vOut) / 2 || vPeak;
    return { length, vIn, vOut, vPeak, tAcc: 0, tCruise: 0, tDec: 0, duration: length / average };
  }

  const tAcc = (vPeak - vIn) / acc;
  const tDec = (vPeak - vOut) / acc;
  const dAcc = (vIn + vPeak) / 2 * tAcc;
  const dDec = (vPeak + vOut) / 2 * tDec;
  const tCruise = Math.max(0, length - dAcc - dDec) / vPeak;
  return { length, vIn, vOut, vPeak, tAcc, tCruise, tDec, duration: tAcc + tCruise + tDec };
}

/** Distance covered t seconds into a profile. Clamped to [0, length]. */
export function distanceAt(p, t) {
  if (t <= 0 || p.length <= 0) return 0;
  if (t >= p.duration) return p.length;

  if (p.tAcc === 0 && p.tCruise === 0 && p.tDec === 0) return p.length * (t / p.duration);

  const accA = p.tAcc > 0 ? (p.vPeak - p.vIn) / p.tAcc : 0;
  if (t < p.tAcc) return p.vIn * t + accA * t * t / 2;
  const dAcc = (p.vIn + p.vPeak) / 2 * p.tAcc;

  if (t < p.tAcc + p.tCruise) return dAcc + p.vPeak * (t - p.tAcc);
  const dCruise = p.vPeak * p.tCruise;

  const td = t - p.tAcc - p.tCruise;
  const accD = p.tDec > 0 ? (p.vPeak - p.vOut) / p.tDec : 0;
  return Math.min(p.length, dAcc + dCruise + p.vPeak * td - accD * td * td / 2);
}

/** The speed an arc of this radius is driven at: the tightest of the three ceilings. */
export function arcSpeed(radius, { maxLinearVel, maxYawRate, maxLateralAcc }) {
  return Math.min(maxLinearVel, radius * maxYawRate, Math.sqrt(maxLateralAcc * radius));
}

/** Turning on the spot through an angle, as a trapezoid in yaw. */
export function pivotProfile(angleRad, { maxYawRate, maxYawAcc }) {
  return profile(Math.abs(angleRad), 0, 0, maxYawRate, maxYawAcc);
}

/**
 * Boundary speeds for a chain of distance segments, each with its own ceiling.
 *
 * Forward pass: no faster than the previous boundary allows under acc. Backward pass: no
 * faster than the next boundary can be reached from. Every boundary also sits under both
 * neighbouring ceilings.
 *
 * @param {{ length: number, vMax: number }[]} caps
 * @returns {number[]}  caps.length + 1 speeds
 */
export function speedLimits(caps, acc, vStart, vEnd) {
  const n = caps.length;
  const v = new Array(n + 1);
  v[0] = Math.min(vStart, caps[0]?.vMax ?? vStart);
  for (let i = 1; i <= n; i++) {
    const cap = Math.min(caps[i - 1].vMax, caps[i]?.vMax ?? Infinity);
    v[i] = Math.min(cap, Math.sqrt(v[i - 1] ** 2 + 2 * acc * caps[i - 1].length));
  }
  v[n] = Math.min(v[n], vEnd);
  for (let i = n - 1; i >= 0; i--) {
    v[i] = Math.min(v[i], Math.sqrt(v[i + 1] ** 2 + 2 * acc * caps[i].length));
  }
  return v;
}
