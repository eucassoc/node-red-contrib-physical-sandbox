/**
 * The plugin's HTTP side, on Node-RED's admin app under `/physical-sandbox/`: reads need
 * `flows.read`, everything that changes something needs `flows.write`. The pane page and its
 * static files are the exception: they are served to anyone who can reach the admin app, as the
 * editor's own files are, with `Referrer-Policy: no-referrer`; the data they ask for is guarded.
 *
 * JSON bodies: Node-RED's admin app already reads `application/json` up to its `apiMaxLength`
 * (5 MB by default) before these routes; a bigger body (a long record to play) is sent with another
 * content type (`text/plain`) and read here, up to 20 MB. The background picture comes as the raw
 * file (`application/octet-stream`, its name URI-encoded in `X-PS-Name`), up to 50 MB, and never
 * leaves this machine. A body
 * over its limit is answered 413 at once and the connection is closed: the rest is not read.
 *
 * Every POST comes from the pane: `application/json`, or the header `X-PS-Pane: 1` (a text body,
 * the picture, no body). A page on another site can send neither without the browser asking
 * first, so with no adminAuth a page the person happens to open cannot change the scene or save.
 */
import { createWriteStream, existsSync, mkdirSync, openSync, closeSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import * as poseSolve from '../pscom/pose-solve.js';
import { parseAnchor, parseLatLon } from '../pscom/geo-frame.js';
import {
  contentTypeOf, fetchCatalogBundleFile, listMachines, resolveBundle, resolveListed, serveBundleFile,
} from '../core/machines.js';
import { isRecordRef, Offline, Refused, SignIn } from '../core/pscom-client.js';
import { pending, removeCopy } from '../core/unsent.js';
import { isFileBackground, type Scene } from '../core/stream.js';
import { checkCamera, checkFixedSite } from '../core/scene-camera.js';
import { backgroundKind, KIND_HEAD_BYTES, mediaKind, type BackgroundKind } from '../core/background-kind.js';
import { floorFromPoints, type Point3 } from '../pscom/bg3d/floor-points.js';
import { usdOutsideRefsOfFile } from '../core/usd-refs.js';
import { floorOfFrame, isFrameFile, readFrame, writeFrame } from './background-frame.js';
import { createHash } from 'node:crypto';
import { Busy, type Hub } from './hub.js';
import { FEED_FRAME_BYTES, jpegSize } from '../core/frames.js';
import { Answer, createActions, NAME, PLAIN, plainOf, WORDS, type Actions, type PlainJa } from './actions.js';
import { episodeRecord, listEpisodes, NoEpisode } from './trials.js';

export { WORDS };

type Json = Record<string, any>;
type FetchLike = (url: string, init?: any) => Promise<any>;

export interface RouteOptions {
  /** Where the built pane (index.html and its module) is. */
  paneDir: string;
  cacheRoot?: string;
  fetchImpl?: FetchLike;
  /** What the routes do to the scene, the stream and the records (shared with the MCP tools); made here when not given. */
  actions?: Actions;
  /** The most bytes of a background: a picture or a video (`media`), a 3DGS or a USD (`scene`). Tests make them small. */
  backgroundLimits?: { media: number; scene: number };
}

export const JSON_LIMIT = 20 * 1024 * 1024;
export const BACKGROUND_LIMIT = 50 * 1024 * 1024;
/** A 3DGS or a USD background may be this large (the owner, 2026-12-10); a picture or a video stays at BACKGROUND_LIMIT. */
export const SCENE_FILE_LIMIT = 1024 * 1024 * 1024;

// TypeScript reads the copied JS's options and answers too narrowly (its defaults are null): typed loosely here
const { floorFromClicks, floorScaleFromEdge, poseFromFloorQuad } = poseSolve as unknown as Record<string, (...args: any[]) => any>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The whole body, or null as soon as it is longer than `limit` (or says so in Content-Length):
 * reading stops there, and the caller answers with `refuseTooLarge`, which closes the connection.
 */
export function readBody(req: any, limit: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers?.['content-length']) > limit) { resolve(null); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        settled = true;
        req.off('data', onData);
        req.pause();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => { if (!settled) { settled = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (e: Error) => { if (!settled) { settled = true; reject(e); } });
  });
}

/** How long the refused sender is given to read the 413 before the connection is cut. */
export const REFUSED_GRACE_MS = 1000;

/**
 * 413, and none of the rest of the body is read. Once the answer is out the connection is half
 * closed (the sender reads the 413 and the end), the request stays paused (what is still sent
 * waits in the network buffers, then the sender is held back), and the connection is cut after
 * REFUSED_GRACE_MS. Cutting it at once would throw the 413 away on the sender's side with the
 * unread bytes (a reset), so the person would see a broken connection instead of the reason.
 * `body` is the answer (the MCP route answers in JSON-RPC).
 */
export function refuseTooLarge(req: any, res: any, error: string, body: Json = { error, message: wordsFor(error), reason: 'too-large' }): void {
  refuseUnread(req, res, 413, body);
}

/** Answer `status` with `body` and read none of the rest of the body: refuseTooLarge's way, for any refusal. */
function refuseUnread(req: any, res: any, status: number, body: Json): void {
  req.pause();
  const socket = req.socket;
  res.on('finish', () => {
    socket?.end?.();
    const cut = setTimeout(() => req.destroy(), REFUSED_GRACE_MS);
    cut.unref?.(); // never keeps Node-RED from stopping
  });
  res.status(status).json(body);
}

let uploads = 0;

type Received = { ok: true; kind: BackgroundKind; tmp: string; bytes: number; sha256: string } | { ok: false; status: 413 | 415; kind: BackgroundKind | null };

/** What an upload is by its first bytes, and how large it may be; null for what is not taken. */
type Classify = (head: Buffer) => { kind: BackgroundKind; limit: number } | null;
const classifyBackground = (limits: { media: number; scene: number }): Classify => (head) => {
  const kind = backgroundKind(head);
  return kind ? { kind, limit: kind.kind === 'still' || kind.kind === 'video' ? limits.media : limits.scene } : null;
};

