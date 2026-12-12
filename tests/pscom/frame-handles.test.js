import test from 'node:test';
import assert from 'node:assert/strict';
import { fromSite } from '../../src/pscom/roundtrip.js';
import { POSE_LIMITS, DEFAULT_POSE } from '../../src/pscom/floor-pose.js';
import {
  QUARTER, frameCenter, slideFrame, turnFrame, turnToward, iconEdges, clampInto,
  pitchFromDrag, rollFromDrag, heightFromDrag, zoomBy, insideQuad, heightToFollow, pushOut, roomInside,
  toSiteFloor, onFrameFloor, clipPolygon, inFrontPart, floorSlopM, MAX_GRAB_SLOP_M, GRAB_SLOP_M,
} from '../../src/pscom/frame-handles.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const corners = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: 2 }, { x: 0, y: 0, z: 2 }];
const frame = { origin: { x: 1, y: 0, z: -3 }, yaw: 0.4 };

test('grabbing anywhere slides the same: the grabbed point stays under the pointer', () => {
  const grabbed = { x: 2.5, z: -1 };
  const to = { x: 4, z: 0.5 };
  const moved = slideFrame(frame, grabbed, to);
  // A site point that was under the grab lands under the pointer.
  const site = { x: 1, y: 0, z: 1 };
  const before = fromSite(site, frame);
  const after = fromSite(site, moved);
  near(after.x - before.x, to.x - grabbed.x);
  near(after.z - before.z, to.z - grabbed.z);
  assert.equal(moved.yaw, frame.yaw);
});

test('a missing floor point leaves the frame where it is', () => {
  assert.equal(slideFrame(frame, null, { x: 1, z: 1 }), frame);
  assert.equal(slideFrame(frame, { x: 1, z: 1 }, null), frame);
  assert.equal(turnToward(frame, frameCenter(corners), 0, null), frame);
});

test('a quarter turn moves corner 1 clockwise about the centre and keeps the centre', () => {
  // Seen from above (looking down -y, +x to the right, +z towards the bottom of the picture) a
  // clock hand goes right -> down -> left -> up, i.e. +x -> +z: that is a positive yaw.
  const f = { origin: { x: 5, y: 0, z: 5 }, yaw: 0 };
  const c = frameCenter(corners);
  assert.deepEqual(c, { x: 2, z: 1 });
  const t = turnFrame(f, c, QUARTER);
  const c0 = fromSite({ x: c.x, y: 0, z: c.z }, f);
  const c1 = fromSite({ x: c.x, y: 0, z: c.z }, t);
  near(c1.x, c0.x); near(c1.z, c0.z);
  const p0 = fromSite(corners[1], f);
  const p1 = fromSite(corners[1], t);
  // Relative to the centre: before it is right of it (+x), after it is below it (+z).
  const r0 = { x: p0.x - c0.x, z: p0.z - c0.z };
  const r1 = { x: p1.x - c0.x, z: p1.z - c0.z };
  assert.ok(r0.x > 0 && Math.abs(r0.z) < 1e-9 + 1);
  assert.ok(r0.x * r1.z - r0.z * r1.x > 0); // positive cross: x -> z
  near(Math.hypot(r0.x, r0.z), Math.hypot(r1.x, r1.z));
  near(t.yaw, QUARTER);
});

test('turnToward follows the pointer around the centre', () => {
  const c = frameCenter(corners);
  const cw = fromSite({ x: c.x, y: 0, z: c.z }, frame);
  const grab = Math.atan2(0.5, 2); // pointer direction at grab, from the centre
  const pointer = { x: cw.x + 3 * Math.cos(grab + 1.1), z: cw.z + 3 * Math.sin(grab + 1.1) };
  const turned = turnToward(frame, c, grab, pointer);
  near(turned.yaw, frame.yaw + 1.1);
  const c2 = fromSite({ x: c.x, y: 0, z: c.z }, turned);
  near(c2.x, cw.x); near(c2.z, cw.z);
});

