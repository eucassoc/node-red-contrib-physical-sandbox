import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIXED_IDLE, nextFixedStep, fixedGuidance, bandWords, depthOf, depthWords, dropOutlier, anchorAt,
  solveDroppingOutlier, canDecide, MOVED_SHOW_MS, saysMoved, floorFields,
  followSolve, storedPixelOnFrame, recordedSite, hasStarted,
} from '../../src/pscom/fixed-flow.js';
import { intrinsicsFromFov, extrinsicsFromPose, projectPoint } from '../../src/pscom/camera-model.js';
import { lineupWords } from '../../src/pscom/fixed-points.js';

const INTR = intrinsicsFromFov(60, 1280, 720);
const EXTR = extrinsicsFromPose({ fovDeg: 60, pitchDeg: 35, rollDeg: 0, heightM: 2.5 }, null);
const px = (u, v) => ({ u, v });

// Four fixed objects well apart on the floor (site = world here)
const OBJECTS = [{ x: -1.5, y: 0, z: -2 }, { x: 1.5, y: 0, z: -2 }, { x: 1.2, y: 0, z: -4.5 }, { x: -1.2, y: 0, z: -4 }];

const run = (state, ...events) => events.reduce(nextFixedStep, state);
const newPlace = (hasFloor, notes = []) => nextFixedStep(FIXED_IDLE, { type: 'start', knownSite: null, hasFloor, notes });
const fourScaleClicks = (s) => run(s, ...[1, 2, 3, 4].map((i) => ({ type: 'scale-click', pixel: px(100 * i, 500) })));
const solvedScale = (s) => nextFixedStep(s, { type: 'scale-solved', ok: true, residualPx: 0.4, residualM: 0.012 });
const pickAll = (s, objects = OBJECTS) => run(s, ...objects.map((site, i) => ({ type: 'anchor', site, pixel: px(200 + i * 100, 400) })));

test('a known site starts by finding its four anchors and never asks for the floor corners', () => {
  const s = nextFixedStep(FIXED_IDLE, {
    type: 'start', hasFloor: true,
    knownSite: { siteId: 's-1700000000000', found: [{ id: 'k1', pixel: px(10, 10) }, { id: 'k2', pixel: px(20, 10) }, { id: 'k3', pixel: px(30, 10) }, { id: 'k4', pixel: px(40, 10) }] },
  });
  assert.equal(s.step, 'confirming-anchors');
  assert.equal(s.siteId, 's-1700000000000');
  // All found: what the person judges is the floor
  assert.equal(fixedGuidance(s).key, 'fixed.checkFloor');
  // A scale click does nothing here: the corners are not asked for
  assert.equal(nextFixedStep(s, { type: 'scale-click', pixel: px(1, 1) }), s);
  assert.equal(canDecide(s), true);
  assert.equal(nextFixedStep(s, { type: 'confirm' }).step, 'deciding');
});

test('a known site with one anchor not found asks for that one to be clicked before it is confirmed', () => {
  let s = nextFixedStep(FIXED_IDLE, {
    type: 'start', hasFloor: true,
    knownSite: { siteId: 's-1700000000000', found: [{ id: 'k1', pixel: px(10, 10) }, { id: 'k2', pixel: null }, { id: 'k3', pixel: px(30, 10) }, { id: 'k4', pixel: px(40, 10) }] },
  });
  assert.deepEqual(fixedGuidance(s), { key: 'anchor.notFound', params: { n: 2 } });
  assert.equal(canDecide(s), false);
  assert.equal(nextFixedStep(s, { type: 'confirm' }), s);
  s = nextFixedStep(s, { type: 'found-click', pixel: px(22, 11) });
  assert.deepEqual(s.found[1].pixel, px(22, 11));
  assert.equal(canDecide(s), true);
  assert.deepEqual(fixedGuidance(s), { key: 'fixed.checkFloor' });
});

test('a new place on an RGB-only camera asks for the floor corners first, then for four fixed objects', () => {
  let s = newPlace(true, ['door', '', '', '']);
  assert.equal(s.step, 'scale');
  assert.deepEqual(fixedGuidance(s), { key: 'corner.clickNNote', params: { n: 1, note: 'door' } });
  s = nextFixedStep(s, { type: 'scale-click', pixel: px(100, 500) });
  assert.deepEqual(fixedGuidance(s), { key: 'corner.clickN', params: { n: 2 } });
  // An anchor click before the scale is solved is not taken
  assert.equal(nextFixedStep(s, { type: 'anchor', site: OBJECTS[0], pixel: px(1, 1) }), s);
  s = run(s, ...[2, 3, 4].map((i) => ({ type: 'scale-click', pixel: px(100 * i, 500) })));
  assert.equal(s.step, 'scale-ready');
  assert.equal(s.scale.length, 4);
  s = solvedScale(s);
  assert.equal(s.step, 'picking-anchors');
  // 2026-11-17: the fixed objects are no longer asked for. What is left to judge is the floor
  assert.deepEqual(fixedGuidance(s), { key: 'fixed.checkFloor' });
  // The lens was guessed from these very corners: no residual, and no fixed point to speak of
  assert.deepEqual(bandWords(s, 0), { key: 'lineup.corners', lost: false });
});

