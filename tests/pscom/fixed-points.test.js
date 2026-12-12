import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addFloorPoint, addRaisedPoint, moveFloorPoint, pointProblems, lineup, lineupWords, spreadFor, MIN_SPREAD_M,
  MIN_ANCHORS, DRIFT_PX, LOST_AFTER, PATCH_PX, SEARCH_PX,
} from '../../src/pscom/fixed-points.js';

const px = { u: 10, v: 20 };
const floorAt = (points, x, z) => addFloorPoint(points, { site: { x, y: 0, z }, pixel: px, note: '' });

test('a raised point stands straight above its base at the given height', () => {
  let pts = addFloorPoint([], { site: { x: 1, y: 0.1, z: 2 }, pixel: px, note: 'pillar' });
  assert.equal(pts[0].id, 'k1');
  const next = addRaisedPoint(pts, 'k1', 1.5, { u: 11, v: 5 });
  assert.equal(pts.length, 1);
  assert.equal(next.length, 2);
  assert.equal(next[1].kind, 'raised');
  assert.equal(next[1].baseId, 'k1');
  assert.deepEqual(next[1].site, { x: 1, y: 1.6, z: 2 });
  assert.equal(addRaisedPoint(pts, 'zz', 1, px), null);
  assert.equal(addRaisedPoint(pts, 'k1', 0, px), null);
  assert.equal(addFloorPoint([], { site: { x: 0, y: 0, z: 0 }, pixel: px, note: 'x'.repeat(60) })[0].note.length, 40);
});

test('three points are too few; four on one tile line are collinear; four spread out are decidable', () => {
  let pts = [];
  for (const [x, z] of [[0, 0], [1, 0], [2, 1]]) pts = floorAt(pts, x, z);
  assert.equal(pointProblems(pts).tooFew, true);
  assert.equal(pointProblems(pts).decidable, false);
  let line = [];
  for (const x of [0, 1, 2, 3]) line = floorAt(line, x, 0);
  const l = pointProblems(line);
  assert.equal(l.tooFew, false);
  assert.equal(l.collinear, true);
  assert.equal(l.decidable, false);
  let good = [];
  for (const [x, z] of [[0, 0], [2, 0], [2, 2], [0, 2]]) good = floorAt(good, x, z);
  const g = pointProblems(good);
  assert.deepEqual(g, { tooFew: false, collinear: false, tooClose: [], decidable: true });
  assert.equal(MIN_ANCHORS, 4);
});

test('scale points do not count as anchors and a close point is reported', () => {
  let pts = [];
  for (const [x, z] of [[0, 0], [2, 0], [2, 2]]) pts = floorAt(pts, x, z);
  pts = [...pts, { id: 'k4', kind: 'scale', site: { x: 0, y: 0, z: 2 }, pixel: px, note: '' }];
  assert.equal(pointProblems(pts).tooFew, true);
  let close = [];
  for (const [x, z] of [[0, 0], [0.1, 0], [2, 0], [2, 2]]) close = floorAt(close, x, z);
  const p = pointProblems(close);
  assert.deepEqual(p.tooClose, [0, 1]);
  assert.equal(p.decidable, false);
});

test('a raised point is not too close to its own base', () => {
  let pts = [];
  for (const [x, z] of [[0, 0], [2, 0], [2, 2]]) pts = floorAt(pts, x, z);
  pts = addRaisedPoint(pts, 'k1', 0.2, { u: 10, v: 5 });
  const p = pointProblems(pts);
  assert.deepEqual(p.tooClose, []);
  assert.equal(p.decidable, true);
  // Another anchor 20 cm from that raised point is still too close
  const near = addFloorPoint(pts, { site: { x: 0.1, y: 0, z: 0.1 }, pixel: px, note: '' });
  assert.ok(pointProblems(near).tooClose.length > 0);
});

test('lineup words: eye has no residual, tracked says the centimetres', () => {
  const eye = lineup({ method: 'eye', residualPx: 3, residualM: 0.02, at: 5 });
  assert.equal(eye.residualPx, null);
  assert.equal(eye.residualM, null);
  assert.deepEqual(lineupWords(eye), { key: 'lineup.eye' });
  const t = lineup({ method: 'tracked', residualPx: 2, residualM: 0.015, at: 5 });
  assert.deepEqual(lineupWords(t), { key: 'lineup.tracked', params: { cm: '1.5' } });
  assert.deepEqual(lineupWords(lineup({ method: 'cameraInfo', residualPx: 1, residualM: 0.03, at: 1 })),
    { key: 'lineup.cameraInfo', params: { cm: '3.0' } });
  assert.deepEqual(lineupWords(lineup({ method: 'tracked', residualPx: null, residualM: null, at: 1 })),
    { key: 'lineup.tracked', params: { cm: '?' } });
  assert.deepEqual([DRIFT_PX, LOST_AFTER, PATCH_PX, SEARCH_PX], [6, 3, 32, 48]);
});

test('moveFloorPoint moves a floor point and takes the points raised above it along', () => {
  let points = addFloorPoint([], { site: { x: 1, y: 0, z: 1 }, pixel: { u: 10, v: 10 }, note: 'post' });
  points = addRaisedPoint(points, 'k1', 1.5, { u: 10, v: 2 });
  points = addFloorPoint(points, { site: { x: 3, y: 0, z: 1 }, pixel: { u: 30, v: 10 } });
  const moved = moveFloorPoint(points, 'k1', { site: { x: 2, y: 0, z: 4 }, pixel: { u: 20, v: 40 } }, { k2: { u: 20, v: 30 } });
  assert.deepEqual(moved[0], { ...points[0], site: { x: 2, y: 0, z: 4 }, pixel: { u: 20, v: 40 } });
  assert.equal(moved[0].note, 'post');
  assert.deepEqual(moved[1].site, { x: 2, y: 1.5, z: 4 });
  assert.deepEqual(moved[1].pixel, { u: 20, v: 30 });
  assert.deepEqual(moved[2], points[2]);
  assert.equal(moveFloorPoint(points, 'k2', { site: { x: 0, y: 0, z: 0 }, pixel: { u: 0, v: 0 } }), null);
});

test('a floor the size of a sheet of paper asks for less room between fixed points', () => {
  const a4 = [{ x: 0, y: 0, z: 0 }, { x: 0.297, y: 0, z: 0 }, { x: 0.297, y: 0, z: 0.21 }, { x: 0, y: 0, z: 0.21 }];
  assert.equal(spreadFor(a4), 0.105);
  // A room keeps the 30 cm, and so does a place with no floor corners
  assert.equal(spreadFor([{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: 3 }, { x: 0, y: 0, z: 3 }]), MIN_SPREAD_M);
  assert.equal(spreadFor(null), MIN_SPREAD_M);
  let desk = [];
  for (const [x, z] of [[0, 0], [0.2, 0], [0.2, 0.2], [0, 0.2]]) desk = floorAt(desk, x, z);
  assert.equal(pointProblems(desk).decidable, false);
  assert.equal(pointProblems(desk, spreadFor(a4)).decidable, true);
});