test('icon edges stay top/right/bottom on screen after a quarter turn', () => {
  const screen = (f) => corners.map((p) => {
    const w = fromSite(p, f);
    return { x: 100 + w.x * 40, y: 100 + w.z * 40 }; // a top-down picture: z down the screen
  });
  const c = frameCenter(corners);
  for (const f of [{ origin: { x: 0, y: 0, z: 0 }, yaw: 0 }, turnFrame({ origin: { x: 0, y: 0, z: 0 }, yaw: 0 }, c, QUARTER)]) {
    const pts = screen(f);
    const e = iconEdges(pts);
    const ys = pts.map((p) => p.y);
    const xs = pts.map((p) => p.x);
    assert.ok(e.top.y <= e.bottom.y);
    near(e.top.y, Math.min(...ys));
    near(e.bottom.y, Math.max(...ys));
    near(e.right.x, Math.max(...xs));
  }
  const upright = iconEdges([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 6 }, { x: 0, y: 6 }]);
  assert.deepEqual(upright, { top: { x: 5, y: 0 }, right: { x: 10, y: 3 }, bottom: { x: 5, y: 6 } });
  assert.deepEqual(clampInto({ x: -5, y: 99 }, { left: 0, top: 0, right: 100, bottom: 50 }, 8), { x: 8, y: 42 });
});

test('pitch, roll, height and zoom stop at their limits', () => {
  const p = DEFAULT_POSE;
  assert.equal(pitchFromDrag(p, 1e6).pitchDeg, POSE_LIMITS.pitchDeg[1]);
  assert.equal(pitchFromDrag(p, -1e6).pitchDeg, POSE_LIMITS.pitchDeg[0]);
  assert.equal(rollFromDrag(p, 1e6).rollDeg, POSE_LIMITS.rollDeg[1]);
  assert.equal(rollFromDrag(p, -1e6).rollDeg, POSE_LIMITS.rollDeg[0]);
  assert.equal(heightFromDrag(p, -1e6).heightM, POSE_LIMITS.heightM[1]);
  assert.equal(heightFromDrag(p, 1e6).heightM, POSE_LIMITS.heightM[0]);
  assert.equal(zoomBy(p, 1e3).fovDeg, POSE_LIMITS.fovDeg[0]);
  assert.equal(zoomBy(p, -1e3).fovDeg, POSE_LIMITS.fovDeg[1]);
  assert.ok(pitchFromDrag(p, 10).pitchDeg > p.pitchDeg);
  assert.ok(heightFromDrag(p, -10).heightM > p.heightM);
  assert.ok(zoomBy(p, 1).fovDeg < p.fovDeg);
});

test('a press inside the frame, on its edge or just beside it grabs it; one further off does not', () => {
  // A skewed quad as a perspective frame would be on screen
  const quad = [{ x: 100, y: 50 }, { x: 300, y: 60 }, { x: 360, y: 220 }, { x: 40, y: 200 }];
  assert.equal(insideQuad({ x: 200, y: 130 }, quad, 12), true);
  assert.equal(insideQuad({ x: 100, y: 50 }, quad, 12), true); // a corner
  assert.equal(insideQuad({ x: 200, y: 47 }, quad, 12), true); // just outside the far edge
  assert.equal(insideQuad({ x: 200, y: 30 }, quad, 12), false);
  assert.equal(insideQuad({ x: 380, y: 230 }, quad, 12), false);
  assert.equal(insideQuad({ x: 200, y: 47 }, quad, 0), false);
  // Wound the other way, the same
  assert.equal(insideQuad({ x: 200, y: 130 }, [...quad].reverse(), 0), true);
  // Nothing to grab
  assert.equal(insideQuad({ x: 0, y: 0 }, [], 12), false);
  assert.equal(insideQuad({ x: 0, y: 0 }, null, 12), false);
});

