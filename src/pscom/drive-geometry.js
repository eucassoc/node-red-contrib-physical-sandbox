// Copied from app/src/drive-geometry.js of ps-com (commit d9bf4a9).
// Copied 2026-12-03, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * The geometry of a corner: which way the legs go, how sharp the turn is, and the circular
 * arc that rounds it.
 *
 * Plain numbers in the XZ plane. **The frame is three's**: Y up, yaw about +Y, heading zero
 * faces -Z, forward = (-sin yaw, -cos yaw). app.js and the site frame both use it, so a path
 * built here is right in either. Nothing here touches the DOM or three.
 */

/** Fold an angle into (-π, π]. */
export function wrapAngle(rad) {
  let a = rad % (2 * Math.PI);
  if (a <= -Math.PI) a += 2 * Math.PI;
  if (a > Math.PI) a -= 2 * Math.PI;
  return a;
}

/** The yaw that faces from `from` toward `to`. */
export function headingOf(from, to) {
  return Math.atan2(-(to.x - from.x), -(to.z - from.z));
}

/** Unit vector a machine at this yaw drives along. */
export function forwardOf(yaw) {
  return { x: -Math.sin(yaw), z: -Math.cos(yaw) };
}

/** Unit vector on the side a positive yaw turns toward: (uz, -ux) of the forward vector. */
export function positiveSideOf(yaw) {
  const f = forwardOf(yaw);
  return { x: f.z, z: -f.x };
}

/**
 * A corner between two legs.
 *
 * @returns {{ headingIn: number, headingOut: number, turnRad: number, lenIn: number, lenOut: number }}
 *   turnRad is signed: positive turns toward the positive side (a left turn when facing -Z)
 */
export function cornerOf(prev, corner, next) {
  const headingIn = headingOf(prev, corner);
  const headingOut = headingOf(corner, next);
  return {
    headingIn,
    headingOut,
    turnRad: wrapAngle(headingOut - headingIn),
    lenIn: Math.hypot(corner.x - prev.x, corner.z - prev.z),
    lenOut: Math.hypot(next.x - corner.x, next.z - corner.z),
  };
}

/**
 * The largest radius whose tangent points stay within half of each adjacent leg, so two
 * neighbouring corners never fight over the same stretch. A reversal fits nothing.
 */
export function fitRadius({ turnRad, lenIn, lenOut }) {
  const half = Math.abs(turnRad) / 2;
  if (half >= Math.PI / 2 - 1e-6) return 0;
  if (half < 1e-9) return Infinity;
  return (Math.min(lenIn, lenOut) / 2) / Math.tan(half);
}

/**
 * The arc of the given radius tangent to both legs of a corner.
 *
 * The tangent length from the corner is R·tan(|θ|/2). The centre lies at the entry, one
 * radius toward the inside of the turn.
 */
export function arcAt({ headingIn, turnRad }, corner, radius) {
  const half = Math.abs(turnRad) / 2;
  const tangentM = radius * Math.tan(half);
  const fIn = forwardOf(headingIn);
  const fOut = forwardOf(headingIn + turnRad);
  const entry = { x: corner.x - fIn.x * tangentM, z: corner.z - fIn.z * tangentM };
  const exit = { x: corner.x + fOut.x * tangentM, z: corner.z + fOut.z * tangentM };
  const side = positiveSideOf(headingIn);
  const sign = Math.sign(turnRad) || 1;
  const center = { x: entry.x + side.x * radius * sign, z: entry.z + side.z * radius * sign };
  return { entry, exit, center, radius, headingIn, turnRad, lengthM: radius * Math.abs(turnRad), tangentM };
}

/** The pose `s` metres along an arc from its entry. Heading turns with the arc. */
export function pointOnArc(arc, s) {
  const sign = Math.sign(arc.turnRad) || 1;
  const yaw = arc.headingIn + sign * (s / arc.radius);
  const side = positiveSideOf(yaw);
  return {
    x: arc.center.x - side.x * arc.radius * sign,
    z: arc.center.z - side.z * arc.radius * sign,
    yaw,
  };
}
