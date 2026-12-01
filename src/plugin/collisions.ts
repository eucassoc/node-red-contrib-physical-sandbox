/**
 * The hub's collision bookkeeping: which robots are where, which pairs overlap, and the hit and
 * clear events that go with them. No three.js and no files: the hub gives each robot's size (read
 * from its bundle.json) and place (its latest state, else where it was placed), by its outside
 * name, and asks for a check after each change. The rules are PS.com's (../pscom/collision.js).
 *
 * An event goes to both robots of a pair: `ps/<site>/<name>/event` with `{at, event, with}`.
 */
import { boxOf, createPairTracker, MODES, overlappingPairs } from '../pscom/collision.js';

export type CollisionMode = 'off' | 'notify' | 'stopRobot' | 'stopAll';
export interface CollisionEvent { topic: string; payload: { at: number; event: 'hit' | 'clear'; with: string; stopped?: true } }
export interface CollisionStatus { mode: CollisionMode; pairs: [string, string][]; stopped: { name: string; with: string }[]; paused: boolean }

type Box = ReturnType<typeof boxOf>;
// collision.js is plain JS: its default `related = () => false` would type the argument as taking none
const pairsOf = overlappingPairs as (boxes: Map<string, Box>, related: (a: string, b: string) => boolean) => [string, string][];

export interface Size { lengthM: number; widthM: number; heightM: number }
export interface Place { position: number[]; yaw: number }

/** Whether `value` is one of the modes. */
export const isCollisionMode = (value: unknown): value is CollisionMode => (MODES as unknown[]).includes(value);

export interface Collisions {
  /** The robots that are checked and their sizes, by outside name (the others are dropped). */
  setSizes(sizes: Map<string, Size>): void;
  /** Where a robot is now (null: nowhere known). */
  place(name: string, place: Place | null): void;
  /** Check the pairs now: the hits and clears since the last check go to the listeners and are returned. */
  check(site: string, at: number): CollisionEvent[];
  /** Forget every pair: each one there was is cleared. */
  reset(site: string, at: number): CollisionEvent[];
  /** The pairs overlapping as of the last check, by outside name. */
  pairs(): [string, string][];
  onEvent(listener: (event: CollisionEvent) => void): () => void;
}

export function createCollisions({ related }: { related: (a: string, b: string) => boolean }): Collisions {
  let sizes = new Map<string, Size>();
  const places = new Map<string, Place>();
  const tracker = createPairTracker();
  const listeners = new Set<(event: CollisionEvent) => void>();

  function boxes(): Map<string, Box> {
    const out = new Map<string, Box>();
    for (const [name, size] of sizes) {
      const place = places.get(name);
      if (place) out.set(name, boxOf(size, place));
    }
    return out;
  }

  /** One event for each robot of each pair, in pair order. */
  function tell(site: string, at: number, event: 'hit' | 'clear', pairs: [string, string][]): CollisionEvent[] {
    const out: CollisionEvent[] = [];
    for (const [a, b] of pairs) {
      out.push({ topic: `ps/${site}/${a}/event`, payload: { at, event, with: b } });
      out.push({ topic: `ps/${site}/${b}/event`, payload: { at, event, with: a } });
    }
    for (const e of out) {
      for (const listener of [...listeners]) {
        try { listener(e); } catch { /* a listener's failure is its own */ }
      }
    }
    return out;
  }

  return {
    setSizes(next) {
      sizes = new Map(next);
      for (const name of [...places.keys()]) if (!sizes.has(name)) places.delete(name);
    },
    place(name, place) {
      if (place) places.set(name, place); else places.delete(name);
    },
    check(site, at) {
      const { began, ended } = tracker.update(pairsOf(boxes(), related));
      return [...tell(site, at, 'clear', ended), ...tell(site, at, 'hit', began)];
    },
    reset(site, at) {
      return tell(site, at, 'clear', tracker.reset().ended);
    },
    pairs: () => tracker.now().map(([a, b]) => [a, b]),
    onEvent(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
