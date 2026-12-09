// Copied from app/src/drive.js of ps-com (commit 43e0642).
// Copied 2026-12-09, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * Driving for robots with wheels.
 *
 * Same idea as gait.js — phase follows distance travelled, not time — but for wheels that is
 * exact rather than an approximation. Rotation = distance / radius holds as long as there is
 * no slip; it is not a procedure that merely looks right, as a leg's gait is.
 *
 * Turning on the spot is handled. On a differential drive the wheels run opposite ways by
 * half the track width, so they turn correctly even when only turning.
 */

/**
 * The wheels, per robot.
 *
 * spin ... the sign of the joint angle per metre forward. Decided by the URDF's <axis> and
 *          the origin's rpy. Scout's wheel meshes are mounted flipped 180 degrees left to
 *          right, so the same "forward" takes opposite joint-angle signs on each side.
 * turn ... which way a wheel travels in a left turn. The left wheel goes back (-1), the right
 *          comes forward (+1).
 */
const WHEELS = {
  delivery: {
    radius: 0.06137,      // The contact sphere's radius in the SDF
    halfTrack: 0.26,      // Half of the 520 mm track
    joints: [
      // Our own URDF. Axis +Y on both sides, no rotation in origin.
      { name: 'joint_tire_left', spin: 1, turn: -1 },
      { name: 'joint_tire_right', spin: 1, turn: 1 },
    ],
  },
  serving: {
    radius: 0.056,        // Measured from FatWheel (112 mm diameter)
    halfTrack: 0.21,      // Half of the 420 mm track
    joints: [
      // The body is like delivery's: axis +Y, no rotation in origin.
      { name: 'joint_tire_left', spin: 1, turn: -1 },
      { name: 'joint_tire_right', spin: 1, turn: 1 },
    ],
  },
  tiago: {
    radius: 0.0985,       // wheel_radius from pmb2_controller_configuration
    halfTrack: 0.2022,    // Half of that file's wheel_separation, 0.4044
    joints: [
      // Upstream's axis is (0,0,1), but both sides carry origin rpy (-pi/2,0,0), so the
      // effective axis of rotation points along +Y on both. Same treatment as delivery.
      { name: 'wheel_left_joint', spin: 1, turn: -1 },
      { name: 'wheel_right_joint', spin: 1, turn: 1 },
    ],
  },
  scout: {
    radius: 0.165,        // Measured from the wheel mesh (330 mm diameter)
    halfTrack: 0.29153,   // The URDF's wheel position, y = +/-0.29153
    joints: [
      // Upstream's URDF has axis (0,-1,0). Only the right side's origin rpy is (3.14,0,0),
      // flipping it, so the effective axes of rotation point opposite ways.
      { name: 'front_left_wheel', spin: -1, turn: -1 },
      { name: 'rear_left_wheel', spin: -1, turn: -1 },
      { name: 'front_right_wheel', spin: 1, turn: 1 },
      { name: 'rear_right_wheel', spin: 1, turn: 1 },
    ],
  },
};

/**
 * A `wheels` block a robot's profile may carry (exported into its data/<id>.json), for a robot
 * that is not in the table above — one that lives only in a local checkout, say. The shape is
 * the table's: `{ radius, halfTrack, joints: [{ name, spin, turn, radius? }] }`, a joint's own
 * `radius` standing in for the common one (a tractor's front and rear wheels differ). Anything
 * malformed is ignored, so a bad profile leaves the wheels still rather than sending NaN into
 * the joints.
 */
export function wheelsFromData(data) {
  const w = data?.wheels;
  if (!w || typeof w !== 'object' || !Array.isArray(w.joints) || w.joints.length === 0) return null;
  const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (!positive(w.radius) || !positive(w.halfTrack)) return null;
  const joints = [];
  for (const j of w.joints) {
    if (!j || typeof j.name !== 'string' || !j.name) return null;
    if (j.spin !== 1 && j.spin !== -1) return null;
    if (j.turn !== 1 && j.turn !== -1) return null;
    if (j.radius !== undefined && !positive(j.radius)) return null;
    joints.push({ name: j.name, spin: j.spin, turn: j.turn, ...(j.radius !== undefined ? { radius: j.radius } : {}) });
  }
  return { radius: w.radius, halfTrack: w.halfTrack, joints };
}

export class Drive {
  /**
   * @param {string} robotId
   * @param {object} [data]  the robot's data/<id>.json, for a `wheels` block (wheelsFromData)
   */
  constructor(robotId, data = null) {
    this.id = robotId;
    this.spec = WHEELS[robotId] ?? wheelsFromData(data);
    this.supported = this.spec !== null;

    /** Joint name to accumulated rotation [rad]. */
    this.angles = new Map();
    if (this.spec) {
      for (const wheel of this.spec.joints) this.angles.set(wheel.name, 0);
    }
  }

  /** The rest pose. Wheels have no way of standing, so just return everything to zero. */
  applyStance(robot) {
    if (!this.supported) return;

    for (const wheel of this.spec.joints) {
      this.angles.set(wheel.name, 0);
      robot.setJoint(wheel.name, 0);
    }
  }

  /**
   * @param {number} forward how far it moved forward this frame [m]
   * @param {number} turn    how far it turned this frame [rad] (left is positive)
   */
  update(robot, forward, turn, dt) {   // eslint-disable-line no-unused-vars
    if (!this.supported) return;

    const { radius, halfTrack, joints } = this.spec;

    for (const wheel of joints) {
      // How far each wheel actually travels. The turn's share comes out with half the track
      // width as the lever arm.
      //
      // **Scout's front and rear wheels still slip at the contact patch with this alone.**
      // With four wheels a wheelbase apart (x = +/-0.249), turning on the spot always leaves a
      // component across the direction the wheels roll. About 5 mm for a 0.02 rad turn.
      // That is exactly what real skid steer does; it is not an error to remove. Turning only
      // the rolling component is the correct thing.
      const travel = forward + wheel.turn * turn * halfTrack;

      const angle = this.angles.get(wheel.name) + wheel.spin * (travel / (wheel.radius ?? radius));
      this.angles.set(wheel.name, angle);
      robot.setJoint(wheel.name, angle);
    }
  }
}

/**
 * Whether this robot drives on wheels: it is in the table, or its data carries a usable
 * `wheels` block. mover-rig.js uses it to choose between Gait and Drive.
 */
export function hasWheels(robotId, data = null) {
  return robotId in WHEELS || wheelsFromData(data) !== null;
}
