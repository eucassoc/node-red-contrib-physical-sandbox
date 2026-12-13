// The comparison of two motions of one robot (PS.com app/src/compare.js, copied to src/pscom/compare.js), checked against the numbers
// psbx's `compare` gave for the same motions (fixtures/compare-conformance.json, written by psbx's
// tools/make_compare_conformance.py). The page and the `psbx compare` command must agree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chainsOf, compareMotions, linkTip, toolLinkOf, toolTip } from '../../src/pscom/compare.js';

const CONFORMANCE = JSON.parse(readFileSync(new URL('../fixtures/compare-conformance.json', import.meta.url), 'utf8'));
const { bundle, cases } = CONFORMANCE;

/** Numbers within rel 1e-6 or abs 1e-8; everything else, and the order of the keys, exactly. */
function assertMatches(actual, expected, path = 'result') {
  if (typeof expected === 'number') {
    assert.equal(typeof actual, 'number', `${path} is a number`);
    const gap = Math.abs(actual - expected);
    assert.ok(gap <= 1e-8 || gap <= 1e-6 * Math.abs(expected), `${path}: ${actual} is not ${expected}`);
    return;
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `${path} is a list`);
    assert.equal(actual.length, expected.length, `${path} length`);
    expected.forEach((item, i) => assertMatches(actual[i], item, `${path}[${i}]`));
    return;
  }
  if (expected && typeof expected === 'object') {
    assert.ok(actual && typeof actual === 'object' && !Array.isArray(actual), `${path} is an object`);
    assert.deepEqual(Object.keys(actual), Object.keys(expected), `${path} keys`);
    for (const key of Object.keys(expected)) assertMatches(actual[key], expected[key], `${path}.${key}`);
    return;
  }
  assert.equal(actual, expected, path);
}

/** The joint values of a motion at time `t` (linear between samples, the ends held). */
function jointsAt(motion, t) {
  const times = motion.t;
  let i = times.findIndex((s) => s >= t);
  if (i < 0) i = times.length - 1;
  const from = Math.max(i - 1, 0);
  const share = i === from || times[i] === times[from] ? 1 : Math.min(Math.max((t - times[from]) / (times[i] - times[from]), 0), 1);
  return Object.fromEntries(Object.entries(motion.joints).map(([name, v]) => [name, v[from] + (v[i] - v[from]) * share]));
}

const optionsOf = (c) => ({
  bundle, a: c.a, b: c.b, placed: c.placed, labels: { a: 'a', b: 'b' },
  ...(c.options.step_s !== undefined ? { stepS: c.options.step_s } : {}),
  ...(c.options.grip_threshold !== undefined ? { gripThreshold: c.options.grip_threshold } : {}),
});

test('the conformance file is the one this test reads', () => {
  assert.equal(CONFORMANCE.format, 'physical-sandbox.compare-conformance/1');
  assert.ok(cases.length >= 7);
});

for (const c of cases) {
  test(`psbx's numbers: ${c.name}: the tool link and where it is`, () => {
    assert.equal(toolLinkOf(bundle), c.tool.link);
    c.tool.at_s.forEach((s, i) => {
      const tip = toolTip(bundle, jointsAt(c.a, s), c.placed);
      assert.equal(tip.length, 3);
      tip.forEach((v, axis) => assert.ok(Math.abs(v - c.tool.position[i][axis]) <= 1e-6, `tip ${i} axis ${axis}: ${v} is not ${c.tool.position[i][axis]}`));
    });
  });

  test(`psbx's numbers: ${c.name}: the comparison`, () => {
    assertMatches(compareMotions(optionsOf(c)), c.expect);
  });
}

// The two-arm robot of the same file: each arm's own gap (expect.chains) beside the single tool's
const TWO = CONFORMANCE.two_arm;

test('the conformance file has a two-arm robot, and its one-arm cases have no per-arm figures', () => {
  assert.equal(TWO.robot, 'tests/fixtures/arm2x');
  assert.ok(TWO.cases.length >= 3);
  assert.deepEqual(chainsOf(TWO.bundle), [{ name: 'left_arm', tipLink: 'left_tip_link' }, { name: 'right_arm', tipLink: 'right_tip_link' }]);
  for (const c of cases) assert.equal('chains' in c.expect, false, c.name);
  assert.deepEqual(chainsOf(bundle), []);
});

