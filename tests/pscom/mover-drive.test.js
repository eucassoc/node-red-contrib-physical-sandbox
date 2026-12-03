import test from 'node:test';
import assert from 'node:assert/strict';
import { toDrive, fromDrive, planDrive, poseAt } from '../../src/pscom/mover-drive.js';
import { driveSpecOf } from '../../src/pscom/drive-defaults.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not near ${b}`);
const nearXYZ = (a, b, eps = 1e-6) => a.forEach((v, i) => near(v, b[i], eps));

const rover = driveSpecOf({ locomotion: 'WheeledDifferential' });
const drone = driveSpecOf({ locomotion: 'Flying' });

test('toDrive and fromDrive are inverses', () => {
  for (const pose of [
    { position: [1, -2, 0.5], yaw: 0 },
    { position: [0, 3, 0], yaw: Math.PI / 2 },
    { position: [-4, 0, 2], yaw: -2.5 },
    { position: [0.25, 0.75, 0], yaw: 3.1 },
  ]) {
    const back = fromDrive(toDrive(pose));
    nearXYZ(back.position, pose.position);
    near(Math.atan2(Math.sin(back.yaw - pose.yaw), Math.cos(back.yaw - pose.yaw)), 0);
  }
});

test('toDrive puts ROS z on three y and ROS y on three -z', () => {
  const d = toDrive({ position: [1, 2, 3], yaw: 0 });
  near(d.x, 1); near(d.y, 3); near(d.z, -2);
});

test('a robot facing ROS +X drives straight toward ROS [5,0,0] without turning', () => {
  const plan = planDrive({ from: { position: [0, 0, 0], yaw: 0 }, to: [{ position: [5, 0, 0] }], spec: rover });
  assert.deepEqual(plan.corners, []);
  assert.ok(plan.durationS > 0);
  for (const p of plan.poses) {
    near(p.yaw, 0);
    near(p.position[1], 0);
    near(p.position[2], 0);
  }
  nearXYZ(plan.poses.at(-1).position, [5, 0, 0]);
  // It moves forward along +X the whole way
  for (let i = 1; i < plan.poses.length; i++) assert.ok(plan.poses[i].position[0] >= plan.poses[i - 1].position[0] - 1e-9);
});

test('a robot facing ROS +Y drives straight toward ROS [0,5,0] without turning', () => {
  const plan = planDrive({ from: { position: [0, 0, 0], yaw: Math.PI / 2 }, to: [{ position: [0, 5, 0] }], spec: rover });
  assert.deepEqual(plan.corners, []);
  for (const p of plan.poses) {
    near(p.yaw, Math.PI / 2);
    near(p.position[0], 0);
  }
  nearXYZ(plan.poses.at(-1).position, [0, 5, 0]);
});

test('a plan to a point on the left turns left (positive ROS yaw change)', () => {
  // Facing +X, the target is straight to the left (+Y): the rover pivots anticlockwise
  const plan = planDrive({ from: { position: [0, 0, 0], yaw: 0 }, to: [{ position: [0, 5, 0] }], spec: rover });
  assert.equal(plan.corners.length, 1);
  assert.equal(plan.corners[0].choice, 'pivot');
  near(plan.poses.at(-1).yaw, Math.PI / 2);
  nearXYZ(plan.poses.at(-1).position, [0, 5, 0]);
  const turning = poseAt(plan, plan.poses[2].t);
  assert.ok(turning.turnRadps > 0, `turnRadps ${turning.turnRadps} should be positive`);
  assert.ok(turning.yaw > 0 && turning.yaw < Math.PI / 2);
});

test('a left corner on the way bends toward ROS +Y and ends facing +Y', () => {
  const plan = planDrive({
    from: { position: [0, 0, 0], yaw: 0 },
    to: [{ position: [5, 0, 0] }, { position: [5, 5, 0] }],
    spec: rover,
  });
  assert.equal(plan.corners.length, 1);
  assert.equal(plan.corners[0].index, 0);
  assert.equal(plan.corners[0].choice, 'arc');
  for (const p of plan.poses) assert.ok(p.position[1] >= -1e-9, `went right of the line: ${p.position}`);
  near(plan.poses.at(-1).yaw, Math.PI / 2);
  nearXYZ(plan.poses.at(-1).position, [5, 5, 0]);
});

test('poseAt the end is the target, forward speed 0', () => {
  const plan = planDrive({ from: { position: [0, 0, 0], yaw: 0 }, to: [{ position: [5, 0, 0] }], spec: rover });
  for (const t of [plan.durationS, plan.durationS + 10]) {
    const end = poseAt(plan, t);
    nearXYZ(end.position, [5, 0, 0]);
    near(end.yaw, 0);
    assert.equal(end.forwardMps, 0);
    assert.equal(end.turnRadps, 0);
  }
  const middle = poseAt(plan, plan.durationS / 2);
  assert.ok(middle.forwardMps > 0 && middle.forwardMps <= rover.maxLinearVel + 1e-6, `forwardMps ${middle.forwardMps}`);
  near(middle.turnRadps, 0);
  nearXYZ(poseAt(plan, -1).position, [0, 0, 0]);
});

