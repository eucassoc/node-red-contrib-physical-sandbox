// 2026-12-14 (the owner): the pane's (and psbx's) 記録 in PS.com's shape — the saves on the bar, and in
// 記録 ▾ play first, then the ways to open, then 比べる…, then below a line what only psbx and Node-RED have
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountRecordsUi } from '../../src/pane/records-ui.js';
import { forgetLangListeners, setLang, say as word } from '../../src/pane/words.js';

function mounted(status: Record<string, unknown>) {
  const dom = new JSDOM('<!doctype html><body><div id="bar"><span id="save-bar"></span></div><section id="menu"></section></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  setLang('ja');
  const api = { get: async () => ({}), post: async () => ({}), upload: async () => ({}), url: (p: string) => p } as any;
  const menu = dom.window.document.getElementById('menu')!;
  const bar = dom.window.document.getElementById('save-bar')!;
  const ui = mountRecordsUi({ saveRoot: menu, barRoot: bar, api, say() {} });
  ui.setStatus(status as any);
  /** The words of the menu's parts, in the order they stand. */
  const order = () => [...menu.querySelectorAll('[data-word], hr, .ps-open, select[name], label.ps-check')].map((e) => (
    e.tagName === 'HR' ? '—' : e.classList.contains('ps-open') ? '[open]' : e.tagName === 'SELECT' ? `select:${(e as HTMLSelectElement).name}`
      : e.classList.contains('ps-check') ? 'check' : (e as HTMLElement).dataset.word!));
  const done = async () => {
    // The lists asked for at the status (trials, one's own records) answer after a tick
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
    setLang(null);
    forgetLangListeners();
    dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  };
  return { ui, menu, bar, order, done };
}

const PSBX = { recorded: 3, opened: { file: 'a.record.json' }, playing: null, host: 'psbx', can: { open: true, compare: true, trials: true, pscom: true }, login: { signedIn: true, handle: 'taro' } };

test('the saves stand on the bar, as PS.com\'s do; 記録 ▾ holds none of them', async () => {
  const m = mounted(PSBX);
  try {
    assert.ok(m.bar.querySelector('[data-word="saveOver"]'));
    assert.ok(m.bar.querySelector('[data-word="saveNew"]'));
    assert.equal(m.menu.querySelector('[data-word="saveOver"], [data-word="saveNew"]'), null);
  } finally { await m.done(); }
});

test('on psbx, 記録 ▾ is play, the ways to open, then a line and what only psbx and Node-RED have', async () => {
  const m = mounted(PSBX);
  try {
    const order = m.order();
    const at = (key: string) => { const i = order.indexOf(key); assert.ok(i >= 0, `${key} in ${order.join(' ')}`); return i; };
    // play and stop first
    assert.ok(at('playAgain') < at('stopPlaying'));
    // then the ways to open, in PS.com's order: my catalog, a file, a PS.com record by name
    assert.ok(at('stopPlaying') < at('[open]'));
    assert.ok(at('[open]') < at('select:own') && at('select:own') < at('openRecord') && at('openRecord') < at('openPscom'));
    // below the line: the trials' episodes, the two boxes, the recording and its clearing, export, the resend
    const line = at('—');
    assert.ok(at('openPscom') < line);
    for (const key of ['select:episode', 'check', 'clearRecording', 'exportRecord', 'resend']) assert.ok(at(key) > line, key);
  } finally { await m.done(); }
});

test('the words are PS.com\'s: 再生, ファイルから開く, マイカタログ', () => {
  setLang('ja');
  assert.equal(word('playAgain'), '再生');
  assert.equal(word('openRecord'), 'ファイルから開く');
  assert.equal(word('ownRecords'), 'マイカタログ…');
  setLang(null);
});

test('on Node-RED (no opening in the pane), 記録 ▾ keeps a place for 比べる… above the line, and the rest below it', async () => {
  const m = mounted({ recorded: 0, opened: null, playing: null, login: { signedIn: false, handle: null } });
  try {
    const order = m.order();
    assert.equal(order[0], '[open]', order.join(' '));
    assert.ok(order.indexOf('—') > 0);
    assert.ok(order.indexOf('clearRecording') > order.indexOf('—'));
    assert.ok(order.indexOf('exportRecord') > order.indexOf('—'));
  } finally { await m.done(); }
});
