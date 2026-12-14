// A LeRobot dataset in a folder of this computer and an Isaac Lab recording (HDF5) read by the pane as a
// record (src/pane/local-data.ts): the readers over lerobot-read.js's localDataset and isaac-read.js, the
// refusals in words, the two fields. The HDF5 cases use the sample files of tests/fixtures (made with h5py,
// not by Isaac Lab: unverified against a real recording).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import * as jsfive from 'jsfive';
import { DatasetRefusal, refusalText } from '../../src/pane/lerobot.js';
import {
  HDF5_LIMIT_MB, createFolderReader, createIsaacReader, episodeOf, folderField, folderNameOf, hdf5Field, localNote, type IsaacListed,
} from '../../src/pane/local-data.js';
import { isRecord, motionOf } from '../../src/pane/compare-rules.js';
import { forgetLangListeners, setLang, say as word } from '../../src/pane/words.js';
import { INFO, SO101_BUNDLE } from '../helpers/lerobot-fakes.js';

// ---- a folder: files as <input webkitdirectory> hands them over ----

/** Files of a folder, each with its path under the folder; a Parquet file is a table the fake reader reads. */
function folderOf(top: string, entries: Record<string, string | Record<string, unknown>[]>) {
  return Object.entries(entries).map(([path, content]) => ({
    webkitRelativePath: `${top}/${path}`,
    name: path.split('/').pop(),
    size: typeof content === 'string' ? content.length : 1000,
    text: async () => (typeof content === 'string' ? content : ''),
    slice: () => ({ arrayBuffer: async () => new ArrayBuffer(8) }),
    table: typeof content === 'string' ? null : content,
  })) as unknown as File[];
}
const folderParquet = {
  parquetMetadataAsync: async (file: any) => ({ num_rows: BigInt(file.file.table.length) }),
  parquetReadObjects: async ({ file, columns, rowStart = 0, rowEnd }: any) =>
    file.file.table.slice(rowStart, rowEnd).map((row: any) => Object.fromEntries(columns.map((c: string) => [c, row[c]]))),
};
const row = (i: number, episode: number, t: number, state: number[]) => ({ index: BigInt(i), episode_index: BigInt(episode), timestamp: t, 'observation.state': state });
/** A v3 dataset of two episodes in one file: episode 0 of three rows, episode 1 of two. */
const DATASET = {
  'meta/info.json': JSON.stringify(INFO),
  'meta/episodes/chunk-000/file-000.parquet': [
    { episode_index: 0n, 'data/chunk_index': 0n, 'data/file_index': 0n, dataset_from_index: 0n, dataset_to_index: 3n, length: 3n },
    { episode_index: 1n, 'data/chunk_index': 0n, 'data/file_index': 0n, dataset_from_index: 3n, dataset_to_index: 5n, length: 2n },
  ],
  'data/chunk-000/file-000.parquet': [
    row(0, 0, 0, [0, 0, 0, 0, 0, 0]), row(1, 0, 0.5, [50, 0, 0, 0, 0, 50]), row(2, 0, 1, [100, 0, 0, 0, 0, 100]),
    row(3, 1, 0, [0, 0, 0, 0, 0, 50]), row(4, 1, 0.5, [100, -100, 0, 0, 0, 100]),
  ],
  'videos/observation.images.up/chunk-000/file-000.mp4': '',
};

function folderReader(bundle: unknown = SO101_BUNDLE) {
  const products: string[] = [];
  let loads = 0;
  const read = createFolderReader({
    parquet: async () => { loads += 1; return folderParquet; },
    bundleOf: async (product) => { products.push(product); if (!bundle) throw new Error('no such robot'); return bundle as Record<string, unknown>; },
    now: () => '2026-12-14T00:00:00.000Z',
  });
  return { read, products, loads: () => loads };
}

/** The refusal's key and params, or what else came out. */
async function refusal(run: () => Promise<unknown>): Promise<[string, unknown]> {
  try { await run(); } catch (e) { return e instanceof DatasetRefusal ? [e.key, e.params] : ['thrown', String(e)]; }
  return ['read', {}];
}

test('an episode field\'s text: a whole number from 0, empty is 0', () => {
  assert.equal(episodeOf(''), 0);
  assert.equal(episodeOf(' 3 '), 3);
  for (const bad of ['-1', '1.5', 'x']) assert.equal(episodeOf(bad), null, bad);
});

