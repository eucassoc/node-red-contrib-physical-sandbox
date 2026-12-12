import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_POSE, POSE_LIMITS, centreOnFloor, clampPose, defaultFrame, fitStart } from '../../src/pscom/floor-pose.js';
import { fromSite } from '../../src/pscom/roundtrip.js';

const RAD = Math.PI / 180;
const WIDTH = 1920;
const HEIGHT = 1080;

/** The focal length [px] of a vertical field of view over a picture `height` high. */
const focalOf = (fovDeg, height) => height / 2 / Math.tan((fovDeg * RAD) / 2);

const near = (actual, expected, tolerance, what) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} is not within ${tolerance} of ${expected}`);

/**
 * Where a floor point lands on the picture for a camera held the way the screen holds it:
 * above the origin, looking along −z, pitched down, then rolled about its own view.
 */
function project(pose, point) {
  const pitch = pose.pitchDeg * RAD;
  const roll = pose.rollDeg * RAD;
  const d = { x: point.x, y: (point.y ?? 0) - pose.heightM, z: point.z };
  // Undo the pitch (about x), then the roll (about the view)
  const y1 = d.y * Math.cos(pitch) - d.z * Math.sin(pitch);
  const z1 = d.y * Math.sin(pitch) + d.z * Math.cos(pitch);
  const x2 = d.x * Math.cos(roll) + y1 * Math.sin(roll);
  const y2 = -d.x * Math.sin(roll) + y1 * Math.cos(roll);
  const f = focalOf(pose.fovDeg, HEIGHT);
  return { x: WIDTH / 2 + f * x2 / -z1, y: HEIGHT / 2 - f * y2 / -z1 };
}

test('the default is a camera above head height looking down at a room, inside every limit', () => {
  assert.deepEqual(clampPose(DEFAULT_POSE), DEFAULT_POSE);
});
test('a number outside its limits is brought to the limit; one that is not a number is the default', () => {
  const pose = clampPose({ fovDeg: 500, pitchDeg: -4, rollDeg: 'x', heightM: 0 });
  assert.equal(pose.fovDeg, POSE_LIMITS.fovDeg[1]);
  assert.equal(pose.pitchDeg, POSE_LIMITS.pitchDeg[0]);
  assert.equal(pose.rollDeg, DEFAULT_POSE.rollDeg);
  assert.equal(pose.heightM, POSE_LIMITS.heightM[0]);
});
test('the middle of the picture looks at the floor straight ahead, and the frame starts there', () => {
  const pose = { ...DEFAULT_POSE, pitchDeg: 45, heightM: 3 };
  near(centreOnFloor(pose).z, -3, 1e-9, 'z');
  const landed = project(pose, centreOnFloor(pose));
  near(landed.x, WIDTH / 2, 1e-6, 'x on the picture');
  near(landed.y, HEIGHT / 2, 1e-6, 'y on the picture');
  assert.deepEqual(defaultFrame(pose), { origin: centreOnFloor(pose), yaw: 0 });
});
test('a camera lifted over a floor that stays put sees every floor point lower in the picture', () => {
  const low = { ...DEFAULT_POSE, heightM: 2 };
  const high = { ...DEFAULT_POSE, heightM: 3 };
  const point = { x: 0.5, y: 0, z: -6 };
  assert.ok(project(high, point).y > project(low, point).y);
});

// ---- Starting with the whole frame in view (a large floor used to start half behind the camera) ----

/** The warehouse .usda as a recording: 21 x 14 m, corner 1 at the site origin. */
const WAREHOUSE = [{ x: 0, z: 0 }, { x: 21, z: 0 }, { x: 21, z: 14 }, { x: 0, z: 14 }];
const SMALL = [{ x: 0, z: 0 }, { x: 0.8, z: 0 }, { x: 0.8, z: 0.5 }, { x: 0, z: 0.5 }];

/** Depth in front of the camera [m] of a world floor point. */
function depthOf(pose, point) {
  const pitch = pose.pitchDeg * RAD;
  return pose.heightM * Math.sin(pitch) - point.z * Math.cos(pitch);
}

function assertWhollyInView(pose, frame, quad, margin, what) {
  for (const corner of quad) {
    const world = fromSite({ x: corner.x, y: 0, z: corner.z }, { ...frame, origin: { y: 0, ...frame.origin } });
    assert.ok(depthOf(pose, world) > 0, `${what}: corner ${JSON.stringify(corner)} is behind the camera`);
    const at = project(pose, world);
    const inX = WIDTH * margin * 0.99;
    const inY = HEIGHT * margin * 0.99;
    assert.ok(at.x >= inX && at.x <= WIDTH - inX && at.y >= inY && at.y <= HEIGHT - inY,
      `${what}: corner ${JSON.stringify(corner)} lands at ${at.x.toFixed(0)}, ${at.y.toFixed(0)}, outside the picture's margin`);
  }
}

