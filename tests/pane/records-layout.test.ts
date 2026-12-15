// 2026-12-15 (the owner): 記録 ▾ the same on PS.com, psbx and Node-RED — 再生 first, and under it while
// a record is open its name, ステージに送信, 衝突時, the trials, the recording and エクスポート; no 「その他…」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountRecordsUi } from '../../src/pane/records-ui.js';
import { forgetLangListeners, setLang, say as word } from '../../src/pane/words.js';

function mounted(status: Record<string, unknown>, get?: (path: string) => Promise<unknown>) {
  const dom = new JSDOM('<!doctype html><body><div id="bar"><span id="save-bar"></span></div><section id="menu"></section></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  setLang('ja');
  const posted: [string, unknown][] = [];
  const said: string[] = [];
  const asked: string[] = [];
  const api = { get: async (path: string) => { asked.push(path); return get ? get(path) : { episodes: [{ trial: 'pick', episode: 0, result: 'success' }] }; }, post: async (path: string, body: unknown) => { posted.push([path, body]); return {}; }, upload: async () => ({}), url: (p: string) => p } as any;
  const menu = dom.window.document.getElementById('menu')!;
  const bar = dom.window.document.getElementById('save-bar')!;
  const ui = mountRecordsUi({ saveRoot: menu, barRoot: bar, api, say(text: string) { said.push(text); } });
  ui.setStatus(status as any);
  const listed = () => ui.refreshEpisodes();
  const shown = (e: Element) => !(e as HTMLElement).hidden && !(e as HTMLElement).closest('[hidden]');
  /** The parts of the menu that show, in the order they stand. */
  const order = () => [...menu.querySelectorAll('.ps-menu-item, .ps-play-block button, .ps-opened, label.ps-check, select[name], .ps-recording')].filter(shown).map((e) => (
    e.classList.contains('ps-opened') ? 'opened' : e.classList.contains('ps-recording') ? 'recording' : e.tagName === 'SELECT' ? `select:${(e as HTMLSelectElement).name}`
      : e.classList.contains('ps-check') ? `check:${(e.querySelector('input') as HTMLInputElement).name}` : (e as HTMLElement).dataset.word!));
  const done = async () => {
    // The lists asked for at the status (trials, one's own records) answer after a tick
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
    setLang(null);
    forgetLangListeners();
    dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  };
  return { ui, menu, bar, order, done, posted, said, listed, asked };
}

const PSBX = { recorded: 3, opened: { file: 'a.record.json' }, playing: null, host: 'psbx', can: { open: true, compare: true, trials: true, pscom: true }, login: { signedIn: true, handle: 'taro' }, collision: { mode: 'notify', pairs: [], stopped: [], paused: false } };

test('the saves stand on the bar, as PS.com\'s do; 記録 ▾ holds none of them', async () => {
  const m = mounted(PSBX);
  try {
    assert.ok(m.bar.querySelector('[data-word="saveOver"]'));
    assert.ok(m.bar.querySelector('[data-word="saveNew"]'));
    assert.equal(m.menu.querySelector('[data-word="saveOver"], [data-word="saveNew"]'), null);
  } finally { await m.done(); }
});

test('on psbx with a record open, 再生 has under it the record, ステージに送信, 衝突時, the trials, the recording and エクスポート; then the ways to open', async () => {
  const m = mounted(PSBX);
  try {
    await m.listed();
    assert.deepEqual(m.order(), [
      'playAgain', 'opened', 'check:position', 'check:motion', 'select:collision', 'recording', 'clearRecording', 'exportRecord',
      'myCatalog', 'publicRecords', 'openRecord',
    ]);
    assert.equal(m.menu.querySelector('[data-word="recordsMore"], .ps-more'), null, 'no その他…');
  } finally { await m.done(); }
});

test('with no record open and nothing recorded, 再生 stands alone, and says to open a record first', async () => {
  const m = mounted({ ...PSBX, opened: null, recorded: 0 });
  try {
    await m.listed();
    assert.deepEqual(m.order(), ['playAgain', 'myCatalog', 'publicRecords', 'openRecord']);
    (m.menu.querySelector('[data-word="playAgain"]') as HTMLButtonElement).click();
    assert.deepEqual(m.said, [word('playOpenFirst')]);
    assert.equal(m.posted.length, 0);
  } finally { await m.done(); }
});

test('recording with no record open: only the recording and エクスポート stand under 再生', async () => {
  const m = mounted({ ...PSBX, opened: null, recorded: 5, can: { open: true, compare: true } });
  try {
    assert.deepEqual(m.order(), ['playAgain', 'recording', 'clearRecording', 'exportRecord', 'openRecord']);
  } finally { await m.done(); }
});

test('while it plays, 停止 stands where 再生 was', async () => {
  const m = mounted({ ...PSBX, playing: { source: 'a.record.json', t: 1, duration: 4 } });
  try {
    assert.equal(m.order()[0], 'stopPlaying');
    assert.ok(!m.order().includes('playAgain'));
  } finally { await m.done(); }
});

test('衝突時 shows the hub\'s mode, and choosing one sends it', async () => {
  const m = mounted({ ...PSBX, collision: { mode: 'stopRobot', pairs: [], stopped: [], paused: false } });
  try {
    const select = m.menu.querySelector('select[name="collision"]') as HTMLSelectElement;
    assert.equal(select.value, 'stopRobot');
    assert.deepEqual([...select.options].map((o) => o.textContent), ['調べない', '知らせるだけ', '当たったロボットを止める', '全体を止める']);
    select.value = 'stopAll';
    select.dispatchEvent(new (globalThis as any).window.Event('change'));
    assert.deepEqual(m.posted, [['collision/mode', { mode: 'stopAll' }]]);
  } finally { await m.done(); }
});

test('a record opened while the pane offers no ways to open is played again from 記録 ▾, with the same rows under 再生', async () => {
  const m = mounted({ recorded: 2, opened: { ref: 'taro/a', version: '1', own: true }, playing: null, login: { signedIn: true, handle: 'taro' }, can: { compare: true, trials: true }, collision: { mode: 'off', pairs: [], stopped: [], paused: false } });
  try {
    await m.listed();
    assert.deepEqual(m.order(), ['playAgain', 'opened', 'check:position', 'check:motion', 'select:collision', 'recording', 'clearRecording', 'exportRecord']);
    (m.menu.querySelector('[data-word="playAgain"]') as HTMLButtonElement).click();
    assert.deepEqual(m.posted, [['stream/play', { replay: true, position: true, motion: true }]]);
  } finally { await m.done(); }
});

test('the unsent saves stand last, only while there are some; no sign-in note stands in the menu', async () => {
  const none = mounted({ ...PSBX, login: { signedIn: false, handle: null } });
  try {
    assert.equal(none.menu.querySelector('[data-word="saveSignIn"], [data-word="saveSignInPsbx"]'), null);
    assert.ok(!none.order().includes('resend'));
  } finally { await none.done(); }
  const some = mounted({ ...PSBX, unsent: [{ name: 'x', title: 'X', mode: 'new' }] });
  try {
    assert.equal(some.order().at(-1), 'resend');
  } finally { await some.done(); }
});

test('the words are PS.com\'s', () => {
  setLang('ja');
  assert.equal(word('playAgain'), '再生');
  assert.equal(word('openRecord'), 'ファイルから開く');
  assert.equal(word('myCatalog'), 'マイカタログ');
  assert.equal(word('publicRecords'), 'PS.com の公開記録');
  assert.equal(word('playOpenFirst'), '先に記録を開いてください');
  assert.equal(word('collisionTitle'), '衝突時');
  setLang(null);
});

// 2026-12-15 (the owner): 「試験の回を開く」は試験の記録を開いていない時に出さない
test('試験の回を開く stands under 再生 only while an episode of a trial is the record open', async () => {
  const m = mounted({ ...PSBX, opened: { file: 'pick #0' } });
  try {
    await m.listed();
    assert.deepEqual(m.order(), [
      'playAgain', 'opened', 'check:position', 'check:motion', 'select:collision', 'select:episode', 'recording', 'clearRecording', 'exportRecord',
      'myCatalog', 'publicRecords', 'openRecord',
    ]);
    m.ui.setStatus({ ...PSBX, opened: { file: 'a.record.json' } } as any);
    assert.ok(!m.order().includes('select:episode'), 'another record: not shown');
  } finally { await m.done(); }
});

// 2026-12-15: a play paused by a hit (衝突時 全体を止める) goes on from 記録 ▾, as PS.com's 再生 turns into 再開
test('a play paused by a hit: 再生 says 再開 beside 停止, and goes on', async () => {
  const m = mounted({ ...PSBX, playing: { source: 'a.record.json', t: 1, duration: 4 }, collision: { mode: 'stopAll', pairs: [], stopped: [], paused: true } });
  try {
    assert.deepEqual(m.order().slice(0, 2), ['playResume', 'stopPlaying']);
    (m.menu.querySelector('[data-word="playResume"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(m.posted.at(-1), ['stream/resume', undefined]);
    assert.equal(word('playResume'), '再開');
  } finally { await m.done(); }
});

// 2026-12-15 (the owner): the stage's 現地 is shown with the record open, and with none; another site's motion is said
test('the line under 再生 says the stage\'s 現地, with a record open and with none', async () => {
  const m = mounted({ ...PSBX, site: 'site', opened: { file: 'rec.json' } });
  try {
    assert.equal((m.menu.querySelector('.ps-opened') as HTMLElement).textContent, '開いている記録: rec.json（現地 site）');
    m.ui.setStatus({ ...PSBX, site: 'local', opened: { ref: 'taro/a', version: '2', own: true } } as any);
    assert.equal((m.menu.querySelector('.ps-opened') as HTMLElement).textContent, '開いている記録: taro/a（バージョン 2、現地 local）');
    m.ui.setStatus({ ...PSBX, site: 'local', opened: null, recorded: 0 } as any);
    assert.equal((m.menu.querySelector('.ps-opened') as HTMLElement).textContent, '記録は開いていません（現地 local）');
    assert.equal(m.order()[1], 'opened', 'shown under 再生 with no record too');
  } finally { await m.done(); }
});

test('motion of another 現地 not shown is said once each time the hub says a new one', async () => {
  const m = mounted({ ...PSBX, site: 'local', otherSite: null });
  try {
    m.ui.setStatus({ ...PSBX, site: 'local', otherSite: { site: 'yard', at: 1000 } } as any);
    m.ui.setStatus({ ...PSBX, site: 'local', otherSite: { site: 'yard', at: 1000 } } as any);
    assert.deepEqual(m.said, ['現地 yard の動きは、ステージの現地 local と違うので映していません']);
    // the hub keeps the latest time: a newer one within 30 s of the last said is not said again
    m.ui.setStatus({ ...PSBX, site: 'local', otherSite: { site: 'yard', at: 5000 } } as any);
    assert.equal(m.said.length, 1);
    m.ui.setStatus({ ...PSBX, site: 'local', otherSite: { site: 'yard', at: 40000 } } as any);
    assert.equal(m.said.length, 2);
    // another site is said at once
    m.ui.setStatus({ ...PSBX, site: 'local', otherSite: { site: 'dock', at: 41000 } } as any);
    assert.equal(m.said.length, 3);
  } finally { await m.done(); }
});

// 2026-12-15 (the owner): PS.com's public records are not マイカタログ's: a row of their own, its field
// unfolded under it, which takes a name as well as handle/name
const FOUND = [
  { ref: 'physical-sandbox/rec-a', version: '1', title: 'G1_Node-RED_Test', updated: '2026-12-10' },
];
const findRows = (rows: unknown[]) => async (path: string) => (path.startsWith('records/search') ? { rows } : path === 'records/mine' ? { rows: [{ ref: 'taro/mine', version: '2', title: '自分の' }] } : { episodes: [] });

test('PS.com の公開記録 is a row of its own; マイカタログ holds one\'s own list alone', async () => {
  const m = mounted({ ...PSBX, opened: null, recorded: 0 }, findRows([]));
  try {
    await m.listed();
    const mine = m.menu.querySelector('[data-word="myCatalog"]') as HTMLButtonElement;
    const pub = m.menu.querySelector('[data-word="publicRecords"]') as HTMLButtonElement;
    assert.ok(pub, 'a row of its own');
    assert.equal(mine.nextElementSibling!.querySelector('input'), null, 'no field under マイカタログ');
    const fold = pub.nextElementSibling as HTMLElement;
    assert.equal(fold.hidden, true, 'folded until pressed');
    pub.click();
    assert.equal(fold.hidden, false);
    const input = fold.querySelector('input[name="ref"]') as HTMLInputElement;
    assert.equal(input.placeholder, '名前 または handle/name');
    assert.ok(fold.querySelector('[data-word="openPscom"]'));
  } finally { await m.done(); }
});

test('a name is looked for in PS.com\'s catalog; what is found is chosen from a list, even one alone', async () => {
  const m = mounted({ ...PSBX, opened: null, recorded: 0 }, findRows(FOUND));
  try {
    const fold = (m.menu.querySelector('[data-word="publicRecords"]') as HTMLElement).nextElementSibling as HTMLElement;
    const input = fold.querySelector('input[name="ref"]') as HTMLInputElement;
    input.value = 'G1_Node-RED_Test';
    (fold.querySelector('form') as HTMLFormElement).requestSubmit();
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
    assert.ok(m.asked.includes('records/search?q=G1_Node-RED_Test'));
    assert.equal(m.posted.length, 0, 'one found is not opened before it is chosen');
    const found = fold.querySelector('select[name="found"]') as HTMLSelectElement;
    assert.equal(found.hidden, false);
    assert.deepEqual([...found.options].map((o) => o.textContent), [word('publicFound', { n: 1 }), word('publicLine', { title: 'G1_Node-RED_Test', ref: 'physical-sandbox/rec-a', version: '1', date: '2026-12-10' })]);
    found.value = '0';
    found.dispatchEvent(new (found.ownerDocument.defaultView as any).Event('change'));
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(m.posted.at(-1)?.[0], 'stream/play');
    assert.equal((m.posted.at(-1)?.[1] as any).ref, 'physical-sandbox/rec-a:1');
  } finally { await m.done(); }
});

test('handle/name opens that record as before; a name with nothing found says so', async () => {
  const m = mounted({ ...PSBX, opened: null, recorded: 0 }, findRows([]));
  try {
    const fold = (m.menu.querySelector('[data-word="publicRecords"]') as HTMLElement).nextElementSibling as HTMLElement;
    const input = fold.querySelector('input[name="ref"]') as HTMLInputElement;
    const form = fold.querySelector('form') as HTMLFormElement;
    input.value = 'nobody-has-this';
    form.requestSubmit();
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
    assert.equal(m.said.at(-1), word('publicNone', { q: 'nobody-has-this' }));
    assert.equal(m.posted.length, 0);
    input.value = 'physical-sandbox/rec-a';
    form.requestSubmit();
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
    assert.equal((m.posted.at(-1)?.[1] as any).ref, 'physical-sandbox/rec-a');
    assert.ok(!m.asked.some((p) => p.includes('physical-sandbox%2Frec-a')), 'handle/name is not searched');
  } finally { await m.done(); }
});