test('a floor without enough perspective says corner.flat and offers the other ways', () => {
  const s = nextFixedStep(fourScaleClicks(newPlace(true)), { type: 'scale-solved', ok: false });
  assert.equal(s.step, 'flat');
  assert.equal(fixedGuidance(s).key, 'corner.flat');
  assert.equal(s.otherWays, true);
  assert.equal(nextFixedStep(s, { type: 'redo' }).step, 'scale');
});

// 2026-11-17: the four corners and the lengths are enough. Fixed objects are still taken when an
// agent proposes them, and then there have to be four
test('with no fixed object the floor can be decided; once some are given, four are needed', () => {
  let s = solvedScale(fourScaleClicks(newPlace(true)));
  assert.equal(s.points.length, 0);
  assert.equal(canDecide(s), true);
  assert.equal(nextFixedStep(s, { type: 'decide' }).step, 'deciding');
  s = pickAll(s, OBJECTS.slice(0, 3));
  assert.equal(canDecide(s), false);
  assert.equal(nextFixedStep(s, { type: 'decide' }), s);
  assert.deepEqual(fixedGuidance(s), { key: 'anchor.pickN', params: { n: 4 } });
  s = pickAll(s, OBJECTS.slice(3));
  assert.equal(s.points.length, 4);
  assert.ok(s.points.every((p) => p.kind === 'floor'));
  assert.equal(canDecide(s), true);
  assert.equal(nextFixedStep(s, { type: 'decide' }).step, 'deciding');
});

test('decide is disabled until the points are decidable (four in a line are not)', () => {
  let s = solvedScale(fourScaleClicks(newPlace(true)));
  s = pickAll(s, [0, 1, 2, 3].map((i) => ({ x: i, y: 0, z: -3 })));
  assert.equal(canDecide(s), false);
  assert.equal(fixedGuidance(s).key, 'fixed.collinear');
});

test('a raised point is added straight above a floor point and counts as an anchor', () => {
  let s = pickAll(solvedScale(fourScaleClicks(newPlace(true))), OBJECTS.slice(0, 3));
  s = nextFixedStep(s, { type: 'raise', baseId: 'k1', heightM: 1.2, pixel: px(5, 5) });
  assert.equal(s.points.length, 4);
  assert.equal(s.points[3].kind, 'raised');
  assert.equal(s.points[3].site.y, 1.2);
  assert.equal(canDecide(s), true);
  // A height that is not a length is refused
  assert.equal(nextFixedStep(s, { type: 'raise', baseId: 'k1', heightM: 0, pixel: px(5, 5) }), s);
});

test('a record without a floor asks for the first length after the fourth click', () => {
  let s = newPlace(false);
  assert.equal(fixedGuidance(s).key, 'corner.newFloor');
  s = fourScaleClicks(s);
  assert.equal(s.step, 'edge');
  assert.equal(fixedGuidance(s).key, 'corner.edgeM');
  assert.equal(nextFixedStep(s, { type: 'edge', edgeM: -1 }), s);
  // The second length is not taken before the first
  assert.equal(nextFixedStep(s, { type: 'edge23', edge23M: 3 }), s);
});

test('a new place takes the depth the view read off the picture after the first length, and reaches scale-ready with a 4 x 3 rectangle', () => {
  let s = nextFixedStep(fourScaleClicks(newPlace(false)), { type: 'edge', edgeM: 4 });
  assert.equal(s.step, 'edge');
  assert.equal(s.edgeM, 4);
  // Nothing to ask: the depth is the picture's unless the view says it cannot tell
  assert.equal(fixedGuidance(s), null);
  assert.equal(s.depthAsked, false);
  assert.equal(nextFixedStep(s, { type: 'edge23', edge23M: 0 }), s);
  s = nextFixedStep(s, { type: 'edge23', edge23M: 3 });
  assert.equal(s.step, 'scale-ready');
  assert.equal(s.edge23M, 3);
  assert.deepEqual(s.siteCorners, [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: 3 }, { x: 0, y: 0, z: 3 }]);
});

test('a floor seen straight on asks for the depth; corners that fix no lens go to flat', () => {
  let s = nextFixedStep(fourScaleClicks(newPlace(false)), { type: 'edge', edgeM: 4 });
  // Not before the first length
  const unasked = fourScaleClicks(newPlace(false));
  assert.equal(nextFixedStep(unasked, { type: 'depth-needed' }), unasked);
  s = nextFixedStep(s, { type: 'depth-needed' });
  assert.equal(s.step, 'edge');
  assert.equal(s.depthAsked, true);
  assert.deepEqual(fixedGuidance(s), { key: 'corner.edge23M' });
  const flat = nextFixedStep(s, { type: 'edge-flat' });
  assert.equal(flat.step, 'flat');
  assert.equal(flat.otherWays, true);
  // Starting the corners again forgets that the depth was asked
  const again = nextFixedStep(flat, { type: 'redo' });
  assert.equal(again.step, 'scale');
  assert.equal(again.depthAsked, false);
  assert.equal(again.edge23M, null);
});

