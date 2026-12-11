// A binary glTF of one triangle mesh, as splat-transform's --collision-mesh writes one: POSITION
// (float VEC3) and indices (uint32), no normals, no material.
export function glbOf(positions: number[], indices: number[]): Uint8Array {
  const pos = Buffer.from(new Float32Array(positions).buffer);
  const idx = Buffer.from(new Uint32Array(indices).buffer);
  const min = [0, 1, 2].map((k) => Math.min(...positions.filter((_, i) => i % 3 === k)));
  const max = [0, 1, 2].map((k) => Math.max(...positions.filter((_, i) => i % 3 === k)));
  const json = {
    asset: { version: '2.0' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: pos.length + idx.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.length }, { buffer: 0, byteOffset: pos.length, byteLength: idx.length }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
  };
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat([pos, idx]);
  const head = Buffer.alloc(12);
  head.write('glTF', 0, 'latin1');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  const chunk = (type: string, body: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32LE(body.length, 0); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
  return new Uint8Array(Buffer.concat([head, chunk('JSON', text), chunk('BIN\0', bin)]));
}

/**
 * A table in a 3DGS's own coordinates (+Y up: a 10 m floor at `floor`, a 2 m top at `top`), written as
 * splat-transform writes it: the file's coordinates turned 180° about Z (x → -x, y → -y).
 */
export function tableCollisionGlb(top = 0.74, floor = 0): Uint8Array {
  const file = [
    [-5, floor, -5], [5, floor, -5], [5, floor, 5], [-5, floor, 5],
    [-1, floor, 1], [1, floor, 1], [1, floor, -1], [-1, floor, -1], [-1, top, 1], [1, top, 1], [1, top, -1], [-1, top, -1],
  ];
  // Faces wound to face out (up for the floor and the top) in the file's coordinates
  const quads = [[0, 3, 2, 1], [8, 9, 10, 11], [4, 5, 9, 8], [5, 6, 10, 9], [6, 7, 11, 10], [7, 4, 8, 11]];
  const indices = quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
  // Turning 180° about Z keeps the winding (a rotation)
  return glbOf(file.flatMap(([x, y, z]) => [-x, -y, z]), indices);
}
