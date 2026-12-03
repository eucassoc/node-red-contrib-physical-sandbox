import test from 'node:test';
import assert from 'node:assert/strict';
import { drivePath } from '../../src/pscom/drive-path.js';
import { driveSpecOf } from '../../src/pscom/drive-defaults.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not near ${b}`);

// A Scout as its profile will carry it: fast, turns on the spot, 0.93 m long
const scout = driveSpecOf({
  locomotion: 'WheeledDifferential',
  motion: { steering: 'differential', minTurnRadiusM: 0, maxLinearVel: 1.5, maxLinearAcc: 1.0,
            maxYawRate: 1.5, maxYawAcc: 2.0, footprint: { lengthM: 0.93, widthM: 0.70 } },
});
const serving = driveSpecOf({ locomotion: 'WheeledDifferential' });   // the defaults row
const tractor = driveSpecOf({ locomotion: 'WheeledAckermann', motion: { footprint: { lengthM: 2.5, widthM: 1.2 } } });
const drone = driveSpecOf({ locomotion: 'Flying' });

const at = (x, z, y = 0) => ({ x, y, z });
const facingMinusZ = { x: 0, y: 0, z: 0, yaw: 0 };

test('a wide right angle is rounded with an arc; the start and end are exact', () => {
  const path = drivePath({ start: facingMinusZ, points: [at(0, -6), at(-6, -6)], spec: scout });
  const kinds = path.segments.map((s) => s.kind);
  assert.deepEqual(kinds, ['line', 'arc', 'line']);
  assert.equal(path.corners.length, 1);
  assert.equal(path.corners[0].choice, 'arc');
  assert.equal(path.corners[0].reason, 'time');
  assert.equal(path.corners[0].index, 0);
  // The first line starts where the machine stands; the last ends on the last point
  near(path.segments[0].from.x, 0); near(path.segments[0].from.z, 0);
  near(path.segments[2].to.x, -6); near(path.segments[2].to.z, -6);
  // The arc's tangent points sit before and after the corner, not on it
  const arc = path.segments[1];
  assert.ok(arc.entry.z > -6 && arc.exit.x < 0);
  assert.ok(arc.radius > 0.5);
});

test('the arc shrinks to fit short legs, never past half a leg', () => {
  const path = drivePath({ start: facingMinusZ, points: [at(0, -2), at(-2, -2)], spec: scout });
  const arc = path.segments.find((s) => s.kind === 'arc');
  assert.ok(arc, 'expected an arc');
  assert.ok(arc.tangentM <= 1 + 1e-9);
});

test('a differential machine pivots where the arc would be smaller than half its length', () => {
  // Legs of 0.5 m: the fitting radius is 0.25 m, under the 0.465 m floor
  const path = drivePath({ start: facingMinusZ, points: [at(0, -0.5), at(-0.5, -0.5)], spec: scout });
  assert.equal(path.corners[0].choice, 'pivot');
  assert.equal(path.corners[0].reason, 'footprint');
  assert.deepEqual(path.segments.map((s) => s.kind), ['line', 'pivot', 'line']);
  const pivot = path.segments[1];
  near(pivot.at.x, 0); near(pivot.at.z, -0.5);
  near(pivot.yawFrom, 0); near(pivot.yawTo, Math.PI / 2);
});

test('a sharp but roomy corner is still an arc: stopping to pivot costs more time', () => {
  // 150°: the fitting radius for 6 m legs is 3 / tan(75°) ≈ 0.8 m, above the floor. The
  // arc is driven at about 0.9 m/s and takes ~2.4 s; stopping, turning and setting off
  // again takes ~8 s. Arcs win whenever they fit; pivots come from the floor and reversals
  const path = drivePath({ start: facingMinusZ, points: [at(0, -6), at(-3, -0.8)], spec: scout });
  assert.equal(path.corners[0].choice, 'arc');
  assert.equal(path.corners[0].reason, 'time');
  assert.ok(path.corners[0].radius < 1);
});

test('a reversal is a pivot: no arc fits at all', () => {
  const path = drivePath({ start: facingMinusZ, points: [at(0, -6), at(0, 0)], spec: scout });
  assert.equal(path.corners[0].choice, 'pivot');
  assert.equal(path.corners[0].reason, 'noRoom');
  near(Math.abs(path.segments[1].yawTo - path.segments[1].yawFrom), Math.PI);
});

test('a machine that cannot pivot marks the corner it cannot take and drives on', () => {
  // A tractor needs 3 m; 1 m legs cannot hold that
  const path = drivePath({ start: facingMinusZ, points: [at(0, -1), at(-1, -1)], spec: tractor });
  assert.equal(path.corners[0].choice, 'cannot');
  assert.equal(path.corners[0].reason, 'noRoom');
  assert.deepEqual(path.segments.map((s) => s.kind), ['line', 'line']);
  near(path.segments[1].to.x, -1);
});

