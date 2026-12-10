import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { backgroundKind, mediaKind } from '../src/core/background-kind.js';
import { mediaKind as routesMediaKind } from '../src/plugin/routes.js';

const ascii = (text: string) => Buffer.from(text, 'latin1');

/** A PLY header with these vertex properties, then a few bytes of body. */
function ply(properties: string[], newline = '\n'): Buffer {
  const lines = ['ply', 'format binary_little_endian 1.0', 'comment made in a test', 'element vertex 2',
    ...properties.map((name) => `property float ${name}`), 'end_header'];
  return Buffer.concat([ascii(lines.join(newline) + newline), Buffer.alloc(16)]);
}
const SPLAT_FIELDS = ['x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'f_rest_0', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];

/** The first local header of a zip whose first entry is `name` (stored, as USDZ requires), then its bytes. */
function zip(name: string, body = ascii('#usda 1.0\n')): Buffer {
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4);
  head.writeUInt32LE(body.length, 18);
  head.writeUInt32LE(body.length, 22);
  head.writeUInt16LE(Buffer.byteLength(name), 26);
  return Buffer.concat([head, ascii(name), body]);
}

/** The first bytes of an .spz: NGSP, the version, then the count and the rest. */
const spz = (version: number) => Buffer.concat([ascii('NGSP'), Buffer.from([version, 0, 0, 0, 0x69, 0x26, 0x11, 0x00, 3, 12, 0, 6]), Buffer.alloc(64)]);

test('a 3DGS .ply is told by its header fields; a plain point cloud .ply is not', () => {
  assert.deepEqual(backgroundKind(ply(SPLAT_FIELDS)), { kind: 'splat', type: 'application/octet-stream', format: 'ply' });
  assert.deepEqual(backgroundKind(ply(SPLAT_FIELDS, '\r\n')), { kind: 'splat', type: 'application/octet-stream', format: 'ply' });
  assert.equal(backgroundKind(ply(['x', 'y', 'z', 'red', 'green', 'blue'])), null);
  // Fields after end_header are body, not header
  const late = Buffer.concat([ply(['x', 'y', 'z']), ascii('f_dc_0 opacity scale_0 rot_0')]);
  assert.equal(backgroundKind(late), null);
  // A header that never ends within the bytes read
  assert.equal(backgroundKind(ascii('ply\nformat binary_little_endian 1.0\nproperty float f_dc_0\n')), null);
});

test('an .spz is told by NGSP, bare (version 4) or inside gzip (versions 2, 3); other gzip is not', () => {
  const splat = { kind: 'splat', type: 'application/octet-stream', format: 'spz' };
  assert.deepEqual(backgroundKind(spz(4)), splat);
  assert.deepEqual(backgroundKind(gzipSync(spz(2))), splat);
  assert.deepEqual(backgroundKind(gzipSync(spz(3))), splat);
  // Only the head of a large gzip is at hand: it is opened as far as it goes
  const big = gzipSync(Buffer.concat([spz(2), Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 7919) % 251))]));
  assert.deepEqual(backgroundKind(big.subarray(0, 4096)), splat);
  assert.equal(backgroundKind(gzipSync(ascii('hello, this is not a splat'))), null);
  // gzip's two first bytes and then nothing it can open
  assert.equal(backgroundKind(Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff])), null);
  // The sample's first bytes (examples/nurec-livingroom/livingroom_yup_op05.spz in the internal repository)
  assert.deepEqual(backgroundKind(Buffer.from([0x4e, 0x47, 0x53, 0x50, 0x04, 0x00, 0x00, 0x00, 0x69, 0x26, 0x11, 0x00, 0x03, 0x0c, 0x00, 0x06])), splat);
});

test('a .usda, a .usdc and a .usdz whose first entry is a layer are USD; another zip is not', () => {
  const usd = (format: string) => ({ kind: 'usd', type: 'application/octet-stream', format });
  assert.deepEqual(backgroundKind(ascii('#usda 1.0\n(\n    upAxis = "Z"\n)\n')), usd('usda'));
  // The first bytes of a .usdc that usd-core wrote (the internal repository's simready-warehouse/repro)
  assert.deepEqual(backgroundKind(Buffer.concat([ascii('PXR-USDC'), Buffer.from([0x00, 0x08, 0, 0, 0, 0, 0, 0])])), usd('usdc'));
  for (const name of ['scene.usda', 'scene.usdc', 'scene.usd', 'deep/in/a/folder.usdc']) assert.deepEqual(backgroundKind(zip(name)), usd('usdz'), name);
  assert.equal(backgroundKind(zip('textures/floor.png')), null);
  assert.equal(backgroundKind(zip('word/document.xml')), null);
  // A name that runs past the bytes read
  assert.equal(backgroundKind(zip('scene.usda').subarray(0, 34)), null);
  // Not quite the magic
  assert.equal(backgroundKind(ascii('#usd 1.0\n')), null);
  assert.equal(backgroundKind(ascii('PXR-USD')), null);
});

test('stills and videos are told as before', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
  const webp = Buffer.concat([ascii('RIFF'), Buffer.alloc(4), ascii('WEBP')]);
  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0]);
  const mp4 = Buffer.concat([Buffer.alloc(4), ascii('ftypisom')]);
  const mov = Buffer.concat([Buffer.alloc(4), ascii('ftypqt  ')]);
  for (const bytes of [png, jpeg, webp, webm, mp4, mov]) {
    assert.deepEqual(backgroundKind(bytes), mediaKind(bytes));
    assert.ok(mediaKind(bytes));
  }
  assert.deepEqual(backgroundKind(png), { kind: 'still', type: 'image/png' });
  assert.deepEqual(backgroundKind(mov), { kind: 'video', type: 'video/quicktime' });
  // routes.ts gives the same function under the same name
  assert.equal(routesMediaKind, mediaKind);
});

test('a few bytes or random bytes are nothing', () => {
  assert.equal(backgroundKind(Buffer.alloc(0)), null);
  for (const bytes of [ascii('p'), ascii('pl'), ascii('ply'), ascii('NGS'), Buffer.from([0x1f]), ascii('PK')]) assert.equal(backgroundKind(bytes), null);
  let seed = 7;
  const random = Buffer.from(Array.from({ length: 4096 }, () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed & 0xff; }));
  assert.equal(backgroundKind(random), null);
  assert.equal(backgroundKind(ascii('{"not": "a background"}')), null);
});
