// three r187's USDCParser and the inlined double vectors of a .usdc (src/pane/usd-mend.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { USDLoader } from 'three/examples/jsm/loaders/USDLoader.js';
import { USDCParser } from 'three/examples/jsm/loaders/usd/USDCParser.js';
import { mendUsd } from '../../src/pane/usd-mend.js';

const fixture = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'usdc-inlined-double3.usdc'));
const parse = (bytes: Buffer) => new USDLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

test('unmended, three reads the inlined double3 scale (1,1,1) as 65793 (the mend is still needed)', () => {
  // Run on the parser as three ships it: when three mends it itself, this fails and the mend can go
  const own = Object.getOwnPropertyDescriptor(USDCParser.prototype, '_readInlinedValue')!.value;
  const shipped = (USDCParser.prototype as any).__psShipped ?? own;
  const saved = USDCParser.prototype._readInlinedValue;
  USDCParser.prototype._readInlinedValue = shipped;
  try {
    const root = parse(fixture).getObjectByName('Root');
    assert.deepEqual(root.scale.toArray(), [65793, 65793, 65793]);
  } finally { USDCParser.prototype._readInlinedValue = saved; }
});

test('an inlined double3 scale (1,1,1) reads as 1, not 65793', () => {
  mendUsd();
  const root = parse(fixture).getObjectByName('Root');
  assert.deepEqual(root.scale.toArray(), [1, 1, 1]);
});

test('the world box of the triangle ends at (1,1,0)', () => {
  mendUsd();
  mendUsd(); // twice is once
  const group = parse(fixture);
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  assert.deepEqual(box.max.toArray(), [1, 1, 0]);
  assert.deepEqual(box.min.toArray(), [0, 0, 0]);
});

test('float3 and non-integer double3 values read as before', () => {
  mendUsd();
  const read = (typeEnum: number, payload: number) => USDCParser.prototype._readInlinedValue.call(
    Object.assign(Object.create(USDCParser.prototype), { _conversionView: new DataView(new ArrayBuffer(8)), tokens: [], strings: [] }),
    { typeEnum, getInlinedValue: () => payload },
  );
  // Vec2d 19, Vec3d 23, Vec4d 27 (three's TypeEnum): signed bytes
  assert.deepEqual(read(19, 0x0000ff02), [2, -1]);
  assert.deepEqual(read(23, 0x00030201), [1, 2, 3]);
  assert.deepEqual(read(27, 0xfd030201 | 0), [1, 2, 3, -3]);
  // Vec3f 24 and Double 9... as three reads them
  assert.deepEqual(read(24, 0x00030201), [1, 2, 3]);
  const view = new DataView(new ArrayBuffer(4)); view.setFloat32(0, 0.25, true);
  assert.equal(read(9, view.getUint32(0, true)), 0.25);
});

test('an inlined double3 translate (1,2,3) is read, and moves the triangle there', () => {
  mendUsd();
  const bytes = readFileSync(join(import.meta.dirname, '..', 'fixtures', 'usdc-inlined-translate.usdc'));
  const group = parse(bytes);
  assert.deepEqual(group.getObjectByName('Root').position.toArray(), [1, 2, 3]);
  group.updateMatrixWorld(true);
  assert.deepEqual(new THREE.Box3().setFromObject(group).max.toArray(), [2, 3, 3]);
});
