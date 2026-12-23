// What the records part of the pane shows (src/pane/records-ui.ts) and the robots lists (src/pane/place-ui.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { collisionLines, collisionMarks, mountRecordsUi, openedLine, playingLine, recordingLine, saveButtons, unsentLines, type PaneStatus } from '../../src/pane/records-ui.js';
import { NAME } from '../../src/plugin/actions.js';
import { machineRows, moveRequest, placedRows, placeRequest, rowAt, turnedBy } from '../../src/pane/place-ui.js';
import { PaneError } from '../../src/pane/comms-client.js';
import { forgetLangListeners, setLang, WORDS } from '../../src/pane/words.js';

/** A key's words in one language, filled in (as the pane's `say` does). */
const fill = (language: 'ja' | 'en') => (key: keyof typeof WORDS, params: Record<string, unknown> = {}): string =>
  WORDS[key][language].replace(/\{(\w+)\}/g, (all, name) => (Object.hasOwn(params, name) ? String(params[name]) : all));
const ja = fill('ja');


setLang('ja'); // these lines are checked in Japanese (the language tests are in words.test.ts)

const signedIn = { signedIn: true, handle: 'ada' };

test('上書き保存 is offered only over the signed-in person\'s own opened PS.com record; a new record always', () => {
  assert.deepEqual(saveButtons(null), { over: false, asNew: true });
  assert.deepEqual(saveButtons({ login: signedIn, opened: null }), { over: false, asNew: true });
  assert.deepEqual(saveButtons({ login: signedIn, opened: { file: 'walk.json' } }), { over: false, asNew: true });
  assert.deepEqual(saveButtons({ login: signedIn, opened: { ref: 'bob/walk', version: '2', own: false } }), { over: false, asNew: true });
  assert.deepEqual(saveButtons({ login: signedIn, opened: { ref: 'ada/walk', version: '2', own: true } }), { over: true, asNew: true });
  assert.deepEqual(saveButtons({ login: { signedIn: false, handle: null }, opened: { ref: 'ada/walk', version: '2', own: true } }), { over: false, asNew: true }, 'signed out since');
});

test('the lines: what the stream holds, the opened record, what is playing, the copies PS.com does not have', () => {
  assert.equal(recordingLine({ recorded: 12 }), '流れている動きを記録中（12 件）');
  assert.equal(recordingLine(null), '流れている動きを記録中（0 件）');
  assert.equal(openedLine({ opened: { ref: 'ada/walk', version: '3', own: true } }), '開いている記録: ada/walk（バージョン 3）');
  assert.equal(openedLine({ opened: { file: 'walk.record.json' } }), '開いている記録: walk.record.json');
  assert.equal(openedLine({ opened: null }), ja('openedNone'));
  assert.equal(playingLine({ playing: { source: 'ada/walk:3', t: 1, duration: 12.34 } }), '再生中: ada/walk:3（12.3 秒）');
  assert.equal(playingLine({ playing: null }), null);
  assert.deepEqual(unsentLines({ unsent: [{ name: 'walk', ref: 'ada/walk', mode: 'over' }] }), [{ name: 'walk', text: 'PS.com 未保存: walk', local: '' }]);
  // 2026-12-23 (growth pending 39): a copy naming a robot only this computer has says which, and where it is kept
  assert.deepEqual(unsentLines({ unsent: [{ name: 'mine', ref: 'mine', mode: 'new', local: ['myarm', 'tool'], file: '/u/mine.record.json' }] }),
    [{ name: 'mine', text: 'PS.com 未保存: mine', local: '（手元のロボット myarm、tool を使うため、psbx push で上げてください）', file: '/u/mine.record.json' }]);
  // 2026-12-09: a kept copy is told by the name its person gave it, not only by the made catalog name
  assert.deepEqual(unsentLines({ unsent: [{ name: 'rec-r-1-abcdef', ref: 'rec-r-1-abcdef', mode: 'new', title: '東京駅 テスト' }] }),
    [{ name: 'rec-r-1-abcdef', text: 'PS.com 未保存: 東京駅 テスト（rec-r-1-abcdef）', local: '' }]);
  assert.deepEqual(unsentLines({}), []);
});

test('a new record\'s name follows the catalog rule', () => {
  for (const ok of ['ab', 'walk-2', 'a1b2']) assert.match(ok, NAME);
  for (const bad of ['a', '-ab', 'ab-', 'Walk', 'a_b', 'x'.repeat(40)]) assert.doesNotMatch(bad, NAME);
});

