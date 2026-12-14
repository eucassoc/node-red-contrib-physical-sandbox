// Copied from app/src/lerobot-read.js of ps-com (commit 10c48ae).
// Copied 2026-12-14, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
// A LeRobot dataset on Hugging Face read as a motion, by the page itself: which dataset and episode
// a text names, which robot the dataset is of, one episode's rows fetched from Hugging Face (only
// the part of the Parquet file the episode is in), and its values turned into the robot's joint
// angles (the same numbers as psbx's lerobot.map_joints). Nothing passes through our servers.
//
// LeRobot v3 (many episodes a file) and v2 (one file an episode). Pure but for the two things handed in: `fetchImpl` and a Parquet reader with hyparquet's
// asyncBufferFromUrl, parquetMetadataAsync and parquetReadObjects.

const HF = 'https://huggingface.co';
const SEGMENT = '[A-Za-z0-9][A-Za-z0-9._-]*';
const REPO = new RegExp(`^(${SEGMENT})/(${SEGMENT})$`);

const SIDES = ['left', 'right'];
const ARM = [1, 2, 3, 4, 5, 6, 7];
/** The OpenArm (two arms) as its makers' recorders name it. The seven joints of each arm are radians
 *  of the catalog robot's joints, in its directions (their ranges in public recordings lie inside its
 *  limits, to the ends). `direct` is dataset name → the joints that take the value as it is; `held`
 *  names what the dataset has but is not moved, because its values are not the finger joint's angle. */
const openarm = (types, arm, gripper, gripperIsFingerAngle) => ({
  product: 'physical-sandbox/openarm',
  types,
  map: {},
  direct: Object.fromEntries(SIDES.flatMap((side) => [
    ...ARM.map((n) => [arm(side, n), [`openarm_${side}_joint${n}`]]),
    ...(gripperIsFingerAngle ? [[gripper(side), [`openarm_${side}_finger_joint1`, `openarm_${side}_finger_joint2`]]] : []),
  ])),
  held: gripperIsFingerAngle ? [] : SIDES.map(gripper),
});
/** The Unitree G1 as Unitree's own recorder names its arm joints (the SDK's joint index: kLeftShoulderPitch …
 *  kRightWristYaw): radians of the catalog robot's joints of the same names. The type is free text with G1
 *  in it (Unitree_G1_Dex3, Unitree_G1_Inspire …). The hands (kLeftHand…, kRightHand…) differ by the hand
 *  fitted and are not on the catalog robot: held. */
const G1_ARM = { ShoulderPitch: 'shoulder_pitch', ShoulderRoll: 'shoulder_roll', ShoulderYaw: 'shoulder_yaw', Elbow: 'elbow', WristRoll: 'wrist_roll', WristPitch: 'wrist_pitch', WristYaw: 'wrist_yaw' };
const G1 = {
  product: 'physical-sandbox/g1',
  type: /(^|[^a-z0-9])g1($|[^0-9])/i,
  map: {},
  direct: Object.fromEntries(['Left', 'Right'].flatMap((side) => Object.entries(G1_ARM).map(([k, joint]) => [`k${side}${k}`, [`${side.toLowerCase()}_${joint}_joint`]]))),
  heldLike: /^k(Left|Right)Hand[A-Za-z0-9]+$/,
};

const OPENARMS = [
  openarm(['openarm_bimanual'], (side, n) => `${side}_joint${n}`, (side) => `${side}_gripper`, true),
  openarm(['openarm_umeow'], (side, n) => `${side[0].toUpperCase()}J${n}`, (side) => `${side[0].toUpperCase()}J8`, false),
  openarm(['openarmv1'], (side, n) => `openarm_${side}_joint${n}`, (side) => `${side}_gripper.width_m`, false),
];

/** The robots whose dataset values we know how to turn into joint angles. `map` is, per joint,
 *  [value at the lower limit, value at the upper limit, sign] — psbx's JOINT_MAP. */
const ROBOTS = [
  {
    product: 'physical-sandbox/so101',
    // The follower types of LeRobot's current recorder: the arm's joints as -100..100, the gripper as
    // 0..100. The older recordings (type so100, joints main_*) are in other units and are not listed.
    types: ['so_follower', 'so100_follower', 'so101_follower'],
    map: {
      shoulder_pan: [-100, 100, 1], shoulder_lift: [-100, 100, 1], elbow_flex: [-100, 100, 1],
      wrist_flex: [-100, 100, 1], wrist_roll: [-100, 100, 1], gripper: [0, 100, 1],
    },
  },
  ...OPENARMS,
  G1,
];

