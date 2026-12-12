/**
 * A camera solved in the pane and sent to the hub as it is (2026-12-12): the line-up by eye
 * (PS.com video-view.js eyeCamera), and the fixed points' site (PS.com fixed-points-view.js, the
 * site file of site-registry.js, which never holds a pixel). Both are checked here before the
 * scene takes them; anything that does not hold up is refused, not repaired.
 */
import { parseSiteFile } from '../pscom/site-registry.js';

type Json = Record<string, any>;

export interface Intrinsics { fx: number; fy: number; cx: number; cy: number; width: number; height: number; dist: number[] }
export interface Extrinsics { R: number[]; t: number[] }
export interface SolvedCamera { intr: Intrinsics; extr: Extrinsics }

/** A site of fixed points as the hub keeps it with the scene (site-registry.js's site file: no pixels). */
export interface FixedSite {
  id: string;
  createdAt: number;
  updatedAt: number;
  floor: unknown;
  fixedPoints: { id: string; kind: 'floor' | 'raised' | 'scale'; site: { x: number; y: number; z: number }; note: string; baseId?: string }[];
  lineups: { at: number; method: 'eye' | 'tracked' | 'cameraInfo'; residualPx: number | null; residualM: number | null; device: string | null }[];
  camera: { width: number; height: number; intr?: unknown; extr?: unknown } | null;
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const numbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every(finite);

/** How far R may be from a rotation (RᵀR = I, det R = 1). */
const ROTATION_TOLERANCE = 1e-3;

/** A camera `{intr, extr}` as the pane draws it (camera-model.js), or null when it is not one. */
export function checkCamera(raw: unknown): SolvedCamera | null {
  if (!isObject(raw) || !isObject(raw.intr) || !isObject(raw.extr)) return null;
  const { fx, fy, cx, cy, width, height } = raw.intr;
  if (![fx, fy, width, height].every((v) => finite(v) && v > 0) || !finite(cx) || !finite(cy)) return null;
  const dist = raw.intr.dist === undefined ? [0, 0, 0, 0, 0] : raw.intr.dist;
  if (!numbers(dist, 5)) return null;
  const { R, t } = raw.extr;
  if (!numbers(R, 9) || !numbers(t, 3)) return null;
  // A rotation: its rows of length one and at right angles, and not a mirror
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      const dot = R[i * 3] * R[j * 3] + R[i * 3 + 1] * R[j * 3 + 1] + R[i * 3 + 2] * R[j * 3 + 2];
      if (Math.abs(dot - (i === j ? 1 : 0)) > ROTATION_TOLERANCE) return null;
    }
  }
  const det = R[0] * (R[4] * R[8] - R[5] * R[7]) - R[1] * (R[3] * R[8] - R[5] * R[6]) + R[2] * (R[3] * R[7] - R[4] * R[6]);
  if (Math.abs(det - 1) > ROTATION_TOLERANCE) return null;
  return { intr: { fx, fy, cx, cy, width, height, dist: [...dist] }, extr: { R: [...R], t: [...t] } };
}

/** A site file of fixed points (site-registry.js parseSiteFile: no pixel, no patch, no thumbnail), or null. */
export function checkFixedSite(raw: unknown): FixedSite | null {
  if (!isObject(raw)) return null;
  const { site } = parseSiteFile(raw) as { site: FixedSite | null };
  return site;
}
