import test from 'node:test';
import assert from 'node:assert/strict';
import { centralBox } from '../../src/pscom/bg3d/central-box.js';

test('the box of the central points leaves the floaters out', () => {
  // A room 4 × 3 × 2.5 m of 1000 points, and 20 floaters far off
  const xyz: number[] = [];
  let seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 1000; i++) xyz.push(-2 + 4 * rnd(), 2.5 * rnd(), -1.5 + 3 * rnd());
  for (let i = 0; i < 20; i++) xyz.push(80 * rnd() - 40, 60 * rnd(), 80 * rnd() - 40);
  const box = centralBox(xyz, 0.05);
  assert.ok(box);
  assert.ok(box!.min[0] > -2.1 && box!.max[0] < 2.1, JSON.stringify(box));
  assert.ok(box!.min[1] > -0.1 && box!.max[1] < 2.6, JSON.stringify(box));
  assert.ok(box!.max[0] - box!.min[0] > 3, 'still most of the room');
});

test('no points, no box; a few points, their own box', () => {
  assert.equal(centralBox([], 0.05), null);
  assert.deepEqual(centralBox([0, 0, 0, 1, 2, 3], 0.05), { min: [0, 0, 0], max: [1, 2, 3] });
});