test('a machine that cannot pivot takes a wide corner as an arc no tighter than its minimum', () => {
  const path = drivePath({ start: facingMinusZ, points: [at(0, -20), at(-20, -20)], spec: tractor });
  const arc = path.segments.find((s) => s.kind === 'arc');
  assert.ok(arc.radius >= 3 - 1e-9);
});

test('an omni machine rounds every corner it has room for and never pivots there', () => {
  const path = drivePath({ start: facingMinusZ, points: [at(0, -6), at(-6, -6), at(-6, 0)], spec: drone });
  assert.deepEqual(path.corners.map((c) => c.choice), ['arc', 'arc']);
  assert.equal(path.segments.filter((s) => s.kind === 'pivot').length, 0);
});

test('a start that faces the wrong way pivots first (differential) or is marked (ackermann)', () => {
  const facingPlusX = { x: 0, y: 0, z: 0, yaw: -Math.PI / 2 };
  const d = drivePath({ start: facingPlusX, points: [at(0, -6)], spec: serving });
  assert.equal(d.segments[0].kind, 'pivot');
  assert.equal(d.corners[0].index, -1);
  assert.equal(d.corners[0].choice, 'pivot');
  assert.equal(d.corners[0].reason, 'heading');
  near(d.segments[0].yawFrom, -Math.PI / 2); near(d.segments[0].yawTo, 0);

  const a = drivePath({ start: facingPlusX, points: [at(0, -6)], spec: tractor });
  assert.equal(a.segments[0].kind, 'line');
  assert.equal(a.corners[0].index, -1);
  assert.equal(a.corners[0].choice, 'cannot');
  assert.equal(a.corners[0].reason, 'cannotPivot');
});

test('a start that already faces the first leg needs no pivot', () => {
  const d = drivePath({ start: facingMinusZ, points: [at(0, -6)], spec: serving });
  assert.deepEqual(d.segments.map((s) => s.kind), ['line']);
  assert.equal(d.corners.length, 0);
});

test('a single point is a path of its own', () => {
  const d = drivePath({ start: facingMinusZ, points: [at(-3, -3)], spec: serving });
  assert.deepEqual(d.segments.map((s) => s.kind), ['pivot', 'line']);
});

test('a corner that is not a corner is passed straight through', () => {
  const d = drivePath({ start: facingMinusZ, points: [at(0, -3), at(0, -6)], spec: serving });
  assert.deepEqual(d.segments.map((s) => s.kind), ['line', 'line']);
  assert.equal(d.corners[0].choice, 'arc');
  assert.equal(d.corners[0].reason, 'straight');
});

test('points on top of each other are dropped', () => {
  const d = drivePath({ start: facingMinusZ, points: [at(0, -3), at(0, -3.0005), at(0, -6)], spec: serving });
  assert.deepEqual(d.segments.map((s) => s.kind), ['line', 'line']);
});

test('a dropped duplicate does not shift the indices of the corners after it', () => {
  const d = drivePath({ start: facingMinusZ, points: [at(0, -3), at(0, -3.0003), at(-3, -3), at(-3, -6)], spec: serving });
  assert.deepEqual(d.corners.map((c) => c.index), [0, 2]);
});

test('no points is no path', () => {
  const d = drivePath({ start: facingMinusZ, points: [], spec: serving });
  assert.deepEqual(d.segments, []);
  assert.deepEqual(d.corners, []);
});

test('the path says whether it was built on defaults', () => {
  assert.equal(drivePath({ start: facingMinusZ, points: [at(0, -6)], spec: serving }).defaults, true);
  assert.equal(drivePath({ start: facingMinusZ, points: [at(0, -6)], spec: scout }).defaults, false);
});

test('heights ride along: a line carries the heights of its ends, an arc those of its tangent points', () => {
  const d = drivePath({ start: facingMinusZ, points: [at(0, -6, 1.2), at(-6, -6, 1.2)], spec: scout });
  near(d.segments[0].y0, 0);
  near(d.segments[0].y1, 1.2 * (d.segments[0].lengthM / 6));   // partway up the first leg
  near(d.segments[1].y1, 1.2);
  near(d.segments[2].y1, 1.2);
});

test('a middle leg short enough for two arcs to share it still drives clean', () => {
  const path = drivePath({ start: facingMinusZ, points: [at(0, -6), at(-1, -6), at(-1, 0)], spec: scout });
  const { poses, segments } = path;
  assert.ok(poses.every((p) => Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.yaw)));
  const endOf = (seg) => (seg.kind === 'line' ? seg.to : seg.kind === 'arc' ? seg.exit : seg.at);
  for (let i = 1; i < segments.length; i++) {
    if (segments[i].kind !== 'line') continue;
    const end = endOf(segments[i - 1]);
    near(segments[i].from.x, end.x, 1e-9); near(segments[i].from.z, end.z, 1e-9);
  }
  const last = poses[poses.length - 1];
  near(last.x, -1); near(last.z, 0);
  // The case this test exists for: the shared leg is used up by the two arcs' tangents
  assert.ok(segments.some((s) => s.kind === 'line' && s.lengthM < 1e-9), 'expected a zero-length line between the arcs');
});
