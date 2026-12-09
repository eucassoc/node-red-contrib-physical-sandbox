/**
 * A drawn robot's legs step and its wheels roll while its states move it, as PS.com draws them
 * (gait.js, drive.js through devices/mover-rig.js). **Drawing only**: no joint is said to
 * anybody, and a joint the robot's states do say is left to them.
 *
 * PS.com moves a robot every frame and steps its gait by that frame's distance. Here a robot is
 * moved by its states, which come about ten a second (hand-drive.ts, a record, a flow), so the
 * speed is taken between two states and the gait is stepped every drawn frame at that speed
 * until the states stop coming; then it eases back to standing and is left alone.
 */
import { DEFAULTS } from '../pscom/drive-defaults.js';
import { Drive, hasWheels } from '../pscom/drive.js';
import { Gait } from '../pscom/gait.js';
import { machineKey } from '../pscom/catalog-client.js';

type Joints = Record<string, unknown>;
interface JointRobot { setJoint(name: string, value: number): void }
/** PS.com's Gait or Drive. */
export interface Motion {
  update(robot: JointRobot, forward: number, turn: number, dt: number): void;
  applyStance(robot: JointRobot): void;
}

/** Faster than this between two states is not a walk: the robot was put somewhere else [m/s]. */
const JUMP_MPS = 8;
/** States further apart than this are not one movement [s]. */
const GAP_S = 1;
/** How long after its last move a robot is eased back to standing, then left alone [s]. */
const SETTLE_S = 1;
/** A frame longer than this is stepped as this (a tab that was hidden) [s]. */
const FRAME_MAX_S = 0.1;

const wrap = (rad: number) => Math.atan2(Math.sin(rad), Math.cos(rad));

/**
 * What steps or rolls for a robot of this product and bundle, as mover-rig.js chooses (wheels:
 * Drive; else Gait), or null when nothing does: a machine that does not drive, or one PS.com
 * has no gait or wheels for.
 */
export function motionOf(product: string, bundle: unknown): Motion | null {
  const data = bundle && typeof bundle === 'object' ? (bundle as Record<string, any>) : {};
  if (typeof data.locomotion === 'string' && data.locomotion && !Object.hasOwn(DEFAULTS, data.locomotion)) return null;
  const robotId = machineKey(product);
  const motion = (hasWheels as (id: string, data: unknown) => boolean)(robotId, data) ? new (Drive as any)(robotId, data) : new Gait(robotId);
  return motion.supported ? (motion as unknown as Motion) : null;
}

export interface LegMotion {
  /** The robot was shown at this place (ROS x, y) and facing at `tS` seconds. */
  seen(xy: [number, number], yaw: number, tS: number): void;
  /** One drawn frame at `tS`; `said` is the joints its states say, which are left alone. */
  frame(robot: JointRobot, tS: number, said: Joints | undefined): void;
  /** Standing, at once (a robot just drawn, or its joints put back to zero); a walk under way goes on. */
  stand(robot: JointRobot, said: Joints | undefined): void;
}

export function createLegMotion(motion: Motion): LegMotion {
  let last: { xy: [number, number]; yaw: number; tS: number } | null = null;
  let forwardMps = 0;
  let turnRadps = 0;
  /** Until when the robot is taken to be moving at that speed. */
  let movingUntil = -Infinity;
  /** When it last moved: it is stepped (towards standing) for SETTLE_S after. */
  let movedAt = -Infinity;
  let frameAt: number | null = null;

  /** The robot, with the joints its states say kept out of reach. */
  const guarded = (robot: JointRobot, said: Joints | undefined): JointRobot => ({
    setJoint(name, value) { if (!said || !Object.hasOwn(said, name)) robot.setJoint(name, value); },
  });

  return {
    seen(xy, yaw, tS) {
      const was = last;
      last = { xy: [xy[0], xy[1]], yaw, tS };
      if (!was) return;
      const dt = tS - was.tS;
      if (!(dt > 0) || dt > GAP_S) return;
      const dx = xy[0] - was.xy[0];
      const dy = xy[1] - was.xy[1];
      const turn = wrap(yaw - was.yaw);
      if (Math.hypot(dx, dy) < 1e-6 && Math.abs(turn) < 1e-6) return;
      if (Math.hypot(dx, dy) / dt > JUMP_MPS) { movingUntil = -Infinity; return; }
      // Along the way it faced when it set off: backing up steps backwards
      forwardMps = (dx * Math.cos(was.yaw) + dy * Math.sin(was.yaw)) / dt;
      turnRadps = turn / dt;
      // Until the next state is due, and a little longer so a late one leaves no stutter
      movingUntil = tS + dt * 1.5;
    },
    frame(robot, tS, said) {
      const dt = Math.min(FRAME_MAX_S, frameAt === null ? 0 : Math.max(0, tS - frameAt));
      frameAt = tS;
      if (tS < movingUntil) {
        movedAt = tS;
        if (dt > 0) motion.update(guarded(robot, said), forwardMps * dt, turnRadps * dt, dt);
        return;
      }
      if (tS - movedAt > SETTLE_S) {
        // Stood for long enough: once more to standing exactly, then left alone
        if (Number.isFinite(movedAt)) { motion.applyStance(guarded(robot, said)); movedAt = -Infinity; }
        return;
      }
      if (dt > 0) motion.update(guarded(robot, said), 0, 0, dt);
    },
    stand(robot, said) {
      motion.applyStance(guarded(robot, said));
    },
  };
}
