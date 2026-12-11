import test from 'node:test';
import assert from 'node:assert/strict';
import { floorFromPoints, OFF_PLANE_RATIO, type Point3 } from '../src/pscom/bg3d/floor-points.js';

/** A column-major 4×4 (three.js Matrix4.elements) applied to a point. */
const apply = (m: number[], p: Point3): Point3 => ({
  x: m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
  y: m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
  z: m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
});
const near = (a: Point3, b: Point3, eps = 1e-9) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < eps;
const assertNear = (a: Point3, b: Point3, what: string, eps = 1e-9) => assert.ok(near(a, b, eps), `${what}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`);

// The site's floor: corner 1 at the origin, 1→2 along +X (2 m), the floor on Y = 0, 2→3 along +Z (3 m)
const SITE: Point3[] = [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y: 0, z: 3 }, { x: 0, y: 0, z: 3 }];
const SITE_EYE: Point3 = { x: 1, y: 1.6, z: 5 };   // standing in front of the floor, eyes 1.6 m up

/**
 * The same floor as a 3DGS file holds it: half a unit to the metre, -Y up (turned half round X),
 * tilted 20° about Z and moved. site → file.
 */
function toFile(p: Point3): Point3 {
  const k = 0.5;
  let { x, y, z } = { x: p.x * k, y: -p.y * k, z: -p.z * k };   // half round X: -Y up
  const a = (20 * Math.PI) / 180;
  [x, y] = [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  return { x: x + 3, y: y - 1, z: z + 0.5 };
}
const FILE = SITE.map(toFile);
const EYE = toFile(SITE_EYE);
/** Along the file floor's normal, `d` site metres. */
const lifted = (p: Point3, d: number): Point3 => {
  const a = toFile({ x: 0, y: 0, z: 0 }), b = toFile({ x: 0, y: d, z: 0 });
  return { x: p.x + b.x - a.x, y: p.y + b.y - a.y, z: p.z + b.z - a.z };
};

test('four points on a tilted plane with -Y up give a frame: corner 1 at the origin, 1→2 along +X, the floor on Y = 0, scaled by edge 1→2', () => {
  const got = floorFromPoints(FILE, [2, 3], { eye: EYE });
  assert.ok(!('refused' in got), JSON.stringify(got));
  assert.equal(got.matrix.length, 16);
  FILE.forEach((p, i) => assertNear(apply(got.matrix, p), SITE[i], `corner ${i + 1}`));
  got.corners.forEach((c, i) => assertNear(c, SITE[i], `returned corner ${i + 1}`));
  assert.deepEqual(got.edgesM, [2, 3]);
  // The eye comes out above the floor, where it was
  assertNear(apply(got.matrix, EYE), SITE_EYE, 'the eye', 1e-9);
});

test('the 2→3 length is measured from the points, not the one typed', () => {
  const got = floorFromPoints(FILE, [2, 4.5], { eye: EYE });
  assert.ok(!('refused' in got));
  assert.deepEqual(got.edgesM, [2, 3]);
  // and rounded to the millimetre, as the picture's floor is
  const half = floorFromPoints(FILE, [2.0004, 1], { eye: EYE });
  assert.ok(!('refused' in half));
  assert.equal(half.edgesM[1], 3.001);
});

test('points clicked anticlockwise from the eye are refused as mirrored', () => {
  const back = [FILE[0], FILE[3], FILE[2], FILE[1]];
  assert.deepEqual(floorFromPoints(back, [3, 2], { eye: EYE }), { refused: 'mirrored' });
  // The same clockwise points seen from under the floor
  assert.deepEqual(floorFromPoints(FILE, [2, 3], { eye: toFile({ x: 1, y: -1.6, z: 5 }) }), { refused: 'mirrored' });
});

test('a corner off the plane, two points together, or three in a line are refused as notPlane', () => {
  // 5 % of the mean edge (2.5 m) is 0.125 m: 0.3 m off is refused, 0.05 m is a hand's slip
  assert.equal(OFF_PLANE_RATIO, 0.05);
  const off = [...FILE]; off[2] = lifted(FILE[2], 0.3);
  assert.deepEqual(floorFromPoints(off, [2, 3], { eye: EYE }), { refused: 'notPlane' });
  // through a dark table top onto the floor behind it: far below
  const through = [...FILE]; through[3] = lifted(FILE[3], -0.8);
  assert.deepEqual(floorFromPoints(through, [2, 3], { eye: EYE }), { refused: 'notPlane' });
  const slip = [...FILE]; slip[2] = lifted(FILE[2], 0.05);
  assert.ok(!('refused' in floorFromPoints(slip, [2, 3], { eye: EYE })));
  assert.deepEqual(floorFromPoints([FILE[0], FILE[0], FILE[2], FILE[3]], [2, 3], { eye: EYE }), { refused: 'notPlane' });
  const mid = (a: Point3, b: Point3): Point3 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
  assert.deepEqual(floorFromPoints([FILE[0], mid(FILE[0], FILE[2]), FILE[2], FILE[3]], [2, 3], { eye: EYE }), { refused: 'notPlane' });
});

test('a zero, negative or missing length is refused as bad, and so are points that are not points', () => {
  for (const edges of [[0, 3], [2, -1], [Number.NaN, 3], [2, Number.POSITIVE_INFINITY], [2]] as unknown as [number, number][]) {
    assert.deepEqual(floorFromPoints(FILE, edges, { eye: EYE }), { refused: 'bad' }, JSON.stringify(edges));
  }
  assert.deepEqual(floorFromPoints(FILE.slice(0, 3), [2, 3], { eye: EYE }), { refused: 'bad' });
  assert.deepEqual(floorFromPoints([...FILE.slice(0, 3), { x: 1, y: Number.NaN, z: 0 }], [2, 3], { eye: EYE }), { refused: 'bad' });
  assert.deepEqual(floorFromPoints(FILE, [2, 3], { eye: { x: 0, y: 0 } as Point3 }), { refused: 'bad' });
});

test('with a record\'s floor known, the points are fitted to its corners', () => {
  // The record's floor stands elsewhere on the site and turned: 1→2 along +Z, 2 m by 3 m
  const known: Point3[] = [{ x: 5, y: 0, z: 1 }, { x: 5, y: 0, z: 3 }, { x: 2, y: 0, z: 3 }, { x: 2, y: 0, z: 1 }];
  const got = floorFromPoints(FILE, [9, 9], { eye: EYE, known: { corners: known, edgesM: [2, 3] } });
  assert.ok(!('refused' in got), JSON.stringify(got));
  FILE.forEach((p, i) => assertNear(apply(got.matrix, p), known[i], `corner ${i + 1}`, 1e-9));
  got.corners.forEach((c, i) => assertNear(c, known[i], `returned corner ${i + 1}`));
  assert.deepEqual(got.edgesM, [2, 3], 'the record\'s lengths, not the ones typed');
  // Its corners the other way round
  const backwards = [known[0], known[3], known[2], known[1]];
  assert.deepEqual(floorFromPoints(FILE, [2, 3], { eye: EYE, known: { corners: backwards, edgesM: [3, 2] } }), { refused: 'reversed' });
});
