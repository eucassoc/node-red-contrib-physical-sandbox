/**
 * **The camera a record keeps** (2026-12-15, the owner: 「床が設定してあるなら角度や縮尺くらい保存してもプライバシー
 * 問題ない」): the lens and the pose the floor was decided with, `{ intr, extr }` (extr site→camera, +z ahead,
 * y down), the scene's `camera` the same. Never a pixel, a picture or a file's name. PS.com's record.js
 * `cameraOf` is the same rule.
 */
type Json = Record<string, any>;

export interface RecordCamera {
  intr: { fx: number; fy: number; cx: number; cy: number; width: number; height: number; dist: number[] };
  extr: { R: number[]; t: number[] };
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The lens and the pose of `camera`, or null when any of it is missing or not a number. */
export function cameraOf(camera: unknown): RecordCamera | null {
  const intr = (camera as Json | null)?.intr;
  const extr = (camera as Json | null)?.extr;
  if (!intr || !extr || !['fx', 'fy', 'cx', 'cy', 'width', 'height'].every((k) => num(intr[k]))) return null;
  if (!(intr.width > 0 && intr.height > 0)) return null;
  const dist = Array.isArray(intr.dist) && intr.dist.every(num) ? [...intr.dist] : [];
  if (!Array.isArray(extr.R) || extr.R.length !== 9 || !extr.R.every(num) || !Array.isArray(extr.t) || extr.t.length !== 3 || !extr.t.every(num)) return null;
  return {
    intr: { fx: intr.fx, fy: intr.fy, cx: intr.cx, cy: intr.cy, width: intr.width, height: intr.height, dist },
    extr: { R: [...extr.R], t: [...extr.t] },
  };
}

/**
 * A camera of the stage's world as the record's site sees it: the world is the frame's (roundtrip.js
 * fromSite, world = W·site + origin, the yaw turning +x towards +z), so site→camera is R·W and R·origin + t.
 */
export function cameraToSite(camera: RecordCamera, frame: { origin: { x: number; y: number; z: number }; yaw: number }): RecordCamera {
  const c = Math.cos(frame.yaw);
  const s = Math.sin(frame.yaw);
  const W = [c, 0, -s, 0, 1, 0, s, 0, c];
  const R = camera.extr.R;
  const turned = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => R[i * 3] * W[j] + R[i * 3 + 1] * W[3 + j] + R[i * 3 + 2] * W[6 + j]));
  const o = [frame.origin.x, frame.origin.y, frame.origin.z];
  const t = [0, 1, 2].map((i) => R[i * 3] * o[0] + R[i * 3 + 1] * o[1] + R[i * 3 + 2] * o[2] + camera.extr.t[i]);
  return { intr: { ...camera.intr, dist: [...camera.intr.dist] }, extr: { R: turned, t } };
}
