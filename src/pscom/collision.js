// Copied from app/src/collision.js of ps-com (commit 418b2b2).
// Copied 2026-12-09, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * Robot boxes, the pairs that overlap, and the stop decision for replayed moves.
 *
 * Pure rules: no three.js, no DOM, no Node APIs, no imports. The same file is used by the
 * screen and (copied verbatim) by the Node-RED hub, so it must stay free of both.
 *
 * A robot is a box of its bundle's dimensions standing at its place, in ROS terms: length
 * along +x at yaw 0, y to the left, z up from the position's z. Touching is not a hit.
 */

/** What to do on a hit: do not check, only tell, stop the robot that hit, stop everything. */
export const MODES = ['off', 'notify', 'stopRobot', 'stopAll'];
export const DEFAULT_MODE = 'notify';

// Overlaps smaller than this (metres) are touching, not hitting.
const EPS = 1e-9;

/** Any value as a mode: one of MODES, else DEFAULT_MODE. */
export function modeOf(value) {
  return MODES.includes(value) ? value : DEFAULT_MODE;
}

/** A bundle.json's size, or null unless lengthM, widthM, heightM are all finite and > 0. */
export function sizeOf(bundle) {
  const d = bundle && bundle.dimensions;
  if (!d || typeof d !== 'object') return null;
  const { lengthM, widthM, heightM } = d;
  for (const v of [lengthM, widthM, heightM]) {
    if (typeof v !== 'number' || !Number.isFinite(v) || !(v > 0)) return null;
  }
  return { lengthM, widthM, heightM };
}

/**
 * The box of a robot of `size` standing at `place` (ROS: length along +x at yaw 0; z from
 * position z up). A yaw that is not finite is 0.
 * @param {{lengthM:number,widthM:number,heightM:number}} size
 * @param {{position:number[], yaw:number}} place
 */
export function boxOf(size, place) {
  const [x, y, z] = place.position;
  const yaw = Number.isFinite(place.yaw) ? place.yaw : 0;
  return { x, y, yaw, halfL: size.lengthM / 2, halfW: size.widthM / 2, z0: z, z1: z + size.heightM };
}

/** Whether two boxes overlap by more than 1e-9 m, both on the floor plane (separating axes) and in height. */
export function boxesOverlap(a, b) {
  if (Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) <= EPS) return false;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  // The four axes: the two of each box
  const axes = [];
  for (const box of [a, b]) {
    const c = Math.cos(box.yaw);
    const s = Math.sin(box.yaw);
    axes.push([c, s], [-s, c]);
  }
  // A box's radius on an axis: its half sizes projected on that axis
  const radius = (box, ax, ay) => {
    const c = Math.cos(box.yaw);
    const s = Math.sin(box.yaw);
    return box.halfL * Math.abs(ax * c + ay * s) + box.halfW * Math.abs(-ax * s + ay * c);
  };
  for (const [ax, ay] of axes) {
    const gap = Math.abs(dx * ax + dy * ay);
    if (gap >= radius(a, ax, ay) + radius(b, ax, ay) - EPS) return false;
  }
  return true;
}

/**
 * The overlapping pairs of `boxes` (Map<id, box>), each [a, b] with a < b, sorted;
 * `related(a, b)` pairs are left out.
 * @returns {[string, string][]}
 */
export function overlappingPairs(boxes, related = () => false) {
  const ids = [...boxes.keys()].sort();
  const pairs = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      if (related(ids[i], ids[j])) continue;
      if (boxesOverlap(boxes.get(ids[i]), boxes.get(ids[j]))) pairs.push([ids[i], ids[j]]);
    }
  }
  return pairs;
}

const keyOf = ([a, b]) => `${a}\u0000${b}`;

/** Remembers the pairs of the last update. */
export function createPairTracker() {
  let last = new Map();
  return {
    /** Takes the pairs now overlapping; says which began and which ended since the last call. */
    update(pairs) {
      const next = new Map(pairs.map((p) => [keyOf(p), p]));
      const began = pairs.filter((p) => !last.has(keyOf(p)));
      const ended = [...last].filter(([k]) => !next.has(k)).map(([, p]) => p);
      last = next;
      return { began, ended };
    },
    now() {
      return [...last.values()];
    },
    /** Forgets everything; the pairs that were there have ended. */
    reset() {
      const ended = [...last.values()];
      last = new Map();
      return { ended };
    },
  };
}

/**
 * The stop decision for replayed moves: by another robot's box, or by a shape that stands there
 * (a building, street furniture, the real room: the screen's solids.js, asked through a function
 * so this file stays free of three.js).
 */
export function createStopGate({ related = () => false } = {}) {
  const stoppedBy = new Map();
  /** id → the kind of shape that stopped it; a robot stopped by a robot is not in here */
  const kinds = new Map();
  return {
    /**
     * Whether `id` may take `next` (the box it would have). `boxes` is Map<id, box> as shown now
     * (id's own current box included when it has one). A robot already stopped stays stopped;
     * else the first other, unrelated box that `next` overlaps and the current box does not
     * stops it. With no robot in the way, `solidOf('next')` — the kind of shape the next box
     * would hit, or null — stops it too, unless it is in a shape already (`solidOf('now')`):
     * what was put or sought into a building is not locked there. A shape's stop carries its
     * `kind`, which is also its `with`.
     * @param {(which: 'next' | 'now') => string | null} [solidOf]
     * @returns {{ok:true}|{ok:false, with:string, first:boolean, kind?:string}}
     */
    mayMove(id, next, boxes, solidOf) {
      if (stoppedBy.has(id)) {
        const held = { ok: false, with: stoppedBy.get(id), first: false };
        if (kinds.has(id)) held.kind = kinds.get(id);
        return held;
      }
      const current = boxes.get(id);
      for (const [other, box] of boxes) {
        if (other === id || related(id, other)) continue;
        if (!boxesOverlap(next, box)) continue;
        if (current && boxesOverlap(current, box)) continue;
        stoppedBy.set(id, other);
        return { ok: false, with: other, first: true };
      }
      const kind = solidOf ? solidOf('next') : null;
      if (kind && !solidOf('now')) {
        stoppedBy.set(id, kind);
        kinds.set(id, kind);
        return { ok: false, with: kind, kind, first: true };
      }
      return { ok: true };
    },
    isStopped(id) {
      return stoppedBy.has(id);
    },
    /** What stopped `id`: 'robot', a shape's kind, or null when it is not stopped. */
    kindOf(id) {
      if (!stoppedBy.has(id)) return null;
      return kinds.get(id) ?? 'robot';
    },
    /** @returns {Map<string,string>} who is stopped, by whom (a copy) */
    stopped() {
      return new Map(stoppedBy);
    },
    /** Frees `ids` (all when omitted); returns [id, with] of what was released, in the order stopped. */
    release(ids) {
      const out = [];
      for (const [id, by] of [...stoppedBy]) {
        if (ids && !ids.includes(id)) continue;
        stoppedBy.delete(id);
        kinds.delete(id);
        out.push([id, by]);
      }
      return out;
    },
  };
}
