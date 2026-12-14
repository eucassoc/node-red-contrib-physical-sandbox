// A LeRobot dataset on Hugging Face read as a motion (PS.com app/src/lerobot-read.js, copied to src/pscom/lerobot-read.js): which dataset and
// episode a text names, which robot the dataset is of, its values turned into joint angles (the
// same numbers as psbx's lerobot.map_joints: tests/fixtures/lerobot-map-conformance.json, written by
// psbx's tools/make_lerobot_conformance.py), and one episode read through a Parquet reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { catalogProductFor, localDataset, mapJoints, motionOf, parseDatasetRef, readableRobots, readEpisode, recordOf, robotByNames, robotFor } from '../../src/pscom/lerobot-read.js';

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
  assert.equal(robotFor({ ...INFO, robot_type: 'so_follower' }).product, 'physical-sandbox/so101', 'the type most public recordings carry');
  assert.equal(robotFor({ ...INFO, robot_type: 'unitree_g1' }), null);
  // the older recordings (type so100, joints main_*) are in other units: not ours to guess
  assert.equal(robotFor({ ...INFO, robot_type: 'so100' }), null);
  assert.equal(robotFor({ ...INFO, robot_type: 'so100', features: { 'observation.state': { names: NAMES.map((n) => `main_${n}`) } } }), null);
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

test('the layout before v3 is read too: one file an episode, named by info.json', async () => {
  const info = { ...INFO, codebase_version: 'v2.1', total_episodes: 2500, chunks_size: 1000, data_path: 'data/chunk-{episode_chunk:03d}/episode_{episode_index:06d}.parquet' };
  const data = { 'data/chunk-001/episode_001234.parquet': [row(900, 1234, 0, 5.0, [0, 0, 0, 0, 0, 50]), row(901, 1234, 1, 5.5, [100, -100, 0, 0, 0, 100])] };
  const f = fakes({ info, episodes: {}, data });
  const read = await readEpisode({ repo: 'lerobot/demo', episode: 1234 }, f);
  assert.deepEqual(read.t, [0, 0.5]);
  assert.deepEqual(read.values, [[0, 0, 0, 0, 0, 50], [100, -100, 0, 0, 0, 100]]);
  assert.deepEqual(f.asked, [`${f.base}meta/info.json`, `${f.base}data/chunk-001/episode_001234.parquet`]);
  const code = async (ref, opts) => { try { await readEpisode(ref, opts); } catch (e) { return e.code; } return 'read'; };
  assert.equal(await code({ repo: 'lerobot/demo', episode: 2500 }, fakes({ info, episodes: {}, data })), 'no-episode');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 7 }, fakes({ info, episodes: {}, data })), 'bad-data', 'the file info.json names is not there');
  const other = { 'data/chunk-001/episode_001234.parquet': data['data/chunk-001/episode_001234.parquet'].map((r) => ({ ...r, episode_index: 3n })) };
  assert.equal(await code({ repo: 'lerobot/demo', episode: 1234 }, fakes({ info, episodes: {}, data: other })), 'bad-data');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 0 }, fakes({ info: { ...info, codebase_version: 'v1.6' } })), 'version');
});

test('what cannot be read is refused with its reason', async () => {
  const code = async (ref, opts) => { try { await readEpisode(ref, opts); } catch (e) { return e.code; } return 'read'; };
  assert.equal(await code({ repo: 'lerobot/demo', episode: 0 }, fakes({ status: { 'meta/info.json': 404 } })), 'not-found');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 0 }, fakes({ status: { 'meta/info.json': 401 } })), 'not-public');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 0 }, { ...fakes(), fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }), 'offline');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 0 }, fakes({ info: { ...INFO, codebase_version: 'v4.0' } })), 'version');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 0, key: 'observation.other' }, fakes({ data: DATA })), 'no-feature');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 7 }, fakes({ data: DATA })), 'no-episode');
  assert.equal(await code({ repo: 'lerobot/demo', episode: 1.5 }, fakes({ data: DATA })), 'no-episode');
  // a table the reader cannot read (a compression it does not know): said, not thrown as it is
  const f = fakes({ data: DATA });
  const broken = { ...f, parquet: { ...f.parquet, parquetReadObjects: async (o) => { if (o.columns.includes('timestamp')) throw new Error('parquet unsupported compression codec: ZSTD'); return f.parquet.parquetReadObjects(o); } } };
  assert.equal(await code({ repo: 'lerobot/demo', episode: 1 }, broken), 'unreadable');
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
  // values far outside what the table expects (an arm recorded in degrees): refused, not drawn wrongly
  const withValue = (j, v) => ({ ...read, values: read.values.map((row) => row.map((x, k) => (k === j ? v : x))) });
  assert.throws(() => motionOf(withValue(4, 123), robot, MAP.limits), (e) => e.code === 'units');
  assert.throws(() => motionOf(withValue(5, -12), robot, MAP.limits), (e) => e.code === 'units');
  assert.throws(() => motionOf(withValue(0, NaN), robot, MAP.limits), (e) => e.code === 'units');
  assert.doesNotThrow(() => motionOf(withValue(4, 104), robot, MAP.limits), 'a little over the end is the arm\'s calibration');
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

