import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as build from '../../src/pscom/robot-build.js';
import { armBundle, catalogFetch, triangleMesh } from './helpers/robot-bundle.js';

test('buildRobot takes the mesh addresses and the fetch from its caller', async () => {
  const urls = [];
  const fetchImpl = catalogFetch();
  const robot = await build.buildRobot(armBundle(), {
    meshUrlOf: (relative) => `/api/catalog/physical-sandbox/arm/1/files/${relative}`,
    fetchImpl: (url) => { urls.push(url); return fetchImpl(url); },
  });
  assert.deepEqual(urls, ['/api/catalog/physical-sandbox/arm/1/files/meshes/part.bin']);
  robot.setJoint('shoulder', 5);
  assert.equal(robot.jointNodes.get('shoulder').value, 1, 'clamped to the upper limit');
});

test('buildRobot asks for every distinct mesh at once, not one after another, and once each', async () => {
  const bundle = armBundle();
  bundle.links.base.visuals[0].mesh = 'meshes/a.bin';
  bundle.links.link1.visuals[0].mesh = 'meshes/b.bin';
  bundle.links.finger.visuals[0].mesh = 'meshes/a.bin';
  const asked = [];
  const release = [];
  const fetchImpl = (url) => {
    asked.push(url);
    return new Promise((done) => release.push(() => done({ ok: true, status: 200, statusText: 'OK', arrayBuffer: async () => triangleMesh() })));
  };
  const progress = [];
  const building = build.buildRobot(bundle, { meshUrlOf: (relative) => `/f/${relative}`, fetchImpl, onProgress: (done, all) => progress.push([done, all]) });
  await new Promise((done) => setTimeout(done, 10));
  assert.deepEqual(asked, ['/f/meshes/a.bin', '/f/meshes/b.bin'], 'both asked before either answered, the shared one once');
  release.forEach((go) => go());
  const robot = await building;
  for (const link of ['base', 'link1', 'finger']) assert.equal(robot.linkGroups.get(link).children.filter((c) => c.isMesh).length, 1, link);
  assert.deepEqual(progress.at(-1), [3, 3]);
});
