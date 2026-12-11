/**
 * Where a 3D background (a 3DGS or a USD) stands on the site: `<name>.frame.json` beside the file
 * in backgrounds/, written when its floor is decided (core/floor-points.ts). It holds the matrix
 * file → site, the 4 points clicked (in the file's own coordinates, to fit again from), the 2
 * lengths, and the file's sha256 and size: a frame is used only for the very file it was made on,
 * never for another under the same name. Only points and numbers: no picture, nothing of a person.
 * Frames are kept when the background changes, so the same file opened again needs no clicking.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Point3 } from '../pscom/bg3d/floor-points.js';

export type BackgroundFrame = {
  v: 1;
  /** file → site, column-major (three.js Matrix4.elements). */
  matrix: number[];
  points: Point3[];
  edgesM: [number, number];
  sha256: string;
  bytes: number;
};

const FRAME_SUFFIX = '.frame.json';
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPoint = (p: unknown): p is Point3 => isObject(p) && finite(p.x) && finite(p.y) && finite(p.z);

/** The frame file of the background file `name`. */
export const frameFileName = (name: string): string => `${name}${FRAME_SUFFIX}`;
/** Whether a file of backgrounds/ is a frame (kept when backgrounds are cleared away). */
export const isFrameFile = (file: string): boolean => file.endsWith(FRAME_SUFFIX);

/** A frame as written, or null when it is not one. */
function frameOf(raw: unknown): BackgroundFrame | null {
  if (!isObject(raw) || raw.v !== 1) return null;
  const { matrix, points, edgesM, sha256, bytes } = raw;
  if (!(Array.isArray(matrix) && matrix.length === 16 && matrix.every(finite))) return null;
  if (!(Array.isArray(points) && points.length === 4 && points.every(isPoint))) return null;
  if (!(Array.isArray(edgesM) && edgesM.length === 2 && edgesM.every((e) => finite(e) && e > 0))) return null;
  if (!(typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256) && finite(bytes) && bytes >= 0)) return null;
  return {
    v: 1, matrix: [...matrix], points: points.map(({ x, y, z }) => ({ x, y, z })),
    edgesM: [edgesM[0], edgesM[1]], sha256, bytes,
  };
}

/**
 * The frame of `name` in `dir` when it was made on this very file (`file`: its sha256 and size),
 * else null. One that cannot be read is said once to `warn` (Node-RED's log) and treated as none:
 * the background opens with no floor, and the person decides it again.
 */
export function readFrame(dir: string, name: string, file: { sha256: string; bytes: number }, warn: (text: string) => void = () => {}): BackgroundFrame | null {
  const path = join(dir, frameFileName(name));
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch { return null; }
  let frame: BackgroundFrame | null = null;
  try { frame = frameOf(JSON.parse(text)); } catch { frame = null; }
  if (!frame) { warn(`physical-sandbox: ${frameFileName(name)} is not a frame; the background opens without its floor`); return null; }
  return frame.sha256 === file.sha256 && frame.bytes === file.bytes ? frame : null;
}

/** Write the frame of `name` whole (a temporary file, then renamed, as scene.json is). */
export function writeFrame(dir: string, name: string, frame: BackgroundFrame): void {
  const path = join(dir, frameFileName(name));
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(frame, null, 1) + '\n');
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** The site's floor a frame gives: its points through its matrix, on Y = 0, with its lengths. */
export function floorOfFrame(frame: BackgroundFrame): { corners: Point3[]; edgesM: [number, number] } {
  const m = frame.matrix;
  const clean = (v: number) => Math.round(v * 1e9) / 1e9 + 0;
  return {
    corners: frame.points.map((p) => ({
      x: clean(m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12]),
      y: 0,
      z: clean(m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14]),
    })),
    edgesM: [frame.edgesM[0], frame.edgesM[1]],
  };
}
