/**
 * What a background file is, by its first bytes only (never by its name): a picture, a video, a
 * 3DGS (.ply, .spz) or a USD (.usda, .usdc, .usdz). The name a person gave the file is not
 * trusted; a file that is none of these is refused where it is received.
 */
import { constants, gunzipSync } from 'node:zlib';

export type BackgroundKind = {
  kind: 'still' | 'video' | 'splat' | 'usd';
  type: string;
  /** For a 3DGS or a USD: which of its forms (ply, spz; usda, usdc, usdz). */
  format?: string;
};

/** How many first bytes backgroundKind looks at, at most. */
export const KIND_HEAD_BYTES = 64 * 1024;

/** What a picture or a video is, by its first bytes: PNG, JPEG, WebP, MP4, QuickTime or WebM. */
export function mediaKind(bytes: Buffer): { kind: 'still' | 'video'; type: string } | null {
  const ascii = (from: number, to: number) => bytes.subarray(from, to).toString('latin1');
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: 'still', type: 'image/png' };
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { kind: 'still', type: 'image/jpeg' };
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { kind: 'still', type: 'image/webp' };
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return { kind: 'video', type: 'video/webm' };
  if (bytes.length >= 12 && ascii(4, 8) === 'ftyp') return { kind: 'video', type: ascii(8, 12) === 'qt  ' ? 'video/quicktime' : 'video/mp4' };
  if (bytes.length >= 8 && ['moov', 'mdat', 'wide', 'free', 'skip'].includes(ascii(4, 8))) return { kind: 'video', type: 'video/quicktime' };
  return null;
}

const OCTETS = 'application/octet-stream';
// The vertex fields every 3D Gaussian splat .ply carries (the INRIA layout): a plain point cloud has none
const SPLAT_FIELDS = ['f_dc_0', 'opacity', 'scale_0', 'rot_0'];
const NGSP = Buffer.from('NGSP', 'latin1');
// Enough of a gzip's start to open its first bytes; a large file's head is all there is
const GZIP_PEEK_BYTES = 4096;

/**
 * What a background file is, by `head` (its first bytes; KIND_HEAD_BYTES are enough): a picture or
 * a video as mediaKind says, a 3DGS or a USD, or null for anything else.
 * - `.ply`: starts `ply` and names the splat fields (SPLAT_FIELDS) before `end_header`
 * - `.spz`: starts `NGSP` (version 4), or is gzip whose content starts `NGSP` (versions 2 and 3)
 * - `.usda`: starts `#usda `; `.usdc`: starts `PXR-USDC`
 * - `.usdz`: a zip whose first entry is a layer (.usda, .usdc, .usd), as USDZ requires
 */
export function backgroundKind(head: Buffer): BackgroundKind | null {
  const media = mediaKind(head);
  if (media) return media;
  const bytes = head.subarray(0, KIND_HEAD_BYTES);
  const starts = (text: string) => bytes.length >= text.length && bytes.subarray(0, text.length).toString('latin1') === text;
  if (starts('ply\n') || starts('ply\r\n')) return splatPly(bytes) ? { kind: 'splat', type: OCTETS, format: 'ply' } : null;
  if (starts('NGSP')) return { kind: 'splat', type: OCTETS, format: 'spz' };
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return gzippedSpz(bytes) ? { kind: 'splat', type: OCTETS, format: 'spz' } : null;
  if (starts('#usda ')) return { kind: 'usd', type: OCTETS, format: 'usda' };
  if (starts('PXR-USDC')) return { kind: 'usd', type: OCTETS, format: 'usdc' };
  if (starts('PK\x03\x04')) return usdzLayerFirst(bytes) ? { kind: 'usd', type: OCTETS, format: 'usdz' } : null;
  return null;
}

/** Whether a PLY header, ended within `bytes`, has every splat field among its properties. */
function splatPly(bytes: Buffer): boolean {
  const text = bytes.toString('latin1');
  const end = text.search(/\r?\nend_header\r?\n/);
  if (end < 0) return false;
  const names = new Set(text.slice(0, end).split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .filter((words) => words[0] === 'property')
    .map((words) => words[words.length - 1]));
  return SPLAT_FIELDS.every((field) => names.has(field));
}

/** Whether a gzip opens, as far as its head goes, onto `NGSP`. */
function gzippedSpz(bytes: Buffer): boolean {
  try {
    const opened = gunzipSync(bytes.subarray(0, GZIP_PEEK_BYTES), { finishFlush: constants.Z_SYNC_FLUSH });
    return opened.length >= NGSP.length && opened.subarray(0, NGSP.length).equals(NGSP);
  } catch {
    return false;
  }
}

/** Whether a zip's first local entry is named as a USD layer. */
function usdzLayerFirst(bytes: Buffer): boolean {
  if (bytes.length < 30) return false;
  const nameLength = bytes.readUInt16LE(26);
  if (nameLength === 0 || bytes.length < 30 + nameLength) return false;
  const name = bytes.subarray(30, 30 + nameLength).toString('utf8').toLowerCase();
  return /\.usd[ac]?$/.test(name);
}
