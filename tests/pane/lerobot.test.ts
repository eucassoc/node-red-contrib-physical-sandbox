// A LeRobot episode on Hugging Face read by the pane as a record (src/pane/lerobot.ts): what the
// field's text names, the robot's limits from its bundle, the refusals in words, the field itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { DatasetRefusal, createDatasetReader, datasetField, datasetRefOf, heldText, limitsOf, refusalText } from '../../src/pane/lerobot.js';
import { isRecord, motionOf } from '../../src/pane/compare-rules.js';
import { forgetLangListeners, setLang, say as word } from '../../src/pane/words.js';
import { INFO, NAMES, SO101_BUNDLE, fakeHub } from '../helpers/lerobot-fakes.js';

test('the dataset and the episode: the number after # in the text first, else the episode field, else 0', () => {
  assert.deepEqual(datasetRefOf('lerobot/demo', '4'), { repo: 'lerobot/demo', episode: 4 });
  assert.deepEqual(datasetRefOf(' lerobot/demo#3 ', '4'), { repo: 'lerobot/demo', episode: 3 });
  assert.deepEqual(datasetRefOf('https://huggingface.co/datasets/lerobot/demo', ''), { repo: 'lerobot/demo', episode: 0 });
  assert.deepEqual(datasetRefOf('lerobot/demo', ' 12 '), { repo: 'lerobot/demo', episode: 12 });
  for (const bad of [['', '0'], ['demo', '0'], ['https://example.com/a/b', '0'], ['lerobot/demo', '-1'], ['lerobot/demo', '1.5'], ['lerobot/demo', 'x']]) {
    assert.equal(datasetRefOf(bad[0], bad[1]), null, bad.join(' | '));
  }
});

test('the limits of a robot are its bundle\'s, for each joint that moves and has both', () => {
  assert.deepEqual(limitsOf(SO101_BUNDLE), {
    gripper: [-0.174533, 1.74533], wrist_roll: [-2.74385, 2.84121], wrist_flex: [-1.65806, 1.65806],
    elbow_flex: [-1.69, 1.69], shoulder_lift: [-1.74533, 1.74533], shoulder_pan: [-1.91986, 1.91986],
  });
  assert.deepEqual(limitsOf({ joints: [{ name: 'a', type: 'revolute', lower: 0 }, { name: 'b', type: 'continuous' }, { name: 'c', type: 'prismatic', lower: 0, upper: 0.1 }] }), { c: [0, 0.1] });
  assert.deepEqual(limitsOf(null), {});
});

/** A reader over the pretend Hugging Face, with the products whose bundle was asked for. */
function reader(given: Parameters<typeof fakeHub>[0] = {}, bundle: unknown = SO101_BUNDLE) {
  const hub = fakeHub(given);
  const products: string[] = [];
  let loads = 0;
  const read = createDatasetReader({
    fetchImpl: hub.fetchImpl,
    parquet: async () => { loads += 1; return hub.parquet; },
    bundleOf: async (product) => { products.push(product); if (!bundle) throw new Error('no such robot'); return bundle as Record<string, unknown>; },
    now: () => '2026-12-13T00:00:00.000Z',
  });
  return { read, hub, products, loads: () => loads };
}