test('a LeRobot dataset in a folder is read as a record of the catalog\'s robot, named by the folder and the episode; nothing is fetched', async () => {
  const files = folderOf('svla_demo', DATASET);
  assert.equal(folderNameOf(files), 'svla_demo');
  assert.equal(folderNameOf(folderOf('photos', { 'a.jpg': '' })), null);
  const r = folderReader();
  const got = await r.read(files, '1');
  assert.equal(got.label, 'svla_demo#1');
  assert.equal(isRecord(got.record), true);
  assert.deepEqual(got.record.source, { folder: 'svla_demo', episode: 1 });
  assert.equal(got.record.createdAt, '2026-12-14T00:00:00.000Z');
  assert.equal(got.record.equipment.devices[0].product, 'physical-sandbox/so101');
  assert.deepEqual(r.products, ['physical-sandbox/so101']);
  const motion = motionOf(got.record, 'so101-1')!;
  assert.deepEqual(motion.t, [0, 0.5]);
  assert.ok(Math.abs(motion.joints.shoulder_pan[1] - 1.91986) < 1e-12);
  // the folder chosen may be one above the dataset's own
  const above = await r.read(folderOf('downloads/svla_demo', DATASET), '0');
  assert.equal(above.label, 'svla_demo#0');
  assert.equal(r.loads(), 2);
});

test('a folder that cannot be read is refused in its own words; the Parquet reader is not loaded for a folder with no dataset', async () => {
  const r = folderReader();
  assert.deepEqual(await refusal(() => r.read(folderOf('photos', { 'a.jpg': '' }), '0')), ['localNoFolder', {}]);
  assert.deepEqual(await refusal(() => r.read([], '0')), ['localNoFolder', {}]);
  assert.deepEqual(await refusal(() => r.read(folderOf('d', DATASET), '1.5')), ['localBadEpisode', {}]);
  assert.equal(r.loads(), 0);
  assert.deepEqual(await refusal(() => r.read(folderOf('d', { ...DATASET, 'meta/info.json': '{not json' }), '0')), ['folderInfo', {}]);
  assert.deepEqual(await refusal(() => r.read(folderOf('d', { 'meta/info.json': JSON.stringify(INFO) }), '0')), ['folderBadData', {}]);
  assert.deepEqual(await refusal(() => r.read(folderOf('d', DATASET), '7')), ['datasetNoEpisode', { n: 7 }]);
  assert.deepEqual(await refusal(() => r.read(folderOf('d', { ...DATASET, 'meta/info.json': JSON.stringify({ ...INFO, codebase_version: 'v1.6' }) }), '0')), ['datasetVersion', {}]);
  // a robot with no table: said by its type; GR00T's data with joints only numbered (motor_0 …) is one such
  const READ = 'SO-100, SO-101, OpenArm, Panda, UR5, G1';
  assert.deepEqual(await refusal(() => r.read(folderOf('d', { ...DATASET, 'meta/info.json': JSON.stringify({ ...INFO, robot_type: 'aloha' }) }), '0')), ['datasetNoRobot', { type: 'aloha', robots: READ }]);
  const numbered = { ...INFO, robot_type: 'gr1', features: { 'observation.state': { dtype: 'float32', shape: [6], names: [0, 1, 2, 3, 4, 5].map((n) => `motor_${n}`) } } };
  assert.deepEqual(await refusal(() => r.read(folderOf('d', { ...DATASET, 'meta/info.json': JSON.stringify(numbered) }), '0')), ['datasetNoRobot', { type: 'gr1', robots: READ }]);
  // the catalog's robot cannot be had, or has no limits
  assert.deepEqual(await refusal(() => folderReader(null).read(folderOf('d', DATASET), '0')), ['notDrawn', { product: 'physical-sandbox/so101' }]);
  assert.deepEqual(await refusal(() => folderReader({ joints: [] }).read(folderOf('d', DATASET), '0')), ['datasetNoLimits', { product: 'physical-sandbox/so101' }]);
});

// ---- an Isaac Lab recording (HDF5) ----

const PANDA = [1, 2, 3, 4, 5, 6, 7].map((n) => `panda_joint${n}`).concat(['panda_finger_joint1', 'panda_finger_joint2']);
const PANDA_BUNDLE = { joints: PANDA.map((name) => (name.includes('finger') ? { name, type: 'prismatic', lower: 0, upper: 0.04 } : { name, type: 'revolute', lower: -2.9, upper: 2.9 })) };
const fixture = (name: string) => new File([readFileSync(new URL(`../fixtures/${name}`, import.meta.url))], name);

