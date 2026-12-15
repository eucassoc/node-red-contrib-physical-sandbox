// 「比べる」 in the pane (src/pane/compare-ui.ts): offered where the hub says so, two records' motions of one
// robot drawn twice on the stage, the numbers in a panel, two files written; nothing sent to the hub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { compareOffered, mountCompareUi } from '../../src/pane/compare-ui.js';
import { csvRows, csvText, jointsAt, motionOf, shownNumber } from '../../src/pane/compare-rules.js';
import { DatasetRefusal } from '../../src/pane/lerobot.js';
import { PaneError } from '../../src/pane/comms-client.js';
import { forgetLangListeners, setLang, say as word } from '../../src/pane/words.js';
import { armBundle } from '../pscom/helpers/robot-bundle.js';

const arm = (id: string, extra: Record<string, unknown> = {}) => ({ id, product: 'physical-sandbox/arm:1', parent: 'site', ...extra });
const moves = (id: string, shoulder: number[], gripper: number[]) => ({ deviceId: id, samples: shoulder.map((v, i) => ({ t: i, joints: { shoulder: v, gripper: gripper[i] } })) });
const recordOf = (devices: unknown[], traces: unknown[], names?: Record<string, string>) => ({
  schemaVersion: 3, equipment: { site: { id: 'local' }, devices }, ...(names ? { names } : {}), traces, routes: [],
});
const POSE = { xyz: [1, 2, 0], rpy: [0, 0, 0.5] };
const A = recordOf([arm('arm-1', { pose: POSE })], [moves('arm-1', [0, 0.4, 0.8, 0.8], [0.04, 0.04, 0, 0])]);
const B = recordOf([arm('arm-1', { pose: { xyz: [5, 5, 0], rpy: [0, 0, 0] } })], [moves('arm-1', [0, 0.2, 0.6, 1, 1], [0.04, 0.04, 0.04, 0, 0])]);
const OFFERED = { recorded: 0, opened: null, playing: null, host: 'psbx', can: { open: true, compare: true } } as any;
const OPENED = { ...OFFERED, opened: { file: 'a.record.json' } };

/** A record opened in the pane (the hub gives it as A): the status says so, and `record/opened` answers it. */
function opensA(m: { hub: { opened: unknown }; ui: { setStatus(s: unknown): void } }, record: unknown, file: string, status: Record<string, unknown> = OFFERED): void {
  m.hub.opened = { record, source: { file } };
  m.ui.setStatus({ ...status, opened: { file } });
}

/** The compare part mounted in jsdom over a fake hub and a fake stage, with what it asked, drew, said and wrote. */
function mounted(language = 'ja', given: { scene?: unknown; fails?: boolean; dataset?: boolean; local?: boolean; bundle?: unknown } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="menu"><div class="ps-open"></div><p id="after"></p></div><div id="panel" hidden></div></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  setLang(language);
  const gets: string[] = [];
  const posts: unknown[] = [];
  const said: string[] = [];
  const calls: unknown[][] = [];
  const saved: { name: string; text: string; type: string }[] = [];
  const frames: ((ms: number) => void)[] = [];
  /** What the dataset reader was asked for; it answers B for a name with "b" in it, else A. */
  const read: [string, string][] = [];
  const dataset = async (name: string, episode: string) => {
    read.push([name, episode]);
    if (name === 'lerobot/other') throw new DatasetRefusal('datasetNoRobot', { type: 'unitree_g1' });
    return { record: name.includes('b') ? B : A, label: `${name}#${episode}` };
  };
  /** Readers of this computer's files that read nothing: a folder's episode 4 is B, any other A; a HDF5's demo 1 is B, 0 is A. */
  const local = {
    folder: async (files: ArrayLike<File>, episode: string) => {
      read.push(['folder', episode]);
      if (episode === '9') throw new DatasetRefusal('datasetNoEpisode', { n: 9 });
      return { record: episode === '4' ? B : A, label: `svla#${episode}` };
    },
    isaac: {
      list: async (file: File) => ({ name: file.name, env: 'Isaac-Stack-Cube-Franka-IK-Rel-v0', demos: [{ name: 'demo_0', index: 0, steps: 4 }, { name: 'demo_1', index: 1, steps: 5 }], robot: {}, file: {} }),
      read: async (listed: { name: string }, index: number) => { read.push(['hdf5', String(index)]); return { record: index === 1 ? B : A, label: `${listed.name}#${index}`, assumedStep: true }; },
    },
  };
  const hub = { opened: null as unknown, get: null as ((path: string) => unknown) | null };
  const stageState = { picked: null as string | null };
  const api = {
    get: async (path: string) => {
      gets.push(path);
      const given = hub.get?.(path);
      if (given !== undefined) return given;
      return path === 'record/opened' && hub.opened ? hub.opened : {};
    },
    post: async (...args: unknown[]) => { posts.push(args); return {}; },
    upload: async (...args: unknown[]) => { posts.push(args); return {}; },
    url: (p: string) => p,
  } as any;
  const stage = {
    addGhost: async (key: string, o: any) => { calls.push(['addGhost', key, o]); if (given.fails) throw new Error('no such robot'); return given.bundle ?? armBundle(); },
    setGhostColour: (key: string, colour: string) => { calls.push(['setGhostColour', key, colour]); },
    setGhostJoints: (key: string, joints: unknown) => { calls.push(['setGhostJoints', key, joints]); },
    removeGhost: (key: string) => { calls.push(['removeGhost', key]); },
    setHidden: (id: string | null) => { calls.push(['setHidden', id]); },
    picked: () => stageState.picked,
    fit: () => { calls.push(['fit']); },
  };
  const menu = dom.window.document.getElementById('menu')!;
  const panel = dom.window.document.getElementById('panel')!;
  const ui = mountCompareUi({
    menuRoot: menu, panel, api, stage,
    scene: () => (given.scene ?? { devices: [arm('arm-1')], names: { 'arm-1': 'arm-1' } }) as any,
    say: (text) => { said.push(text); },
    frame: (fn) => { frames.push(fn); return frames.length; },
    cancelFrame: () => { frames.length = 0; },
    save: (name, text, type) => { saved.push({ name, text, type }); },
    ...(given.dataset ? { dataset } : {}),
    ...(given.local ? { local } : {}),
  });
  /** Type a dataset and an episode into the field and press its button. */
  const paste = async (name: string, episode = '0') => {
    const form = menu.querySelector('form.ps-dataset') as HTMLFormElement;
    (form.querySelector('input[name="dataset"]') as HTMLInputElement).value = name;
    (form.querySelector('input[name="episode"]') as HTMLInputElement).value = episode;
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0));
  };
  /** Run the frame asked for last, at a time of the page's clock [ms]. */
  const frameAt = (ms: number) => { const fn = frames.pop(); assert.ok(fn, 'a frame was asked for'); frames.length = 0; fn(ms); };
  const button = (key: string) => (menu.querySelector(`[data-word="${key}"]`) ?? panel.querySelector(`[data-word="${key}"]`)) as HTMLButtonElement | null;
  const row = (name: string) => panel.querySelector(`[data-row="${name}"]`) as HTMLElement | null;
  const last = (what: string, key?: string) => calls.filter((c) => c[0] === what && (key === undefined || c[1] === key)).at(-1);
  const done = () => {
    setLang(null);
    forgetLangListeners();
    dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  };
  return { ui, menu, panel, gets, posts, said, calls, saved, frames, frameAt, hub, stageState, button, row, last, done, read, paste, window: dom.window };
}

