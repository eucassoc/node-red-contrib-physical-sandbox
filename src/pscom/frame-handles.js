// Copied from app/src/frame-handles.js of ps-com (commit 533b010).
// Copied 2026-12-12, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * The arithmetic of grabbing, sliding and turning the floor frame, and of the PC camera icons.
 *
 * A frame is `{ origin: {x,y,z}, yaw }` and maps site -> world with `fromSite` (roundtrip.js):
 * x' = ox + x cos(yaw) - z sin(yaw), z' = oz + x sin(yaw) + z cos(yaw).
 * Convention: seen from above (looking down -y, +x to the right, +z towards the bottom of the
 * picture) a positive yaw carries +x towards +z, which is clockwise on the screen. So "clockwise
 * seen from above" is `yaw += QUARTER`.
 *
 * Floor points are world `{x, z}`. A missing point (null: above the horizon, no hit) is ignored.
 * **Touches neither the DOM nor three.**
 */

import { POSE_LIMITS, clampPose } from './floor-pose.js';

/** One tap on the turn icon. */
export const QUARTER = Math.PI / 2;

/** Degrees of pitch / roll per pixel of vertical drag; height changes by this log factor per pixel. */
export const PITCH_DEG_PER_PX = 0.25;
const ROLL_DEG_PER_PX = 0.15;
const HEIGHT_LOG_PER_PX = 0.005;
/** Field of view is divided by this for each zoom step in. */
export const ZOOM_STEP = 1.1;

/** The mean of the corners in site coordinates. */
export function frameCenter(siteCorners) {
  const n = siteCorners.length;
  return {
    x: siteCorners.reduce((sum, p) => sum + p.x, 0) / n,
    z: siteCorners.reduce((sum, p) => sum + p.z, 0) / n,
  };
}

/** Move the frame so the floor point grabbed at `fromFloor` is under `toFloor`. */
export function slideFrame(frame, fromFloor, toFloor) {
  if (!fromFloor || !toFloor) return frame;
  return {
    ...frame,
    origin: {
      ...frame.origin,
      x: frame.origin.x + toFloor.x - fromFloor.x,
      z: frame.origin.z + toFloor.z - fromFloor.z,
    },
  };
}

/** Turn by `deltaYaw` about the site point `centerSite`; its world position stays put. */
export function turnFrame(frame, centerSite, deltaYaw) {
  const place = (yaw) => ({
    x: centerSite.x * Math.cos(yaw) - centerSite.z * Math.sin(yaw),
    z: centerSite.x * Math.sin(yaw) + centerSite.z * Math.cos(yaw),
  });
  const before = place(frame.yaw);
  const after = place(frame.yaw + deltaYaw);
  return {
    ...frame,
    origin: { ...frame.origin, x: frame.origin.x + before.x - after.x, z: frame.origin.z + before.z - after.z },
    yaw: frame.yaw + deltaYaw,
  };
}

/**
 * Free turn: `frame` is the frame as it was when the grab began, `grabAngle` the world direction
 * atan2(dz, dx) from the centre to the pointer then. The frame turns by how far that direction
 * has since gone round.
 */
export function turnToward(frame, centerSite, grabAngle, pointerFloor) {
  if (!pointerFloor) return frame;
  const c = Math.cos(frame.yaw);
  const s = Math.sin(frame.yaw);
  const cx = frame.origin.x + centerSite.x * c - centerSite.z * s;
  const cz = frame.origin.z + centerSite.x * s + centerSite.z * c;
  if (pointerFloor.x === cx && pointerFloor.z === cz) return frame;
  return turnFrame(frame, centerSite, Math.atan2(pointerFloor.z - cz, pointerFloor.x - cx) - grabAngle);
}

/**
 * On-screen midpoints of the highest, right-most and lowest edges of the four screen corners.
 * On a frame turned diagonally the right-most edge is also the highest or the lowest; then the
 * right-most corner stands in for it, so no two icons sit on one spot.
 */
