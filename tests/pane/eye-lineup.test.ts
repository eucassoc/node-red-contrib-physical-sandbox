// The line-up by eye (src/pane/eye-lineup.ts): the camera it sends is PS.com's eyeCamera.
import test from 'node:test';
import assert from 'node:assert/strict';
import { eyeCameraOf, siteQuadOf, startOf } from '../../src/pane/eye-lineup.js';
import { extrinsicsFromPose, intrinsicsFromFov, projectPoint } from '../../src/pscom/camera-model.js';
import { fromSite } from '../../src/pscom/roundtrip.js';
import { DEFAULT_POSE } from '../../src/pscom/floor-pose.js';
import { checkCamera } from '../../src/core/scene-camera.js';

const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);

test('the camera sent sees a site point where the line-up drew it (the frame laid on the world, PS.com eyeCamera)', () => {
  const pose = { fovDeg: 55, pitchDeg: 32, rollDeg: 4, heightM: 2.2 };
  const frame = { origin: { x: 0.7, y: 0, z: -4.1 }, yaw: 0.6 };
  const { intr, extr } = eyeCameraOf(pose, frame, 1280, 720);
  const world = { intr: intrinsicsFromFov(pose.fovDeg, 1280, 720), extr: extrinsicsFromPose(pose, frame) };
  for (const site of [{ x: 0, y: 0, z: 0 }, { x: 1.5, y: 0, z: 0.4 }, { x: -1, y: 0.8, z: 2 }]) {
    const a = projectPoint(intr, extr, site)!;
    const b = projectPoint(world.intr, world.extr, fromSite(site, frame))!;
    near(a.u, b.u, 1e-6, 'u');
    near(a.v, b.v, 1e-6, 'v');
  }
  // A camera the hub takes (scene/camera): a rotation, no mirror
  assert.ok(checkCamera({ intr, extr }));
});

test('the frame is the scene\'s floor, or the grid\'s square six metres across; it starts wholly in view', () => {
  assert.deepEqual(siteQuadOf(null), [{ x: -3, z: -3 }, { x: 3, z: -3 }, { x: 3, z: 3 }, { x: -3, z: 3 }]);
  const floor = [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 3 }, { x: 0, z: 3 }];
  assert.deepEqual(siteQuadOf(floor), floor);
  const { pose, frame } = startOf(floor, 1280, 720);
  assert.equal(pose.fovDeg, DEFAULT_POSE.fovDeg);
  const { intr, extr } = eyeCameraOf(pose, frame, 1280, 720);
  for (const c of floor) {
    const p = projectPoint(intr, extr, { x: c.x, y: 0, z: c.z });
    assert.ok(p && p.u >= 0 && p.u <= 1280 && p.v >= 0 && p.v <= 720, JSON.stringify(p));
  }
});
