// Copied from app/src/compare.js of ps-com (commit ff3bbfd).
// Copied 2026-12-13, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * The gaps between two motions of one robot: how far apart the tool tips are at the same time, how
 * far apart the two paths are whatever the timing (dynamic time warping), each joint's gap, the
 * durations, the jerk and the grasps. A robot with two or more arms (the bundle's `chains`) also gets
 * the same-time gap of each arm's own tip.
 *
 * **This follows psbx's `comparison.py`** (physical-sandbox, `src/physical_sandbox/comparison.py`,
 * with the forward kinematics of `machine.py` and the placement of `scene.py`), step for step, so
 * that the page and the `psbx compare` command give the same numbers. It is checked with numbers
 * psbx produced (tests/app/fixtures/compare-conformance.json, a copy of psbx's
 * tests/conformance/compare.json). **A change belongs in psbx first**: change the rule there, write
 * the conformance file again, copy it here, then follow it in this file.
 *
 * **Touches neither three nor the DOM.** Coordinates are the site's (ROS: x forward, y left, z up).
 */

const MOVABLE = ['revolute', 'continuous', 'prismatic'];
const UNKNOWN = ['clearance', 'reach', 'world'];
const STAGE3 = '奥行きと対象物は段 3';
/** The path shape keeps (N + 1) x (2 band + 3) cells in psbx; over this many it is refused there, so here too. */
export const MAX_DTW_CELLS = 30_000_000;
/** A gripper that went through less than this share of its joint's limits has not opened or closed. */
export const MIN_GRIP_FRACTION = 0.05;
/** The closing's hysteresis band, a share of the range the gripper went through (each side of the threshold). */
export const GRIP_BAND_FRACTION = 0.1;

function refuse(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// ---- the robot: its tool link and where the tool is ----

/** The links below each link, in the order of the bundle's joints, and each joint by its child link. */
function treeOf(bundle) {
  const joints = Array.isArray(bundle?.joints) ? bundle.joints : [];
  const below = new Map();
  const jointTo = new Map();
  for (const joint of joints) {
    if (jointTo.has(joint.child)) continue;
    jointTo.set(joint.child, joint);
    if (!below.has(joint.parent)) below.set(joint.parent, []);
    below.get(joint.parent).push(joint.child);
  }
  const root = bundle?.rootLink ?? joints.find((joint) => !jointTo.has(joint.parent))?.parent ?? Object.keys(bundle?.links ?? {})[0];
  return { root, below, jointTo };
}

/**
 * The link whose origin is the tool tip, by psbx's rule: the child of a fixed joint named
 * `gripper_frame_joint`; else the deepest link, and among links as deep as each other the one that
 * comes last when the tree is walked depth first, a link's children in the order of their joints
 * (the order MuJoCo numbers a URDF's bodies in, which is what psbx takes the highest of).
 *
 * @param {{ rootLink?: string, joints: Array<object> }} bundle the robot's bundle.json
 * @returns {string}
 */
export function toolLinkOf(bundle) {
  const framed = (bundle?.joints ?? []).find((joint) => joint.name === 'gripper_frame_joint' && joint.type === 'fixed' && joint.child);
  if (framed) return framed.child;
  const { root, below } = treeOf(bundle);
  let best = root;
  let bestDepth = 0;
  const seen = new Set([root]);
  const walk = [[root, 0]];
  while (walk.length) {
    const [link, depth] = walk.pop();
    if (link !== root && depth >= bestDepth) [best, bestDepth] = [link, depth];
    const children = (below.get(link) ?? []).filter((child) => !seen.has(child));
    for (let i = children.length - 1; i >= 0; i -= 1) {
      seen.add(children[i]);
      walk.push([children[i], depth + 1]);
    }
  }
  return best;
}

/** URDF rpy (fixed-axis roll-pitch-yaw) as a rotation, row-major 3x3: R = Rz(yaw)·Ry(pitch)·Rx(roll). */
function rotationOfRpy(rpy) {
  const [roll, pitch, yaw] = [rpy?.[0] ?? 0, rpy?.[1] ?? 0, rpy?.[2] ?? 0];
  const [cr, sr, cp, sp, cy, sy] = [Math.cos(roll), Math.sin(roll), Math.cos(pitch), Math.sin(pitch), Math.cos(yaw), Math.sin(yaw)];
  return [
    cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr,
    sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr,
    -sp, cp * sr, cp * cr,
  ];
}

/** A turn of `angle` about the unit `axis`, row-major 3x3. */
function rotationAbout(axis, angle) {
  const [x, y, z] = axis;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const k = 1 - c;
  return [
    c + x * x * k, x * y * k - z * s, x * z * k + y * s,
    y * x * k + z * s, c + y * y * k, y * z * k - x * s,
    z * x * k - y * s, z * y * k + x * s, c + z * z * k,
  ];
}

function times(a, b) {
  const out = new Array(9);
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  }
  return out;
}