// ---- the OpenArm: joints in radians under the makers' own names ----

const OA_LIMITS = Object.fromEntries(['left', 'right'].flatMap((side) => [
  ...[1, 2, 3, 4, 5, 6, 7].map((n) => [`openarm_${side}_joint${n}`, [-3.5, 3.5]]),
  [`openarm_${side}_finger_joint1`, side === 'left' ? [0, 0.7854] : [-0.7854, 0]],
  [`openarm_${side}_finger_joint2`, side === 'left' ? [0, 0.7854] : [-0.7854, 0]],
]));
const oaInfo = (robot_type, names) => ({ ...INFO, robot_type, features: { 'observation.state': { names } } });
const BIMANUAL = ['right', 'left'].flatMap((side) => [...[1, 2, 3, 4, 5, 6, 7].map((n) => `${side}_joint${n}.pos`), `${side}_gripper.pos`]);
const UMEOW = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) => [`RJ${n}.pos`, `LJ${n}.pos`]);
const V1 = ['left', 'right'].flatMap((side) => [...[1, 2, 3, 4, 5, 6, 7].map((n) => `openarm_${side}_joint${n}.pos`), `${side}_gripper.width_m`]);

test('an OpenArm dataset is told by its type and names; its arm joints are radians as they are', () => {
  for (const [type, names] of [['openarm_bimanual', BIMANUAL], ['openarm_umeow', UMEOW], ['openarmv1', V1]]) {
    const robot = robotFor(oaInfo(type, names));
    assert.equal(robot?.product, 'physical-sandbox/openarm', type);
    const read = { t: [0, 0.1], names: robot.names, values: [names.map((_, j) => 0.001 * j), names.map((_, j) => -0.001 * j)] };
    const motion = motionOf(read, robot, OA_LIMITS);
    for (const side of ['left', 'right']) for (const n of [1, 2, 3, 4, 5, 6, 7]) assert.equal(motion.joints[`openarm_${side}_joint${n}`].length, 2, `${type} ${side} ${n}`);
  }
  // which column goes to which joint
  const at = (type, names, column, joint) => {
    const robot = robotFor(oaInfo(type, names));
    const row = names.map(() => 0);
    row[names.indexOf(column)] = 0.5;
    return motionOf({ t: [0], names: robot.names, values: [row] }, robot, OA_LIMITS).joints[joint]?.[0];
  };
  assert.equal(at('openarm_bimanual', BIMANUAL, 'left_joint4.pos', 'openarm_left_joint4'), 0.5);
  assert.equal(at('openarm_umeow', UMEOW, 'RJ3.pos', 'openarm_right_joint3'), 0.5);
  assert.equal(at('openarm_umeow', UMEOW, 'LJ7.pos', 'openarm_left_joint7'), 0.5);
  assert.equal(at('openarmv1', V1, 'openarm_right_joint1.pos', 'openarm_right_joint1'), 0.5);
  // names of another maker under a known type, or a known layout under another type: refused
  assert.equal(robotFor(oaInfo('openarm_bimanual', UMEOW)), null);
  assert.equal(robotFor(oaInfo('openarm_follower', BIMANUAL)), null);
});

