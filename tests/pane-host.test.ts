// The pane on a host that is not Node-RED (psbx's stage serves this same page): what the hub's status says it
// can do is offered, and nothing else. On Node-RED (no `host`, no `can`) the pane is as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { cameraHintKey, episodeLine, mountRecordsUi, openBody, openOffered, ownRecordLine, pscomOffered, trialsOffered } from '../src/pane/records-ui.js';
import { PaneError } from '../src/pane/comms-client.js';
import { DatasetRefusal, type DatasetReader } from '../src/pane/lerobot.js';
import { forgetLangListeners, setLang, say as word } from '../src/pane/words.js';

const RECORD = { schemaVersion: 3, equipment: { site: { id: 'local' }, devices: [] }, traces: [], routes: [] };

/** The records menu mounted in jsdom, with what it posted and said. */
function mounted(language = 'ja', dataset?: DatasetReader) {
  const dom = new JSDOM('<!doctype html><body><section id="save"></section></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  setLang(language);
  const posts: [string, unknown][] = [];
  const said: string[] = [];
  let answer: (path: string, body: unknown) => any = () => ({});
  const api = { get: async () => ({}), upload: async () => ({}), url: (p: string) => p, post: async (path: string, body?: unknown) => { posts.push([path, body]); return answer(path, body); } } as any;
  const root = dom.window.document.getElementById('save')!;
  const ui = mountRecordsUi({ saveRoot: root, api, say: (text) => { said.push(text); }, ...(dataset ? { dataset } : {}) });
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
  return { ui, root, posts, said, shown, done, api, answers: (fn: typeof answer) => { answer = fn; }, window: dom.window };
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

test('the episodes of a trial are offered where the hub can list them, each said by how it ended', async () => {
  assert.equal(trialsOffered({ host: 'psbx', can: { open: true } } as any), false);
  assert.equal(trialsOffered({ host: 'psbx', can: { open: true, trials: true } } as any), true);
  setLang('ja');
  assert.equal(episodeLine({ trial: 'pick', episode: 0, result: 'success' }), 'pick #0（できた）');
  assert.equal(episodeLine({ trial: 'pick', episode: 3, result: 'fail', reason: 'dropped' }), 'pick #3（できなかった: dropped）');
  assert.equal(episodeLine({ trial: 'pick', episode: 4, result: 'unknown' }), 'pick #4（分からない）');
  setLang('en');
  assert.equal(episodeLine({ trial: 'pick', episode: 3, result: 'fail', reason: 'dropped' }), 'pick #3 (failed: dropped)');
  setLang(null);

  const m = mounted();
  try {
    const gets: string[] = [];
    m.api.get = async (path: string) => { gets.push(path); return { episodes: [{ trial: 'pick', episode: 0, result: 'success' }, { trial: 'pick', episode: 1, result: 'fail', reason: 'timeout' }] }; };
    m.ui.setStatus({ recorded: 0, opened: null, playing: null, host: 'psbx', can: { open: true } } as any);
    assert.equal((m.root.querySelector('select[name="episode"]') as HTMLSelectElement).hidden, true, 'no list where the hub lists none');
    m.ui.setStatus({ recorded: 0, opened: null, playing: null, host: 'psbx', can: { open: true, trials: true } } as any);
    const select = m.root.querySelector('select[name="episode"]') as HTMLSelectElement;
    await m.ui.refreshEpisodes();
    assert.deepEqual(gets.at(-1), 'trials');
    assert.deepEqual([...select.options].map((o) => o.textContent), [word('trialEpisodes'), 'pick #0（できた）', 'pick #1（できなかった: timeout）']);
    m.answers(() => ({ source: 'pick #1', count: 3, duration: 2, unmatched: [] }));
    select.selectedIndex = 2;
    select.dispatchEvent(new m.window.Event('change'));
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(m.posts, [['stream/play', { trial: 'pick', episode: 1, position: true, motion: true }]]);
    assert.equal(m.said.at(-1), word('openedPlaying', { file: 'pick #1' }));
    assert.equal(select.selectedIndex, 0, 'back to its title, so the same one can be chosen again');
    // none run yet: the list says so and is not offered
    m.api.get = async () => ({ episodes: [] });
    await m.ui.refreshEpisodes();
    assert.equal(select.hidden, true);
  } finally { m.done(); }
});

test('on a host that is not Node-RED the camera hint does not speak of a flow', () => {
  setLang('ja');
  assert.match(cameraHintKey(null), /^cameraHint$/);
  assert.equal(cameraHintKey({ host: 'psbx' } as any), 'cameraHintAlone');
  assert.doesNotMatch(word('cameraHintAlone'), /Node-RED|フロー/);
  setLang('en');
  assert.doesNotMatch(word('cameraHintAlone'), /Node-RED|flow/);
  setLang(null);
});

test('where the hub opens records of PS.com, one is opened by its name and one\'s own are listed', async () => {
  assert.equal(pscomOffered({ host: 'psbx', can: { open: true } } as any), false);
  assert.equal(pscomOffered({ host: 'psbx', can: { open: true, pscom: true } } as any), true);
  setLang('ja');
  assert.equal(ownRecordLine({ ref: 'ada/walk', version: '2', title: '歩く' }), '歩く（ada/walk）');
  assert.equal(ownRecordLine({ ref: 'ada/walk', version: '2' }), 'ada/walk');
  setLang(null);

  const m = mounted();
  try {
    m.api.get = async (path: string) => (path === 'records/mine' ? { signedIn: true, rows: [{ ref: 'ada/walk', version: '2', title: '歩く' }, { ref: 'ada/run', version: '1' }] } : { episodes: [] });
    m.ui.setStatus({ recorded: 0, opened: null, playing: null, host: 'psbx', can: { open: true } } as any);
    assert.equal((m.root.querySelector('form[data-form="pscom"]') as HTMLElement).hidden, true, 'not offered where the hub cannot');
    m.ui.setStatus({ recorded: 0, opened: null, playing: null, login: { signedIn: true, handle: 'ada' }, host: 'psbx', can: { open: true, pscom: true } } as any);
    const form = m.root.querySelector('form[data-form="pscom"]') as HTMLFormElement;
    const input = form.querySelector('input[name="ref"]') as HTMLInputElement;
    assert.equal(form.hidden, false);
    assert.equal(input.placeholder, 'handle/name');
    // by its name
    m.answers(() => ({ source: 'bob/dance:3', count: 9, duration: 4, unmatched: [] }));
    input.value = '  bob/dance ';
    form.dispatchEvent(new m.window.Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(m.posts, [['stream/play', { ref: 'bob/dance', position: true, motion: true }]]);
    assert.equal(m.said.at(-1), word('openedPlaying', { file: 'bob/dance:3' }));
    assert.equal(input.value, '');
    // nothing typed: nothing is sent
    form.dispatchEvent(new m.window.Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(m.posts.length, 1);
    // one's own, from the list
    await m.ui.refreshOwn();
    const select = m.root.querySelector('select[name="own"]') as HTMLSelectElement;
    assert.deepEqual([...select.options].map((o) => o.textContent), [word('ownRecords'), '歩く（ada/walk）', 'ada/run']);
    select.selectedIndex = 1;
    select.dispatchEvent(new m.window.Event('change'));
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(m.posts.at(-1), ['stream/play', { ref: 'ada/walk', position: true, motion: true }]);
    // signed out: no list
    m.api.get = async () => ({ signedIn: false, rows: [] });
    await m.ui.refreshOwn();
    assert.equal(select.hidden, true);
  } finally { m.done(); }
});

test('where the hub opens records, a LeRobot episode on Hugging Face is opened as one: read by the page, posted as a record file is', async () => {
  const read: [string, string][] = [];
  const m = mounted('ja', async (name, episode) => {
    read.push([name, episode]);
    if (name === 'lerobot/other') throw new DatasetRefusal('datasetNoRobot', { type: 'unitree_g1' });
    return { record: RECORD, label: 'lerobot/demo#3' };
  });
  const paste = async (name: string, episode: string) => {
    const form = m.root.querySelector('.ps-open form.ps-dataset') as HTMLFormElement;
    (form.querySelector('input[name="dataset"]') as HTMLInputElement).value = name;
    (form.querySelector('input[name="episode"]') as HTMLInputElement).value = episode;
    form.dispatchEvent(new m.window.Event('submit', { cancelable: true }));
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0));
  };
  try {
    m.ui.setStatus({ recorded: 0, opened: null, playing: null, host: 'psbx', can: { open: true } } as any);
    const form = m.root.querySelector('.ps-open form.ps-dataset') as HTMLFormElement;
    assert.ok(form.querySelector('button[data-word="datasetOpen"]'));
    assert.equal(form.querySelector('.ps-hint')!.textContent, word('datasetHintOpen'));
    m.answers(() => ({ source: 'lerobot/demo#3', count: 3, duration: 2, unmatched: [] }));
    await paste('lerobot/demo', '3');
    assert.deepEqual(read, [['lerobot/demo', '3']]);
    assert.deepEqual(m.posts, [['stream/play', { record: RECORD, file: 'lerobot/demo#3', position: true, motion: true }]]);
    assert.deepEqual(m.said, [word('datasetReading', { repo: 'lerobot/demo', n: 3 }), word('openedPlaying', { file: 'lerobot/demo#3' })]);
    // a dataset that cannot be read: said in its own words, nothing posted
    await paste('lerobot/other', '0');
    assert.equal(m.said.at(-1), word('datasetNoRobot', { type: 'unitree_g1' }));
    assert.equal(m.posts.length, 1);
    // neither box: nothing is fetched or sent
    for (const box of m.root.querySelectorAll('input[type=checkbox]') as NodeListOf<HTMLInputElement>) box.checked = false;
    await paste('lerobot/demo', '3');
    assert.equal(m.said.at(-1), word('sendNothing'));
    assert.equal(read.length, 2);
    assert.equal(m.posts.length, 1);
  } finally { m.done(); }
});

test('without a dataset reader, and on Node-RED, 記録 has no dataset field', () => {
  const m = mounted();
  try {
    m.ui.setStatus({ recorded: 0, opened: null, playing: null, host: 'psbx', can: { open: true } } as any);
    assert.equal(m.root.querySelector('form.ps-dataset'), null);
  } finally { m.done(); }
  const n = mounted('ja', async () => ({ record: RECORD, label: 'x' }));
  try {
    n.ui.setStatus({ recorded: 0, login: { signedIn: false, handle: null }, opened: null, playing: null });
    assert.equal(n.root.querySelector('form.ps-dataset'), null);
  } finally { n.done(); }
});