export function iconEdges(screenCorners) {
  const edges = screenCorners.map((a, i) => {
    const b = screenCorners[(i + 1) % screenCorners.length];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  });
  const pick = (list, better) => list.reduce((best, e) => (better(e, best) ? e : best));
  const top = pick(edges, (e, best) => e.y < best.y);
  const bottom = pick(edges, (e, best) => e.y > best.y);
  let right = pick(edges, (e, best) => e.x > best.x);
  if (right === top || right === bottom) {
    const corner = pick(screenCorners, (e, best) => e.x > best.x);
    right = { x: corner.x, y: corner.y };
  }
  return { top, right, bottom };
}

/** Keep a point inside `{left, top, right, bottom}`, `margin` from each side. */
export function clampInto(point, rect, margin = 0) {
  const lim = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  return {
    x: lim(point.x, rect.left + margin, rect.right - margin),
    y: lim(point.y, rect.top + margin, rect.bottom - margin),
  };
}

/**
 * Whether a screen point is inside a quad (any winding, convex or not), or within `slopPx` of
 * one of its edges: what counts as taking hold of the frame.
 */
export function insideQuad(point, quad, slopPx = 0) {
  if (!quad || quad.length < 3) return false;
  let inside = false;
  for (let i = 0, j = quad.length - 1; i < quad.length; j = i++) {
    const a = quad[i];
    const b = quad[j];
    if ((a.y > point.y) !== (b.y > point.y) && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  if (inside) return true;
  if (!(slopPx > 0)) return false;
  return quad.some((a, i) => distanceToSegment(point, a, quad[(i + 1) % quad.length]) <= slopPx);
}

/** A world floor point `{x, z}` in the site coordinates of `frame` (fromSite undone on the floor). */
export function toSiteFloor(frame, world) {
  const c = Math.cos(frame.yaw);
  const s = Math.sin(frame.yaw);
  const dx = world.x - frame.origin.x;
  const dz = world.z - frame.origin.z;
  return { x: dx * c + dz * s, z: -dx * s + dz * c };
}

/**
 * Whether a world floor point is on the frame: inside its site quad or within `slopM` of an
 * edge. **Tested on the floor, not on the screen**, so a frame reaching behind the camera (which
 * has no quad on the screen) is still taken hold of. A missing point (the sky) is not on it.
 */
export function onFrameFloor(siteQuad, frame, floorPoint, slopM = 0) {
  if (!floorPoint || !siteQuad || siteQuad.length < 3) return false;
  const site = toSiteFloor(frame, floorPoint);
  return insideQuad({ x: site.x, y: site.z }, siteQuad.map((p) => ({ x: p.x, y: p.z })), slopM);
}

/** The most a press beside the frame may be off it on the floor [m], however far a pixel reaches there (near the horizon). */
export const MAX_GRAB_SLOP_M = 1;

/**
 * How far off the frame on the floor [m] a press still takes hold of it: the farthest the floor
 * points `neighbours` (a slop's worth of pixels away on the screen; missing ones are left out)
 * are from `floor`, so the slop is the same on the screen near and far. With none of them,
 * `fallback`; never more than `cap`, so a press near the horizon cannot take a frame far off.
 */
export function floorSlopM(floor, neighbours, { fallback = GRAB_SLOP_M, cap = MAX_GRAB_SLOP_M } = {}) {
  const reach = (neighbours || []).filter(Boolean).map((p) => Math.hypot(p.x - floor.x, p.z - floor.z));
  return Math.min(reach.length ? Math.max(...reach) : fallback, cap);
}

/**
 * The part of a polygon where the linear `value(point)` is at least 0 (one Sutherland-Hodgman
 * step); empty when fewer than three points are left. Points kept are the same objects; those
 * made on the cut carry `x`, `y` and `z` where both ends have them.
 */
export function clipPolygon(points, value) {
  const out = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const va = value(a);
    const vb = value(b);
    if (va >= 0) out.push(a);
    if ((va >= 0) !== (vb >= 0)) {
      const t = va / (va - vb);
      const cut = {};
      for (const key of ['x', 'y', 'z']) if (key in a && key in b) cut[key] = a[key] + (b[key] - a[key]) * t;
      out.push(cut);
    }
  }
  return out.length >= 3 ? out : [];
}

/**
 * The part of a floor polygon (world `{x, z}`) at least `minDepthM` in front of the camera of
 * `pose` (above the origin, looking along -z, pitched down; roll does not change depth). The
 * same polygon when all of it is; empty when none of it is.
 */
export function inFrontPart(worldQuad, pose, minDepthM) {
  const pitch = (pose.pitchDeg * Math.PI) / 180;
  const depth = (p) => pose.heightM * Math.sin(pitch) - p.z * Math.cos(pitch) - minDepthM;
  if (worldQuad.every((p) => depth(p) >= 0)) return worldQuad;
  return clipPolygon(worldQuad, depth);
}

/** How near the frame's floor quad [m] a press still takes hold of it when no slop can be measured (floorSlopM). */
export const GRAB_SLOP_M = 0.15;

function nearestOnSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const along = length2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2)) : 0;
  return { x: a.x + along * dx, y: a.y + along * dy };
}