test('an OpenArm gripper moves only where its values are the finger joint\'s; otherwise it is held and said so', () => {
  const bimanual = robotFor(oaInfo('openarm_bimanual', BIMANUAL));
  const row = BIMANUAL.map(() => 0);
  row[BIMANUAL.indexOf('right_gripper.pos')] = -0.6;
  row[BIMANUAL.indexOf('left_gripper.pos')] = 0.7;
  const motion = motionOf({ t: [0], names: bimanual.names, values: [row] }, bimanual, OA_LIMITS);
  assert.deepEqual([motion.joints.openarm_right_finger_joint1, motion.joints.openarm_right_finger_joint2], [[-0.6], [-0.6]]);
  assert.deepEqual([motion.joints.openarm_left_finger_joint1, motion.joints.openarm_left_finger_joint2], [[0.7], [0.7]]);
  assert.deepEqual(motion.held, []);
  for (const [type, names, held] of [['openarm_umeow', UMEOW, ['RJ8', 'LJ8']], ['openarmv1', V1, ['left_gripper.width_m', 'right_gripper.width_m']]]) {
    const robot = robotFor(oaInfo(type, names));
    const m = motionOf({ t: [0], names: robot.names, values: [names.map(() => 0.03)] }, robot, OA_LIMITS);
    assert.deepEqual(m.held, held, type);
    assert.equal(Object.keys(m.joints).some((n) => /finger/.test(n)), false, `${type}: no finger joint is moved`);
  }
  assert.deepEqual(motionOf({ t: [0], names: NAMES, values: [[0, 0, 0, 0, 0, 50]] }, robotFor(INFO), MAP.limits).held, []);
});

test('OpenArm values that are not radians of the joint (far outside its limits) refuse the episode', () => {
  const robot = robotFor(oaInfo('openarm_bimanual', BIMANUAL));
  const row = BIMANUAL.map(() => 0);
  const bad = [...row];
  bad[BIMANUAL.indexOf('right_joint2.pos')] = 45; // degrees
  assert.throws(() => motionOf({ t: [0], names: robot.names, values: [bad] }, robot, OA_LIMITS), (e) => e.code === 'units');
  const over = [...row];
  over[BIMANUAL.indexOf('right_gripper.pos')] = -0.84; // a little past the limit, as real recordings are
  assert.doesNotThrow(() => motionOf({ t: [0], names: robot.names, values: [over] }, robot, OA_LIMITS));
  assert.throws(() => motionOf({ t: [0], names: robot.names, values: [row] }, robot, {}), (e) => e.code === 'no-limits');
});

// ---- a robot of the catalog told by its joints' own names (no table written by hand) ----

const PANDA_LIMITS = Object.fromEntries([...[1, 2, 3, 4, 5, 6, 7].map((n) => [`panda_joint${n}`, [-2.9, 2.9]]), ['panda_finger_joint1', [0, 0.04]], ['panda_finger_joint2', [0, 0.04]]]);

test('which robot of the catalog a dataset may be of is told by a word in its type; no word, no robot', () => {
  for (const [type, product] of [['franka', 'panda'], ['franka_panda', 'panda'], ['panda_single', 'panda'], ['Franka_2F85', 'panda'], ['ur5', 'ur5'], ['ur5e', 'ur5'], ['Unitree_G1_Dex3', 'g1'], ['unitree_g1', 'g1'], ['openarm_follower', 'openarm']]) {
    assert.equal(catalogProductFor({ robot_type: type }), `physical-sandbox/${product}`, type);
  }
  for (const type of ['unknown', 'humanoid', 'aloha', 'gr1', 'ag1x', '', undefined, 5]) assert.equal(catalogProductFor({ robot_type: type }), null, String(type));
});