const turned = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];

/** The joints from the root link down to `link` (the tool link when none is given), each ready to be posed. */
function chainOf(bundle, to = toolLinkOf(bundle)) {
  const { root, jointTo } = treeOf(bundle);
  const chain = [];
  const seen = new Set();
  for (let link = to; link !== root && jointTo.has(link) && !seen.has(link); link = jointTo.get(link).parent) {
    seen.add(link);
    const joint = jointTo.get(link);
    const axis = Array.isArray(joint.axis) ? joint.axis : [0, 0, 1];
    const length = Math.hypot(axis[0], axis[1], axis[2]);
    chain.unshift({
      name: joint.name,
      type: joint.type,
      xyz: joint.origin?.xyz ?? [0, 0, 0],
      rotation: rotationOfRpy(joint.origin?.rpy),
      axis: length > 0 ? axis.map((v) => v / length) : null,
    });
  }
  return chain;
}

/** The tool link's origin in the robot's base frame. `valueOf(name)` is a joint's value (0 where it has none). */
function tipOf(chain, valueOf) {
  let rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let position = [0, 0, 0];
  for (const joint of chain) {
    const at = turned(rotation, joint.xyz);
    position = [position[0] + at[0], position[1] + at[1], position[2] + at[2]];
    rotation = times(rotation, joint.rotation);
    if (!joint.axis || !MOVABLE.includes(joint.type)) continue;
    const value = valueOf(joint.name);
    if (joint.type === 'prismatic') {
      const slid = turned(rotation, joint.axis);
      position = [position[0] + slid[0] * value, position[1] + slid[1] * value, position[2] + slid[2] * value];
    } else {
      rotation = times(rotation, rotationAbout(joint.axis, value));
    }
  }
  return position;
}

/** A point of the robot's base frame in the site frame: the base stands at (x, y, 0), turned by yaw about +z. */
function placer(placed) {
  const [x, y, yaw] = [Number(placed?.x) || 0, Number(placed?.y) || 0, Number(placed?.yaw) || 0];
  const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
  return (p) => [c * p[0] - s * p[1] + x, s * p[0] + c * p[1] + y, p[2]];
}

/**
 * Where the tool tip is, in the site frame, for the given joint values.
 *
 * Revolute and continuous joints turn about their axis, prismatic ones slide along it, both after
 * the joint's origin; a joint with no value given is at 0. Values are taken as they are (not held
 * within the limits), and **a joint that follows another (URDF mimic) is not moved by the one it
 * follows**: psbx poses the robot in MuJoCo, which reads a URDF without its mimic, so there such a
 * joint has only the value given for itself.
 *
 * @param {object} bundle the robot's bundle.json
 * @param {Record<string, number>} [joints] joint name -> radians (metres for a prismatic one)
 * @param {{ x: number, y: number, yaw: number }} [placed] where the robot stands; the origin when not given
 * @returns {[number, number, number]}
 */
export function toolTip(bundle, joints, placed) {
  const value = (name) => (Number.isFinite(joints?.[name]) ? joints[name] : 0);
  return placer(placed)(tipOf(chainOf(bundle), value));
}

/**
 * The robot's arms as its bundle names them (`chains`): `[{ name, tipLink }]` in the bundle's order,
 * each with a name of its own and a tip link the robot has. psbx's `Machine.chains`, by the same
 * rule; a chain is never guessed from the links.
 *
 * @param {{ chains?: Array<object> }} bundle the robot's bundle.json
 * @returns {{ name: string, tipLink: string }[]}
 */
export function chainsOf(bundle) {
  const { root, jointTo } = treeOf(bundle);
  const out = [];
  const seen = new Set();
  for (const chain of Array.isArray(bundle?.chains) ? bundle.chains : []) {
    const [name, tipLink] = [chain?.name, chain?.tipLink];
    if (typeof name !== 'string' || !name || seen.has(name) || typeof tipLink !== 'string') continue;
    if (tipLink !== root && !jointTo.has(tipLink)) continue;
    seen.add(name);
    out.push({ name, tipLink });
  }
  return out;
}

