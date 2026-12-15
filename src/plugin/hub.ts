/**
 * The hub: what every pane and node of this Node-RED shares.
 *
 * - The scene (「場」: site, floor and camera, placed devices, names), kept in
 *   `<userDir>/physical-sandbox/scene.json` and restored at start.
 * - The stream: every message that comes in (`push`, from `ps in`, a record being played, or the
 *   agent's `playMessages`) is checked as PS.com's devices/state.js checks a broker's (rubbish until it proves
 *   otherwise, an older `at` never wins) and sent to every pane. An outside (`mqtt`) `at` is relative:
 *   each sender is put on the hub's clock at its first message and kept on its own spacing (onHubClock),
 *   so the last state to come is the one shown, and a record keeps the spacing on the time it came. A message for another site than
 *   the scene's moves nothing, as in the pane: it is not sent, counted, kept or saved. The stream buffer
 *   is the opened record's states on the record's own time (loaded when it is opened, and the saved
 *   record's after a save) and the live (`mqtt`, on the hub's clock) and `agent` states on their own `at`; a live state
 *   for a device takes the place of that device's loaded states. One function, `recordNow`, says
 *   what a save would write from it: the save, the frames (`statesAt`) and the export all use it.
 *   Emptying the stream (「記録を空にする」, another site) lets the opened record's traces go too: a
 *   save then writes only what came in after. What a play sends (`record`) is never kept: the
 *   record is in the buffer already, so half a play, a faster one or a loop leave it as it was.
 *   Nor is its echo: a live state with the topic and `at` of a state `ps play` played, or the hub's
 *   own play gave out (`onPlayed`), in the last 30 s (`ps play` or `ps in` → `mqtt out` → broker →
 *   `mqtt in` → `ps out`) moves the panes but is not kept.
 * - The latest state of every device, so that a pane opened late shows what the others show.
 *
 * Panes hear the hub through `RED.comms`: `ps-pane/scene` (retained, the whole scene),
 * `ps-pane/state` (one message as it comes), `ps-pane/snapshot` (retained, the latest state of every
 * device, at most ten times a second) and `ps-pane/status` (retained: login, unsent copies, playing,
 * the agent switch, the opened record and how many messages the stream holds). Node-RED sends
 * the retained ones to an editor when it subscribes, so a late pane starts where the others are.
 *
 * Collisions (2026-12-01): after each state the robots' boxes are checked as PS.com checks them
 * (collisions.ts, ../pscom/collision.js), and each hit and clear goes to the hub's listeners
 * (`onEvent`: `ps in`'s second output) as `ps/<site>/<name>/event`. The events are not states: they
 * are neither kept nor saved. What to do on a hit (`collisionMode`) is kept in
 * `<userDir>/physical-sandbox/collision.json`.
 *
 * On `stopRobot` (and, for now, `stopAll`) a played state (`record`, `agent`) that would move a
 * robot into another is held: the robot stops just before it and takes nothing more (no position,
 * yaw or joints) until it is released, at the start of a play, a loop's next round, the end of a
 * play, `stop`, `playStarted` (a `ps play` node begins), emptying the stream, another site, or the
 * mode set to off or notify. A held state is neither kept, nor shown, nor noted for its echo. Live
 * (`mqtt`) states are never held.
 *
 * A scene per flow tab (2026-12-08): each `ps play` and `ps in` node joins the scene of the flow
 * tab it sits on (`joinFlow`). One of them is shown: everything above (the scene, the stream, the
 * latest states, the opened record) is the shown one's, and the others are parked as they were and
 * brought back when their tab is shown (`showFlow`: a tab clicked in the pane, a `ps play` that
 * starts, or a state of a `ps in` whose tab was quiet for FLOW_QUIET_MS). A state for a tab that
 * is not shown is not taken: it is neither drawn nor kept. With no flow tab joined there is one
 * scene, as before, and the first tab to join adopts it. `scene.json` stays the scene shown;
 * the parked ones and which tab is shown are kept in `flow-scenes.json` beside it.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkFixedSite } from '../core/scene-camera.js';
import { applyState, decode, isTopicName, newStore, parseTopic } from '../pscom/state.js';
import {
  asVersion3, backgroundOfAnchor, isFileBackground, DEVICE_TRACE_MIN_GAP_MS, mergeStreamInto, messagesToRecord, recordToMessages, type Device, type Message, type Scene,
} from '../core/stream.js';
import { PsComClient, tokenFileIn, type LoginStatus } from '../core/pscom-client.js';
import { pending, sendAll, unsentDirIn, type SendAllResult, type Sender, type SentCopy } from '../core/unsent.js';
import { isLocalMachine } from '../core/machines.js';
import { createPlayer, realClock, type Clock, type Player } from '../core/player.js';
import type { PluginSettings } from './settings.js';
import { FEED_EARLY, feedSettings } from '../core/frames.js';
import { createHandDrive, handSpecOf, HAND_STEP_MS, type DriveMark, type GotoAnswer } from './hand-drive.js';
export { HAND_STEP_MS, type GotoAnswer };
import { boxOf, modeOf, sizeOf } from '../pscom/collision.js';
import {
  createCollisions, isCollisionMode, isSolidKind, pairsOf, type CollisionEvent, type CollisionMode, type CollisionStatus, type Place, type Size, type SolidKind,
} from './collisions.js';

type Json = Record<string, any>;
type FetchLike = (url: string, init?: any) => Promise<any>;

/** Where a message came from: `hand` is a robot sent or moved by hand in a pane (hand-drive.ts). */
export type From = 'mqtt' | 'record' | 'agent' | 'hand';

export { realClock, type Clock };
export type { CollisionEvent, CollisionMode, CollisionStatus };

/** The record the pane opened: from PS.com (`ref` is `handle/name`) or from a file. */
export type Opened =
  | { ref: string; version: string; latest: string; own: boolean; record: Json }
  | { file: string; record: Json };

export interface Status {
  login: LoginStatus;
  /** `title`: the name the record's person gave it, when it is not the file's name. */
  unsent: { name: string; ref: string; mode: 'new' | 'over'; title?: string }[];
  playing: { source: string; t: number; duration: number } | null;
  agentFrames: boolean;
  /** How many state messages the stream buffer holds: the ones recordNow writes (before its 30/s thinning). */
  recorded: number;
  /** The opened record, without its content; `own` says whether it can be saved over. */
  opened: { ref: string; version: string; own: boolean } | { file: string } | null;
  /** The plugin's site (its settings): 「現地をもとに戻す」 goes back to it. */
  defaultSite: string;
  /** The stream keeps no more (STREAM_MAX): later states move the panes but are not recorded. */
  full: boolean;
  /** What to do on a hit, and the pairs of robots that overlap now (by the topics' outside names). */
  collision: CollisionStatus;
  /** The flow tabs that have a scene (PS nodes deployed on them), in the editor's order, with their labels. */
  flows: { id: string; label: string }[];
  /** The flow tab whose scene is shown; null while no flow tab has joined (one scene, as before the tabs). */
  shown: string | null;
  /**
   * While a `ps frames` node is deployed: how often and how large the panes may send their picture
   * (the fastest and the largest the nodes ask for); null with none. A pane sends only while the
   * person has pressed its button 「この映像をフローに流す」.
   */
  feed: { fps: number; maxSide: number } | null;
  /**
   * What this hub can do that a pane offers only when told (the same page is served by other hubs:
   * psbx's stage says more, a hub before 2026-12-13 says nothing). `compare`: `GET record/opened`
   * gives the opened record, for 「比べる」. `trials`: `GET trials` lists the episodes of the trials
   * run on this computer, and `stream/play` opens one (`{trial, episode}`). `open`: the pane shows its
   * ways to open a record (a file, the datasets; 0.8.0), which `stream/play` plays. `pscom`: the hub
   * reads PS.com's records itself, so the pane offers マイカタログ (`GET records/mine`, one's own),
   * opening one by its name (`stream/play {ref}`) and comparing with one (`GET records/get`).
   */
  can: { open: boolean; compare: boolean; trials: boolean; pscom: boolean };
}

/** One picture of a pane for the `ps frames` nodes: a JPEG, its size, when it came (the hub's clock, ms) and the scene's site. */
export interface FeedFrame { jpeg: Buffer; width: number; height: number; at: number; site: string }

/**
 * The agent's messages, sorted out: those the hub takes, those that are wrong (by index, with the
 * reason), those for another site (by index), and the outside names of states that no device of
 * the scene answers to (taken, but they move nothing a record keeps).
 */
export interface SortedMessages {
  messages: Message[];
  invalid: { index: number; reason: string }[];
  otherSite: { index: number; site: string }[];
  unknownNames: string[];
}

/** What playMessages played: how many and how long [s], and what it left out or could not place. */
export interface AgentPlay {
  count: number;
  duration: number;
  invalid: { index: number; reason: string }[];
  otherSite: { index: number; site: string }[];
  unknownNames: string[];
}

export interface HubOptions {
  userDir: string;
  settings: PluginSettings;
  clock?: Clock;
  /** For PS.com and the catalog (tests give a fake one). */
  fetchImpl?: FetchLike;
  /** Between two login polls (3 s; tests use 0). */
  pollMs?: number;
  /** How many states the stream keeps (STREAM_MAX; tests use a few). */
  streamMax?: number;
}

