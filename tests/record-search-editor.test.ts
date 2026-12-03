// 0.5.4: ps play's settings choose a PS.com record by searching (the owner: a drop-down of every
// public record breaks once there are many). The words go to the plugin's records/search, which asks
// PS.com only; with no words, one's own records and the ones chosen lately; a link to the catalog's
// records page; the handle/name field stays. Run in jsdom with a stub of the editor's jQuery calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';
import { repoRoot } from './helpers/built-package.js';
import { readCatalog } from './helpers/node-catalog.js';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const html = readFileSync(join(repoRoot, 'src', 'nodes', 'ps-play.html'), 'utf8');

test('the settings have a search field, its results, more, the catalog link and the handle/name field; no list of every record', () => {
  for (const id of ['ps-play-search', 'ps-play-results', 'ps-play-search-status', 'ps-play-more', 'ps-play-catalog', 'node-input-ref']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.doesNotMatch(html, /id="ps-play-pick"/, 'the drop-down is gone');
  assert.doesNotMatch(html, /records\/public/, 'every public record is never asked for');
  assert.match(html, /physical-sandbox\/records\/search/);
  assert.match(html, /physical-sandbox\/records\/recent/);
});

/** The node's oneditprepare run in jsdom: the template, a jQuery over jsdom, and answers for the routes. */
async function dialog(answer: (url: string) => any, node: Record<string, unknown> = {}) {
  const template = /<script type="text\/html" data-template-name="ps play">([\s\S]*?)<\/script>/.exec(html)![1];
  const dom = new JSDOM(`<!doctype html><body><div id="dialog">${template}</div></body>`, { runScripts: 'outside-only', url: 'http://localhost/' });
  const w = dom.window as any;
  const catalog = readCatalog('ps-play', 'ja')['ps-play'];
  const asked: string[] = [];
  const posted: [string, any][] = [];
  let registered: any;
  w.RED = { nodes: { registerType: (_: string, def: any) => { registered = def; } }, _: (k: string) => k };
  // The editor's own jQuery (Node-RED's vendor.js), quiet about its migrate notes
  w.console = { ...console, log() {}, warn() {} };
  w.eval(readFileSync(join(dirname(require.resolve('@node-red/editor-client/package.json')), 'public', 'vendor', 'vendor.js'), 'utf8'));
  const $ = w.jQuery;
  $.getJSON = (url: string) => { asked.push(url); const d = $.Deferred(); const a = answer(url); setTimeout(() => (a === null ? d.reject() : d.resolve(a)), 0); return d.promise(); };
  $.ajax = (o: any) => { posted.push([o.url, JSON.parse(o.data)]); return $.Deferred().resolve({}).promise(); };
  w.eval(/<script type="text\/javascript">([\s\S]*?)<\/script>/.exec(html)![1]);
  const words = (key: string, o: Record<string, unknown> = {}) => {
    const v = key.split('.').slice(1).reduce((a: any, k) => a?.[k], catalog) ?? key;
    return String(v).replace(/__(\w+)__/g, (_m, n) => String(o[n] ?? ''));
  };
  const self = { source: 'record', ref: '', name: '', ...node, _: words };
  registered.oneditprepare.call(self);
  const settle = (ms = 0) => new Promise((done) => setTimeout(done, ms));
  return { w, $, asked, posted, settle, doc: w.document as Document, close: () => { registered.oneditcancel?.call(self); dom.window.close(); } };
}

const row = (name: string, title: string, extra: Record<string, unknown> = {}) => ({
  ref: `physical-sandbox/${name}`, handle: 'physical-sandbox', name, display: { ja: title, en: title }, tags: [], version: '1', updated: '2026-11-30', own: false, ...extra,
});

test('with no words: one\'s own records and the ones chosen lately, never every public one', async () => {
  const d = await dialog((url) => (url.includes('records/recent') ? { rows: [{ ref: 'physical-sandbox/so101-pickplace', title: 'SO-101' }] }
    : url.includes('mine=1') ? { rows: [row('my-walk', '歩く', { own: true })], signedIn: true, more: false, catalogUrl: 'https://ps.test/catalog/records' } : { rows: [] }));
  try {
    await d.settle(20);
    assert.ok(d.asked.some((u) => /records\/search\?.*mine=1/.test(u)), 'one\'s own');
    assert.ok(d.asked.some((u) => /records\/recent/.test(u)));
    assert.ok(!d.asked.some((u) => /records\/search\?(?!.*mine=1)/.test(u)), 'no search of everything');
    const text = d.doc.getElementById('ps-play-results')!.textContent ?? '';
    assert.match(text, /歩く/);
    assert.match(text, /SO-101/);
    assert.match(text, /自分の記録/);
    assert.match(text, /最近選んだ記録/);
  } finally { d.close(); }
});

test('typing searches a moment after the last key; a result shows its name, handle/name, version and date; picking it fills the ref and the name and is kept as recent', async () => {
  const d = await dialog((url) => (url.includes('records/search?q=') ? { rows: [row('tokyo-station-crossing', '東京駅', { tags: ['tokyo'], version: '2' })], more: false, catalogUrl: 'https://ps.test/catalog/records?q=tokyo' } : { rows: [] }));
  try {
    const input = d.doc.getElementById('ps-play-search') as HTMLInputElement;
    for (const typed of ['t', 'to', 'tokyo']) { input.value = typed; d.$(input).trigger('input'); await d.settle(50); }
    await d.settle(400);
    const searches = d.asked.filter((u) => u.includes('records/search?q='));
    assert.deepEqual(searches.map((u) => new URL(u, 'http://x').searchParams.get('q')), ['tokyo'], 'once, for what was typed last');
    const item = d.doc.querySelector('#ps-play-results [data-ref="physical-sandbox/tokyo-station-crossing"]') as HTMLElement;
    assert.ok(item);
    assert.match(item.textContent ?? '', /東京駅/);
    assert.match(item.textContent ?? '', /physical-sandbox\/tokyo-station-crossing/);
    assert.match(item.textContent ?? '', /2026-11-30/);
    assert.match(item.textContent ?? '', /tokyo/);
    assert.equal((d.doc.getElementById('ps-play-catalog') as HTMLAnchorElement).href, 'https://ps.test/catalog/records?q=tokyo');
    d.$(item).trigger('click');
    assert.equal((d.doc.getElementById('node-input-ref') as HTMLInputElement).value, 'physical-sandbox/tokyo-station-crossing');
    assert.equal((d.doc.getElementById('node-input-name') as HTMLInputElement).value, 'tokyo-station-crossing');
    assert.deepEqual(d.posted.at(-1), ['physical-sandbox/records/recent', { ref: 'physical-sandbox/tokyo-station-crossing', title: '東京駅' }]);
  } finally { d.close(); }
});

test('もっと見る asks again for 20 more; none found and PS.com out of reach say so', async () => {
  let n = 0;
  const d = await dialog((url) => {
    if (!url.includes('records/search?q=')) return { rows: [] };
    n += 1;
    const limit = Number(new URL(url, 'http://x').searchParams.get('limit'));
    if (url.includes('q=none')) return { rows: [], more: false };
    if (url.includes('q=down')) return { rows: [], offline: true };
    return { rows: Array.from({ length: Math.min(limit, 30) }, (_, i) => row(`walk-${i}`, `Walk ${i}`)), more: limit < 30 };
  });
  try {
    const input = d.doc.getElementById('ps-play-search') as HTMLInputElement;
    input.value = 'walk'; d.$(input).trigger('input'); await d.settle(400);
    assert.equal(d.doc.querySelectorAll('#ps-play-results [data-ref]').length, 20);
    const more = d.doc.getElementById('ps-play-more') as HTMLButtonElement;
    assert.notEqual(more.style.display, 'none');
    d.$(more).trigger('click'); await d.settle(20);
    assert.equal(new URL(d.asked.at(-1)!, 'http://x').searchParams.get('limit'), '40');
    assert.equal(d.doc.querySelectorAll('#ps-play-results [data-ref]').length, 30);
    assert.equal(more.style.display, 'none');
    input.value = 'none'; d.$(input).trigger('input'); await d.settle(400);
    assert.match(d.doc.getElementById('ps-play-search-status')!.textContent ?? '', /条件に合う記録はありません/);
    input.value = 'down'; d.$(input).trigger('input'); await d.settle(400);
    assert.match(d.doc.getElementById('ps-play-search-status')!.textContent ?? '', /PS\.com に接続できません/);
  } finally { d.close(); }
});
