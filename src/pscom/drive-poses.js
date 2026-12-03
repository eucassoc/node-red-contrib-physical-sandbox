// Copied from app/src/drive-poses.js of ps-com (commit d9bf4a9).
// Copied 2026-12-03, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * Poses along a path at a fixed rate: where the machine is, how high, which way it faces,
 * at each tick.
 *
 * Distance segments (lines and arcs) share one speed plan: boundary speeds from
 * speedLimits(), a trapezoid per segment between them. A pivot is its own trapezoid in yaw
 * with the machine standing still. The replay reads these; so does the trace.
 */

import { forwardOf, pointOnArc, wrapAngle } from './drive-geometry.js';
import { arcSpeed, distanceAt, pivotProfile, profile, speedLimits } from './drive-speed.js';

/**
 * @param {object[]} segments   drive-path.js's segments, in order
 * @param {{x:number,y:number,z:number,yaw:number,speed?:number}} start
 * @param {object} spec         the driving spec
 * @param {number} rateHz
 * @returns {{t:number,x:number,y:number,z:number,yaw:number}[]}
 */
export function samplePoses(segments, start, spec, rateHz) {
  if (segments.length === 0) return [{ t: 0, x: start.x, y: start.y, z: start.z, yaw: start.yaw }];

  const timed = planTimes(segments, start.speed ?? 0, spec);
  const total = timed.reduce((sum, s) => sum + s.duration, 0);
  const dt = 1 / rateHz;

  // Index, not an accumulating t: 110 × 0.1 must not come out as 11.000000000000002
  const poses = [];
  for (let i = 0; i * dt < total - 1e-9; i++) poses.push(poseAt(timed, i * dt));
  poses.push(poseAt(timed, total));
  return poses;
}

/**
 * Give every segment a start time and a profile.
 *
 * Distance segments between pivots form runs; each run starts at rest (or at the start's
 * speed for the first) and ends at rest. Within a run, boundary speeds come from
 * speedLimits() so an arc's ceiling is approached, not hit.
 */
function planTimes(segments, startSpeed, spec) {
  const out = [];
  let clock = 0;
  let i = 0;
  let vStart = startSpeed;

  while (i < segments.length) {
    const seg = segments[i];
    if (seg.kind === 'pivot') {
      const turn = wrapAngle(seg.yawTo - seg.yawFrom);
      const p = pivotProfile(turn, spec);
      out.push({ seg, start: clock, duration: p.duration, prof: p, turn });
      clock += p.duration;
      i++;
      vStart = 0;
      continue;
    }

    // A run of distance segments up to the next pivot or the end
    const run = [];
    while (i < segments.length && segments[i].kind !== 'pivot') run.push(segments[i++]);
    const caps = run.map((s) => ({ length: s.lengthM, vMax: s.kind === 'arc' ? arcSpeed(s.radius, spec) : spec.maxLinearVel }));
    const v = speedLimits(caps, spec.maxLinearAcc, vStart, 0);
    run.forEach((s, k) => {
      const p = profile(s.lengthM, v[k], v[k + 1], caps[k].vMax, spec.maxLinearAcc);
      out.push({ seg: s, start: clock, duration: p.duration, prof: p });
      clock += p.duration;
    });
    vStart = 0;
  }
  return out;
}

function poseAt(timed, t) {
  let current = timed[timed.length - 1];
  for (const item of timed) {
    if (t < item.start + item.duration) { current = item; break; }
  }
  const local = Math.min(Math.max(0, t - current.start), current.duration);
  const { seg, prof } = current;

  if (seg.kind === 'pivot') {
    const turned = distanceAt(prof, local);
    const yaw = seg.yawFrom + Math.sign(current.turn) * turned;
    return { t, x: seg.at.x, y: seg.y, z: seg.at.z, yaw: local >= current.duration ? seg.yawTo : yaw };
  }

  const s = current.duration > 0 ? distanceAt(prof, local) : seg.lengthM;
  const along = seg.lengthM > 0 ? s / seg.lengthM : 1;
  const y = seg.y0 + (seg.y1 - seg.y0) * along;

  if (seg.kind === 'arc') {
    const p = pointOnArc(seg, s);
    return { t, x: p.x, y, z: p.z, yaw: p.yaw };
  }

  const f = forwardOf(seg.yaw);
  return { t, x: seg.from.x + f.x * s, y, z: seg.from.z + f.z * s, yaw: seg.yaw };
}