/**
 * Where a link's origin is, in the site frame, for the given joint values: as `toolTip`, for any link
 * of the robot (an arm's tip). An Error when the robot has no such link.
 *
 * @param {object} bundle the robot's bundle.json
 * @param {string} link
 * @param {Record<string, number>} [joints]
 * @param {{ x: number, y: number, yaw: number }} [placed]
 * @returns {[number, number, number]}
 */
export function linkTip(bundle, link, joints, placed) {
  const { root, jointTo } = treeOf(bundle);
  if (link !== root && !jointTo.has(link)) throw new Error(`${link} is not a link of the robot`);
  const value = (name) => (Number.isFinite(joints?.[name]) ? joints[name] : 0);
  return placer(placed)(tipOf(chainOf(bundle, link), value));
}

// ---- a motion on a clock ----

/** A motion as lists: its joint names, its times from its first sample, one list of values per joint. */
function motionOf(given, which) {
  const bad = (why) => refuse('bad-motion', `motion ${which}: ${why}`);
  if (!Array.isArray(given?.t) || given.t.length < 1) throw bad('t must be a list of at least one time');
  if (!given.joints || typeof given.joints !== 'object') throw bad('joints must be an object of lists');
  const names = Object.keys(given.joints);
  if (!given.t.every(Number.isFinite)) throw bad('t must be finite');
  if (given.t.some((v, i) => i > 0 && !(v > given.t[i - 1]))) throw bad('t must be rising');
  for (const name of names) {
    const values = given.joints[name];
    if (!Array.isArray(values) || values.length !== given.t.length) throw bad(`joint ${name} must have one value per time (${given.t.length})`);
    if (!values.every(Number.isFinite)) throw bad(`joint ${name} must be finite`);
  }
  return { names, t: given.t.map((v) => v - given.t[0]), q: names.map((name) => given.joints[name]) };
}

/** numpy's `interp` for one x: linear between samples, the first and last held outside. */
function interp(x, xp, fp) {
  const last = xp.length - 1;
  if (last === 0) return fp[0];
  if (x > xp[last]) return fp[last];
  if (x < xp[0]) return fp[0];
  let [lo, hi] = [0, last]; // the last sample at or before x
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (xp[mid] <= x) lo = mid; else hi = mid - 1;
  }
  if (lo === last || xp[lo] === x) return fp[lo];
  const slope = (fp[lo + 1] - fp[lo]) / (xp[lo + 1] - xp[lo]);
  return slope * (x - xp[lo]) + fp[lo];
}

/** Times 0, step, 2 step, ...; `cover` makes the last one reach `duration` (else it stays within). */
function grid(duration, stepS, cover) {
  const n = Math.max((cover ? Math.ceil(duration / stepS - 1e-9) : Math.floor(duration / stepS + 1e-9)) + 1, 1);
  return Array.from({ length: n }, (_, i) => i * stepS);
}