function isaacReader(bundle: unknown = PANDA_BUNDLE) {
  const products: string[] = [];
  let loads = 0;
  const reader = createIsaacReader({
    hdf5: async () => { loads += 1; return jsfive; },
    bundleOf: async (product) => { products.push(product); if (!bundle) throw new Error('no such robot'); return bundle as Record<string, unknown>; },
    now: () => '2026-12-14T00:00:00.000Z',
  });
  return { reader, products, loads: () => loads };
}

test('an Isaac Lab recording: its demos with their steps, then one demo as a record of the Panda, its step said to be assumed', async () => {
  const r = isaacReader();
  const listed = await r.reader.list(fixture('isaac-sample.hdf5'));
  assert.equal(listed.name, 'isaac-sample.hdf5');
  assert.equal(listed.env, 'Isaac-Stack-Cube-Franka-IK-Rel-v0');
  assert.deepEqual(listed.demos, [{ name: 'demo_0', index: 0, steps: 50 }, { name: 'demo_1', index: 1, steps: 50 }]);
  const got = await r.reader.read(listed, 1);
  assert.equal(got.label, 'isaac-sample.hdf5#1');
  assert.equal(got.assumedStep, true);
  assert.deepEqual(got.record.source, { isaacLab: 'isaac-sample.hdf5', demo: 'demo_1' });
  assert.equal(got.record.equipment.devices[0].product, 'physical-sandbox/panda');
  assert.deepEqual(r.products, ['physical-sandbox/panda']);
  const motion = motionOf(got.record, got.record.equipment.devices[0].id)!;
  assert.equal(motion.t.length, 50);
  assert.equal(motion.t[1], 0.05);
  assert.ok(Math.abs(motion.joints.panda_finger_joint1[0] - 0.02) < 1e-6);
  assert.equal(r.loads(), 1, 'jsfive is had once the first file is chosen');
});

test('a HDF5 file that cannot be read is refused in its own words; one over the limit is not read at all', async () => {
  const r = isaacReader();
  const huge = { name: 'big.hdf5', size: (HDF5_LIMIT_MB + 1) * 1024 * 1024, arrayBuffer: async () => { throw new Error('read whole'); } } as unknown as File;
  assert.deepEqual(await refusal(() => r.reader.list(huge)), ['hdf5TooLarge', { file: 'big.hdf5', mb: HDF5_LIMIT_MB + 1, limit: HDF5_LIMIT_MB }]);
  assert.equal(r.loads(), 0);
  assert.deepEqual(await refusal(() => r.reader.list(new File(['{"not": "hdf5"}'], 'record.h5'))), ['notHdf5', { file: 'record.h5' }]);
  assert.deepEqual(await refusal(() => r.reader.list(fixture('isaac-ur10.hdf5'))), ['isaacNoRobot', {}]);
  const relative = await r.reader.list(fixture('isaac-relative.hdf5'));
  assert.deepEqual(await refusal(() => r.reader.read(relative, 0)), ['isaacRelative', {}]);
  const columns = await r.reader.list(fixture('isaac-columns.hdf5'));
  assert.deepEqual(await refusal(() => r.reader.read(columns, 2)), ['isaacBadData', {}]);
  const sample = await r.reader.list(fixture('isaac-sample.hdf5'));
  assert.deepEqual(await refusal(() => r.reader.read(sample, 7)), ['noDemo', { n: 7 }]);
  assert.deepEqual(await refusal(() => isaacReader(null).reader.read(sample, 0)), ['notDrawn', { product: 'physical-sandbox/panda' }]);
  assert.deepEqual(await refusal(() => isaacReader({ joints: [] }).reader.read(sample, 0)), ['datasetNoLimits', { product: 'physical-sandbox/panda' }]);
});