const OVER = 0.1;

function refuse(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** { repo, episode|null } from "org/name", "org/name#3", "org/name 3", a huggingface.co/datasets
 *  address or hf://datasets/…; null for anything else. */
export function parseDatasetRef(text) {
  if (typeof text !== 'string') return null;
  let rest = text.trim();
  let episode = null;
  const tail = /(?:#|\s+)(\S*)$/.exec(rest);
  if (tail) {
    if (!/^\d+$/.test(tail[1])) return null;
    episode = Number(tail[1]);
    rest = rest.slice(0, tail.index);
  }
  const web = /^https:\/\/huggingface\.co\/datasets\/([^/?#]+\/[^/?#]+)(?:\/.*)?$/.exec(rest);
  const hf = /^hf:\/\/datasets\/(.+)$/.exec(rest);
  if (web) rest = web[1];
  else if (hf) rest = hf[1];
  else if (/^[a-z]+:/i.test(rest)) return null;
  if (!REPO.test(rest)) return null;
  return { repo: rest, episode };
}

/** The feature's joint names as the robot's (LeRobot writes "shoulder_pan.pos"). */
function jointNames(info, key) {
  let names = info?.features?.[key]?.names;
  // Some recorders write the list inside a list of one
  if (Array.isArray(names) && names.length === 1 && Array.isArray(names[0])) [names] = names;
  if (!Array.isArray(names) || !names.length || names.some((n) => typeof n !== 'string')) return null;
  return names.map((n) => n.replace(/\.pos$/, ''));
}

/** { product, names, map, direct, held } of the robot a dataset is of, or null when its type or its
 *  joints are not in the table: such a dataset is refused, never guessed. `names` are the dataset's. */
export function robotFor(info, key = 'observation.state') {
  const names = jointNames(info, key);
  if (!names) return null;
  const type = typeof info.robot_type === 'string' ? info.robot_type : '';
  const robot = ROBOTS.find((r) => (r.types ? r.types.includes(type) : r.type.test(type)));
  if (!robot) return null;
  const direct = robot.direct ?? {};
  const isHeld = (n) => (robot.held ?? []).includes(n) || robot.heldLike?.test(n) === true;
  if (names.some((n) => !robot.map[n] && !direct[n] && !isHeld(n)) || new Set(names).size !== names.length) return null;
  // every joint the table moves must be in the dataset: a part of the robot alone is another layout
  if ([...Object.keys(robot.map), ...Object.keys(direct)].some((n) => !names.includes(n))) return null;
  return { product: robot.product, names, map: robot.map, direct, held: names.filter(isHeld) };
}

/** A word in a dataset's robot_type → the robot of the catalog it may be of. The type is free text
 *  (franka, franka_panda, panda_single, ur5e, Unitree_G1_Dex3 …), so this only says which robot's joint
 *  names to look for: robotByNames then needs the names to be that robot's own. */
const CATALOG_WORDS = [
  [/franka|panda/, 'physical-sandbox/panda'],
  [/(^|[^a-z0-9])ur5/, 'physical-sandbox/ur5'],
  [/(^|[^a-z0-9])g1($|[^0-9])/, 'physical-sandbox/g1'],
  [/openarm/, 'physical-sandbox/openarm'],
];

/** The catalog robot a dataset's type names, or null. */
export function catalogProductFor(info) {
  const type = typeof info?.robot_type === 'string' ? info.robot_type.toLowerCase() : '';
  return CATALOG_WORDS.find(([word]) => word.test(type))?.[1] ?? null;
}

/** The robots datasets are read for, as the page names them when it refuses another. */
export const readableRobots = () => ['SO-100', 'SO-101', 'OpenArm', 'Panda', 'UR5', 'G1'];

const HAND = /gripper|finger|hand/i;

/** A robot told by its joints' own names, with no table written by hand: every name of the dataset
 *  (".pos" and "_rad" dropped) is a moving joint of the catalog robot (`limits`: its {name: [lower, upper]}),
 *  at least three of them, and is then taken as radians as it is; motionOf refuses values far outside the
 *  joint's limits. A gripper under a name that is not a joint of the robot is held. Anything else: null. */
export function robotByNames(info, product, limits, key = 'observation.state') {
  const names = jointNames(info, key)?.map((n) => n.replace(/_rad$/, ''));
  if (!names || !limits) return null;
  const joints = names.filter((n) => Object.hasOwn(limits, n));
  const held = names.filter((n) => !Object.hasOwn(limits, n));
  if (joints.length < 3 || new Set(names).size !== names.length || held.some((n) => !HAND.test(n))) return null;
  return { product, names, map: {}, direct: Object.fromEntries(joints.map((n) => [n, [n]])), held };
}

/** Rows of dataset values → rows of radians, through `map` onto `limits` ({name: [lower, upper]}).
 *  Refusals carry .code: no-map, no-limits. The same numbers as psbx for any value, in the range or not. */
export function mapJoints(values, names, map, limits) {
  const plan = names.map((name) => {
    if (!map[name]) throw refuse('no-map', `no mapping for joint ${name}`);
    const limit = limits[name];
    if (!Array.isArray(limit) || limit.length !== 2 || !limit.every(Number.isFinite)) throw refuse('no-limits', `no limits for joint ${name}`);
    return { inLo: map[name][0], inHi: map[name][1], sign: map[name][2], lower: limit[0], upper: limit[1] };
  });
  return values.map((row) => plan.map(({ inLo, inHi, sign, lower, upper }, j) => {
    let u = (row[j] - inLo) / (inHi - inLo);
    if (sign < 0) u = 1 - u;
    return lower + u * (upper - lower);
  }));
}

/** A path of the dataset from its info.json template ("data/chunk-{chunk_index:03d}/…"): only the
 *  two index fields, only zero-padded whole numbers, nothing that leaves the dataset. */
function filePath(template, fields) {
  if (typeof template !== 'string' || !template || template.startsWith('/') || template.includes('..') || template.includes('\\') || /^[a-z]+:/i.test(template)) {
    throw refuse('bad-data', 'the dataset names its files in a way that cannot be used');
  }
  const path = template.replace(/\{([^{}]*)\}/g, (_, inner) => {
    const m = /^([a-z_]+)(?::0(\d)d)?$/.exec(inner);
    if (!m || !(m[1] in fields)) throw refuse('bad-data', `the dataset's file name has a field that is not known: {${inner}}`);
    return String(fields[m[1]]).padStart(m[2] ? Number(m[2]) : 0, '0');
  });
  if (/[{}]/.test(path)) throw refuse('bad-data', 'the dataset names its files in a way that cannot be used');
  return path;
}

function whole(value) {
  const n = typeof value === 'bigint' ? Number(value) : value;
  if (!Number.isInteger(n) || n < 0) throw refuse('bad-data', 'the dataset\'s tables hold a number that is not a whole number');
  return n;
}

const EPISODES_PATH = 'meta/episodes/chunk-{chunk_index:03d}/file-{file_index:03d}.parquet';
const EPISODE_COLUMNS = ['episode_index', 'data/chunk_index', 'data/file_index', 'dataset_from_index', 'dataset_to_index', 'length'];

/** One episode of a public dataset: { info, names, t, values, fps, episodes }. Refusals carry
 *  .code: offline, not-found, not-public (Hugging Face answers 401 for a dataset that is not there too), version, no-feature, no-episode, bad-data, unreadable. */
export async function readEpisode({ repo, episode, key = 'observation.state', revision = 'main', base: given = null }, { fetchImpl, parquet }) {
  // `base`: where the dataset's files are, for one that is not on Hugging Face (localDataset)
  if (given === null && !REPO.test(repo ?? '')) throw refuse('not-found', 'not a dataset name');
  const base = given ?? `${HF}/datasets/${repo}/resolve/${encodeURIComponent(revision)}/`;
  let answer;
  try {
    answer = await fetchImpl(`${base}meta/info.json`);
  } catch {
    throw refuse('offline', 'Hugging Face could not be reached');
  }
  if (answer.status === 401 || answer.status === 403) throw refuse('not-public', 'the dataset is not there or is not public');
  if (!answer.ok) throw refuse('not-found', 'no such LeRobot dataset');
  let info;
  try {
    info = await answer.json();
  } catch {
    throw refuse('not-found', 'no such LeRobot dataset');
  }
  const version = /^v([23])\./.exec(String(info?.codebase_version ?? ''))?.[1];
  if (!version) throw refuse('version', `LeRobot ${info?.codebase_version ?? '?'} is not read (v2 and v3 are)`);
  const names = jointNames(info, key);
  if (!names) throw refuse('no-feature', `the dataset has no ${key} with joint names`);
  if (!Number.isInteger(episode) || episode < 0) throw refuse('no-episode', 'no such episode');

  const table = async (path, columns, rowStart, rowEnd) => {
    let file;
    try {
      file = await parquet.asyncBufferFromUrl({ url: `${base}${path}` });
    } catch {
      throw refuse('bad-data', `the dataset's file ${path} could not be read`);
    }
    let metadata;
    try {
      metadata = await parquet.parquetMetadataAsync(file);
    } catch (e) {
      throw refuse('unreadable', `the dataset's file ${path} is written in a way that is not read: ${e?.message ?? e}`);
    }
    const rows = whole(metadata.num_rows);
    const read = async (from = rowStart ?? 0, to = rowEnd ?? rows) => {
      try {
        return await parquet.parquetReadObjects({ file, metadata, columns, rowStart: from, rowEnd: to });
      } catch (e) {
        throw refuse('unreadable', `the dataset's file ${path} is written in a way that is not read: ${e?.message ?? e}`);
      }
    };
    return { rows, read };
  };

  const finish = (rows) => {
    if (!rows.length || rows.some((r) => whole(r.episode_index) !== episode)) throw refuse('bad-data', 'the episode\'s rows are not where the dataset says');
    const values = rows.map((r) => Array.from(r[key] ?? [], Number));
    if (values.some((v) => v.length !== names.length || !v.every(Number.isFinite))) throw refuse('bad-data', 'the episode\'s values are not numbers of the joints');
    const t0 = Number(rows[0].timestamp);
    const t = rows.map((r) => Number(r.timestamp) - t0);
    if (!t.every(Number.isFinite)) throw refuse('bad-data', 'the episode\'s times are not numbers');
    return { info, names, t, values, fps: info.fps ?? null, episodes: info.total_episodes ?? null };
  };

  if (version === '2') {
    // Before v3: one file an episode, in chunks of chunks_size episodes
    if (Number.isInteger(info.total_episodes) && episode >= info.total_episodes) throw refuse('no-episode', 'no such episode');
    const size = Number.isInteger(info.chunks_size) && info.chunks_size > 0 ? info.chunks_size : 1000;
    const file = await table(filePath(info.data_path, { episode_chunk: Math.floor(episode / size), episode_index: episode }), [key, 'timestamp', 'episode_index']);
    return finish(await file.read());
  }

  // The episode's place in the data files: the episodes tables, one file after another
  let found = null;
  for (let file = 0, seen = 0; !found && file < 1000; file += 1) {
    let meta;
    try {
      meta = await table(filePath(info.episodes_path ?? EPISODES_PATH, { chunk_index: Math.floor(file / 1000), file_index: file }), EPISODE_COLUMNS);
    } catch (e) {
      if (file === 0) throw e;
      break;
    }
    if (episode < seen + meta.rows) {
      const row = (await meta.read(episode - seen, episode - seen + 1))[0];
      if (!row || whole(row.episode_index) !== episode) {
        found = (await meta.read()).find((r) => whole(r.episode_index) === episode) ?? null;
        if (!found) break;
      } else found = row;
    }
    seen += meta.rows;
  }
  if (!found) throw refuse('no-episode', 'no such episode');
  const from = whole(found.dataset_from_index);
  const to = whole(found.dataset_to_index);
  if (to <= from) throw refuse('bad-data', 'the episode has no rows');

  const path = filePath(info.data_path, { chunk_index: whole(found['data/chunk_index']), file_index: whole(found['data/file_index']) });
  const data = await table(path, [key, 'timestamp', 'episode_index', 'index']);
  // Where the episode's rows start in this file: the file's first row says which row of the dataset it is
  const first = (await data.read(0, 1))[0];
  const start = from - whole(first?.index ?? -1);
  if (start < 0 || start + (to - from) > data.rows) throw refuse('bad-data', 'the episode\'s rows are not where the dataset says');
  const rows = await data.read(start, start + (to - from));
  if (rows.length !== to - from) throw refuse('bad-data', 'the episode\'s rows are not where the dataset says');
  return finish(rows);
}

/** The episode as a motion of the robot: { t, joints: {name: [radians…]}, held: [dataset names not moved] }. The recorder can also write
 *  degrees, and the dataset does not say which: a value well outside the table's range (a tenth of it over
 *  either end) means these are not the units the table is for, and the episode is refused (.code units). */
export function motionOf(read, robot, limits) {
  const direct = robot.direct ?? {};
  const ranged = read.names.filter((n) => robot.map[n]);
  const column = (name) => read.names.indexOf(name);
  for (const name of ranged) {
    const [lo, hi] = robot.map[name];
    for (const row of read.values) {
      const u = (row[column(name)] - lo) / (hi - lo);
      if (!(u >= -OVER && u <= 1 + OVER)) throw refuse('units', `the values of joint ${name} are not in the units this robot's table is for`);
    }
  }
  const mapped = mapJoints(read.values.map((row) => ranged.map((n) => row[column(n)])), ranged, robot.map, limits);
  const joints = Object.fromEntries(ranged.map((n, j) => [n, mapped.map((row) => row[j])]));
  for (const name of read.names.filter((n) => direct[n])) {
    const values = read.values.map((row) => row[column(name)]);
    for (const joint of direct[name]) {
      const limit = limits[joint];
      if (!Array.isArray(limit) || limit.length !== 2 || !limit.every(Number.isFinite)) throw refuse('no-limits', `no limits for joint ${joint}`);
      const over = OVER * (limit[1] - limit[0]);
      if (!values.every((v) => v >= limit[0] - over && v <= limit[1] + over)) throw refuse('units', `the values of joint ${name} are not radians of ${joint}`);
      joints[joint] = [...values];
    }
  }
  return { t: [...read.t], joints, held: [...(robot.held ?? [])] };
}

/** The motion as a record the stage opens: one robot of `product` at the middle of the floor. */
export function recordOf({ motion, product, repo, episode, createdAt = null, source = null }) {
  const id = `${product.split('/').pop().split(':')[0]}-1`;
  const names = Object.keys(motion.joints);
  return {
    schemaVersion: 3,
    name: `${repo} #${episode}`,
    siteFrameId: 'local',
    ...(createdAt ? { createdAt } : {}),
    device: 'lerobot',
    frame: { frameId: 'site', up: '+Y', unit: 'm' },
    markers: [],
    equipment: { site: { id: 'local' }, devices: [{ id, product, owner: 'external', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } }] },
    names: { [id]: id },
    traces: [{ deviceId: id, samples: motion.t.map((t, i) => ({ t, joints: Object.fromEntries(names.map((n) => [n, motion.joints[n][i]])) })) }],
    // where it came from: a dataset on Hugging Face, or what the caller says (an Isaac Lab file)
    source: source ?? { huggingFace: repo, episode },
  };
}

const LOCAL = 'local:/';

/**
 * A LeRobot dataset in a folder of this computer, as <input webkitdirectory> hands it over (each file
 * with its `webkitRelativePath`): what readEpisode needs to read it as one on Hugging Face, with
 * nothing fetched — `{ name, ref: { repo, base }, deps: { fetchImpl, parquet } }` — or null when no
 * `meta/info.json` is in it. The folder chosen may be the dataset's own or one above it (the
 * shallowest `meta/info.json` is taken). `parquet` is the reader of Parquet files (hyparquet's
 * parquetMetadataAsync and parquetReadObjects); its files are read a slice at a time.
 */
export function localDataset(files, parquet) {
  const list = Array.from(files ?? []).filter((f) => f && typeof f.webkitRelativePath === 'string');
  const infos = list.map((f) => f.webkitRelativePath).filter((p) => p === 'meta/info.json' || p.endsWith('/meta/info.json'));
  if (!infos.length) return null;
  const top = infos.sort((a, b) => a.split('/').length - b.split('/').length)[0].slice(0, -'meta/info.json'.length);
  const byPath = new Map(list.filter((f) => f.webkitRelativePath.startsWith(top)).map((f) => [f.webkitRelativePath.slice(top.length), f]));
  const name = top.replace(/\/$/, '').split('/').pop() || 'dataset';
  const fileAt = (url) => (url.startsWith(LOCAL) ? byPath.get(url.slice(LOCAL.length)) : undefined);
  const fetchImpl = async (url) => {
    const file = fileAt(url);
    if (!file) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => JSON.parse(await file.text()) };
  };
  const asyncBufferFromUrl = async ({ url }) => {
    const file = fileAt(url);
    if (!file) throw new Error(`no file ${url.slice(LOCAL.length)} in the folder`);
    return { byteLength: file.size, slice: (start, end) => file.slice(start, end).arrayBuffer(), file, path: url.slice(LOCAL.length) };
  };
  return { name, ref: { repo: name, base: LOCAL }, deps: { fetchImpl, parquet: { ...parquet, asyncBufferFromUrl } } };
}
