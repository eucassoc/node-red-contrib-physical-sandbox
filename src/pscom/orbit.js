// Copied from app/src/orbit.js of ps-com (commit 1d3806c).
// Copied 2026-12-15, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * An orbit camera's numbers: where it looks (`target`), which way round and how high (`azimuth`,
 * `elevation` in radians) and how far off (`distance` in metres). **Touches neither three nor the
 * DOM**: the stage's empty background (video-view.js) drives its camera from it, and the catalog's
 * pages do too: the machine and object viewer (lp/assets/catalog/viewer.js) and the record's replay
 * (lp/assets/catalog/stage-replay.js), from the copy under /assets/catalog/app/. So a drag and a
 * wheel feel the same everywhere.
 */

/** How far the eye may sit from the target [m]: close enough for a tabletop arm, far enough for a yard. */
export const DISTANCE_LIMITS = Object.freeze({ min: 0.2, max: 60 });

/** How high the eye may look from: a little below the floor's edge, up to nearly straight down. */
export const ELEVATION_LIMITS = Object.freeze({ min: -0.1, max: 1.45 });

/** Radians of turn per pixel dragged sideways, and of lift per pixel dragged up or down. */
export const DRAG_TURN = 0.008;
export const DRAG_LIFT = 0.006;

/** How much one wheel notch of deltaY zooms: distance × exp(deltaY × this). */
export const WHEEL_ZOOM = 0.001;

const clamp = (value, { min, max }) => Math.min(max, Math.max(min, value));

/** An orbit as the stage starts: looking at a point a little above the floor's origin, from the front and above. */
export function defaultOrbit() {
  return { target: { x: 0, y: 0.6, z: 0 }, azimuth: 0.6, elevation: 0.5, distance: 6 };
}

/** The eye's place for an orbit: on the sphere round the target. */
export function orbitEye({ target, azimuth, elevation, distance }) {
  const flat = Math.cos(elevation) * distance;
  return {
    x: target.x + Math.sin(azimuth) * flat,
    y: target.y + Math.sin(elevation) * distance,
    z: target.z + Math.cos(azimuth) * flat,
  };
}

/** The orbit after a drag of `dx`, `dy` pixels: dragging right turns the scene right, dragging up looks from higher. */
export function dragOrbit(orbit, dx, dy) {
  return {
    ...orbit,
    azimuth: orbit.azimuth - dx * DRAG_TURN,
    elevation: clamp(orbit.elevation + dy * DRAG_LIFT, ELEVATION_LIMITS),
  };
}

/** The orbit zoomed by a factor on its distance (> 1 moves away), within the limits. */
export function zoomOrbit(orbit, factor, limits = DISTANCE_LIMITS) {
  if (!(factor > 0)) return orbit;
  return { ...orbit, distance: clamp(orbit.distance * factor, limits) };
}

/** The limits on a public background (geo-background.js): a town, not a tabletop. */
export const WIDE_DISTANCE_LIMITS = Object.freeze({ min: 1, max: 600 });

/** Metres of ground a pixel of panning covers, per metre of the eye's distance. */
export const PAN_RATE = 0.0016;

/**
 * The orbit after the ground was grabbed and dragged `dx`, `dy` pixels (y down the screen): the
 * point looked at slides the other way over the ground, more the farther off the eye is.
 */
export function panOrbit(orbit, dx, dy) {
  const k = orbit.distance * PAN_RATE;
  const sin = Math.sin(orbit.azimuth), cos = Math.cos(orbit.azimuth);
  // the screen's right is (cos, 0, -sin); into the screen, along the ground, is (-sin, 0, -cos)
  return {
    ...orbit,
    target: {
      x: orbit.target.x - cos * dx * k - sin * dy * k,
      y: orbit.target.y,
      z: orbit.target.z + sin * dx * k - cos * dy * k,
    },
  };
}

/**
 * What a drag on nothing does: `'pan'` slides the ground, `'turn'` turns the view (dragOrbit).
 * **A plain drag moves over the ground and Shift-drag turns**, as on PLATEAU VIEW and Google Earth,
 * on a public background and on the bare floor alike (2026-12-10, the owner: first on a background
 * only, then everywhere), so whether there is a background is not asked.
 *
 * @param {{ shift: boolean }} drag
 */
export function dragKind({ shift }) {
  return shift ? 'turn' : 'pan';
}

/** The factor one wheel event zooms by: away from you (deltaY < 0) comes closer. */
export const wheelFactor = (deltaY) => Math.exp(deltaY * WHEEL_ZOOM);

/** How many of a robot's radius off the eye sits when it is brought to one, and the least of that [m]. */
export const FOCUS_SIZES = 12;
export const FOCUS_MIN_M = 4;

/**
 * The orbit brought to a robot standing at `at` (a spot on the floor), `radiusM` wide: it is what
 * is looked at, from as close as its size asks — never from farther than the eye already was, so
 * choosing one does not push the eye away. The turn and the height looked from stay.
 */
export function focusOrbit(orbit, at, radiusM, limits = DISTANCE_LIMITS) {
  const radius = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 0;
  const wanted = clamp(Math.max(FOCUS_MIN_M, radius * FOCUS_SIZES), limits);
  return {
    ...orbit,
    target: { x: at.x, y: at.y + defaultOrbit().target.y, z: at.z },
    distance: Math.min(orbit.distance, wanted),
  };
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * **The orbit a camera starts** (2026-12-15: a record keeps the camera its floor was decided with):
 * where it stood and where it looked. `camera` is `{ intr, extr }` (extr world→camera, +z ahead,
 * y down, in the stage's world, y up). The target is where its look meets the floor (`floorY`),
 * else 3 m ahead; the distance and the elevation are held to their limits. Null for no usable camera.
 */
export function orbitFromCamera(camera, floorY = 0, limits = DISTANCE_LIMITS) {
  const R = camera?.extr?.R;
  const t = camera?.extr?.t;
  if (!Array.isArray(R) || R.length !== 9 || !Array.isArray(t) || t.length !== 3 || ![...R, ...t].every(finite)) return null;
  // Where it stood (−Rᵀt) and which way it looked (its third row)
  const eye = [0, 1, 2].map((i) => -(R[i] * t[0] + R[3 + i] * t[1] + R[6 + i] * t[2]));
  const ahead = [R[6], R[7], R[8]];
  const along = ahead[1] < -1e-6 ? (floorY - eye[1]) / ahead[1] : -1;
  const reach = along > 0 ? along : 3;
  const target = { x: eye[0] + ahead[0] * reach, y: eye[1] + ahead[1] * reach, z: eye[2] + ahead[2] * reach };
  const dx = eye[0] - target.x;
  const dy = eye[1] - target.y;
  const dz = eye[2] - target.z;
  const span = Math.hypot(dx, dy, dz);
  return {
    target,
    azimuth: Math.atan2(dx, dz),
    elevation: clamp(Math.asin(span > 0 ? dy / span : 0), ELEVATION_LIMITS),
    distance: clamp(span, limits),
  };
}

/** Whether a camera lines up a picture of `size`: their sides keep the same ratio, within 1%. */
export function cameraFits(camera, size) {
  const w = camera?.intr?.width;
  const h = camera?.intr?.height;
  if (!finite(w) || !finite(h) || !(w > 0 && h > 0) || !size || !(size.width > 0 && size.height > 0)) return false;
  return Math.abs((w / h) / (size.width / size.height) - 1) <= 0.01;
}