test('poseAt interpolates linearly between the two bracketing samples', () => {
  const plan = { poses: [
    { t: 0, position: [0, 0, 0], yaw: 0 },
    { t: 1, position: [2, 0, 0], yaw: 0.5 },
    { t: 2, position: [2, 4, 0], yaw: 0.5 },
  ], durationS: 2, corners: [] };
  const p = poseAt(plan, 0.25);
  nearXYZ(p.position, [0.5, 0, 0]);
  near(p.yaw, 0.125);
  near(p.forwardMps, 2);
  near(p.turnRadps, 0.5);
  const q = poseAt(plan, 1.5);
  nearXYZ(q.position, [2, 2, 0]);
  near(q.forwardMps, 4);
});

test('poseAt wraps a turn through ±π instead of spinning the long way', () => {
  const plan = { poses: [
    { t: 0, position: [0, 0, 0], yaw: 3.1 },
    { t: 0.1, position: [0, 0, 0], yaw: -3.1 },
  ], durationS: 0.1, corners: [] };
  const p = poseAt(plan, 0.05);
  near(Math.abs(Math.atan2(Math.sin(p.yaw), Math.cos(p.yaw))), Math.PI, 1e-9);
  near(p.turnRadps, (2 * Math.PI - 6.2) / 0.1, 1e-9);
});

test('a plan of a single pose stands still', () => {
  const plan = planDrive({ from: { position: [1, 1, 0], yaw: 0.3 }, to: [], spec: rover });
  const p = poseAt(plan, 1);
  nearXYZ(p.position, [1, 1, 0]);
  near(p.yaw, 0.3);
  assert.equal(p.forwardMps, 0);
  assert.equal(p.turnRadps, 0);
});

test('a flying spec lifts the target by hoverM', () => {
  const plan = planDrive({
    from: { position: [0, 0, 1.5], yaw: 0 },
    to: [{ position: [3, 0, 0] }],
    spec: drone,
    hoverM: 1.5,
  });
  nearXYZ(plan.poses.at(-1).position, [3, 0, 1.5]);
  for (const p of plan.poses) near(p.position[2], 1.5);
  // A target already above the hover height keeps its own
  const high = planDrive({ from: { position: [0, 0, 1.5], yaw: 0 }, to: [{ position: [3, 0, 4] }], spec: drone, hoverM: 1.5 });
  near(high.poses.at(-1).position[2], 4);
});

test('a static machine has no plan', () => {
  assert.equal(planDrive({ from: { position: [0, 0, 0], yaw: 0 }, to: [{ position: [1, 0, 0] }], spec: null }), null);
});

test('a flyer takes off in place: a vertical-only drive climbs at its top speed', () => {
  const plan = planDrive({ from: { position: [0, 0, 0], yaw: 0.7 }, to: [{ position: [0, 0, 3] }], spec: drone });
  assert.ok(plan.durationS > 0);
  near(plan.durationS, 3 / drone.maxLinearVel);
  assert.deepEqual(plan.corners, []);
  nearXYZ(plan.poses.at(-1).position, [0, 0, 3]);
  for (const p of plan.poses) near(p.yaw, 0.7);
  const half = poseAt(plan, plan.durationS / 2);
  nearXYZ(half.position, [0, 0, 1.5]);
  assert.equal(half.forwardMps, 0);
  near(half.turnRadps, 0);
  // Sampled at 10 Hz like drive-path
  near(plan.poses[1].t - plan.poses[0].t, 0.1);
});

test('a flyer lands in place: a vertical-only drive descends to the target', () => {
  const plan = planDrive({ from: { position: [0, 0, 1.6], yaw: 0 }, to: [{ position: [0, 0, 0.3] }], spec: drone });
  assert.ok(plan.durationS > 0);
  nearXYZ(plan.poses.at(-1).position, [0, 0, 0.3]);
  near(poseAt(plan, plan.durationS).position[2], 0.3);
});

test('a target equal to the start is a single pose with no duration', () => {
  const plan = planDrive({ from: { position: [1, 2, 0], yaw: 0.2 }, to: [{ position: [1, 2, 0] }], spec: rover });
  assert.equal(plan.poses.length, 1);
  assert.equal(plan.durationS, 0);
  nearXYZ(plan.poses[0].position, [1, 2, 0]);
});

test('from.speed reaches drive-path: a rolling start arrives sooner', () => {
  const run = (speed) => planDrive({ from: { position: [0, 0, 0], yaw: 0, speed }, to: [{ position: [5, 0, 0] }], spec: rover });
  assert.ok(run(0.7).durationS < run(0).durationS, `${run(0.7).durationS} vs ${run(0).durationS}`);
});