test('the old start lays the warehouse floor partly behind the camera (what broke grabbing)', () => {
  const frame = defaultFrame(DEFAULT_POSE);
  const behind = WAREHOUSE.filter((c) => depthOf(DEFAULT_POSE, { x: frame.origin.x + c.x, z: frame.origin.z + c.z }) <= 0);
  assert.ok(behind.length > 0);
});

/** The 1 m grid's outer square, what the screen lines up against with no floor (video-view.js's siteFrame). */
const GRID_SQUARE = [{ x: -3, z: -3 }, { x: 3, z: -3 }, { x: 3, z: 3 }, { x: -3, z: 3 }];

for (const [name, quad] of [['a 21 x 14 m floor', WAREHOUSE], ['a 0.8 x 0.5 m floor', SMALL], ['the grid\'s 6 x 6 m square', GRID_SQUARE]]) {
  test(`fitStart puts ${name} wholly inside the picture, its centre under the middle`, () => {
    const { pose, frame } = fitStart(quad, DEFAULT_POSE, WIDTH / HEIGHT, 0.08);
    assert.equal(pose.pitchDeg, DEFAULT_POSE.pitchDeg);
    assert.equal(pose.fovDeg, DEFAULT_POSE.fovDeg);
    assert.equal(pose.rollDeg, 0);
    assert.equal(frame.yaw, 0);
    assert.ok(pose.heightM >= POSE_LIMITS.heightM[0] && pose.heightM <= POSE_LIMITS.heightM[1]);
    assertWhollyInView(pose, frame, quad, 0.08, name);
    const centre = { x: quad.reduce((s, p) => s + p.x, 0) / 4, z: quad.reduce((s, p) => s + p.z, 0) / 4 };
    const landed = project(pose, { x: frame.origin.x + centre.x, y: 0, z: frame.origin.z + centre.z });
    near(landed.x, WIDTH / 2, 1e-6, 'centre x');
    near(landed.y, HEIGHT / 2, 1e-6, 'centre y');
  });
}

test('fitStart keeps the starting height for a floor that already fits, and raises it no more than needed', () => {
  assert.equal(fitStart(SMALL, DEFAULT_POSE, WIDTH / HEIGHT, 0.08).pose.heightM, DEFAULT_POSE.heightM);
  const { pose } = fitStart(WAREHOUSE, DEFAULT_POSE, WIDTH / HEIGHT, 0.08);
  assert.ok(pose.heightM > DEFAULT_POSE.heightM);
  // A tenth lower, the centre still under the middle, and a corner leaves the margin
  const lower = { ...pose, heightM: pose.heightM * 0.9 };
  const middle = centreOnFloor(lower);
  const lowerFrame = { origin: { x: middle.x - 10.5, y: 0, z: middle.z - 7 }, yaw: 0 };
  assert.throws(() => assertWhollyInView(lower, lowerFrame, WAREHOUSE, 0.08, 'lower'));
});

test('fitStart with no floor (or fewer than three corners) is the old start', () => {
  assert.deepEqual(fitStart(null, DEFAULT_POSE, 16 / 9), { pose: DEFAULT_POSE, frame: defaultFrame(DEFAULT_POSE) });
});

test('fitStart on a floor too big for the highest camera stops at the height limit', () => {
  const huge = [{ x: 0, z: 0 }, { x: 5000, z: 0 }, { x: 5000, z: 5000 }, { x: 0, z: 5000 }];
  assert.equal(fitStart(huge, DEFAULT_POSE, 16 / 9).pose.heightM, POSE_LIMITS.heightM[1]);
});
