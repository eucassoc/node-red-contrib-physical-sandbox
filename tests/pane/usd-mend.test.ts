// three r187's USDCParser and the inlined double vectors of a .usdc (src/pscom/bg3d/usd-mend.js, from PS.com).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
// The loader the pane uses (src/vendor/usd.js, PS.com's): the mend is made to its own classes
import { USDLoader, USDCParser } from '../../src/vendor/usd.js';
import { mendUsd } from '../../src/pscom/bg3d/usd-mend.js';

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

// ---- OmniPBR (MDL) materials: their colours and textures picked up (2026-12-10) ----

import { ImageLoader } from 'three';
import { deflateRawSync } from 'node:zlib';

/** A stored zip (as USDZ: the layer first). */
function usdz(entries: [string, string | Buffer][]): ArrayBuffer {
  const parts: Buffer[] = [], dir: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    parts.push(local, n, data); dir.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(offset, 16);
  const all = Buffer.concat([...parts, d, end]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength);
}
function crc32(data: Buffer): number {
  let c = ~0;
  for (const b of data) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
void deflateRawSync;

const omniLayer = (inputs: string, extra = '') => `#usda 1.0
(
    metersPerUnit = 1
    upAxis = "Y"
)

def Xform "World"
{
    def Mesh "Box" (
        prepend apiSchemas = ["MaterialBindingAPI"]
    )
    {
        int[] faceVertexCounts = [3]
        int[] faceVertexIndices = [0, 1, 2]
        point3f[] points = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]
        texCoord2f[] primvars:st = [(0, 0), (1, 0), (0, 1)] (
            interpolation = "vertex"
        )
        rel material:binding = </World/Looks/M>
    }

    def Scope "Looks"
    {
        def Material "M"
        {
            token outputs:mdl:surface.connect = </World/Looks/M/Shader.outputs:out>

            def Shader "Shader"
            {
                uniform token info:implementationSource = "sourceAsset"
                uniform asset info:mdl:sourceAsset = @OmniPBR.mdl@
                uniform token info:mdl:sourceAsset:subIdentifier = "OmniPBR"
${inputs}
                token outputs:out
            }
        }
${extra}
    }
}
`;
const PNG_1PX = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf000000030101001860fb4b0000000049454e44ae426082', 'hex');

/** The first mesh's material of a parsed USD, with images "loaded" at once (Node has no Image). */
function materialOf(input: string | ArrayBuffer) {
  const load = ImageLoader.prototype.load;
  ImageLoader.prototype.load = function fake(url: string, onLoad: (image: unknown) => void) { onLoad?.({ width: 1, height: 1, url }); return {} as any; };
  try {
    const group = new USDLoader().parse(input);
    let mesh: any = null;
    group.traverse((o: any) => { if (o.isMesh && !mesh) mesh = o; });
    return mesh.material;
  } finally { ImageLoader.prototype.load = load; }
}
const linear = (c: any) => [c.r, c.g, c.b].map((v: number) => Math.round(v * 1000) / 1000);

test('an OmniPBR material gets its constant colour, roughness and metalness', () => {
  mendUsd();
  const m = materialOf(omniLayer(`                color3f inputs:diffuse_color_constant = (0.8, 0.1, 0.1)
                color3f inputs:diffuse_tint = (0.5, 1, 1)
                float inputs:reflection_roughness_constant = 0.3
                float inputs:metallic_constant = 0.7`));
  assert.deepEqual(linear(m.color), [0.4, 0.1, 0.1]);
  assert.equal(Math.round(m.roughness * 1000) / 1000, 0.3);
  assert.equal(Math.round(m.metalness * 1000) / 1000, 0.7);
  assert.equal(m.map, null);
  // OmniPBR's own defaults when nothing is written: a dark grey, half rough, not metal
  const plain = materialOf(omniLayer(''));
  assert.deepEqual(linear(plain.color), [0.2, 0.2, 0.2]);
  assert.equal(plain.roughness, 0.5);
  assert.equal(plain.metalness, 0);
});

test('its diffuse texture inside the usdz becomes the map; its normal map and ORM are used', () => {
  mendUsd();
  const layer = omniLayer(`                asset inputs:diffuse_texture = @textures/albedo.<UDIM>.png@
                color3f inputs:diffuse_tint = (1, 0.5, 1)
                asset inputs:normalmap_texture = @textures/normal.png@
                bool inputs:enable_ORM_texture = 1
                asset inputs:ORM_texture = @textures/orm.png@
                float inputs:reflection_roughness_texture_influence = 1
                float2 inputs:texture_scale = (2, 3)`);
  const m = materialOf(usdz([['scene.usda', layer], ['textures/albedo.1001.png', PNG_1PX], ['textures/normal.png', PNG_1PX], ['textures/orm.png', PNG_1PX]]));
  assert.ok(m.map, 'the diffuse texture (its first UDIM tile)');
  assert.equal(m.map.colorSpace, 'srgb');
  assert.deepEqual(m.map.repeat.toArray(), [2, 3]);
  assert.deepEqual(linear(m.color), [1, 0.5, 1], 'the tint over the texture');
  assert.ok(m.normalMap);
  assert.ok(m.roughnessMap, 'roughness from the ORM, as its influence is 1');
  assert.equal(m.roughness, 1);
  assert.equal(m.metalnessMap, null, 'metallic stays the constant: its influence is 0');
});

test('a UsdPreviewSurface material is left to three', () => {
  mendUsd();
  const preview = omniLayer('', `        def Material "P"
        {
            token outputs:surface.connect = </World/Looks/P/Surface.outputs:surface>
            def Shader "Surface"
            {
                uniform token info:id = "UsdPreviewSurface"
                color3f inputs:diffuseColor = (0, 1, 0)
                float inputs:roughness = 0.25
                token outputs:surface
            }
        }`).replace('rel material:binding = </World/Looks/M>', 'rel material:binding = </World/Looks/P>');
  const m = materialOf(preview);
  assert.deepEqual(linear(m.color), [0, 1, 0]);
  assert.equal(m.roughness, 0.25);
});

test('a blocked primvars:st:indices (= None) is no indices: the UVs are read, not NaN', () => {
  mendUsd();
  const layer = `#usda 1.0
def Mesh "M"
{
    int[] faceVertexCounts = [3]
    int[] faceVertexIndices = [0, 1, 2]
    point3f[] points = [(0, 0, 0), (1, 0, 0), (0, 1, 0)]
    texCoord2f[] primvars:st = [(0, 0), (1, 0), (0, 1)] (
        interpolation = "faceVarying"
    )
    int[] primvars:st:indices = None
}
`;
  let uv: number[] = [];
  new USDLoader().parse(layer).traverse((o: any) => { if (o.isMesh) uv = Array.from(o.geometry.attributes.uv.array); });
  assert.deepEqual(uv, [0, 0, 1, 0, 0, 1]);
});
