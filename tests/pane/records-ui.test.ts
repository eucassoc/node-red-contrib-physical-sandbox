// What the records part of the pane shows (src/pane/records-ui.ts) and the robots lists (src/pane/place-ui.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { collisionLines, collisionMarks, linkedLine, mountRecordsUi, myRecordRows, NAME, openedLine, playAgainBody, playingLine, recordingLine, saveButtons, siteResetOffered, unsentLines, type PaneStatus } from '../../src/pane/records-ui.js';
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
  assert.deepEqual(unsentLines({ unsent: [{ name: 'walk', ref: 'ada/walk', mode: 'over' }] }), [{ name: 'walk', text: 'PS.com 未保存: walk' }]);
  assert.deepEqual(unsentLines({}), []);
});

test('再生 and 頭へ play what the hub has open, never opening it again; with nothing open they do nothing', () => {
  assert.deepEqual(playAgainBody({ opened: { ref: 'ada/walk', version: '3', own: true } }), { replay: true });
  assert.deepEqual(playAgainBody({ opened: { file: 'a.json' } }), { replay: true }, 'a file opened in another pane too');
  assert.equal(playAgainBody({ opened: null }), null);
  assert.equal(playAgainBody(null), null);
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

test('the person\'s own PS.com records: each row opens its ref; signed out, offline or none, a line says why', () => {
  assert.deepEqual(myRecordRows({ signedIn: true, rows: [{ ref: 'ada/walk', title: '歩く', version: '2' }, { ref: 'ada/turn', title: null, version: '1' }, { title: 'no ref' }] }), {
    rows: [
      { ref: 'ada/walk', label: '歩く', detail: 'ada/walk（バージョン 2）' },
      { ref: 'ada/turn', label: 'ada/turn', detail: 'ada/turn（バージョン 1）' },
    ],
    note: null,
  });
  assert.deepEqual(myRecordRows({ signedIn: true, rows: [] }), { rows: [], note: ja('myRecordsNone') });
  assert.deepEqual(myRecordRows({ rows: [], signedIn: false }), { rows: [], note: ja('myRecordsSignedOut') });
  assert.deepEqual(myRecordRows({ rows: [], offline: true }), { rows: [], note: ja('myRecordsOffline') });
  assert.deepEqual(myRecordRows(null), { rows: [], note: ja('myRecordsOffline') });
});

test('「現地をもとに戻す」 is offered only when the scene\'s site is not the plugin\'s', () => {
  assert.equal(siteResetOffered('yard', { defaultSite: 'local' }), true);
  assert.equal(siteResetOffered('local', { defaultSite: 'local' }), false);
  assert.equal(siteResetOffered(null, { defaultSite: 'local' }), false);
  assert.equal(siteResetOffered('yard', null), false);
  assert.equal(ja('site', { site: 'yard' }), '現地: yard');
});

// 2026-11-17: a robot once placed could only be removed and dragged in again, always facing 0°
test('a placed robot is re-placed and turned under its own id, keeping what the other act left', () => {
  const scene = { site: 'local', names: {}, devices: [{ id: 'so101-1', product: 'physical-sandbox/so101:1', pose: { xyz: [0.08, 0.06, 0], rpy: [0, 0, Math.PI / 3] } }] };
  const [row] = placedRows(scene);
  assert.deepEqual(row.xy, [0.08, 0.06]);
  assert.equal(row.yawDeg, 60);
  // Re-placed: where the floor was clicked, facing as it did
  assert.deepEqual(moveRequest(row, { xy: [0.2, 0.1] }), { id: 'so101-1', product: 'physical-sandbox/so101:1', xyz: [0.2, 0.1, 0], yaw: Math.PI / 3 });
  // Turned: where it stands, facing the degrees typed
  assert.deepEqual(moveRequest(row, { yawDeg: -90 }), { id: 'so101-1', product: 'physical-sandbox/so101:1', xyz: [0.08, 0.06, 0], yaw: -Math.PI / 2 });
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
async function mounted(fn: (o: { play: HTMLElement; posts: [string, unknown][]; said: string[]; records: ReturnType<typeof mountRecordsUi>; answer: (path: string, body: unknown) => Promise<any>; plays: any[]; doc: Document }) => Promise<void>, answer?: (path: string, body: unknown) => Promise<any>) {
  const dom = new JSDOM('<!doctype html><body></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  try {
    const doc = dom.window.document;
    const root = () => { const e = doc.createElement('section'); doc.body.append(e); return e; };
    const play = root();
    const posts: [string, unknown][] = [];
    const said: string[] = [];
    const o = { play, posts, said, records: null as any, answer: answer ?? (async () => ({})), plays: [] as any[], doc };
    const api = { get: async (path: string) => (path === 'plays' ? { plays: o.plays } : { signedIn: false, rows: [] }), post: (path: string, body?: unknown) => { posts.push([path, body]); return o.answer(path, body); }, upload: async () => ({}), url: (p: string) => p } as any;
    o.records = mountRecordsUi({ playRoot: play, saveRoot: root(), accountRoot: root(), api, say: (text) => said.push(text) });
    await fn(o);
  } finally {
    forgetLangListeners();
    dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  }
}

const settle = () => new Promise((done) => setTimeout(done, 0));

test('the collision select shows the hub\'s mode and posts a change', async () => {
  let release!: (v: any) => void;
  await mounted(async ({ play, posts, records, said }) => {
    records.setStatus({ collision: collision({ mode: 'stopRobot' }) } as PaneStatus);
    const select = play.querySelector('select[name="collision"]') as HTMLSelectElement;
    assert.ok(select, 'a select in the play section');
    assert.deepEqual([...select.options].map((o) => [o.value, o.textContent]), [
      ['off', '調べない'], ['notify', '知らせるだけ'], ['stopRobot', '当たったロボットを止める'], ['stopAll', '全体を止める'],
    ]);
    assert.equal(select.value, 'stopRobot');
    assert.match(play.textContent ?? '', /衝突時/);

    select.value = 'stopAll';
    select.dispatchEvent(new window.Event('change'));
    assert.deepEqual(posts, [['scene/collision', { mode: 'stopAll' }]]);
    assert.equal(select.disabled, true, 'while the hub has not answered');
    release({ status: { collision: collision({ mode: 'stopAll' }) } });
    await settle();
    assert.equal(select.disabled, false);
    assert.equal(select.value, 'stopAll');

    // refused: back to the hub's mode, and said as the other controls say it
    select.value = 'off';
    select.dispatchEvent(new window.Event('change'));
    release(Promise.reject(new PaneError('だめです', 'bad-mode', 400)));
    await settle();
    assert.equal(select.disabled, false);
    assert.equal(select.value, 'stopRobot', 'the hub\'s mode (its status still says stopRobot)');
    assert.deepEqual(said, ['だめです']);
  }, () => new Promise((done) => { release = done; }));
});

test('the go-on button shows only while paused and posts stream/resume', async () => {
  await mounted(async ({ play, posts, records }) => {
    const button = play.querySelector('[data-word="resume"]') as HTMLButtonElement;
    assert.ok(button);
    assert.equal(button.textContent, '続ける');
    records.setStatus({ collision: collision({ mode: 'stopAll' }) } as PaneStatus);
    assert.equal(button.hidden, true);
    records.setStatus({ collision: collision({ mode: 'stopAll', paused: true }) } as PaneStatus);
    assert.equal(button.hidden, false);
    button.click();
    assert.deepEqual(posts, [['stream/resume', undefined]]);
    records.setStatus({ collision: collision({ mode: 'stopAll' }) } as PaneStatus);
    assert.equal(button.hidden, true);
  });
});

test('the line under the ps play nodes names the pairs and the stopped robots', async () => {
  const status = { collision: collision({ mode: 'stopAll', pairs: [['left', 'right']], stopped: [{ name: 'cart', with: 'left' }], paused: true }) } as PaneStatus;
  assert.deepEqual(collisionLines(status), ['当たり: left と right', 'cart は left に当たるので止まりました', '当たったので一時停止しました']);
  assert.deepEqual(collisionLines({ collision: collision() } as PaneStatus), []);
  assert.deepEqual(collisionLines({}), []);
  // the stage marks both robots of a pair as hit, and the stopped ones as stopped
  assert.deepEqual(collisionMarks(status), { hit: ['left', 'right'], stopped: ['cart'] });
  assert.deepEqual(collisionMarks({}), { hit: [], stopped: [] });
  await mounted(async ({ play, records }) => {
    records.setStatus(status);
    const lines = [...play.querySelectorAll('.ps-collision-line')].map((e) => e.textContent);
    assert.deepEqual(lines, collisionLines(status));
    const plays = play.querySelector('.ps-plays')!;
    const box = play.querySelector('.ps-collision') as HTMLElement;
    assert.ok(plays.compareDocumentPosition(box) & 4, 'under the ps play nodes');
    records.setStatus({ collision: collision() } as PaneStatus);
    assert.deepEqual([...play.querySelectorAll('.ps-collision-line')].map((e) => e.textContent), []);
  });
});

test('a status with no collision (an older hub) shows no collision part and does not throw', async () => {
  await mounted(async ({ play, records }) => {
    records.setStatus({ recorded: 1 } as PaneStatus);
    assert.equal((play.querySelector('.ps-collision') as HTMLElement).hidden, true);
    records.setStatus({ collision: collision() } as PaneStatus);
    assert.equal((play.querySelector('.ps-collision') as HTMLElement).hidden, false);
  });
});

test('the sign-in line: the address is a link that opens in another tab, the words around it stay text', () => {
  const dom = new JSDOM('<!doctype html><p id="line"></p>');
  const document = dom.window.document;
  const line = document.getElementById('line')!;
  const url = 'https://physicalsandbox.com/app/?new';
  linkedLine(line, ja('loginCode', { url, code: '123456' }), url);
  const link = line.querySelector('a')!;
  assert.equal(link.getAttribute('href'), url);
  assert.equal(link.textContent, url);
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
  assert.equal(line.textContent, ja('loginCode', { url, code: '123456' }));
  assert.equal(line.querySelectorAll('a').length, 1);

  // An address that is not http(s) is never a link; a line without the address is plain text
  linkedLine(line, 'open javascript:alert(1) now', 'javascript:alert(1)');
  assert.equal(line.querySelector('a'), null);
  assert.equal(line.textContent, 'open javascript:alert(1) now');
  linkedLine(line, 'no address here', url);
  assert.equal(line.querySelector('a'), null);
  assert.equal(line.textContent, 'no address here');
});

// 2026-12-03: playing is the ps play nodes' (their settings choose the record); signing in is in the nodes' settings
test('再生 lists the ps play nodes with 再生 or 停止, which start or stop them; with none, a line says how to add one', async () => {
  await mounted(async ({ play, posts, records, plays }) => {
    await records.refreshPlays();
    assert.equal((play.querySelector('.ps-plays') as HTMLElement).children.length, 0);
    const none = [...play.querySelectorAll('p')].find((p) => p.textContent === WORDS.playsNone.ja)!;
    assert.equal(none.hidden, false, 'with no ps play node, how to add one');
    plays.push({ id: 'p1', label: 'pickplace', playing: false }, { id: 'p2', label: 'walk', playing: true });
    await records.refreshPlays();
    const rows = [...play.querySelectorAll('.ps-play-node')].map((li) => li.textContent);
    assert.deepEqual(rows, ['pickplace 再生', 'walk 停止 再生中']);
    assert.equal(none.hidden, true);
    (play.querySelector('[data-play="p1"] button') as HTMLButtonElement).click();
    (play.querySelector('[data-play="p2"] button') as HTMLButtonElement).click();
    await settle();
    assert.deepEqual(posts.filter(([p]) => p === 'plays/command'), [['plays/command', { id: 'p1', command: 'start' }], ['plays/command', { id: 'p2', command: 'stop' }]]);
  });
});

test('signed out, the pane says to sign in in the nodes\' settings, there is no sign-in button, and the save part says so too', async () => {
  await mounted(async ({ records, doc }) => {
    records.setStatus({ login: { signedIn: false, handle: null } } as PaneStatus);
    const text = doc.body.textContent ?? '';
    assert.ok(text.includes(WORDS.signInInNode.ja));
    assert.ok(text.includes(WORDS.saveSignIn.ja));
    assert.equal(doc.querySelector('[data-word="login"]'), null);
    records.setStatus({ login: { signedIn: true, handle: 'ada' } } as PaneStatus);
    assert.ok((doc.body.textContent ?? '').includes('ada でログインしています'));
    assert.equal([...doc.querySelectorAll('p')].find((p) => p.textContent === WORDS.saveSignIn.ja)?.hidden, true);
  });
});