test('a corner dragged on a new floor carries the depth and corners the clicks now make', () => {
  let s = run(fourScaleClicks(newPlace(false)), { type: 'edge', edgeM: 4 }, { type: 'edge23', edge23M: 3 });
  s = nextFixedStep(s, { type: 'scale-solved', ok: true, residualPx: 0, residualM: 0 });
  const scale = s.scale.map((p, i) => (i === 2 ? { u: p.u + 10, v: p.v } : p));
  const corners = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: 3.5 }, { x: 0, y: 0, z: 3.5 }];
  const moved = nextFixedStep(s, { type: 'corners-moved', scale, points: [], edge23M: 3.5, siteCorners: corners });
  assert.equal(moved.edge23M, 3.5);
  assert.deepEqual(moved.siteCorners, corners);
  // A recording's floor moves no corners of its own
  const kept = nextFixedStep(s, { type: 'corners-moved', scale, points: [] });
  assert.equal(kept.edge23M, 3);
});

test('a new floor clicked the other way round takes the mirrored corners the solve stood on', () => {
  let s = run(fourScaleClicks(newPlace(false)), { type: 'edge', edgeM: 4 }, { type: 'edge23', edge23M: 3 });
  const mirrored = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: -3 }, { x: 0, y: 0, z: -3 }];
  s = nextFixedStep(s, { type: 'scale-solved', ok: true, residualPx: 0, residualM: 0, siteCorners: mirrored });
  assert.equal(s.step, 'picking-anchors');
  assert.deepEqual(s.siteCorners, mirrored);
});

test('a reversed click order on a recording\'s floor shows corner.reversed and goes back to corner 1', () => {
  let s = fourScaleClicks(newPlace(true, ['door', '', '', '']));
  s = nextFixedStep(s, { type: 'scale-solved', ok: false, reason: 'mirrored' });
  assert.equal(s.step, 'scale');
  assert.deepEqual(s.scale, []);
  assert.deepEqual(fixedGuidance(s), { key: 'corner.reversed' });
  // The first click of the next try goes on as usual
  s = nextFixedStep(s, { type: 'scale-click', pixel: px(1, 1) });
  assert.deepEqual(fixedGuidance(s), { key: 'corner.clickN', params: { n: 2 } });
});

test('the first day\'s lineup has no residual and the band says lineup.firstDay', () => {
  // The scale solve fits the corners it was solved from: 1e-14 is no measure of anything
  let s = nextFixedStep(fourScaleClicks(newPlace(true)), { type: 'scale-solved', ok: true, residualPx: 1e-14, residualM: 1e-15, lensKnown: false });
  assert.equal(s.lineup.residualPx, null);
  assert.equal(s.lineup.residualM, null);
  // Before any fixed point is on it, the floor is lined up on its corners alone: the band says so
  assert.deepEqual(bandWords(s, 0), { key: 'lineup.corners', lost: false });
  assert.deepEqual(bandWords(pickAll(s), 0), { key: 'lineup.firstDay', lost: false });
  s = nextFixedStep(pickAll(s), { type: 'decide' });
  s = nextFixedStep(s, { type: 'decided', siteId: 's-1700000000001', patches: 4, method: s.lineup.method, firstDay: s.lineup.firstDay, residualPx: 1e-14, residualM: 1e-15 });
  assert.equal(s.step, 'tracking');
  assert.equal(s.lineup.residualPx, null);
  assert.deepEqual(bandWords(s, 0), { key: 'lineup.firstDay', lost: false });
  // A new floor is a first day even with a calibrated lens; a recording's floor with one is not
  const newFloor = run(fourScaleClicks(newPlace(false)), { type: 'edge', edgeM: 4 }, { type: 'edge23', edge23M: 3 },
    { type: 'scale-solved', ok: true, residualPx: 0.2, residualM: 0.01, lensKnown: true });
  assert.equal(newFloor.lineup.firstDay, true);
  assert.equal(bandWords(pickAll(newFloor), 0).key, 'lineup.firstDay');
  const known = nextFixedStep(fourScaleClicks(newPlace(true)), { type: 'scale-solved', ok: true, residualPx: 0.4, residualM: 0.012, lensKnown: true });
  assert.deepEqual(bandWords(known, 0), { key: 'lineup.tracked', params: { cm: '1.2' }, lost: false });
  // The camera moved and was solved again: that residual is a real one
  s = nextFixedStep(s, { type: 'moved', residualPx: 0.8, residualM: 0.02, at: 0 });
  assert.deepEqual(bandWords(s, MOVED_SHOW_MS + 1), { key: 'lineup.tracked', params: { cm: '2.0' }, lost: false });
});

