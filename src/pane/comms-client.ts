/**
 * How the pane hears the hub and talks to it.
 *
 * Hearing: inside the editor's sidebar the editor forwards what it hears on `ps-pane/#`
 * (`RED.comms.subscribe` → `postMessage`); the iframe says `ready` once it listens and the
 * editor then sends its token (null without adminAuth) and the retained ones it holds. In a window of its own the pane opens Node-RED's
 * `/comms` itself, sends `{auth: token}` first when the editor has a token (Node-RED keeps it in
 * `localStorage['auth-tokens' + suffix]`), and subscribes to `ps-pane/#`, which brings the retained
 * scene, snapshot and status at once, and to `ps-editor/#`, where the plugin asks the open editors
 * and panes (the editor forwards those to the iframe too). A pane answers `ping` and `frames`.
 *
 * Talking: the routes under `physical-sandbox/`, every POST as JSON or with `X-PS-Pane: 1`, with
 * the editor's token when it has one, always as `Authorization: Bearer`, never in an address.
 */

import { lang } from './words.js';
import { FRAME_ENCODINGS, FRAME_MAX_SIDE, FRAMES_MAX, frameBudget } from '../core/frames.js';

type Json = Record<string, any>;

export const PANE_TOPIC = 'ps-pane/#';
export const EDITOR_TOPIC = 'ps-editor/#';
/** What the iframe and the editor say to each other through postMessage. */
export const FROM_EDITOR = 'ps-pane-message';
export const PANE_READY = 'ps-pane-ready';
export const EDITOR_TOKEN = 'ps-pane-token';

export interface PaneHandlers {
  scene(scene: Json): void;
  state(message: Json): void;
  snapshot(messages: Json[]): void;
  status(status: Json): void;
  /** The robots on their way by hand (hub DRIVE_TOPIC): where each goes and the way. */
  drive?(marks: Json): void;
  /** A request of the plugin on the editor link (src/plugin/editor-link.ts). */
  request?(request: EditorRequest): void;
  /** The plugin no longer needs the answer to this request (another answered, or the time ran out). */
  cancel?(id: string): void;
}

export interface EditorRequest { id: string; op: string; args?: unknown }

/** Send one comms message to its handler; anything else is let go. */
export function dispatch(topic: unknown, data: unknown, handlers: PaneHandlers): void {
  if (data === null || typeof data !== 'object') return;
  if (topic === 'ps-pane/scene' && !Array.isArray(data)) handlers.scene(data as Json);
  else if (topic === 'ps-pane/state' && !Array.isArray(data)) handlers.state(data as Json);
  else if (topic === 'ps-pane/snapshot' && Array.isArray(data)) handlers.snapshot(data);
  else if (topic === 'ps-pane/status' && !Array.isArray(data)) handlers.status(data as Json);
  else if (topic === 'ps-pane/drive' && !Array.isArray(data)) handlers.drive?.(data as Json);
  else if (topic === 'ps-editor/request' && !Array.isArray(data) && typeof (data as Json).id === 'string' && typeof (data as Json).op === 'string') {
    handlers.request?.(data as EditorRequest);
  } else if (topic === 'ps-editor/cancel' && !Array.isArray(data) && typeof (data as Json).id === 'string') {
    handlers.cancel?.((data as Json).id);
  }
}

/** Node-RED's admin root from the pane's own path (`<root>physical-sandbox/pane`), ending in `/`. */
export function adminRootOf(pathname: string): string {
  const at = pathname.lastIndexOf('physical-sandbox/pane');
  return at >= 0 ? pathname.slice(0, at) : '/';
}

