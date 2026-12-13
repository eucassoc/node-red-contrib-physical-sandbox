// A LeRobot dataset on Hugging Face read as a motion (PS.com app/src/lerobot-read.js, copied to src/pscom/lerobot-read.js): which dataset and
// episode a text names, which robot the dataset is of, its values turned into joint angles (the
// same numbers as psbx's lerobot.map_joints: tests/fixtures/lerobot-map-conformance.json, written by
// psbx's tools/make_lerobot_conformance.py), and one episode read through a Parquet reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mapJoints, motionOf, parseDatasetRef, readEpisode, recordOf, robotFor } from '../../src/pscom/lerobot-read.js';

const MAP = JSON.parse(readFileSync(new URL('../fixtures/lerobot-map-conformance.json', import.meta.url), 'utf8'));
const NAMES = ['shoulder_pan', 'shoulder_lift', 'elbow_flex', 'wrist_flex', 'wrist_roll', 'gripper'];
const INFO = {
  codebase_version: 'v3.0', robot_type: 'so100_follower', total_episodes: 50, fps: 30,
  data_path: 'data/chunk-{chunk_index:03d}/file-{file_index:03d}.parquet',
  features: { 'observation.state': { dtype: 'float32', shape: [6], names: NAMES.map((n) => `${n}.pos`) }, action: { dtype: 'float32', shape: [6], names: NAMES.map((n) => `${n}.pos`) } },
};

test('a dataset is named by org/name or its address, with the episode after # or a space', () => {
  assert.deepEqual(parseDatasetRef('lerobot/svla_so101_pickplace'), { repo: 'lerobot/svla_so101_pickplace', episode: null });
  assert.deepEqual(parseDatasetRef('  lerobot/svla_so101_pickplace#3 '), { repo: 'lerobot/svla_so101_pickplace', episode: 3 });
  assert.deepEqual(parseDatasetRef('lerobot/svla_so101_pickplace 12'), { repo: 'lerobot/svla_so101_pickplace', episode: 12 });
  assert.deepEqual(parseDatasetRef('https://huggingface.co/datasets/lerobot/svla_so101_pickplace'), { repo: 'lerobot/svla_so101_pickplace', episode: null });
  assert.deepEqual(parseDatasetRef('https://huggingface.co/datasets/lerobot/svla_so101_pickplace/tree/main#7'), { repo: 'lerobot/svla_so101_pickplace', episode: 7 });
  assert.deepEqual(parseDatasetRef('hf://datasets/a-b/c.d_e#0'), { repo: 'a-b/c.d_e', episode: 0 });
  for (const bad of ['', 'svla', 'a/b/c', 'https://example.com/datasets/a/b', 'a/b#x', 'a/b#-1', 'a b/c', '../x/y', null, 3]) assert.equal(parseDatasetRef(bad), null, String(bad));
});

test('the robot a dataset is of is told by its type and its joint names; one with no table is not guessed', () => {
  const found = robotFor(INFO);
  assert.equal(found.product, 'physical-sandbox/so101');
  assert.deepEqual(found.names, NAMES);
  assert.equal(robotFor({ ...INFO, robot_type: 'so101_follower' }).product, 'physical-sandbox/so101');
  assert.equal(robotFor({ ...INFO, robot_type: 'unitree_g1' }), null);
  const other = { ...INFO, features: { 'observation.state': { names: ['a.pos', 'b.pos'] } } };
  assert.equal(robotFor(other), null, 'the type is known, the joints are not');
  assert.equal(robotFor({ ...INFO, features: {} }), null);
  assert.equal(robotFor(INFO, 'action').product, 'physical-sandbox/so101');
});

test('dataset values become joint angles as psbx turns them (the same numbers)', () => {
  const out = mapJoints(MAP.values, MAP.names, robotFor(INFO).map, MAP.limits);
  assert.equal(out.length, MAP.expect.length);
  out.forEach((row, i) => row.forEach((v, j) => assert.ok(Math.abs(v - MAP.expect[i][j]) < 1e-12, `row ${i} ${MAP.names[j]}: ${v} / ${MAP.expect[i][j]}`)));
  assert.throws(() => mapJoints([[1]], ['elbow'], robotFor(INFO).map, { elbow: [-1, 1] }), (e) => e.code === 'no-map');
  assert.throws(() => mapJoints([[1]], ['gripper'], robotFor(INFO).map, {}), (e) => e.code === 'no-limits');
});

