// An Isaac Lab recording (HDF5) read as a motion (PS.com app/src/isaac-read.js, copied to src/pscom/isaac-read.js): its demos, the robot by the
// environment's name, the joint angles as they are. Made against small sample files written with h5py in
// the layout described in the design (§13.2) — not against a real Isaac Lab file (未確認).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { File } from 'jsfive';
import { ISAAC_STEP_S, isaacRecording, readIsaacDemo } from '../../src/pscom/isaac-read.js';
import { motionOf, recordOf } from '../../src/pscom/lerobot-read.js';

const open = (name) => {
  const b = readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
  return new File(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), name);
};
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return 'read'; };
const PANDA = [1, 2, 3, 4, 5, 6, 7].map((n) => `panda_joint${n}`).concat(['panda_finger_joint1', 'panda_finger_joint2']);
const LIMITS = Object.fromEntries(PANDA.map((n) => [n, n.includes('finger') ? [0, 0.04] : [-2.9, 2.9]]));

test('a recording\'s demos and its robot, by the environment it was recorded in', () => {
  const rec = isaacRecording(open('isaac-sample.hdf5'));
  assert.equal(rec.env, 'Isaac-Stack-Cube-Franka-IK-Rel-v0');
  assert.equal(rec.robot.product, 'physical-sandbox/panda');
  assert.deepEqual(rec.robot.names, PANDA);
  assert.deepEqual(rec.demos, [{ name: 'demo_0', index: 0, steps: 50 }, { name: 'demo_1', index: 1, steps: 50 }]);
  // demos in the order of their numbers, not of their names
  assert.deepEqual(isaacRecording(open('isaac-columns.hdf5')).demos.map((d) => d.index), [0, 2, 10]);
});

test('one demo: the absolute joint positions, one step of the environment apart, as radians of the catalog robot', () => {
  const read = readIsaacDemo(open('isaac-sample.hdf5'), 1);
  assert.deepEqual(read.names, PANDA);
  assert.equal(read.values.length, 50);
  assert.equal(read.t[1], ISAAC_STEP_S);
  assert.equal(read.assumedStep, true, 'the step is not in the file: said to be assumed');
  assert.equal(read.info.robot_type, 'Isaac-Stack-Cube-Franka-IK-Rel-v0');
  const rec = isaacRecording(open('isaac-sample.hdf5'));
  const motion = motionOf(read, rec.robot, LIMITS);
  assert.equal(motion.joints.panda_joint1.length, 50);
  assert.ok(Math.abs(motion.joints.panda_finger_joint1[0] - 0.02) < 1e-6);
  const record = recordOf({ motion, product: 'physical-sandbox/panda:1', repo: 'stack.hdf5', episode: 1, source: { isaacLab: 'stack.hdf5', demo: 'demo_1' } });
  assert.deepEqual(record.source, { isaacLab: 'stack.hdf5', demo: 'demo_1' });
  assert.equal(record.traces[0].samples.length, 50);
});

test('what cannot be read is refused with its reason', () => {
  // values relative to a resting pose only: not angles, so not shown as angles
  assert.equal(code(() => readIsaacDemo(open('isaac-relative.hdf5'), 0)), 'relative');
  assert.equal(code(() => isaacRecording(open('isaac-ur10.hdf5'))), 'no-robot');
  assert.equal(code(() => readIsaacDemo(open('isaac-columns.hdf5'), 2)), 'bad-data', 'seven columns for a robot of nine joints');
  assert.equal(code(() => readIsaacDemo(open('isaac-sample.hdf5'), 7)), 'no-episode');
  assert.equal(code(() => readIsaacDemo(open('isaac-sample.hdf5'), -1)), 'no-episode');
  assert.equal(code(() => isaacRecording({ get: () => { throw new Error('data not found in group'); }, keys: [] })), 'not-isaac');
  assert.equal(code(() => isaacRecording(null)), 'not-isaac');
});
