import test from 'node:test';
import assert from 'node:assert/strict';
import { driveSpecOf } from '../../src/pscom/drive-defaults.js';

test('a differential machine with no motion gets the table row and is marked as defaults', () => {
  const spec = driveSpecOf({ locomotion: 'WheeledDifferential' });
  assert.equal(spec.steering, 'differential');
  assert.equal(spec.minTurnRadiusM, 0);
  assert.equal(spec.maxLinearVel, 0.7);
  assert.equal(spec.maxYawRate, 1.0);
  assert.equal(spec.maxLateralAcc, 1.0);
  assert.equal(spec.footprint, null);
  assert.equal(spec.defaults, true);
});

test('legs take the differential rows, a biped slower than a quadruped', () => {
  assert.equal(driveSpecOf({ locomotion: 'QuadrupedLegged' }).maxLinearVel, 0.7);
  assert.equal(driveSpecOf({ locomotion: 'BipedLegged' }).maxLinearVel, 0.5);
  assert.equal(driveSpecOf({ locomotion: 'BipedLegged' }).steering, 'differential');
});

test('a flying machine is omni', () => {
  const spec = driveSpecOf({ locomotion: 'Flying' });
  assert.equal(spec.steering, 'omni');
  assert.equal(spec.minTurnRadiusM, 0);
});

test('motion values override the row, one field at a time', () => {
  const spec = driveSpecOf({
    locomotion: 'WheeledDifferential',
    motion: { maxLinearVel: 1.5, maxYawRate: 1.5, steering: 'differential', minTurnRadiusM: 0 },
  });
  assert.equal(spec.maxLinearVel, 1.5);
  assert.equal(spec.maxYawRate, 1.5);
  assert.equal(spec.maxLinearAcc, 1.0);   // not given: the row's
});

test('a machine whose motion names its steering is not on defaults', () => {
  const spec = driveSpecOf({ locomotion: 'WheeledDifferential', motion: { steering: 'differential', minTurnRadiusM: 0 } });
  assert.equal(spec.defaults, false);
});

test('a machine whose motion has speeds but no steering is still on defaults', () => {
  const spec = driveSpecOf({ locomotion: 'WheeledDifferential', motion: { maxLinearVel: 1.5 } });
  assert.equal(spec.defaults, true);
});

test('an ackermann machine takes its turning radius from its length', () => {
  const spec = driveSpecOf({ locomotion: 'WheeledAckermann', motion: { footprint: { lengthM: 2.5, widthM: 1.2 } } });
  assert.equal(spec.steering, 'ackermann');
  assert.ok(Math.abs(spec.minTurnRadiusM - 3.0) < 1e-9);
  assert.deepEqual(spec.footprint, { lengthM: 2.5, widthM: 1.2 });
});

test('an ackermann machine with no footprint falls back to two metres', () => {
  assert.equal(driveSpecOf({ locomotion: 'WheeledAckermann' }).minTurnRadiusM, 2.0);
});

test('a given minTurnRadiusM beats the one from the footprint', () => {
  const spec = driveSpecOf({ locomotion: 'WheeledAckermann', motion: { minTurnRadiusM: 4, footprint: { lengthM: 2.5, widthM: 1.2 } } });
  assert.equal(spec.minTurnRadiusM, 4);
});

test('a zero or negative figure in motion falls back to the row', () => {
  const spec = driveSpecOf({
    locomotion: 'WheeledDifferential',
    motion: { maxLinearVel: 0, maxLinearAcc: -1, maxLateralAcc: 0, minTurnRadiusM: -2 },
  });
  assert.equal(spec.maxLinearVel, 0.7);
  assert.equal(spec.maxLinearAcc, 1.0);
  assert.equal(spec.maxLateralAcc, 1.0);
  assert.equal(spec.minTurnRadiusM, 0);
});

test('a static machine and an unknown locomotion do not move', () => {
  assert.equal(driveSpecOf({ locomotion: 'Static' }), null);
  assert.equal(driveSpecOf({ locomotion: 'Hovercraft' }), null);
  assert.equal(driveSpecOf({}), null);
  assert.equal(driveSpecOf(null), null);
});