test('two anchors under 30 cm apart show fixed.tooClose', () => {
  const s = pickAll(solvedScale(fourScaleClicks(newPlace(true))), [OBJECTS[0], { x: -1.3, y: 0, z: -2.1 }, OBJECTS[2], OBJECTS[3]]);
  assert.equal(canDecide(s), false);
  assert.deepEqual(fixedGuidance(s), { key: 'fixed.tooClose', params: { a: 1, b: 2, cm: 30 } });
});

test('on a floor the size of a sheet of paper, anchors 20 cm apart can be decided and the line names the smaller limit', () => {
  const siteCorners = [{ x: 0, y: 0, z: 0 }, { x: 0.297, y: 0, z: 0 }, { x: 0.297, y: 0, z: 0.21 }, { x: 0, y: 0, z: 0.21 }];
  const desk = run(fourScaleClicks(newPlace(false)), { type: 'edge', edgeM: 0.297 }, { type: 'edge23', edge23M: 0.21 },
    { type: 'scale-solved', ok: true, residualPx: 0.4, residualM: 0.001, siteCorners });
  assert.equal(desk.step, 'picking-anchors');
  const apart = pickAll(desk, [{ x: 0, y: 0, z: 0 }, { x: 0.2, y: 0, z: 0 }, { x: 0.2, y: 0, z: 0.2 }, { x: 0, y: 0, z: 0.2 }]);
  assert.equal(canDecide(apart), true);
  const close = pickAll(desk, [{ x: 0, y: 0, z: 0 }, { x: 0.05, y: 0, z: 0 }, { x: 0.2, y: 0, z: 0.2 }, { x: 0, y: 0, z: 0.2 }]);
  assert.deepEqual(fixedGuidance(close), { key: 'fixed.tooClose', params: { a: 1, b: 2, cm: 11 } });
});

test('a redo on a known site keeps its site id', () => {
  let s = nextFixedStep(FIXED_IDLE, {
    type: 'start', hasFloor: true,
    knownSite: { siteId: 's-1700000000000', found: [1, 2, 3, 4].map((i) => ({ id: `k${i}`, pixel: px(10 * i, 10) })) },
  });
  s = nextFixedStep(s, { type: 'redo' });
  assert.equal(s.step, 'scale');
  assert.equal(s.replacing, 's-1700000000000');
  // A camera already in hand starts again from the fixed objects, still replacing that site
  const given = nextFixedStep(s, { type: 'start', knownSite: null, hasFloor: true, replacing: s.replacing, given: { lineup: { method: 'eye' } } });
  assert.equal(given.replacing, 's-1700000000000');
  s = nextFixedStep(pickAll(solvedScale(fourScaleClicks(s))), { type: 'decide' });
  assert.equal(s.replacing, 's-1700000000000');
  s = nextFixedStep(s, { type: 'decided', patches: 4, residualPx: 0.4, residualM: 0.012 });
  assert.equal(s.siteId, 's-1700000000000');
  // A known site whose anchors gave no camera is another place: nothing is replaced
  let failed = nextFixedStep(FIXED_IDLE, {
    type: 'start', hasFloor: true,
    knownSite: { siteId: 's-1700000000000', found: [1, 2, 3, 4].map((i) => ({ id: `k${i}`, pixel: px(10 * i, 10) })) },
  });
  failed = run(failed, { type: 'confirm' }, { type: 'redo' });
  assert.equal(failed.replacing, null);
});

test('three tracked points still follow the camera and report no residual', () => {
  const moved = extrinsicsFromPose({ fovDeg: 60, pitchDeg: 36, rollDeg: 0.5, heightM: 2.5 }, null);
  const worlds = [OBJECTS[0], OBJECTS[1], { x: 1.2, y: 1.5, z: -4.5 }];
  const points = worlds.map((world, i) => ({ id: `k${i + 1}`, world, pixel: projectPoint(INTR, moved, world) }));
  const solved = followSolve(INTR, points, EXTR);
  assert.ok(solved.extr, 'a pose');
  assert.equal(solved.lost, false);
  assert.equal(solved.residualPx, null);
  assert.equal(solved.residualM, null);
  const again = projectPoint(INTR, solved.extr, worlds[2]);
  assert.ok(Math.hypot(again.u - points[2].pixel.u, again.v - points[2].pixel.v) < 0.5);
  // Four keep their residual; two cannot place a camera and count as lost
  const four = [...points, { id: 'k4', world: OBJECTS[3], pixel: projectPoint(INTR, moved, OBJECTS[3]) }];
  assert.ok(Number.isFinite(followSolve(INTR, four, EXTR).residualPx));
  assert.deepEqual(followSolve(INTR, points.slice(0, 2), EXTR), { lost: true, extr: null, residualPx: null, residualM: null });
});

