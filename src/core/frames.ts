/**
 * The pane's frames for an agent (ps_pane_frames): how many, how large, and how many bytes each
 * may take. Shared by the plugin (which checks the answer) and the pane (which encodes it).
 *
 * The bytes: all the frames of one answer together stay under FRAMES_TOTAL_BYTES (their base64,
 * a third larger, stays well under the answer route's 20 MB), and one frame under FRAME_MAX_BYTES
 * (what an agent can take as one image).
 */
export const FRAMES_MAX = 6;
export const FRAME_MAX_SIDE = 1280;
export const FRAME_MAX_BYTES = 3.75 * 1024 * 1024;
export const FRAMES_TOTAL_BYTES = 13 * 1024 * 1024;

/** How many bytes each of `count` frames may take. */
export function frameBudget(count: number): number {
  return Math.min(FRAME_MAX_BYTES, Math.floor(FRAMES_TOTAL_BYTES / Math.max(1, count)));
}

/**
 * A JPEG's size from its first SOF segment (FFC0–FFCF but FFC4, FFC8, FFCC), `undefined` when no
 * SOF is found before the image data, or null when it is not a JPEG (no FFD8 at the start).
 */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null | undefined {
  const u16 = (i: number) => (bytes[i] << 8) | bytes[i + 1];
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= bytes.length && bytes[i] === 0xff) {
    const marker = bytes[i + 1];
    if (marker === 0xff) { i += 1; continue; } // fill byte
    if (marker === 0xd9 || marker === 0xda) return undefined; // end, or the image data starts
    const length = u16(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 > bytes.length) return undefined;
      return { height: u16(i + 5), width: u16(i + 7) };
    }
    i += 2 + length;
  }
  return undefined;
}

/** The encodings a pane tries in turn until a frame fits its budget. */
export const FRAME_ENCODINGS: readonly { type: 'image/png' | 'image/jpeg'; quality?: number }[] = [
  { type: 'image/png' },
  { type: 'image/jpeg', quality: 0.85 },
  { type: 'image/jpeg', quality: 0.6 },
];

/**
 * The pane's picture flowing into the flow (the `ps frames` node, 2026-12-12; PS.com's 「この絵を配る」
 * serves it as a camera instead): JPEG pictures at a few a second, each at most FEED_FRAME_BYTES.
 * The node's settings are kept within these; the hub drops a picture that comes sooner than a
 * node asked for (one FEED_EARLY of its interval after the last is let through: the browser's timers
 * and the network wobble; the next is still due on the node's schedule, so its rate is kept).
 */
export const FEED_FPS_DEFAULT = 2;
export const FEED_FPS_MAX = 15;
export const FEED_SIDE_DEFAULT = 960;
export const FEED_SIDE_MIN = 64;
export const FEED_SIDE_MAX = 1920;
export const FEED_FRAME_BYTES = 4 * 1024 * 1024;
export const FEED_JPEG_QUALITY = 0.8;
export const FEED_EARLY = 0.75;

/** A `ps frames` node's settings as they are used: whole pixels, frames a second up to FEED_FPS_MAX (more than 0). */
export function feedSettings(fps: unknown, maxSide: unknown): { fps: number; maxSide: number } {
  const f = Number(fps);
  const side = Math.round(Number(maxSide));
  return {
    fps: Number.isFinite(f) && f > 0 ? Math.min(FEED_FPS_MAX, Math.max(0.1, f)) : FEED_FPS_DEFAULT,
    maxSide: Number.isFinite(side) && side > 0 ? Math.min(FEED_SIDE_MAX, Math.max(FEED_SIDE_MIN, side)) : FEED_SIDE_DEFAULT,
  };
}
