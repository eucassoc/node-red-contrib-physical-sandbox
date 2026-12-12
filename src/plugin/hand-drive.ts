/**
 * Robots sent by hand, as PS.com's floor click sends them (devices/bind.js goto and face): a
 * robot that drives is driven along PS.com's drive plan (mover-drive.js planDrive, over
 * drive-path) to the point; one that does not drive (`locomotion: 'Static'`, an arm on a bench)
 * turns on the spot to face it at FACE_RATE. Where it is said ten times a second (HAND_STEP_MS),
 * as `ps/<site>/<name>/state` with `{at, type: 'mover', position, yaw}`, then
 * `ps/<site>/<name>/event` with `{at, event: 'arrived'}`, exactly as PS.com says them.
 *
 * How it drives comes from its bundle.json (`locomotion`, `motion`: drive-defaults.js
 * driveSpecOf). A bundle that says nothing of it (a robot of a local folder) is driven as a
 * WheeledDifferential with PS.com's default figures, and `defaults: true` says the figures are
 * assumed (PS.com shows the same for a profile with no steering).
 *
 * Only position and yaw are said. Legs and wheels are drawn moving by the pane, as PS.com's
 * screen draws them (src/pane/leg-motion.ts: gait.js and drive.js), not said as joints.
 */
import { DEFAULTS, driveSpecOf } from '../pscom/drive-defaults.js';
import { planDrive, poseAt } from '../pscom/mover-drive.js';
import type { Clock } from '../core/player.js';

type Json = Record<string, any>;

/** How often a robot driven by hand says where it is [ms] (PS.com MOVER_STATE_EVERY_MS). */
export const HAND_STEP_MS = 100;
/** Yaw rate a machine that does not drive turns to face a point [rad/s] (PS.com FACE_RATE). */
export const FACE_RATE = 2.0;
/** The longest a drive is drawn as a path for the panes: every this many samples. */
const PATH_EVERY = 5;

export interface Place { position: number[]; yaw: number }

/** How a robot goes by hand: driven by `spec`, or only turned to face (`spec` null). */
export interface HandSpec { spec: Json | null; defaults: boolean; hoverM: number }

const wrap = (rad: number) => Math.atan2(Math.sin(rad), Math.cos(rad));

/** How a robot of this bundle goes by hand. */
export function handSpecOf(bundle: unknown): HandSpec {
  const data = bundle && typeof bundle === 'object' ? (bundle as Json) : {};
  const hover = Number(data.hoverHeightM);
  const hoverM = Number.isFinite(hover) && hover > 0 ? hover : 0;
  if (typeof data.locomotion !== 'string' || !data.locomotion) {
    // Nothing said: driven as a wheeled robot, on the figures PS.com assumes
    const spec = driveSpecOf({ locomotion: 'WheeledDifferential', motion: {} });
    return { spec, defaults: true, hoverM };
  }
  if (!Object.hasOwn(DEFAULTS, data.locomotion)) return { spec: null, defaults: false, hoverM };   // Static and the like
  const spec = driveSpecOf(data);
  return { spec, defaults: Boolean((spec as Json | null)?.defaults), hoverM };
}

/**
 * `cannot`: how many corners of the way it cannot take (PS.com drive-path.js `choice: 'cannot'`: a
 * car that cannot turn on the spot, sent behind it), which the pane says as PS.com's path.cannotTurn.
 */
export type GotoAnswer =
  | { kind: 'drive' | 'face'; defaults: boolean; durationS: number; cannot: number }
  | { problem: 'no-device' | 'playing' | 'item' | 'no-place' };

/**
 * What the panes draw while a robot is on its way: where it goes, the way, and the corners it
 * cannot take (ROS x, y; PS.com's red rings).
 */
export interface DriveMark { target: [number, number]; path: [number, number][]; defaults: boolean; cannot: [number, number][] }

interface Run {
  startedAt: number;
  plan?: { poses: { t: number; position: number[]; yaw: number }[]; durationS: number };
  face?: { from: number; to: number; durationS: number; position: number[] };
}