test('a stored pixel from a 1920-wide picture lands at the right grey pixel on a 1280-wide one', () => {
  // A 640-wide grey frame of the 1280 x 720 picture: half a source pixel per grey pixel
  assert.deepEqual(storedPixelOnFrame({ u: 960, v: 540 }, { width: 1920, height: 1080 }, { width: 1280, height: 720 }, 0.5), { u: 320, v: 180 });
  // The same size as before, or no size kept: taken as it is
  assert.deepEqual(storedPixelOnFrame({ u: 100, v: 50 }, { width: 1280, height: 720 }, { width: 1280, height: 720 }, 0.5), { u: 50, v: 25 });
  assert.deepEqual(storedPixelOnFrame({ u: 100, v: 50 }, null, { width: 1280, height: 720 }, 0.5), { u: 50, v: 25 });
});

test('a site known from the recording but with no pictures on this computer asks for each anchor by click and ends untracked with lineup.noPatches', () => {
  const site = {
    id: 's-1700000000005',
    fixedPoints: [{ id: 'c1', kind: 'scale', site: OBJECTS[0] }, ...OBJECTS.map((o, i) => ({ id: `k${i + 1}`, kind: 'floor', site: o }))],
    camera: { width: 1280, height: 720, intr: INTR, extr: EXTR },
  };
  const other = { ...site, id: 's-1700000000006' };
  assert.equal(recordedSite([other, site], 's-1700000000005'), site);
  assert.equal(recordedSite([other], 's-1700000000005'), null);
  assert.equal(recordedSite([{ ...site, camera: null }], 's-1700000000005'), null);
  assert.equal(recordedSite([site], null), null);
  // Every anchor unfound: each is asked for by click, in order
  let s = nextFixedStep(FIXED_IDLE, {
    type: 'start', hasFloor: true,
    knownSite: { siteId: site.id, found: site.fixedPoints.filter((p) => p.kind !== 'scale').map((p) => ({ id: p.id, pixel: null })) },
  });
  assert.equal(s.step, 'confirming-anchors');
  for (let n = 1; n <= 4; n++) {
    assert.deepEqual(fixedGuidance(s), { key: 'anchor.notFound', params: { n } });
    assert.equal(canDecide(s), false);
    s = nextFixedStep(s, { type: 'found-click', pixel: projectPoint(INTR, EXTR, OBJECTS[n - 1]) });
  }
  assert.equal(canDecide(s), true);
  s = run(s, { type: 'confirm' }, { type: 'decided', siteId: site.id, patches: 0, residualPx: 0.3, residualM: 0.01 });
  assert.equal(s.step, 'untracked');
  assert.deepEqual(bandWords(s, 0), { key: 'lineup.noPatches', lost: false });
});

test('the fixed points count as started once a click or a decision was made', () => {
  assert.equal(hasStarted(FIXED_IDLE), false);
  assert.equal(hasStarted(newPlace(true)), false);
  assert.equal(hasStarted(nextFixedStep(newPlace(true), { type: 'scale-click', pixel: px(1, 1) })), true);
  assert.equal(hasStarted(pickAll(solvedScale(fourScaleClicks(newPlace(true))), OBJECTS.slice(0, 1))), true);
  assert.equal(hasStarted({ ...FIXED_IDLE, step: 'tracking' }), true);
});

test('the by-eye line-up is reachable only through "other ways"', () => {
  const s = newPlace(true);
  assert.equal(nextFixedStep(s, { type: 'by-eye' }), s);
  const offered = nextFixedStep(s, { type: 'other-ways' });
  assert.equal(offered.otherWays, true);
  assert.equal(offered.step, 'scale');
  const eye = nextFixedStep(offered, { type: 'by-eye' });
  assert.equal(eye.step, 'by-eye');
  assert.deepEqual(eye.lineup, { method: 'eye', residualPx: null, residualM: null });
  assert.deepEqual(bandWords(eye, 0), { key: 'lineup.eye', lost: false });
});

test('dropOutlier names the one whose residual is over three times the median and over 2 px', () => {
  assert.equal(dropOutlier([{ id: 'k1', errPx: 0.5 }, { id: 'k2', errPx: 0.6 }, { id: 'k3', errPx: 0.4 }, { id: 'k4', errPx: 9 }]), 'k4');
  assert.equal(dropOutlier([{ id: 'k1', errPx: 0.5 }, { id: 'k2', errPx: 0.6 }, { id: 'k3', errPx: 0.4 }, { id: 'k4', errPx: 1.9 }]), null);
  assert.equal(dropOutlier([{ id: 'k1', errPx: 3 }, { id: 'k2', errPx: 3.5 }, { id: 'k3', errPx: 3 }, { id: 'k4', errPx: 5 }]), null);
  // Three left would not be enough to drop one more
  assert.equal(dropOutlier([{ id: 'k1', errPx: 0.5 }, { id: 'k2', errPx: 0.5 }, { id: 'k3', errPx: 9 }]), null);
});

