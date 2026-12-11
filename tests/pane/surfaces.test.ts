import test from 'node:test';
import assert from 'node:assert/strict';
import { findSurfaces } from '../../src/pscom/bg3d/surfaces.js';

type V = [number, number, number];
/** Two triangles (not indexed, as three's USD loader gives them) making the quad a b c d, counter-clockwise seen from where its normal points. */
const quad = (a: V, b: V, c: V, d: V): number[] => [...a, ...b, ...c, ...a, ...c, ...d];
const UP: V = [0, 1, 0];
/** A level square at height y from (x0, z0) to (x1, z1), facing up. */
const level = (y: number, x0: number, z0: number, x1: number, z1: number) => quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]);

test('up-facing triangles sharing edges at one height are one surface', () => {
  const found = findSurfaces(level(0.7, 0, 0, 1, 2), null, UP);
  assert.equal(found.surfaces.length, 1);
  assert.deepEqual(Array.from(found.surfaceOf), [0, 0]);
  assert.equal(Math.round(found.surfaces[0].height * 1000) / 1000, 0.7);
  assert.equal(Math.round(found.surfaces[0].area * 1000) / 1000, 2);
  // An indexed mesh too
  const found2 = findSurfaces([0, 0.7, 1, 1, 0.7, 1, 1, 0.7, 0, 0, 0.7, 0], [0, 1, 2, 0, 2, 3], UP);
  assert.deepEqual(Array.from(found2.surfaceOf), [0, 0]);
});

test('a table top and the floor under it are two surfaces; a step of more than 2 cm parts them', () => {
  const floor = level(0, -5, -5, 5, 5);
  const top = level(0.74, 0, 0, 1.2, 0.8);
  const found = findSurfaces([...floor, ...top], null, UP);
  assert.equal(found.surfaces.length, 2);
  assert.deepEqual(Array.from(found.surfaceOf), [0, 0, 1, 1]);
  assert.deepEqual(found.surfaces.map((s) => Math.round(s.height * 100) / 100), [0, 0.74]);
  // Two squares side by side, one 5 cm higher, joined by a shared edge's ends only in plan: two surfaces
  const a = level(0.5, 0, 0, 1, 1);
  const b = quad([1, 0.5, 1], [2, 0.55, 1], [2, 0.55, 0], [1, 0.5, 0]); // sloping up by 5 cm across 1 m: under 10°
  const c = quad([1, 0.5, 1], [2, 0.51, 1], [2, 0.51, 0], [1, 0.5, 0]); // 1 cm: one with a
  assert.equal(findSurfaces([...a, ...c], null, UP).surfaces.length, 1, 'within 2 cm: one');
  assert.equal(findSurfaces([...a, ...b], null, UP).surfaces.length, 2, 'more than 2 cm apart on average: two');
});

test('a wall, a slope and a face pointing down are none', () => {
  const wall = quad([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]);
  const slope = quad([0, 0, 1], [1, 0, 1], [1, 0.6, 0], [0, 0.6, 0]); // about 31°
  const under = quad([0, 0.7, 0], [1, 0.7, 0], [1, 0.7, 1], [0, 0.7, 1]); // a table top's underside
  const found = findSurfaces([...wall, ...slope, ...under], null, UP);
  assert.equal(found.surfaces.length, 0);
  assert.deepEqual(Array.from(found.surfaceOf), [-1, -1, -1, -1, -1, -1]);
});

test('the up given is used (a frame\'s, or Z up)', () => {
  // A square in the x-y plane facing +z
  const zUp = quad([0, 0, 0.3], [1, 0, 0.3], [1, 1, 0.3], [0, 1, 0.3]);
  assert.equal(findSurfaces(zUp, null, [0, 0, 1]).surfaces.length, 1);
  assert.equal(findSurfaces(zUp, null, UP).surfaces.length, 0);
  assert.equal(Math.round(findSurfaces(zUp, null, [0, 0, 1]).surfaces[0].height * 10) / 10, 0.3);
});