/** A collision mesh (splat-transform's .collision.glb) may be this large. */
export const COLLISION_FILE_LIMIT = 200 * 1024 * 1024;
/** Whether the first bytes are a binary glTF 2 (its 12-byte header: "glTF", version 2). */
const isGlb = (head: Buffer): boolean => head.length >= 12 && head.toString('latin1', 0, 4) === 'glTF' && head.readUInt32LE(4) === 2;
/** A 3DGS's collision mesh is kept by the 3DGS file itself (its sha256), not its name, as a frame is. */
const collisionFileName = (splatSha256: string): string => `${splatSha256}.collision.glb`;
const isCollisionFile = (file: string): boolean => file.endsWith('.collision.glb');

/**
 * A background file as it comes, written to a temporary file in `dir` (never held whole: a 3DGS
 * or a USD may be 1 GB). Its first bytes (KIND_HEAD_BYTES) say what it is (backgroundKind), and
 * that decides its limit: `media` for a picture or a video, `scene` for a 3DGS or a USD. Refused
 * (415 for what is none of them, 413 past the limit), reading stops and the temporary file goes.
 */
function receiveBackground(req: any, dir: string, classify: Classify): Promise<Received> {
  return new Promise((resolve, reject) => {
    const tmp = join(dir, `.${process.pid}-${++uploads}.upload`);
    let head: Buffer[] = [];
    let headBytes = 0;
    let kind: BackgroundKind | null = null;
    let limit = 0;
    let size = 0;
    let out: ReturnType<typeof createWriteStream> | null = null;
    let settled = false;
    const hash = createHash('sha256');
    const stop = () => { req.off('data', onData); req.off('end', onEnd); };
    const fail = (status: 413 | 415) => {
      if (settled) return;
      settled = true;
      stop();
      req.pause();
      const gone = () => rmSync(tmp, { force: true });
      if (out) { out.once('close', gone); out.destroy(); } else gone();
      resolve({ ok: false, status, kind });
    };
    const broke = (e: Error) => {
      if (settled) return;
      settled = true;
      stop();
      out?.destroy();
      rmSync(tmp, { force: true });
      reject(e);
    };
    const decide = (): boolean => {
      const what = classify(Buffer.concat(head));
      if (!what) { fail(415); return false; }
      kind = what.kind;
      limit = what.limit;
      if (size > limit) { fail(413); return false; }
      mkdirSync(dir, { recursive: true });
      out = createWriteStream(tmp);
      out.on('error', broke);
      for (const chunk of head) { hash.update(chunk); out.write(chunk); }
      head = [];
      return true;
    };
    function onData(chunk: Buffer): void {
      size += chunk.length;
      if (!kind) {
        head.push(chunk);
        headBytes += chunk.length;
        if (headBytes < KIND_HEAD_BYTES || !decide()) return;
        if (size > limit) fail(413);
        return;
      }
      if (size > limit) { fail(413); return; }
      hash.update(chunk);
      if (!out!.write(chunk)) { req.pause(); out!.once('drain', () => { if (!settled) req.resume(); }); }
    }
    function onEnd(): void {
      if (settled) return;
      if (!kind && !decide()) return;
      settled = true;
      stop();
      out!.end(() => resolve({ ok: true, kind: kind!, tmp, bytes: size, sha256: hash.digest('hex') }));
    }
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', broke);
  });
}

/** The refusal of a USD naming other files: the first 3 named, how many more. */
function usdRefsAnswer(files: string[]): Answer {
  const shown = files.slice(0, 3);
  const more = files.length - shown.length;
  const ja = shown.join('、') + (more ? ` ほか ${more} つ` : '');
  const en = shown.join(', ') + (more ? ` and ${more} more` : '');
  return new Answer(422, { ja: PLAIN.usdRefs.ja.replace('{files}', ja), en: PLAIN.usdRefs.en.replace('{files}', en) }, 'usd-refs', { files });
}

/** The words of a refusal in both languages (`message: {ja, en}`), for the pane to pick one; `error` stays Japanese. */
const wordsFor = (japanese: string): { ja: string; en: string } => plainOf(japanese);

/** Only the pane writes: a JSON body, or the pane's own header (see the top of this file). */
export function fromPane(req: any, res: any, next: () => void): void {
  const type = String(req.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (req.headers?.['x-ps-pane'] === '1' || type === 'application/json') { next(); return; }
  res.status(403).json({ error: WORDS.notPane, message: PLAIN.notPane, reason: 'not-pane' });
}

/** `req.body` as an object: the one Node-RED read, else read here (up to 20 MB). */
export function jsonBody(req: any, res: any, next: () => void): void {
  if (req._body) {
    if (!isObject(req.body)) { res.status(400).json({ error: WORDS.notJson, message: PLAIN.notJson, reason: 'not-json' }); return; }
    next();
    return;
  }
  readBody(req, JSON_LIMIT).then((bytes) => {
    if (!bytes) { refuseTooLarge(req, res, WORDS.tooLarge); return; }
    const text = bytes.toString('utf8').trim();
    let body: unknown;
    try { body = text ? JSON.parse(text) : {}; } catch { body = null; }
    if (!isObject(body)) { res.status(400).json({ error: WORDS.notJson, message: PLAIN.notJson, reason: 'not-json' }); return; }
    req.body = body;
    req._body = true;
    next();
  }, () => res.status(400).json({ error: WORDS.notJson, message: PLAIN.notJson, reason: 'not-json' }));
}

// What a picture or a video is: in core/background-kind.ts with the 3DGS and USD kinds, given here as before
export { mediaKind };

/** A file name's most bytes in UTF-8: file systems allow 255, and Japanese takes 3 a character. */
export const NAME_MAX_BYTES = 200;

/**
 * A file name to keep the background under: the last part of what was given, without control
 * characters or leading dots, at most 100 characters and NAME_MAX_BYTES bytes (whole characters).
 */
export function safeName(given: unknown): string {
  const last = String(typeof given === 'string' ? given : '').split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const chars = [...last.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\.{2,}/g, '.').replace(/^\.+/, '').trim()].slice(0, 100);
  while (Buffer.byteLength(chars.join('')) > NAME_MAX_BYTES) chars.pop();
  const clean = chars.join('').trim();
  return clean || 'background';
}

/** The name in `X-PS-Name` (URI-encoded), or '' when there is none or it is not encoded text. */
function headerName(req: any): string {
  const raw = req.headers?.['x-ps-name'];
  if (typeof raw !== 'string') return '';
  try { return decodeURIComponent(raw); } catch { return ''; }
}