test('the robots list takes the rows of GET machines; the placed list says which could not be drawn', () => {
  assert.deepEqual(machineRows({ machines: [
    { ref: 'physical-sandbox/openarm:3', label: 'OpenArm', source: 'catalog', kind: 'machine', bundle: {} },
    { ref: 'mybot', label: '', source: 'local', kind: 'machine' },
    { label: 'no ref' },
  ] }), [
    { ref: 'physical-sandbox/openarm:3', label: 'OpenArm', source: 'catalog', kind: 'machine' },
    { ref: 'mybot', label: 'mybot', source: 'local', kind: 'machine' },
  ]);
  assert.deepEqual(machineRows(null), []);
  const scene = { site: 'local', names: {}, devices: [{ id: 'openarm-1', product: 'physical-sandbox/openarm:3' }, { id: 'ghost-1', product: 'gone/ghost:1' }] };
  assert.deepEqual(placedRows(scene, [{ deviceId: 'ghost-1', product: 'gone/ghost:1' }]), [
    { id: 'openarm-1', product: 'physical-sandbox/openarm:3', note: null, xy: [0, 0], yawDeg: 0 },
    { id: 'ghost-1', product: 'gone/ghost:1', note: 'gone/ghost:1 を読み込めませんでした', xy: [0, 0], yawDeg: 0 },
  ]);
  assert.deepEqual(placeRequest('physical-sandbox/openarm', [1.5, -0.25]), { product: 'physical-sandbox/openarm', xyz: [1.5, -0.25, 0], yaw: 0 });
});

// 2026-11-17: a robot once placed could only be removed and dragged in again, always facing 0°
test('a placed robot is re-placed and turned under its own id, keeping what the other act left', () => {
  const scene = { site: 'local', names: {}, devices: [{ id: 'so101-1', product: 'physical-sandbox/so101:1', pose: { xyz: [0.08, 0.06, 0], rpy: [0, 0, Math.PI / 3] } }] };
  const [row] = placedRows(scene);
  assert.deepEqual(row.xy, [0.08, 0.06]);
  assert.equal(row.yawDeg, 60);
  // Re-placed: where the floor was clicked, facing as it did
  assert.deepEqual(moveRequest(row, { xy: [0.2, 0.1] }), { id: 'so101-1', product: 'physical-sandbox/so101:1', xyz: [0.2, 0.1], yaw: Math.PI / 3 }, 'no height: the hub keeps its own');
  assert.deepEqual(moveRequest(row, { xy: [0.2, 0.1], height: 0.74 }).xyz, [0.2, 0.1, 0.74], 'onto a surface 0.74 m up');
  // Turned: where it stands, facing the degrees typed
  assert.deepEqual(moveRequest(row, { yawDeg: -90 }), { id: 'so101-1', product: 'physical-sandbox/so101:1', xyz: [0.08, 0.06], yaw: -Math.PI / 2 });
  // ← turns it left (counter-clockwise seen from above), → right, 15° a press, kept within -180..180
  assert.equal(turnedBy(60, 'ArrowLeft'), 75);
  assert.equal(turnedBy(60, 'ArrowRight'), 45);
  assert.equal(turnedBy(175, 'ArrowLeft'), -170);
  assert.equal(turnedBy(60, 'Enter'), null);
});

// 2026-11-17: the same hands as PS.com's screen: a click on a robot picks it
test('a click picks the placed robot standing nearest it on the page, within reach', () => {
  const scene = { site: 'local', names: {}, devices: [
    { id: 'a-1', product: 'x/a:1', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } },
    { id: 'b-1', product: 'x/b:1', pose: { xyz: [1, 0, 0], rpy: [0, 0, 0] } },
  ] };
  const rows = placedRows(scene);
  // the page shows a metre as 100 px, the site's origin at (200, 200)
  const pageOf = ([x, y]: [number, number]) => ({ x: 200 + x * 100, y: 200 - y * 100 });
  assert.equal(rowAt(rows, { x: 210, y: 195 }, pageOf)?.id, 'a-1');
  assert.equal(rowAt(rows, { x: 285, y: 205 }, pageOf)?.id, 'b-1');
  assert.equal(rowAt(rows, { x: 500, y: 200 }, pageOf), null, 'out of reach of both');
  // a robot behind the camera has no page point
  assert.equal(rowAt(rows, { x: 200, y: 200 }, () => null), null);
});

// 2026-12-01: what to do on a hit, and the hits, in the play section

const collision = (extra: Record<string, unknown> = {}) => ({ mode: 'notify', pairs: [], stopped: [], paused: false, ...extra });

