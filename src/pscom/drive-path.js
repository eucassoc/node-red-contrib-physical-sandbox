// Copied from app/src/drive-path.js of ps-com (commit d9bf4a9).
// Copied 2026-12-03, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * The path a machine actually drives, built from the path a person showed it.
 *
 * A person marks corners as points. A machine rounds them: an arc where there is room, a
 * turn on the spot where no arc fits (a reversal, or an arc smaller than the machine), and
 * where it can neither, a mark saying so — the path goes on regardless, because "here it
 * cannot turn" is the finding, not a reason to stop drawing. The arc-or-pivot choice is
 * written as a time comparison, but with real figures the arc wins whenever it fits: driving
 * round takes about the angle over the yaw rate, the same as the turn itself, and a pivot
 * also has to stop and set off again. So pivots come from the floor and from reversals.
 *
 * **Only the ends are exact** (design of 2026-09-25, decision 2). Corners in between are
 * guidance, and the difference between the person's line and the machine's is the point.
 *
 * Numbers in, numbers out. No DOM, no three. The frame is drive-geometry.js's (three's).
 */

import { arcAt, cornerOf, fitRadius, headingOf, wrapAngle } from './drive-geometry.js';
import { arcSpeed, pivotProfile, profile } from './drive-speed.js';
import { samplePoses } from './drive-poses.js';

/** Points closer than this are one point. Below a millimetre means nothing on a floor. */
const SAME_POINT_M = 0.001;

/** A turn smaller than this is no corner at all. */
const STRAIGHT_RAD = 0.01;

/** With no footprint, an arc smaller than this is a pivot by another name. */
const FLOOR_RADIUS_M = 0.3;

/**
 * @param {{ start: {x:number,y:number,z:number,yaw:number,speed?:number},
 *           points: {x:number,y:number,z:number}[], spec: object, rateHz?: number }} args
 * @returns {{ segments: object[], poses: object[],
 *             corners: { index: number, choice: 'arc'|'pivot'|'cannot',
 *               reason: 'time' | 'footprint' | 'noRoom' | 'cannotPivot' | 'straight' | 'heading' }[],
 *             durationS: number, distanceM: number, defaults: boolean }}
 */
export function drivePath({ start, points, spec, rateHz = 10 }) {
  const pts = dedupe({ x: start.x, y: start.y, z: start.z }, points);
  const empty = { segments: [], poses: [], corners: [], durationS: 0, distanceM: 0, defaults: spec.defaults };
  if (pts.length < 2) return { ...empty, poses: samplePoses([], start, spec, rateHz) };

  const canPivot = spec.steering !== 'ackermann';
  const segments = [];
  const corners = [];

  // Where the next line starts, and at what height; moved forward as corners are rounded
  let cursor = { x: pts[0].x, z: pts[0].z };
  let cursorY = pts[0].y;
  let heading = start.yaw;

  // The start: face the first leg, or say it cannot
  const first = headingOf(pts[0], pts[1]);
  const away = wrapAngle(first - heading);
  if (Math.abs(away) > STRAIGHT_RAD) {
    if (canPivot) {
      segments.push({ kind: 'pivot', at: { ...cursor }, y: cursorY, yawFrom: heading, yawTo: first });
      corners.push({ index: -1, choice: 'pivot', reason: 'heading' });
    } else {
      corners.push({ index: -1, choice: 'cannot', reason: 'cannotPivot' });
    }
  }
  heading = first;

  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const corner = pts[i];
    const next = pts[i + 1];
    const info = cornerOf(prev, corner, next);
    const index = corner.index;   // the caller's index into `points`

    if (Math.abs(info.turnRad) <= STRAIGHT_RAD) {
      segments.push(line(cursor, cursorY, corner, corner.y, heading));
      cursor = { x: corner.x, z: corner.z }; cursorY = corner.y;
      corners.push({ index, choice: 'arc', reason: 'straight' });
      continue;
    }

    const decision = decide(info, spec, canPivot);

    if (decision.choice === 'arc') {
      const arc = arcAt(info, corner, decision.radius);
      // Heights of the tangent points, partway along their legs
      const yEntry = lerpY(prev, corner, info.lenIn - arc.tangentM);
      const yExit = lerpY(corner, next, arc.tangentM);
      segments.push(line(cursor, cursorY, arc.entry, yEntry, heading));
      segments.push({ kind: 'arc', ...arc, y0: yEntry, y1: yExit });
      cursor = { ...arc.exit }; cursorY = yExit;
      corners.push({ index, choice: 'arc', reason: decision.reason, radius: decision.radius });
    } else if (decision.choice === 'pivot') {
      segments.push(line(cursor, cursorY, corner, corner.y, heading));
      segments.push({ kind: 'pivot', at: { x: corner.x, z: corner.z }, y: corner.y, yawFrom: info.headingIn, yawTo: info.headingOut });
      cursor = { x: corner.x, z: corner.z }; cursorY = corner.y;
      corners.push({ index, choice: 'pivot', reason: decision.reason });
    } else {
      // Cannot: the line goes to the corner and the next one leaves it; the heading jumps
      segments.push(line(cursor, cursorY, corner, corner.y, heading));
      cursor = { x: corner.x, z: corner.z }; cursorY = corner.y;
      corners.push({ index, choice: 'cannot', reason: decision.reason });
    }
    heading = info.headingOut;
  }

  const last = pts[pts.length - 1];
  segments.push(line(cursor, cursorY, last, last.y, heading));

  const poses = samplePoses(segments, start, spec, rateHz);
  const distanceM = segments.reduce((sum, s) => sum + (s.lengthM ?? 0), 0);
  return { segments, poses, corners, durationS: poses.length ? poses[poses.length - 1].t : 0, distanceM, defaults: spec.defaults };
}

