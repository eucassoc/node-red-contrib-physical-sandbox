// 0.5.4: ps play's PS.com record field suggests records as one types (the owner: a drop-down of every
// public record breaks once there are many, and a separate search field made the choice unclear).
// The words go to the plugin's records/search, which asks PS.com only; empty and focused, one's own
// records and the ones chosen lately; the last row opens the catalog's records page; a handle/name
// typed as it is still works. Run in jsdom with the editor's own jQuery (Node-RED's vendor.js).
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

test('the record field itself suggests: no separate search field, no list of every record', () => {
  assert.match(html, /id="node-input-ref"/);
  for (const id of ['ps-play-search', 'ps-play-pick', 'ps-play-results', 'ps-play-more']) assert.doesNotMatch(html, new RegExp(`id="${id}"`), id);
  assert.doesNotMatch(html, /records\/public/, 'every public record is never asked for');
  assert.match(html, /physical-sandbox\/records\/search/);
  assert.match(html, /physical-sandbox\/records\/recent/);
  // drawn as Node-RED's own suggestions are (its popover menu)
  assert.match(html, /red-ui-autoComplete-container/);
  assert.match(html, /red-ui-menu/);
});

/** The node's oneditprepare run in jsdom: the template, the editor's jQuery, and answers for the routes. */
async function dialog(answer: (url: string) => any) {
  const template = /<script type="text\/html" data-template-name="ps play">([\s\S]*?)<\/script>/.exec(html)![1];
  const dom = new JSDOM(`<!doctype html><body><div id="dialog">${template}</div></body>`, { runScripts: 'outside-only', url: 'http://localhost/' });
  const w = dom.window as any;
  const catalog = readCatalog('ps-play', 'ja')['ps-play'];
  const asked: string[] = [];
  const posted: [string, any][] = [];
  const opened: string[] = [];
  let registered: any;
  w.RED = { nodes: { registerType: (_: string, def: any) => { registered = def; } }, _: (k: string) => k };
  w.open = (url: string) => { opened.push(url); return null; };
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
  const self = { source: 'record', ref: '', name: '', _: words };
  registered.oneditprepare.call(self);
  const doc = w.document as Document;
  const input = doc.getElementById('node-input-ref') as HTMLInputElement;
  const settle = (ms = 0) => new Promise((done) => setTimeout(done, ms));
  const type = async (text: string) => { input.value = text; $(input).trigger('input'); await settle(400); };
  const key = (k: string) => { const e = $.Event('keydown', { key: k }); $(input).trigger(e); return e; };
  const menu = () => doc.querySelector('.ps-play-suggest') as HTMLElement | null;
  const rows = () => [...doc.querySelectorAll('.ps-play-suggest li[data-ref]')] as HTMLElement[];
  return { w, $, asked, posted, opened, settle, doc, input, type, key, menu, rows, close: () => { registered.oneditcancel?.call(self); dom.window.close(); } };
}

const row = (name: string, title: string, extra: Record<string, unknown> = {}) => ({
  ref: `physical-sandbox/${name}`, handle: 'physical-sandbox', name, display: { ja: title, en: title }, tags: [], version: '1', updated: '2026-11-30', own: false, ...extra,
});
const open = (m: HTMLElement | null) => Boolean(m && m.style.display !== 'none');

test('focused while empty: one\'s own records and the ones chosen lately, never every public one, and the catalog row last', async () => {
  const d = await dialog((url) => (url.includes('records/recent') ? { rows: [{ ref: 'physical-sandbox/so101-pickplace', title: 'SO-101' }] }
    : url.includes('mine=1') ? { rows: [row('my-walk', '歩く', { own: true })], signedIn: true, catalogUrl: 'https://ps.test/catalog/records' } : { rows: [] }));
  try {
    d.$(d.input).trigger('focus'); await d.settle(30);
    assert.ok(open(d.menu()));
    assert.ok(d.asked.some((u) => /records\/search\?.*mine=1/.test(u)));
    assert.ok(!d.asked.some((u) => /records\/search\?(?!.*mine=1)/.test(u)), 'no search of everything');
    const text = d.menu()!.textContent ?? '';
    for (const words of ['自分の記録', '歩く', '最近選んだ記録', 'SO-101']) assert.ok(text.includes(words), words);
    const items = [...d.menu()!.querySelectorAll('li')];
    assert.match(items.at(-1)!.textContent ?? '', /PS\.com のカタログで探す/);
  } finally { d.close(); }
});

