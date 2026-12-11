// The height a robot is put at on a 3DGS (src/pscom/bg3d/splat-heights.js, from PS.com): the surface is chosen by the
// collision mesh, which is fatter than what is seen, and the height is taken from the splats there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSplatHeights } from '../../src/pscom/bg3d/splat-heights.js';

/** World points (x, y up, z): a table top at 0.70 (spread ±1 cm) over x, z in -0.5..0.5, and its underside at 0.67. */
function tableTop(): number[] {
  const out: number[] = [];
  for (let x = -0.5; x <= 0.5; x += 0.02) for (let z = -0.4; z <= 0.4; z += 0.02) {
    out.push(x, 0.70 + 0.01 * Math.sin(x * 37 + z * 11), z);
    out.push(x, 0.67, z);
  }
  return out;
}
const r3 = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 1000);

test('the height is the splats\' under the point, not the fatter mesh\'s', () => {
  const heights = createSplatHeights(new Float32Array(tableTop()));
  const got = heights.at(0.1, 0.1, 0.775);
  assert.ok(got !== null && got > 0.69 && got <= 0.711, String(got));
});

test('with too few splats there (none), the mesh\'s height stays (null)', () => {
  const heights = createSplatHeights(new Float32Array(tableTop()));
  assert.equal(heights.at(3, 3, 0.775), null);
});

test('a floater above the mesh\'s surface is not taken, nor what is more than 0.2 m under it', () => {
  const points = tableTop();
  for (let i = 0; i < 50; i++) points.push(0.1 + i * 0.001, 0.9, 0.1); // floaters over the table
  for (let i = 0; i < 400; i++) points.push(0.1 + (i % 20) * 0.005, 0.02, 0.1 + Math.floor(i / 20) * 0.005); // the floor under it
  const heights = createSplatHeights(new Float32Array(points));
  const got = heights.at(0.1, 0.1, 0.775);
  assert.ok(got !== null && got > 0.69 && got <= 0.711, String(got));
  // On the floor beside the table, the floor's splats
  const floor: number[] = [];
  for (let x = 1; x <= 2; x += 0.02) for (let z = 1; z <= 2; z += 0.02) floor.push(x, 0, z);
  assert.equal(r3(createSplatHeights(new Float32Array(floor)).at(1.5, 1.5, 0.075)), 0);
});