/**
 * Arc, pivot or cannot, for one corner.
 *
 * The preferred radius is the one the machine cruises round at; it is shrunk to what fits.
 * Below the footprint floor there is no arc. A machine that can pivot then compares the
 * time of the two over the same stretch (half a leg either side) and takes the shorter —
 * which, for every machine in the catalogue, is the arc (see the file header).
 */
function decide(info, spec, canPivot) {
  const fit = fitRadius(info);
  const floor = spec.footprint ? spec.footprint.lengthM / 2 : FLOOR_RADIUS_M;
  const preferred = preferredRadius(spec);
  const radius = Math.min(preferred, fit);

  if (radius < Math.max(floor, spec.minTurnRadiusM)) {
    if (!canPivot) return { choice: 'cannot', reason: 'noRoom' };
    // fit === 0 (radius === 0): nothing fits at all, a reversal — not merely smaller than the floor
    if (radius === 0) return { choice: 'pivot', reason: 'noRoom' };
    return { choice: 'pivot', reason: radius < floor ? 'footprint' : 'noRoom' };
  }
  if (!canPivot || spec.steering === 'omni') return { choice: 'arc', reason: 'time', radius };

  const half = Math.min(info.lenIn, info.lenOut) / 2;
  const v = spec.maxLinearVel;
  const a = spec.maxLinearAcc;

  // Arc: slow to the arc's speed, drive round, speed up again
  const vArc = arcSpeed(radius, spec);
  const tangent = radius * Math.tan(Math.abs(info.turnRad) / 2);
  const tArc = profile(half - tangent, v, vArc, v, a).duration
    + radius * Math.abs(info.turnRad) / vArc
    + profile(half - tangent, vArc, v, v, a).duration;

  // Pivot: stop at the corner, turn, set off again
  const tPivot = profile(half, v, 0, v, a).duration
    + pivotProfile(info.turnRad, spec).duration
    + profile(half, 0, v, v, a).duration;

  return tArc <= tPivot ? { choice: 'arc', reason: 'time', radius } : { choice: 'pivot', reason: 'time' };
}

/** The radius a machine would cruise round at: never tighter than its minimum. */
function preferredRadius(spec) {
  const fromYaw = Number.isFinite(spec.maxYawRate) ? spec.maxLinearVel / spec.maxYawRate : Infinity;
  const fromLateral = (spec.maxLinearVel ** 2) / spec.maxLateralAcc;
  return Math.max(spec.minTurnRadiusM, Math.min(fromYaw, fromLateral));
}

function line(from, y0, to, y1, yaw) {
  return {
    kind: 'line',
    from: { x: from.x, z: from.z },
    to: { x: to.x, z: to.z },
    yaw,
    lengthM: Math.hypot(to.x - from.x, to.z - from.z),
    y0,
    y1,
  };
}

/** Height `distance` metres from `from` along the leg to `to`, linear in the horizontal. */
function lerpY(from, to, distance) {
  const length = Math.hypot(to.x - from.x, to.z - from.z);
  if (length <= 0) return to.y;
  return from.y + (to.y - from.y) * Math.min(1, Math.max(0, distance / length));
}

/** `index` on each surviving point is its position in the caller's `points`, -1 for the start. */
function dedupe(start, points) {
  const out = [];
  const input = [start, ...points];
  for (let k = 0; k < input.length; k++) {
    const p = input[k];
    const last = out[out.length - 1];
    if (last && Math.hypot(p.x - last.x, p.z - last.z) < SAME_POINT_M) continue;
    out.push({ x: p.x, y: p.y ?? 0, z: p.z, index: k - 1 });
  }
  return out;
}
