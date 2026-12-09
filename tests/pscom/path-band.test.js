import test from 'node:test';
import assert from 'node:assert/strict';
import { bandFromPolyline, bandFromSegments } from '../../src/pscom/path-band.js';
import { drivePath } from '../../src/pscom/drive-path.js';
import { driveSpecOf } from '../../src/pscom/drive-defaults.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not near ${b}`);

test('a solid band along one straight is a single quad of the given width', () => {
  const { positions, indices } = bandFromPolyline([{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -4 }], { width: 0.1 });
  assert.equal(positions.length, 4 * 3);
  assert.deepEqual(indices, [0, 1, 2, 1, 3, 2]);
  // Width lies across the direction of travel (along X here)
  near(Math.abs(positions[0] - positions[3]), 0.1);
  near(positions[1], 0.01);   // lifted off the floor
});

test('a dotted band breaks into dashes', () => {
  const { indices } = bandFromPolyline([{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }], { width: 0.05, dash: 0.1, gap: 0.1 });
  assert.equal(indices.length / 6, 5);
});

test('a band along a path with an arc has more quads than straights alone', () => {
  const spec = driveSpecOf({ locomotion: 'WheeledDifferential' });
  const path = drivePath({ start: { x: 0, y: 0, z: 0, yaw: 0 }, points: [{ x: 0, y: 0, z: -6 }, { x: -6, y: 0, z: -6 }], spec });
  const band = bandFromSegments(path.segments, { width: 0.05 });
  const quads = band.indices.length / 6;
  // 90° in 15° folds: 6 quads for the arc, plus one per straight
  assert.equal(quads, 6 + 2);
});

test('a pivot draws nothing, and heights are carried', () => {
  const band = bandFromSegments([
    { kind: 'pivot', at: { x: 0, z: 0 }, y: 0, yawFrom: 0, yawTo: 1 },
    { kind: 'line', from: { x: 0, z: 0 }, to: { x: 0, z: -2 }, yaw: 0, lengthM: 2, y0: 0, y1: 1 },
  ], { width: 0.05 });
  assert.equal(band.indices.length / 6, 1);
  near(band.positions[1], 0.01);
  near(band.positions[7], 1.01);
});