test('on a frame turned diagonally the three icons sit on three different edges', () => {
  // A diamond: its top-right edge is both the highest and the right-most
  const diamond = [{ x: 100, y: 0 }, { x: 210, y: 100 }, { x: 100, y: 190 }, { x: 0, y: 100 }];
  const e = iconEdges(diamond);
  const keys = [e.top, e.right, e.bottom].map((p) => `${p.x},${p.y}`);
  assert.equal(new Set(keys).size, 3, keys.join(' '));
  assert.deepEqual(e.top, { x: 155, y: 50 });
  assert.deepEqual(e.bottom, { x: 155, y: 145 });
  // The right-most edge is taken already: the tilt goes on the right-most corner
  assert.deepEqual(e.right, { x: 210, y: 100 });
});

test('the height solved for puts the near floor point where the pointer is', () => {
  const H = 600;
  const pose = { ...DEFAULT_POSE, pitchDeg: 35, fovDeg: 50, heightM: 2 };
  const seenAt = (p, forward) => {
    // The camera looks down by pitch: a floor point `forward` ahead is atan(h / forward) below level
    const f = H / 2 / Math.tan((p.fovDeg * Math.PI) / 360);
    return H / 2 + f * Math.tan(Math.atan(p.heightM / forward) - (p.pitchDeg * Math.PI) / 180);
  };
  const y0 = seenAt(pose, 3);
  for (const dy of [-80, -10, 25, 120]) {
    const next = heightToFollow(pose, 3, y0 + dy, H);
    near(seenAt(next, 3), y0 + dy, 1e-6);
  }
  // At the horizon or above it: as low as the camera goes; far down the picture: as high. Never a throw
  assert.equal(heightToFollow(pose, 3, -5000, H).heightM, POSE_LIMITS.heightM[0]);
  assert.equal(heightToFollow(pose, 3, 1e7, H).heightM, POSE_LIMITS.heightM[1]);
  assert.equal(heightToFollow(pose, 0, 100, H), pose);
});

test('an icon stands off its edge, away from the frame\'s centre, clear of it', () => {
  const centre = { x: 100, y: 100 };
  const top = pushOut({ x: 100, y: 60 }, centre, 10, { w: 40, h: 15 });
  near(top.x, 100);
  near(top.y, 60 - 25);
  const right = pushOut({ x: 160, y: 100 }, centre, 10, { w: 40, h: 15 });
  near(right.x, 160 + 50);
  assert.deepEqual(pushOut(centre, centre, 10), { x: 100, y: 90 });
});

test('the room round a point inside a quad is its distance to the nearest edge; none outside', () => {
  const quad = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }];
  near(roomInside(quad, { x: 100, y: 50 }), 50);
  near(roomInside(quad, { x: 20, y: 50 }), 20);
  assert.equal(roomInside(quad, { x: 300, y: 50 }), 0);
});

const WAREHOUSE = [{ x: 0, z: 0 }, { x: 21, z: 0 }, { x: 21, z: 14 }, { x: 0, z: 14 }];

test('toSiteFloor undoes fromSite on the floor', () => {
  const world = fromSite({ x: 2.5, y: 0, z: -1.25 }, frame);
  const back = toSiteFloor(frame, world);
  near(back.x, 2.5);
  near(back.z, -1.25);
});

test('a floor point on a frame whose corners are partly behind the camera still takes hold of it', () => {
  // The old start: corner 1 under the middle of the picture (2.5 m up, 30 degrees down), so the
  // far half of the 21 x 14 m floor runs behind the camera, which stands at world (0, 0)
  const start = { origin: { x: 0, y: 0, z: -2.5 / Math.tan(Math.PI / 6) }, yaw: 0 };
  // The floor point under the middle of the picture is on the frame (its corner 1); one a metre in, too
  assert.equal(onFrameFloor(WAREHOUSE, start, { x: start.origin.x, z: start.origin.z }), true);
  assert.equal(onFrameFloor(WAREHOUSE, start, { x: 1, z: start.origin.z + 1 }), true);
  // Just beside an edge, within the slop; well off it, not
  assert.equal(onFrameFloor(WAREHOUSE, start, { x: -0.1, z: start.origin.z + 1 }, 0.15), true);
  assert.equal(onFrameFloor(WAREHOUSE, start, { x: -1, z: start.origin.z + 1 }, 0.15), false);
  // No floor point (the sky): nothing
  assert.equal(onFrameFloor(WAREHOUSE, start, null), false);
});

