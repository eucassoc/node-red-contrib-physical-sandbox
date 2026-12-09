// What the hand's marks are made of and which robot a ray picks (src/pane/hand-marks.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { bandOnFloor, cylinderDistance, dashedRingOnFloor, nearestHit, type Standing } from '../../src/pane/hand-marks.js';

const g1: Standing = { id: 'g1-1', at: [0, 0, 0], radius: 0.3, height: 1.3 };

test('a ray through the body of a robot hits it, wherever on its height: the cylinder standing on its feet', () => {
  // From 3 m in front, 1.5 m up, aimed at the chest (1 m up)
  const chest = cylinderDistance({ origin: [0, 1.5, 3], direction: [0, -0.5 / Math.hypot(0.5, 3), -3 / Math.hypot(0.5, 3)] }, g1);
  assert.ok(chest !== null && chest > 2.6 && chest < 2.8, `the near side of the cylinder: ${chest}`);
  // Level, at the height of the head
  assert.ok(cylinderDistance({ origin: [0, 1.2, 3], direction: [0, 0, -1] }, g1) !== null);
  // Over its head
  assert.equal(cylinderDistance({ origin: [0, 1.6, 3], direction: [0, 0, -1] }, g1), null);
  // Beside it
  assert.equal(cylinderDistance({ origin: [0.5, 1, 3], direction: [0, 0, -1] }, g1), null);
  // Behind the eye
  assert.equal(cylinderDistance({ origin: [0, 1, 3], direction: [0, 0, 1] }, g1), null);
});

test('a ray straight down hits only inside the circle', () => {
  assert.ok(cylinderDistance({ origin: [0.1, 5, 0.1], direction: [0, -1, 0] }, g1) !== null);
  assert.equal(cylinderDistance({ origin: [0.5, 5, 0], direction: [0, -1, 0] }, g1), null);
});

test('of the robots a ray hits, the nearest is picked; none when it hits none', () => {
  const far: Standing = { id: 'far', at: [0, 0, -2], radius: 0.3, height: 1.3 };
  const ray = { origin: [0, 1, 3] as [number, number, number], direction: [0, 0, -1] as [number, number, number] };
  assert.equal(nearestHit(ray, [far, g1]), 'g1-1');
  assert.equal(nearestHit(ray, [far]), 'far');
  assert.equal(nearestHit({ origin: [5, 1, 3], direction: [0, 0, -1] }, [far, g1]), null);
});

test('a dashed ring is laid as faces on the floor (ROS: z 0), between its inner and outer radius', () => {
  const ring = dashedRingOnFloor({ radius: 0.34, width: 0.036, dashes: 18 });
  assert.equal(ring.positions.length % 3, 0);
  assert.equal(ring.indices.length, 18 * 3 * 6, 'three quads a dash');
  for (let i = 0; i < ring.positions.length; i += 3) {
    const r = Math.hypot(ring.positions[i], ring.positions[i + 1]);
    assert.ok(r > 0.304 - 1e-9 && r < 0.34 + 1e-9, `radius ${r}`);
    assert.equal(ring.positions[i + 2], 0);
  }
});

test('a band along a way is laid on the floor with its width; dashed when asked', () => {
  const solid = bandOnFloor([[0, 0], [2, 0]], { width: 0.05 });
  assert.equal(solid.indices.length, 6, 'one quad');
  const ys = [];
  for (let i = 0; i < solid.positions.length; i += 3) { ys.push(solid.positions[i + 1]); assert.ok(solid.positions[i + 2] > 0, 'just over the floor'); }
  assert.ok(Math.abs(Math.max(...ys) - 0.025) < 1e-9 && Math.abs(Math.min(...ys) + 0.025) < 1e-9, 'half the width each side');
  const dashed = bandOnFloor([[0, 0], [1, 0]], { width: 0.032, dash: 0.11, gap: 0.08 });
  assert.equal(dashed.indices.length / 6, Math.ceil(1 / 0.19), 'a quad a dash');
  assert.equal(bandOnFloor([[0, 0]], { width: 0.05 }).indices.length, 0);
});