test('an anchor whose residual stands out is dropped and the pose is solved from the other three', () => {
  const raised = { x: 1.2, y: 1.5, z: -4.5 };
  const worlds = [OBJECTS[0], OBJECTS[1], raised, OBJECTS[3]];
  const points = worlds.map((world, i) => {
    const p = projectPoint(INTR, EXTR, world);
    return { id: `k${i + 1}`, world, pixel: i === 1 ? { u: p.u + 60, v: p.v - 40 } : { u: p.u, v: p.v } };
  });
  // Started from the pose the site was fixed with, a little off as a camera that stayed put would be
  const start = extrinsicsFromPose({ fovDeg: 60, pitchDeg: 35.5, rollDeg: 0.3, heightM: 2.52 }, null);
  const result = solveDroppingOutlier(INTR, points, start);
  assert.ok(result, 'a result');
  assert.equal(result.dropped, 'k2');
  // Three points give six numbers for six unknowns: no residual can be had from them
  assert.equal(result.residualPx, null);
  assert.equal(result.residualM, null);
  assert.ok(result.droppedErrPx > 2, `droppedErrPx ${result.droppedErrPx}`);
  assert.deepEqual(result.perPoint.map((p) => p.id), ['k1', 'k3', 'k4']);
  // Nothing stands out: nothing is dropped
  const clean = points.map((p, i) => (i === 1 ? { ...p, pixel: projectPoint(INTR, EXTR, p.world) } : p));
  assert.equal(solveDroppingOutlier(INTR, clean, EXTR).dropped, null);
});

test('a click turns into a floor point through the solved camera; a click off the floor is refused and adds no point', () => {
  const onPicture = projectPoint(INTR, EXTR, OBJECTS[2]);
  const site = anchorAt(INTR, EXTR, { u: onPicture.u, v: onPicture.v });
  assert.ok(Math.abs(site.x - OBJECTS[2].x) < 1e-6 && Math.abs(site.z - OBJECTS[2].z) < 1e-6 && site.y === 0);
  // The top of the picture is above the horizon at 20° down and 60° of view
  const shallow = extrinsicsFromPose({ fovDeg: 60, pitchDeg: 20, rollDeg: 0, heightM: 2.5 }, null);
  assert.equal(anchorAt(INTR, shallow, { u: 640, v: 0 }), null);
  const s = solvedScale(fourScaleClicks(newPlace(true)));
  const refused = nextFixedStep(s, { type: 'anchor', site: null, pixel: px(640, 0) });
  assert.equal(refused.points.length, 0);
  assert.equal(refused.offFloor, true);
  assert.equal(fixedGuidance(refused).key, 'fixed.offFloor');
});

test('decided with patches starts tracking; a move shows lineup.moved for a while; a loss stays until fixed again', () => {
  let s = nextFixedStep(pickAll(solvedScale(fourScaleClicks(newPlace(true)))), { type: 'decide' });
  s = nextFixedStep(s, { type: 'decided', siteId: 's-1700000000001', patches: 4, residualPx: 0.4, residualM: 0.012 });
  assert.equal(s.step, 'tracking');
  assert.equal(s.siteId, 's-1700000000001');
  s = nextFixedStep(s, { type: 'moved', residualPx: 0.8, residualM: 0.02, at: 1000 });
  assert.equal(bandWords(s, 1000 + MOVED_SHOW_MS - 1).key, 'lineup.moved');
  assert.deepEqual(bandWords(s, 1000 + MOVED_SHOW_MS + 1), { key: 'lineup.tracked', params: { cm: '2.0' }, lost: false });
  s = nextFixedStep(s, { type: 'lost' });
  assert.equal(s.lost, true);
  assert.deepEqual(bandWords(s, 0), { key: 'lineup.lost', lost: true });
  // Neither a move nor anything found again clears it; only starting again does
  s = nextFixedStep(s, { type: 'moved', residualPx: 0.3, residualM: 0.01, at: 5000 });
  assert.equal(s.lost, true);
  assert.equal(nextFixedStep(s, { type: 'start', knownSite: null, hasFloor: true }).lost, false);
});

test('switching the camera stops tracking and the line-up falls back to eye', () => {
  let s = nextFixedStep(pickAll(solvedScale(fourScaleClicks(newPlace(true)))), { type: 'decide' });
  s = nextFixedStep(s, { type: 'decided', siteId: 's-1700000000001', patches: 4, residualPx: 0.4, residualM: 0.012 });
  s = nextFixedStep(s, { type: 'camera-switched' });
  assert.equal(s.step, 'stopped');
  assert.equal(s.lineup.method, 'eye');
  assert.equal(s.siteId, null);
});

