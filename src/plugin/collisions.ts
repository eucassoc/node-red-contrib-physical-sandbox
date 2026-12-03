/**
 * The hub's collision bookkeeping: which robots are where, which pairs overlap, and the hit and
 * clear events that go with them. No three.js and no files: the hub gives each robot's size (read
 * from its bundle.json) and place (its latest state, else where it was placed), by its outside
 * name, and asks for a check after each change. The rules are PS.com's (../pscom/collision.js).
 *
 * An event goes to both robots of a pair: `ps/<site>/<name>/event` with `{at, event, with}`.
 *
 * The stop decision (stopRobot, stopAll): a replayed state that would move a robot into another is
 * held, and the robot stays stopped until it is released (`release`). The hit of a stop goes out
 * once, with `stopped: true` on the robot that stopped; the release clears it.
 *
 * A play beginning (at its start and each loop round) seeds its robots' places with where each one
 * first is in that play (`seed`), so its first states are ordinary moves from there.
 */
import { boxesOverlap, boxOf, createPairTracker, createStopGate, MODES, overlappingPairs } from '../pscom/collision.js';

export type CollisionMode = 'off' | 'notify' | 'stopRobot' | 'stopAll';
export interface CollisionEvent { topic: string; payload: { at: number; event: 'hit' | 'clear'; with: string; stopped?: true } }
export interface CollisionStatus { mode: CollisionMode; pairs: [string, string][]; stopped: { name: string; with: string }[]; paused: boolean }

type Box = ReturnType<typeof boxOf>;
// collision.js is plain JS: its default `related = () => false` would type the argument as taking none
export const pairsOf = overlappingPairs as (boxes: Map<string, Box>, related: (a: string, b: string) => boolean) => [string, string][];
type StopGate = {
  mayMove(id: string, next: Box, boxes: Map<string, Box>): { ok: true } | { ok: false; with: string; first: boolean };
  isStopped(id: string): boolean;
  stopped(): Map<string, string>;
  release(ids?: string[]): [string, string][];
};
const stopGateOf = createStopGate as unknown as (o: { related: (a: string, b: string) => boolean }) => StopGate;

export interface Size { lengthM: number; widthM: number; heightM: number }
export interface Place { position: number[]; yaw: number }

/** Whether `value` is one of the modes. */
export const isCollisionMode = (value: unknown): value is CollisionMode => (MODES as unknown[]).includes(value);

export interface Collisions {
  /**
   * The robots that are checked and their sizes, by outside name. The others are dropped: one that
   * was stopped is freed, with a clear for both robots of its stop (unless that pair still overlaps).
   */
  setSizes(sizes: Map<string, Size>, site: string, at: number): CollisionEvent[];
  /** Where a robot is now (null: nowhere known). */
  place(name: string, place: Place | null): void;
  /**
   * A play begins: each robot of `places` (with a size) is where it first is in that play, and the
   * pairs are checked once at those places. Only the checks' places: nothing is shown or kept.
   */
  seed(site: string, at: number, places: Map<string, Place>): CollisionEvent[];
  /** Check the pairs now: the hits and clears since the last check go to the listeners and are returned. */
  check(site: string, at: number): CollisionEvent[];
  /** Forget every pair: each one there was is cleared. */
  reset(site: string, at: number): CollisionEvent[];
  /** The pairs overlapping as of the last check, by outside name. */
  pairs(): [string, string][];
  /**
   * Whether a replayed state of `name` is held: `next` is where it would go (position and yaw, each
   * missing one taken from where it is now). A robot already stopped is held whatever it is given;
   * a robot with no size is never held. The first hold of a robot tells the hit (`first`).
   */
  decide(site: string, name: string, next: { position?: unknown; yaw?: unknown }, at: number): { held: boolean; first: boolean; with?: string };
  /**
   * Whether `name` at `next` would overlap another robot it may stop on (`stopsOn`): a stopped robot
   * whose next place would not goes on (a robot of MQTT, which ps in holds).
   */
  wouldHit(name: string, next: { position?: unknown; yaw?: unknown }): boolean;
  /**
   * Free the stopped robots (only `names` when given): a clear for both robots of each, unless the
   * pair still overlaps (its clear comes when they part).
   */
  release(site: string, at: number, names?: string[]): CollisionEvent[];
  /** The stopped robots and what each would have hit, in the order they stopped. */
  stopped(): { name: string; with: string }[];
  onEvent(listener: (event: CollisionEvent) => void): () => void;
}