/** The records part mounted in jsdom with an api that keeps what it is sent; run `fn`, then let the page go. */
async function mounted(fn: (o: { save: HTMLElement; posts: [string, unknown][]; said: string[]; records: ReturnType<typeof mountRecordsUi>; answer: (path: string, body: unknown) => Promise<any>; doc: Document }) => Promise<void>, answer?: (path: string, body: unknown) => Promise<any>) {
  const dom = new JSDOM('<!doctype html><body></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  try {
    const doc = dom.window.document;
    const root = () => { const e = doc.createElement('section'); doc.body.append(e); return e; };
    const save = root();
    const posts: [string, unknown][] = [];
    const said: string[] = [];
    const o = { save, posts, said, records: null as any, answer: answer ?? (async () => ({})), doc };
    const api = { get: async () => ({ signedIn: false, rows: [] }), post: (path: string, body?: unknown) => { posts.push([path, body]); return o.answer(path, body); }, upload: async () => ({}), url: (p: string) => p } as any;
    o.records = mountRecordsUi({ saveRoot: save, api, say: (text) => said.push(text) });
    await fn(o);
  } finally {
    forgetLangListeners();
    dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  }
}

const settle = () => new Promise((done) => setTimeout(done, 0));

test('the bands\' lines name the pairs and the stopped robots; the stage marks them', () => {
  const status = { collision: collision({ mode: 'stopAll', pairs: [['left', 'right']], stopped: [{ name: 'cart', with: 'left' }], paused: true }) } as PaneStatus;
  assert.deepEqual(collisionLines(status), ['当たり: left と right', 'cart は left に当たるので止まりました', '当たったので一時停止しました']);
  assert.deepEqual(collisionLines({ collision: collision() } as PaneStatus), []);
  assert.deepEqual(collisionLines({}), []);
  // the stage marks both robots of a pair as hit, and the stopped ones as stopped
  assert.deepEqual(collisionMarks(status), { hit: ['left', 'right'], stopped: ['cart'] });
  assert.deepEqual(collisionMarks({}), { hit: [], stopped: [] });
});

// 2026-12-15: signed out, a save says how to sign in (no note stands in 記録 ▾); there is no sign-in button
test('signed out, a save says it is kept until signed in with the nodes\' settings; there is no sign-in button', async () => {
  await mounted(async ({ records, doc, said }) => {
    records.setStatus({ login: { signedIn: false, handle: null } } as PaneStatus);
    assert.equal([...doc.querySelectorAll('p')].find((p) => p.textContent === WORDS.saveSignIn.ja), undefined);
    assert.equal(doc.querySelector('[data-word="login"]'), null);
    (doc.querySelector('[data-word="saveNew"]') as HTMLButtonElement).click();
    (doc.querySelector('form.ps-form') as HTMLFormElement).requestSubmit();
    await settle();
    assert.ok(said.at(-1)!.endsWith(WORDS.saveSignIn.ja), said.at(-1));
  }, async () => ({ saved: true, name: 'x' }));
});

// 2026-12-15: 記録 ▾ holds the record, its saves, and under 再生 ステージに送信 and 衝突時; no other setting
test('記録 holds no other setting: no site, no list of plays, no switch; it says which record a save over writes, under 再生', async () => {
  await mounted(async ({ save, records }) => {
    records.setStatus({
      recorded: 2, login: { signedIn: true, handle: 'ada' }, agentFrames: true, defaultSite: 'local',
      opened: { ref: 'ada/walk', version: '3', own: true }, playing: { source: 'agent', t: 0, duration: 4 },
      collision: collision({ mode: 'stopAll', paused: true }),
    } as PaneStatus);
    assert.deepEqual([...save.querySelectorAll('select')].map((s) => s.name), ['collision', 'episode']);
    assert.deepEqual([...save.querySelectorAll('input[type="checkbox"]')].map((i) => (i as HTMLInputElement).name), ['position', 'motion']);
    for (const word of ['siteReset', 'resume', 'stop', 'play', 'playsHeading']) assert.equal(save.querySelector(`[data-word="${word}"]`), null, word);
    assert.equal(save.querySelector('.ps-plays'), null);
    const opened = [...save.querySelectorAll('p')].find((p) => p.textContent?.includes('ada/walk'))!;
    assert.equal(opened.textContent, openedLine({ opened: { ref: 'ada/walk', version: '3', own: true } } as PaneStatus));
    assert.ok(opened.closest('.ps-play-block'), 'under 再生');
  });
});

// 2026-12-09: the pane asked for the catalog name (a-z, 0-9, -); PS.com asks for none
test('a new record is saved under the name as typed, spaces and all, or under none', async () => {
  const { newSaveBody } = await import('../../src/pane/records-ui.js');
  assert.deepEqual(newSaveBody('  東京駅 テスト_1 '), { mode: 'new', title: '東京駅 テスト_1' });
  assert.deepEqual(newSaveBody('   '), { mode: 'new' });
});

test('collisionMarks: a robot a pane found in a building is red too', () => {
  const marks = collisionMarks({ collision: { mode: 'notify', pairs: [], stopped: [], paused: false, solid: [{ name: 'walk', kind: 'building' }], stops: [] } } as any);
  assert.deepEqual(marks, { hit: ['walk'], stopped: [] });
});