for (const c of TWO.cases) {
  test(`psbx's numbers, two arms: ${c.name}: the tool link, and where it and each arm's tip are`, () => {
    assert.equal(toolLinkOf(TWO.bundle), c.tool.link);
    const near = (got, want, what) => got.forEach((v, axis) => assert.ok(Math.abs(v - want[axis]) <= 1e-6, `${what} axis ${axis}: ${v} is not ${want[axis]}`));
    c.tool.at_s.forEach((s, i) => near(toolTip(TWO.bundle, jointsAt(c.a, s), c.placed), c.tool.position[i], `tool ${i}`));
    for (const [name, tips] of Object.entries(c.tips)) {
      tips.at_s.forEach((s, i) => near(linkTip(TWO.bundle, tips.link, jointsAt(c.a, s), c.placed), tips.position[i], `${name} ${i}`));
    }
  });

  test(`psbx's numbers, two arms: ${c.name}: the comparison, with each arm's gap`, () => {
    const result = compareMotions({ ...optionsOf(c), bundle: TWO.bundle });
    assert.deepEqual(Object.keys(result).at(-1), 'chains');
    assertMatches(result, c.expect);
  });
}

test('per-arm figures need two chains or more, each with a name of its own and a tip link the robot has', () => {
  const c = TWO.cases[0];
  const withChains = (chains) => compareMotions({ ...optionsOf(c), bundle: { ...TWO.bundle, chains } });
  const [left, right] = TWO.bundle.chains;
  assert.equal('chains' in withChains([left]), false, 'one chain');
  assert.equal('chains' in withChains(undefined), false, 'no chains');
  assert.equal('chains' in withChains([left, { ...right, tipLink: 'nobody_link' }]), false, 'a tip link that is no link');
  assert.equal('chains' in withChains([left, { ...right, name: 'left_arm' }, { tipLink: 'right_tip_link' }, 'right']), false, 'a name twice, none, not a chain');
  // in the bundle's order, whatever else the chain says
  assert.deepEqual(Object.keys(withChains([{ name: 'right_arm', tipLink: 'right_tip_link' }, left]).chains), ['right_arm', 'left_arm']);
  // every other figure is the same with and without them
  const { chains, ...rest } = withChains([left, right]);
  assert.deepEqual(rest, withChains([]));
  assert.deepEqual(Object.keys(chains.left_arm), ['tip_link', 'max', 'mean', 'at_s', 'tool_gap_m']);
  // the root link can be a tip (it does not move), a link off the tree cannot
  assert.deepEqual(linkTip(TWO.bundle, TWO.bundle.rootLink, {}, { x: 1, y: 2, yaw: 0.5 }), [1, 2, 0]);
  assert.throws(() => linkTip(TWO.bundle, 'nobody_link', {}), /nobody_link/);
});

// A two-link arm on the x axis: `swing` turns about +z at the base, `reach` slides along x.
const joint = (name, type, parent, child, xyz, axis = [0, 0, 1], limits = [-1, 1]) => (
  { name, type, parent, child, origin: { xyz, rpy: [0, 0, 0] }, axis, lower: limits[0], upper: limits[1] });
const SMALL = {
  rootLink: 'base',
  links: { base: {}, arm: {}, slide: {}, stub: {} },
  joints: [
    joint('swing', 'revolute', 'base', 'arm', [0, 0, 0.5]),
    joint('reach', 'prismatic', 'arm', 'slide', [1, 0, 0], [1, 0, 0]),
    joint('stub_joint', 'fixed', 'base', 'stub', [0, 0, 0]),
  ],
};
const motion = (swing, reach = swing.map(() => 0)) => ({ t: swing.map((_, i) => i * 0.5), joints: { swing, reach } });

test('a bundle without a gripper_frame_joint: the tool is the deepest link', () => {
  assert.equal(toolLinkOf(SMALL), 'slide');
});