export interface Hub {
  readonly settings: PluginSettings;
  readonly userDir: string;
  readonly dirs: { root: string; unsent: string; backgrounds: string; exports: string };
  readonly client: PsComClient;
  readonly sender: Sender;
  /** The clock the hub plays by; `ps play` plays by it too. */
  readonly clock: Clock;
  scene(): Scene;
  /** Change some of the scene's fields; kept on disk and sent to the panes. */
  setScene(patch: Partial<Scene>): Scene;
  /**
   * Take another site's messages from now on (the plugin's site when none is given). The stream is
   * emptied: what it holds is of the other site, which this scene no longer takes. The opened
   * record stays open.
   */
  setSite(site?: string): Scene;
  /**
   * One message into the stream; false (and nothing else happens) when it is not one, is older (a played or agent one; an outside at is put on the hub's clock first), or
   * is for another site than the scene's.
   * A `retained` one (the broker's last message, given again on subscribing) moves the panes and
   * the latest states but is not kept in the buffer: it is not something that happened now, and
   * it must not take the place of an opened record's trace.
   */
  push(message: unknown, from: From, opts?: { retained?: boolean }): boolean;
  /**
   * A `ps play` or `ps in` node works on the scene of its flow tab: `z` is the node's `z` (a node in a
   * subflow gives its subflow instance, which is followed up to the flow tab it sits on). The first
   * tab to join adopts the scene there is; a later one starts with an empty scene. `id` is the flow
   * tab (null for a node with no `z`: it works on the scene shown); `leave` when the node closes.
   */
  joinFlow(z: unknown, nodeId: string): { id: string | null; leave(): void };
  /** Show a flow tab's scene (the pane's tab, a `ps play` starting); false when that tab has no scene. */
  showFlow(id: string): boolean;
  /** The flow tab whose scene is shown (null: none has joined). */
  shownFlow(): string | null;
  /** The flows were deployed and started: the tabs' labels are read again, and a shown tab that has no PS node left gives way to one that has. */
  flowsStarted(): void;
  /** The names of the picture files that the scenes (the shown one and the parked ones) have as their background. */
  backgroundsInUse(): string[];
  /**
   * As push, and why: shown (`ok`, with a warning when no robot of the pane answers to the name or
   * a play moves that robot now and writes over it), or not and the reason (another site's, nothing
   * a robot takes, held by a stop). An outside at is never too old: it is put on the hub's clock. `ps out` says it on its status.
   */
  take(message: unknown, from: From, opts?: { retained?: boolean; source?: string; flow?: string | null }): Taken;
  /**
   * One state a `ps play` node plays: as push(message, 'record'), and `held` when its robot is stopped
   * (do not send it on). `source`: the node (its useCollisionMode setting is its robots'). `flow`: the
   * node's flow tab (joinFlow); while another tab is shown the state is not taken (and not held).
   */
  pushPlayed(message: unknown, opts?: { source?: string; flow?: string | null }): { held: boolean };
  /** The latest state of every robot and item, as the panes show them now. */
  latestStates(): Message[];
  /**
   * A `ps play` (`kind: 'play'`) or, up to 0.7, `ps in` (`kind: 'live'`) node's setting for what to do on a hit,
   * for the robots it moves (the last node to move a robot owns it). Without one (a node from 0.5.2)
   * it is the hub's own (collision.json). A pair under two settings takes the stronger. `release`
   * (the node closing) frees the robots its stops hold.
   */
  useCollisionMode(source: string, mode: unknown, kind: 'play' | 'live'): { mode: CollisionMode; release(): void };
  /**
   * A `ps out` node (0.8.0): the robots it brings in from MQTT follow the hub's own setting (the pane's
   * 衝突時), whatever it is now, and a stop of one is freed by its own rules (as a `ps in` of 0.7's).
   * `release` (the node closing) frees the robots it holds and forgets it.
   */
  useLiveSource(source: string): { release(): void };
  /** Free the robots a `ps out` node's stops hold (its `release` message); whether there were any. */
  releaseStopsOf(source: string): boolean;
  /** A `ps account` node's switch: the agent may have the frames while any one deployed has it on. */
  useAgentFrames(id: string, on: boolean): () => void;
  /**
   * A `ps frames` node: while it is deployed the panes are told to offer their picture (status
   * `feed`), and `deliver` is handed each picture a pane sends, no sooner than its `fps` allows.
   * Returns the function that takes it away (the node closing).
   */
  useFeed(id: string, settings: { fps: unknown; maxSide: unknown }, deliver: (frame: FeedFrame) => void): () => void;
  /**
   * A pane's picture (a JPEG already checked): handed to each `ps frames` node whose interval has
   * passed. `wanted` is false with no node deployed; `sent` is how many nodes it was handed to.
   */
  takeFrame(frame: { jpeg: Buffer; width: number; height: number }): { wanted: boolean; sent: number };
  /**
   * A `ps play` node begins a play (or a round of it): the robots a play stopped are free again, and
   * the checks take each robot of `starts` (firstPlaces of its messages) where it first is.
   */
  playStarted(starts?: FirstPlaces, opts?: { flow?: string | null }): void;
  /** A `ps play` node's play ended, was stopped or rewound, or goes round again: the robots a play stopped are free again. */
  playEnded(opts?: { flow?: string | null }): void;
  /** Play a record's state messages to the panes in time (not into the buffer); a play under way stops first. */
  play(record: unknown, opts?: { loop?: boolean; speed?: number; source?: string }): { count: number; duration: number };
  /**
   * The agent's messages, checked one by one as `push` checks them (a state must also move
   * something): what is wrong is answered by index with the reason, another site's are left out,
   * and the rest are played to the panes in time from now, `from: 'agent'`, their `at` taken from
   * the first (smallest) one. A play under way stops first, unless nothing here can be played.
   * The states are kept in the buffer as agent states once (a loop does not keep them again each
   * round), at the times the agent wrote (from the start of the play, whatever the speed). Each
   * play takes the place of the agent's states kept before (the live states and the opened
   * record's stay; a record trace the last attempt had replaced comes back), unless `append`: then
   * its states are kept after the agent's last kept one (a play at speed 10 runs ahead of the clock).
   */
  playMessages(messages: unknown[], opts?: { loop?: boolean; speed?: number; append?: boolean }): AgentPlay;
  /** The agent's messages sorted out as playMessages sorts them, without playing them. */
  sortMessages(messages: unknown[]): SortedMessages;
  stop(): void;
  /** The stream buffer: the opened record's states (on its time), then the live and agent ones. */
  streamBuffer(): Message[];
  /**
   * The live and agent states only (what came in since the opened record was opened): over an
   * opened record these are all a save changes, so every other trace stays exactly as the record has it.
   */
  liveBuffer(): Message[];
  /**
   * The record a save would write now: with no record open, the stream as a new record; over the
   * opened record (as last saved, opened, or emptied by a clear), the record with the traces of the
   * devices the live and agent states move replaced by theirs, every other trace exactly as it has
   * it (re-deriving them would thin a 50/s trace, round its values and drop fields this package does
   * not know). `title` names it; `basedOn` notes the opened PS.com record it came from. `skipped`:
   * the outside names of live and agent states that no device answers to.
   */
  recordNow(opts?: { title?: string; basedOn?: boolean }): { record: Json; skipped: string[] };
  /**
   * What recordNow's record replays at each of `times` [s]: for each time, the
   * latest state of every device, built up as a pane builds it (a mover's joints and place add up),
   * as the snapshot gives them; and how long it is [s] (its longest trace). Each device counts from
   * its own first state, as a saved record keeps it. Null when it has no state of a device.
   */
  statesAt(times: number[]): { states: Message[][]; duration: number } | null;
  /**
   * 「記録を空にする」: empty the stream buffer and forget the latest states (an empty snapshot goes
   * to the panes); the agent's play under way stops. The opened record stays open, but its traces are
   * let go: a save afterwards writes only what plays after this, and 上書き保存 still makes the
   * opened record's next version.
   */
  clearStream(): void;
  status(): Status;
  /** Send the status as it is held (the unsent list and the login as last read). */
  publishStatus(): void;
  /** Read the unsent list and the login again (after a save, a send, a login), then send the status. */
  refreshStatus(): void;
  /** Run one save at a time: while a save or a send of kept copies is under way it is refused with `Busy`. */
  exclusiveSave<T>(fn: () => Promise<T>): Promise<T>;
  /** Open a record: its scene (keeping the background), its states as the stream, and it is the opened record. */
  open(record: Json, opened: Opened): Scene;
  openedRecord(): Opened | null;
  /**
   * A save reached PS.com: the saved record is the opened one (what recordNow merges into). Nothing
   * moves between the buffers: the live and agent states stay, so a recording that runs on, an
   * appended attempt or the rest of a play under way is saved whole by the next 上書き保存; the
   * loaded states follow the saved record. The scene and the latest states stay, so the panes do not move.
   */
  rebase(saved: Opened): void;
  /** Run `fn` one at a time with saves (after a save under way): 「記録を空にする」 is not undone by a save that ends after it. */
  afterSaves<T>(fn: () => T): Promise<T>;
  /** Whether the scene's floor is the opened record's: the corners must then be clicked in its order. */
  floorIsKnown(): boolean;
  setAgentFrames(on: boolean): void;
  /** Send the kept copies (at start, after a login, on 再送信する), after any save under way (one at a time with saves). */
  sendUnsent(): Promise<SendAllResult>;
  /**
   * Kept copies that reached PS.com: one saved over the opened record makes its version the
   * opened one (and the latest), so the next 上書き保存 goes on from it instead of being moved.
   */
  noteSent(sent: SentCopy[] | undefined): void;
  /**
   * Where the record a save would write has robots overlapping, checked every stepS (0.1) seconds, at most 20000 times:
   * a longer record is checked at a wider step, and the answer gives the step used. Null with no states.
   */
  collisionsNow(stepS?: number): { collisions: { a: string; b: string; from: number; to: number }[]; duration: number; stepS: number } | null;
  collisionMode(): CollisionMode;
  /** Set and keep it (userDir/physical-sandbox/collision.json, `{ "mode": … }`); anything that is not a mode throws RangeError. */
  setCollisionMode(mode: unknown): CollisionMode;
  /** How the hub reads a product's bundle.json (index.ts gives actions' reader); sizes are read again at once. */
  useBundles(read: (product: string) => Promise<unknown | null>): void;
  /** Resolves when the sizes of the scene's devices have been read (tests wait on it). */
  sizesReady(): Promise<void>;
  /** Hear every hit and clear the hub makes; returns the function that stops hearing. */
  onEvent(listener: (event: CollisionEvent) => void): () => void;
  /**
   * A pane says robot `name` is in a building or street furniture now (`kind`), or in none (null),
   * as of its state at `at`. Told once however many panes say it; the hub has no shapes of its own,
   * so a building is only checked while a pane shows the background. Under stopRobot or stopAll the
   * robot is stopped (`held`): its next played states go to no pane and no `ps play` output; under
   * stopAll the plays pause. `accepted` is false for a robot the hub does not size, a kind that is
   * not a shape, or a robot nothing checks.
   */
  solidHit(report: { name: unknown; kind: unknown; at: unknown }): { accepted: boolean; held: boolean };
  /** Go on after a stopAll pause (the stopped robots stay stopped); nothing when not paused. */
  resume(): void;
  /** Hear the hub pause and go on (`ps play` nodes pause their own players); returns the function that stops hearing. */
  onPause(listener: (paused: boolean) => void): () => void;
  /**
   * A click on the floor in a pane: drive the device there (ROS x, y), or turn it to face the point
   * when it does not drive (hand-drive.ts). Its states go into the stream `from: 'hand'`, to the
   * panes and to `onHand`. Refused while a record or the agent plays, or a `ps play` node plays.
   */
  goto(deviceId: string, target: [number, number]): Promise<GotoAnswer>;
  /** A device was put somewhere or turned by hand (its scene pose is new): one state from the hand where it now stands; a drive under way stops. */
  handMoved(deviceId: string): void;
  /** Hear every message from the hand (states and `arrived`), as `ps in` sends them on; returns the function that stops hearing. */
  onHand(listener: (message: { topic: string; payload: Json }) => void): () => void;
  /**
   * Hear each state the hub's own play shows (a record opened in the pane, `stream/play`, a `ps out`),
   * as `ps in` sends them on; a held one is not heard. Each is noted so that it coming back through a
   * broker is known as its echo. Returns the function that stops hearing.
   */
  onPlayed(listener: (message: { topic: string; payload: Json }) => void): () => void;
  /**
   * The folders the trials are read from (trials.ts): `<userDir>/physical-sandbox/trials` first,
   * then each deployed `ps trial` node's folder, each once, in the order the nodes told it.
   */
  trialFolders(): string[];
  /** A `ps trial` node's folder (its 出力先): read for trials while the node is deployed; returns the function that takes it away (the node closing). */
  useTrialFolder(id: string, folder: string): () => void;
  /** A `ps play` node of the deployed flows, for its button in the editor (start and stop it); returns the function that takes it away. */
  registerPlay(id: string, play: PlayEntry): () => void;
  /** The `ps play` nodes, in the order they were deployed. */
  plays(): { id: string; label: string; playing: boolean }[];
  /**
   * Start or stop a `ps play` node (`toggle`, its button: go on when the hub is paused on a hit and
   * it plays, stop it when it plays, else start it); false when there is no such node.
   */
  commandPlay(id: string, command: 'start' | 'stop' | 'toggle'): boolean;
  close(): void;
}

/** What became of a message given to the hub (Hub.take). */
export type Taken =
  | { ok: true; warning?: { reason: 'no-device' | 'overridden'; name: string } }
  | { ok: false; reason: 'invalid' | 'other-site' | 'nothing' | 'held'; site?: string; paneSite?: string; name?: string };

/** A `ps play` node as its button in the editor sees it. */
export interface PlayEntry { label(): string; playing(): boolean; command(command: 'start' | 'stop' | 'resume'): void }

