// A drawn robot's legs and wheels follow where its states put it (src/pane/leg-motion.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLegMotion, motionOf } from '../../src/pane/leg-motion.js';

function fakeRobot() {
  const joints = new Map<string, number>();
  return { joints, setJoint(name: string, value: number) { joints.set(name, value); } };
}

const G1 = { locomotion: 'BipedLegged', motion: {} };

test('a G1 strides while its states move it, and stands again when they stop', () => {
  const legs = createLegMotion(motionOf('physical-sandbox/g1:1', G1)!);
  const robot = fakeRobot();
  // Walking along +x at 0.5 m/s, a state every 100 ms, a frame every 20 ms
  const knees: number[] = [];
  let t = 0;
  for (let i = 0; i <= 30; i += 1) {
    legs.seen([i * 0.05, 0], 0, t);
    for (let f = 0; f < 5; f += 1) { t += 0.02; legs.frame(robot, t, {}); knees.push(robot.joints.get('left_knee_joint') ?? 0); }
  }
  assert.ok(Math.max(...knees) > 0.8, `the knee bends in swing: ${Math.max(...knees)}`);
  assert.ok(Math.min(...knees.slice(40)) < 0.3, 'and straightens in stance');
  const hips = new Set(knees.slice(40).map((k) => k.toFixed(2)));
  assert.ok(hips.size > 10, 'it keeps changing between the states, not only when one comes');
  // No more states: within a second it stands as PS.com's stance
  for (let f = 0; f < 60; f += 1) { t += 0.02; legs.frame(robot, t, {}); }
  assert.ok(Math.abs(robot.joints.get('left_knee_joint')! - 0.22) < 1e-9, `standing: ${robot.joints.get('left_knee_joint')}`);
  assert.ok(Math.abs(robot.joints.get('right_hip_pitch_joint')! + 0.10) < 1e-9);
  // And is then left alone
  robot.joints.clear();
  for (let f = 0; f < 10; f += 1) { t += 0.02; legs.frame(robot, t, {}); }
  assert.equal(robot.joints.size, 0);
});

test('a robot put somewhere else in one go does not stride: that is not a walk', () => {
  const legs = createLegMotion(motionOf('physical-sandbox/g1:1', G1)!);
  const robot = fakeRobot();
  legs.seen([0, 0], 0, 0);
  legs.seen([5, 0], 0, 0.1);
  legs.frame(robot, 0.11, {});
  legs.frame(robot, 0.13, {});
  assert.equal(robot.joints.size, 0);
});

test('a joint the states say is the states\': the gait leaves it alone', () => {
  const legs = createLegMotion(motionOf('physical-sandbox/g1:1', G1)!);
  const robot = fakeRobot();
  legs.seen([0, 0], 0, 0);
  legs.seen([0.05, 0], 0, 0.1);
  legs.frame(robot, 0.11, { left_knee_joint: 0.5 });
  legs.frame(robot, 0.13, { left_knee_joint: 0.5 });
  assert.equal(robot.joints.has('left_knee_joint'), false);
  assert.equal(robot.joints.has('right_knee_joint'), true);
});

test('turning on the spot keeps the legs moving', () => {
  const legs = createLegMotion(motionOf('physical-sandbox/g1:1', G1)!);
  const robot = fakeRobot();
  let t = 0;
  let most = 0;
  for (let i = 0; i <= 20; i += 1) {
    legs.seen([0, 0], i * 0.15, t);
    for (let f = 0; f < 5; f += 1) { t += 0.02; legs.frame(robot, t, {}); most = Math.max(most, robot.joints.get('left_knee_joint') ?? 0); }
  }
  assert.ok(most > 0.5, `the knee: ${most}`);
});

test('wheels roll by the distance over their radius; a machine that does not drive has no motion', () => {
  const data = { locomotion: 'WheeledDifferential', motion: {}, wheels: { radius: 0.1, halfTrack: 0.2, joints: [{ name: 'left', spin: 1, turn: -1 }, { name: 'right', spin: 1, turn: 1 }] } };
  const legs = createLegMotion(motionOf('someone/cart:1', data)!);
  const robot = fakeRobot();
  let t = 0;
  for (let i = 0; i <= 10; i += 1) {
    legs.seen([i * 0.1, 0], 0, t);
    for (let f = 0; f < 5; f += 1) { t += 0.02; legs.frame(robot, t, {}); }
  }
  // 1 m at 1 m/s: all but the first tenth of a second (no speed is known before the second state)
  const turned = robot.joints.get('left')!;
  assert.ok(turned > 8.5 && turned < 10.5, `about 10 rad: ${turned}`);
  assert.equal(motionOf('physical-sandbox/arm:1', { locomotion: 'Static' }), null);
  assert.equal(motionOf('someone/unknown:1', {}), null, 'nothing known of how it goes: nothing to step or roll');
});

test('standing is put on at once when asked (a robot just drawn)', () => {
  const legs = createLegMotion(motionOf('physical-sandbox/go2:1', { locomotion: 'QuadrupedLegged', motion: {} })!);
  const robot = fakeRobot();
  legs.stand(robot, {});
  assert.equal(robot.joints.get('FL_thigh_joint'), 0.8);
  legs.stand(robot, { FL_thigh_joint: 1 });
});