test('an episode is read as a record of the catalog\'s robot: its joints in radians by the bundle\'s limits, named by the dataset and the episode', async () => {
  const r = reader();
  const got = await r.read('lerobot/demo#1', '0');
  assert.equal(got.label, 'lerobot/demo#1');
  assert.equal(isRecord(got.record), true);
  assert.equal(got.record.name, 'lerobot/demo #1');
  assert.equal(got.record.createdAt, '2026-12-13T00:00:00.000Z');
  assert.deepEqual(got.record.source, { huggingFace: 'lerobot/demo', episode: 1 });
  assert.equal(got.record.equipment.devices[0].product, 'physical-sandbox/so101');
  assert.deepEqual(r.products, ['physical-sandbox/so101']);
  const motion = motionOf(got.record, 'so101-1')!;
  assert.deepEqual(motion.t, [0, 0.5]);
  assert.ok(Math.abs(motion.joints.shoulder_pan[1] - 1.91986) < 1e-12);
  assert.ok(Math.abs(motion.joints.shoulder_lift[1] + 1.74533) < 1e-12);
  assert.ok(Math.abs(motion.joints.gripper[0] - (-0.174533 + 0.5 * (1.74533 + 0.174533))) < 1e-12);
  // only Hugging Face is asked, and the Parquet reader is loaded once it is needed
  assert.ok(r.hub.asked.length > 0 && r.hub.asked.every((url) => url.startsWith('https://huggingface.co/datasets/lerobot/demo/')));
  assert.equal(r.loads(), 1);
});

test('a gripper the dataset has but that is not moved is said by name; nothing is said when all of it moves', async () => {
  const got = await reader().read('lerobot/demo#1', '0');
  assert.deepEqual(got.held, []);
  assert.equal(heldText(got), '');
  setLang('ja');
  assert.equal(heldText({ ...got, held: ['RJ8', 'LJ8'] }), '手・グリッパー（RJ8, LJ8）は、値の意味を確認できていないため動かしていません');
  // many (the fingers of two hands): the first two and how many there are
  assert.equal(heldText({ ...got, held: ['a', 'b', 'c', 'd', 'e'] }), '手・グリッパー（a, b ほか 3 個）は、値の意味を確認できていないため動かしていません');
  setLang('en');
  assert.doesNotMatch(heldText({ ...got, held: ['RJ8'] }), /[ぁ-んァ-ヶ一-龠]/);
  setLang(null);
});

test('a robot of the catalog whose joints the dataset names as the catalog does is taken as radians, with no table of its own', async () => {
  // the fake dataset's joints are the SO arm's; called a UR5 here, with a "UR5" bundle of those joint names
  const bundle = { joints: NAMES.map((name) => ({ name, type: 'revolute', lower: -200, upper: 200 })) };
  const r = reader({ info: { ...INFO, robot_type: 'ur5e' } }, bundle);
  const got = await r.read('lerobot/demo#1', '0');
  assert.deepEqual(r.products, ['physical-sandbox/ur5']);
  assert.equal(got.record.equipment.devices[0].product, 'physical-sandbox/ur5');
  const motion = motionOf(got.record, 'ur5-1')!;
  assert.deepEqual(motion.joints.shoulder_pan, [0, 100], 'the values as they are');
});

test('the Parquet reader is not loaded for a text that names no dataset', async () => {
  const r = reader();
  await assert.rejects(r.read('not a dataset', '0'), (e: unknown) => e instanceof DatasetRefusal && e.key === 'datasetBadRef');
  assert.equal(r.loads(), 0);
  assert.deepEqual(r.hub.asked, []);
});

