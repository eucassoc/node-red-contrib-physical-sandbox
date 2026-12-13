// The pane on a host that is not Node-RED (psbx's stage serves this same page): what the hub's status says it
// can do is offered, and nothing else. On Node-RED (no `host`, no `can`) the pane is as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountRecordsUi, openBody, openOffered } from '../src/pane/records-ui.js';
import { PaneError } from '../src/pane/comms-client.js';
import { forgetLangListeners, setLang, say as word } from '../src/pane/words.js';

const RECORD = { schemaVersion: 3, equipment: { site: { id: 'local' }, devices: [] }, traces: [], routes: [] };

/** The records menu mounted in jsdom, with what it posted and said. */
function mounted(language = 'ja') {
  const dom = new JSDOM('<!doctype html><body><section id="save"></section></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  setLang(language);
  const posts: [string, unknown][] = [];
  const said: string[] = [];
  let answer: (path: string, body: unknown) => any = () => ({});
  const api = { get: async () => ({}), upload: async () => ({}), url: (p: string) => p, post: async (path: string, body?: unknown) => { posts.push([path, body]); return answer(path, body); } } as any;
  const root = dom.window.document.getElementById('save')!;
  const ui = mountRecordsUi({ saveRoot: root, api, say: (text) => { said.push(text); } });
  const shown = (key: string) => {
    const element = root.querySelector(`[data-word="${key}"]`) as HTMLElement | null;
    if (!element) return false;
    for (let e: HTMLElement | null = element; e && e !== root.parentElement; e = e.parentElement) if (e.hidden) return false;
    return true;
  };
  const done = () => {
    setLang(null);
    forgetLangListeners();
    dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  };
  return { ui, root, posts, said, shown, done, answers: (fn: typeof answer) => { answer = fn; }, window: dom.window };
}

test('opening a record is offered only where the hub says it can', () => {
  assert.equal(openOffered(null), false);
  assert.equal(openOffered({ recorded: 0 }), false);
  assert.equal(openOffered({ host: 'psbx', can: { open: false } } as any), false);
  assert.equal(openOffered({ host: 'psbx', can: { open: true } } as any), true);
});

test('what is sent to open a record: the record, its file name, and the two boxes', () => {
  assert.deepEqual(openBody(RECORD, 'walk.record.json', { position: true, motion: false }), { record: RECORD, file: 'walk.record.json', position: true, motion: false });
});

test('on Node-RED the menu has no 「記録を開く」, no stop and no replay, and says to sign in with the nodes', () => {
  const m = mounted();
  try {
    m.ui.setStatus({ recorded: 0, login: { signedIn: false, handle: null }, opened: null, playing: { source: 'x', t: 0, duration: 1 } });
    assert.equal(m.shown('openRecord'), false);
    assert.equal(m.shown('stopPlaying'), false);
    assert.equal(m.shown('playAgain'), false);
    assert.equal(m.shown('saveSignIn'), true);
    assert.equal(m.shown('saveSignInPsbx'), false);
  } finally { m.done(); }
});

test('on psbx a record file is opened with 位置 and 動き, and what could not be sent is said', async () => {
  const m = mounted();
  try {
    m.ui.setStatus({ recorded: 0, login: { signedIn: false, handle: null }, opened: null, playing: null, host: 'psbx', can: { open: true } } as any);
    assert.equal(m.shown('openRecord'), true);
    assert.equal(m.shown('saveSignIn'), false);
    assert.equal(m.shown('saveSignInPsbx'), true);
    const boxes = [...m.root.querySelectorAll('input[type=checkbox]')] as HTMLInputElement[];
    assert.deepEqual(boxes.map((b) => [b.name, b.checked]), [['position', true], ['motion', true]]);
    m.answers(() => ({ source: 'walk.record.json', count: 3, duration: 2, unmatched: [] }));
    await m.ui.openText(JSON.stringify(RECORD), 'walk.record.json');
    assert.deepEqual(m.posts, [['stream/play', { record: RECORD, file: 'walk.record.json', position: true, motion: true }]]);
    assert.deepEqual(m.said, [word('openedPlaying', { file: 'walk.record.json' })]);

    // the motion alone, with a robot of the record that has no partner standing
    boxes[0].checked = false;
    m.answers(() => ({ source: 'walk.record.json', count: 1, duration: 2, unmatched: ['left', 'scout-1'] }));
    await m.ui.openText(JSON.stringify(RECORD), 'walk.record.json');
    assert.deepEqual((m.posts[1][1] as any).position, false);
    assert.equal(m.said.at(-1), `${word('openedPlaying', { file: 'walk.record.json' })} ${word('sendUnmatched', { names: `left${word('nameSeparator')}scout-1` })}`);

    // neither box: nothing is sent
    boxes[1].checked = false;
    await m.ui.openText(JSON.stringify(RECORD), 'walk.record.json');
    assert.equal(m.posts.length, 2);
    assert.equal(m.said.at(-1), word('sendNothing'));

    // a file that is not JSON, and a refusal in the hub's own words
    boxes[1].checked = true;
    await m.ui.openText('{not json', 'broken.json');
    assert.equal(m.said.at(-1), word('openNotRecord', { file: 'broken.json' }));
    m.answers(() => { throw new PaneError('記録として読めません', 'no-record', 400); });
    await m.ui.openText('{}', 'empty.json');
    assert.equal(m.said.at(-1), '記録として読めません');
  } finally { m.done(); }
});

test('on psbx what plays can be stopped, and the opened record played again', async () => {
  const m = mounted('en');
  try {
    const status = { recorded: 0, login: { signedIn: true, handle: 'ada' }, host: 'psbx', can: { open: true } } as any;
    m.ui.setStatus({ ...status, opened: null, playing: null });
    assert.equal(m.shown('stopPlaying'), false);
    assert.equal(m.shown('playAgain'), false);
    assert.equal(m.shown('saveSignInPsbx'), false, 'signed in: no hint');
    m.ui.setStatus({ ...status, opened: { file: 'walk.record.json' }, playing: { source: 'walk.record.json', t: 0, duration: 2 } });
    assert.equal(m.shown('stopPlaying'), true);
    assert.equal(m.shown('playAgain'), false);
    (m.root.querySelector('[data-word="stopPlaying"]') as HTMLButtonElement).click();
    m.ui.setStatus({ ...status, opened: { file: 'walk.record.json' }, playing: null });
    assert.equal(m.shown('stopPlaying'), false);
    assert.equal(m.shown('playAgain'), true);
    (m.root.querySelector('[data-word="playAgain"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(m.posts, [['stream/stop', undefined], ['stream/play', { replay: true, position: true, motion: true }]]);
    assert.match(m.root.textContent ?? '', /Open a record/);
    assert.doesNotMatch(m.root.textContent ?? '', /[ぁ-んァ-ヶ一-龠]/);
  } finally { m.done(); }
});