const distance = (p, q) => Math.sqrt((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2);
const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
/** The first largest value's index (numpy's argmax). */
function argmax(values) {
  let best = 0;
  for (let i = 1; i < values.length; i += 1) if (values[i] > values[best]) best = i;
  return best;
}

// ---- the path shape and the smoothness ----

/**
 * The total distance along the best DTW path of two tool paths, divided by the number of matched
 * pairs. The path stays within `|i - j| <= band`, the band being
 * `max(|N - M|, 10 % of max(N, M), 10)` samples; of equal ways into a cell the diagonal one is
 * taken first, then the one from A's sample before, then B's. psbx keeps the whole band matrix and
 * refuses a pair that needs over MAX_DTW_CELLS cells; two rows are kept here, and the same pairs
 * are refused so that both give an answer for the same motions.
 */
function dtwMean(pa, pb) {
  const [n, m] = [pa.length, pb.length];
  const w = Math.max(Math.abs(n - m), Math.ceil(0.1 * Math.max(n, m)), 10);
  const width = 2 * w + 3;
  const cells = (n + 1) * width;
  if (cells > MAX_DTW_CELLS) {
    throw refuse('too-long', `DTW of ${n} x ${m} samples with a band of ${w} needs ${cells} cells, over the limit ${MAX_DTW_CELLS}; compare with a larger step`);
  }
  // cell (i, j) lives at column j - i + w + 1 of row i; the two spare columns stay Infinity (outside the band)
  let [acc, length] = [new Float64Array(width).fill(Infinity), new Int32Array(width)];
  let [accNext, lengthNext] = [new Float64Array(width), new Int32Array(width)];
  acc[w + 1] = 0;
  for (let i = 1; i <= n; i += 1) {
    accNext.fill(Infinity);
    lengthNext.fill(0);
    const until = Math.min(m, i + w);
    for (let j = Math.max(1, i - w); j <= until; j += 1) {
      const c = j - i + w + 1;
      let [from, steps] = [acc[c], length[c]];
      if (acc[c + 1] < from) [from, steps] = [acc[c + 1], length[c + 1]];
      if (accNext[c - 1] < from) [from, steps] = [accNext[c - 1], lengthNext[c - 1]];
      accNext[c] = distance(pa[i - 1], pb[j - 1]) + from;
      lengthNext[c] = steps + 1;
    }
    [acc, accNext] = [accNext, acc];
    [length, lengthNext] = [lengthNext, length];
  }
  const end = m - n + w + 1;
  return acc[end] / length[end];
}

/** RMS of the third difference of the tool tip / step^3 (m/s^3); NaN under 4 samples. */
function jerkOf(tips, stepS) {
  if (tips.length < 4) return NaN;
  const cube = stepS ** 3;
  let sum = 0;
  for (let i = 0; i + 3 < tips.length; i += 1) {
    let square = 0;
    for (let axis = 0; axis < 3; axis += 1) {
      const [d0, d1, d2] = [tips[i + 1][axis] - tips[i][axis], tips[i + 2][axis] - tips[i + 1][axis], tips[i + 3][axis] - tips[i + 2][axis]];
      const d3 = ((d2 - d1) - (d1 - d0)) / cube;
      square += d3 * d3;
    }
    sum += square;
  }
  return Math.sqrt(sum / (tips.length - 3));
}

// ---- the grasps ----

/**
 * Times at which the values close through `threshold`: they fall from above `threshold + band` to
 * below `threshold - band`, so a wobble about the threshold is not several closings. The time is
 * that of the first fall through the threshold itself, linear between samples.
 */
function closingsOf(t, v, threshold, band) {
  const out = [];
  let [open, crossed] = [false, null];
  for (let i = 0; i < v.length; i += 1) {
    if (v[i] > threshold + band) {
      [open, crossed] = [true, null];
      continue;
    }
    if (!open) continue;
    if (crossed === null && v[i] <= threshold && threshold < v[i - 1]) {
      crossed = t[i - 1] + (t[i] - t[i - 1]) * (v[i - 1] - threshold) / (v[i - 1] - v[i]);
    }
    if (v[i] < threshold - band) {
      out.push(crossed === null ? t[i] : crossed);
      [open, crossed] = [false, null];
    }
  }
  return out;
}

/** The width of the gripper joint's limits in the bundle, or null when it is not known. */
function gripperSpan(bundle) {
  const joint = (bundle?.joints ?? []).find((j) => j.name === 'gripper');
  if (!joint || !MOVABLE.includes(joint.type)) return null;
  const span = Number(joint.upper) - Number(joint.lower);
  return Number.isFinite(span) && span > 0 ? span : null;
}

/** The digits and the power of ten of `value` to `digits` significant digits, a half going to the even digit (as Python rounds). */
function significant(value, digits) {
  const [mantissa, power] = Math.abs(value).toExponential(40).split('e');
  const all = mantissa.replace('.', '');
  let kept = BigInt(all.slice(0, digits));
  const rest = all.slice(digits);
  const half = `5${'0'.repeat(rest.length - 1)}`;
  if (rest > half || (rest === half && kept % 2n === 1n)) kept += 1n;
  let text = String(kept).padStart(digits, '0');
  let exponent = Number(power);
  if (text.length > digits) {
    text = text.slice(0, digits);
    exponent += 1;
  }
  return { text, exponent };
}

/** Python's `f"{value:.3g}"` (for `digits` = 3): the reasons are written with it in psbx. */
function general(value, digits = 3) {
  if (!Number.isFinite(value)) return Number.isNaN(value) ? 'nan' : value < 0 ? '-inf' : 'inf';
  const sign = value < 0 || Object.is(value, -0) ? '-' : '';
  if (value === 0) return `${sign}0`;
  const { text, exponent } = significant(value, digits);
  const trimmed = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
  if (exponent < -4 || exponent >= digits) {
    const power = `${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
    return `${sign}${trimmed(`${text[0]}.${text.slice(1)}`)}e${power}`;
  }
  if (exponent < 0) return `${sign}${trimmed(`0.${'0'.repeat(-exponent - 1)}${text}`)}`;
  return `${sign}${trimmed(`${text.slice(0, exponent + 1)}.${text.slice(exponent + 1)}`)}`;
}

/** Python's `f"{value:.0f}"` for a value that is not negative: the nearest whole number, a half going to the even one. */
function whole(value) {
  const below = Math.floor(value);
  const rest = value - below;
  return String(rest > 0.5 || (rest === 0.5 && below % 2 === 1) ? below + 1 : below);
}

/**
 * The grasp rule: `{ threshold, closings: [times of each motion], note }`.
 *
 * A grasp is the gripper joint closing through the threshold. The threshold, when none is given, is
 * the middle of the range the gripper went through in both motions, not of its joint limits. A
 * gripper that hardly moved has no such middle and no grasp is counted. `note` is why nothing can
 * be said about grasps (no gripper, it hardly moved, or none closed), else null.
 */
function findGrasps(bundle, motions, gripThreshold) {
  const none = motions.map(() => []);
  const gj = motions[0].names.indexOf('gripper');
  if (gj < 0) return { threshold: gripThreshold, closings: none, note: 'グリッパーの関節（gripper）がありません' };
  let [lo, hi] = [Infinity, -Infinity];
  for (const motion of motions) {
    for (const v of motion.q[gj]) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  const span = gripperSpan(bundle);
  if (gripThreshold === null && span !== null && hi - lo < MIN_GRIP_FRACTION * span) {
    const note = `グリッパーがほとんど動いていません（開閉の幅 ${general(hi - lo)} rad、関節の範囲 ${general(span)} rad の ${whole(100 * (hi - lo) / span)}%）`;
    return { threshold: null, closings: none, note };
  }
  let threshold = gripThreshold;
  if (threshold === null) threshold = (lo + hi) / 2;
  else if (!Number.isFinite(threshold)) throw refuse('bad-grip-threshold', `the grip threshold must be a finite number, got ${threshold}`);
  const band = Math.max(0, Math.min(GRIP_BAND_FRACTION * (hi - lo), threshold - lo, hi - threshold));
  const closings = motions.map((motion) => closingsOf(motion.t, motion.q[gj], threshold, band));
  // a bare 0 would read as a fact; say none was found, at which threshold
  const note = closings.some((times_) => times_.length) ? null : `つかむ瞬間が見つかりませんでした（しきい値 ${general(threshold)}）`;
  return { threshold, closings, note };
}

// ---- the comparison ----

/**
 * Numbers for the gaps between motions `a` and `b` of the robot `bundle` draws, standing at `placed`.
 *
 * Everything is measured on the `stepS` clock (each motion laid on it linearly, from 0 to the longer
 * duration; the shorter one holds its last pose), so the jerk is that of the tool tip on that clock:
 * a coarse step smooths it, and a motion with fewer than 4 samples of the clock has none (null).
 * The result has the keys and nesting of psbx's `Comparison.to_dict()`, in its order. For a robot
 * with two or more chains it ends with `chains`: each arm's own tool-tip gap by the chain's name,
 * `{ tip_link, max, mean, at_s, tool_gap_m }`, measured as `tool_deviation_m` is at the chain's tip
 * link (`tool_gap_m` on `series.t`). The single tool's figures are the same with and without it.
 *
 * Refused with an Error whose `code` says why: `bad-step` (a step that is not positive),
 * `bad-motion` (times that are not rising, a joint without one value per time, a value that is not
 * finite), `different-joints` (the two motions do not have the same joints), `too-long` (too many
 * samples for the path shape: use a larger step), `bad-grip-threshold` (one that is not finite).
 *
 * Unlike psbx, the motions' joints are not checked against the robot's: a joint of the robot the
 * motions do not name stays at 0, and the joints are listed in A's order (B may name the same ones
 * in another order).
 *
 * @param {object} options
 * @param {object} options.bundle the robot's bundle.json
 * @param {{ t: number[], joints: Record<string, number[]> }} options.a seconds, and each joint's values at them
 * @param {{ t: number[], joints: Record<string, number[]> }} options.b
 * @param {{ x: number, y: number, yaw: number }} [options.placed] where the robot stands in the site
 * @param {number} [options.stepS] the clock's step, seconds
 * @param {number|null} [options.gripThreshold] the gripper value a grasp closes through; null: the middle of its range
 * @param {{ a?: string, b?: string }} [options.labels]
 */
export function compareMotions({ bundle, a, b, placed, stepS = 1 / 30, gripThreshold = null, labels } = {}) {
  if (!(stepS > 0)) throw refuse('bad-step', `the step must be positive, got ${stepS}`);
  const ma = motionOf(a, 'a');
  const given = motionOf(b, 'b');
  const names = ma.names;
  if (names.length !== given.names.length || !names.every((name) => given.names.includes(name))) {
    throw refuse('different-joints', `the motions have different joints: ${JSON.stringify(names)} and ${JSON.stringify(given.names)}`);
  }
  const mb = { names, t: given.t, q: names.map((name) => given.q[given.names.indexOf(name)]) };
  const durA = ma.t[ma.t.length - 1];
  const durB = mb.t[mb.t.length - 1];

  const chain = chainOf(bundle);
  const place = placer(placed);
  const index = new Map(names.map((name, j) => [name, j]));
  const at = (motion, time) => motion.q.map((values) => interp(time, motion.t, values));
  const tipOfPose = (pose) => place(tipOf(chain, (name) => (index.has(name) ? pose[index.get(name)] : 0)));
  const tips = (motion, clock) => clock.map((time) => tipOfPose(at(motion, time)));

  // same-time gaps on the common clock
  const t = grid(Math.max(durA, durB), stepS, true);
  const posesA = t.map((time) => at(ma, time));
  const posesB = t.map((time) => at(mb, time));
  const gap = t.map((_, i) => distance(tipOfPose(posesA[i]), tipOfPose(posesB[i])));
  const k = argmax(gap);
  const joints = {};
  names.forEach((name, j) => {
    const dq = t.map((_, i) => Math.abs(posesA[i][j] - posesB[i][j]));
    const kj = argmax(dq);
    joints[name] = { mean_rad: mean(dq), max_rad: dq[kj], at_s: t[kj] };
  });

  // path shape without time, and smoothness, each on the motion's own clock
  const shape = dtwMean(tips(ma, grid(durA, stepS, true)), tips(mb, grid(durB, stepS, true)));
  const jerk = [jerkOf(tips(ma, grid(durA, stepS, false)), stepS), jerkOf(tips(mb, grid(durB, stepS, false)), stepS)];

  // grasps: the gripper joint closing through the threshold, paired in order
  const found = findGrasps(bundle, [ma, mb], gripThreshold ?? null);
  const [ca, cb] = found.closings;
  const grasps = [];
  for (let i = 0; i < Math.min(ca.length, cb.length); i += 1) {
    grasps.push({ a_s: ca[i], b_s: cb[i], tool_gap_m: distance(tipOfPose(at(ma, ca[i])), tipOfPose(at(mb, cb[i]))) });
  }
  const unknown = [...UNKNOWN];
  const reasons = Object.fromEntries(UNKNOWN.map((key) => [key, STAGE3]));
  if (found.note !== null) {
    unknown.push('grasps');
    reasons.grasps = found.note;
  }

  // a robot with two or more arms: the same-time gap of each arm's own tip
  const arms = chainsOf(bundle);
  const chains = {};
  for (const arm of arms.length >= 2 ? arms : []) {
    const armChain = chainOf(bundle, arm.tipLink);
    const tipAt = (pose) => place(tipOf(armChain, (name) => (index.has(name) ? pose[index.get(name)] : 0)));
    const armGap = t.map((_, i) => distance(tipAt(posesA[i]), tipAt(posesB[i])));
    const ka = argmax(armGap);
    chains[arm.name] = { tip_link: arm.tipLink, max: armGap[ka], mean: mean(armGap), at_s: t[ka], tool_gap_m: armGap };
  }

  return {
    labels: { a: labels?.a ?? '', b: labels?.b ?? '' },
    step_s: stepS,
    tool_deviation_m: { max: gap[k], mean: mean(gap), at_s: t[k] },
    shape_deviation_m: shape,
    joints,
    duration_s: { a: durA, b: durB, diff: durB - durA },
    jerk: { a: Number.isFinite(jerk[0]) ? jerk[0] : null, b: Number.isFinite(jerk[1]) ? jerk[1] : null },
    grasps,
    grasp_counts: { a: ca.length, b: cb.length },
    grip_threshold: found.threshold,
    series: { t, tool_gap_m: gap },
    unknown,
    unknown_reasons: reasons,
    ...(arms.length >= 2 ? { chains } : {}),
  };
}