export const SCENE_TOPIC = 'ps-pane/scene';
export const STATE_TOPIC = 'ps-pane/state';
export const SNAPSHOT_TOPIC = 'ps-pane/snapshot';
export const STATUS_TOPIC = 'ps-pane/status';
/** Retained: the robots on their way by hand, each with where it goes and the way (hand-drive.ts DriveMark). */
export const DRIVE_TOPIC = 'ps-pane/drive';
/** The snapshot goes out at most this often. */
export const SNAPSHOT_MS = 100;
/** A stream keeps at most this many state messages (about an hour of ten devices at 5/s); later ones still reach the panes. */
export const STREAM_MAX = 200_000;
/**
 * A sender's `at` (ps in, MQTT) is spacing, not a clock: each sender (topic) is put on the hub's clock at
 * its first message, and again when its `at` goes back or drifts from the time it comes by more than this.
 */
export const REBASE_DRIFT_MS = 3000;
/** A played state's echo is known by its topic and `at` for this long, and for at most this many states. */
export const ECHO_MS = 30_000;
export const ECHO_MAX = 50_000;
/** A state of a `ps in` shows its flow tab's scene only when that tab sent no state for this long. */
export const FLOW_QUIET_MS = 5000;

/** A save asked for while another is under way. */
export class Busy extends Error {
  constructor() { super('a save is under way'); }
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPoint = (c: unknown): boolean => isObject(c) && ['x', 'y', 'z'].every((k) => Number.isFinite(c[k]));
const nameTable = (v: unknown): Record<string, string> =>
  isObject(v) ? Object.fromEntries(Object.entries(v).filter(([k, id]) => isTopicName(k) && typeof id === 'string')) : {};
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));
/** A name of a file right in its folder: no path separator, no `..`, no NUL. */
const isFileName = (v: unknown): v is string => typeof v === 'string' && v !== '' && !/[\\/\0]/.test(v) && !v.includes('..');

/** A scene from anything (scene.json, a patch): what is not right is left out or set to its empty value. */
export function normalizeScene(raw: unknown, site: string): Scene {
  const s: Json = isObject(raw) ? raw : {};
  const bg = s.background;
  const floor = s.floor;
  const streamNames = nameTable(s.streamNames);
  // The fixed points' site (no pixels: site-registry.js refuses one that carries any), only with the camera it was decided on
  const camera = isObject(s.camera) && isObject(s.camera.intr) && isObject(s.camera.extr) ? { intr: s.camera.intr, extr: s.camera.extr } : null;
  const fixedSite = camera ? checkFixedSite(s.fixedSite) : null;
  const fromRecord = Array.isArray(s.fromRecord)
    ? (['background', 'floor'] as const).filter((k) => (s.fromRecord as unknown[]).includes(k))
    : [];
  return {
    site: isTopicName(s.site) ? s.site : site,
    siteFrameId: typeof s.siteFrameId === 'string' && s.siteFrameId ? s.siteFrameId : null,
    background: isObject(bg) && ['still', 'video', 'splat', 'usd'].includes(bg.kind) && isFileName(bg.name)
      ? {
        kind: bg.kind, name: bg.name,
        // A 3D background's fingerprint (its .frame.json is matched to it)
        ...((bg.kind === 'splat' || bg.kind === 'usd') && typeof bg.sha256 === 'string' && /^[0-9a-f]{64}$/.test(bg.sha256)
          && Number.isFinite(bg.bytes) && bg.bytes >= 0 ? { sha256: bg.sha256, bytes: bg.bytes } : {}),
      }
      : isObject(bg) && bg.kind === 'geo' ? backgroundOfAnchor(bg)
        : isObject(bg) && bg.kind === 'camera' ? { kind: 'camera' } : null,
    camera,
    floor: isObject(floor) && Array.isArray(floor.corners) && floor.corners.length === 4 && floor.corners.every(isPoint)
      && Array.isArray(floor.edgesM) && floor.edgesM.length === 2 && floor.edgesM.every((e: unknown) => Number.isFinite(e) && (e as number) > 0)
      ? { corners: floor.corners.map(({ x, y, z }: Json) => ({ x, y, z })), edgesM: [floor.edgesM[0], floor.edgesM[1]] }
      : null,
    devices: Array.isArray(s.devices) ? s.devices.filter((d: unknown) => isObject(d) && isTopicName(d.id)) as Device[] : [],
    names: nameTable(s.names),
    ...(Object.keys(streamNames).length ? { streamNames } : {}),
    ...(fromRecord.length ? { fromRecord } : {}),
    ...(fixedSite ? { fixedSite } : {}),
  };
}

/**
 * One message as the hub takes it, or why not (in English, for the agent): `ps/<site>/<id>/<kind>`
 * with site and id topic names, and a payload (an object, or JSON text) with a finite `at`. The
 * payload is copied as plain JSON.
 */
export function checkMessage(raw: unknown): { message: Message } | { problem: string } {
  if (!isObject(raw) || typeof raw.topic !== 'string') return { problem: 'not an object with a topic (a string)' };
  const topic = parseTopic(raw.topic);
  if (!topic || !isTopicName(topic.site) || !isTopicName(topic.id)) {
    return { problem: 'the topic is not ps/<site>/<id>/<kind> (kind state, command or event; site and id without / + #)' };
  }
  let payload: unknown = raw.payload;
  if (typeof payload === 'string') payload = decode(payload);
  else if (Buffer.isBuffer(payload)) payload = decode(payload.toString('utf8'));
  if (!isObject(payload)) return { problem: 'the payload is not an object (or the JSON text of one)' };
  if (!Number.isFinite(payload.at)) return { problem: 'payload.at is not a finite number (milliseconds)' };
  try {
    payload = plain(payload);
  } catch {
    return { problem: 'the payload is not plain JSON' }; // a BigInt, a cycle
  }
  return { message: { topic: raw.topic, payload: payload as Message['payload'], at: (payload as Json).at } };
}

/** Where each robot a play moves is first in it, by name: the position and yaw of its first state that has a position. */
export type FirstPlaces = Record<string, { position: number[]; yaw?: number }>;

/** The FirstPlaces of a play's messages (in time order). */
export function firstPlaces(messages: { topic: string; payload: unknown }[]): FirstPlaces {
  const out: FirstPlaces = {};
  for (const m of messages) {
    const topic = parseTopic(m.topic);
    if (topic?.kind !== 'state' || topic.id in out) continue;
    const p = m.payload as Record<string, unknown> | null;
    const position = p?.position;
    if (!Array.isArray(position) || position.length !== 3 || !position.every((n) => typeof n === 'number' && Number.isFinite(n))) continue;
    out[topic.id] = typeof p!.yaw === 'number' ? { position: position as number[], yaw: p!.yaw } : { position: position as number[] };
  }
  return out;
}

/** One message as the hub takes it, or null (see checkMessage). */
export function validMessage(raw: unknown): Message | null {
  const checked = checkMessage(raw);
  return 'message' in checked ? checked.message : null;
}