const text = (record: unknown) => JSON.stringify(record);

const typeIn = async (input: HTMLInputElement, text: string) => { input.value = text; input.dispatchEvent(new (input.ownerDocument.defaultView as any).Event('input')); await new Promise((r) => setTimeout(r, 320)); await settle(); };
const enter = (input: HTMLInputElement) => input.dispatchEvent(new (input.ownerDocument.defaultView as any).KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

test('比べる is offered only where the hub says it can: an older hub shows nothing new', () => {
  assert.equal(compareOffered(null), false);
  assert.equal(compareOffered({ recorded: 0 }), false);
  assert.equal(compareOffered({ host: 'psbx', can: { open: true } } as any), false);
  assert.equal(compareOffered({ can: { compare: true } } as any), true);
  const m = mounted();
  try {
    m.ui.setStatus({ recorded: 0, opened: null, playing: null });
    assert.equal(m.button('compare'), null);
    assert.equal(m.menu.children.length, 2, 'nothing added to the menu');
    m.ui.setStatus(OFFERED);
    const button = m.button('compare')!;
    assert.equal(button.textContent, '比べる…');
    assert.equal(button.closest('.ps-compare-start')!.previousElementSibling!.className, 'ps-open', 'under 「記録を開く」');
    m.ui.setStatus({ recorded: 0, opened: null, playing: null });
    assert.equal((button.closest('.ps-compare-start') as HTMLElement).hidden, true);
    m.ui.setStatus(OFFERED);
    assert.equal((button.closest('.ps-compare-start') as HTMLElement).hidden, false);
    assert.equal(m.menu.querySelectorAll('[data-word="compare"]').length, 1, 'made once');
  } finally { m.done(); }
});

test('with a record opened, the file chosen is B: the robot is drawn twice at A\'s place, the scene\'s own hidden, and nothing goes to the hub', async () => {
  const m = mounted();
  try {
    m.ui.setStatus(OPENED);
    m.hub.opened = { record: A, source: { file: 'a.record.json' } };
    m.button('compare')!.click();
    assert.equal(m.menu.querySelector('.ps-compare-ask')!.textContent, word('compareChooseB'));
    await m.ui.chosen(text(B), 'b.record.json');
    assert.deepEqual(m.gets, ['record/opened']);
    assert.deepEqual(m.posts, [], 'nothing is sent');
    const ghosts = m.calls.filter((c) => c[0] === 'addGhost');
    assert.deepEqual(ghosts, [
      ['addGhost', 'compare-a', { product: 'physical-sandbox/arm:1', pose: POSE, colour: '#ff8a3d' }],
      ['addGhost', 'compare-b', { product: 'physical-sandbox/arm:1', pose: POSE, colour: '#3d8bff' }],
    ]);
    assert.deepEqual(m.last('setHidden'), ['setHidden', 'arm-1']);
    assert.equal(m.last('fit'), undefined, 'the eye stays: the robot stood there already');
    assert.equal(m.ui.comparing(), true);
    assert.equal(m.panel.hidden, false);
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-label')].map((e) => e.textContent), ['a.record.json', 'b.record.json']);
    assert.equal(m.said.at(-1), word('compareStarted', { a: 'a.record.json', b: 'b.record.json' }));
    // both posed at the start of the common clock
    assert.deepEqual(m.last('setGhostJoints', 'compare-a'), ['setGhostJoints', 'compare-a', { shoulder: 0, gripper: 0.04 }]);
    assert.deepEqual(m.last('setGhostJoints', 'compare-b'), ['setGhostJoints', 'compare-b', { shoulder: 0, gripper: 0.04 }]);
    // the slider runs to the longer of the two
    assert.equal((m.panel.querySelector('input[type=range]') as HTMLInputElement).max, '4');
  } finally { m.done(); }
});

// 2026-12-14 (the owner): 「開いている記録と比較対象だけ開かせるんじゃないの？」 — A is the opened record only
test('with no record opened, 比べる says to open one first, and a record given is not taken as A', async () => {
  const m = mounted();
  try {
    m.ui.setStatus(OFFERED);
    m.button('compare')!.click();
    const ask = m.menu.querySelector('.ps-compare-ask') as HTMLElement;
    assert.equal(ask.hidden, false);
    assert.equal(ask.textContent, '先に記録を開いてください');
    await m.ui.chosen(text(A), 'first.json');
    assert.equal(m.ui.comparing(), false);
    assert.equal(m.said.at(-1), '先に記録を開いてください');
    // Opened, the next one given is B against it: chosen once
    opensA(m, A, 'first.json');
    m.button('compareFromFile')!.click();
    assert.equal(ask.textContent, word('compareChooseB'));
    await m.ui.chosen(text(B), 'second.json');
    assert.equal(m.ui.comparing(), true);
    assert.equal(ask.hidden, true);
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-label')].map((e) => e.textContent), ['first.json', 'second.json']);
  } finally { m.done(); }
});

test('the status says a record is opened but the hub has none to give: nothing is compared, and opening one is asked for', async () => {
  const m = mounted();
  try {
    m.ui.setStatus(OPENED);
    m.button('compare')!.click();
    await m.ui.chosen(text(B), 'second.json');
    assert.equal(m.ui.comparing(), false);
    assert.equal(m.said.at(-1), '先に記録を開いてください');
  } finally { m.done(); }
});

test('a file that is not a version 3 record is refused in words, and so is a pair with no robot to compare', async () => {
  const m = mounted();
  try {
    m.ui.setStatus(OPENED);
    m.hub.opened = { record: A, source: { file: 'a.record.json' } };
    m.button('compare')!.click();
    await m.ui.chosen('{not json', 'broken.json');
    assert.equal(m.said.at(-1), word('compareNotRecord', { file: 'broken.json' }));
    await m.ui.chosen(text({ ...B, schemaVersion: 2 }), 'old.json');
    assert.equal(m.said.at(-1), word('compareNotRecord', { file: 'old.json' }));
    // B holds another product
    await m.ui.chosen(text(recordOf([{ id: 'x', product: 'acme/arm:1' }], [moves('x', [0, 1], [0, 0])])), 'other.json');
    assert.equal(m.said.at(-1), word('compareNoRobot'));
    // B's robot does not move its joints
    await m.ui.chosen(text(recordOf([arm('arm-1')], [])), 'still.json');
    assert.equal(m.said.at(-1), word('compareNoRobot'));
    assert.equal(m.ui.comparing(), false);
    assert.equal(m.calls.length, 0, 'the stage is not touched');
    assert.equal(m.panel.hidden, true);
  } finally { m.done(); }
});

test('of several robots the picked one is compared; with none picked the first, and the pane says which', async () => {
  const two = (shift: number) => recordOf(
    [arm('left', { pose: POSE }), arm('right', { pose: { xyz: [3, 0, 0], rpy: [0, 0, 0] } })],
    [moves('left', [0, 0.4 + shift, 0.8], [0.04, 0.04, 0]), moves('right', [0, 0.1 + shift, 0.2], [0.04, 0.04, 0])],
  );
  const scene = { devices: [arm('left'), arm('right')], names: { left: 'left', right: 'right' } };
  const m = mounted('ja', { scene });
  try {
    m.ui.setStatus(OPENED);
    m.hub.opened = { record: two(0), source: { ref: 'ada/pick', version: '2', own: true } };
    await m.ui.chosen(text(two(0.1)), 'b.json');
    assert.equal(m.said.at(-1), word('compareUsing', { name: 'left' }));
    assert.deepEqual(m.last('setHidden'), ['setHidden', 'left']);
    assert.equal(m.panel.querySelector('.ps-compare-label')!.textContent, 'ada/pick:2');

    m.stageState.picked = 'right';
    await m.ui.chosen(text(two(0.1)), 'b.json');
    assert.equal(m.said.at(-1), word('compareStarted', { a: 'ada/pick:2', b: 'b.json' }));
    assert.deepEqual(m.last('setHidden'), ['setHidden', 'right']);
    assert.deepEqual((m.last('addGhost', 'compare-a')![2] as any).pose, { xyz: [3, 0, 0], rpy: [0, 0, 0] });
    // the comparison before was taken away first
    assert.ok(m.calls.some((c) => c[0] === 'removeGhost' && c[1] === 'compare-a'));
  } finally { m.done(); }
});

test('the two are drawn where the scene\'s own robot stands, not where the record put it: only the motion is the record\'s', async () => {
  const where = { xyz: [2, -1, 0.3], rpy: [0, 0, 1.2] };
  const m = mounted('ja', { scene: { devices: [arm('arm-1', { pose: where })], names: { 'arm-1': 'arm-1' } } });
  try {
    m.ui.setStatus(OPENED);
    m.hub.opened = { record: A, source: { file: 'a.record.json' } };
    m.button('compare')!.click();
    await m.ui.chosen(text(B), 'b.record.json');
    const ghosts = m.calls.filter((c) => c[0] === 'addGhost');
    assert.deepEqual(ghosts.map((c) => (c[2] as any).pose), [where, where]);
    assert.deepEqual(m.posts, [], 'nothing is sent: the scene stays as the person stood it');
    // a scene robot that says no place of its own falls back to the record's
  } finally { m.done(); }
});

test('a robot that does not stand in the scene is compared all the same: nothing is hidden', async () => {
  const m = mounted('ja', { scene: { devices: [], names: {} } });
  try {
    opensA(m, A, 'a.json');
    m.button('compare')!.click();
    await m.ui.chosen(text(B), 'b.json');
    assert.equal(m.ui.comparing(), true);
    assert.deepEqual(m.last('setHidden'), ['setHidden', null]);
    // nothing of the scene shows where it is: the eye takes the two in
    assert.ok(m.last('fit'));
  } finally { m.done(); }
});

test('a robot that cannot be drawn, or motions that cannot be compared, are said and leave the stage as it was', async () => {
  const m = mounted('ja', { fails: true });
  try {
    opensA(m, A, 'a.json');
    m.button('compare')!.click();
    await m.ui.chosen(text(B), 'b.json');
    assert.equal(m.said.at(-1), word('notDrawn', { product: 'physical-sandbox/arm:1' }));
    assert.equal(m.ui.comparing(), false);
    assert.equal(m.panel.hidden, true);
    assert.equal(m.calls.some((c) => c[0] === 'setHidden' && c[1] !== null), false);
  } finally { m.done(); }

  const n = mounted();
  try {
    opensA(n, A, 'a.json');
    n.button('compare')!.click();
    // B names another joint
    const other = recordOf([arm('arm-1')], [{ deviceId: 'arm-1', samples: [{ t: 0, joints: { elbow: 0 } }, { t: 1, joints: { elbow: 1 } }] }]);
    await n.ui.chosen(text(other), 'b.json');
    assert.equal(n.said.at(-1), word('compareDifferentJoints'));
    assert.equal(n.ui.comparing(), false);
    assert.deepEqual(n.calls.slice(-2), [['removeGhost', 'compare-a'], ['removeGhost', 'compare-b']]);
    assert.equal(n.calls.some((c) => c[0] === 'setHidden' && c[1] !== null), false);
  } finally { n.done(); }
});

/** A comparison of A and B under way. */
async function comparing(language = 'ja') {
  const m = mounted(language);
  opensA(m, A, 'a.json');
  m.button('compare')!.click();
  await m.ui.chosen(text(B), 'b.json');
  return m;
}

test('the page\'s own clock plays both from the start: each posed from its record at the same time, the shorter holding its end', async () => {
  const m = await comparing();
  try {
    const [ma, mb] = [motionOf(A, 'arm-1')!, motionOf(B, 'arm-1')!];
    const seek = m.panel.querySelector('input[type=range]') as HTMLInputElement;
    assert.equal(m.button('pause')!.textContent, word('pause'), 'playing');
    m.frameAt(1000);
    m.frameAt(2500);
    assert.deepEqual(m.last('setGhostJoints', 'compare-a')![2], jointsAt(ma, 1.5));
    assert.deepEqual(m.last('setGhostJoints', 'compare-b')![2], jointsAt(mb, 1.5));
    assert.equal(Number(seek.value), 1.5);
    assert.match(m.panel.querySelector('.ps-compare-clock')!.textContent!, /1\.50/);
    // paused: the clock stands
    m.button('pause')!.click();
    assert.equal(m.button('play')!.textContent, word('play'));
    assert.equal(m.frames.length, 0);
    // played again, to the end: A (3 s) holds its last pose while B (4 s) goes on, then it stops
    m.button('play')!.click();
    m.frameAt(5000);
    m.frameAt(7000);
    assert.equal(Number(seek.value), 3.5);
    assert.deepEqual(m.last('setGhostJoints', 'compare-a')![2], jointsAt(ma, 3));
    assert.deepEqual(m.last('setGhostJoints', 'compare-b')![2], jointsAt(mb, 3.5));
    m.frameAt(9000);
    assert.equal(Number(seek.value), 4);
    assert.ok(m.button('play'), 'stopped at the end');
    assert.equal(m.frames.length, 0);
    // played from the end: from the start again
    m.button('play')!.click();
    m.frameAt(20000);
    assert.equal(Number(seek.value), 0);
    // the hub is asked only for the opened record (A), once; nothing is sent
    assert.deepEqual(m.gets, ['record/opened']);
    assert.equal(m.posts.length, 0, 'no hub call');
  } finally { m.done(); }
});

test('the slider moves both; a click on the largest gap goes to its time and pauses', async () => {
  const m = await comparing();
  try {
    const [ma, mb] = [motionOf(A, 'arm-1')!, motionOf(B, 'arm-1')!];
    const seek = m.panel.querySelector('input[type=range]') as HTMLInputElement;
    seek.value = '2.5';
    seek.dispatchEvent(new m.window.Event('input'));
    assert.deepEqual(m.last('setGhostJoints', 'compare-a')![2], jointsAt(ma, 2.5));
    assert.deepEqual(m.last('setGhostJoints', 'compare-b')![2], jointsAt(mb, 2.5));
    const result = m.ui.result()!;
    const max = m.row('toolMax')!;
    max.click();
    assert.equal(Number(seek.value), result.tool_deviation_m.at_s);
    assert.deepEqual(m.last('setGhostJoints', 'compare-b')![2], jointsAt(mb, result.tool_deviation_m.at_s));
    assert.ok(m.button('play'), 'paused');
    assert.equal(m.frames.length, 0);
    // the chart's marker stands at that time
    const marker = m.panel.querySelector('.ps-compare-marker')!;
    const width = Number(m.panel.querySelector('svg')!.getAttribute('viewBox')!.split(' ')[2]);
    assert.equal(Number(marker.getAttribute('x1')), Math.round((result.tool_deviation_m.at_s / 4) * width * 100) / 100);
    assert.ok(m.panel.querySelector('svg path')!.getAttribute('d')!.startsWith('M0,'));
  } finally { m.done(); }
});

test('the table: the tool gap, the path shape, the durations, the jerk, the grasps, each joint, and what is not known yet with its reason', async () => {
  const m = await comparing();
  try {
    const d = m.ui.result()!;
    const cell = (name: string) => m.row(name)!.querySelector('td')!.textContent!;
    const head = (name: string) => m.row(name)!.querySelector('th')!.textContent!;
    assert.equal(head('toolMax'), '手先のずれ（最大）');
    assert.equal(cell('toolMax'), word('compareMaxValue', { v: shownNumber(d.tool_deviation_m.max), t: d.tool_deviation_m.at_s.toFixed(2) }));
    assert.equal(head('toolMean'), '手先のずれ（平均）');
    assert.equal(head('shape'), '道の形のずれ');
    assert.equal(head('duration'), '長さ');
    assert.equal(cell('duration'), word('compareDurationValue', { a: '3.00', b: '4.00', diff: '1.00' }));
    assert.equal(head('jerk'), 'なめらかさ（躍度）');
    assert.equal(head('grasps'), 'つかむ瞬間');
    assert.equal(cell('grasps'), word('compareGraspCounts', { a: 1, b: 1 }));
    assert.equal(head('grasp-0'), word('compareGraspN', { n: 1 }));
    assert.equal(head('joints'), '関節');
    assert.equal(head('joint-shoulder'), 'shoulder');
    assert.match(cell('joint-shoulder'), /rad/);
    assert.ok(m.row('joint-gripper'));
    assert.equal(head('unknown'), 'まだ分からない物');
    for (const name of ['clearance', 'reach', 'world']) assert.equal(cell(`unknown-${name}`), word('compareWhyDepth'));
    assert.equal(m.row('unknown-grasps'), null, 'the grasps were found');
  } finally { m.done(); }
});

test('each of the two colours is changed from eight swatches or freely, on the stage and in the panel', async () => {
  const m = await comparing();
  try {
    const sides = [...m.panel.querySelectorAll('.ps-compare-side')] as HTMLElement[];
    assert.equal(sides.length, 2);
    const swatch = sides[1].querySelector('.ps-compare-swatch') as HTMLButtonElement;
    const palette = sides[1].querySelector('.ps-compare-palette') as HTMLElement;
    assert.equal(palette.hidden, true);
    swatch.click();
    assert.equal(palette.hidden, false);
    const colours = [...palette.querySelectorAll('button[data-colour]')] as HTMLButtonElement[];
    assert.equal(colours.length, 8);
    colours[2].click();
    assert.deepEqual(m.last('setGhostColour'), ['setGhostColour', 'compare-b', colours[2].dataset.colour]);
    assert.equal(swatch.dataset.colour, colours[2].dataset.colour);
    const free = palette.querySelector('input[type=color]') as HTMLInputElement;
    free.value = '#123456';
    free.dispatchEvent(new m.window.Event('input'));
    assert.deepEqual(m.last('setGhostColour'), ['setGhostColour', 'compare-b', '#123456']);
    // A's own
    (sides[0].querySelector('.ps-compare-swatch') as HTMLButtonElement).click();
    (sides[0].querySelectorAll('button[data-colour]')[3] as HTMLButtonElement).click();
    assert.equal(m.last('setGhostColour')![1], 'compare-a');
  } finally { m.done(); }
});

test('比較を書き出す saves compare.json (the comparison) and compare.csv (its rows) from the browser', async () => {
  const m = await comparing();
  try {
    m.button('compareExport')!.click();
    assert.deepEqual(m.saved.map((f) => [f.name, f.type]), [['compare.json', 'application/json'], ['compare.csv', 'text/csv']]);
    const d = m.ui.result()!;
    assert.deepEqual(JSON.parse(m.saved[0].text), JSON.parse(JSON.stringify(d)));
    assert.equal(m.saved[1].text, csvText(csvRows(d)));
    assert.ok(m.saved[1].text.startsWith('item,value,unit,at_s,note\r\n'));
    assert.equal(m.posts.length, 0);
    assert.equal(m.said.at(-1), word('compareExported'));
  } finally { m.done(); }
});

test('比べるのをやめる takes the two robots and the panel away and shows the scene\'s own again', async () => {
  const m = await comparing();
  try {
    m.calls.length = 0;
    m.button('compareStop')!.click();
    assert.deepEqual(m.calls, [['removeGhost', 'compare-a'], ['removeGhost', 'compare-b'], ['setHidden', null]]);
    assert.equal(m.panel.hidden, true);
    assert.equal(m.panel.children.length, 0);
    assert.equal(m.ui.comparing(), false);
    assert.equal(m.frames.length, 0);
    assert.equal(m.ui.result(), null);
  } finally { m.done(); }
});

test('another record opened while comparing ends the comparison: what is shown is the record that plays', async () => {
  const m = await comparing();
  try {
    m.ui.setStatus({ ...OFFERED, opened: { file: 'a.json' } }); // the same status again (the hub says it often): nothing changes
    assert.equal(m.ui.comparing(), true);
    m.calls.length = 0;
    m.ui.setStatus({ ...OPENED, opened: { file: 'another.record.json' } });
    assert.equal(m.ui.comparing(), false);
    assert.deepEqual(m.calls, [['removeGhost', 'compare-a'], ['removeGhost', 'compare-b'], ['setHidden', null]]);
    assert.equal(m.panel.hidden, true);
  } finally { m.done(); }
});

test('in English nothing of it is Japanese, and a grasp that was not found is said with why', async () => {
  const m = mounted('en');
  try {
    const noGrip = (id: string, values: number[]) => ({ deviceId: id, samples: values.map((v, i) => ({ t: i, joints: { shoulder: v } })) });
    opensA(m, recordOf([arm('arm-1')], [noGrip('arm-1', [0, 0.4, 0.8, 0.8])]), 'a.json');
    assert.equal(m.button('compare')!.textContent, 'Compare…');
    m.button('compare')!.click();
    assert.doesNotMatch(m.menu.textContent ?? '', /[ぁ-んァ-ヶ一-龠]/);
    await m.ui.chosen(text(recordOf([arm('arm-1')], [noGrip('arm-1', [0, 0.2, 0.6, 1, 1])])), 'b.json');
    assert.equal(m.row('unknown-grasps')!.querySelector('td')!.textContent, word('compareWhyNoGripper'));
    assert.doesNotMatch(m.panel.textContent ?? '', /[ぁ-んァ-ヶ一-龠]/);
    assert.match(m.panel.textContent ?? '', /Tool-tip gap \(max\)/);
    assert.equal(m.button('compareStop')!.textContent, 'Stop comparing');
    assert.equal(m.button('compareExport')!.textContent, 'Export the comparison');
    // the language changes: the panel is written again
    setLang('ja');
    assert.match(m.panel.textContent ?? '', /手先のずれ（最大）/);
  } finally { m.done(); }
});

// ---- a LeRobot episode on Hugging Face as a record to compare (2026-12-13) ----

test('with a record opened, a dataset pasted and its button pressed is compared as B: one action, and nothing goes to the hub', async () => {
  const m = mounted('ja', { dataset: true });
  try {
    m.ui.setStatus(OPENED);
    m.hub.opened = { record: A, source: { file: 'a.record.json' } };
    const form = m.menu.querySelector('.ps-compare-start form.ps-dataset') as HTMLFormElement;
    assert.ok(form.querySelector('button[data-word="datasetCompare"]'));
    assert.equal(form.querySelector('.ps-hint')!.textContent, word('datasetHintCompare'));
    await m.paste('lerobot/b', '4');
    assert.deepEqual(m.read, [['lerobot/b', '4']]);
    assert.ok(m.said.includes(word('datasetReading', { repo: 'lerobot/b', n: 4 })));
    assert.equal(m.ui.comparing(), true);
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-label')].map((e) => e.textContent), ['a.record.json', 'lerobot/b#4']);
    assert.deepEqual(m.gets, ['record/opened']);
    assert.deepEqual(m.posts, []);
  } finally { m.done(); }
});

test('with no record opened, a dataset given is not taken as A; opened, a dataset or a file is B', async () => {
  const m = mounted('ja', { dataset: true });
  try {
    m.ui.setStatus(OFFERED);
    await m.paste('lerobot/a#3');
    assert.equal(m.ui.comparing(), false);
    assert.equal(m.said.at(-1), '先に記録を開いてください');
    opensA(m, A, 'a.record.json');
    await m.paste('lerobot/b', '4');
    assert.equal(m.ui.comparing(), true);
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-label')].map((e) => e.textContent), ['a.record.json', 'lerobot/b#4']);
    assert.deepEqual(m.posts, []);
    await m.ui.chosen(text(B), 'b.json');
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-label')].map((e) => e.textContent), ['a.record.json', 'b.json']);
  } finally { m.done(); }
});

test('a dataset that cannot be read is said in its own words and changes nothing; without a reader the field is not there', async () => {
  const m = mounted('ja', { dataset: true });
  try {
    m.ui.setStatus(OPENED);
    m.hub.opened = { record: A, source: { file: 'a.record.json' } };
    await m.paste('lerobot/other');
    assert.equal(m.said.at(-1), word('datasetNoRobot', { type: 'unitree_g1' }));
    assert.equal(m.ui.comparing(), false);
    assert.equal(m.calls.length, 0);
    assert.deepEqual(m.gets, []);
  } finally { m.done(); }
  const n = mounted();
  try {
    n.ui.setStatus(OFFERED);
    assert.equal(n.menu.querySelector('form.ps-dataset'), null);
  } finally { n.done(); }
});

// ---- a LeRobot folder or an Isaac Lab HDF5 of this computer as a record to compare (2026-12-14) ----

/** Hand an input files as the browser's chooser does. */
const choose = (m: ReturnType<typeof mounted>, input: HTMLInputElement, files: unknown[]) => {
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new m.window.Event('change'));
};
const pause = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); };
const folderFiles = (top: string) => ['meta/info.json', 'data/chunk-000/file-000.parquet'].map((path) => ({ webkitRelativePath: `${top}/${path}`, name: path.split('/').pop(), size: 10 }));