/** Hugging Face and a Parquet reader, faked: files by path, tables by path. */
function fakes({ info = INFO, episodes = { 'meta/episodes/chunk-000/file-000.parquet': [{ episode_index: 0n, 'data/chunk_index': 0n, 'data/file_index': 0n, dataset_from_index: 0n, dataset_to_index: 3n, length: 3n }, { episode_index: 1n, 'data/chunk_index': 0n, 'data/file_index': 1n, dataset_from_index: 3n, dataset_to_index: 5n, length: 2n }] }, data = {}, status = {} } = {}) {
  const asked = [];
  const base = 'https://huggingface.co/datasets/lerobot/demo/resolve/main/';
  const tables = { ...episodes, ...data };
  const fetchImpl = async (url) => {
    asked.push(url);
    const path = url.slice(base.length);
    if (status[path]) return { ok: false, status: status[path], json: async () => ({}) };
    if (path === 'meta/info.json') return { ok: true, status: 200, json: async () => info };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const parquet = {
    asyncBufferFromUrl: async ({ url }) => {
      asked.push(url);
      const path = url.slice(base.length);
      if (!tables[path]) { const e = new Error(`Error fetching ${url}: 404`); throw e; }
      return { path };
    },
    parquetMetadataAsync: async (file) => ({ num_rows: BigInt(tables[file.path].length) }),
    parquetReadObjects: async ({ file, columns, rowStart = 0, rowEnd }) =>
      tables[file.path].slice(rowStart, rowEnd).map((row) => Object.fromEntries(columns.map((c) => [c, row[c]]))),
  };
  return { fetchImpl, parquet, asked, base };
}

const row = (i, episode, frame, t, state) => ({ index: BigInt(i), episode_index: BigInt(episode), frame_index: BigInt(frame), timestamp: t, 'observation.state': state });
const DATA = {
  'data/chunk-000/file-001.parquet': [
    row(0, 0, 0, 0, [9, 9, 9, 9, 9, 9]), row(1, 0, 1, 0.033, [9, 9, 9, 9, 9, 9]), row(2, 0, 2, 0.066, [9, 9, 9, 9, 9, 9]),
    row(3, 1, 0, 0, [0, 0, 0, 0, 0, 50]), row(4, 1, 1, 1 / 30, [100, -100, 0, 0, 0, 100]),
  ],
};

test('one episode is read: the dataset\'s info, the episode\'s place in its files, then only its rows', async () => {
  const f = fakes({ data: DATA });
  const read = await readEpisode({ repo: 'lerobot/demo', episode: 1 }, f);
  assert.deepEqual(read.names, NAMES);
  assert.deepEqual(read.t, [0, 1 / 30]);
  assert.deepEqual(read.values, [[0, 0, 0, 0, 0, 50], [100, -100, 0, 0, 0, 100]]);
  assert.equal(read.episodes, 50);
  assert.equal(read.fps, 30);
  assert.equal(read.info.robot_type, 'so100_follower');
  assert.deepEqual(f.asked, [`${f.base}meta/info.json`, `${f.base}meta/episodes/chunk-000/file-000.parquet`, `${f.base}data/chunk-000/file-001.parquet`]);
});

test('what cannot be read is refused with its reason', async () => {
  const code = async (ref, opts) => { try { await readEpisode(ref, opts); } catch (e) { return e.code; } return 'read'; };
  assert.equal(await code({ repo: 'lerobot/demo', episode: 0 }, fakes({ status: { 'meta/info.json': 404 } })), 'not-found');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 0 }, fakes({ status: { 'meta/info.json': 401 } })), 'not-public');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 0 }, { ...fakes(), fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }), 'offline');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 0 }, fakes({ info: { ...INFO, codebase_version: 'v2.1' } })), 'version');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 0, key: 'observation.other' }, fakes({ data: DATA })), 'no-feature');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 7 }, fakes({ data: DATA })), 'no-episode');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 1.5 }, fakes({ data: DATA })), 'no-episode');
  // rows that are not the episode's, or not as many as its meta says
  const wrong = { 'data/chunk-000/file-001.parquet': DATA['data/chunk-000/file-001.parquet'].map((r) => ({ ...r, episode_index: 0n })) };
  assert.equal(await code({ repo: 'lerobot/demo', episode: 1 }, fakes({ data: wrong })), 'bad-data');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 1 }, fakes({ data: { 'data/chunk-000/file-001.parquet': DATA['data/chunk-000/file-001.parquet'].slice(0, 4) } })), 'bad-data');
});

test('the episode as a motion of the robot, and as a record the stage opens', async () => {
  const read = await readEpisode({ repo: 'lerobot/demo', episode: 1 }, fakes({ data: DATA }));
  const robot = robotFor(read.info);
  const motion = motionOf(read, robot, MAP.limits);
  assert.deepEqual(motion.t, [0, 1 / 30]);
  assert.deepEqual(Object.keys(motion.joints), NAMES);
  assert.ok(Math.abs(motion.joints.shoulder_pan[1] - 1.91986) < 1e-12);
  assert.ok(Math.abs(motion.joints.gripper[0] - (-0.174533 + 0.5 * (1.74533 + 0.174533))) < 1e-12);
  const record = recordOf({ motion, product: 'physical-sandbox/so101:1', repo: 'lerobot/demo', episode: 1 });
  assert.equal(record.schemaVersion, 3);
  assert.equal(record.name, 'lerobot/demo #1');
  assert.deepEqual(record.source, { huggingFace: 'lerobot/demo', episode: 1 });
  assert.deepEqual(record.equipment.devices, [{ id: 'so101-1', product: 'physical-sandbox/so101:1', owner: 'external', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } }]);
  assert.deepEqual(record.names, { 'so101-1': 'so101-1' });
  assert.equal(record.traces.length, 1);
  assert.equal(record.traces[0].deviceId, 'so101-1');
  assert.deepEqual(record.traces[0].samples[0], { t: 0, joints: Object.fromEntries(NAMES.map((n) => [n, motion.joints[n][0]])) });
  assert.equal(record.siteFrameId, 'local');
  assert.deepEqual(record.frame, { frameId: 'site', up: '+Y', unit: 'm' });
  assert.deepEqual(record.equipment.site, { id: 'local' });
});
