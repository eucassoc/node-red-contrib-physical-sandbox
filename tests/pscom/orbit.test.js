import test from 'node:test';
import assert from 'node:assert/strict';
import { DISTANCE_LIMITS, ELEVATION_LIMITS, WIDE_DISTANCE_LIMITS, defaultOrbit, dragKind, dragOrbit, orbitEye, panOrbit, wheelFactor, zoomOrbit } from '../../src/pscom/orbit.js';

const close = (a, b) => Math.abs(a - b) < 1e-9;

test('the eye sits on the sphere round the target, at the orbit\'s distance', () => {
  const orbit = { target: { x: 1, y: 2, z: 3 }, azimuth: 0.4, elevation: 0.3, distance: 5 };
  const eye = orbitEye(orbit);
  const off = Math.hypot(eye.x - 1, eye.y - 2, eye.z - 3);
  assert.ok(close(off, 5), String(off));
  // Straight ahead (azimuth 0) and level (elevation 0): along +z of the target
  assert.deepEqual(orbitEye({ target: { x: 0, y: 0, z: 0 }, azimuth: 0, elevation: 0, distance: 2 }), { x: 0, y: 0, z: 2 });
});

test('dragging turns and lifts within the limits, and leaves the orbit given alone', () => {
  const start = defaultOrbit();
  const turned = dragOrbit(start, 100, 0);
  assert.ok(turned.azimuth < start.azimuth);
  assert.equal(turned.elevation, start.elevation);
  assert.equal(start.azimuth, defaultOrbit().azimuth, 'not changed in place');
  const lifted = dragOrbit(start, 0, 10000);
  assert.equal(lifted.elevation, ELEVATION_LIMITS.max);
  const lowered = dragOrbit(start, 0, -10000);
  assert.equal(lowered.elevation, ELEVATION_LIMITS.min);
});

test('zooming scales the distance within the limits; a factor that is not positive changes nothing', () => {
  const start = defaultOrbit();
  assert.ok(close(zoomOrbit(start, 2).distance, start.distance * 2));
  assert.equal(zoomOrbit(start, 1e9).distance, DISTANCE_LIMITS.max);
  assert.equal(zoomOrbit(start, 1e-9).distance, DISTANCE_LIMITS.min);
  assert.equal(zoomOrbit(start, 0), start);
  assert.equal(zoomOrbit(start, NaN), start);
  // The wheel away from you (deltaY < 0) comes closer
  assert.ok(wheelFactor(-100) < 1 && wheelFactor(100) > 1);
});

// 2026-11-26: a public background is a town, not a tabletop
test('on a wide place the eye may go much farther off, when the wide limits are handed in', () => {
  const start = defaultOrbit();
  assert.equal(zoomOrbit(start, 1000).distance, DISTANCE_LIMITS.max, 'as before without them');
  assert.equal(zoomOrbit(start, 1000, WIDE_DISTANCE_LIMITS).distance, WIDE_DISTANCE_LIMITS.max);
  assert.ok(WIDE_DISTANCE_LIMITS.max >= 400);
});

test('panning slides the point looked at over the ground, as if the ground were grabbed', () => {
  // looking from +z toward -z (azimuth 0): the screen's right is +x, into the screen is -z
  const start = { target: { x: 0, y: 0.6, z: 0 }, azimuth: 0, elevation: 0.5, distance: 10 };
  const right = panOrbit(start, 100, 0);
  assert.ok(right.target.x < 0 && close(right.target.z, 0), 'the ground dragged right: the eye goes left');
  const down = panOrbit(start, 0, 100);
  assert.ok(down.target.z < 0 && close(down.target.x, 0), 'the ground dragged toward you: the eye goes forward');
  assert.equal(right.target.y, 0.6, 'never up or down');
  assert.equal(start.target.x, 0, 'not changed in place');
  // farther off, the same drag covers more ground
  const far = panOrbit({ ...start, distance: 100 }, 100, 0);
  assert.ok(close(far.target.x, right.target.x * 10));
  // turned a quarter round (the eye on +x): the screen's right is -z
  const turned = panOrbit({ ...start, azimuth: Math.PI / 2 }, 100, 0);
  assert.ok(turned.target.z > 0 && Math.abs(turned.target.x) < 1e-9);
});

// 2026-12-10: on a public background the drags are as on PLATEAU VIEW and Google Earth
test('on a public background a drag slides the ground and Shift-drag turns; elsewhere a drag turns', () => {
  assert.equal(dragKind({ wide: true, shift: false }), 'pan', 'a plain drag on a town moves over it');
  assert.equal(dragKind({ wide: true, shift: true }), 'turn', 'Shift-drag on a town turns the view');
  assert.equal(dragKind({ wide: false, shift: false }), 'turn', 'the empty stage turns as before');
  assert.equal(dragKind({ wide: false, shift: true }), 'turn', 'Shift changes nothing on the empty stage');
});
