// Copied from app/src/isaac-read.js of ps-com (commit 10c48ae).
// Copied 2026-12-14, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
// An Isaac Lab recording (HDF5) read as a motion, by the page itself: its demos, which robot it is of (by
// the environment's name), and one demo's joint positions as radians of the catalog robot. Nothing is sent
// anywhere. Pure but for the file handed in: jsfive's File (app/vendor/jsfive.js), already opened.
//
// **未確認 (unverified)**: written against the layout of Isaac Lab's recorder as we understand it and
// against sample files made with h5py, not against a real Isaac Lab file (design §13.2):
//   data/                       attrs: env_args (JSON, with env_name)
//   data/demo_<n>/states/articulation/robot/joint_position   (steps × joints), the joints' own values
//   data/demo_<n>/obs/joint_pos                               relative to a resting pose in many
//                                                             environments: never taken as angles
// The file does not say how far apart its steps are; ISAAC_STEP_S is assumed and said so.

/** The time between two steps, assumed when the file does not say (a common Isaac Lab setting: 100 Hz
 *  physics, every 5th step recorded). 未確認. */
export const ISAAC_STEP_S = 0.05;

const PANDA = [1, 2, 3, 4, 5, 6, 7].map((n) => `panda_joint${n}`).concat(['panda_finger_joint1', 'panda_finger_joint2']);

/** The robots an environment's name tells, with their joints in the order Isaac Lab records them. */
const ROBOTS = [
  { word: /franka|panda/i, product: 'physical-sandbox/panda', names: PANDA },
];

function refuse(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

const has = (group, key) => Array.isArray(group?.keys) && group.keys.includes(key);
const at = (file, path) => path.split('/').reduce((group, key) => (group && has(group, key) ? group.get(key) : null), file);

function envOf(data) {
  try {
    const args = JSON.parse(String(data.attrs?.env_args ?? ''));
    return typeof args?.env_name === 'string' ? args.env_name : '';
  } catch {
    return '';
  }
}

/** `{ env, robot: { product, names, map, direct, held }, demos: [{ name, index, steps }] }` of a recording.
 *  Refusals carry .code: not-isaac, no-robot. */
export function isaacRecording(file) {
  let data;
  try {
    data = at(file, 'data');
  } catch {
    data = null;
  }
  if (!data) throw refuse('not-isaac', 'this is not an Isaac Lab recording (no data group)');
  const demos = (data.keys ?? []).map((name) => ({ name, m: /^demo_(\d+)$/.exec(name) })).filter((d) => d.m)
    .map(({ name, m }) => ({ name, index: Number(m[1]), steps: Number(data.get(name).attrs?.num_samples ?? NaN) }))
    .sort((a, b) => a.index - b.index);
  if (!demos.length) throw refuse('not-isaac', 'this is not an Isaac Lab recording (no demos)');
  const env = envOf(data);
  const table = ROBOTS.find((r) => r.word.test(env));
  if (!table) throw refuse('no-robot', `the robot of ${env || 'this recording'} has no joint table`);
  const robot = { product: table.product, names: [...table.names], map: {}, direct: Object.fromEntries(table.names.map((n) => [n, [n]])), held: [] };
  return { env, robot, demos };
}

/** One demo (by its number): `{ names, t, values, info: { robot_type, env }, assumedStep }`, ready for
 *  lerobot-read.js's motionOf. Refusals carry .code: not-isaac, no-robot, no-episode, relative, bad-data. */
export function readIsaacDemo(file, index) {
  const { env, robot, demos } = isaacRecording(file);
  const demo = demos.find((d) => d.index === index);
  if (!Number.isInteger(index) || !demo) throw refuse('no-episode', `no demo ${index}`);
  const base = `data/${demo.name}`;
  const positions = at(file, `${base}/states/articulation/robot/joint_position`);
  if (!positions) {
    if (at(file, `${base}/obs/joint_pos`)) throw refuse('relative', 'only joint positions relative to a resting pose are in this recording');
    throw refuse('bad-data', 'no joint positions in this demo');
  }
  const [steps, columns] = positions.shape ?? [];
  if (columns !== robot.names.length || !(steps > 0)) throw refuse('bad-data', `${columns} joint columns where ${robot.names.length} were expected`);
  const flat = Array.from(positions.value, Number);
  if (flat.length !== steps * columns || !flat.every(Number.isFinite)) throw refuse('bad-data', 'the joint positions are not numbers');
  const values = Array.from({ length: steps }, (_, i) => flat.slice(i * columns, (i + 1) * columns));
  const t = values.map((_, i) => i * ISAAC_STEP_S);
  return { names: [...robot.names], t, values, info: { robot_type: env, env }, assumedStep: true };
}
