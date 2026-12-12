// Copied from app/src/frame-grab.js of ps-com (commit 533b010).
// Copied 2026-12-12, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * Reads a video frame's pixels as a small grey picture, for tracking fixed points.
 *
 * **The only place a video frame's pixels are read for tracking. Nothing leaves this computer**:
 * the frame is drawn on a canvas that is never attached or uploaded, and only the grey array
 * goes back to the caller in this page.
 *
 * `grab` returns null (never throws) when there is no document, the media has no size yet, a
 * video has not decoded a frame yet (its size comes first, at `loadedmetadata`: drawing then
 * gives an empty or stale picture), or the browser refuses to hand over pixels (a cross-origin
 * picture taints the canvas).
 */

import { toGray } from './patch-track.js';

/**
 * Whether the element has a picture to draw: a video from HAVE_CURRENT_DATA (readyState 2) on,
 * a still once it has loaded with a size, anything else (a canvas) always.
 */
export function frameReady(element) {
  if (!element) return false;
  if (typeof element.readyState === 'number') return element.readyState >= 2;
  if ('complete' in element) return Boolean(element.complete) && element.naturalWidth > 0;
  return true;
}

/** `scale` is grey pixels per source pixel: source (u, v) is at (u * scale, v * scale). */
export function createFrameGrab(width = 640) {
  let canvas = null;
  let ctx = null;
  return {
    grab(media, mediaW, mediaH) {
      if (!frameReady(media) || typeof document === 'undefined' || !(mediaW > 0) || !(mediaH > 0)) return null;
      try {
        const height = Math.max(1, Math.round((width * mediaH) / mediaW));
        if (!canvas) {
          canvas = document.createElement('canvas');
          ctx = canvas.getContext('2d', { willReadFrequently: true });
        }
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        ctx.drawImage(media, 0, 0, width, height);
        const img = ctx.getImageData(0, 0, width, height);
        return { gray: toGray(img.data, width, height), width, height, scale: width / mediaW };
      } catch {
        return null;
      }
    },
  };
}
