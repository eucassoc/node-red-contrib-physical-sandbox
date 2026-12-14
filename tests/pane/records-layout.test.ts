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

test('on psbx, 記録 ▾ opens on PS.com\'s rows alone: 再生, マイカタログ, ファイルから開く, the datasets; the rest under その他…', async () => {
  const m = mounted(PSBX);
  try {
    const rows = [...m.menu.querySelectorAll('.ps-menu-item')].filter((b) => !(b as HTMLElement).hidden && !(b as HTMLElement).closest('[hidden]')).map((b) => (b as HTMLElement).dataset.word);
    assert.deepEqual(rows, ['playAgain', 'myCatalog', 'openRecord', 'recordsMore']);
    // what only psbx and Node-RED have is under その他…, folded
    const more = m.menu.querySelector('.ps-more') as HTMLElement;
    assert.equal(more.hidden, true);
    for (const key of ['clearRecording', 'exportRecord', 'resend']) assert.ok(m.menu.querySelector(`[data-word="${key}"]`)!.closest('.ps-more'), key);
    assert.ok(m.menu.querySelector('select[name="episode"]')!.closest('.ps-more'));
    assert.ok(m.menu.querySelector('label.ps-check')!.closest('.ps-more'));
    (m.menu.querySelector('[data-word="recordsMore"]') as HTMLButtonElement).click();
    assert.equal(more.hidden, false);
    // the PS.com name field is under マイカタログ
    assert.ok(m.menu.querySelector('form[data-form="pscom"]')!.closest('.ps-fold'));
  } finally { await m.done(); }
});

test('the words are PS.com\'s: 再生, ファイルから開く, マイカタログ', () => {
  setLang('ja');
  assert.equal(word('playAgain'), '再生');
  assert.equal(word('openRecord'), 'ファイルから開く');
  assert.equal(word('myCatalog'), 'マイカタログ');
  assert.equal(word('recordsMore'), 'その他…');
  setLang(null);
});

test('on Node-RED (no opening in the pane), 記録 ▾ keeps a place for 比べる… first, and その他… last', async () => {
  const m = mounted({ recorded: 0, opened: null, playing: null, login: { signedIn: false, handle: null } });
  try {
    const order = m.order();
    assert.equal(order[0], '[open]', order.join(' '));
    assert.ok(m.menu.querySelector('[data-word="clearRecording"]')!.closest('.ps-more'));
    assert.ok(m.menu.querySelector('[data-word="exportRecord"]')!.closest('.ps-more'));
  } finally { await m.done(); }
});