test('「フォルダ」 and 「HDF5」 give an episode or a demo as B against the opened record; they are read in the page and nothing goes to the hub but the ask for it', async () => {
  const m = mounted('ja', { local: true });
  try {
    // offered wherever comparing is, with no 記録を開く
    m.ui.setStatus({ recorded: 0, opened: null, playing: null, host: 'psbx', can: { compare: true } } as any);
    assert.equal(m.button('compareFromFolder')!.hidden, false);
    assert.equal(m.button('compareFromFolder')!.textContent, 'LeRobot（フォルダ）');
    assert.equal(m.button('compareFromHdf5')!.hidden, false);
    const folderForm = m.menu.querySelector('.ps-compare-start form.ps-folder') as HTMLFormElement;
    const hdf5Form = m.menu.querySelector('.ps-compare-start form.ps-hdf5') as HTMLFormElement;
    assert.ok(folderForm.querySelector('button[data-word="folderCompareGo"]'));
    assert.ok(hdf5Form.querySelector('button[data-word="hdf5CompareGo"]'));
    assert.equal(folderForm.querySelector('.ps-hint')!.textContent, word('localHintCompare'));
    m.button('compareFromFolder')!.click();
    assert.equal(folderForm.parentElement!.hidden, false);
    // no record opened: the folder's episode 3 is not taken as A
    choose(m, folderForm.querySelector('input[type=file]') as HTMLInputElement, folderFiles('svla'));
    const episode = folderForm.querySelector('input[name="episode"]') as HTMLInputElement;
    episode.value = '3';
    folderForm.dispatchEvent(new m.window.Event('submit', { cancelable: true }));
    await pause();
    assert.equal(m.ui.comparing(), false);
    assert.ok(m.said.includes('先に記録を開いてください'));
    // opened: its episode 4 is B
    opensA(m, A, 'a.record.json', { recorded: 0, playing: null, host: 'psbx', can: { compare: true } });
    episode.value = '4';
    folderForm.dispatchEvent(new m.window.Event('submit', { cancelable: true }));
    await pause();
    assert.ok(m.said.includes(word('folderReading', { name: 'svla', n: 4 })));
    assert.equal(m.ui.comparing(), true);
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-label')].map((e) => e.textContent), ['a.record.json', 'svla#4']);
    // a refusal is said in its own words
    episode.value = '9';
    folderForm.dispatchEvent(new m.window.Event('submit', { cancelable: true }));
    await pause();
    assert.equal(m.said.at(-1), word('datasetNoEpisode', { n: 9 }));
    // with a record opened: a HDF5's demo is B, and the hub is asked only for the opened record
    m.ui.setStatus({ ...OPENED, can: { compare: true } });
    m.hub.opened = { record: A, source: { file: 'a.record.json' } };
    m.button('compareFromHdf5')!.click();
    assert.equal(folderForm.parentElement!.hidden, true);
    choose(m, hdf5Form.querySelector('input[type=file]') as HTMLInputElement, [{ name: 'stack.hdf5', size: 10 }]);
    await pause();
    (hdf5Form.querySelector('select[name="demo"]') as HTMLSelectElement).value = '1';
    hdf5Form.dispatchEvent(new m.window.Event('submit', { cancelable: true }));
    await pause();
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-label')].map((e) => e.textContent), ['a.record.json', 'stack.hdf5#1']);
    assert.equal(m.said.at(-1), `${word('compareStarted', { a: 'a.record.json', b: 'stack.hdf5#1' })} ${word('isaacAssumed', { s: 0.05 })}`);
    assert.deepEqual(m.read, [['folder', '3'], ['folder', '4'], ['folder', '9'], ['hdf5', '1']]);
    assert.ok(m.gets.every((g) => g === 'record/opened'), 'the hub is asked only for the opened record');
    assert.deepEqual(m.posts, []);
  } finally { m.done(); }
  const n = mounted();
  try {
    n.ui.setStatus(OFFERED);
    assert.equal(n.button('compareFromFolder'), null, 'no readers: no folder way');
    assert.equal(n.button('compareFromHdf5'), null);
  } finally { n.done(); }
});

