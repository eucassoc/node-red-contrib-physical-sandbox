// Copied from app/src/devices/mover-drive.js of ps-com (commit d9bf4a9).
// Copied 2026-12-03, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * Drive plans in the site frame (ROS: +Z up, yaw about +Z, yaw 0 faces +X), over drive-path.
 *
 * drive-path.js plans in three's frame (Y up, yaw about +Y, yaw 0 faces -Z, forward =
 * drive-geometry.js's forwardOf). This module is the bridge, and nothing else: positions go
 * through record-upgrade.js's rosToSite / siteToRos, yaws through rosYawToSite / siteYawToRos.
 *
 * Why the yaw is the same turn a hand-placed holder uses: a ROS yaw θ points along ROS
 * (cos θ, sin θ, 0), which rosToSite puts at three (cos θ, 0, −sin θ). forwardOf(ψ) is
 * (−sin ψ, 0, −cos ψ); the two agree when ψ = θ − π/2. So drive yaw = ROS yaw − π/2, and
 * ROS yaw = drive yaw + π/2 — exactly siteYawToRos. tests/devices-mover-drive.test.js pins
 * it (facing +X drives straight to +X, facing +Y straight to +Y, a target on the left turns
 * the yaw up).
 *
 * A vertical-only move (a flyer taking off or landing in place) has no ground travel, which
 * drive-path drops; planDrive plans it itself as a straight climb or descent at maxLinearVel.
 *
 * Pure: no DOM, no three, no clock.
 */

// PSCOM-SEAM-WAS import { drivePath } from '../drive-path.js';
import { drivePath } from './drive-path.js'; // PSCOM-SEAM-NEW
// PSCOM-SEAM-WAS import { siteToRos, rosToSite, siteYawToRos, rosYawToSite } from '../record-upgrade.js';
import { siteToRos, rosToSite, siteYawToRos, rosYawToSite } from './record-upgrade.js'; // PSCOM-SEAM-NEW

/** A ROS pose in drive-path's frame. */
export function toDrive({ position, yaw }) {
  const [x, y, z] = rosToSite(position);
  return { x, y, z, yaw: rosYawToSite(yaw ?? 0) };
}

/** A drive-path pose back in ROS. */
export function fromDrive({ x, y, z, yaw }) {
  return { position: siteToRos([x, y, z]), yaw: siteYawToRos(yaw ?? 0) };
}

/**
 * Plan a drive from a ROS pose through ROS targets.
 *
 * A target below `hoverM` is lifted to it: a flyer told to go to a spot on the floor flies to
 * that spot at its hover height (its pose z is its altitude).
 *
 * @param {{ from: { position: number[], yaw: number, speed?: number },
 *           to: { position: number[] }[], spec: object | null, hoverM?: number }} args
 * @returns {{ poses: { t: number, position: number[], yaw: number }[], durationS: number,
 *             corners: object[] } | null}  null for a machine that does not move (no spec)
 */
export function planDrive({ from, to, spec, hoverM = 0 }) {
  if (!spec) return null;
  const start = toDrive(from);
  if (typeof from.speed === 'number') start.speed = from.speed;
  // Floor targets for a flyer: lifted to its hover height
  const targets = (to ?? []).map(({ position: [x, y, z] }) => [x, y, z < hoverM ? hoverM : z]);
  const points = targets.map((position) => {
    const { x, y, z } = toDrive({ position, yaw: 0 });
    return { x, y, z };
  });
  const path = drivePath({ start, points, spec, rateHz: RATE_HZ });
  const last = targets[targets.length - 1];
  if (path.poses.length < 2 && last && Math.abs(last[2] - from.position[2]) > 1e-6) {
    return verticalPlan(from, last, spec);
  }
  return {
    poses: path.poses.map((p) => ({ t: p.t, ...fromDrive(p) })),
    durationS: path.durationS,
    corners: path.corners,
  };
}

/** drive-path's default sample rate, kept for the vertical plan too. */
const RATE_HZ = 10;

/** A climb or descent speed for a spec that names none. */
const VERTICAL_FALLBACK_MPS = 0.5;

/**
 * A straight climb or descent from `from` to `target` (ROS), yaw held, at the spec's top
 * speed. drive-path's dedupe compares ground distance only, so it cannot plan this.
 */
function verticalPlan(from, target, spec) {
  const v = spec.maxLinearVel > 0 && Number.isFinite(spec.maxLinearVel) ? spec.maxLinearVel : VERTICAL_FALLBACK_MPS;
  const [x, y, z0] = from.position;
  const z1 = target[2];
  const durationS = Math.abs(z1 - z0) / v;
  const yaw = wrap(from.yaw ?? 0);
  const at = (t) => ({ t, position: [x, y, z0 + (z1 - z0) * (t / durationS)], yaw });
  const poses = [];
  // Index, not an accumulating t, as drive-poses.js does
  for (let i = 0; i / RATE_HZ < durationS - 1e-9; i++) poses.push(at(i / RATE_HZ));
  poses.push({ t: durationS, position: [x, y, z1], yaw });
  return { poses, durationS, corners: [] };
}

const wrap = (rad) => Math.atan2(Math.sin(rad), Math.cos(rad));

/**
 * The pose at a time, interpolated between the two samples around it (app.js poseAtTime),
 * clamped at both ends; with the speeds between those two samples.
 *
 * forwardMps is the ground distance between the samples over their gap (a differential
 * machine never drives backwards, and a flyer's heading follows its way). turnRadps is the
 * wrapped yaw change over the gap, positive anticlockwise seen from above. Both are 0 before
 * the start and from the end on.
 *
 * @returns {{ position: number[], yaw: number, forwardMps: number, turnRadps: number }}
 */
export function poseAt(plan, tS) {
  const poses = plan.poses;
  const first = poses[0];
  const last = poses[poses.length - 1];
  if (poses.length < 2 || tS < first.t) return still(first);
  if (tS >= last.t) return still(last);

  // Samples are evenly spaced except the last gap, which may be shorter
  const step = poses[1].t - poses[0].t || 1;
  let i = Math.max(0, Math.min(poses.length - 2, Math.floor((tS - first.t) / step)));
  while (i > 0 && poses[i].t > tS) i--;
  while (i < poses.length - 2 && poses[i + 1].t <= tS) i++;
  const a = poses[i];
  const b = poses[i + 1];
  const gap = b.t - a.t;
  const f = gap > 0 ? (tS - a.t) / gap : 0;
  const dyaw = wrap(b.yaw - a.yaw);
  const position = a.position.map((v, k) => v + (b.position[k] - v) * f);
  const ground = Math.hypot(b.position[0] - a.position[0], b.position[1] - a.position[1]);
  return {
    position,
    yaw: wrap(a.yaw + dyaw * f),
    forwardMps: gap > 0 ? ground / gap : 0,
    turnRadps: gap > 0 ? dyaw / gap : 0,
  };
}

function still(p) {
  return { position: [...p.position], yaw: p.yaw, forwardMps: 0, turnRadps: 0 };
}
