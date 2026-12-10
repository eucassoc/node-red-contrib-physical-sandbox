/**
 * The files a USD refers to that are not in it: what three's USD loader would pass over in
 * silence (it skips a reference it cannot reach and only warns for a missing texture). A USD
 * background must be one file: one that names others is refused where it is received, naming them.
 *
 * Looked for: every asset path of a layer (sublayers, references, payloads, a material's textures)
 * that is not inside the .usdz. Not looked for: MDL modules (`info:mdl:sourceAsset`, OmniPBR.mdl):
 * a browser never uses them (their colours and textures are picked up instead), and refusing them
 * would refuse every Isaac Sim export.
 * - .usda: its text's asset paths (`@...@`, `@@@...@@@`)
 * - .usdc: its token table (three's USDCParser reads only the bootstrap, the table of contents and
 *   the tokens), the tokens that are file paths or addresses
 * - .usdz: each layer in it, its paths taken from the layer's own folder, against the zip's entries
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { USDCParser } from 'three/examples/jsm/loaders/usd/USDCParser.js';

/** Bytes to read from: a Buffer, or a file read in parts (a .usdz may be 1 GB). */
interface Source { size: number; read(offset: number, length: number): Buffer }

const bufferSource = (bytes: Buffer): Source => ({ size: bytes.length, read: (offset, length) => bytes.subarray(offset, offset + length) });

const ASSET_FILE = /\.(usd[acz]?|png|jpe?g|exr|hdr|tiff?|ktx2?|webp|bmp|tga|vdb|abc|obj|gltf|glb|mtlx|osl)$/i;
const ADDRESS = /^[a-z][a-z0-9+.-]*:\/\//i;
const isMdl = (path: string) => /\.mdl$/i.test(path) || path.startsWith('::');

/** The asset paths written in a .usda's text, each once, in order. */
function usdaPaths(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/@@@([\s\S]*?)@@@|@([^@\n]*)@/g)) out.push(m[1] ?? m[2] ?? '');
  return out;
}

/** The tokens of a .usdc that are file paths or addresses. */
function usdcPaths(bytes: Buffer): string[] {
  const parser = new USDCParser() as any;
  // three's own parseData, stopped once the tokens are read (the rest is the scene, not wanted here)
  const STOP = new Error('tokens read');
  parser._readStrings = () => { throw STOP; };
  try {
    parser.parseData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  } catch (e) {
    if (e !== STOP) return [];
  }
  const tokens: unknown[] = parser.tokens ?? [];
  return tokens.filter((t): t is string => typeof t === 'string' && t !== '' && !/\s/.test(t)
    && (ADDRESS.test(t) || ASSET_FILE.test(t.replace(/<UDIM>/g, '1001'))));
}

/** A layer's paths, by its form. */
function layerPaths(bytes: Buffer): string[] {
  if (bytes.subarray(0, 8).toString('latin1') === 'PXR-USDC') return usdcPaths(bytes);
  return usdaPaths(bytes.toString('utf8'));
}

type Entry = { name: string; method: number; size: number; dataAt: number };

/** The entries of a zip, by its central directory. */
function zipEntries(src: Source): Entry[] {
  const tailLength = Math.min(src.size, 65557);
  const tail = src.read(src.size - tailLength, tailLength);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) return [];
  const count = tail.readUInt16LE(end + 10);
  const dirSize = tail.readUInt32LE(end + 12);
  const dirAt = tail.readUInt32LE(end + 16);
  const dir = src.read(dirAt, dirSize);
  const entries: Entry[] = [];
  let at = 0;
  for (let i = 0; i < count && at + 46 <= dir.length && dir.readUInt32LE(at) === 0x02014b50; i++) {
    const method = dir.readUInt16LE(at + 10);
    const size = dir.readUInt32LE(at + 20);
    const nameLength = dir.readUInt16LE(at + 28);
    const extraLength = dir.readUInt16LE(at + 30);
    const commentLength = dir.readUInt16LE(at + 32);
    const localAt = dir.readUInt32LE(at + 42);
    const name = dir.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const local = src.read(localAt, 30);
    const dataAt = localAt + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    entries.push({ name, method, size, dataAt });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function entryBytes(src: Source, entry: Entry): Buffer | null {
  const data = src.read(entry.dataAt, entry.size);
  if (entry.method === 0) return data;
  if (entry.method === 8) { try { return inflateRawSync(data); } catch { return null; } }
  return null;
}

const isLayerName = (name: string) => /\.usd[ac]?$/i.test(name);

/** The outside paths of a USD in `src`: each once, as written, in the order met. */
function outsideRefs(src: Source): string[] {
  const head = src.read(0, Math.min(src.size, 4)).toString('latin1');
  const found: string[] = [];
  const add = (path: string) => { if (path && !isMdl(path) && !found.includes(path)) found.push(path); };
  if (head !== 'PK\x03\x04') {
    for (const path of layerPaths(src.read(0, src.size))) add(path);
    return found;
  }
  const entries = zipEntries(src);
  const names = new Set(entries.map((e) => posix.normalize(e.name)));
  const inside = (from: string, path: string): boolean => {
    if (ADDRESS.test(path) || path.startsWith('/')) return false;
    const full = posix.normalize(posix.join(posix.dirname(from), path));
    if (full.startsWith('../')) return false;
    if (full.includes('<UDIM>')) {
      const pattern = new RegExp(`^${full.split('<UDIM>').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\d{4}')}$`);
      return [...names].some((name) => pattern.test(name));
    }
    return names.has(full);
  };
  for (const entry of entries.filter((e) => isLayerName(e.name))) {
    const bytes = entryBytes(src, entry);
    if (!bytes) continue;
    for (const path of layerPaths(bytes)) if (path && !isMdl(path) && !inside(entry.name, path)) add(path);
  }
  return found;
}

/** The files a USD's bytes refer to that are not in it (see the top of this file). */
export function usdOutsideRefs(bytes: Buffer): string[] {
  return outsideRefs(bufferSource(bytes));
}

/** The same for a USD file on disk, reading a .usdz in parts (its directory and its layers only). */
export function usdOutsideRefsOfFile(path: string): string[] {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    return outsideRefs({
      size,
      read(offset, length) {
        const out = Buffer.alloc(Math.max(0, Math.min(length, size - offset)));
        let got = 0;
        while (got < out.length) {
          const n = readSync(fd, out, got, out.length - got, offset + got);
          if (n <= 0) break;
          got += n;
        }
        return out.subarray(0, got);
      },
    });
  } finally { closeSync(fd); }
}