test('links as deep as each other: the one that comes last in the tree', () => {
  const forked = { ...SMALL, links: { ...SMALL.links, other: {} }, joints: [...SMALL.joints, joint('fork', 'fixed', 'arm', 'other', [0, 1, 0])] };
  assert.equal(toolLinkOf(forked), 'other');
  const stubLast = { rootLink: 'base', links: { base: {}, arm: {}, stub: {} }, joints: [SMALL.joints[2], SMALL.joints[0]] };
  assert.equal(toolLinkOf(stubLast), 'arm');
});

test('the tool tip: a turn about the axis, a slide along it, a joint not given is 0, then the placement', () => {
  const near = (tip, want) => tip.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-12, `${tip} is not ${want}`));
  near(toolTip(SMALL, {}), [1, 0, 0.5]);
  near(toolTip(SMALL, { swing: Math.PI / 2, reach: 0.25 }), [0, 1.25, 0.5]);
  near(toolTip(SMALL, { reach: 0.25 }, { x: 2, y: 3, yaw: Math.PI }), [0.75, 3, 0.5]);
});

test('the same motion twice: every gap is zero', () => {
  const a = motion([0, 0.4, 0.8, 0.2, -0.3], [0, 0.1, 0.2, 0.1, 0]);
  const result = compareMotions({ bundle: SMALL, a, b: JSON.parse(JSON.stringify(a)) });
  assert.deepEqual(result.tool_deviation_m, { max: 0, mean: 0, at_s: 0 });
  assert.equal(result.shape_deviation_m, 0);
  assert.deepEqual(result.joints, { swing: { mean_rad: 0, max_rad: 0, at_s: 0 }, reach: { mean_rad: 0, max_rad: 0, at_s: 0 } });
  assert.deepEqual(result.duration_s, { a: 2, b: 2, diff: 0 });
  assert.equal(result.jerk.a, result.jerk.b);
  assert.ok(result.series.tool_gap_m.every((v) => v === 0));
  assert.deepEqual(result.labels, { a: '', b: '' });
  assert.equal(result.step_s, 1 / 30);
});

test('a robot with no gripper joint: no grasps, and the reason is said', () => {
  const result = compareMotions({ bundle: SMALL, a: motion([0, 1]), b: motion([0, 0.5]) });
  assert.deepEqual(result.grasps, []);
  assert.deepEqual(result.grasp_counts, { a: 0, b: 0 });
  assert.equal(result.grip_threshold, null);
  assert.deepEqual(result.unknown, ['clearance', 'reach', 'world', 'grasps']);
  assert.equal(result.unknown_reasons.grasps, 'グリッパーの関節（gripper）がありません');
  // half a second at 30 a second: the largest gap is at the end, half a radian
  assert.ok(Math.abs(result.joints.swing.max_rad - 0.5) < 1e-12);
  assert.ok(Math.abs(result.joints.swing.at_s - 0.5) < 1e-12);
});

test('motions of different joints are refused', () => {
  const other = { t: [0, 0.5], joints: { swing: [0, 1], wrist: [0, 0] } };
  assert.throws(() => compareMotions({ bundle: SMALL, a: motion([0, 1]), b: other }), (error) => error instanceof Error && error.code === 'different-joints');
});

test('a step that is not positive, and motions too long for the path shape, are refused', () => {
  const [a, b] = [motion([0, 1]), motion([0, 0.5])];
  for (const stepS of [0, -1, NaN]) assert.throws(() => compareMotions({ bundle: SMALL, a, b, stepS }), (error) => error.code === 'bad-step');
  const long = { t: [0, 3600], joints: { swing: [0, 1], reach: [0, 0] } };
  assert.throws(() => compareMotions({ bundle: SMALL, a: long, b: long, stepS: 0.01 }), (error) => error.code === 'too-long');
});

test('what is given is not changed', () => {
  const c = cases[1];
  const given = optionsOf(c);
  const frozen = JSON.stringify(given);
  compareMotions(given);
  toolTip(bundle, jointsAt(c.a, 1), c.placed);
  assert.equal(JSON.stringify(given), frozen);
});
