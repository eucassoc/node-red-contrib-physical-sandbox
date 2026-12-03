import test from 'node:test';
import assert from 'node:assert/strict';
import { drivePath } from '../../src/pscom/drive-path.js';
import { driveSpecOf } from '../../src/pscom/drive-defaults.js';
import { arcSpeed } from '../../src/pscom/drive-speed.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not near ${b}`);
const at = (x, z, y = 0) => ({ x, y, z });
const start = { x: 0, y: 0, z: 0, yaw: 0 };

const slow = driveSpecOf({ locomotion: 'WheeledDifferential',
  motion: { steering: 'differential', minTurnRadiusM: 0, maxLinearVel: 1, maxLinearAcc: 1, maxYawRate: 1, maxYawAcc: 2 } });

test('a straight 10 m at 1 m/s and 1 m/s² takes 11 s, sampled at 10 Hz', () => {
  const { poses, durationS, distanceM } = drivePath({ start, points: [at(0, -10)], spec: slow });
  near(durationS, 11);
  near(distanceM, 10);
  near(poses[0].t, 0); near(poses[0].x, 0); near(poses[0].z, 0); near(poses[0].yaw, 0);
  near(poses[10].t, 1); near(poses[10].z, -0.5);        // end of the ramp
  const last = poses[poses.length - 1];
  near(last.t, 11); near(last.z, -10);
  assert.equal(poses.length, 111);
});

test('the machine stands still during a pivot and turns at the yaw rate', () => {
  const facingPlusX = { x: 0, y: 0, z: 0, yaw: -Math.PI / 2 };
  const { poses } = drivePath({ start: facingPlusX, points: [at(0, -10)], spec: slow });
  // Pivot of 90° at 1 rad/s with 2 rad/s² ramps: 0.5 + (π/2 − 0.5) + 0.5 ≈ 2.07 s
  const mid = poses.find((p) => p.t >= 1.0);
  near(mid.x, 0); near(mid.z, 0);
  assert.ok(mid.yaw > -Math.PI / 2 && mid.yaw < 0);
  const moving = poses.find((p) => p.z < -0.01);
  assert.ok(Math.abs(moving.yaw) < 1e-6, 'it sets off only once it faces the leg');
});

test('inside an arc the speed never exceeds the arc speed and the heading turns with it', () => {
  const path = drivePath({ start, points: [at(0, -6), at(-6, -6)], spec: slow });
  const arc = path.segments.find((s) => s.kind === 'arc');
  const vArc = arcSpeed(arc.radius, slow);
  const inArc = path.poses.filter((p) => Math.hypot(p.x - arc.center.x, p.z - arc.center.z) < arc.radius + 1e-3
                                        && p.z < arc.entry.z + 1e-6 && p.x > arc.exit.x - 1e-6 && p.yaw > 1e-6 && p.yaw < Math.PI / 2 - 1e-6);
  assert.ok(inArc.length > 2, 'expected samples inside the arc');
  for (let i = 1; i < inArc.length; i++) {
    const d = Math.hypot(inArc[i].x - inArc[i - 1].x, inArc[i].z - inArc[i - 1].z);
    assert.ok(d <= vArc * 0.1 + 1e-6, `stepped ${d} m in 0.1 s, over ${vArc * 0.1}`);
    assert.ok(inArc[i].yaw >= inArc[i - 1].yaw, 'the heading keeps turning left');
  }
});

test('height follows the polyline', () => {
  const { poses } = drivePath({ start, points: [at(0, -10, 2)], spec: slow });
  near(poses[0].y, 0);
  const mid = poses.find((p) => p.z <= -5);
  assert.ok(mid.y > 0.9 && mid.y < 1.1);
  near(poses[poses.length - 1].y, 2);
});

test('the final pose is the last point, facing the last leg, at rest', () => {
  const { poses } = drivePath({ start, points: [at(0, -6), at(-6, -6)], spec: slow });
  const last = poses[poses.length - 1];
  near(last.x, -6); near(last.z, -6); near(last.yaw, Math.PI / 2);
  const before = poses[poses.length - 2];
  assert.ok(Math.hypot(last.x - before.x, last.z - before.z) < 0.02, 'nearly stopped');
});

test('a cannot corner is driven through with the heading jumping at the corner', () => {
  const tractor = driveSpecOf({ locomotion: 'WheeledAckermann', motion: { footprint: { lengthM: 2.5, widthM: 1.2 } } });
  const { poses, durationS } = drivePath({ start, points: [at(0, -1), at(-1, -1)], spec: tractor });
  assert.ok(durationS > 0);
  near(poses[poses.length - 1].x, -1);
  near(poses[poses.length - 1].yaw, Math.PI / 2);
});

test('no points gives the start alone', () => {
  const { poses, durationS } = drivePath({ start, points: [], spec: slow });
  assert.equal(poses.length, 1);
  near(poses[0].t, 0); near(poses[0].yaw, 0);
  near(durationS, 0);
});

test('a start already moving does not stop first', () => {
  const rolling = { x: 0, y: 0, z: 0, yaw: 0, speed: 1 };
  const { durationS } = drivePath({ start: rolling, points: [at(0, -10)], spec: slow });
  near(durationS, 10.5);   // no ramp up: 10 m less the 0.5 m stopping ramp at 1 m/s, plus the 1 s ramp
});

test('a pivot that straddles ±180° turns the short way', () => {
  // Facing +Z is yaw ±π. Start a hair to one side of it, and give a point that asks for a
  // hair to the other side: a 20° correction, not a 340° spin
  const start = { x: 0, y: 0, z: 0, yaw: -Math.PI + (10 * Math.PI / 180) };   // −170°
  const target = at(-Math.tan(10 * Math.PI / 180) * 10, 10);                  // heading +170°
  const { poses, segments } = drivePath({ start, points: [target], spec: slow });
  assert.equal(segments[0].kind, 'pivot');
  // 20° at 1 rad/s with 2 rad/s² ramps takes well under a second; a 340° spin takes over 6 s
  const pivotEnd = poses.find((p) => Math.hypot(p.x, p.z) > 0.01);
  assert.ok(pivotEnd.t < 1.5, `pivot took ${pivotEnd.t} s`);
  // Every yaw during the pivot stays within the 20° window between the two headings
  for (const p of poses.filter((q) => Math.hypot(q.x, q.z) <= 0.01)) {
    assert.ok(Math.abs(p.yaw) >= Math.PI - (10 * Math.PI / 180) - 1e-6, `yaw ${p.yaw} left the window`);
  }
});

test('a middle leg short enough for two arcs to share it still drives clean', () => {
  const { poses, segments } = drivePath({ start, points: [at(0, -6), at(-1, -6), at(-1, 0)], spec: slow });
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