test('with no patches on this computer tracking never starts and the band says lineup.noPatches', () => {
  let s = nextFixedStep(pickAll(solvedScale(fourScaleClicks(newPlace(true)))), { type: 'decide' });
  s = nextFixedStep(s, { type: 'decided', siteId: 's-1700000000001', patches: 0, residualPx: 0.4, residualM: 0.012 });
  assert.equal(s.step, 'untracked');
  assert.equal(s.noPatches, true);
  assert.deepEqual(bandWords(s, 0), { key: 'lineup.noPatches', lost: false });
  // Nothing to follow, so nothing can be "moved" or "lost"
  assert.equal(nextFixedStep(s, { type: 'lost' }), s);
});

test('the depth band always says depth.no in this plan and depth() reports none', () => {
  assert.deepEqual(depthOf(), { has: false, source: null });
  assert.deepEqual(depthWords(depthOf()), { key: 'depth.no' });
  assert.deepEqual(depthWords({ has: true, source: 'RealSense' }), { key: 'depth.yes', params: { source: 'RealSense' } });
});

test('a camera moved sideways shifts a near anchor most, and it is kept: all four good anchors are used', () => {
  const moved = { R: EXTR.R, t: [EXTR.t[0] + 0.1, EXTR.t[1], EXTR.t[2]] };
  const worlds = [{ x: -0.3, y: 0, z: -0.9 }, { x: 2.5, y: 0, z: -9 }, { x: 1.2, y: 1.5, z: -10 }, { x: -2.2, y: 0, z: -9.5 }];
  const points = worlds.map((world, i) => {
    const p = projectPoint(INTR, moved, world);
    return { id: `k${i + 1}`, world, pixel: { u: p.u, v: p.v } };
  });
  // Judged at the stored pose the near one stands out...
  const atStart = points.map((p) => {
    const q = projectPoint(INTR, EXTR, p.world);
    return { id: p.id, errPx: Math.hypot(q.u - p.pixel.u, q.v - p.pixel.v) };
  });
  assert.equal(dropOutlier(atStart), 'k1');
  // ...but it lands on its pixel under the pose of the other three, so it is not dropped
  const result = solveDroppingOutlier(INTR, points, EXTR);
  assert.equal(result.dropped, null);
  assert.ok(result.residualPx < 0.5, `residualPx ${result.residualPx}`);
  assert.equal(result.perPoint.length, 4);
});

test('a line-up solved from three points says its residual is not known', () => {
  assert.deepEqual(lineupWords({ method: 'tracked', residualPx: null, residualM: null }), { key: 'lineup.tracked', params: { cm: '?' } });
});

test('a solve that fails while deciding a known site goes back to the size, with guidance and redo', () => {
  let s = nextFixedStep(FIXED_IDLE, {
    type: 'start', hasFloor: true,
    knownSite: { siteId: 's-1700000000000', found: [1, 2, 3, 4].map((i) => ({ id: `k${i}`, pixel: px(10 * i, 10) })) },
  });
  s = nextFixedStep(s, { type: 'confirm' });
  assert.equal(s.step, 'deciding');
  s = nextFixedStep(s, { type: 'redo' });
  assert.equal(s.step, 'scale');
  assert.equal(s.siteId, null);
  assert.deepEqual(s.found, []);
  assert.deepEqual(fixedGuidance(s), { key: 'corner.clickN', params: { n: 1 } });
});

test('"the camera moved" is not said while the points are lost', () => {
  let s = nextFixedStep(pickAll(solvedScale(fourScaleClicks(newPlace(true)))), { type: 'decide' });
  s = nextFixedStep(s, { type: 'decided', siteId: 's-1700000000001', patches: 4, residualPx: 0.4, residualM: 0.012 });
  assert.equal(saysMoved(s), true);
  s = nextFixedStep(s, { type: 'lost' });
  assert.equal(saysMoved(s), false);
});

test('a picture that could not be read at decide is not called "no patches on this PC"', () => {
  let s = nextFixedStep(pickAll(solvedScale(fourScaleClicks(newPlace(true)))), { type: 'decide' });
  s = nextFixedStep(s, { type: 'decided', siteId: 's-1700000000001', patches: 0, grabFailed: true, residualPx: 0.4, residualM: 0.012 });
  assert.equal(s.step, 'untracked');
  assert.equal(s.noPatches, false);
  assert.deepEqual(bandWords(s, 0), { key: 'lineup.tracked', params: { cm: '1.2' }, lost: false });
});

test('a known site with a floor, redone, is sized again on the recording\'s own corners', () => {
  const floor = { corners: [{ x: 0, z: 0, note: 'door' }, { x: 4, z: 0 }, { x: 4, y: 0, z: -3 }, { x: 0, z: -3, note: '' }] };
  let s = nextFixedStep(FIXED_IDLE, {
    type: 'start', ...floorFields(floor),
    knownSite: { siteId: 's-1700000000000', found: [1, 2, 3, 4].map((i) => ({ id: `k${i}`, pixel: px(10 * i, 10) })) },
  });
  assert.equal(s.step, 'confirming-anchors');
  s = nextFixedStep(s, { type: 'redo' });
  assert.equal(s.step, 'scale');
  // 2026-11-21: the first corner also says how large the recorded floor is
  assert.deepEqual(fixedGuidance(s), { key: 'corner.clickNNoteSized', params: { n: 1, note: 'door', a: '4', b: '3' } });
  s = fourScaleClicks(s);
  assert.equal(s.step, 'scale-ready');
  assert.deepEqual(s.siteCorners, [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: -3 }, { x: 0, y: 0, z: -3 }]);
});