test('the turned frame is hit in its own site coordinates', () => {
  const turned = { origin: { x: 0, y: 0, z: 0 }, yaw: Math.PI / 2 };
  // Site +x goes to world +z when turned a quarter
  assert.equal(onFrameFloor([{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 1 }, { x: 0, z: 1 }], turned, { x: -0.5, z: 3 }), true);
  assert.equal(onFrameFloor([{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 1 }, { x: 0, z: 1 }], turned, { x: 3, z: 0.5 }), false);
});

test('clipPolygon keeps the part where the value is at least zero', () => {
  const square = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }];
  const left = clipPolygon(square, (p) => 1 - p.x);
  assert.equal(left.length, 4);
  for (const p of left) assert.ok(p.x <= 1 + 1e-9);
  assert.ok(left.some((p) => near1(p, { x: 1, y: 0 })) && left.some((p) => near1(p, { x: 1, y: 2 })));
  assert.deepEqual(clipPolygon(square, () => 1), square);
  assert.deepEqual(clipPolygon(square, () => -1), []);
  // A corner cut off makes five
  assert.equal(clipPolygon(square, (p) => 3 - p.x - p.y).length, 5);
});

test('inFrontPart is the frame cut at the camera: the far half behind is dropped', () => {
  const pose = { ...DEFAULT_POSE, heightM: 2.5, pitchDeg: 30 };
  const start = { origin: { x: 0, y: 0, z: -2.5 / Math.tan(Math.PI / 6) }, yaw: 0 };
  const world = WAREHOUSE.map((c) => fromSite({ x: c.x, y: 0, z: c.z }, start));
  const part = inFrontPart(world, pose, 0.1);
  assert.ok(part.length >= 3);
  const pitch = (pose.pitchDeg * Math.PI) / 180;
  for (const p of part) assert.ok(pose.heightM * Math.sin(pitch) - p.z * Math.cos(pitch) >= 0.1 - 1e-9);
  // All in front: unchanged. All behind: nothing
  const ahead = [{ x: -1, z: -5 }, { x: 1, z: -5 }, { x: 1, z: -4 }, { x: -1, z: -4 }];
  assert.deepEqual(inFrontPart(ahead, pose, 0.1), ahead);
  assert.deepEqual(inFrontPart(ahead.map((p) => ({ x: p.x, z: -p.z + 10 })), pose, 0.1), []);
});

function near1(a, b) { return Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9; }

test('floorSlopM is how far a slop of pixels reaches on the floor, capped near the horizon', () => {
  const floor = { x: 0, z: -5 };
  near(floorSlopM(floor, [{ x: 0.05, z: -5 }, { x: 0, z: -5.12 }]), 0.12);
  // Missing neighbours are left out; none at all is the fallback
  near(floorSlopM(floor, [null, { x: 0.2, z: -5 }]), 0.2);
  near(floorSlopM(floor, [null, null]), GRAB_SLOP_M);
  // Near the horizon a pixel reaches metres: never more than the cap
  assert.equal(MAX_GRAB_SLOP_M, 1);
  near(floorSlopM(floor, [{ x: 0, z: -45 }]), MAX_GRAB_SLOP_M);
  near(floorSlopM(floor, [{ x: 0, z: -45 }], { cap: 0.5 }), 0.5);
});

test('a press near the horizon two metres off a far frame does not take hold of it', () => {
  const far = { origin: { x: -1, y: 0, z: -60 }, yaw: 0 };
  const quad = [{ x: 0, z: 0 }, { x: 2, z: 0 }, { x: 2, z: 2 }, { x: 0, z: 2 }];
  const press = { x: 0, z: -62 };
  // A pixel reaching 30 m there would have taken it; the capped slop does not
  assert.equal(onFrameFloor(quad, far, press, 30), true);
  assert.equal(onFrameFloor(quad, far, press, floorSlopM(press, [{ x: 0, z: -92 }])), false);
});
