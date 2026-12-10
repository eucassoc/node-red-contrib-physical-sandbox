/**
 * Mends three.js r187's USD reading before a file is read (the owner's choice (a), 2026-12-10).
 *
 * A .usdc stores a double vector whose components are all small integers "inlined", as signed
 * bytes. three's USDCParser reads Vec2f/Vec3f/Vec4f that way but not Vec2d/Vec3d/Vec4d: it gives
 * back the raw 32-bit payload, so a scale (1, 1, 1) becomes 65793 and a translate (1, 2, 3) stops
 * the reading. Only those three types are read here as three reads the float ones; everything
 * else goes to three's own code. This leans on three's inner names (`_readInlinedValue`, the type
 * numbers below), so three's version is pinned exactly and the tests (tests/pane/usd-mend.test.ts)
 * fail when three changes them, or mends it itself (then this goes).
 */
import { USDCParser } from 'three/examples/jsm/loaders/usd/USDCParser.js';

// three's TypeEnum (not exported): Vec2d 19, Vec3d 23, Vec4d 27, and how many components each has
const INLINED_DOUBLE_VECTORS: Record<number, number> = { 19: 2, 23: 3, 27: 4 };

let mended = false;

/** Mend three's USD reading once (more calls do nothing). */
export function mendUsd(): void {
  if (mended) return;
  mended = true;
  const proto = USDCParser.prototype as any;
  const shipped = proto._readInlinedValue;
  proto.__psShipped = shipped;
  proto._readInlinedValue = function readInlinedValue(this: any, valueRep: any) {
    const count = INLINED_DOUBLE_VECTORS[valueRep.typeEnum];
    if (!count) return shipped.call(this, valueRep);
    const view = new DataView(new ArrayBuffer(4));
    view.setUint32(0, valueRep.getInlinedValue() >>> 0, true);
    return Array.from({ length: count }, (_, i) => view.getInt8(i));
  };
}
