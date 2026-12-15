// The pane's picture into the flow (2026-12-12): the ps frames node, the hub handing it the pane's
// JPEGs no sooner than it asks, the route that takes them (only JPEG, only 4 MB, only while a node is
// deployed), and the pane's side (src/pane/feed.ts): off until pressed, only while shown, one at a time.
import { test, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import psFramesNode from '../src/nodes/ps-frames.js';
import { createHub, type FeedFrame } from '../src/plugin/hub.js';
import { registerRoutes, WORDS } from '../src/plugin/routes.js';
import { readSettings } from '../src/plugin/settings.js';
import { FEED_FRAME_BYTES, feedSettings, jpegSize } from '../src/core/frames.js';
import { createFeed, FEED_GONE_MS, type FeedAnswer } from '../src/pane/feed.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';
import { catalogUnderscore } from './helpers/node-catalog.js';

const require = createRequire(import.meta.url);
const helper = require('node-red-node-test-helper');
before(() => helper.init(require.resolve('node-red')));
afterEach(async () => { await helper.unload(); });

const tmp = (): string => mkdtempSync(join(tmpdir(), 'ps-feed-'));

/** A JPEG's first bytes as far as its size: SOI, an APP0, SOF0 with the size, then EOI. */
function jpeg(width: number, height: number, pad = 0): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(pad), Buffer.from([0xff, 0xd9])]);
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function hubSetup(site = 'yard') {
  const userDir = tmp();
  const red = fakeRed({ userDir });
  const clock = fakeClock(0);
  const hub = createHub(red.RED, { userDir, settings: readSettings({ site }, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network in this test'); } });
  return { red, clock, hub, userDir };
}

test('feedSettings keeps a node\'s settings within 15 a second and 64 to 1920 px, 2 and 960 by default', () => {
  assert.deepEqual(feedSettings(undefined, undefined), { fps: 2, maxSide: 960 });
  assert.deepEqual(feedSettings('5', '640'), { fps: 5, maxSide: 640 });
  assert.deepEqual(feedSettings(60, 8000), { fps: 15, maxSide: 1920 });
  assert.deepEqual(feedSettings(0, -3), { fps: 2, maxSide: 960 });
  assert.deepEqual(feedSettings(0.01, 10), { fps: 0.1, maxSide: 64 });
  assert.deepEqual(jpegSize(jpeg(640, 360)), { width: 640, height: 360 });
  assert.equal(jpegSize(PNG), null);
});

test('the hub tells the panes while a ps frames node is deployed, at the fastest and largest asked', () => {
  const { red, hub } = hubSetup();
  assert.equal(hub.status().feed, null);
  const one = hub.useFeed('a', { fps: 2, maxSide: 960 }, () => {});
  assert.deepEqual(red.retained('ps-pane/status').feed, { fps: 2, maxSide: 960 });
  const two = hub.useFeed('b', { fps: 10, maxSide: 640 }, () => {});
  assert.deepEqual(hub.status().feed, { fps: 10, maxSide: 960 });
  one();
  assert.deepEqual(hub.status().feed, { fps: 10, maxSide: 640 });
  two();
  assert.equal(red.retained('ps-pane/status').feed, null);
  hub.close();
});

test('the hub hands each picture to every ps frames node, no sooner than each asks', () => {
  const { clock, hub } = hubSetup();
  assert.deepEqual(hub.takeFrame({ jpeg: jpeg(4, 3), width: 4, height: 3 }), { wanted: false, sent: 0 });
  const slow: FeedFrame[] = [];
  const fast: FeedFrame[] = [];
  hub.useFeed('slow', { fps: 2, maxSide: 960 }, (f) => slow.push(f));
  hub.useFeed('fast', { fps: 10, maxSide: 960 }, (f) => fast.push(f));
  const picture = { jpeg: jpeg(4, 3), width: 4, height: 3 };
  for (let i = 0; i < 50; i += 1) { hub.takeFrame(picture); clock.advance(100); } // 10 a second for 5 s
  assert.equal(fast.length, 50);
  assert.ok(slow.length >= 10 && slow.length <= 11, `2 a second, not more: ${slow.length}`);
  assert.deepEqual({ ...slow[0], jpeg: undefined }, { jpeg: undefined, width: 4, height: 3, at: 0, site: 'yard', tab: 'tab-1' });
  assert.ok(slow[1].at >= 375);
  // A picture a little early (the browser's timers) is not dropped: 3/4 of the interval is enough
  const early: FeedFrame[] = [];
  hub.useFeed('early', { fps: 1, maxSide: 960 }, (f) => early.push(f));
  hub.takeFrame(picture);
  clock.advance(760);
  hub.takeFrame(picture);
  clock.advance(100);
  hub.takeFrame(picture);
  assert.equal(early.length, 2);
  hub.close();
});

async function routeSetup() {
  const s = hubSetup('yard');
  registerRoutes(s.red.RED, s.hub, { paneDir: tmp(), cacheRoot: tmp(), fetchImpl: (async () => { throw new Error('no network'); }) as any });
  const base = await s.red.listen();
  const post = async (body: Buffer, type = 'image/jpeg', headers: Record<string, string> = { 'X-PS-Pane': '1' }) => {
    const res = await fetch(`${base}/physical-sandbox/frames/feed`, { method: 'POST', headers: { 'Content-Type': type, ...headers }, body: new Uint8Array(body) });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json };
  };
  return { ...s, post, close: async () => { s.hub.close(); await s.red.close(); } };
}

test('frames/feed takes a pane\'s JPEG for the ps frames nodes, and refuses with none, what is no JPEG, and over 4 MB', async () => {
  const s = await routeSetup();
  try {
    let r = await s.post(jpeg(320, 180));
    assert.deepEqual([r.status, r.json.error, r.json.reason, r.json.message.en], [409, WORDS.noFeed, 'no-feed', 'No ps frames node is deployed, so the picture does not go to the flow']);
    const got: FeedFrame[] = [];
    s.hub.useFeed('n', { fps: 15, maxSide: 960 }, (f) => got.push(f));
    r = await s.post(jpeg(320, 180, 10));
    assert.deepEqual([r.status, r.json], [200, { sent: 1 }]);
    assert.deepEqual([got[0].width, got[0].height, got[0].site], [320, 180, 'yard']);
    assert.ok(got[0].jpeg.equals(jpeg(320, 180, 10)));
    // Sooner than asked: taken, handed to nobody
    r = await s.post(jpeg(320, 180));
    assert.deepEqual([r.status, r.json], [200, { sent: 0 }]);
    // Not a JPEG: by its type, or by its bytes
    r = await s.post(PNG, 'image/png');
    assert.deepEqual([r.status, r.json.reason, r.json.message.en], [415, 'not-jpeg', 'Send the picture for the flow as a JPEG']);
    r = await s.post(PNG);
    assert.deepEqual([r.status, r.json.reason], [415, 'not-jpeg']);
    r = await s.post(Buffer.from('{}'), 'application/json');
    assert.equal(r.status, 415);
    // Over 4 MB: 413, unread
    r = await s.post(jpeg(320, 180, FEED_FRAME_BYTES));
    assert.deepEqual([r.status, r.json.reason, r.json.message.en], [413, 'too-large', 'The picture for the flow is too large (4 MB at most)']);
    // Only from the pane: a body that is not JSON needs the pane's header
    r = await s.post(jpeg(320, 180), 'image/jpeg', {});
    assert.deepEqual([r.status, r.json.reason], [403, 'not-pane']);
    assert.equal(got.length, 1);
  } finally { await s.close(); }
});

// ---- the node ----

function withHub(hub: unknown, lang: 'ja' | 'en-US' = 'ja') {
  return [(red: any) => {
    red._ = catalogUnderscore(lang);
    red.plugins.get = (id: string) => (id === 'physical-sandbox' && hub ? { type: 'physical-sandbox', hub } : undefined);
    return psFramesNode(red);
  }];
}

test('ps frames sends each picture as a Buffer with topic ps/<site>/frame, its size, at and the pane\'s tab shown; the panes are told while it is deployed', async () => {
  const { hub, clock } = hubSetup('yard');
  await helper.load(withHub(hub), [{ id: 'f', type: 'ps frames', fps: 5, maxSide: 640, wires: [['out']] }, { id: 'out', type: 'helper' }]);
  assert.deepEqual(hub.status().feed, { fps: 5, maxSide: 640 });
  const got: any[] = [];
  helper.getNode('out').on('input', (msg: any) => got.push(msg));
  const seen: any[] = [];
  const node = helper.getNode('f');
  const original = node.status.bind(node);
  node.status = (st: any) => { seen.push(st); return original(st); };
  clock.advance(1000);
  hub.takeFrame({ jpeg: jpeg(640, 360), width: 640, height: 360 });
  hub.takeFrame({ jpeg: jpeg(640, 360), width: 640, height: 360 }); // sooner than 5 a second: dropped
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(got.length, 1);
  assert.ok(Buffer.isBuffer(got[0].payload));
  assert.ok(got[0].payload.equals(jpeg(640, 360)));
  assert.deepEqual([got[0].topic, got[0].width, got[0].height, got[0].at, got[0].tab], ['ps/yard/frame', 640, 360, 1000, 'tab-1']);
  assert.deepEqual(seen.at(-1), { fill: 'green', shape: 'dot', text: '映像が届いています（1 秒に 5 枚まで）' });
  await helper.unload();
  assert.equal(hub.status().feed, null, 'gone with the node');
  hub.close();
});

test('ps frames without the plugin says so in red; its settings default to 2 a second and 960 px', async () => {
  const { hub } = hubSetup();
  await helper.load(withHub(hub), [{ id: 'f', type: 'ps frames', wires: [[]] }]);
  assert.deepEqual(hub.status().feed, { fps: 2, maxSide: 960 });
  await helper.unload();
  hub.close();
  // Without the plugin: the status is set as the node is made (a stand-in RED, to see it)
  const red: any = { _: catalogUnderscore('en-US'), plugins: { get: () => undefined }, nodes: { createNode() {}, registerType(_t: string, ctor: any) { red.ctor = ctor; } } };
  psFramesNode(red);
  const statuses: any[] = [];
  red.ctor.call({ id: 'x', status: (st: any) => statuses.push(st), on() {} }, { id: 'x' });
  assert.deepEqual(statuses, [{ fill: 'red', shape: 'ring', text: 'The plugin is not loaded' }]);
});

// ---- the pane's side ----

function fakeTimers() {
  const clock = fakeClock(0);
  return { clock, timers: { setTimeout: (fn: () => void, ms: number) => clock.setTimeout(fn, ms), clearTimeout: (h: unknown) => clock.clearTimeout(h), now: () => clock.now() } };
}
const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

function paneFeed(opts: { shown?: () => boolean; answer?: () => FeedAnswer | Promise<FeedAnswer> } = {}) {
  const { clock, timers } = fakeTimers();
  const sent: { maxSide: number }[] = [];
  const said: string[] = [];
  let asked = 0;
  const feed = createFeed({
    shown: opts.shown ?? (() => true),
    picture: (o) => { asked = o.maxSide; return { width: 4, height: 3, encode: async (type) => new Blob([type]) }; },
    send: async () => { sent.push({ maxSide: asked }); return opts.answer ? opts.answer() : { ok: true }; },
    said: (m) => said.push(m),
  }, timers);
  return { feed, clock, sent, said };
}

test('the pane sends nothing until pressed, then at the rate and size asked, and stops when pressed again', async () => {
  const p = paneFeed();
  p.feed.setFeed({ fps: 4, maxSide: 640 });
  assert.equal(p.feed.offered(), true);
  assert.equal(p.feed.on(), false, 'off by default');
  p.clock.advance(2000); await flush();
  assert.equal(p.sent.length, 0);
  p.feed.setOn(true);
  for (let i = 0; i < 8; i += 1) { p.clock.advance(250); await flush(); }
  assert.ok(p.sent.length >= 8 && p.sent.length <= 9, String(p.sent.length));
  assert.equal(p.sent[0].maxSide, 640);
  p.feed.setOn(false);
  const was = p.sent.length;
  p.clock.advance(2000); await flush();
  assert.equal(p.sent.length, was);
  p.feed.dispose();
});

test('the pane sends nothing while hidden, one at a time, and turns off on a refusal or when the node is gone', async () => {
  let shown = false;
  let release: (() => void) | null = null;
  const p = paneFeed({ shown: () => shown, answer: () => new Promise<FeedAnswer>((done) => { release = () => done({ ok: true }); }) });
  p.feed.setFeed({ fps: 10, maxSide: 960 });
  p.feed.setOn(true);
  p.clock.advance(1000); await flush();
  assert.equal(p.sent.length, 0, 'hidden');
  shown = true;
  p.clock.advance(1000); await flush();
  assert.equal(p.sent.length, 1, 'the next waits for the answer');
  release!(); await flush();
  p.clock.advance(100); await flush();
  assert.equal(p.sent.length, 2);
  release!(); await flush();
  // The node gone for a deploy: back within FEED_GONE_MS, it goes on
  p.feed.setFeed(null);
  assert.equal(p.feed.offered(), false);
  p.clock.advance(FEED_GONE_MS - 1000); await flush();
  p.feed.setFeed({ fps: 10, maxSide: 960 });
  assert.equal(p.feed.on(), true);
  p.feed.setFeed(null);
  p.clock.advance(FEED_GONE_MS); await flush();
  assert.equal(p.feed.on(), false, 'gone for longer: off, a new node waits for a press');
  p.feed.dispose();

  const r = paneFeed({ answer: () => ({ ok: false, reason: 'too-large', message: 'too large' }) });
  r.feed.setFeed({ fps: 2, maxSide: 960 });
  r.feed.setOn(true);
  r.clock.advance(10); await flush();
  assert.deepEqual([r.sent.length, r.feed.on(), r.said], [1, false, ['too large']]);
  // No node just now (409): it stays on and waits for the hub's word
  const n = paneFeed({ answer: () => ({ ok: false, reason: 'no-feed', message: 'none' }) });
  n.feed.setFeed({ fps: 2, maxSide: 960 });
  n.feed.setOn(true);
  n.clock.advance(10); await flush();
  assert.deepEqual([n.feed.on(), n.said], [true, []]);
  n.feed.dispose();
});

test('the pane\'s button: in the bar after the records, its words in both languages, red while on', async () => {
  const { readFileSync } = await import('node:fs');
  const { WORDS: PANE } = await import('../src/pane/words.js');
  assert.deepEqual(PANE.feed, { ja: 'この映像をフローに流す', en: 'Send this picture to the flow' });
  assert.match(PANE.feedHint.ja, /この Node-RED の ps frames ノード/);
  assert.match(PANE.feedHint.en, /ps frames nodes of this Node-RED only/);
  const root = join(import.meta.dirname, '..', 'src', 'pane');
  const main = readFileSync(join(root, 'main.ts'), 'utf8');
  assert.match(main, /bar\.append\(.*saveMenu\.menu, feedButton\)/);
  assert.match(main, /feedButton\.hidden = true/);
  assert.match(readFileSync(join(root, 'index.html'), 'utf8'), /#ps-feed\[aria-pressed="true"\][^{]*\{ background: #c62828/);
});