test('a dataset whose joint names are the catalog robot\'s is read as radians; anything else of it is refused', () => {
  const info = (names) => ({ robot_type: 'franka', features: { 'observation.state': { names } } });
  const seven = [1, 2, 3, 4, 5, 6, 7].map((n) => `panda_joint${n}`);
  for (const names of [seven, seven.map((n) => `${n}.pos`), seven.map((n) => `${n}_rad`)]) {
    const robot = robotByNames(info(names), 'physical-sandbox/panda', PANDA_LIMITS);
    assert.equal(robot?.product, 'physical-sandbox/panda');
    const motion = motionOf({ t: [0, 1], names: robot.names, values: [[0, 0.1, 0.2, -1.5, 0, 1.5, 0.7], [0.1, 0.1, 0.2, -1.6, 0, 1.5, 0.7]] }, robot, PANDA_LIMITS);
    assert.deepEqual(motion.joints.panda_joint4, [-1.5, -1.6]);
    assert.deepEqual(motion.held, []);
  }
  // a gripper under a name that is not a joint of the robot is held and named; one that is a joint moves
  const held = robotByNames(info([...seven, 'gripper']), 'physical-sandbox/panda', PANDA_LIMITS);
  assert.deepEqual(held.held, ['gripper']);
  const fingers = robotByNames(info([...seven, 'panda_finger_joint1']), 'physical-sandbox/panda', PANDA_LIMITS);
  assert.deepEqual(motionOf({ t: [0], names: fingers.names, values: [[0, 0, 0, 0, 0, 0, 0, 0.02]] }, fingers, PANDA_LIMITS).joints.panda_finger_joint1, [0.02]);
  // names that are not the robot's (numbers, another maker's), too few of them, or none: not this robot
  for (const names of [['motor_0', 'motor_1', 'motor_2'], ['joint1', 'joint2', 'joint3', 'joint4', 'joint5', 'joint6', 'joint7'], [...seven, 'x', 'y'], seven.slice(0, 2), [], undefined]) {
    assert.equal(robotByNames(info(names), 'physical-sandbox/panda', PANDA_LIMITS), null, String(names));
  }
  // values that are not radians of the joints (degrees) refuse the episode
  const robot = robotByNames(info(seven), 'physical-sandbox/panda', PANDA_LIMITS);
  assert.throws(() => motionOf({ t: [0], names: robot.names, values: [[0, 10, 20, -90, 0, 90, 45]] }, robot, PANDA_LIMITS), (e) => e.code === 'units');
});

test('the robots that are read are listed, for the page to say when it refuses', () => {
  assert.deepEqual(readableRobots(), ['SO-100', 'SO-101', 'OpenArm', 'Panda', 'UR5', 'G1']);
});

// ---- the Unitree G1 as Unitree's own recorder names its arms (kLeftShoulderPitch …) ----

const G1_ARM = ['ShoulderPitch', 'ShoulderRoll', 'ShoulderYaw', 'Elbow', 'WristRoll', 'WristPitch', 'WristYaw'];
const G1_K = [...G1_ARM.map((n) => `kLeft${n}`), ...G1_ARM.map((n) => `kRight${n}`)];
const G1_URDF = (side) => ['shoulder_pitch', 'shoulder_roll', 'shoulder_yaw', 'elbow', 'wrist_roll', 'wrist_pitch', 'wrist_yaw'].map((n) => `${side}_${n}_joint`);
const G1_LIMITS = Object.fromEntries([...G1_URDF('left'), ...G1_URDF('right')].map((n) => [n, [-3.1, 2.7]]));

test('a G1 dataset names its arm joints as Unitree does; they are radians of the catalog robot\'s joints, and the hands are held', () => {
  const dex3 = [...G1_K, 'kLeftHandThumb0', 'kLeftHandIndex1', 'kRightHandThumb0', 'kRightHandMiddle1'];
  // the names come as a list inside a list in these datasets
  for (const [type, names] of [['Unitree_G1_Dex3', [dex3]], ['Unitree_G1_Inspire', [[...G1_K, 'kLeftHandPinky', 'kRightHandThumbRotation']]], ['unitree_g1', G1_K]]) {
    const robot = robotFor({ robot_type: type, features: { 'observation.state': { names } } });
    assert.equal(robot?.product, 'physical-sandbox/g1', type);
    const flat = names.flat();
    const row = flat.map((_, j) => 0.01 * j);
    const motion = motionOf({ t: [0], names: robot.names, values: [row] }, robot, G1_LIMITS);
    assert.deepEqual(Object.keys(motion.joints).sort(), [...G1_URDF('left'), ...G1_URDF('right')].sort(), type);
    assert.equal(motion.joints.left_elbow_joint[0], 0.03);
    assert.equal(motion.joints.right_shoulder_pitch_joint[0], 0.07);
    assert.equal(motion.joints.right_wrist_yaw_joint[0], 0.13);
    assert.deepEqual(motion.held, flat.slice(14), type);
  }
  // one arm alone, a name that is neither an arm joint nor of a hand, or another robot's type: not this table
  const info = (type, names) => ({ robot_type: type, features: { 'observation.state': { names } } });
  assert.equal(robotFor(info('Unitree_G1_Dex3', G1_K.slice(0, 7))), null);
  assert.equal(robotFor(info('Unitree_G1_Dex3', [...G1_K, 'kWaistYaw'])), null);
  assert.equal(robotFor(info('Unitree_H1', G1_K)), null);
  assert.equal(robotFor(info('Unitree_G1_Dex3', [G1_K, G1_K])), null, 'two lists of names are not one list');
  // degrees refuse the episode
  const robot = robotFor(info('Unitree_G1_Dex3', G1_K));
  assert.throws(() => motionOf({ t: [0], names: robot.names, values: [G1_K.map(() => 40)] }, robot, G1_LIMITS), (e) => e.code === 'units');
});