// ---- an episode of a trial, or a record of PS.com, as a record to compare (2026-12-13) ----

const TRIALS = { ...OFFERED, can: { open: true, compare: true, trials: true } };
const PSCOM = { ...OFFERED, can: { open: true, compare: true, pscom: true } };
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); };

test('the ways to give a record stand in one row, each unfolding its own input, one at a time; a way the hub does not offer is not there', async () => {
  const m = mounted('ja', { dataset: true });
  try {
    m.ui.setStatus(OFFERED);
    assert.equal(m.button('compareFromTrial')!.hidden, true);
    assert.equal(m.button('compareFromPscom')!.hidden, true);
    assert.equal(m.button('compareFromPublic')!.hidden, true);
    assert.equal(m.button('compareFromDataset')!.hidden, false);
    const folds = () => [...m.menu.querySelectorAll('.ps-compare-fold')].map((e) => (e as HTMLElement).hidden);
    assert.deepEqual(folds(), [true, true, true, true], 'all folded to begin with');
    m.ui.setStatus({ ...OFFERED, can: { open: true, compare: true, trials: true, pscom: true } });
    assert.equal(m.button('compareFromTrial')!.hidden, false);
    assert.equal(m.button('compareFromPscom')!.hidden, false);
    assert.equal(m.button('compareFromPublic')!.hidden, false);
    // As PS.com's: the ways stand under 比べる…, folded until it is pressed, the PS record file first
    const ways = m.menu.querySelector('.ps-compare-ways') as HTMLElement;
    assert.equal(ways.hidden, true);
    m.button('compare')!.click();
    assert.equal(ways.hidden, false);
    assert.equal(m.button('compareFromFile')!.parentElement, m.button('compareFromTrial')!.parentElement, 'in one row with the file way');
    assert.equal(m.button('compareFromFile')!.parentElement!.firstElementChild, m.button('compareFromFile'));
    // PS.com's ways first (マイカタログ, PS.com の公開記録, Hugging Face), psbx's trials after them
    m.button('compareFromDataset')!.click();
    assert.deepEqual(folds(), [true, true, false, true]);
    assert.equal(m.button('compareFromDataset')!.getAttribute('aria-expanded'), 'true');
    m.button('compareFromTrial')!.click();
    assert.deepEqual(folds(), [true, true, true, false]);
    m.button('compareFromTrial')!.click();
    assert.deepEqual(folds(), [true, true, true, true], 'pressed again: folded');
    // the hub stops offering one that is unfolded
    m.button('compareFromPublic')!.click();
    m.ui.setStatus(OFFERED);
    assert.deepEqual(folds(), [true, true, true, true]);
    await settle(); // the lists asked for when unfolded
  } finally { m.done(); }
  const n = mounted();
  try {
    n.ui.setStatus(TRIALS);
    assert.equal(n.button('compareFromDataset'), null, 'no reader: no dataset way');
  } finally { n.done(); }
});

