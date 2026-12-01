import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODES, DEFAULT_MODE, modeOf, sizeOf, boxOf, boxesOverlap, overlappingPairs, createPairTracker, createStopGate,
} from '../../src/pscom/collision.js';

// A delivery robot and a drone, as their bundle.json dimensions give them
const D = { lengthM: 0.89, widthM: 0.58, heightM: 0.353 };
const Q = { lengthM: 0.6, widthM: 0.6, heightM: 0.075 };

const boxAt = (size, x, y, yaw = 0, z = 0) => boxOf(size, { position: [x, y, z], yaw });

test('modeOf keeps the four modes and turns anything else into notify', () => {
  assert.deepEqual(MODES, ['off', 'notify', 'stopRobot', 'stopAll']);
  assert.equal(DEFAULT_MODE, 'notify');
  assert.equal(modeOf('stopAll'), 'stopAll');
  assert.equal(modeOf('stop'), 'notify');
  assert.equal(modeOf(undefined), 'notify');
});

test('sizeOf reads lengthM, widthM, heightM and refuses a missing or zero one', () => {
  assert.deepEqual(sizeOf({ dimensions: D }), D);
  assert.equal(sizeOf({}), null);
  assert.equal(sizeOf({ dimensions: { ...D, widthM: 0 } }), null);
  assert.equal(sizeOf({ dimensions: [1, 1, 1] }), null);
});

test('two delivery robots side by side overlap only when closer than their width', () => {
  const a = boxAt(D, 0, 0);
  assert.equal(boxesOverlap(a, boxAt(D, 0, 0.57)), true);
  assert.equal(boxesOverlap(a, boxAt(D, 0, 0.58)), false);
  assert.equal(boxesOverlap(a, boxAt(D, 0, 0.59)), false);
});

test('a turned box is tested by its own axes', () => {
  const a = boxAt(D, 0, 0);
  assert.equal(boxesOverlap(a, boxAt(D, 0.74, 0, Math.PI / 2)), false);
  assert.equal(boxesOverlap(a, boxAt(D, 0.73, 0, Math.PI / 2)), true);
  // Their axis-aligned bounds would overlap here; the boxes themselves do not
  assert.equal(boxesOverlap(a, boxAt(D, 0.7, 0.7, Math.PI / 4)), false);
});

test('a drone at 1.6 m does not hit a robot under it', () => {
  const robot = boxOf(D, { position: [0, 0, 0], yaw: 0 });
  assert.equal(boxesOverlap(boxOf(Q, { position: [0, 0, 1.6], yaw: 0 }), robot), false);
  assert.equal(boxesOverlap(boxOf(Q, { position: [0, 0, 0.3], yaw: 0 }), robot), true);
});

test('overlappingPairs sorts the ids and leaves related ones out', () => {
  const boxes = new Map([['c', boxAt(D, 0, 0)], ['b', boxAt(D, 0, 0)], ['a', boxAt(D, 0, 0)]]);
  const related = (a, b) => (a === 'a' && b === 'b') || (a === 'b' && b === 'a');
  assert.deepEqual(overlappingPairs(boxes, related), [['a', 'c'], ['b', 'c']]);
});

test('the tracker tells a pair once when it begins and once when it ends', () => {
  const t = createPairTracker();
  assert.deepEqual(t.update([['a', 'b']]), { began: [['a', 'b']], ended: [] });
  assert.deepEqual(t.update([['a', 'b']]), { began: [], ended: [] });
  assert.deepEqual(t.now(), [['a', 'b']]);
  assert.deepEqual(t.update([]), { began: [], ended: [['a', 'b']] });
  t.update([['a', 'b']]);
  assert.deepEqual(t.reset(), { ended: [['a', 'b']] });
  assert.deepEqual(t.now(), []);
});

function twoRobots() {
  const gate = createStopGate();
  const boxes = new Map([['a', boxAt(D, -2, 0)], ['b', boxAt(D, 0, 0)]]);
  return { gate, boxes };
}

test('the gate stops the one that moves into another, and the one standing still is not stopped', () => {
  const { gate, boxes } = twoRobots();
  assert.deepEqual(gate.mayMove('a', boxAt(D, -0.5, 0), boxes), { ok: false, with: 'b', first: true });
  assert.equal(gate.isStopped('a'), true);
  assert.equal(gate.isStopped('b'), false);
  assert.deepEqual([...gate.stopped()], [['a', 'b']]);
});

test('a stopped robot stays stopped', () => {
  const { gate, boxes } = twoRobots();
  gate.mayMove('a', boxAt(D, -0.5, 0), boxes);
  assert.deepEqual(gate.mayMove('a', boxAt(D, -3, 0), boxes), { ok: false, with: 'b', first: false });
});

test('two robots that start overlapped may both move', () => {
  const gate = createStopGate();
  const boxes = new Map([['a', boxAt(D, 0, 0)], ['b', boxAt(D, 0, 0)]]);
  assert.deepEqual(gate.mayMove('a', boxAt(D, 0.1, 0), boxes), { ok: true });
});

test('head on, both stop one after the other', () => {
  const { gate, boxes } = twoRobots();
  gate.mayMove('a', boxAt(D, -0.5, 0), boxes);
  // a stays where it was shown (-2); b now moves into it
  assert.deepEqual(gate.mayMove('b', boxAt(D, -1.5, 0), boxes), { ok: false, with: 'a', first: true });
  assert.equal(gate.isStopped('b'), true);
});

test('release frees them and says who was stopped by whom', () => {
  const { gate, boxes } = twoRobots();
  gate.mayMove('a', boxAt(D, -0.5, 0), boxes);
  gate.mayMove('b', boxAt(D, -1.5, 0), boxes);
  assert.deepEqual(gate.release(), [['a', 'b'], ['b', 'a']]);
  assert.equal(gate.isStopped('a'), false);

  gate.mayMove('a', boxAt(D, -0.5, 0), boxes);
  gate.mayMove('b', boxAt(D, -1.5, 0), boxes);
  assert.deepEqual(gate.release(['a']), [['a', 'b']]);
  assert.equal(gate.isStopped('b'), true);
});