// ---- a dataset downloaded to this computer: a folder chosen in the browser ----

/** Files as a folder chosen with <input webkitdirectory> gives them: each with its path under the folder. */
function folderOf(top, entries) {
  return Object.entries(entries).map(([path, content]) => ({
    webkitRelativePath: `${top}/${path}`,
    name: path.split('/').pop(),
    size: typeof content === 'string' ? content.length : 1000,
    text: async () => (typeof content === 'string' ? content : ''),
    slice: () => ({ arrayBuffer: async () => new ArrayBuffer(8) }),
    table: typeof content === 'string' ? null : content,
  }));
}
/** A Parquet reader over the fake tables of the files (as the one handed in reads real files). */
const folderParquet = {
  parquetMetadataAsync: async (file) => ({ num_rows: BigInt(file.file.table.length) }),
  parquetReadObjects: async ({ file, columns, rowStart = 0, rowEnd }) =>
    file.file.table.slice(rowStart, rowEnd).map((row) => Object.fromEntries(columns.map((c) => [c, row[c]]))),
};

test('a LeRobot dataset in a folder of this computer is read as one on Hugging Face is, and nothing is fetched', async () => {
  const files = folderOf('svla_demo', {
    'meta/info.json': JSON.stringify(INFO),
    'meta/episodes/chunk-000/file-000.parquet': [{ episode_index: 0n, 'data/chunk_index': 0n, 'data/file_index': 1n, dataset_from_index: 0n, dataset_to_index: 2n, length: 2n }],
    'data/chunk-000/file-001.parquet': DATA['data/chunk-000/file-001.parquet'].slice(3).map((r, i) => ({ ...r, index: BigInt(i), episode_index: 0n })),
    'videos/observation.images.up/chunk-000/file-000.mp4': '',
  });
  const local = localDataset(files, folderParquet);
  assert.equal(local.name, 'svla_demo');
  const read = await readEpisode({ ...local.ref, episode: 0 }, local.deps);
  assert.deepEqual(read.values, [[0, 0, 0, 0, 0, 50], [100, -100, 0, 0, 0, 100]]);
  assert.equal(robotFor(read.info).product, 'physical-sandbox/so101');
  // the folder chosen can be the dataset's own or one above it
  const above = localDataset(files.map((f) => ({ ...f, webkitRelativePath: `downloads/${f.webkitRelativePath}` })), folderParquet);
  assert.equal(above.name, 'svla_demo');
  assert.deepEqual((await readEpisode({ ...above.ref, episode: 0 }, above.deps)).values.length, 2);
});

test('a folder that is no LeRobot dataset, or a file of it that is not there, is refused in words', async () => {
  assert.equal(localDataset(folderOf('photos', { 'a.jpg': '' }), folderParquet), null);
  assert.equal(localDataset([], folderParquet), null);
  const files = folderOf('d', { 'meta/info.json': JSON.stringify(INFO) });
  const local = localDataset(files, folderParquet);
  await assert.rejects(readEpisode({ ...local.ref, episode: 0 }, local.deps), (e) => e.code === 'bad-data');
  const broken = localDataset(folderOf('d', { 'meta/info.json': '{not json' }), folderParquet);
  await assert.rejects(readEpisode({ ...broken.ref, episode: 0 }, broken.deps), (e) => e.code === 'not-found');
  // v2: one file an episode
  const v2 = localDataset(folderOf('old', {
    'meta/info.json': JSON.stringify({ ...INFO, codebase_version: 'v2.1', chunks_size: 1000, data_path: 'data/chunk-{episode_chunk:03d}/episode_{episode_index:06d}.parquet' }),
    'data/chunk-000/episode_000004.parquet': [row(0, 4, 0, 1, [0, 0, 0, 0, 0, 10]), row(1, 4, 1, 1.5, [1, 0, 0, 0, 0, 10])],
  }), folderParquet);
  assert.deepEqual((await readEpisode({ ...v2.ref, episode: 4 }, v2.deps)).t, [0, 0.5]);
});
