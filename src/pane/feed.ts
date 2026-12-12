/**
 * The pane's picture flowing into the flow (the `ps frames` node, 2026-12-12; PS.com's 「この絵を配る」
 * serves the same picture as a camera). Off until the person presses 「この映像をフローに流す」 in the
 * bar, which shows only while a ps frames node is deployed (the hub's status `feed`). While it is on
 * and the pane is shown, the stage's picture (the background with the robots over it) is drawn at the
 * rate and size the nodes ask for and sent as one JPEG at a time, the next only after the last was
 * answered. A refusal other than "no node now" turns it off and is said; with no node for
 * FEED_GONE_MS (longer than a deploy takes) it turns off, so a node deployed later waits for a press.
 */
import { FEED_FRAME_BYTES, FEED_JPEG_QUALITY } from '../core/frames.js';
import type { DrawnFrame } from './comms-client.js';

/** How long the nodes may be gone (a deploy closes and starts them again) before the button turns off. */
export const FEED_GONE_MS = 10_000;

export type FeedAnswer = { ok: true } | { ok: false; reason: string; message: string };

export interface FeedSource {
  /** Whether the pane is shown (the rule of the agent's frames): a hidden pane draws nothing. */
  shown(): boolean;
  picture(o: { maxSide: number }): DrawnFrame;
  send(jpeg: Blob): Promise<FeedAnswer>;
  /** Told when it turns off on a refusal (the words), and whenever on or shown changes. */
  said?(message: string): void;
  changed?(): void;
}

export interface FeedTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

const realTimers: FeedTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export interface Feed {
  /** The hub's status `feed`: how often and how large, or null with no ps frames node. */
  setFeed(feed: { fps: number; maxSide: number } | null | undefined): void;
  /** The person's button. */
  setOn(on: boolean): void;
  on(): boolean;
  /** Whether the button shows (a ps frames node is deployed). */
  offered(): boolean;
  dispose(): void;
}

export function createFeed(source: FeedSource, timers: FeedTimers = realTimers): Feed {
  let on = false;
  let feed: { fps: number; maxSide: number } | null = null;
  let timer: unknown = null;
  let gone: unknown = null;
  let sending = false;

  const changed = () => source.changed?.();
  function clear(): void {
    if (timer !== null) { timers.clearTimeout(timer); timer = null; }
  }
  function schedule(delay: number): void {
    clear();
    if (!on || !feed || sending) return;
    timer = timers.setTimeout(() => { timer = null; void tick(); }, Math.max(0, delay));
  }
  async function encode(frame: DrawnFrame): Promise<Blob | null> {
    for (const quality of [FEED_JPEG_QUALITY, 0.6]) {
      const blob = await frame.encode('image/jpeg', quality);
      if (blob.size <= FEED_FRAME_BYTES) return blob;
    }
    return null;
  }
  async function tick(): Promise<void> {
    if (!on || !feed) return;
    const interval = 1000 / feed.fps;
    if (!source.shown()) { schedule(interval); return; }
    const started = timers.now();
    sending = true;
    let answer: FeedAnswer | null = null;
    try {
      const blob = await encode(source.picture({ maxSide: feed.maxSide }));
      if (blob && on) answer = await source.send(blob);
    } catch {
      answer = null; // a picture that could not be drawn or a network that failed once: the next one is tried
    } finally {
      sending = false;
    }
    if (answer && !answer.ok && answer.reason !== 'no-feed') {
      on = false;
      source.said?.(answer.message);
      changed();
      return;
    }
    schedule(interval - (timers.now() - started));
  }

  return {
    setFeed(next) {
      feed = next && next.fps > 0 && next.maxSide > 0 ? { fps: next.fps, maxSide: next.maxSide } : null;
      if (feed) {
        if (gone !== null) { timers.clearTimeout(gone); gone = null; }
        if (on && timer === null && !sending) schedule(0);
      } else {
        clear();
        if (on && gone === null) gone = timers.setTimeout(() => { gone = null; if (!feed && on) { on = false; changed(); } }, FEED_GONE_MS);
      }
      changed();
    },
    setOn(next) {
      if (next === on) return;
      on = next;
      if (on) schedule(0); else clear();
      changed();
    },
    on: () => on,
    offered: () => feed !== null,
    dispose() {
      on = false;
      clear();
      if (gone !== null) { timers.clearTimeout(gone); gone = null; }
    },
  };
}