/** The editor's access token, read as Node-RED's editor keeps it, or null. */
export function tokenOf(storage: { getItem(key: string): string | null } | null | undefined, adminRoot: string): string | null {
  try {
    const suffix = adminRoot.slice(0, -1).replace(/\//g, '-');
    const kept = JSON.parse(storage?.getItem(`auth-tokens${suffix}`) ?? 'null');
    return typeof kept?.access_token === 'string' && kept.access_token ? kept.access_token : null;
  } catch {
    return null;
  }
}

/**
 * The kept token, when this Node-RED knows a user for it, else null. The editor's storage can hold a
 * token from a time this address had adminAuth; a Node-RED without adminAuth throws on any `{auth}`
 * sent to `/comms` and exits (its token store is never initialised). The editor asks `settings`
 * with the token and drops it when no user comes back; this asks the same, and sends nothing when
 * it is refused or nothing answers.
 */
export async function tokenInUse(
  token: string | null, adminRoot: string,
  fetchImpl: (url: string, init?: any) => Promise<{ ok: boolean; json: () => Promise<any> }>,
): Promise<string | null> {
  if (!token) return null;
  try {
    const answer = await fetchImpl(`${adminRoot}settings`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, cache: 'no-store' });
    if (!answer.ok) return null;
    const user = (await answer.json())?.user;
    return user && typeof user === 'object' && user.anonymous !== true ? token : null;
  } catch {
    return null;
  }
}