export function createHub(RED: any, opts: HubOptions): Hub {
  const { userDir, settings } = opts;
  const clock = opts.clock ?? realClock;
  const streamMax = opts.streamMax ?? STREAM_MAX;
  const root = join(userDir, 'physical-sandbox');
  const dirs = { root, unsent: unsentDirIn(userDir), backgrounds: join(root, 'backgrounds'), exports: join(root, 'exports') };
  const sceneFile = join(root, 'scene.json');
  const client = new PsComClient({
    base: settings.catalogBase,
    tokenFile: tokenFileIn(userDir),
    fetchImpl: opts.fetchImpl,
    pollMs: opts.pollMs,
    isLocalMachine: (name) => isLocalMachine(name, settings.localMachineDirs),
  });
  const sender: Sender = client.saveRecord.bind(client);

  const publish = (topic: string, data: unknown, retain: boolean): void => {
    try {
      RED.comms.publish(topic, plain(data), retain);
    } catch (e) {
      RED.log?.warn?.(`physical-sandbox: ${topic}: ${(e as Error)?.message ?? e}`);
    }
  };

  // ---- the scene ----

  let scene = restoreScene();

  function restoreScene(): Scene {
    let raw: unknown = null;
    try { raw = JSON.parse(readFileSync(sceneFile, 'utf8')); } catch { /* none yet, or not readable */ }
    return sceneFromDisk(raw);
  }

  /** A scene as it was kept (scene.json, flow-scenes.json). */
  function sceneFromDisk(raw: unknown): Scene {
    const restored = normalizeScene(raw, settings.site);
    // The picture is the person's file: when it is gone, so is the background
    // (a public background is no file: it stays)
    const bg = restored.background;
    if (isFileBackground(bg) && !existsSync(join(dirs.backgrounds, bg.name))) restored.background = null;
    return restored;
  }

  function keepScene(): void {
    mkdirSync(root, { recursive: true });
    const tmp = `${sceneFile}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(scene, null, 1) + '\n');
      renameSync(tmp, sceneFile);
    } catch (e) {
      rmSync(tmp, { force: true });
      RED.log?.warn?.(`physical-sandbox: scene.json: ${(e as Error)?.message ?? e}`);
    }
  }

  function replaceScene(next: unknown): Scene {
    const was = scene.site;
    const normalized = normalizeScene(next, settings.site);
    // Another site (setSite, a record opened, setScene): the stops and the pairs end on the site they were on
    if (normalized.site !== was) {
      collisions.release(was, clock.now());
      collisions.reset(was, clock.now());
    }
    scene = normalized;
    keepScene();
    // A robot on its way by hand that is gone (removed, renamed) stops
    handDrive.stopGone((name) => deviceIdOf(name) !== undefined);
    publish(SCENE_TOPIC, scene, true);
    // Other robots, or robots elsewhere: the pairs are counted again, and the sizes read again
    syncCollisions(clock.now());
    readSizes();
    // The pause ends with the stops, once the scene is the new one: what a play goes on with is of
    // the old site and is no longer taken
    if (normalized.site !== was) endPause();
    return plain(scene);
  }

  // ---- the stream and the latest states ----

  const store = newStore();
  /** Why the last message was or was not taken (accept sets it; take answers it). */
  let why: Taken = { ok: true };
  /** The state topics a `ps play` node has played since its play began (a state from MQTT for one is written over). */
  const nodeTopics = new Set<string>();

  // ---- robots sent by hand ----

  /** The `ps trial` nodes deployed and their folders (hub.useTrialFolder). */
  const trialFoldersBy = new Map<string, string>();
  /** The `ps play` nodes deployed (hub.registerPlay). */
  const playsById = new Map<string, PlayEntry>();
  const handListeners = new Set<(message: { topic: string; payload: Json }) => void>();
  /** The listeners of the hub's own play (onPlayed). */
  const playedListeners = new Set<(message: { topic: string; payload: Json }) => void>();
  /** The flow tabs a `ps play` node is playing on (between playStarted and playEnded; '' for a node with no tab). */
  const playingFlows = new Set<string>();
  /** A `ps play` node plays into the scene shown: nothing is driven by hand. */
  const nodePlaying = (): boolean => playingFlows.has('') || (shown !== null && playingFlows.has(shown));

  /** The outside name a device's states go under: its name in `names`, else in `streamNames`, else its id when that names it. */
  function nameOfDevice(id: string): string | null {
    for (const table of [scene.names, scene.streamNames ?? {}]) {
      const name = Object.keys(table).find((k) => table[k] === id);
      if (name !== undefined) return name;
    }
    return null;
  }

  function sayFromHand(message: { topic: string; payload: Json }): void {
    if (accept(message, 'hand', {}, true) === false) return;
    for (const listener of handListeners) {
      try { listener({ topic: message.topic, payload: { ...message.payload } }); } catch { /* a listener's fault stays its own */ }
    }
  }

  const handDrive = createHandDrive({
    clock,
    say: sayFromHand,
    stateTopic: (name) => (deviceIdOf(name) === undefined ? null : `ps/${scene.site}/${name}/state`),
    onMarks: (marks: Record<string, DriveMark>) => publish(DRIVE_TOPIC, marks, true),
  });

  async function goto(deviceId: string, target: [number, number]): Promise<GotoAnswer> {
    const device = scene.devices.find((d) => d.id === deviceId);
    const name = nameOfDevice(deviceId);
    if (!device || name === null) return { problem: 'no-device' };
    if (device.type === 'item') return { problem: 'item' };
    if (run || nodePlaying()) return { problem: 'playing' };
    let bundle: unknown = null;
    if (readBundle && typeof device.product === 'string') {
      try { bundle = await readBundle(device.product); } catch { bundle = null; }
    }
    // The scene may have moved on while the bundle was read
    if (!scene.devices.some((d) => d.id === deviceId) || nameOfDevice(deviceId) !== name) return { problem: 'no-device' };
    if (run || nodePlaying()) return { problem: 'playing' };
    const from = placeOf(name, device);
    if (!from) return { problem: 'no-place' };
    return handDrive.go(name, from, target, handSpecOf(bundle));
  }

  function handMoved(deviceId: string): void {
    const device = scene.devices.find((d) => d.id === deviceId);
    const name = nameOfDevice(deviceId);
    if (!device || name === null || device.type === 'item') return;
    handDrive.stop(name);
    const xyz = device.pose?.xyz;
    if (!Array.isArray(xyz) || xyz.length !== 3 || !xyz.every(Number.isFinite)) return;
    handDrive.sayPose(name, clock.now(), xyz, placedYawOf(device));
  }
  /** The opened record's states, on the record's time; and the live and agent ones, on their own. */
  let loaded: Message[] = [];
  let live: Message[] = [];
  /** The devices (by deviceKey) that `loaded` has states of. */
  let loadedKeys = new Set<string>();
  /** All the opened record's states as it was opened, the agent's kept states, and the devices whose loaded states an agent state dropped. */
  let loadedAll: Message[] = [];
  let agentKept = new WeakSet<Message>();
  let droppedByAgent = new Set<string>();
  /** The record a save goes over: the opened one, the saved one after a save, with no traces after a clear. */
  let base: Json | null = null;
  const recordedCount = () => loaded.length + live.length;
  let tickTimer: unknown = null;
  let lastTick = -Infinity;
  let recordedShown = 0;

  /** Whether a state for this topic is an item's (the device the name stands for, else what the message says). */
  function deviceIdOf(id: string): string | undefined {
    return (Object.hasOwn(scene.names, id) ? scene.names[id] : undefined)
      ?? (scene.streamNames && Object.hasOwn(scene.streamNames, id) ? scene.streamNames[id] : undefined);
  }

  function isItemTopic(id: string, payload: Json): boolean {
    const deviceId = deviceIdOf(id);
    const device = deviceId === undefined ? undefined : scene.devices.find((d) => d.id === deviceId);
    return device ? device.type === 'item' : payload.type === 'item';
  }

  /** Which device a state message is of: the device its outside name stands for, else the topic itself. */
  function deviceKey(topic: string): string {
    const parsed = parseTopic(topic);
    const id = parsed ? deviceIdOf(parsed.id) : undefined;
    return id !== undefined ? `device:${id}` : `topic:${topic}`;
  }

  function snapshot(of: Map<string, Json> = store): Message[] {
    return [...of.entries()].map(([topic, held]: [string, Json]) => {
      const payload = 'xyz' in held ? { ...held, type: 'item' } : { ...held };
      return { topic, payload: payload as Message['payload'], at: held.at };
    });
  }

  function tick(): void {
    lastTick = clock.now();
    publish(SNAPSHOT_TOPIC, snapshot(), true);
    if (recordedShown !== recordedCount()) publishStatus();
  }

  /** The snapshot at once when the last one is 100 ms old, else once when it is. */
  function scheduleTick(): void {
    if (tickTimer !== null) return;
    const wait = lastTick + SNAPSHOT_MS - clock.now();
    if (wait <= 0) { tick(); return; }
    tickTimer = clock.setTimeout(() => { tickTimer = null; tick(); }, wait);
  }

  /** A message from outside (`ps in`, `ps play`, the agent). */
  function push(raw: unknown, from: From, opts: { retained?: boolean; source?: string } = {}): boolean {
    return accept(raw, from, opts, true) !== false;
  }

  function pushPlayed(raw: unknown, opts: { source?: string; flow?: string | null } = {}): { held: boolean } {
    if (!flowTakes(opts.flow, raw, 'record', false)) return { held: false };
    return { held: accept(raw, 'record', opts, true) === 'held' };
  }

  /**
   * One message into the stream. `fromOutside`: a played state is noted for its echo only when it
   * came from outside (`ps play`, whose output may go to a broker); the pane's own playback never
   * leaves the hub. `keep: false`: a state that moves the panes but is kept already (an agent loop's
   * later rounds); `keepAt`: kept at this time instead of the one it was played at (the agent's own).
   * 'held': a played state of a stopped robot, which nothing takes.
   */
  function accept(raw: unknown, from: From, opts: { retained?: boolean; keep?: boolean; keepAt?: number; source?: string }, fromOutside: boolean): boolean | 'held' {
    let message = validMessage(raw);
    if (!message) { why = { ok: false, reason: 'invalid' }; return false; }
    const topic = parseTopic(message.topic)!;
    if (topic.site !== scene.site) { why = { ok: false, reason: 'other-site', site: topic.site, paneSite: scene.site }; return false; }
    // A message from outside: its echo is known by the at it came with; then its at is put on the hub's clock
    const echo = from === 'mqtt' && isEcho(message);
    if (from === 'mqtt') message = onHubClock(message);
    if (topic.kind === 'state') {
      const type = isItemTopic(topic.id, message.payload) ? 'item' : 'mover';
      // The node that moves a robot owns it: its setting is the robot's (the hand moves none)
      if (from !== 'hand' && type !== 'item') owners.set(topic.id, opts.source ?? HUB);
      // A state that is not one is refused as ever, also for a stopped robot; a played one, or one a
      // ps in brings, may then be held (MQTT's without a ps in never are)
      const holdable = from !== 'hand' && (from !== 'mqtt' || (opts.source !== undefined && liveSources.has(opts.source)));
      if (holdable && type !== 'item' && stopping() && applyState(newStore(), { id: message.topic, type }, message.payload)
        && heldByStop(topic.id, message)) {
        // The motion is the agent's whole motion: a held state is kept as a free one is, only the panes miss it
        keepFresh(message, from, opts, echo);
        why = { ok: false, reason: 'held', name: topic.id };
        return 'held';
      }
      if ((from === 'record' || from === 'hand') && fromOutside) notePlayed(message);
      // A place from outside takes a robot on its way by hand over: the hand lets go
      if ((from === 'mqtt' || from === 'record' || from === 'agent') && (Array.isArray(message.payload.position) || typeof message.payload.yaw === 'number')) handDrive.stop(topic.id);
      if (!applyState(store, { id: message.topic, type }, message.payload)) {
        why = { ok: false, reason: 'nothing', name: topic.id };
        return false;
      }
      if (from === 'record' && fromOutside) nodeTopics.add(message.topic);
      keepFresh(message, from, opts, echo);
      if (type !== 'item') collisionsAfterState(topic.id, message.at);
    }
    publish(STATE_TOPIC, { ...message, from }, false);
    if (topic.kind === 'state') scheduleTick();
    why = { ok: true };
    if (topic.kind === 'state' && deviceIdOf(topic.id) === undefined) why = { ok: true, warning: { reason: 'no-device', name: topic.id } };
    else if (topic.kind === 'state' && from === 'mqtt' && (run?.topics.has(message.topic) || nodeTopics.has(message.topic))) {
      why = { ok: true, warning: { reason: 'overridden', name: topic.id } };
    }
    return true;
  }

  /** Each outside sender's offset onto the hub's clock, and the at it last sent (by topic). */
  const senders = new Map<string, { offset: number; lastAt: number }>();

  /**
   * An outside message on the hub's clock: its at plus its sender's offset (taken at the sender's first
   * message, and again when its at goes back or drifts more than REBASE_DRIFT_MS from now), never
   * before the robot's last state, so that the last one to come is the one shown.
   */
  function onHubClock(message: Message): Message {
    const now = clock.now();
    let sender = senders.get(message.topic);
    if (!sender || message.at < sender.lastAt || Math.abs(message.at + sender.offset - now) > REBASE_DRIFT_MS) {
      sender = { offset: now - message.at, lastAt: message.at };
      senders.set(message.topic, sender);
    }
    sender.lastAt = message.at;
    const last = (store as Map<string, Json>).get(message.topic)?.at;
    const at = Math.max(Math.round(message.at + sender.offset), typeof last === 'number' ? last : -Infinity);
    return { ...message, at, payload: { ...message.payload, at } };
  }

  function take(raw: unknown, from: From, opts: { retained?: boolean; source?: string; flow?: string | null } = {}): Taken {
    why = { ok: true };
    // Another flow tab's scene is shown: the state is the node's to send on, not the pane's
    if (!flowTakes(opts.flow, raw, from, opts.retained === true)) return why;
    accept(raw, from, opts, true);
    return why;
  }

  /** Keeps a live or agent state (never a record's, a retained one, one an agent loop kept already, or an echo). */
  function keepFresh(message: Message, from: From, opts: { retained?: boolean; keep?: boolean; keepAt?: number }, echo: boolean): void {
    if (from === 'record' || opts.retained === true || opts.keep === false || echo) return;
    const at = opts.keepAt;
    keep(at === undefined ? message : { ...message, payload: { ...message.payload, at }, at }, from);
  }

  /** The states played lately (`topic` and `at`) and until when an echo of each is known, oldest first. */
  const played = new Map<string, number>();
  const playedKey = (m: Message) => `${m.topic}\n${m.at}`;

  function notePlayed(m: Message): void {
    const now = clock.now();
    for (const [key, until] of played) {
      if (until > now) break;
      played.delete(key);
    }
    const key = playedKey(m);
    played.delete(key);
    played.set(key, now + ECHO_MS);
    if (played.size > ECHO_MAX) played.delete(played.keys().next().value!);
  }

  function isEcho(m: Message): boolean {
    const until = played.get(playedKey(m));
    return until !== undefined && until > clock.now();
  }

  /** A live or agent state into the buffer: the first one of a device drops that device's loaded states. */
  function keep(message: Message, from: From): void {
    if (loadedKeys.size) {
      const key = deviceKey(message.topic);
      if (loadedKeys.delete(key)) {
        loaded = loaded.filter((m) => deviceKey(m.topic) !== key);
        if (from === 'agent') droppedByAgent.add(key);
      }
    }
    if (live.length < streamMax) {
      live.push(message);
      if (from === 'agent') agentKept.add(message);
    }
  }

  /**
   * The agent's kept states out of the buffer (before its next attempt): a device whose loaded
   * states an agent state dropped, and that nothing live moves now, gets them back.
   */
  function dropAgentStates(): void {
    live = live.filter((m) => !agentKept.has(m));
    if (!droppedByAgent.size) return;
    const moved = new Set(live.map((m) => deviceKey(m.topic)));
    for (const key of droppedByAgent) {
      if (moved.has(key)) continue;
      loadedKeys.add(key);
      droppedByAgent.delete(key);
    }
    loaded = loadedAll.filter((m) => loadedKeys.has(deviceKey(m.topic)));
  }

  function recordNow(o: { title?: string; basedOn?: boolean } = {}): { record: Json; skipped: string[] } {
    if (!opened || !base) return messagesToRecord(scene, [...loaded, ...live], { title: o.title });
    const record = mergeStreamInto(base, scene, live);
    if (o.title) record.name = o.title;
    if (o.basedOn && 'ref' in opened) record.basedOn = `${opened.ref}:${opened.version}`;
    return { record, skipped: messagesToRecord(scene, live).skipped };
  }

  function statesAt(times: number[]): { states: Message[][]; duration: number } | null {
    // The save's own timeline: the record a save would write, then its states (time order, from 0)
    const all = recordToMessages(recordNow().record, { site: scene.site }).messages;
    if (!all.length) return null;
    const states: Message[][] = new Array(times.length);
    const at = newStore();
    let next = 0;
    for (const { t, i } of times.map((t, i) => ({ t, i })).sort((a, b) => a.t - b.t)) {
      const until = Math.round(t * 1000);
      for (; next < all.length && all[next].at <= until; next += 1) {
        const m = all[next];
        applyState(at, { id: m.topic, type: isItemTopic(parseTopic(m.topic)!.id, m.payload) ? 'item' : 'mover' }, m.payload);
      }
      states[i] = snapshot(at);
    }
    return { states, duration: all[all.length - 1].at / 1000 };
  }

  /** An empty buffer and no latest states (an empty snapshot goes to the panes); the opened record's traces go too. */
  function emptyStream(): void {
    if (base) base = { ...asVersion3(base), traces: [] };
    loaded = [];
    loadedAll = [];
    live = [];
    loadedKeys = new Set();
    agentKept = new WeakSet();
    droppedByAgent = new Set();
    store.clear();
  }

  function clearStream(): void {
    if (run?.source === 'agent') stopRun();
    releaseStops();
    emptyStream();
    resetCollisions();
    tick();
    publishStatus();
  }

  // ---- playing a record ----

  /** The play under way, and the state topics it plays (a state from MQTT for one is written over). */
  let run: { player: Player; source: string; topics: Set<string> } | null = null;
  const topicsOf = (messages: { topic: string }[]) => new Set(messages.filter((m) => m.topic.endsWith('/state')).map((m) => m.topic));

  function play(record: unknown, o: { loop?: boolean; speed?: number; source?: string } = {}): { count: number; duration: number } {
    stopRun();
    const { messages } = recordToMessages(isObject(record) ? record : {}, { site: scene.site });
    const player = createPlayer({
      messages,
      clock,
      speed: o.speed,
      loop: o.loop === true,
      onMessage: (m) => { if (accept(m, 'record', {}, false) === true) sayPlayed(m); },
      onRound: () => { releaseStops(firstPlaces(messages)); publishStatus(); },
      onEnd: () => {
        if (run?.player !== player) return;
        run = null;
        releaseStops();
        publishStatus();
      },
    });
    if (messages.length) run = { player, source: o.source ?? 'record', topics: topicsOf(messages) };
    releaseStops(firstPlaces(messages));
    publishStatus();
    player.start();
    return { count: player.count, duration: player.duration };
  }

  /** A state the hub's own play showed, to `onPlayed` (noted for its echo when anyone hears it). */
  function sayPlayed(raw: { topic: string; payload: Json }): void {
    if (!playedListeners.size) return;
    const message = validMessage(raw);
    if (message) notePlayed(message);
    for (const listener of playedListeners) {
      try { listener({ topic: raw.topic, payload: { ...raw.payload } }); } catch { /* a listener's fault stays its own */ }
    }
  }

  function stopRun(): boolean {
    // A play, another record or another site: the robots on their way by hand stop where they are
    handDrive.stopAll();
    if (!run) return false;
    run.player.stop();
    run = null;
    return true;
  }

  function stop(): void {
    const stopped = stopRun();
    if (releaseStops() || stopped) publishStatus();
  }

  // ---- playing the agent's messages ----

  /** A state that moves nothing (a mover with neither joints nor a position, an item with no parent or xyz). */
  function stateProblem(message: Message): string | null {
    const topic = parseTopic(message.topic)!;
    if (topic.kind !== 'state') return null;
    const type = isItemTopic(topic.id, message.payload) ? 'item' : 'mover';
    if (applyState(newStore(), { id: message.topic, type }, message.payload)) return null;
    return type === 'item'
      ? 'an item\'s state needs parent (a string) and xyz ([x, y, z])'
      : 'a state needs joints ({name: number}) or position ([x, y, z]), with yaw a number if given';
  }

  function sortMessages(raw: unknown[]): SortedMessages {
    const sorted: SortedMessages = { messages: [], invalid: [], otherSite: [], unknownNames: [] };
    (Array.isArray(raw) ? raw : []).forEach((one, index) => {
      const checked = checkMessage(one);
      if ('problem' in checked) { sorted.invalid.push({ index, reason: checked.problem }); return; }
      const { site, id, kind } = parseTopic(checked.message.topic)!;
      if (site !== scene.site) { sorted.otherSite.push({ index, site }); return; }
      const problem = stateProblem(checked.message);
      if (problem) { sorted.invalid.push({ index, reason: problem }); return; }
      const deviceId = deviceIdOf(id);
      const known = deviceId !== undefined && scene.devices.some((d) => d.id === deviceId);
      if (kind === 'state' && !known && !sorted.unknownNames.includes(id)) sorted.unknownNames.push(id);
      sorted.messages.push(checked.message);
    });
    return sorted;
  }

  function playMessages(raw: unknown[], o: { loop?: boolean; speed?: number; append?: boolean } = {}): AgentPlay {
    const { messages: taken, invalid, otherSite, unknownNames } = sortMessages(raw);
    if (!taken.length) return { count: 0, duration: 0, invalid, otherSite, unknownNames };
    // On the stream's own time from 0, in time order (stable: the agent's order at the same time)
    taken.sort((a, b) => a.at - b.at);
    const first = taken[0].at;
    const messages = taken.map((m) => ({ topic: m.topic, payload: { ...m.payload, at: m.at - first }, at: m.at - first }));
    stopRun();
    if (o.append !== true) dropAgentStates();
    let round = 0;
    // Kept at the times the agent wrote from the start of the play, not at the ones a speed made;
    // an appended attempt after the last kept one (one 30/s gap on), so the two never overlap
    let start = clock.now();
    if (o.append === true) {
      const last = live.reduce((m, s) => (agentKept.has(s) && s.at > m ? s.at : m), -Infinity);
      if (last > -Infinity) start = Math.max(start, last + Math.ceil(DEVICE_TRACE_MIN_GAP_MS));
    }
    const player = createPlayer({
      messages,
      clock,
      speed: o.speed,
      loop: o.loop === true,
      onMessage: (m, sent) => { accept(m, 'agent', { keep: round === 0, keepAt: start + messages[sent - 1].at }, false); },
      onRound: () => { round += 1; releaseStops(firstPlaces(messages)); publishStatus(); },
      onEnd: () => {
        if (run?.player !== player) return;
        run = null;
        releaseStops();
        publishStatus();
      },
    });
    run = { player, source: 'agent', topics: topicsOf(messages) };
    releaseStops(firstPlaces(messages));
    publishStatus();
    player.start();
    return { count: player.count, duration: player.duration, invalid, otherSite, unknownNames };
  }

  // ---- collisions ----

  const collisionFile = join(root, 'collision.json');
  let collisionMode: CollisionMode = readCollisionMode();
  /** Robots that can hit and whose size is known, by outside name, as of the last sync. */
  let sized = new Map<string, Device>();
  /** The sizes read, by product (only the readable ones). */
  let productSizes = new Map<string, Size>();
  let readBundle: ((product: string) => Promise<unknown | null>) | null = null;
  let sizesRead: Promise<void> = Promise.resolve();
  let sizesRun = 0;
  let closed = false;

  function readCollisionMode(): CollisionMode {
    try { return modeOf(JSON.parse(readFileSync(collisionFile, 'utf8'))?.mode); } catch { return modeOf(undefined); }
  }

  function deviceOfName(name: string): Device | undefined {
    const id = deviceIdOf(name);
    return id === undefined ? undefined : scene.devices.find((d) => d.id === id);
  }

  /**
   * The robots that can hit, by outside name: bound to a device of the scene that is not an item,
   * has a product and stands on the site. A robot riding another is left out (as on PS.com): its
   * placed pose is on its host, not on the site.
   */
  function hitters(): Map<string, Device> {
    const out = new Map<string, Device>();
    for (const name of new Set([...Object.keys(scene.names), ...Object.keys(scene.streamNames ?? {})])) {
      const device = deviceOfName(name);
      const rides = typeof device?.parent === 'string' && device.parent !== 'site';
      if (device && device.type !== 'item' && typeof device.product === 'string' && !rides) out.set(name, device);
    }
    return out;
  }

  /** Two names of the same device, or of a device and the one it stands on, never hit each other. */
  function related(a: string, b: string): boolean {
    const da = deviceOfName(a);
    const db = deviceOfName(b);
    return !!da && !!db && (da.id === db.id || da.parent === db.id || db.parent === da.id);
  }

  // ---- each node's setting for its robots (0.5.3) ----

  /** The owner of robots the hub plays itself, the agent moves, or that came with no node: the hub's own setting. */
  const HUB = '';
  /** The setting of each ps play and ps in node deployed, by node id. */
  const nodeModes = new Map<string, CollisionMode>();
  /** The ps in nodes (their robots come from MQTT: a stop of one is freed by its own rules). */
  const liveSources = new Set<string>();
  /** Which node last moved each robot, by outside name. */
  const owners = new Map<string, string>();
  const RANK: Record<CollisionMode, number> = { off: 0, notify: 1, stopRobot: 2, stopAll: 3 };
  /** A robot's setting: its owner's; one nothing has moved yet only stands there (調べない: the other's decides). */
  function robotMode(name: string): CollisionMode {
    const owner = owners.get(name);
    if (owner === undefined) return 'off';
    if (owner === HUB) return collisionMode;
    // A ps out's robots follow the hub's own setting (it has none of its own)
    return nodeModes.get(owner) ?? (liveSources.has(owner) ? collisionMode : 'off');
  }
  /** A pair under two settings takes the stronger (neither moved yet: the hub's own, as before 0.5.3). */
  function pairMode(a: string, b: string): CollisionMode {
    if (!owners.has(a) && !owners.has(b)) return collisionMode;
    const x = robotMode(a);
    const y = robotMode(b);
    return RANK[x] >= RANK[y] ? x : y;
  }
  /** Whether anything checks: the hub's own setting or a node's is not 調べない. */
  function checking(): boolean {
    return collisionMode !== 'off' || [...nodeModes.values()].some((m) => m !== 'off');
  }

  const collisions = createCollisions({
    related: (a, b) => related(a, b) || pairMode(a, b) === 'off',
    stopsOn: (a, b) => RANK[pairMode(a, b)] >= RANK.stopRobot,
  });

  /** Where a robot is: its latest state's position, else where it was placed. */
  function placeOf(name: string, device: Device): Place | null {
    return placeFrom(device, (store as Map<string, Json>).get(`ps/${scene.site}/${name}/state`));
  }

  /** The yaw a robot was placed with (0 when it has none). */
  function placedYawOf(device: Device): number {
    const yaw = device.pose?.rpy?.[2];
    return typeof yaw === 'number' && Number.isFinite(yaw) ? yaw : 0;
  }

  /** Where a robot is given the state it holds (none: where it was placed). */
  function placeFrom(device: Device, held: Json | undefined): Place | null {
    const placedYaw = placedYawOf(device);
    if (held && Array.isArray(held.position)) {
      // A state with no yaw keeps the yaw the robot was placed with, as the pane shows it
      return { position: held.position, yaw: typeof held.yaw === 'number' && Number.isFinite(held.yaw) ? held.yaw : placedYaw };
    }
    const xyz = device.pose?.xyz;
    if (Array.isArray(xyz) && xyz.length === 3 && xyz.every(Number.isFinite)) return { position: xyz, yaw: placedYaw };
    return null;
  }

  /** The robots that are checked: those of `hitters` whose size is known, with their sizes. */
  function checkedRobots(): { devices: Map<string, Device>; sizes: Map<string, Size> } {
    const devices = new Map<string, Device>();
    const sizes = new Map<string, Size>();
    for (const [name, device] of hitters()) {
      const size = productSizes.get(device.product as string);
      if (!size) continue;
      devices.set(name, device);
      sizes.set(name, size);
    }
    return { devices, sizes };
  }

  /** Every robot's size and place given again, and the pairs checked. */
  function syncCollisions(at: number): void {
    if (!checking()) return;
    const { devices, sizes } = checkedRobots();
    sized = devices;
    const freed = collisions.setSizes(sizes, scene.site, at);
    for (const [name, device] of sized) collisions.place(name, placeOf(name, device));
    if (collisions.check(scene.site, at).length || freed.length) publishStatus();
  }

  const MAX_CHECKS = 20000;

  function collisionsNow(stepS = 0.1): { collisions: { a: string; b: string; from: number; to: number }[]; duration: number; stepS: number } | null {
    const first = statesAt([0]);
    if (!first) return null;
    const { duration } = first;
    // At most MAX_CHECKS times, however long the record or small the step: the step widens instead
    const step = Math.max(stepS > 0 && Number.isFinite(stepS) ? stepS : 0.1, duration / (MAX_CHECKS - 1));
    const times: number[] = [];
    for (let k = 0; k * step <= duration + 1e-9; k += 1) times.push(Math.round(k * step * 1e6) / 1e6);
    const at = statesAt(times);
    if (!at) return null;
    const { devices, sizes } = checkedRobots();
    const open = new Map<string, { a: string; b: string; from: number; to: number }>();
    const collisions: { a: string; b: string; from: number; to: number }[] = [];
    times.forEach((t, i) => {
      const held = new Map<string, Json>();
      for (const m of at.states[i]) {
        const parsed = parseTopic(m.topic);
        if (parsed && sizes.has(parsed.id) && m.topic === `ps/${scene.site}/${parsed.id}/state`) held.set(parsed.id, m.payload as Json);
      }
      const boxes = new Map<string, ReturnType<typeof boxOf>>();
      for (const [name, size] of sizes) {
        const place = placeFrom(devices.get(name)!, held.get(name));
        if (place) boxes.set(name, boxOf(size, place));
      }
      const now = new Set<string>();
      for (const [x, y] of pairsOf(boxes, related)) {
        const [a, b] = x < y ? [x, y] : [y, x];
        const key = `${a}\u0000${b}`;
        now.add(key);
        const was = open.get(key);
        if (was) was.to = t;
        else {
          const entry = { a, b, from: t, to: t };
          open.set(key, entry);
          collisions.push(entry);
        }
      }
      for (const key of [...open.keys()]) if (!now.has(key)) open.delete(key);
    });
    collisions.sort((p, q) => p.from - q.from || (p.a < q.a ? -1 : p.a > q.a ? 1 : 0) || (p.b < q.b ? -1 : p.b > q.b ? 1 : 0));
    return { collisions, duration, stepS: step };
  }

  /** A robot's state came in: its place is checked against the others. */
  function collisionsAfterState(name: string, at: number): void {
    if (!checking()) return;
    const device = sized.get(name);
    if (!device) return;
    collisions.place(name, placeOf(name, device));
    if (collisions.check(scene.site, at).length) publishStatus();
  }

  /**
   * Whether a played state of robot `name` is held (stopRobot, stopAll): its robot is stopped, or
   * would go into another one. Where it would go: the state's position and yaw, else where it is.
   */
  /** Whether played states may be held (stopRobot, stopAll). */
  function stopping(): boolean {
    return RANK[collisionMode] >= RANK.stopRobot || [...nodeModes.values()].some((m) => RANK[m] >= RANK.stopRobot);
  }

  /** Whether a robot's stop is freed by its own rules (one a ps in brings from MQTT), not by the plays. */
  const isLive = (name: string) => liveSources.has(owners.get(name) ?? HUB);

  function solidHit(report: { name: unknown; kind: unknown; at: unknown }): { accepted: boolean; held: boolean } {
    const { name, kind, at } = report;
    if (typeof name !== 'string' || !sized.has(name)) return { accepted: false, held: false };
    if (kind !== null && !isSolidKind(kind)) return { accepted: false, held: false };
    const mode = pairMode(name, name);
    if (mode === 'off') return { accepted: false, held: false };
    const when = typeof at === 'number' && Number.isFinite(at) ? at : clock.now();
    const stops = RANK[mode] >= RANK.stopRobot;
    const { changed, first } = collisions.solid(scene.site, name, kind as SolidKind | null, when, stops);
    if (first && mode === 'stopAll') pause();
    if (changed) publishStatus();
    return { accepted: true, held: collisions.stopped().some((s) => s.name === name) };
  }

  function heldByStop(name: string, message: Message): boolean {
    if (!stopping()) return false;
    if (!sized.has(name)) return false;
    const payload = message.payload as Json;
    const next = { position: payload.position, yaw: payload.yaw };
    // A robot of MQTT that stopped goes on once its state would not hit (the real one moved away, or the other did)
    if (isLive(name) && collisions.stopped().some((s) => s.name === name) && !collisions.wouldHit(name, next)) {
      collisions.release(scene.site, message.at, [name]);
      publishStatus();
    }
    const { held, first, with: other } = collisions.decide(scene.site, name, next, message.at);
    if (first && other !== undefined && pairMode(name, other) === 'stopAll') pause();
    if (first) publishStatus();
    return held;
  }

  /**
   * Free the robots a play stopped (a clear for each) and end a pause; whether there were any, or a
   * pause, or a hit or clear at the starts. `starts`: a play (or its next round) begins, and each of
   * its robots is first where it says (firstPlaces): the checks take that place at once.
   * Known cost: a robot whose first played state comes late, somewhere else than where it stands,
   * is checked at that later place while it is still shown at the old one, until its first state.
   */
  function releaseStops(starts?: FirstPlaces): boolean {
    // The plays free the robots they stopped, never one a ps in holds (that one has its own rules)
    const freed = collisions.stopped().map((s) => s.name).filter((name) => !isLive(name));
    const had = freed.length > 0;
    if (had) collisions.release(scene.site, clock.now(), freed);
    let told = false;
    if (starts && checking()) {
      const places = new Map<string, Place>();
      for (const [name, start] of Object.entries(starts)) {
        const device = sized.get(name);
        if (!device) continue;
        const yaw = typeof start.yaw === 'number' && Number.isFinite(start.yaw) ? start.yaw : placedYawOf(device);
        places.set(name, { position: start.position, yaw });
      }
      if (places.size) told = collisions.seed(scene.site, clock.now(), places).length > 0;
    }
    return endPause() || had || told;
  }

  // ---- the stopAll pause ----

  /** Whether a stopAll hit paused every play (until resume, or the stops are released). */
  let paused = false;
  const pauseListeners = new Set<(paused: boolean) => void>();

  /** Tell the listeners, until the state told is no longer the hub's (a listener going on paused it again). */
  function tellPause(now: boolean): void {
    for (const listener of [...pauseListeners]) {
      if (paused !== now) return;
      try { listener(now); } catch { /* a listener's failure is its own */ }
    }
  }

  /** Pause the hub's play and tell the listeners (it may be called from inside the play's own step). */
  function pause(): void {
    if (paused) return;
    paused = true;
    run?.player.pause();
    tellPause(true);
  }

  /** Go on from a pause (the hub's play too); whether it was paused. */
  function endPause(): boolean {
    if (!paused) return false;
    paused = false;
    // Going on may stop another robot at once and pause again: then that pause is what was told last
    run?.player.resume();
    if (!paused) tellPause(false);
    return true;
  }

  function resume(): void {
    if (endPause()) publishStatus();
  }

  /** The stream is gone (emptied, another site): the pairs there were are cleared, then counted again from where the robots were placed. */
  function resetCollisions(): void {
    collisions.reset(scene.site, clock.now());
    syncCollisions(clock.now());
  }

  /** Read the sizes of the scene's robots (with the reader `useBundles` gave); a read started later wins. */
  function readSizes(): void {
    const runNo = ++sizesRun;
    const read = readBundle;
    const products = [...new Set([...hitters().values()].map((d) => d.product as string))];
    sizesRead = (async () => {
      const next = new Map<string, Size>();
      if (read) {
        await Promise.all(products.map(async (product) => {
          let size: Size | null;
          // A read that fails keeps the size known before (none: no size); a bundle without one has none
          try { size = sizeOf(await read(product)); } catch { size = productSizes.get(product) ?? null; }
          if (size) next.set(product, size);
        }));
      }
      if (closed || runNo !== sizesRun) return;
      productSizes = next;
      syncCollisions(clock.now());
    })();
  }

  function setCollisionMode(value: unknown): CollisionMode {
    if (!isCollisionMode(value)) throw new RangeError(`not a collision mode: ${String(value)} (off, notify, stopRobot or stopAll)`);
    const was = collisionMode;
    collisionMode = value;
    mkdirSync(root, { recursive: true });
    const tmp = `${collisionFile}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ mode: value }) + '\n');
      renameSync(tmp, collisionFile);
    } catch (e) {
      rmSync(tmp, { force: true });
      RED.log?.warn?.(`physical-sandbox: collision.json: ${(e as Error)?.message ?? e}`);
    }
    // Off or only telling: the stopped robots are free; off: the pairs there were are cleared too;
    // on again: they are counted from where the robots are
    settingsChanged(was !== value);
    return value;
  }

  /**
   * A setting changed (the hub's own, a node's came or went): the stops no setting holds any more are
   * freed, the pairs are cleared when nothing checks, and counted again when something does.
   */
  function settingsChanged(changed = true): void {
    const now = clock.now();
    const free = collisions.stopped().filter((s) => RANK[pairMode(s.name, s.with)] < RANK.stopRobot).map((s) => s.name);
    if (free.length) collisions.release(scene.site, now, free);
    if (!checking()) collisions.reset(scene.site, now);
    if (changed) endPause();
    syncCollisions(now);
    publishStatus();
  }

  function useCollisionMode(source: string, mode: unknown, kind: 'play' | 'live'): { mode: CollisionMode; release(): void } {
    const set = isCollisionMode(mode) ? mode : collisionMode;
    nodeModes.set(source, set);
    if (kind === 'live') liveSources.add(source); else liveSources.delete(source);
    settingsChanged(false);
    let released = false;
    return {
      mode: set,
      release() {
        if (released || nodeModes.get(source) !== set) return;
        released = true;
        releaseStopsOf(source);
        nodeModes.delete(source);
        liveSources.delete(source);
        settingsChanged(false);
      },
    };
  }

  function useLiveSource(source: string): { release(): void } {
    nodeModes.delete(source);
    liveSources.add(source);
    settingsChanged(false);
    let released = false;
    return {
      release() {
        if (released || nodeModes.has(source)) return;
        released = true;
        releaseStopsOf(source);
        liveSources.delete(source);
        settingsChanged(false);
      },
    };
  }

  function releaseStopsOf(source: string): boolean {
    const names = collisions.stopped().map((s) => s.name).filter((name) => owners.get(name) === source);
    if (!names.length) return false;
    collisions.release(scene.site, clock.now(), names);
    publishStatus();
    return true;
  }

  // ---- the opened record, status ----

  let opened: Opened | null = null;
  let openedFloor: string | null = null;
  /** The agent's frames: switched on here (setAgentFrames), or by a ps account node deployed with its switch on. */
  let agentFramesSet = false;
  const agentFramesBy = new Set<string>();
  const agentFramesOn = () => agentFramesSet || agentFramesBy.size > 0;
  /** The `ps frames` nodes deployed, by id: their settings, what they are handed, and when the next picture is due for each. */
  const feeds = new Map<string, { fps: number; maxSide: number; deliver: (frame: FeedFrame) => void; due: number | null }>();
  function feedNow(): Status['feed'] {
    if (!feeds.size) return null;
    const all = [...feeds.values()];
    return { fps: Math.max(...all.map((f) => f.fps)), maxSide: Math.max(...all.map((f) => f.maxSide)) };
  }
  function useFeed(id: string, given: { fps: unknown; maxSide: unknown }, deliver: (frame: FeedFrame) => void): () => void {
    const entry = { ...feedSettings(given.fps, given.maxSide), deliver, due: null as number | null };
    feeds.set(id, entry);
    publishStatus();
    return () => { if (feeds.get(id) === entry) { feeds.delete(id); publishStatus(); } };
  }
  function takeFrame(frame: { jpeg: Buffer; width: number; height: number }): { wanted: boolean; sent: number } {
    if (!feeds.size) return { wanted: false, sent: 0 };
    const at = clock.now();
    let sent = 0;
    for (const feed of feeds.values()) {
      // Sooner than this node asked for: dropped for it. A quarter of an interval early is let
      // through (the browser's timers and the network wobble), and the next is due on the
      // schedule, not from this one: over time no more than `fps` a second
      const interval = 1000 / feed.fps;
      if (feed.due !== null && at < feed.due - (1 - FEED_EARLY) * interval) continue;
      feed.due = (feed.due === null || at > feed.due ? at : feed.due) + interval;
      sent += 1;
      try {
        feed.deliver({ jpeg: frame.jpeg, width: frame.width, height: frame.height, at, site: scene.site });
      } catch { /* one node's fault is not the others' */ }
    }
    return { wanted: true, sent };
  }

  /**
   * A floor's corners to the millimetre: a record keeps them so (floor-frame.js floorFromWorld), the
   * floor the pane decided has them as solved, and both are the same floor.
   */
  const mm = (v: number) => Math.round(v * 1000) / 1000 + 0;
  const cornersKey = (floor: Scene['floor']): string | null =>
    (floor ? JSON.stringify(floor.corners.map(({ x, y, z }) => [mm(x), mm(y), mm(z)])) : null);

  function open(record: Json, source: Opened): Scene {
    stopRun();
    releaseStops();
    const { scene: from } = recordToMessages(record);
    const sameFloor = from.floor !== null && cornersKey(from.floor) === cornersKey(scene.floor);
    // What the last record brought is not the pane's: a record without its own leaves it (0.5.3: the
    // arm after Tokyo was shown on Tokyo's town)
    const brought = new Set(scene.fromRecord ?? []);
    const keptBackground = brought.has('background') ? null : scene.background;
    const keptFloor = brought.has('floor') ? null : scene.floor;
    const fromRecord = [...(from.background ? ['background' as const] : []), ...(from.floor ? ['floor' as const] : [])];
    const recordCamera = from.camera && !from.background ? from.camera : null;
    const next: Scene = {
      site: from.site,
      // A record with no floor stands on the floor the person decided; one with its own brings it,
      // and a camera fitted to another floor no longer fits
      siteFrameId: from.siteFrameId ?? (from.floor || keptFloor !== scene.floor ? null : scene.siteFrameId),
      // A record that says where it is brings its public background (and the orbit camera); any
      // other keeps the background the person chose
      background: from.background ?? keptBackground,
      // **A record's own camera** (2026-12-15, the camera its floor was decided with) is the scene's, unless
      // it brings a town (looked round freely); the fixed points decided here do not go with it
      camera: recordCamera ?? (from.background || (from.floor && !sameFloor) || keptBackground !== scene.background || keptFloor !== scene.floor ? null : scene.camera),
      floor: from.floor ?? keptFloor,
      // The fixed points go with the camera they were decided on
      ...(scene.fixedSite && !recordCamera && !(from.background || (from.floor && !sameFloor) || keptBackground !== scene.background || keptFloor !== scene.floor)
        ? { fixedSite: scene.fixedSite } : {}),
      devices: from.devices,
      names: from.names,
      ...(from.streamNames ? { streamNames: from.streamNames } : {}),
      ...(fromRecord.length ? { fromRecord } : {}),
    };
    opened = source;
    openedFloor = cornersKey(from.floor);
    emptyStream();
    base = record;
    const shown = replaceScene(next);
    // The record's states, on its own time, are the stream now: a save over it changes nothing
    // until something live comes in
    loaded = recordToMessages(record, { site: scene.site }).messages;
    loadedAll = loaded;
    loadedKeys = new Set(loaded.map((m) => deviceKey(m.topic)));
    tick();
    publishStatus();
    return shown;
  }

  function rebase(saved: Opened): void {
    // Another flow tab was shown while the save was under way: the saved record is the opened one of
    // the tab it was saved from (its loaded states stay as they were: a save over it goes by the record)
    if (gateFlow !== undefined && gateFlow !== shown) {
      const left = gateFlow === null ? undefined : parked.get(gateFlow);
      if (left) { left.opened = saved; left.base = saved.record; }
      return;
    }
    opened = saved;
    base = saved.record;
    // Nothing moves between the buffers: the live (MQTT) and agent states stay as they are, and the
    // merge replaces each of their devices' traces by all of them (nothing doubles), so a recording
    // that runs on, an appended attempt or the rest of a play under way is saved whole next time.
    // The loaded states follow the new base: its states for the devices nothing live moves; a
    // device the agent's states move gets the saved trace back when its next attempt replaces them.
    const liveDevices = new Set(live.map((m) => deviceKey(m.topic)));
    loadedAll = recordToMessages(saved.record, { site: scene.site }).messages;
    loaded = loadedAll.filter((m) => !liveDevices.has(deviceKey(m.topic)));
    loadedKeys = new Set(loaded.map((m) => deviceKey(m.topic)));
    droppedByAgent = new Set(live.filter((m) => agentKept.has(m)).map((m) => deviceKey(m.topic)));
    publishStatus();
  }

  /** One at a time with saves and sends of kept copies: waits for one under way, then runs `fn`. */
  async function afterSaves<T>(fn: () => T): Promise<T> {
    while (gate) await gate;
    return throughGate(async () => fn());
  }

  function status(): Status {
    return {
      login: loginHeld,
      unsent: unsentHeld,
      playing: run ? { source: run.source, t: run.player.t(), duration: run.player.duration } : null,
      agentFrames: agentFramesOn(),
      recorded: recordedCount(),
      opened: !opened ? null : 'ref' in opened ? { ref: opened.ref, version: opened.version, own: opened.own } : { file: opened.file },
      defaultSite: settings.site,
      full: live.length >= streamMax,
      collision: {
        mode: collisionMode, pairs: collisions.pairs(), stopped: collisions.stopped(), paused,
        solid: collisions.solids(),
        stops: [...sized.keys()].filter((name) => RANK[pairMode(name, name)] >= RANK.stopRobot).sort(),
      },
      flows: flowList(),
      shown,
      feed: feedNow(),
      can: { open: true, compare: true, trials: true, pscom: true },
    };
  }

  function publishStatus(): void {
    const now = status();
    recordedShown = now.recorded;
    publish(STATUS_TOPIC, now, true);
  }

  // What the status shows of the files (the unsent copies, the kept login), read again only by
  // refreshStatus: the status goes out many times a second while a stream runs
  let unsentHeld: Status['unsent'] = [];
  let loginHeld: LoginStatus = { signedIn: false, handle: null };
  function readHeld(): void {
    unsentHeld = pending(dirs.unsent).map(({ name, ref, mode }) => {
      let title: unknown;
      try { title = JSON.parse(readFileSync(join(dirs.unsent, `${name}.record.json`), 'utf8'))?.name; } catch { /* told by its file name */ }
      return { name, ref, mode, ...(typeof title === 'string' && title && title !== name ? { title } : {}) };
    });
    loginHeld = client.status();
  }

  function refreshStatus(): void {
    readHeld();
    publishStatus();
  }

  // One save or one send of kept copies at a time: a kept copy over a record must not race a
  // 上書き保存 of the same record. A save finding the gate taken is refused; a send waits.
  let gate: Promise<void> | null = null;
  /** The flow tab that was shown when the save under way began (undefined: none is under way). */
  let gateFlow: string | null | undefined;
  async function throughGate<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    gate = new Promise<void>((done) => { release = done; });
    gateFlow = shown;
    try {
      return await fn();
    } finally {
      gate = null;
      gateFlow = undefined;
      release();
    }
  }

  async function exclusiveSave<T>(fn: () => Promise<T>): Promise<T> {
    if (gate) throw new Busy();
    return throughGate(fn);
  }

  function noteSent(sent: SentCopy[] | undefined): void {
    const lastOver = (ref: string) => (sent ?? []).filter((c) => c.mode === 'over' && c.ref === ref).at(-1);
    // A parked scene's opened record too: the copy may be of a tab that is not shown now
    for (const p of parked.values()) {
      const over = p.opened && 'ref' in p.opened ? lastOver(p.opened.ref) : undefined;
      if (over && p.opened && 'ref' in p.opened) p.opened = { ...p.opened, version: over.version, latest: over.version };
    }
    if (!opened || !('ref' in opened)) return;
    const last = lastOver(opened.ref);
    if (!last) return;
    opened = { ...opened, version: last.version, latest: last.version };
    publishStatus();
  }

  async function sendUnsent(): Promise<SendAllResult> {
    while (gate) await gate;
    return throughGate(async () => {
      try {
        const result = await sendAll(dirs.unsent, sender);
        noteSent(result.sent);
        return result;
      } finally {
        refreshStatus();
      }
    });
  }

  // ---- a scene per flow tab ----

  /** A scene that is not shown, with all that goes with it, as it was when its tab was left. */
  interface Parked {
    scene: Scene;
    states: [string, Json][];
    loaded: Message[];
    live: Message[];
    loadedKeys: Set<string>;
    loadedAll: Message[];
    agentKept: WeakSet<Message>;
    droppedByAgent: Set<string>;
    base: Json | null;
    opened: Opened | null;
    openedFloor: string | null;
    owners: [string, string][];
    /** Made for a tab that joined and never shown: such a tab may still adopt a scene (flowsStarted). */
    untouched: boolean;
  }

  const flowsFile = join(root, 'flow-scenes.json');
  /** The flow tab whose scene is the live one (all the state above); null while none has joined. */
  let shown: string | null = null;
  const parked = new Map<string, Parked>();
  /** The PS nodes deployed on each flow tab, by node id (a tab with none is not listed). */
  const members = new Map<string, Set<string>>();
  /** When each flow tab's nodes last gave a state (the hub's clock). */
  const lastState = new Map<string, number>();
  /** The flow tabs of the deployed flows (label, order) and where each subflow instance sits, read from Node-RED. */
  let config: { tabs: Map<string, { label: string; order: number }>; parents: Map<string, string> } | null = null;

  function readConfig(): NonNullable<typeof config> {
    const tabs = new Map<string, { label: string; order: number }>();
    const parents = new Map<string, string>();
    try {
      RED.nodes?.eachNode?.((n: Json) => {
        if (!isObject(n) || typeof n.id !== 'string') return;
        if (n.type === 'tab') tabs.set(n.id, { label: typeof n.label === 'string' && n.label ? n.label : n.id, order: tabs.size });
        else if (typeof n.type === 'string' && n.type.startsWith('subflow:') && typeof n.z === 'string') parents.set(n.id, n.z);
      });
    } catch { /* a Node-RED without eachNode: the ids are taken as they are given */ }
    config = { tabs, parents };
    return config;
  }

  /** The flow tab a node's `z` belongs to: `z` itself, or the tab its subflow instance sits on (null: no `z`). */
  function flowOf(z: unknown): string | null {
    if (typeof z !== 'string' || z === '') return null;
    let known = config ?? readConfig();
    // A tab or an instance deployed since the last read
    if (!known.tabs.has(z) && !known.parents.has(z)) known = readConfig();
    let id = z;
    for (let i = 0; i < 20 && !known.tabs.has(id) && known.parents.has(id); i += 1) id = known.parents.get(id)!;
    return id;
  }

  function flowList(): { id: string; label: string }[] {
    const known = config ?? readConfig();
    const order = (id: string) => known.tabs.get(id)?.order ?? Number.MAX_SAFE_INTEGER;
    return [...members.keys()]
      .map((id, i) => ({ id, i }))
      .sort((a, b) => order(a.id) - order(b.id) || a.i - b.i)
      .map(({ id }) => ({ id, label: known.tabs.get(id)?.label ?? id }));
  }

  const emptyParked = (from: Scene, untouched: boolean): Parked => ({
    scene: from, states: [], loaded: [], live: [], loadedKeys: new Set(), loadedAll: [], agentKept: new WeakSet(), droppedByAgent: new Set(),
    base: null, opened: null, openedFloor: null, owners: [], untouched,
  });

  function park(): Parked {
    return {
      scene, states: [...(store as Map<string, Json>).entries()], loaded, live, loadedKeys, loadedAll, agentKept, droppedByAgent,
      base, opened, openedFloor, owners: [...owners], untouched: false,
    };
  }

  function unpark(p: Parked): void {
    scene = p.scene;
    store.clear();
    for (const [topic, held] of p.states) store.set(topic, held);
    ({ loaded, live, loadedKeys, loadedAll, agentKept, droppedByAgent, base, opened, openedFloor } = p);
    owners.clear();
    for (const [name, owner] of p.owners) owners.set(name, owner);
  }

  /** Which tab is shown and the scenes of the others (a tab never shown has nothing to keep). */
  function keepFlows(): void {
    mkdirSync(root, { recursive: true });
    const scenes: Record<string, Scene> = {};
    for (const [id, p] of parked) if (!p.untouched) scenes[id] = p.scene;
    const tmp = `${flowsFile}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ shown, scenes }, null, 1) + '\n');
      renameSync(tmp, flowsFile);
    } catch (e) {
      rmSync(tmp, { force: true });
      RED.log?.warn?.(`physical-sandbox: flow-scenes.json: ${(e as Error)?.message ?? e}`);
    }
  }

  function restoreFlows(): void {
    let raw: unknown = null;
    try { raw = JSON.parse(readFileSync(flowsFile, 'utf8')); } catch { return; /* none yet: one scene, as before the tabs */ }
    if (!isObject(raw)) return;
    if (typeof raw.shown === 'string' && raw.shown) shown = raw.shown;
    if (!isObject(raw.scenes)) return;
    for (const [id, kept] of Object.entries(raw.scenes)) if (id !== shown) parked.set(id, emptyParked(sceneFromDisk(kept), false));
  }

  /**
   * The scene of flow tab `id` becomes the live one and the one left is parked. Nothing goes on
   * playing into the scene left (the hub's play and the robots on their way by hand stop; a `ps play`
   * node plays on, its states no longer taken), and its stops, pairs and pause end with it. The panes
   * get an empty snapshot (the states of the scene left are let go), then the scene, its latest
   * states, no drive marks and the status.
   */
  function switchTo(id: string): void {
    const now = clock.now();
    stopRun();
    releaseStops();
    collisions.release(scene.site, now);
    collisions.reset(scene.site, now);
    endPause();
    if (shown !== null) parked.set(shown, park());
    const next = parked.get(id) ?? emptyParked(normalizeScene(null, settings.site), false);
    parked.delete(id);
    shown = id;
    unpark(next);
    // Each sender is put on the hub's clock anew, and no play of this scene's is known yet
    senders.clear();
    nodeTopics.clear();
    keepScene();
    keepFlows();
    publish(SNAPSHOT_TOPIC, [], true);
    publish(SCENE_TOPIC, scene, true);
    publish(DRIVE_TOPIC, {}, true);
    syncCollisions(clock.now());
    readSizes();
    tick();
    publishStatus();
  }

  /** Whether a node on flow tab `flow` works on the scene shown (a node with no tab always does). */
  const isShown = (flow: string | null | undefined): boolean => flow === undefined || flow === null || shown === null || flow === shown;

  function showFlow(id: string): boolean {
    if (typeof id !== 'string' || id === '') return false;
    if (id === shown) return true;
    if (!parked.has(id) && !members.has(id)) return false;
    switchTo(id);
    return true;
  }

  /**
   * Whether a node's message is taken: always when its flow tab is the one shown (or it has none).
   * Otherwise a state a `ps in` brings shows its tab when that tab gave no state for FLOW_QUIET_MS
   * (never the broker's retained one, nor one for another site than that tab's scene); any other is
   * not taken, so a flow that streams on does not take the view from the tab the person chose.
   */
  function flowTakes(flow: string | null | undefined, raw: unknown, from: From, retained: boolean): boolean {
    if (flow === undefined || flow === null || shown === null) return true;
    const now = clock.now();
    if (flow === shown) {
      if (!retained) lastState.set(flow, now);
      return true;
    }
    const message = validMessage(raw);
    const topic = message ? parseTopic(message.topic) : null;
    if (topic?.kind !== 'state' || retained) return false;
    const last = lastState.get(flow) ?? -Infinity;
    lastState.set(flow, now);
    const there = parked.get(flow);
    if (from !== 'mqtt' || !there || now - last < FLOW_QUIET_MS || topic.site !== there.scene.site) return false;
    switchTo(flow);
    return true;
  }

  function joinFlow(z: unknown, nodeId: string): { id: string | null; leave(): void } {
    const id = flowOf(z);
    if (id === null) return { id, leave() {} };
    let nodes = members.get(id);
    if (!nodes) members.set(id, nodes = new Set());
    nodes.add(nodeId);
    // The first tab adopts the scene there is; a later one starts with an empty scene
    if (shown === null) { shown = id; keepFlows(); }
    else if (id !== shown && !parked.has(id)) parked.set(id, emptyParked(normalizeScene(null, settings.site), true));
    publishStatus();
    let left = false;
    return {
      id,
      leave() {
        if (left) return;
        left = true;
        const now = members.get(id);
        if (now?.delete(nodeId) && !now.size) members.delete(id);
        publishStatus();
      },
    };
  }

  function flowsStarted(): void {
    readConfig();
    // The tab shown has no PS node left: the first tab that has one is shown. A tab that never had a
    // scene adopts the one shown (the nodes moved to it); the scene of a tab that has none now is kept
    if (shown !== null && !members.has(shown)) {
      const first = flowList()[0]?.id;
      if (first !== undefined) {
        if (parked.get(first)?.untouched) {
          parked.delete(first);
          shown = first;
          keepFlows();
        } else switchTo(first);
      }
    }
    publishStatus();
  }

  function backgroundsInUse(): string[] {
    const names = new Set<string>();
    for (const s of [scene, ...[...parked.values()].map((p) => p.scene)]) {
      if (isFileBackground(s.background)) names.add(s.background.name);
    }
    return [...names];
  }

  function close(): void {
    closed = true;
    stopRun();
    handDrive.stopAll();
    if (tickTimer !== null) clock.clearTimeout(tickTimer);
    tickTimer = null;
  }

  // What a pane subscribing now is given at once
  restoreFlows();
  readHeld();
  publish(SCENE_TOPIC, scene, true);
  publish(SNAPSHOT_TOPIC, [], true);
  publish(DRIVE_TOPIC, {}, true);
  publishStatus();

  return {
    settings,
    userDir,
    dirs,
    client,
    sender,
    clock,
    scene: () => plain(scene),
    setScene: (patch) => {
      const next: Json = { ...scene, ...patch };
      if ('streamNames' in patch && patch.streamNames === undefined) delete next.streamNames;
      // A background or a floor set here is the person's (or the agent's), no longer the record's
      if (!('fromRecord' in patch) && scene.fromRecord) {
        next.fromRecord = scene.fromRecord.filter((k) => !(k in patch));
      }
      return replaceScene(next);
    },
    setSite: (site) => {
      const next = site ?? settings.site;
      if (next === scene.site) return plain(scene);
      stopRun();
      emptyStream();
      const shown = replaceScene({ ...scene, site: next });
      tick();
      publishStatus();
      return shown;
    },
    push,
    take,
    pushPlayed,
    playStarted: (starts, o) => {
      playingFlows.add(o?.flow ?? '');
      // A round of a play whose flow tab is not shown: the scene shown is not its own
      if (!isShown(o?.flow)) return;
      nodeTopics.clear();
      handDrive.stopAll();
      if (releaseStops(starts ?? {})) publishStatus();
    },
    playEnded: (o) => {
      playingFlows.delete(o?.flow ?? '');
      if (!isShown(o?.flow)) return;
      nodeTopics.clear();
      if (releaseStops()) publishStatus();
    },
    joinFlow,
    showFlow,
    shownFlow: () => shown,
    flowsStarted,
    backgroundsInUse,
    play,
    playMessages,
    sortMessages,
    stop,
    streamBuffer: () => plain([...loaded, ...live]),
    liveBuffer: () => plain(live),
    recordNow,
    statesAt,
    clearStream,
    status,
    publishStatus,
    refreshStatus,
    exclusiveSave,
    open,
    openedRecord: () => opened,
    rebase,
    afterSaves,
    floorIsKnown: () => openedFloor !== null && openedFloor === cornersKey(scene.floor),
    setAgentFrames: (on) => { agentFramesSet = on === true; publishStatus(); },
    useAgentFrames(id, on) {
      if (on) agentFramesBy.add(id); else agentFramesBy.delete(id);
      publishStatus();
      return () => { if (agentFramesBy.delete(id)) publishStatus(); };
    },
    useFeed,
    takeFrame,
    latestStates: () => snapshot(),
    useCollisionMode,
    useLiveSource,
    releaseStopsOf,
    sendUnsent,
    noteSent,
    collisionsNow,
    collisionMode: () => collisionMode,
    setCollisionMode,
    useBundles: (read) => { readBundle = read; readSizes(); },
    sizesReady: () => sizesRead,
    onEvent: (listener) => collisions.onEvent(listener),
    solidHit,
    resume,
    onPause(listener) {
      pauseListeners.add(listener);
      return () => { pauseListeners.delete(listener); };
    },
    goto,
    handMoved,
    trialFolders: () => [...new Set([join(root, 'trials'), ...trialFoldersBy.values()].map((folder) => resolve(folder)))],
    useTrialFolder(id, folder) {
      trialFoldersBy.set(id, folder);
      return () => { if (trialFoldersBy.get(id) === folder) trialFoldersBy.delete(id); };
    },
    registerPlay(id, play) {
      playsById.set(id, play);
      return () => { if (playsById.get(id) === play) playsById.delete(id); };
    },
    plays: () => [...playsById].map(([id, p]) => ({ id, label: p.label(), playing: p.playing() })),
    commandPlay(id, command) {
      const play = playsById.get(id);
      if (!play) return false;
      play.command(command === 'toggle' ? (play.playing() ? (paused ? 'resume' : 'stop') : 'start') : command);
      return true;
    },
    onHand(listener) {
      handListeners.add(listener);
      return () => { handListeners.delete(listener); };
    },
    onPlayed(listener) {
      playedListeners.add(listener);
      return () => { playedListeners.delete(listener); };
    },
    close,
  };
}