test('what is said with an episode or a demo: what is held, and for a demo that its step is assumed; every refusal in both languages', () => {
  setLang('ja');
  assert.equal(localNote({ record: {}, label: 'x' }), '');
  assert.equal(localNote({ record: {}, label: 'x', assumedStep: true }), 'サンプルの間隔は 0.05 秒と仮定しています。Isaac Lab のファイルの読み方は、まだ実物のファイルで確かめていません');
  assert.equal(localNote({ record: {}, label: 'x', held: ['RJ8'], assumedStep: true }), `${word('datasetHeld', { names: 'RJ8' })} ${word('isaacAssumed', { s: 0.05 })}`);
  setLang('en');
  const keys = ['localBadEpisode', 'localNoFolder', 'folderInfo', 'folderBadData', 'folderUnreadable', 'notHdf5', 'notIsaac', 'isaacNoRobot', 'noDemo',
    'isaacRelative', 'isaacBadData', 'hdf5TooLarge', 'localFailed', 'folderFirst', 'hdf5First', 'isaacAssumed'] as const;
  for (const k of keys) assert.doesNotMatch(refusalText(new DatasetRefusal(k, { n: 1, file: 'f', mb: 600, limit: 512, s: 0.05 })), /[ぁ-んァ-ヶ一-龠]|\{/, k);
  setLang(null);
});

// ---- the two fields ----

function inDom<T>(run: (dom: JSDOM) => Promise<T>): Promise<T> {
  const dom = new JSDOM('<!doctype html><body></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  setLang('ja');
  return run(dom).finally(() => {
    setLang(null);
    forgetLangListeners();
    dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  });
}
const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0)); };
/** Hand an input files as the browser's chooser does. */
const choose = (dom: JSDOM, input: HTMLInputElement, files: unknown[]) => {
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new dom.window.Event('change'));
};

test('the folder\'s field: a folder chooser, the folder\'s name, the episode, one button, and a line saying the files stay here', () => inDom(async (dom) => {
  const said: string[] = [];
  const went: [unknown[], string][] = [];
  const field = folderField({ button: 'folderGo', hint: 'localHintOpen', say: (t) => said.push(t), go: async (files, episode) => { went.push([files, episode]); } });
  dom.window.document.body.append(field.block);
  assert.equal(field.input.type, 'file');
  assert.equal(field.input.hasAttribute('webkitdirectory'), true);
  assert.equal(field.input.hidden, true);
  assert.equal(field.episode.value, '0');
  assert.equal(field.block.querySelector('.ps-hint')!.textContent, word('localHintOpen'));
  assert.ok(field.block.querySelector('button[data-word="folderPick"]'));
  // nothing chosen: said, nothing read
  field.block.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await settle();
  assert.deepEqual(said, [word('folderFirst')]);
  // a folder with no dataset: said, and not kept
  choose(dom, field.input, folderOf('photos', { 'a.jpg': '' }));
  assert.equal(said.at(-1), word('localNoFolder'));
  assert.equal(field.name.textContent, '');
  const files = folderOf('svla_demo', DATASET);
  choose(dom, field.input, files);
  assert.equal(field.name.textContent, 'svla_demo');
  field.episode.value = '3';
  field.block.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await settle();
  assert.equal(went.length, 1);
  assert.equal(went[0][0].length, files.length);
  assert.equal(went[0][1], '3');
  setLang('en');
  assert.doesNotMatch(field.block.textContent ?? '', /[ぁ-んァ-ヶ一-龠]/);
}));

test('the HDF5 field: a file chooser, its demos listed with their steps once it is chosen, one button, the assumed step said', () => inDom(async (dom) => {
  const said: string[] = [];
  const went: [IsaacListed, number][] = [];
  const r = isaacReader();
  const field = hdf5Field({ button: 'hdf5Go', hint: 'localHintOpen', say: (t) => said.push(t), list: r.reader.list, go: async (listed, index) => { went.push([listed, index]); } });
  dom.window.document.body.append(field.block);
  assert.equal(field.input.accept, '.hdf5,.h5');
  assert.equal(field.demos.hidden, true);
  assert.ok([...field.block.querySelectorAll('.ps-hint')].some((p) => p.textContent === word('isaacAssumed', { s: 0.05 })));
  field.block.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await settle();
  assert.deepEqual(said, [word('hdf5First')]);
  // a file that is refused: said, no demos
  choose(dom, field.input, [fixture('isaac-ur10.hdf5')]);
  await settle();
  assert.equal(said.at(-1), word('isaacNoRobot'));
  assert.equal(field.demos.hidden, true);
  choose(dom, field.input, [fixture('isaac-sample.hdf5')]);
  await settle();
  assert.ok(said.includes(word('hdf5Reading', { file: 'isaac-sample.hdf5' })));
  assert.equal(field.name.textContent, 'isaac-sample.hdf5');
  assert.equal(field.demos.hidden, false);
  assert.deepEqual([...field.demos.options].map((o) => [o.value, o.textContent]), [['0', 'demo_0（50 ステップ）'], ['1', 'demo_1（50 ステップ）']]);
  field.demos.value = '1';
  field.block.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await settle();
  assert.equal(went.length, 1);
  assert.equal(went[0][1], 1);
  assert.equal(went[0][0].name, 'isaac-sample.hdf5');
}));