test('floorFields of no floor asks for one', () => {
  assert.deepEqual(floorFields(null), { hasFloor: false, notes: [], corners: null });
});

test('move-anchor moves a picked point while picking, and one dropped off the floor stays put', () => {
  let s = solvedScale(fourScaleClicks(newPlace(true)));
  s = nextFixedStep(s, { type: 'anchor', site: OBJECTS[0], pixel: px(10, 10) });
  const moved = nextFixedStep(s, { type: 'move-anchor', id: 'k1', site: OBJECTS[1], pixel: px(20, 20) });
  assert.deepEqual(moved.points[0].site, OBJECTS[1]);
  assert.deepEqual(moved.points[0].pixel, px(20, 20));
  const off = nextFixedStep(s, { type: 'move-anchor', id: 'k1', site: null, pixel: px(0, 0) });
  assert.equal(off.offFloor, true);
  assert.deepEqual(off.points, s.points);
  // Only while picking
  assert.equal(nextFixedStep(newPlace(true), { type: 'move-anchor', id: 'k1', site: OBJECTS[1], pixel: px(1, 1) }).step, 'scale');
});

test('found-click with an id moves that found point even when all are found', () => {
  let s = nextFixedStep(FIXED_IDLE, { type: 'start', knownSite: { siteId: 's-1', found: [{ id: 'k1', pixel: px(1, 1) }, { id: 'k2', pixel: px(2, 2) }] } });
  assert.equal(canDecide(s), true);
  s = nextFixedStep(s, { type: 'found-click', id: 'k2', pixel: px(9, 9) });
  assert.deepEqual(s.found.map((f) => f.pixel), [px(1, 1), px(9, 9)]);
});

// 2026-11-17: decided from the corners alone there is nothing to follow, and nothing is missing
test('a floor decided from its corners alone says so on the band, not that pictures are missing', () => {
  let s = nextFixedStep(solvedScale(fourScaleClicks(newPlace(true))), { type: 'decide' });
  s = nextFixedStep(s, { type: 'decided', siteId: 's-1700000000001', patches: 0, residualPx: 0.4, residualM: 0.012 });
  assert.equal(s.step, 'untracked');
  assert.equal(s.noPatches, false);
  assert.deepEqual(bandWords(s, 0), { key: 'lineup.corners', lost: false });
});

test('with no fixed point on the floor, a redo goes back to the floor\'s corners', () => {
  // 2026-11-17: the person no longer picks fixed points, so 「床を指定し直す」 means the corners
  let s = solvedScale(fourScaleClicks(newPlace(true)));
  assert.equal(s.step, 'picking-anchors');
  const again = nextFixedStep(s, { type: 'redo' });
  assert.equal(again.step, 'scale');
  assert.deepEqual(again.scale, []);
  assert.equal(again.lineup, null);
  assert.deepEqual(fixedGuidance(again), { key: 'corner.clickN', params: { n: 1 } });
  // With points on it (an agent's proposal), the first redo takes the points off, as before
  s = nextFixedStep(pickAll(s), { type: 'redo' });
  assert.equal(s.step, 'picking-anchors');
  assert.deepEqual(s.points, []);
});

// 2026-11-21: a recording made on the PC screen carries its floor now, so the floor asked for may be a
// sheet of paper as well as a room. The first corner says how large it is: clicking the corners of a
// rectangle of another size would draw everything at the wrong size, and nothing else would say so
test('the first corner of a recorded floor says how large that floor is', () => {
  const corners = [{ x: 0, y: 0, z: 0 }, { x: 0.297, y: 0, z: 0 }, { x: 0.297, y: 0, z: 0.21 }, { x: 0, y: 0, z: 0.21 }];
  let s = nextFixedStep(FIXED_IDLE, { type: 'start', knownSite: null, hasFloor: true, notes: ['', 'near the lamp', '', ''], corners });
  assert.deepEqual(fixedGuidance(s), { key: 'corner.clickNSized', params: { n: 1, a: '0.297', b: '0.21' } });
  s = nextFixedStep(s, { type: 'scale-click', pixel: px(100, 500) });
  assert.deepEqual(fixedGuidance(s), { key: 'corner.clickNNote', params: { n: 2, note: 'near the lamp' } });
  // With a memo on corner 1, both are said
  s = nextFixedStep(FIXED_IDLE, { type: 'start', knownSite: null, hasFloor: true, notes: ['door', '', '', ''], corners });
  assert.deepEqual(fixedGuidance(s), { key: 'corner.clickNNoteSized', params: { n: 1, note: 'door', a: '0.297', b: '0.21' } });
});