function distanceToSegment(p, a, b) {
  const q = nearestOnSegment(p, a, b);
  return Math.hypot(p.x - q.x, p.y - q.y);
}

/**
 * A positive `dyPx` looks further down. Which way a drag on the screen goes is the view's to say
 * (video-view.js flips it, so the far edge follows the pointer).
 */
export function pitchFromDrag(pose, dyPx) {
  return clampPose({ ...pose, pitchDeg: pose.pitchDeg + dyPx * PITCH_DEG_PER_PX });
}

/** Drag down tilts clockwise (positive roll). */
export function rollFromDrag(pose, dyPx) {
  return clampPose({ ...pose, rollDeg: pose.rollDeg + dyPx * ROLL_DEG_PER_PX });
}

/** Drag up raises the camera; the change is by a factor, so it feels the same low and high. */
export function heightFromDrag(pose, dyPx) {
  return clampPose({ ...pose, heightM: pose.heightM * Math.exp(Math.max(-20, Math.min(20, -dyPx * HEIGHT_LOG_PER_PX))) });
}

/**
 * The camera height that puts a floor point `forwardM` ahead of the camera (along the floor, in
 * the way it looks) at `targetYPx` down a picture `pictureHPx` high: what makes **the near edge
 * follow the pointer one to one** while the height icon is dragged. Roll is not counted (it is
 * small). A target at or above the horizon asks for the lowest camera there is, one far down the
 * picture for the highest.
 */
export function heightToFollow(pose, forwardM, targetYPx, pictureHPx) {
  if (!(forwardM > 0) || !(pictureHPx > 0)) return pose;
  const rad = Math.PI / 180;
  const focalPx = pictureHPx / 2 / Math.tan((pose.fovDeg * rad) / 2);
  // How far below level the point must be seen, from the camera
  const below = pose.pitchDeg * rad + Math.atan((targetYPx - pictureHPx / 2) / focalPx);
  const angle = Math.min(Math.max(below, 1e-4), Math.PI / 2 - 1e-4);
  return clampPose({ ...pose, heightM: forwardM * Math.tan(angle) });
}

/**
 * `point` moved on, away from `from`, until it stands `gapPx` clear of an icon `half` its size
 * centred there: where an icon goes so as not to cover the edge whose midpoint `point` is.
 * A point on `from` itself goes up.
 */
export function pushOut(point, from, gapPx, half = { w: 0, h: 0 }) {
  const dx = point.x - from.x;
  const dy = point.y - from.y;
  const length = Math.hypot(dx, dy);
  const u = length > 1e-6 ? { x: dx / length, y: dy / length } : { x: 0, y: -1 };
  const distance = gapPx + Math.abs(u.x) * half.w + Math.abs(u.y) * half.h;
  return { x: point.x + u.x * distance, y: point.y + u.y * distance };
}

/** How far a point inside a quad is from its nearest edge [px]; 0 outside it. */
export function roomInside(quad, point) {
  if (!insideQuad(point, quad)) return 0;
  return Math.min(...quad.map((a, i) => distanceToSegment(point, a, quad[(i + 1) % quad.length])));
}

/** Zoom in by `steps` (negative: out) by narrowing the field of view. */
export function zoomBy(pose, steps) {
  return clampPose({ ...pose, fovDeg: pose.fovDeg / Math.pow(ZOOM_STEP, steps) });
}

export { POSE_LIMITS };