export function registerRoutes(RED: any, hub: Hub, opts: RouteOptions): void {
  const app = RED.httpAdmin;
  const read = RED.auth.needsPermission('flows.read');
  const needsWrite = RED.auth.needsPermission('flows.write');
  /** Every POST: the permission, then from the pane only. */
  const write = [needsWrite, fromPane];
  const P = '/physical-sandbox';
  const actions = opts.actions ?? createActions(hub, { cacheRoot: opts.cacheRoot, fetchImpl: opts.fetchImpl });
  const { roots, catalog } = actions;
  const limits = opts.backgroundLimits ?? { media: BACKGROUND_LIMIT, scene: SCENE_FILE_LIMIT };
  const warn = (text: string) => RED.log?.warn?.(text);

  const handle = (fn: (req: any, res: any) => Promise<void> | void) => async (req: any, res: any) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof Answer) { res.status(e.status).json({ error: e.message, message: e.words, reason: e.reason, ...e.extra }); return; }
      RED.log?.warn?.(`physical-sandbox: ${req.method} ${req.path}: ${(e as Error)?.stack ?? e}`);
      if (!res.headersSent) res.status(500).json({ error: String((e as Error)?.message ?? e), reason: 'failed' });
    }
  };

  const catalogFile = (ref: string, rel: string) => {
    const token = hub.client.bearer();
    return fetchCatalogBundleFile(ref, rel, { ...catalog, token, fetchImpl: actions.catalogFetchFor(ref, token) });
  };

  // ---- the pane page ----

  // The page and its code ask for no permission, as Node-RED's editor files do: they are static and
  // carry nothing of the person's, and a page loaded in an iframe or a window cannot send a token
  // (it would have to sit in the address). The page then sends the token with every data request.
  // Only the editor (same origin) may frame the pane: another site cannot put it under its own page.
  const paneFile = {
    dotfiles: 'allow',
    headers: { 'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'self'" },
  };

  app.get(`${P}/pane`, handle((req, res) => {
    const page = join(opts.paneDir, 'index.html');
    if (!existsSync(page)) throw new Answer(404, WORDS.noPane, 'no-pane');
    res.sendFile(page, paneFile);
  }));

  app.get(/^\/physical-sandbox\/pane\/static\/(.+)$/, handle((req, res) => {
    const rel = String(req.params[0]);
    const parts = rel.split('/');
    if (parts.some((p) => p === '' || p === '.' || p === '..' || p.includes('\\') || p.includes('\0'))) throw new Answer(404, WORDS.noPane, 'not-found');
    let rootReal: string; let file: string;
    try {
      rootReal = realpathSync(opts.paneDir);
      file = realpathSync(join(opts.paneDir, ...parts));
    } catch { throw new Answer(404, WORDS.noPane, 'not-found'); }
    if (!file.startsWith(rootReal + sep) || !statSync(file).isFile()) throw new Answer(404, WORDS.noPane, 'not-found');
    res.sendFile(file, paneFile);
  }));

  // ---- the scene ----

  app.get(`${P}/scene`, read, handle((req, res) => { res.json(hub.scene()); }));

  app.post(`${P}/scene/background`, write, handle(async (req, res) => {
    // What the pane asked for (X-PS-Want: media, splat, usd) picks the words of a refusal and the
    // limit a Content-Length is held to before anything is read; what the file is, its bytes say
    const want = String(req.headers?.['x-ps-want'] ?? '');
    const wantsScene = want === 'splat' || want === 'usd';
    const notIt = want === 'splat' ? WORDS.notSplat : want === 'usd' ? WORDS.notUsd : WORDS.notPicture;
    if (req._body) throw new Answer(415, notIt, 'not-picture'); // a form or JSON is not a background
    if (Number(req.headers?.['content-length']) > (wantsScene ? limits.scene : limits.media)) {
      refuseTooLarge(req, res, wantsScene ? WORDS.sceneFileTooLarge : WORDS.backgroundTooLarge);
      return;
    }
    const got = await receiveBackground(req, hub.dirs.backgrounds, classifyBackground(limits));
    if (!got.ok) {
      const media = !got.kind || got.kind.kind === 'still' || got.kind.kind === 'video';
      const error = got.status === 415 ? notIt : media ? WORDS.backgroundTooLarge : WORDS.sceneFileTooLarge;
      const body = { error, message: wordsFor(error), reason: got.status === 415 ? 'not-picture' : 'too-large' };
      if (req.complete) res.status(got.status).json(body);
      else refuseUnread(req, res, got.status, body);
      return;
    }
    const kind = got.kind.kind;
    // A USD must be one file: one naming files outside it is refused, naming them, and goes
    if (kind === 'usd') {
      let files: string[];
      try { files = usdOutsideRefsOfFile(got.tmp); } catch { files = []; }
      if (files.length) { rmSync(got.tmp, { force: true }); throw usdRefsAnswer(files); }
    }
    const name = safeName(headerName(req));
    renameSync(got.tmp, join(hub.dirs.backgrounds, name));
    // A 3DGS or a USD is no picture: a camera solved on one does not look into it, and a floor
    // decided on one does not stand in it. Its own floor is its frame's (this very file's, decided
    // before); with none, a record's floor (opened) stays
    let scene;
    if (kind === 'splat' || kind === 'usd') {
      const fingerprint = { sha256: got.sha256, bytes: got.bytes };
      const frame = readFrame(hub.dirs.backgrounds, name, fingerprint, warn);
      const floor = frame ? floorOfFrame(frame) : hub.floorIsKnown() ? hub.scene().floor : null;
      scene = hub.setScene({ background: { kind, name, ...fingerprint }, camera: null, floor, ...(frame ? { siteFrameId: null } : {}) });
    } else {
      scene = hub.setScene({ background: { kind, name } });
    }
    // Only the backgrounds in use are kept: this one, and those of the other flow tabs' scenes
    // (an upload still coming in is a dot file, and is left to its own request; the frames stay)
    const used = new Set(hub.backgroundsInUse());
    for (const other of readdirSync(hub.dirs.backgrounds)) {
      if (!used.has(other) && !other.endsWith('.upload') && !isFrameFile(other) && !isCollisionFile(other)) rmSync(join(hub.dirs.backgrounds, other), { force: true });
    }
    res.json({ background: scene.background });
  }));

  // A 3DGS's collision mesh (splat-transform --collision-mesh, 2026-12-11): what a robot hits in it
  // and the surfaces it can be put on. Kept beside the backgrounds by the 3DGS's own sha256, kept
  // when the background changes (as frames are), never in a record. The pane checks it matches first
  const collisionLimit = opts.backgroundLimits ? Math.min(COLLISION_FILE_LIMIT, opts.backgroundLimits.scene) : COLLISION_FILE_LIMIT;
  const splatShown = () => {
    const bg = hub.scene().background;
    return bg?.kind === 'splat' && typeof bg.sha256 === 'string' ? bg.sha256 : null;
  };
  app.post(`${P}/scene/background-collision`, write, handle(async (req, res) => {
    const sha = splatShown();
    if (!sha) throw new Answer(409, WORDS.collisionNeedsSplat, 'not-splat');
    if (req._body) throw new Answer(415, WORDS.notCollisionMesh, 'not-collision-mesh');
    if (Number(req.headers?.['content-length']) > collisionLimit) { refuseTooLarge(req, res, WORDS.collisionTooLarge); return; }
    const got = await receiveBackground(req, hub.dirs.backgrounds, (head) => (isGlb(head) ? { kind: { kind: 'collision' } as any, limit: collisionLimit } : null));
    if (!got.ok) {
      const error = got.status === 415 ? WORDS.notCollisionMesh : WORDS.collisionTooLarge;
      const body = { error, message: wordsFor(error), reason: got.status === 415 ? 'not-collision-mesh' : 'too-large' };
      if (req.complete) res.status(got.status).json(body);
      else refuseUnread(req, res, got.status, body);
      return;
    }
    renameSync(got.tmp, join(hub.dirs.backgrounds, collisionFileName(sha)));
    res.json({ bytes: got.bytes });
  }));
  app.get(`${P}/scene/background-collision`, read, handle((req, res) => {
    const sha = splatShown();
    const file = sha ? join(hub.dirs.backgrounds, collisionFileName(sha)) : null;
    if (!file || !existsSync(file)) { res.status(204).end(); return; }
    res.type('model/gltf-binary');
    res.sendFile(file, { dotfiles: 'allow', headers: { 'Cache-Control': 'no-store' } });
  }));

  app.get(`${P}/scene/background`, read, handle((req, res) => {
    const bg = hub.scene().background;
    // A public background is drawn by the pane from its place: there is no file to send
    const file = isFileBackground(bg) ? join(hub.dirs.backgrounds, bg.name) : null;
    if (!file || !existsSync(file)) throw new Answer(404, WORDS.noBackground, 'no-background');
    const head = Buffer.alloc(16);
    const fd = openSync(file, 'r');
    try { readSync(fd, head, 0, 16, 0); } finally { closeSync(fd); }
    res.type(mediaKind(head)?.type ?? 'application/octet-stream');
    res.sendFile(file, { dotfiles: 'allow', headers: { 'Cache-Control': 'no-store' } });
  }));

  // Where the 3D background stands on the site (its .frame.json), when its floor was decided on it; 204 when not
  app.get(`${P}/scene/background-frame`, read, handle((req, res) => {
    const bg = hub.scene().background;
    const frame = bg && (bg.kind === 'splat' || bg.kind === 'usd') && bg.sha256 && finite(bg.bytes)
      ? readFrame(hub.dirs.backgrounds, bg.name, { sha256: bg.sha256, bytes: bg.bytes as number }, warn) : null;
    // None is no fault (a floor not decided yet): nothing, so the browser logs no failed load
    if (!frame) { res.set('Cache-Control', 'no-store').status(204).end(); return; }
    res.set('Cache-Control', 'no-store').json(frame);
  }));

  // A public background (PS.com geo-background.js, 2026-11-26): `{text: "lat, lon"}` or
  // `{lat, lon}`, drawn by the pane round the site's origin with +x to the east; `{off: true}` takes
  // it away. A camera solved on a picture does not look at a town: the orbit camera comes back.
  app.post(`${P}/scene/background-geo`, write, jsonBody, handle((req, res) => {
    const body = isObject(req.body) ? req.body : {};
    if (body.off === true) {
      if (hub.scene().background?.kind === 'geo') hub.setScene({ background: null });
      res.json({ background: hub.scene().background });
      return;
    }
    const place = typeof body.text === 'string' ? parseLatLon(body.text) : parseAnchor({ lat: body.lat, lon: body.lon });
    if (!place) throw new Answer(400, WORDS.badGeoPlace, 'bad-place');
    const scene = hub.setScene({ background: { kind: 'geo', lat: place.lat, lon: place.lon, bearingDeg: 90 }, camera: null });
    res.json({ background: scene.background });
  }));

  // 「背景を外す」 (2026-12-13): whatever the background is (a picture, a video, a 3D file, a town, the
  // camera), it is taken away. The floor stays; a camera solved on a picture or a video goes with it
  app.post(`${P}/scene/background-off`, write, jsonBody, handle((req, res) => {
    const shown = hub.scene().background;
    if (shown) hub.setScene({ background: null, ...(shown.kind === 'still' || shown.kind === 'video' ? { camera: null } : {}) });
    res.json({ background: hub.scene().background });
  }));

  // This computer's camera as the background (PS.com 「カメラを使う」, 2026-12-12): `{on: true}` or
  // `{off: true}`. Nothing of the camera comes here: each pane opens the camera of its own computer.
  // The floor and the camera solved stay (as with a new picture): a camera on a stand is decided once
  app.post(`${P}/scene/background-camera`, write, jsonBody, handle((req, res) => {
    const body = isObject(req.body) ? req.body : {};
    if (body.off === true) {
      if (hub.scene().background?.kind === 'camera') hub.setScene({ background: null });
    } else if (body.on === true) {
      hub.setScene({ background: { kind: 'camera' } });
    } else throw new Answer(400, WORDS.badCameraBackground, 'bad-camera');
    res.json({ background: hub.scene().background });
  }));

  // The site whose messages the scene takes: `{site}`, or the plugin's own with none (「現地をもとに戻す」)
  app.post(`${P}/scene/site`, write, jsonBody, handle((req, res) => { res.json(actions.setSite(req.body)); }));

  app.post(`${P}/scene/floor`, write, jsonBody, handle((req, res) => {
    if (req.body?.points !== undefined) { floorOnPoints(req.body, res); return; }
    const { pixels, edgesM, width, height } = req.body;
    const clicks = Array.isArray(pixels) && pixels.length === 4 && pixels.every((p) => isObject(p) && finite(p.u) && finite(p.v))
      ? pixels.map((p: Json) => ({ u: p.u, v: p.v })) : null;
    if (!clicks || !(finite(width) && width > 0 && finite(height) && height > 0)) throw new Answer(400, WORDS.badFloor, 'bad-floor');
    const size = { width, height };
    const refused = (reason: unknown, mirrored: PlainJa = WORDS.reversed) => reason === 'mirrored'
      ? new Answer(422, mirrored, 'mirrored') : new Answer(422, WORDS.flat, 'flat');
    const scene = hub.scene();

    // The opened record's floor: its corners, in its order (clicked the other way round is refused)
    if (hub.floorIsKnown() && scene.floor) {
      const solved = poseFromFloorQuad(clicks, scene.floor.corners, { ...size, allowMirror: false });
      if (!solved?.extr) throw refused(solved?.reason);
      hub.setScene({ camera: { intr: solved.intr, extr: solved.extr }, ...dropFixedSite() });
      res.json({ residualPx: solved.residualPx, residualM: solved.residualM ?? null, mirrored: false, edgesM: scene.floor.edgesM, derived: false, camera: { intr: solved.intr, extr: solved.extr }, floor: hub.scene().floor });
      return;
    }

    // A new floor: the lens and the depth from the clicks, then the camera. Clicked the other way
    // round (anticlockwise on the picture: the camera would be under the floor) it is refused, so
    // corner 1→2 always runs along +x with the floor on its +y side
    if (!(Array.isArray(edgesM) && edgesM.length === 2 && edgesM.every((e) => finite(e) && e > 0))) throw new Answer(400, WORDS.badFloor, 'bad-floor');
    const [edge12M, typed23M] = edgesM as [number, number];
    const found = floorFromClicks(clicks, edge12M, { ...size, edge23M: typed23M });
    if (!found || !('intr' in found) || !found.intr) throw refused(null);
    const solved = poseFromFloorQuad(clicks, floorScaleFromEdge(clicks, edge12M, found.edge23M), { ...size, intr: found.intr, allowMirror: false });
    if (!solved?.extr) throw refused(solved?.reason, WORDS.newReversed);
    const edge23M = Math.round(found.edge23M * 1000) / 1000;
    hub.setScene({
      camera: { intr: solved.intr, extr: solved.extr },
      floor: { corners: solved.siteCorners.map(({ x, y, z }: Json) => ({ x, y, z })), edgesM: [edge12M, edge23M] },
      siteFrameId: null,
      fixedSite: undefined,
    });
    res.json({
      residualPx: solved.residualPx, residualM: solved.residualM ?? null, mirrored: solved.mirrored, edgesM: [edge12M, edge23M], derived: found.derived,
      camera: { intr: solved.intr, extr: solved.extr }, floor: hub.scene().floor,
    });
  }));

  /** The fixed points decided on the camera before are not this camera's: they go, and the site they named. */
  function dropFixedSite(): { fixedSite?: undefined; siteFrameId?: null } {
    const scene = hub.scene();
    if (!scene.fixedSite) return {};
    return { fixedSite: undefined, ...(scene.siteFrameId === scene.fixedSite.id ? { siteFrameId: null } : {}) };
  }

  const onPicture = () => {
    const kind = hub.scene().background?.kind;
    return kind === 'still' || kind === 'video' || kind === 'camera';
  };

  // A camera solved in the pane, taken as it is (PS.com video-view.js's line-up by eye, eyeCamera;
  // 2026-12-12): `{camera: {intr, extr}, floor?: {corners, edgesM}}`, on a picture background only.
  // The fixed points decided on the camera before go with it (they were not decided on this one)
  app.post(`${P}/scene/camera`, write, jsonBody, handle((req, res) => {
    const body = isObject(req.body) ? req.body : {};
    const camera = checkCamera(body.camera);
    if (!camera) throw new Answer(400, WORDS.badCamera, 'bad-camera');
    let floor: Scene['floor'] | undefined;
    if (body.floor !== undefined && body.floor !== null) {
      const f = body.floor;
      const point = (c: unknown) => isObject(c) && finite(c.x) && finite(c.y) && finite(c.z);
      if (!isObject(f) || !Array.isArray(f.corners) || f.corners.length !== 4 || !f.corners.every(point)
        || !Array.isArray(f.edgesM) || f.edgesM.length !== 2 || !f.edgesM.every((e: unknown) => finite(e) && e > 0)) {
        throw new Answer(400, WORDS.badCamera, 'bad-camera');
      }
      floor = { corners: f.corners.map(({ x, y, z }: Json) => ({ x, y, z })), edgesM: [f.edgesM[0], f.edgesM[1]] };
    }
    if (!onPicture()) throw new Answer(409, WORDS.cameraNeedsPicture, 'not-picture');
    hub.setScene({ camera, ...(floor ? { floor, siteFrameId: null, fixedSite: undefined } : dropFixedSite()) });
    res.json({ camera: hub.scene().camera, floor: hub.scene().floor });
  }));

  // The fixed points (基準点) decided in the pane on the scene's camera (PS.com fixed-points-view.js;
  // 2026-12-12): `{site}`, site-registry.js's site file, refused when it carries a pixel; the
  // scene's siteFrameId names it from then on (a record saved says where it was lined up).
  // `{off: true}` takes it away. Their small pictures never come here: they stay in the browser
  app.post(`${P}/scene/fixed-site`, write, jsonBody, handle((req, res) => {
    const body = isObject(req.body) ? req.body : {};
    if (body.off === true) {
      hub.setScene(dropFixedSite());
      res.json({ fixedSite: null });
      return;
    }
    const site = checkFixedSite(body.site);
    if (!site) throw new Answer(400, WORDS.badFixedSite, 'bad-site');
    if (!onPicture() || !hub.scene().camera) throw new Answer(409, WORDS.cameraNeedsPicture, 'not-picture');
    hub.setScene({ fixedSite: site, siteFrameId: site.id });
    res.json({ fixedSite: hub.scene().fixedSite });
  }));

  /**
   * 「床を決定」 on a 3DGS or a USD: `{points, edgesM, eye}`, the 4 corners clicked as points of the
   * file and the eye they were clicked from (core/floor-points.ts). Answered as the picture's floor
   * is, refused with its words (and notPlane); the frame is written beside the file.
   */
  function floorOnPoints(body: Json, res: any): void {
    const scene = hub.scene();
    const bg = scene.background;
    if (!bg || (bg.kind !== 'splat' && bg.kind !== 'usd') || !bg.sha256 || !finite(bg.bytes)) throw new Answer(400, WORDS.badFloor, 'bad-floor');
    const known = hub.floorIsKnown() && scene.floor ? { corners: scene.floor.corners, edgesM: scene.floor.edgesM } : undefined;
    const found = floorFromPoints(body.points as Point3[], body.edgesM, { eye: body.eye, known });
    if ('refused' in found) {
      if (found.refused === 'bad') throw new Answer(400, WORDS.badFloor, 'bad-floor');
      if (found.refused === 'notPlane') throw new Answer(422, WORDS.notPlane, 'not-plane');
      throw new Answer(422, found.refused === 'reversed' || known ? WORDS.reversed : WORDS.newReversed, 'mirrored');
    }
    writeFrame(hub.dirs.backgrounds, bg.name, {
      v: 1, matrix: found.matrix, points: (body.points as Point3[]).map(({ x, y, z }) => ({ x, y, z })),
      edgesM: found.edgesM, sha256: bg.sha256, bytes: bg.bytes as number,
    });
    hub.setScene(known ? { camera: null } : { camera: null, floor: { corners: found.corners, edgesM: found.edgesM }, siteFrameId: null });
    res.json({ edgesM: found.edgesM, derived: !known });
  }

  app.post(`${P}/scene/place`, write, jsonBody, handle(async (req, res) => { res.json(await actions.place(req.body)); }));
  app.post(`${P}/scene/remove`, write, jsonBody, handle((req, res) => { res.json(actions.remove(req.body)); }));
  app.post(`${P}/scene/render`, write, jsonBody, handle((req, res) => { res.json(actions.render(req.body)); }));
  // A pane found a robot in a building or street furniture of the background (it has the shapes;
  // the hub has none): `{name, kind: 'building' | 'furniture' | 'object' | null, at}` (object: a thing of a USD background). Only these three facts
  // come: nothing of the map or the picture
  app.post(`${P}/scene/solid-hit`, write, jsonBody, handle((req, res) => {
    const { name, kind, at } = req.body ?? {};
    res.json(hub.solidHit({ name, kind, at }));
  }));
  app.post(`${P}/scene/goto`, write, jsonBody, handle(async (req, res) => { res.json(await actions.goto(req.body)); }));


  // ---- robots ----

  app.get(`${P}/machines`, read, handle(async (req, res) => {
    const { machines, offline } = await listMachines({ ...catalog, ...roots, token: hub.client.bearer() });
    actions.noteListed(machines);
    res.json({ offline, machines: machines.map((row) => ({ ...row, bundle: resolveListed(row, roots) })) });
  }));

  app.get(`${P}/bundles/resolve`, read, handle(async (req, res) => {
    const product = String(req.query?.product ?? '');
    try {
      res.json(await resolveBundle(product, { ...catalog, ...roots, token: hub.client.bearer() }));
    } catch (e) {
      throw new Answer(404, WORDS.noProduct, 'no-product', { detail: String((e as Error)?.message ?? e) });
    }
  }));

  app.get(/^\/physical-sandbox\/bundles\/(local|cache|catalog)\/(.+)$/, read, handle(async (req, res) => {
    const source = String(req.params[0]);
    const rest = String(req.params[1]);
    if (source === 'catalog') {
      const parts = rest.split('/');
      const got = parts.length >= 4 ? await catalogFile(parts.slice(0, 3).join('/'), parts.slice(3).join('/')) : null;
      if (!got) throw new Answer(404, WORDS.noProduct, 'not-found');
      res.set({ 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' }); // a catalog version never changes
      res.type(got.contentType).send(got.bytes);
      return;
    }
    const file = serveBundleFile(source, rest, roots);
    if (!file) throw new Answer(404, WORDS.noProduct, 'not-found');
    // The type of what it is (bundle.json, a picture, a mesh's bytes), never guessed by the browser
    res.type(contentTypeOf(file));
    res.sendFile(file, { dotfiles: 'allow', headers: { 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' } });
  }));

  // ---- PS.com's lists, for 配置 (2026-12-14; the design's 7 節「ペイン」) ----

  // The signed-in account's lists: `{ signedIn, lists, auto }`; signed out none, offline `offline: true`
  app.get(`${P}/lists`, read, handle(async (_req, res) => {
    if (!hub.client.status().signedIn) { res.json({ signedIn: false, lists: [], auto: [] }); return; }
    try {
      const { lists, auto } = await hub.client.lists();
      res.json({ signedIn: true, lists, auto });
    } catch (e) {
      if (e instanceof Offline) { res.json({ signedIn: true, lists: [], auto: [], offline: true }); return; }
      if (e instanceof SignIn) { hub.refreshStatus(); res.json({ signedIn: false, lists: [], auto: [] }); return; }
      throw e;
    }
  }));

  // One list opened: `{ list, items }` (each item's status and the ref it is placed by)
  app.get(`${P}/lists/:id`, read, handle(async (req, res) => {
    try {
      res.json(await hub.client.openList(String(req.params.id)));
    } catch (e) {
      if (e instanceof Offline) { res.json({ items: [], offline: true }); return; }
      if (e instanceof SignIn) { hub.refreshStatus(); res.status(401).json({ error: 'signin' }); return; }
      if (e instanceof Refused) { res.status(e.status === 404 ? 404 : 400).json({ error: e.code }); return; }
      throw e;
    }
  }));

  // ---- PS.com's records ----

  // マイカタログ of the pane (2026-12-15, as psbx's stage hub): the signed-in person's own PS.com records,
  // newest first, `{signedIn, rows: [{ref, version, title?}]}`. Signed out, PS.com away or refusing: none
  app.get(`${P}/records/mine`, read, handle(async (req, res) => {
    const { signedIn, handle: mine } = hub.client.status();
    res.set('Cache-Control', 'no-store');
    if (!signedIn || !mine) { res.json({ signedIn: false, rows: [] }); return; }
    let found;
    try {
      found = await hub.client.searchRecords({ mine: true, limit: 500 });
    } catch (e) {
      if (e instanceof SignIn) { hub.refreshStatus(); res.json({ signedIn: false, rows: [] }); return; } // the token was refused
      if (e instanceof Offline || e instanceof Refused) { res.json({ signedIn: true, rows: [] }); return; }
      throw e;
    }
    const rows = found.filter((r) => r.handle === mine && isRecordRef(`${r.ref}:${r.version}`)).map((r) => {
      const title = r.display.ja || r.display.en;
      return { ref: r.ref, version: r.version, ...(title ? { title } : {}) };
    });
    res.json({ signedIn: true, rows });
  }));

  // PS.com の公開記録 of the pane (2026-12-15, the owner): PS.com's public records found by words (a name, a
  // title, a tag), newest first, 20 at most: `{rows: [{ref, version, title?, updated}]}`. Asked as no one
  // in particular, so one's own private records are not among them; no words, PS.com is not asked
  app.get(`${P}/records/search`, read, handle(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const q = typeof req.query?.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    if (!q) { res.json({ rows: [] }); return; }
    let found;
    try {
      found = await hub.client.searchRecords({ q, limit: 20, anyone: true });
    } catch (e) {
      if (e instanceof Offline) { res.json({ rows: [], offline: true }); return; }
      if (e instanceof Refused || e instanceof SignIn) { res.json({ rows: [] }); return; }
      throw e;
    }
    const rows = found.filter((r) => isRecordRef(`${r.ref}:${r.version}`)).map((r) => {
      const title = r.display.ja || r.display.en;
      return { ref: r.ref, version: r.version, ...(title ? { title } : {}), updated: r.updated };
    });
    res.json({ rows });
  }));

  // A record of PS.com by its name, read for the pane to compare (`?ref=handle/name[:version]`):
  // `{record, ref, version, latest, own}`; nothing is opened or played
  app.get(`${P}/records/get`, read, handle(async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await actions.fetchRecord(typeof req.query?.ref === 'string' ? req.query.ref : ''));
  }));

  // ---- the stream ----

  app.post(`${P}/stream/play`, write, jsonBody, handle(async (req, res) => { res.json(await actions.play(req.body)); }));

  app.post(`${P}/stream/stop`, write, handle((req, res) => { hub.stop(); res.json({ status: hub.status() }); }));
  // Go on after a stopAll pause (the stopped robots stay stopped)
  app.post(`${P}/stream/resume`, write, handle((req, res) => { hub.resume(); res.json({ status: hub.status() }); }));
  app.post(`${P}/stream/clear`, write, handle(async (req, res) => { res.json(await actions.clear()); }));

  // ---- saving ----

  app.post(`${P}/record/save`, write, jsonBody, handle(async (req, res) => { res.json(await actions.save(req.body)); }));

  // The opened record itself, for the pane to compare another with (「比べる」, 2026-12-13: the numbers
  // are worked out in the pane); nothing (204) when none is opened
  app.get(`${P}/record/opened`, read, handle((req, res) => {
    const opened = hub.openedRecord();
    if (!opened) { res.set('Cache-Control', 'no-store').status(204).end(); return; }
    const source = 'ref' in opened ? { ref: opened.ref, version: opened.version, own: opened.own } : { file: opened.file };
    res.set('Cache-Control', 'no-store').json({ record: opened.record, source });
  }));

  // ---- the trials run on this computer (ps trial, psbx): psbx's stage hub's routes (2026-12-15) ----

  // The episodes of the trial folders (the default one, then each deployed ps trial node's)
  app.get(`${P}/trials`, read, handle((req, res) => {
    res.set('Cache-Control', 'no-store').json({ episodes: listEpisodes(hub.trialFolders()) });
  }));

  // One episode as a record, for the pane to compare (`?trial=<name>&episode=<n>`): nothing is opened or played
  app.get(`${P}/trials/record`, read, handle((req, res) => {
    const trial = typeof req.query?.trial === 'string' ? req.query.trial : '';
    const given = typeof req.query?.episode === 'string' ? req.query.episode.trim() : '';
    const episode = /^-?\d+$/.test(given) ? Number(given) : NaN;
    try {
      res.set('Cache-Control', 'no-store').json({ record: episodeRecord(hub.trialFolders(), trial, episode), file: `${trial} #${episode}` });
    } catch (e) {
      if (e instanceof NoEpisode) throw new Answer(404, WORDS.noEpisode, 'no-record', { detail: e.message });
      throw e;
    }
  }));

  app.post(`${P}/record/export`, write, jsonBody, handle((req, res) => {
    const { name, title } = req.body;
    const stem = typeof name === 'string' && NAME.test(name) ? name : 'record';
    const words = typeof title === 'string' && title.trim() ? title.trim() : undefined;
    const { record, skipped } = hub.recordNow({ title: words });
    mkdirSync(hub.dirs.exports, { recursive: true });
    const text = JSON.stringify(record, null, 1) + '\n';
    for (let k = 1; k < 1000; k += 1) {
      const fileName = k === 1 ? `${stem}.record.json` : `${stem}-${k}.record.json`;
      const file = join(hub.dirs.exports, fileName);
      try {
        writeFileSync(file, text, { flag: 'wx' }); // never over an earlier export
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw e;
      }
      res.json({ file, name: fileName, skipped });
      return;
    }
    throw new Error('no free export name');
  }));

  app.post(`${P}/unsent/send`, write, handle(async (req, res) => { res.json(await hub.sendUnsent()); }));

  // 「ダウンロード」 on a red line (2026-12-23, growth pending 39): the kept copy as it would have gone, to
  // take out of `<userDir>` (a local robot's record goes up with psbx push). The name is matched against the copies, never used as a path
  app.get(`${P}/unsent/record`, read, handle((req, res) => {
    const name = typeof req.query?.name === 'string' ? req.query.name : '';
    const copy = pending(hub.dirs.unsent).find((p) => p.name === name);
    let record: unknown;
    try { record = copy ? JSON.parse(readFileSync(join(hub.dirs.unsent, `${copy.name}.record.json`), 'utf8')) : undefined; } catch { /* gone meanwhile */ }
    if (!copy || record === undefined) throw new Answer(404, WORDS.noUnsent, 'no-unsent');
    res.set('Cache-Control', 'no-store').json({ name: copy.name, file: `${copy.name}.record.json`, record });
  }));

  // 「取り除く」 on a red line: that kept copy's two files, not while a save or a send is under way
  app.post(`${P}/unsent/remove`, write, jsonBody, handle(async (req, res) => {
    const { name } = req.body;
    let removed: boolean;
    try {
      removed = await hub.exclusiveSave(async () => typeof name === 'string' && removeCopy(hub.dirs.unsent, name));
    } catch (e) {
      if (e instanceof Busy) throw new Answer(409, WORDS.busy, 'busy');
      throw e;
    }
    hub.refreshStatus();
    if (!removed) throw new Answer(404, WORDS.noUnsent, 'no-unsent');
    res.json({ removed: name, status: hub.status() });
  }));

  // ---- signing in ----

  app.post(`${P}/login/start`, write, handle(async (req, res) => {
    try {
      res.json(await hub.client.loginStart());
    } catch (e) {
      if (e instanceof Offline) throw new Answer(503, WORDS.offline, 'offline');
      throw e;
    }
  }));

  // A GET that keeps a token when the login is approved: a write (it only finishes a login the
  // person started with a POST, and its answer cannot be read from another site)
  app.get(`${P}/login/poll`, needsWrite, handle(async (req, res) => {
    const before = hub.client.status().signedIn;
    let status: 'pending' | 'approved' | 'expired';
    try {
      status = await hub.client.loginPoll();
    } catch (e) {
      if (e instanceof Offline) throw new Answer(503, WORDS.offline, 'offline');
      throw e;
    }
    if (status !== 'pending') hub.refreshStatus();
    if (status === 'approved' && !before) void hub.sendUnsent().catch(() => undefined);
    res.json({ status, login: hub.client.status() });
  }));

  app.get(`${P}/login/status`, read, handle((req, res) => { res.json(hub.client.status()); }));

  app.post(`${P}/login/logout`, write, jsonBody, handle((req, res) => {
    hub.client.logout();
    hub.refreshStatus();
    res.json({ login: hub.client.status() });
  }));

  // ---- the pane's picture into the flow (the ps frames nodes, 2026-12-12) ----

  // One JPEG of a pane whose person pressed 「この映像をフローに流す」, as its raw bytes (image/jpeg,
  // the pane's header), at most FEED_FRAME_BYTES. It goes only to this Node-RED's ps frames nodes,
  // never on to PS.com; with none deployed it is refused (409) and the pane stops sending
  app.post(`${P}/frames/feed`, write, handle(async (req, res) => {
    const type = String(req.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (req._body || type !== 'image/jpeg') throw new Answer(415, WORDS.feedNotJpeg, 'not-jpeg');
    if (!hub.status().feed) throw new Answer(409, WORDS.noFeed, 'no-feed');
    const bytes = await readBody(req, FEED_FRAME_BYTES);
    if (!bytes) { refuseTooLarge(req, res, WORDS.feedTooLarge); return; }
    const size = jpegSize(bytes);
    if (!size || size.width < 1 || size.height < 1) throw new Answer(415, WORDS.feedNotJpeg, 'not-jpeg');
    const taken = hub.takeFrame({ jpeg: bytes, width: size.width, height: size.height });
    if (!taken.wanted) throw new Answer(409, WORDS.noFeed, 'no-feed');
    res.json({ sent: taken.sent });
  }));

  // ---- what to do on a hit (衝突時, 2026-12-15): the pane's choice under 再生, kept in collision.json ----

  app.post(`${P}/collision/mode`, write, jsonBody, handle((req, res) => {
    try {
      hub.setCollisionMode(req.body?.mode);
    } catch (e) {
      if (e instanceof RangeError) throw new Answer(400, WORDS.badCollisionMode, 'bad-mode');
      throw e;
    }
    res.json({ status: hub.status() });
  }));

  // ---- 「エージェントに映像を渡す」 (2026-12-15, moved from the ps account node): the pane's button, kept in agent-frames.json ----

  app.post(`${P}/agent-frames`, write, jsonBody, handle((req, res) => {
    const on = req.body?.on;
    if (typeof on !== 'boolean') throw new Answer(400, WORDS.badAgentFrames, 'bad-agent-frames');
    hub.setAgentFrames(on);
    res.json({ status: hub.status() });
  }));

  // ---- the pane's tabs (2026-12-15, the owner): added, renamed, shown and removed in the pane ----

  // Read by the editor too: ps in and ps out choose their tab from these
  app.get(`${P}/tabs`, read, handle((req, res) => { res.set('Cache-Control', 'no-store').json({ tabs: hub.tabs(), shown: hub.shownTab() }); }));
  app.post(`${P}/tabs/add`, write, handle((req, res) => {
    const id = hub.addTab();
    res.json({ id, status: hub.status() });
  }));
  app.post(`${P}/tabs/rename`, write, jsonBody, handle((req, res) => {
    const { id, label } = req.body ?? {};
    if (typeof label !== 'string') throw new Answer(400, WORDS.badTabName, 'bad-tab-name');
    if (typeof id !== 'string' || !hub.renameTab(id, label)) throw new Answer(404, WORDS.noTab, 'no-tab');
    res.json({ status: hub.status() });
  }));
  app.post(`${P}/tabs/show`, write, jsonBody, handle((req, res) => {
    const id = req.body?.id;
    if (typeof id !== 'string' || !hub.showTab(id)) throw new Answer(404, WORDS.noTab, 'no-tab');
    res.json({ status: hub.status() });
  }));
  app.post(`${P}/tabs/remove`, write, jsonBody, handle((req, res) => {
    const id = req.body?.id;
    const removed = typeof id === 'string' ? hub.removeTab(id) : false;
    if (removed === 'last') throw new Answer(409, WORDS.lastTab, 'last-tab');
    if (!removed) throw new Answer(404, WORDS.noTab, 'no-tab');
    res.json({ status: hub.status() });
  }));

  // ---- what the pane is now (its site and its status): a read for scripts and tests ----

  app.get(`${P}/pane/status`, read, handle((req, res) => { res.json({ site: hub.scene().site, status: hub.status() }); }));
}