test('where the hub lists the episodes of trials, one chosen is compared as B: read from the hub, called by its trial and number', async () => {
  const m = mounted();
  try {
    m.ui.setStatus({ ...TRIALS, opened: { file: 'a.record.json' } });
    m.hub.opened = { record: A, source: { file: 'a.record.json' } };
    m.hub.get = (path) => {
      if (path === 'trials') return { episodes: [{ trial: 't5', episode: 0, result: 'success' }, { trial: 't5', episode: 1, result: 'fail', reason: 'dropped' }] };
      if (path.startsWith('trials/record?')) return { record: B, file: 't5 #1' };
      return undefined;
    };
    const select = m.menu.querySelector('.ps-compare-start select[name="episode"]') as HTMLSelectElement;
    m.button('compareFromTrial')!.click();
    await settle();
    assert.deepEqual([...select.options].map((o) => o.textContent), [word('compareTrialEpisodes'), 't5 #0（できた）', 't5 #1（できなかった: dropped）']);
    select.selectedIndex = 2;
    select.dispatchEvent(new m.window.Event('change'));
    await settle();
    assert.deepEqual(m.gets, ['trials', 'trials/record?trial=t5&episode=1', 'record/opened']);
    assert.ok(m.said.includes(word('compareReading', { name: 't5 #1' })));
    assert.equal(m.ui.comparing(), true);
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-label')].map((e) => e.textContent), ['a.record.json', 't5 #1']);
    assert.equal(select.selectedIndex, 0, 'back to its title');
    assert.deepEqual(m.posts, [], 'nothing is played or sent');
    // a trial whose name needs it is written safely into the address
    m.hub.get = (path) => (path === 'trials' ? { episodes: [{ trial: 'pick & place', episode: 2, result: 'unknown' }] } : path.startsWith('trials/record?') ? { record: B } : undefined);
    m.button('compareFromTrial')!.click();
    m.button('compareFromTrial')!.click();
    await settle();
    select.selectedIndex = 1;
    select.dispatchEvent(new m.window.Event('change'));
    await settle();
    assert.ok(m.gets.includes('trials/record?trial=pick%20%26%20place&episode=2'));
    assert.equal(m.panel.querySelectorAll('.ps-compare-label')[1].textContent, 'pick & place #2');
  } finally { m.done(); }
});