export function createHandDrive(o: {
  clock: Clock;
  /** Say one message (a state or the event) into the hub as from the hand. */
  say(message: { topic: string; payload: Json }): void;
  /** The topic of a device's states (its outside name), or null. */
  stateTopic(name: string): string | null;
  /** The panes' marks changed. */
  onMarks(marks: Record<string, DriveMark>): void;
}) {
  const runs = new Map<string, Run>();
  const marks: Record<string, DriveMark> = {};
  let timer: unknown = null;

  function sayPose(name: string, at: number, position: number[], yaw: number): void {
    const topic = o.stateTopic(name);
    if (topic) o.say({ topic, payload: { at, type: 'mover', position: position.map((v) => Math.round(v * 1e6) / 1e6), yaw: Math.round(wrap(yaw) * 1e6) / 1e6 } });
  }

  function poseOf(run: Run, tS: number): { position: number[]; yaw: number; done: boolean } {
    if (run.plan) {
      const p = poseAt(run.plan, tS);
      return { position: p.position, yaw: p.yaw, done: tS >= run.plan.durationS };
    }
    const f = run.face!;
    const k = f.durationS > 0 ? Math.min(1, tS / f.durationS) : 1;
    return { position: f.position, yaw: f.from + wrap(f.to - f.from) * k, done: k >= 1 };
  }

  function step(): void {
    timer = null;
    const now = o.clock.now();
    for (const [name, run] of runs) {
      const pose = poseOf(run, (now - run.startedAt) / 1000);
      sayPose(name, now, pose.position, pose.yaw);
      if (pose.done) {
        runs.delete(name);
        delete marks[name];
        const topic = o.stateTopic(name);
        if (topic) o.say({ topic: topic.replace(/\/state$/, '/event'), payload: { at: now, event: 'arrived' } });
        o.onMarks({ ...marks });
      }
    }
    if (runs.size) timer = o.clock.setTimeout(step, HAND_STEP_MS);
  }

  function start(name: string, run: Run, mark: DriveMark): void {
    runs.set(name, run);
    marks[name] = mark;
    o.onMarks({ ...marks });
    // Where it starts from, at once; then ten a second
    if (timer !== null) o.clock.clearTimeout(timer);
    step();
  }

  /** Drive (or turn) the robot `name` from `from` to `target` (ROS x, y). */
  function go(name: string, from: Place, target: [number, number], how: HandSpec): { kind: 'drive' | 'face'; defaults: boolean; durationS: number; cannot: number } {
    const now = o.clock.now();
    if (how.spec) {
      const plan = planDrive({
        from: { position: from.position, yaw: from.yaw },
        to: [{ position: [target[0], target[1], 0] }],
        spec: how.spec,
        hoverM: how.hoverM,
      });
      if (plan && plan.poses.length >= 2) {
        const path = plan.poses.filter((_: unknown, i: number) => i % PATH_EVERY === 0 || i === plan.poses.length - 1)
          .map((p: { position: number[] }) => [p.position[0], p.position[1]] as [number, number]);
        // The corners it cannot take: −1 is where it sets off, else the point it was sent to (PS.com showPaths)
        const corners = (Array.isArray(plan.corners) ? plan.corners : []) as { index: number; choice?: string }[];
        const cannot = corners
          .filter((c) => c?.choice === 'cannot')
          .map((c) => (c.index < 0 ? [from.position[0], from.position[1]] : [target[0], target[1]]) as [number, number]);
        start(name, { startedAt: now, plan }, { target, path, defaults: how.defaults, cannot });
        return { kind: 'drive', defaults: how.defaults, durationS: plan.durationS, cannot: cannot.length };
      }
    }
    // Facing the point (a machine that does not drive, or one already there)
    const dx = target[0] - from.position[0];
    const dy = target[1] - from.position[1];
    const to = Math.hypot(dx, dy) > 1e-9 ? Math.atan2(dy, dx) : from.yaw;
    const durationS = Math.abs(wrap(to - from.yaw)) / FACE_RATE;
    start(name, { startedAt: now, face: { from: from.yaw, to, durationS, position: [...from.position] } }, { target, path: [], defaults: false, cannot: [] });
    return { kind: 'face', defaults: false, durationS, cannot: 0 };
  }

  /** Stop a robot on its way, where it is (no `arrived`): somebody else moved it. */
  function stop(name: string): boolean {
    if (!runs.delete(name)) return false;
    delete marks[name];
    o.onMarks({ ...marks });
    if (!runs.size && timer !== null) { o.clock.clearTimeout(timer); timer = null; }
    return true;
  }

  function stopAll(): void {
    for (const name of [...runs.keys()]) stop(name);
  }

  /** Stop every robot on its way that is no longer there (`kept` says which names still are). */
  function stopGone(kept: (name: string) => boolean): void {
    for (const name of [...runs.keys()]) if (!kept(name)) stop(name);
  }

  return { go, stop, stopAll, stopGone, going: (name: string) => runs.has(name), sayPose };
}
