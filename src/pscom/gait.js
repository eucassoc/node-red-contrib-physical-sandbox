// Copied from app/src/gait.js of ps-com (commit 43e0642).
// Copied 2026-12-09, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * The gait for robots with legs.
 *
 * This is **procedural animation meant to be seen**, not a physics simulation. The point of
 * this viewer is to show, at true scale, that something this size fits on your site, so
 * balance and the fidelity of the walk are out of scope.
 *
 * Phase advances with distance travelled. Advance it with time and the feet skate across the
 * ground whenever the robot moves slowly.
 */

/** How far one step carries [m]. A longer stride than this looks like sliding. */
const STRIDE = {
  g1: 0.62,
  go2: 0.42,
};

const STANCE = {
  g1: {
    left_hip_pitch_joint: -0.10, left_knee_joint: 0.22, left_ankle_pitch_joint: -0.12,
    right_hip_pitch_joint: -0.10, right_knee_joint: 0.22, right_ankle_pitch_joint: -0.12,
  },
  go2: {
    FL_thigh_joint: 0.80, FL_calf_joint: -1.60,
    FR_thigh_joint: 0.80, FR_calf_joint: -1.60,
    RL_thigh_joint: 0.80, RL_calf_joint: -1.60,
    RR_thigh_joint: 0.80, RR_calf_joint: -1.60,
  },
};

/** Quadrupeds trot. Diagonal pairs move in phase. */
const GO2_PHASE = { FL: 0, RR: 0, FR: Math.PI, RL: Math.PI };

export class Gait {
  constructor(robotId) {
    this.id = robotId;
    this.supported = robotId === 'g1' || robotId === 'go2';
    this.phase = 0;

    /** Last frame's amplitude. Interpolated so stopping does not snap to standing rigid. */
    this.amplitude = 0;
  }

  /** Apply the reference standing pose. Used right after loading and when stopped. */
  applyStance(robot) {
    if (!this.supported) return;

    for (const [name, value] of Object.entries(STANCE[this.id])) {
      robot.setJoint(name, value);
    }
  }

  /**
   * Shaped like Drive in drive.js. app.js holds one or the other depending on the robot, and
   * the caller does not tell them apart.
   *
   * @param {number} forward how far it moved forward this frame [m]
   * @param {number} turn    how far it turned this frame [rad] (left is positive)
   */
  update(robot, forward, turn, dt) {
    if (!this.supported) return;

    // Keep the legs moving while only turning. Stopping them looks like sliding on the spot.
    // 0.3 is a coefficient chosen by eye, not one that falls out of the kinematics — in
    // contrast to wheels (Drive), where this comes exactly from the track width.
    const distance = forward + Math.abs(turn) * 0.3;

    const stride = STRIDE[this.id];
    this.phase = (this.phase + (distance / stride) * Math.PI * 2) % (Math.PI * 2);

    // Raise the amplitude while moving, lower it when stopped. Smooths the change.
    const moving = distance > 1e-5;
    const target = moving ? 1 : 0;
    this.amplitude += (target - this.amplitude) * Math.min(1, dt * 8);

    if (this.amplitude < 1e-3) {
      this.applyStance(robot);
      return;
    }

    if (this.id === 'g1') this.#biped(robot);
    else this.#quadruped(robot);
  }

  #biped(robot) {
    const stance = STANCE.g1;
    const a = this.amplitude;

    for (const side of ['left', 'right']) {
      const phase = this.phase + (side === 'right' ? Math.PI : 0);

      // The hip swings fore and aft. The knee bends only in swing (where sin is positive).
      const hip = stance[`${side}_hip_pitch_joint`] - 0.42 * a * Math.cos(phase);
      const knee = stance[`${side}_knee_joint`] + 0.85 * a * Math.max(0, Math.sin(phase));

      // The ankle cancels hip plus knee, keeping the sole parallel to the floor
      const ankle = stance[`${side}_ankle_pitch_joint`] - (hip + knee) * 0.35;

      robot.setJoint(`${side}_hip_pitch_joint`, hip);
      robot.setJoint(`${side}_knee_joint`, knee);
      robot.setJoint(`${side}_ankle_pitch_joint`, ankle);
    }
  }

  #quadruped(robot) {
    const stance = STANCE.go2;
    const a = this.amplitude;

    for (const [leg, offset] of Object.entries(GO2_PHASE)) {
      const phase = this.phase + offset;

      const thigh = stance[`${leg}_thigh_joint`] + 0.38 * a * Math.cos(phase);
      const calf = stance[`${leg}_calf_joint`] - 0.55 * a * Math.max(0, Math.sin(phase));

      robot.setJoint(`${leg}_thigh_joint`, thigh);
      robot.setJoint(`${leg}_calf_joint`, calf);
    }
  }
}