test('where the hub reads records of PS.com, one is compared from one\'s own list (マイカタログ) or by handle/name (PS.com の公開記録); what the hub refuses is said in its words', async () => {
  const m = mounted();
  try {
    m.ui.setStatus({ ...PSCOM, opened: { file: 'a.record.json' } });
    m.hub.opened = { record: A, source: { file: 'a.record.json' } };
    m.hub.get = (path) => {
      if (path === 'records/mine') return { signedIn: true, rows: [{ ref: 'ada/walk', version: '2', title: '歩く' }] };
      if (path === 'records/get?ref=bob%2Fdance') return { record: B, ref: 'bob/dance', version: '3', latest: '3', own: false };
      if (path === 'records/get?ref=ada%2Fwalk') return { record: B, ref: 'ada/walk', version: '2', latest: '2', own: true };
      if (path.startsWith('records/get?')) throw new PaneError('ada/secret は PS.com にありません', 'not-found', 404);
      return undefined;
    };
    const input = m.menu.querySelector('.ps-compare-start [data-form="pscom"] input[name="ref"]') as HTMLInputElement;
    assert.equal(input.placeholder, '名前 または handle/name');
    assert.equal(m.menu.querySelector('.ps-compare-start [data-form="pscom"] button[type="submit"]'), null, 'no search button: candidates come as one types');
    m.button('compareFromPscom')!.click();
    await settle();
    // by handle/name, Enter
    await typeIn(input, '  bob/dance ');
    enter(input);
    await settle();
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-label')].map((e) => e.textContent), ['a.record.json', 'bob/dance:3']);
    assert.equal(input.value, '');
    // one's own, from マイカタログ's candidates
    const own = m.menu.querySelector('.ps-compare-start input[name="own"]') as HTMLInputElement;
    assert.equal(own.closest<HTMLElement>('.ps-own')!.hidden, false);
    own.dispatchEvent(new m.window.Event('focus'));
    await settle();
    const items = [...m.menu.querySelectorAll<HTMLButtonElement>('.ps-compare-start .ps-own .ps-suggest-item')];
    assert.deepEqual(items.map((b) => b.textContent), ['歩く（ada/walk）']);
    items[0].dispatchEvent(new m.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    items[0].click();
    await settle();
    assert.equal(m.panel.querySelectorAll('.ps-compare-label')[1].textContent, 'ada/walk:2');
    // refused: the hub's own words, and the comparison shown stays
    await typeIn(input, 'ada/secret');
    enter(input);
    await settle();
    assert.equal(m.said.at(-1), 'ada/secret は PS.com にありません');
    assert.equal(m.panel.querySelectorAll('.ps-compare-label')[1].textContent, 'ada/walk:2');
    // nothing typed: nothing asked
    await typeIn(input, '');
    const asked = m.gets.length;
    enter(input);
    await settle();
    assert.equal(m.gets.length, asked);
    assert.deepEqual(m.posts, []);
  } finally { m.done(); }
});

test('with a record opened, each way gives B, whichever it is; what the hub gives that is no record is refused', async () => {
  const m = mounted();
  try {
    opensA(m, A, 'a.record.json', { ...OFFERED, can: { open: true, compare: true, trials: true, pscom: true } });
    const opened = m.hub.opened;
    m.hub.get = (path) => {
      if (path === 'record/opened') return opened;
      if (path === 'trials') return { episodes: [{ trial: 't5', episode: 0, result: 'success' }] };
      if (path.startsWith('trials/record?')) return { record: B };
      if (path === 'records/mine') return { signedIn: false, rows: [] };
      if (path === 'records/get?ref=bob%2Fdance') return { record: B, ref: 'bob/dance', version: '3' };
      if (path === 'records/get?ref=bob%2Fold') return { record: { ...B, schemaVersion: 2 }, ref: 'bob/old', version: '1' };
      return undefined;
    };
    m.button('compareFromTrial')!.click();
    await settle();
    const select = m.menu.querySelector('.ps-compare-start select[name="episode"]') as HTMLSelectElement;
    select.selectedIndex = 1;
    select.dispatchEvent(new m.window.Event('change'));
    await settle();
    assert.equal(m.ui.comparing(), true);
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-label')].map((e) => e.textContent), ['a.record.json', 't5 #0']);
    const input = m.menu.querySelector('.ps-compare-start [data-form="pscom"] input[name="ref"]') as HTMLInputElement;
    assert.equal(m.menu.querySelector<HTMLElement>('.ps-compare-start .ps-own')!.hidden, true, 'signed out: no own field');
    await typeIn(input, 'bob/old');
    enter(input);
    await settle();
    assert.equal(m.said.at(-1), word('compareNotRecord', { file: 'bob/old:1' }));
    await typeIn(input, 'bob/dance');
    enter(input);
    await settle();
    assert.equal(m.ui.comparing(), true);
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-label')].map((e) => e.textContent), ['a.record.json', 'bob/dance:3']);
  } finally { m.done(); }
});

// ---- a robot with two or more arms: the tool-tip gap of each (2026-12-13) ----

import { readFileSync } from 'node:fs';
import { ARM_COLOURS } from '../../src/pane/compare-rules.js';

/** The two-arm robot of the conformance file, and two records of it (its second case). */
const TWO = JSON.parse(readFileSync(new URL('../fixtures/compare-conformance.json', import.meta.url), 'utf8')).two_arm;
const twoRecord = (motion: { t: number[]; joints: Record<string, number[]> }) => recordOf([arm('arm-1')], [{
  deviceId: 'arm-1', samples: motion.t.map((t, i) => ({ t, joints: Object.fromEntries(Object.entries(motion.joints).map(([n, v]) => [n, v[i]])) })),
}]);
async function comparingTwoArms(language = 'ja', bundle: unknown = TWO.bundle) {
  const m = mounted(language, { bundle });
  opensA(m, twoRecord(TWO.cases[1].a), 'a.json');
  m.button('compare')!.click();
  await m.ui.chosen(text(twoRecord(TWO.cases[1].b)), 'b.json');
  return m;
}

test('a two-arm robot: the table gives each arm\'s tool-tip gap, largest and mean, in place of the single tool\'s; a largest one pressed goes to its time', async () => {
  const m = await comparingTwoArms();
  try {
    const d = m.ui.result()!;
    const head = (name: string) => m.row(name)!.querySelector('th')!.textContent!;
    const cell = (name: string) => m.row(name)!.querySelector('td')!.textContent!;
    assert.equal(head('arm-left_arm-max'), '手先のずれ・左腕（最大）');
    assert.equal(head('arm-left_arm-mean'), '手先のずれ・左腕（平均）');
    assert.equal(head('arm-right_arm-max'), '手先のずれ・右腕（最大）');
    assert.equal(head('arm-right_arm-mean'), '手先のずれ・右腕（平均）');
    assert.equal(cell('arm-left_arm-max'), word('compareMaxValue', { v: shownNumber(d.chains.left_arm.max), t: d.chains.left_arm.at_s.toFixed(2) }));
    assert.equal(cell('arm-right_arm-mean'), word('compareMetres', { v: shownNumber(d.chains.right_arm.mean) }));
    // the single tool's two rows would say one arm again: not shown (its other rows are)
    assert.equal(m.row('toolMax'), null);
    assert.equal(m.row('toolMean'), null);
    assert.ok(m.row('shape') && m.row('duration') && m.row('jerk') && m.row('joints'));
    // the arms come first, in the bundle's order
    assert.deepEqual([...m.panel.querySelectorAll('tr')].slice(0, 4).map((tr) => (tr as HTMLElement).dataset.row), ['arm-left_arm-max', 'arm-left_arm-mean', 'arm-right_arm-max', 'arm-right_arm-mean']);
    const seek = m.panel.querySelector('input[type=range]') as HTMLInputElement;
    assert.notEqual(d.chains.left_arm.at_s, d.chains.right_arm.at_s);
    m.row('arm-left_arm-max')!.click();
    assert.equal(Number(seek.value), d.chains.left_arm.at_s);
    assert.ok(m.button('play'), 'paused');
    m.row('arm-right_arm-max')!.click();
    assert.equal(Number(seek.value), d.chains.right_arm.at_s);
    assert.equal(m.row('arm-left_arm-mean')!.classList.contains('ps-compare-jump'), false);
  } finally { m.done(); }
});

test('a two-arm robot: the chart has one line for each arm on one scale, each in its own colour, named under it', async () => {
  const m = await comparingTwoArms();
  try {
    const d = m.ui.result()!;
    const lines = [...m.panel.querySelectorAll('svg path')];
    assert.equal(lines.length, 2);
    assert.deepEqual(lines.map((l) => l.getAttribute('stroke')), [ARM_COLOURS[0], ARM_COLOURS[1]]);
    // the right arm's gap is the larger here: its line reaches the top, the left arm's does not
    assert.ok(d.chains.right_arm.max > d.chains.left_arm.max);
    const tops = lines.map((l) => Math.min(...l.getAttribute('d')!.split(' ').map((p) => Number(p.split(',')[1]))));
    assert.equal(tops[1], 0);
    assert.ok(tops[0] > 0);
    const legend = [...m.panel.querySelectorAll('.ps-compare-legend > span')] as HTMLElement[];
    assert.deepEqual(legend.map((e) => e.textContent), ['左腕', '右腕']);
    assert.deepEqual(legend.map((e) => (e.querySelector('i') as HTMLElement).dataset.colour), [ARM_COLOURS[0], ARM_COLOURS[1]]);
    assert.ok(m.panel.querySelector('.ps-compare-marker'));
  } finally { m.done(); }
});

test('a robot with one tool keeps its single rows, one line and no legend', async () => {
  const m = await comparing();
  try {
    assert.ok(m.row('toolMax') && m.row('toolMean'));
    assert.equal(m.panel.querySelector('[data-row^="arm-"]'), null);
    assert.equal(m.panel.querySelectorAll('svg path').length, 1);
    assert.equal(m.panel.querySelector('.ps-compare-legend'), null);
  } finally { m.done(); }
});

test('a two-arm robot: the files keep the single tool\'s figures and add each arm\'s after them; an arm of another name is called by it', async () => {
  const chains = [{ ...TWO.bundle.chains[0], name: 'torso_left' }, TWO.bundle.chains[1]];
  const m = await comparingTwoArms('en', { ...TWO.bundle, chains });
  try {
    assert.equal(m.row('arm-torso_left-max')!.querySelector('th')!.textContent, 'Tool-tip gap, torso_left (max)');
    assert.equal(m.row('arm-right_arm-max')!.querySelector('th')!.textContent, 'Tool-tip gap, Right arm (max)');
    assert.equal(m.row('arm-right_arm-mean')!.querySelector('th')!.textContent, 'Tool-tip gap, Right arm (mean)');
    assert.deepEqual([...m.panel.querySelectorAll('.ps-compare-legend > span')].map((e) => e.textContent), ['torso_left', 'Right arm']);
    assert.doesNotMatch(m.panel.textContent ?? '', /[ぁ-んァ-ヶ一-龠]/);
    m.button('compareExport')!.click();
    const d = m.ui.result()!;
    const kept = JSON.parse(m.saved[0].text);
    assert.deepEqual(kept.tool_deviation_m, d.tool_deviation_m);
    assert.deepEqual(Object.keys(kept).at(-1), 'chains');
    assert.deepEqual(Object.keys(kept.chains), ['torso_left', 'right_arm']);
    const lines = m.saved[1].text.trimEnd().split('\r\n');
    assert.ok(lines.includes(`tool_deviation.max,${d.tool_deviation_m.max},m,${d.tool_deviation_m.at_s},`));
    assert.deepEqual(lines.slice(-4).map((l) => l.split(',')[0]), ['chains.torso_left.tool_deviation.max', 'chains.torso_left.tool_deviation.mean', 'chains.right_arm.tool_deviation.max', 'chains.right_arm.tool_deviation.mean']);
  } finally { m.done(); }
});
