import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { withoutEnvironmentLight } from '../../src/pscom/geo-background.js';

// three r187 lights MeshLambertMaterial with scene.environment too (r180 did not), and sets its
// envMapIntensity from scene.environmentIntensity, so a material cannot turn it down by itself
test('a material without environment light drops the image-based light from its shader, and nothing else', () => {
  const material = withoutEnvironmentLight(new THREE.MeshLambertMaterial({ color: 0x9e9e9e }));
  const lambert = THREE.ShaderLib.lambert.fragmentShader;
  assert.ok(lambert.includes('#include <lights_fragment_maps>'), 'three still names the chunk this takes out');
  const shader = { fragmentShader: lambert, vertexShader: THREE.ShaderLib.lambert.vertexShader, uniforms: {} };
  material.onBeforeCompile(shader);
  assert.ok(!shader.fragmentShader.includes('#include <lights_fragment_maps>'));
  assert.equal(shader.fragmentShader, lambert.replace('#include <lights_fragment_maps>', ''));
  assert.equal(shader.vertexShader, THREE.ShaderLib.lambert.vertexShader);
});

test('a material without environment light is compiled apart from one with it', () => {
  const plain = new THREE.MeshLambertMaterial();
  const calmed = withoutEnvironmentLight(new THREE.MeshLambertMaterial());
  assert.notEqual(calmed.customProgramCacheKey(), plain.customProgramCacheKey());
  assert.equal(withoutEnvironmentLight(new THREE.MeshLambertMaterial()).customProgramCacheKey(), calmed.customProgramCacheKey());
});

test('a material without environment light keeps its own shader changes, and is compiled apart from another one', () => {
  const roofed = new THREE.MeshLambertMaterial();
  roofed.onBeforeCompile = (shader) => { shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n// roof'); };
  withoutEnvironmentLight(roofed);
  const shader = { fragmentShader: THREE.ShaderLib.lambert.fragmentShader, vertexShader: '', uniforms: {} };
  roofed.onBeforeCompile(shader);
  assert.ok(shader.fragmentShader.includes('// roof'));
  assert.ok(!shader.fragmentShader.includes('#include <lights_fragment_maps>'));
  const ground = withoutEnvironmentLight(new THREE.MeshLambertMaterial());
  assert.notEqual(roofed.customProgramCacheKey(), ground.customProgramCacheKey());
});
