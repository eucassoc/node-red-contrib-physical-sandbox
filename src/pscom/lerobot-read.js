// Copied from app/src/lerobot-read.js of ps-com (commit e91b934).
// Copied 2026-12-13, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
// A LeRobot dataset on Hugging Face read as a motion, by the page itself: which dataset and episode
// a text names, which robot the dataset is of, one episode's rows fetched from Hugging Face (only
// the part of the Parquet file the episode is in), and its values turned into the robot's joint
// angles (the same numbers as psbx's lerobot.map_joints). Nothing passes through our servers.
//
// Pure but for the two things handed in: `fetchImpl` and a Parquet reader with hyparquet's
// asyncBufferFromUrl, parquetMetadataAsync and parquetReadObjects.

const HF = 'https://huggingface.co';
const SEGMENT = '[A-Za-z0-9][A-Za-z0-9._-]*';
const REPO = new RegExp(`^(${SEGMENT})/(${SEGMENT})$`);

/** The robots whose dataset values we know how to turn into joint angles. `map` is, per joint,
 *  [value at the lower limit, value at the upper limit, sign] — psbx's JOINT_MAP. */
const ROBOTS = [
  {
    product: 'physical-sandbox/so101',
    types: ['so100_follower', 'so101_follower', 'so100', 'so101'],
    map: {
      shoulder_pan: [-100, 100, 1], shoulder_lift: [-100, 100, 1], elbow_flex: [-100, 100, 1],
      wrist_flex: [-100, 100, 1], wrist_roll: [-100, 100, 1], gripper: [0, 100, 1],
    },
  },
];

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
  const names = info?.features?.[key]?.names;
  if (!Array.isArray(names) || !names.length || names.some((n) => typeof n !== 'string')) return null;
  return names.map((n) => n.replace(/\.pos$/, ''));
}

/** { product, names, map } of the robot a dataset is of, or null when its type or its joints are
 *  not in the table: such a dataset is refused, never guessed. */
export function robotFor(info, key = 'observation.state') {
  const names = jointNames(info, key);
  if (!names) return null;
  const robot = ROBOTS.find((r) => r.types.includes(info.robot_type));
  if (!robot || names.some((n) => !robot.map[n])) return null;
  return { product: robot.product, names, map: robot.map };
}

/** Rows of dataset values → rows of radians, through `map` onto `limits` ({name: [lower, upper]}). */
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
 *  .code: offline, not-found, not-public (Hugging Face answers 401 for a dataset that is not there too), version, no-feature, no-episode, bad-data. */
export async function readEpisode({ repo, episode, key = 'observation.state', revision = 'main' }, { fetchImpl, parquet }) {
  if (!REPO.test(repo ?? '')) throw refuse('not-found', 'not a dataset name');
  const base = `${HF}/datasets/${repo}/resolve/${encodeURIComponent(revision)}/`;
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
  if (!/^v3\./.test(String(info?.codebase_version ?? ''))) throw refuse('version', `LeRobot ${info?.codebase_version ?? '?'} is not read yet (v3.0 is)`);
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
    const metadata = await parquet.parquetMetadataAsync(file);
    const rows = whole(metadata.num_rows);
    return { rows, read: (from = rowStart ?? 0, to = rowEnd ?? rows) => parquet.parquetReadObjects({ file, metadata, columns, rowStart: from, rowEnd: to }) };
  };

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
  if (rows.length !== to - from || rows.some((r) => whole(r.episode_index) !== episode)) throw refuse('bad-data', 'the episode\'s rows are not where the dataset says');
  const values = rows.map((r) => Array.from(r[key] ?? [], Number));
  if (values.some((v) => v.length !== names.length || !v.every(Number.isFinite))) throw refuse('bad-data', 'the episode\'s values are not numbers of the joints');
  const t0 = Number(rows[0].timestamp);
  const t = rows.map((r) => Number(r.timestamp) - t0);
  if (!t.every(Number.isFinite)) throw refuse('bad-data', 'the episode\'s times are not numbers');
  return { info, names, t, values, fps: info.fps ?? null, episodes: info.total_episodes ?? null };
}

/** The episode as a motion of the robot: { t, joints: {name: [radians…]} }. */
export function motionOf(read, robot, limits) {
  const mapped = mapJoints(read.values, read.names, robot.map, limits);
  return { t: [...read.t], joints: Object.fromEntries(read.names.map((n, j) => [n, mapped.map((row) => row[j])])) };
}

/** The motion as a record the stage opens: one robot of `product` at the middle of the floor. */
export function recordOf({ motion, product, repo, episode, createdAt = null }) {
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
    source: { huggingFace: repo, episode },
  };
}
