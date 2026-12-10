import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { usdOutsideRefs } from '../src/core/usd-refs.js';

/** A zip (as USDZ: the first entry the layer), each entry stored, or deflated with `deflate`. */
function zip(entries: [string, string | Buffer][], deflate = false): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const data = deflate ? deflateRawSync(raw) : raw;
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const layer = (body: string) => `#usda 1.0\n(\n    metersPerUnit = 0.01\n    upAxis = "Z"\n)\n\n${body}\n`;
const FLAT = layer(`def Xform "World" {\n    def Mesh "Box" {\n        point3f[] points = [(0,0,0), (1,0,0), (0,1,0)]\n    }\n}`);

test('a reference to another file is found and named', () => {
  const text = layer(`(\n    subLayers = [@./base.usda@]\n)\ndef "Rack" (\n    prepend references = @props/rack.usd@</Rack>\n) {}\ndef "Other" (\n    references = [@@@odd @name.usd@@@]\n) {}`);
  assert.deepEqual(usdOutsideRefs(Buffer.from(text)), ['./base.usda', 'props/rack.usd', 'odd @name.usd']);
});

test('an omniverse:// payload is found', () => {
  const text = layer(`def "Heavy" (\n    payload = @omniverse://server/props/heavy.usd@\n) {}`);
  assert.deepEqual(usdOutsideRefs(Buffer.from(text)), ['omniverse://server/props/heavy.usd']);
});

test('a texture inside the usdz is not a reference; one outside it is', () => {
  const scene = layer(`def Shader "A" {\n    asset inputs:file = @textures/in.png@\n}\ndef Shader "B" {\n    asset inputs:file = @../shared/out.png@\n}\ndef Shader "C" {\n    asset inputs:file = @./textures/in.png@\n}`);
  const usdz = zip([['scene.usda', scene], ['textures/in.png', 'png bytes']]);
  assert.deepEqual(usdOutsideRefs(usdz), ['../shared/out.png']);
  // a layer in a folder of the usdz: its paths are from its folder
  const nested = zip([['scene/main.usda', layer(`def Shader "A" {\n    asset inputs:file = @../textures/in.png@\n}`)], ['textures/in.png', 'png']]);
  assert.deepEqual(usdOutsideRefs(nested), []);
  // a UDIM set is inside when its tiles are
  const udim = zip([['scene.usda', layer(`def Shader "A" {\n    asset inputs:file = @tex/rack.<UDIM>.png@\n}`)], ['tex/rack.1001.png', 'png'], ['tex/rack.1002.png', 'png']]);
  assert.deepEqual(usdOutsideRefs(udim), []);
  // deflated entries are read too (USDZ says stored, but some tools do not)
  assert.deepEqual(usdOutsideRefs(zip([['scene.usda', scene], ['textures/in.png', 'png bytes']], true)), ['../shared/out.png']);
  // another layer of the usdz is looked through as well
  const two = zip([['scene.usda', layer('def "A" (\n    references = @parts/a.usda@\n) {}')], ['parts/a.usda', layer('def Shader "T" {\n    asset inputs:file = @gone.png@\n}')]]);
  assert.deepEqual(usdOutsideRefs(two), ['gone.png']);
});

test('an MDL source asset is not a reference', () => {
  const text = layer(`def Shader "Omni" {\n    uniform asset info:mdl:sourceAsset = @OmniPBR.mdl@\n    uniform token info:mdl:sourceAsset:subIdentifier = "OmniPBR"\n    asset inputs:diffuse_texture = @T_Albedo.png@\n}`);
  assert.deepEqual(usdOutsideRefs(Buffer.from(text)), ['T_Albedo.png']);
  assert.deepEqual(usdOutsideRefs(zip([['scene.usda', text], ['T_Albedo.png', 'png']])), []);
});

test('a flattened usda with nothing outside gives none', () => {
  assert.deepEqual(usdOutsideRefs(Buffer.from(FLAT)), []);
  assert.deepEqual(usdOutsideRefs(zip([['scene.usda', FLAT]])), []);
  // an empty asset path is no file
  assert.deepEqual(usdOutsideRefs(Buffer.from(layer('def Shader "A" {\n    asset inputs:file = @@\n}'))), []);
});

test('a .usdc names what it refers to from its tokens; one with nothing outside gives none', () => {
  const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name));
  assert.deepEqual(usdOutsideRefs(fixture('usdc-with-reference.usdc')).sort(), ['base_layer.usda', 'omniverse://server/props/heavy.usd', 'props/rack.usd', 'textures/floor.png']);
  assert.deepEqual(usdOutsideRefs(fixture('usdc-inlined-double3.usdc')), []);
  assert.deepEqual(usdOutsideRefs(zip([['scene.usdc', fixture('usdc-with-reference.usdc')], ['textures/floor.png', 'png']])).sort(), ['base_layer.usda', 'omniverse://server/props/heavy.usd', 'props/rack.usd']);
});