test('typing suggests a moment after the last key, at most 10, with the typed part in bold; a handle/name searches by its name', async () => {
  const d = await dialog((url) => (url.includes('records/search?q=') ? { rows: Array.from({ length: 10 }, (_, i) => row(`tokyo-${i}`, `Tokyo ${i}`)), catalogUrl: 'https://ps.test/catalog/records?q=to' } : { rows: [] }));
  try {
    for (const typed of ['t', 'to']) { d.input.value = typed; d.$(d.input).trigger('input'); await d.settle(50); }
    await d.settle(400);
    const searches = d.asked.filter((u) => u.includes('records/search?q='));
    assert.deepEqual(searches.map((u) => [new URL(u, 'http://x').searchParams.get('q'), new URL(u, 'http://x').searchParams.get('limit')]), [['to', '10']], 'once, for what was typed last');
    assert.equal(d.rows().length, 10);
    const first = d.rows()[0];
    assert.match(first.textContent ?? '', /Tokyo 0/);
    assert.match(first.textContent ?? '', /physical-sandbox\/tokyo-0/);
    assert.match(first.textContent ?? '', /2026-11-30/);
    assert.deepEqual([...first.querySelectorAll('b')].map((b) => b.textContent), ['To', 'to'], 'the part typed, in the name and the handle/name');
    await d.type('physical-sandbox/tok');
    assert.equal(new URL(d.asked.at(-1)!, 'http://x').searchParams.get('q'), 'tok', 'the name part of a handle/name');
  } finally { d.close(); }
});

test('↓ ↑ move the choice, Enter takes it (ref, name, kept as recent); Esc closes; a handle/name typed as it is stays', async () => {
  const d = await dialog((url) => (url.includes('records/search?q=') ? { rows: [row('tokyo-station-crossing', '東京駅'), row('tokyo-two', 'Tokyo two')], catalogUrl: 'https://ps.test/catalog/records?q=tokyo' } : { rows: [] }));
  try {
    await d.type('tokyo');
    d.key('ArrowDown'); d.key('ArrowDown');
    assert.deepEqual(d.rows().map((r) => r.classList.contains('ps-play-active')), [false, true]);
    d.key('ArrowUp');
    assert.deepEqual(d.rows().map((r) => r.classList.contains('ps-play-active')), [true, false]);
    d.key('ArrowDown');
    const e = d.key('Enter');
    assert.equal(e.isDefaultPrevented(), true, 'Enter does not close the dialog');
    assert.equal(d.input.value, 'physical-sandbox/tokyo-two');
    assert.equal((d.doc.getElementById('node-input-name') as HTMLInputElement).value, 'tokyo-two');
    assert.deepEqual(d.posted.at(-1), ['physical-sandbox/records/recent', { ref: 'physical-sandbox/tokyo-two', title: 'Tokyo two' }]);
    assert.ok(!open(d.menu()), 'closed once chosen');
    await d.type('tokyo');
    assert.ok(open(d.menu()));
    d.key('Escape');
    assert.ok(!open(d.menu()));
    assert.equal(d.input.value, 'tokyo', 'what was typed stays');
    // a ref typed in full, Enter with nothing chosen: it stays as typed
    await d.type('ada/walk:2');
    d.key('Enter');
    assert.equal(d.input.value, 'ada/walk:2');
    assert.ok(!open(d.menu()));
  } finally { d.close(); }
});

test('a click takes a suggestion; the last row opens the catalog\'s records page; none found and PS.com out of reach say so', async () => {
  const d = await dialog((url) => {
    if (url.includes('q=none')) return { rows: [], catalogUrl: 'https://ps.test/catalog/records?q=none' };
    if (url.includes('q=down')) return { rows: [], offline: true };
    if (url.includes('records/search?q=')) return { rows: [row('so101-pickplace', 'SO-101')], catalogUrl: 'https://ps.test/catalog/records?q=so' };
    return { rows: [] };
  });
  try {
    await d.type('so');
    d.$(d.rows()[0]).trigger('mousedown');
    assert.equal(d.input.value, 'physical-sandbox/so101-pickplace');
    await d.type('so');
    const last = [...d.menu()!.querySelectorAll('li')].at(-1)!;
    d.$(last).trigger('mousedown');
    assert.deepEqual(d.opened, ['https://ps.test/catalog/records?q=so']);
    await d.type('none');
    assert.match(d.menu()!.textContent ?? '', /見つかりません/);
    await d.type('down');
    assert.match(d.menu()!.textContent ?? '', /PS\.com に接続できません/);
  } finally { d.close(); }
});
