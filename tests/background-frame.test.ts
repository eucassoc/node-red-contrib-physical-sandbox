import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { frameFileName, floorOfFrame, isFrameFile, readFrame, writeFrame, type BackgroundFrame } from '../src/plugin/background-frame.js';

const dir = () => mkdtempSync(join(tmpdir(), 'ps-frame-'));
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const FRAME: BackgroundFrame = {
  v: 1,
  // file → site: twice as large, moved 1 m along +X
  matrix: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 0, 0, 1],
  points: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 0, z: 1.5 }, { x: 0, y: 0, z: 1.5 }],
  edgesM: [2, 3],
  sha256: 'a'.repeat(64),
  bytes: 1234,
};
const FILE = { sha256: 'a'.repeat(64), bytes: 1234 };

test('a frame file is written, read back, and a broken or foreign one is ignored', () => {
  const d = dir();
  const warned: string[] = [];
  const warn = (text: string) => { warned.push(text); };
  assert.equal(frameFileName('room.spz'), 'room.spz.frame.json');
  assert.ok(isFrameFile('room.spz.frame.json'));
  assert.ok(!isFrameFile('room.spz'));
  assert.equal(readFrame(d, 'room.spz', FILE, warn), null, 'none yet');
  writeFrame(d, 'room.spz', FRAME);
  assert.deepEqual(readdirSync(d), ['room.spz.frame.json'], 'written whole: no temporary file is left');
  assert.deepEqual(readFrame(d, 'room.spz', FILE, warn), FRAME);
  assert.deepEqual(warned, []);

  // Another file under the same name: not this frame's
  assert.equal(readFrame(d, 'room.spz', { sha256: 'b'.repeat(64), bytes: 1234 }, warn), null);
  assert.equal(readFrame(d, 'room.spz', { sha256: 'a'.repeat(64), bytes: 1235 }, warn), null);
  assert.deepEqual(warned, [], 'that is no fault: nothing is said');

  for (const broken of ['{not json', JSON.stringify({ ...FRAME, v: 2 }), JSON.stringify({ ...FRAME, matrix: IDENTITY.slice(1) }),
    JSON.stringify({ ...FRAME, matrix: [...IDENTITY.slice(1), 'x'] }), JSON.stringify({ ...FRAME, points: FRAME.points.slice(1) }),
    JSON.stringify({ ...FRAME, edgesM: [2, -1] }), JSON.stringify([FRAME])]) {
    writeFileSync(join(d, 'room.spz.frame.json'), broken);
    assert.equal(readFrame(d, 'room.spz', FILE, warn), null, broken);
  }
  assert.equal(warned.length, 7, 'each broken one is said once in the log');
  assert.match(warned[0], /room\.spz\.frame\.json/);
  assert.ok(existsSync(join(d, 'room.spz.frame.json')), 'a broken frame is left where it is');
});

test('the floor of a frame: its points on the site, on Y = 0, with its lengths', () => {
  assert.deepEqual(floorOfFrame(FRAME), {
    corners: [{ x: 1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, { x: 3, y: 0, z: 3 }, { x: 1, y: 0, z: 3 }],
    edgesM: [2, 3],
  });
});
