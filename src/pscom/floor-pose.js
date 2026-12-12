// Copied from app/src/floor-pose.js of ps-com (commit 533b010).
// Copied 2026-12-12, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * How a fixed camera looks at a floor, in the few numbers a person can set by eye.
 *
 * The floor frame (or a grid) is laid on the floor in the picture from the start, and the person
 * moves it until it sits on the real floor: how far down the camera looks, how high it is, how wide its lens is,
 * whether it is tilted. That is all a fixed camera's place comes to, once the world is taken
 * from the camera's side: **the camera is above the origin at its height, looking along −z**,
 * and where things are on the floor is a frame laid on it (an origin and a heading, the same
 * frame AR builds from its two markers — roundtrip.js). They are set with the icons on the
 * floor frame (frame-handles.js).
 *
 * **Touches neither the DOM nor three.** Angles are in degrees where a person sets them.
 */

/** Where it starts: a camera a little above head height, looking down at a room. */
export const DEFAULT_POSE = { fovDeg: 60, pitchDeg: 30, rollDeg: 0, heightM: 2.5 };

/** What each number may be. A camera looking level or straight down has no floor grid to match. */
export const POSE_LIMITS = {
  fovDeg: [15, 120],
  pitchDeg: [2, 88],
  rollDeg: [-30, 30],
  heightM: [0.2, 60],
};

const RAD = Math.PI / 180;
const clamp = (value, [low, high]) => Math.min(high, Math.max(low, value));

/** A pose with every number inside its limits; one that is not a number falls back to the default. */
export function clampPose(pose) {
  const out = {};
  for (const key of Object.keys(DEFAULT_POSE)) {
    const value = Number(pose?.[key]);
    out[key] = clamp(Number.isFinite(value) ? value : DEFAULT_POSE[key], POSE_LIMITS[key]);
  }
  return out;
}

/** The floor point the middle of the picture looks at. */
export function centreOnFloor(pose) {
  return { x: 0, y: 0, z: -pose.heightM / Math.tan(pose.pitchDeg * RAD) };
}

/** The frame to start from: its origin where the middle of the picture meets the floor, heading across the picture. */
export function defaultFrame(pose) {
  return { origin: centreOnFloor(pose), yaw: 0 };
}

/**
 * Where a world floor point `{x, z}` lands for the camera of `pose` (above the origin, looking
 * along −z, pitched down, then rolled about its view) on a picture `aspect` wide per unit high:
 * `{ x, y }` from −1 to 1 across it (y up), and `depth` [m] in front of the camera (≤ 0 behind it).
 */
export function projectFloor(pose, aspect, point) {
  const pitch = pose.pitchDeg * RAD;
  const roll = (pose.rollDeg ?? 0) * RAD;
  const dy = -pose.heightM;
  const y1 = dy * Math.cos(pitch) - point.z * Math.sin(pitch);
  const depth = -(dy * Math.sin(pitch) + point.z * Math.cos(pitch));
  const x2 = point.x * Math.cos(roll) + y1 * Math.sin(roll);
  const y2 = -point.x * Math.sin(roll) + y1 * Math.cos(roll);
  const half = Math.tan((pose.fovDeg * RAD) / 2);
  return { x: x2 / depth / (half * aspect), y: y2 / depth / half, depth };
}

/** How far up the starting height may be doubled before it is given up and the limit taken. */
const FIT_STEPS = 40;

/**
 * Where to start lining up a floor `siteQuad` (site `{x, z}` corners): **its centre under the
 * middle of the picture**, heading across it, and the camera (`pose`'s look-down and lens, level)
 * as high as needs be for all four corners to be in front of it and inside the picture, `margin`
 * of it in from each side — but no lower than `pose` has it, nor higher than the limit. A large
 * floor started from its corner 1 used to reach behind the camera, and then could not be taken
 * hold of. The screen passes the recording's floor, or with none the grid's square, so both
 * start wholly in view. Given no quad at all (fewer than three corners), `defaultFrame(pose)`.
 * Returns `{ pose, frame }`.
 */
export function fitStart(siteQuad, pose, aspect, margin = 0.08) {
  if (!Array.isArray(siteQuad) || siteQuad.length < 3) return { pose, frame: defaultFrame(pose) };
  const centre = {
    x: siteQuad.reduce((sum, p) => sum + p.x, 0) / siteQuad.length,
    z: siteQuad.reduce((sum, p) => sum + p.z, 0) / siteQuad.length,
  };
  const level = { ...pose, rollDeg: 0 };
  const bound = 1 - 2 * margin;
  const at = (heightM) => {
    const tried = { ...level, heightM };
    const middle = centreOnFloor(tried);
    const frame = { origin: { x: middle.x - centre.x, y: 0, z: middle.z - centre.z }, yaw: 0 };
    const fits = siteQuad.every((c) => {
      const p = projectFloor(tried, aspect, { x: frame.origin.x + c.x, z: frame.origin.z + c.z });
      return p.depth > 0 && Math.abs(p.x) <= bound && Math.abs(p.y) <= bound;
    });
    return { pose: tried, frame, fits };
  };

  const [, highest] = POSE_LIMITS.heightM;
  let low = clampPose(level).heightM;
  if (at(low).fits) return strip(at(low));
  // Doubling until it fits, then halving the gap: a frame shrinks towards its centre as the camera rises
  let high = low;
  for (let i = 0; i < FIT_STEPS && high < highest; i++) {
    high = Math.min(highest, high * 2);
    if (at(high).fits) break;
    low = high;
  }
  if (!at(high).fits) return strip(at(highest));
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (at(mid).fits) high = mid; else low = mid;
  }
  return strip(at(high));
}

const strip = ({ pose, frame }) => ({ pose, frame });
