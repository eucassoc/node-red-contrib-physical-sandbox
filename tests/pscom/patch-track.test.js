import test from 'node:test';
import assert from 'node:assert/strict';
import { DRIFT_PX, LOST_AFTER } from '../../src/pscom/fixed-points.js';
import {
  toGray, takePatch, findPatch, trackPoints, driftState, MATCH_MIN, NEAR_PX,
} from '../../src/pscom/patch-track.js';

const W = 320;
const H = 240;

// Tiny seeded LCG so the picture is the same on every run.
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Smooth-ish random texture: random noise box-blurred once so the score peak is not a spike.
function texture(seed) {
  const rnd = lcg(seed);
  const raw = new Float32Array(W * H);
  for (let i = 0; i < raw.length; i++) raw[i] = rnd() * 255;
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let sum = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx >= 0 && xx < W && yy >= 0 && yy < H) { sum += raw[yy * W + xx]; n++; }
        }
      }
      out[y * W + x] = Math.round(sum / n);
    }
  }
  return out;
}

// Copy whose content moved by (dx, dy): out(x, y) = src(x - dx, y - dy).
function shifted(src, dx, dy) {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const sx = Math.min(W - 1, Math.max(0, x - dx));
      const sy = Math.min(H - 1, Math.max(0, y - dy));
      out[y * W + x] = src[sy * W + sx];
    }
  }
  return out;
}

const base = texture(7);

test('toGray weighs the channels 0.299/0.587/0.114 and rounds', () => {
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
  const g = toGray(rgba, 2, 2);
  assert.deepEqual(Array.from(g), [76, 150, 29, 255]);
});

test('a patch is found again where the picture was shifted by 7 px', () => {
  const patch = takePatch(base, W, H, 160, 120);
  assert.ok(patch);
  const moved = shifted(base, 7, -7);
  const hit = findPatch(moved, W, H, patch, { u: 160, v: 120 });
  assert.ok(Math.abs(hit.u - 167) < 0.5, `u ${hit.u}`);
  assert.ok(Math.abs(hit.v - 113) < 0.5, `v ${hit.v}`);
  assert.ok(hit.score > 0.99);
});

test('a brighter picture still matches (NCC is invariant to gain and offset)', () => {
  const patch = takePatch(base, W, H, 160, 120);
  const bright = new Uint8Array(W * H);
  for (let i = 0; i < bright.length; i++) bright[i] = Math.min(255, Math.round(base[i] * 0.6 + 60));
  const hit = findPatch(bright, W, H, patch, { u: 163, v: 118 });
  assert.ok(Math.abs(hit.u - 160) < 0.5);
  assert.ok(Math.abs(hit.v - 120) < 0.5);
  assert.ok(hit.score > 0.98);
});

test('a flat patch (a blank wall) is refused', () => {
  const flat = new Uint8Array(W * H).fill(128);
  assert.equal(takePatch(flat, W, H, 160, 120), null);
});

test('a patch that would leave the picture is refused', () => {
  assert.equal(takePatch(base, W, H, 5, 120), null);
  assert.equal(takePatch(base, W, H, 160, H - 3), null);
});

test('searching near the border stays inside the picture and does not throw', () => {
  const patch = takePatch(base, W, H, 20, 20);
  const hit = findPatch(base, W, H, patch, { u: 5, v: 5 });
  assert.ok(Number.isFinite(hit.u) && Number.isFinite(hit.v));
  assert.ok(Math.abs(hit.u - 20) < 0.5 && Math.abs(hit.v - 20) < 0.5);
});

test('trackPoints reports found only at or above MATCH_MIN', () => {
  const patch = takePatch(base, W, H, 160, 120);
  const noise = texture(99);
  const res = trackPoints(noise, W, H, [{ id: 'k1', patch, last: { u: 160, v: 120 } }]);
  assert.equal(res.length, 1);
  assert.equal(res[0].id, 'k1');
  assert.equal(res[0].found, res[0].score >= MATCH_MIN);
  assert.equal(res[0].found, false);
  const ok = trackPoints(shifted(base, 3, 2), W, H, [{ id: 'k1', patch, last: { u: 160, v: 120 } }]);
  assert.equal(ok[0].found, true);
});

const ref = { k1: { u: 100, v: 100 }, k2: { u: 200, v: 100 } };
const res = (found1, found2, du = 0) => [
  { id: 'k1', u: 100 + du, v: 100, score: found1 ? 0.9 : 0.1, found: found1 },
  { id: 'k2', u: 200, v: 100, score: found2 ? 0.9 : 0.1, found: found2 },
];

test('one lost frame is not a loss; LOST_AFTER in a row is', () => {
  let st = { ref, lostStreak: {} };
  st = driftState(st, res(false, true));
  assert.deepEqual(st.lostIds, []);
  st = driftState(st, res(true, true));
  assert.equal(st.lostStreak.k1, 0);
  for (let i = 0; i < LOST_AFTER - 1; i++) st = driftState(st, res(false, true));
  assert.deepEqual(st.lostIds, []);
  st = driftState(st, res(false, true));
  assert.deepEqual(st.lostIds, ['k1']);
  assert.deepEqual(st.ref, ref);
});

test('driftState accepts a missing previous state', () => {
  const st = driftState(null, res(true, true));
  assert.equal(st.moved, false);
  assert.equal(st.maxShiftPx, 0);
});

test('a shift over DRIFT_PX is "moved", under it is not', () => {
  const prev = { ref, lostStreak: {} };
  const over = driftState(prev, res(true, true, DRIFT_PX + 1));
  assert.equal(over.moved, true);
  assert.equal(over.maxShiftPx, DRIFT_PX + 1);
  const under = driftState(prev, res(true, true, DRIFT_PX - 1));
  assert.equal(under.moved, false);
  const lostOnly = driftState(prev, res(false, true, 50));
  assert.equal(lostOnly.moved, false);
});

test('trackPoints finds the same place as the whole search, near and far', () => {
  const patch = takePatch(base, W, H, 160, 120);
  for (const [dx, dy] of [[0, 0], [2, -1], [NEAR_PX - 3, 4], [NEAR_PX + 4, 0], [30, -25]]) {
    const moved = shifted(base, dx, dy);
    const [hit] = trackPoints(moved, W, H, [{ id: 'k1', patch, last: { u: 160, v: 120 } }]);
    const whole = findPatch(moved, W, H, patch, { u: 160, v: 120 });
    assert.ok(Math.abs(hit.u - whole.u) < 1e-9 && Math.abs(hit.v - whole.v) < 1e-9, `${dx},${dy}: ${hit.u},${hit.v} vs ${whole.u},${whole.v}`);
    assert.ok(Math.abs(hit.u - (160 + dx)) < 0.5 && Math.abs(hit.v - (120 + dy)) < 0.5, `${dx},${dy}`);
    assert.equal(hit.found, true);
  }
});