/** The `/comms` WebSocket address under the admin root. */
export function commsUrlOf(location: { protocol: string; host: string }, adminRoot: string): string {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${adminRoot}comms`;
}

/**
 * Hear the hub over `/comms` (a window of its own). Opens again 1.5 s after it closes, until
 * `close()`.
 */
export function connectComms(opts: {
  url: string;
  token: string | null;
  handlers: PaneHandlers;
  WebSocketImpl?: any;
  retryMs?: number;
  onConnected?: (connected: boolean) => void;
}): { close(): void } {
  const Socket = opts.WebSocketImpl ?? WebSocket;
  let closed = false;
  let socket: any = null;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const open = () => {
    socket = new Socket(opts.url);
    const subscribe = () => {
      socket.send(JSON.stringify({ subscribe: PANE_TOPIC }));
      socket.send(JSON.stringify({ subscribe: EDITOR_TOPIC }));
      opts.onConnected?.(true);
    };
    socket.onopen = () => {
      if (opts.token) socket.send(JSON.stringify({ auth: opts.token }));
      else subscribe();
    };
    socket.onmessage = (event: { data: string }) => {
      let message: any;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message && !Array.isArray(message) && message.auth) {
        if (message.auth === 'ok') subscribe();
        return;
      }
      for (const m of Array.isArray(message) ? message : [message]) if (m && typeof m.topic === 'string') dispatch(m.topic, m.data, opts.handlers);
    };
    socket.onclose = () => {
      opts.onConnected?.(false);
      if (!closed) retry = setTimeout(open, opts.retryMs ?? 1500);
    };
  };
  open();
  return {
    close() {
      closed = true;
      if (retry) clearTimeout(retry);
      socket?.close?.();
    },
  };
}

/** Hear the hub through the editor that holds this iframe; `onToken` is given the editor's token (or null) and its language (`lang`, as RED.i18n.lang() says it; null if none). */
export function listenToEditor(win: any, handlers: PaneHandlers, onToken?: (token: string | null, lang: string | null) => void): { close(): void } {
  // With onToken, what the editor forwards before its token is let go: it would start requests
  // without the token. The editor sends the retained ones again right after the token.
  let heard = !onToken;
  const onMessage = (event: { origin: string; source: unknown; data: any }) => {
    if (event.origin !== win.location.origin || event.source !== win.parent) return;
    if (event.data?.type === FROM_EDITOR) {
      if (heard) dispatch(event.data.topic, event.data.data, handlers);
    } else if (event.data?.type === EDITOR_TOKEN) {
      heard = true;
      onToken?.(typeof event.data.token === 'string' && event.data.token ? event.data.token : null, typeof event.data.lang === 'string' && event.data.lang ? event.data.lang : null);
    }
  };
  win.addEventListener('message', onMessage);
  win.parent.postMessage({ type: PANE_READY }, win.location.origin);
  return { close: () => win.removeEventListener('message', onMessage) };
}

/** A refusal of a route: the words for the person (`error`) and the code (`reason`). */
export class PaneError extends Error {
  constructor(message: string, readonly reason: string, readonly status: number) { super(message); }
}

export interface Api {
  get(path: string): Promise<Json>;
  /**
   * A POST. `asText` sends the JSON as text with the pane's header: Node-RED reads JSON bodies only
   * up to 5 MB before the routes, which read a text body up to 20 MB (a long record).
   */
  post(path: string, body?: Json, opts?: { asText?: boolean }): Promise<Json>;
  /** A file as its raw bytes (the background), with its name. */
  /** A file, its name in X-PS-Name; `want` (a 3DGS or a USD) in X-PS-Want picks the words of a refusal. */
  upload(path: string, file: Blob, name: string, want?: string): Promise<Json>;
  /** The address of a route, for an <img> or a fetch of a file. */
  url(path: string): string;
}

/** The routes under `<base>physical-sandbox/`; `token()` is read at each request. */
export function createApi(opts: { base: string; token: () => string | null; fetchImpl?: (url: string, init?: any) => Promise<any> }): Api {
  const doFetch = opts.fetchImpl ?? ((url: string, init?: any) => fetch(url, init));
  const url = (path: string) => `${opts.base}physical-sandbox/${path}`;
  const auth = (): Record<string, string> => {
    const token = opts.token();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  /** A refusal's words in the pane's language: `message: {ja, en}` of the route, else its `error`. */
  function wordsOf(body: any): string | null {
    const both = body?.message;
    const chosen = both && typeof both === 'object' ? both[lang()] : undefined;
    if (typeof chosen === 'string' && chosen) return chosen;
    return typeof body?.error === 'string' ? body.error : null;
  }

  async function answer(res: any): Promise<Json> {
    let body: any = null;
    try { body = await res.json(); } catch { body = null; }
    if (!res.ok) throw new PaneError(wordsOf(body) ?? `${res.status}`, typeof body?.reason === 'string' ? body.reason : 'failed', res.status);
    return body ?? {};
  }

  return {
    url,
    get: async (path) => answer(await doFetch(url(path), { headers: auth(), cache: 'no-store' })),
    post: async (path, body, o = {}) => {
      const headers: Record<string, string> = { ...auth() };
      if (body === undefined) headers['X-PS-Pane'] = '1';
      else if (o.asText) Object.assign(headers, { 'X-PS-Pane': '1', 'Content-Type': 'text/plain;charset=utf-8' });
      else headers['Content-Type'] = 'application/json';
      return answer(await doFetch(url(path), { method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) }));
    },
    // The file's name goes in a header, not in the address (addresses end up in logs)
    upload: async (path, file, name, want) => answer(await doFetch(url(path), {
      method: 'POST',
      headers: { ...auth(), 'X-PS-Pane': '1', 'Content-Type': 'application/octet-stream', 'X-PS-Name': encodeURIComponent(name), ...(want ? { 'X-PS-Want': want } : {}) },
      body: file,
    })),
  };
}

// What a pane says when it does not give its picture (the agent passes it on to the person)
export const PANE_FRAMES_OFF = 'このペインでは「エージェントに映像を渡す」が入っていません / This pane does not share frames with the agent (its switch is off)';
export const PANE_FRAMES_BAD = `ペインに求める映像は 1 枚から ${FRAMES_MAX} 枚までです / A pane draws 1 to ${FRAMES_MAX} frames per request`;
export const PANE_FRAMES_FAILED = 'このペインでは映像を作れませんでした / This pane could not draw the frame';
export const PANE_FRAMES_TOO_LARGE = '映像が大きすぎて渡せませんでした / The frames were too large to hand over';
export const PANE_FRAMES_HIDDEN = 'PS のタブを表示してください / Show the PS tab in the sidebar';

/** One frame as the stage drew it: its size and its encodings (src/pane/stage.ts picture). */
export interface DrawnFrame {
  width: number;
  height: number;
  encode(type: 'image/png' | 'image/jpeg', quality?: number): Promise<Blob>;
}

/**
 * What draws the pane's frames: whether its switch 「エージェントに映像を渡す」 shows on now, whether
 * the pane is shown (a sidebar tab not selected, or a browser tab in the background, has a canvas of
 * no size and would hand over an empty picture), and the stage's `picture()` (with the states of a
 * stream time drawn on its own copy, or as it is).
 */
export interface FrameSource {
  allowed(): boolean;
  shown(): boolean;
  picture(o: { states?: Json[]; maxSide: number }): DrawnFrame;
}

/** One frame as it is handed over. */
export interface FrameAnswer { data: string; type: 'image/png' | 'image/jpeg'; width: number; height: number }

/** A blob's bytes as base64. */
async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** A drawn frame in the first encoding that fits the budget (PNG, then JPEG 0.85, then 0.6), or null. */
async function encodeWithin(frame: DrawnFrame, budget: number): Promise<FrameAnswer | null> {
  for (const { type, quality } of FRAME_ENCODINGS) {
    const blob = await frame.encode(type, quality);
    if (blob.size <= budget) return { data: await base64Of(blob), type, width: frame.width, height: frame.height };
  }
  return null;
}

type Outcome = { ok: true; result: Json } | { ok: false; error: string } | null;

/**
 * The frames asked for (`args.frames: [{t?, states?}]`, the hub's states at each stream time; no
 * states: the stage as it is), drawn one after another while the switch shows on, each encoded
 * within its share of the bytes: `{frames: [{data, type, width, height}]}`, the words of a refusal,
 * or null when the request was cancelled meanwhile (nothing is posted then). The switch, whether the
 * pane is shown and the cancel are looked at before each frame. A hidden pane's refusal is not the
 * last word: the plugin waits on for a pane that is shown.
 */
async function framesAnswer(args: unknown, source: FrameSource, cancelled: () => boolean): Promise<Outcome> {
  if (!source.allowed()) return { ok: false, error: PANE_FRAMES_OFF };
  if (!source.shown()) return { ok: false, error: PANE_FRAMES_HIDDEN };
  const asked = (args as Json | null)?.frames;
  if (!Array.isArray(asked) || asked.length < 1 || asked.length > FRAMES_MAX) return { ok: false, error: PANE_FRAMES_BAD };
  const budget = frameBudget(asked.length);
  const frames: FrameAnswer[] = [];
  for (const one of asked) {
    if (cancelled()) return null;
    if (!source.allowed()) return { ok: false, error: PANE_FRAMES_OFF };
    if (!source.shown()) return { ok: false, error: PANE_FRAMES_HIDDEN };
    const states = Array.isArray(one?.states) ? one.states : undefined;
    let encoded: FrameAnswer | null;
    try {
      encoded = await encodeWithin(source.picture({ ...(states ? { states } : {}), maxSide: FRAME_MAX_SIDE }), budget);
    } catch {
      return { ok: false, error: PANE_FRAMES_FAILED };
    }
    if (!encoded) return { ok: false, error: PANE_FRAMES_TOO_LARGE };
    frames.push(encoded);
  }
  return cancelled() ? null : { ok: true, result: { frames } };
}

/** How many cancelled ids a pane remembers (a cancel for a request it never had is kept too). */
const CANCELS_KEPT = 100;

/**
 * A pane's answers on the editor link: `ping` (it is open: `{kind: 'pane', page}`) and `frames`
 * (posted as text with the pane's header: several pictures can be over Node-RED's 5 MB JSON
 * limit; when that post is refused or fails, a short refusal goes instead, so the agent hears
 * why). The editor's ops are left to the editor (`request` gives null). `cancel(id)` stops the
 * drawing of a request another pane answered, between two frames.
 */
export function createPaneAnswers(api: Api, page: string, source: FrameSource): {
  request(request: EditorRequest): Promise<void> | null;
  cancel(id: string): void;
} {
  const cancels = new Set<string>();
  const post = (body: Json, asText = false) => api.post('editor/answer', body, { asText });
  return {
    request(request) {
      if (request.op === 'ping') return post({ id: request.id, ok: true, result: { kind: 'pane', page } }).then(() => undefined, () => undefined);
      if (request.op !== 'frames') return null;
      return framesAnswer(request.args, source, () => cancels.has(request.id)).then(async (outcome) => {
        if (!outcome) return;
        try {
          await post({ id: request.id, ...outcome }, true);
        } catch {
          if (outcome.ok) await post({ id: request.id, ok: false, error: PANE_FRAMES_TOO_LARGE }).catch(() => undefined);
        }
      });
    },
    cancel(id) {
      cancels.add(id);
      if (cancels.size > CANCELS_KEPT) cancels.delete(cancels.values().next().value!);
    },
  };
}
