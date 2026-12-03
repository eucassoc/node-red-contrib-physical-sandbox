// Copied from app/src/drive-defaults.js of ps-com (commit d9bf4a9).
// Copied 2026-12-03, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * How a machine drives, when its profile does not say.
 *
 * Every machine carries a `locomotion`; few carry a turning radius or a yaw rate. This table
 * fills the gap so a machine with no figures still drives like its kind, and the path it is
 * given says so (`defaults: true`) — a guess is fine as long as the screen calls it one, the
 * same rule fording.js keeps for water.
 *
 * The rows live here and nowhere else. drive-path.js knows nothing of locomotion; it takes
 * a finished spec.
 */

/** Per locomotion: how it steers and the ceilings it drives under. Metres, seconds, radians. */
export const DEFAULTS = Object.freeze({
  WheeledDifferential: { steering: 'differential', minTurnRadiusM: 0, maxLinearVel: 0.7, maxLinearAcc: 1.0, maxYawRate: 1.0, maxYawAcc: 2.0 },
  QuadrupedLegged:     { steering: 'differential', minTurnRadiusM: 0, maxLinearVel: 0.7, maxLinearAcc: 1.0, maxYawRate: 1.0, maxYawAcc: 2.0 },
  BipedLegged:         { steering: 'differential', minTurnRadiusM: 0, maxLinearVel: 0.5, maxLinearAcc: 0.8, maxYawRate: 0.8, maxYawAcc: 1.5 },
  // A drone yaws on the spot before it sets off, quickly; while flying its heading follows the way it goes
  Flying:              { steering: 'omni',         minTurnRadiusM: 0, maxLinearVel: 1.0, maxLinearAcc: 1.0, maxYawRate: 2.0, maxYawAcc: 4.0 },
  // minTurnRadiusM comes from the footprint (or ACKERMANN_FALLBACK_RADIUS_M); a car cannot turn on the spot
  WheeledAckermann:    { steering: 'ackermann',    minTurnRadiusM: null, maxLinearVel: 1.0, maxLinearAcc: 1.0, maxYawRate: Infinity, maxYawAcc: Infinity },
});

/** Sideways acceleration a machine is driven through an arc at, unless its profile says. */
export const LATERAL_ACC_DEFAULT = 1.0;

/** A car-like machine turns in about 1.2 lengths; with no length known, 2 m. */
export const ACKERMANN_RADIUS_PER_LENGTH = 1.2;
export const ACKERMANN_FALLBACK_RADIUS_M = 2.0;

const FIELDS = ['steering', 'minTurnRadiusM', 'maxLinearVel', 'maxLinearAcc', 'maxYawRate', 'maxYawAcc'];

/** minTurnRadiusM alone allows 0 (a machine that pivots on the spot); every other figure here must be > 0. */
const ALLOW_ZERO_FIELDS = new Set(['minTurnRadiusM']);

/**
 * A `motion` figure only overrides the table row when it is a real, usable number — profiles
 * are public and editable, and a 0 or negative figure in a speed/acceleration field sends NaN
 * into the poses and the robot vanishes.
 */
function motionOverride(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value > 0 || (ALLOW_ZERO_FIELDS.has(field) && value === 0) ? value : undefined;
}

/**
 * The driving spec for a machine: the table row for its locomotion, with whatever its own
 * `motion` gives written over it, field by field.
 *
 * @param {{ locomotion?: string, motion?: object } | null} machine  the web data/<id>.json
 * @returns {object | null}  null when the machine does not move
 */
export function driveSpecOf(machine) {
  const row = DEFAULTS[machine?.locomotion];
  if (!row) return null;

  const motion = machine.motion ?? {};
  const spec = { ...row };
  for (const field of FIELDS) {
    if (field === 'steering') {
      if (motion[field] !== undefined && motion[field] !== null) spec[field] = motion[field];
      continue;
    }
    const value = motionOverride(motion[field], field);
    if (value !== undefined) spec[field] = value;
  }

  const footprint = motion.footprint?.lengthM > 0 && motion.footprint?.widthM > 0
    ? { lengthM: motion.footprint.lengthM, widthM: motion.footprint.widthM }
    : null;

  if (spec.minTurnRadiusM === null) {
    spec.minTurnRadiusM = footprint ? footprint.lengthM * ACKERMANN_RADIUS_PER_LENGTH : ACKERMANN_FALLBACK_RADIUS_M;
  }

  return {
    ...spec,
    maxLateralAcc: motionOverride(motion.maxLateralAcc, 'maxLateralAcc') ?? LATERAL_ACC_DEFAULT,
    footprint,
    // "Registered" means the profile says how it steers. Speeds alone do not make it registered
    defaults: motion.steering === undefined || motion.steering === null,
  };
}