test('each refusal has its own sentence, in Japanese and in English', async () => {
  const key = async (r: ReturnType<typeof reader>, text = 'lerobot/demo', episode = '0') => {
    try { await r.read(text, episode); } catch (e) { return e instanceof DatasetRefusal ? [e.key, e.params] : ['thrown', String(e)]; }
    return ['read', {}];
  };
  assert.deepEqual(await key(reader({ offline: true })), ['datasetOffline', {}]);
  assert.deepEqual(await key(reader({ status: 404 })), ['datasetNotFound', {}]);
  assert.deepEqual(await key(reader({ status: 401 })), ['datasetNotPublic', {}]);
  assert.deepEqual(await key(reader({ info: { ...INFO, codebase_version: 'v1.6' } })), ['datasetVersion', {}]);
  assert.deepEqual(await key(reader({ info: { ...INFO, features: {} } })), ['datasetNoFeature', {}]);
  assert.deepEqual(await key(reader(), 'lerobot/demo', '7'), ['datasetNoEpisode', { n: 7 }]);
  assert.deepEqual(await key(reader({ info: { ...INFO, data_path: '../elsewhere.parquet' } })), ['datasetBadData', {}]);
  // a robot with no table of joints is said by its type, never guessed
  const READ = 'SO-100, SO-101, OpenArm, Panda, UR5, G1';
  assert.deepEqual(await key(reader({ info: { ...INFO, robot_type: 'aloha' } })), ['datasetNoRobot', { type: 'aloha', robots: READ }]);
  assert.deepEqual(await key(reader({ info: { ...INFO, robot_type: undefined } })), ['datasetNoRobot', { type: '?', robots: READ }]);
  // a robot of the catalog by a word in its type, whose joints are not named as the catalog's are
  assert.deepEqual(await key(reader({ info: { ...INFO, robot_type: 'unitree_g1' } }, { joints: [{ name: 'left_hip_pitch_joint', type: 'revolute', lower: -1, upper: 1 }] })), ['datasetNoRobot', { type: 'unitree_g1', robots: READ }]);
  // the catalog's robot cannot be had, or its bundle has no limits for a joint
  assert.deepEqual(await key(reader({}, null)), ['notDrawn', { product: 'physical-sandbox/so101' }]);
  assert.deepEqual(await key(reader({}, { joints: [] })), ['datasetNoLimits', { product: 'physical-sandbox/so101' }]);

  setLang('ja');
  assert.equal(refusalText(new DatasetRefusal('datasetNoRobot', { type: 'aloha', robots: 'SO-101, OpenArm' })), 'このデータセットのロボット（aloha）は、まだ関節の対応がありません。今対応しているロボット: SO-101, OpenArm');
  assert.equal(refusalText(new DatasetRefusal('datasetNoEpisode', { n: 7 })), word('datasetNoEpisode', { n: 7 }));
  assert.equal(refusalText(new Error('anything else')), word('failed'));
  setLang('en');
  for (const k of ['datasetBadRef', 'datasetOffline', 'datasetNotFound', 'datasetNotPublic', 'datasetVersion', 'datasetNoFeature', 'datasetNoEpisode', 'datasetBadData', 'datasetNoRobot', 'datasetNoLimits', 'datasetUnits', 'datasetUnreadable'] as const) {
    assert.doesNotMatch(refusalText(new DatasetRefusal(k, { n: 1, type: 'x', product: 'p' })), /[ぁ-んァ-ヶ一-龠]/, k);
  }
  setLang(null);
});

test('the field: the dataset, the episode (0 to begin with), one button, and a line saying where the data goes', async () => {
  const dom = new JSDOM('<!doctype html><body></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  setLang('ja');
  try {
    const went: [string, string][] = [];
    const field = datasetField({ button: 'datasetOpen', hint: 'datasetHintOpen', go: async (text, episode) => { went.push([text, episode]); } });
    dom.window.document.body.append(field.block);
    const [text, episode] = [...field.block.querySelectorAll('input')] as HTMLInputElement[];
    assert.equal(text.name, 'dataset');
    assert.equal(text.placeholder, 'org/name#3');
    assert.equal(episode.type, 'number');
    assert.equal(episode.value, '0');
    assert.equal(episode.min, '0');
    assert.match(field.block.textContent ?? '', /Hugging Face のデータセット/);
    assert.match(field.block.querySelector('.ps-hint')!.textContent ?? '', /huggingface\.co/);
    const button = field.block.querySelector('button[data-word="datasetOpen"]') as HTMLButtonElement;
    // nothing typed: nothing happens
    button.click();
    assert.deepEqual(went, []);
    text.value = ' lerobot/demo ';
    episode.value = '4';
    field.block.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(went, [[' lerobot/demo ', '4']]);
    assert.equal(button.disabled, false, 'pressable again once it is done');
    setLang('en');
    assert.doesNotMatch(field.block.textContent ?? '', /[ぁ-んァ-ヶ一-龠]/);
  } finally {
    setLang(null);
    forgetLangListeners();
    dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  }
});