/**
 * `related`: a pair never hits (one device, one riding the other, or neither robot's setting checks).
 * `stopsOn`: a pair whose setting stops (stopRobot, stopAll); the others only tell.
 */
export function createCollisions({ related, stopsOn = () => true }: { related: (a: string, b: string) => boolean; stopsOn?: (a: string, b: string) => boolean }): Collisions {
  let sizes = new Map<string, Size>();
  const places = new Map<string, Place>();
  const tracker = createPairTracker();
  const gate = stopGateOf({ related: (a, b) => related(a, b) || !stopsOn(a, b) });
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
    return emit(out);
  }

  function emit(out: CollisionEvent[]): CollisionEvent[] {
    for (const e of out) {
      for (const listener of [...listeners]) {
        try { listener(e); } catch { /* a listener's failure is its own */ }
      }
    }
    return out;
  }

  /** Free the stopped `ids` (all when omitted): a clear for both robots of each, unless that pair still overlaps (its clear comes when they part). */
  function free(site: string, at: number, ids?: string[]): CollisionEvent[] {
    const key = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
    const overlapping = new Set(tracker.now().map(([a, b]) => key(a, b)));
    const freed = gate.release(ids).filter(([a, b]) => !overlapping.has(key(a, b)));
    return tell(site, at, 'clear', freed);
  }

  const isPosition = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

  /** Where `name` would be at `next` (position and yaw, each missing one taken from where it is now), or null. */
  function boxAt(name: string, next: { position?: unknown; yaw?: unknown }): Box | null {
    const size = sizes.get(name);
    if (!size) return null;
    const current = places.get(name);
    const position = isPosition(next.position) ? next.position : current?.position;
    if (!position) return null;
    const yaw = typeof next.yaw === 'number' && Number.isFinite(next.yaw) ? next.yaw : current?.yaw ?? 0;
    return boxOf(size, { position, yaw });
  }

  return {
    setSizes(next, site, at) {
      sizes = new Map(next);
      for (const name of [...places.keys()]) if (!sizes.has(name)) places.delete(name);
      const gone = [...gate.stopped().keys()].filter((name) => !sizes.has(name));
      return gone.length ? free(site, at, gone) : [];
    },
    place(name, place) {
      if (place) places.set(name, place); else places.delete(name);
    },
    seed(site, at, next) {
      for (const [name, place] of next) if (sizes.has(name)) places.set(name, place);
      const { began, ended } = tracker.update(pairsOf(boxes(), related));
      return [...tell(site, at, 'clear', ended), ...tell(site, at, 'hit', began)];
    },
    check(site, at) {
      const { began, ended } = tracker.update(pairsOf(boxes(), related));
      return [...tell(site, at, 'clear', ended), ...tell(site, at, 'hit', began)];
    },
    reset(site, at) {
      return tell(site, at, 'clear', tracker.reset().ended);
    },
    pairs: () => tracker.now().map(([a, b]) => [a, b]),
    decide(site, name, next, at) {
      const size = sizes.get(name);
      if (!size) return { held: false, first: false };
      if (gate.isStopped(name)) return { held: true, first: false, with: gate.stopped().get(name) };
      const box = boxAt(name, next);
      if (!box) return { held: false, first: false };
      const decision = gate.mayMove(name, box, boxes());
      if (decision.ok) return { held: false, first: false };
      if (decision.first) {
        emit([
          { topic: `ps/${site}/${name}/event`, payload: { at, event: 'hit', with: decision.with, stopped: true } },
          { topic: `ps/${site}/${decision.with}/event`, payload: { at, event: 'hit', with: name } },
        ]);
      }
      return { held: true, first: decision.first, with: decision.with };
    },
    wouldHit(name, next) {
      const box = boxAt(name, next);
      if (!box) return false;
      for (const [other, otherBox] of boxes()) {
        if (other === name || related(name, other) || !stopsOn(name, other)) continue;
        if (boxesOverlap(box, otherBox)) return true;
      }
      return false;
    },
    // A pair the overlap check holds too is cleared once, by that check, when the two part
    release: (site, at, names) => free(site, at, names),
    stopped: () => [...gate.stopped()].map(([name, by]) => ({ name, with: by })),
    onEvent(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
