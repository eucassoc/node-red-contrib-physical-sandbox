// What 「比べる」 works out before anything is drawn (src/pane/compare-rules.ts): the motion of a robot
// of a record, which robot of two records is compared, its joints at a time, the files written.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARM_COLOURS, armsOf, DEFAULT_COLOURS, PALETTE, candidates, chartPath, chooseCandidate, csvRows, csvText, durationOf, isColour,
  isRecord, jointsAt, labelOfSource, motionOf, placedOf, poseOfDevice, shownNumber, standingOf,
} from '../../src/pane/compare-rules.js';
import { compareMotions } from '../../src/pscom/compare.js';
import { armBundle } from '../pscom/helpers/robot-bundle.js';
import { readFileSync } from 'node:fs';

/** The two-arm robot of the conformance file (psbx's tests/fixtures/arm2x), and a comparison of it. */
const TWO = JSON.parse(readFileSync(new URL('../fixtures/compare-conformance.json', import.meta.url), 'utf8')).two_arm;
const twoArms = () => { const c = TWO.cases[1]; return compareMotions({ bundle: TWO.bundle, a: c.a, b: c.b, placed: c.placed }) as Record<string, any>; };

const device = (id: string, product = 'physical-sandbox/arm:1', extra: Record<string, unknown> = {}) => ({ id, product, parent: 'site', ...extra });
const trace = (deviceId: string, samples: unknown[]) => ({ deviceId, samples });
const record = (devices: unknown[], traces: unknown[], names?: Record<string, string>) => ({
  schemaVersion: 3, equipment: { site: { id: 'local' }, devices }, ...(names ? { names } : {}), traces, routes: [],
});
const swing = (id: string, values: number[], step = 1) => trace(id, values.map((v, i) => ({ t: i * step, joints: { shoulder: v } })));

test('a record is one of schema version 3 with its devices and traces; anything else is not', () => {
  assert.equal(isRecord(record([], [])), true);
  assert.equal(isRecord({ ...record([], []), schemaVersion: 2 }), false);
  assert.equal(isRecord({ schemaVersion: 3 }), false);
  assert.equal(isRecord({ schemaVersion: 3, equipment: { devices: {} }, traces: [] }), false);
  assert.equal(isRecord(null), false);
  assert.equal(isRecord([]), false);
  assert.equal(isRecord('record'), false);
});

test('the motion of a device: its times from its first sample, and every joint named in any sample', () => {
  const r = record([device('arm-1')], [trace('arm-1', [
    { t: 2, joints: { shoulder: 0.1 } },
    { t: 3, joints: { shoulder: 0.2, gripper: 0.04 } },
    { t: 5, joints: { gripper: 0.01 } },
  ])]);
  assert.deepEqual(motionOf(r, 'arm-1'), {
    t: [0, 1, 3],
    // held from the last sample that named it; before it was first named, its first value
    joints: { shoulder: [0.1, 0.2, 0.2], gripper: [0.04, 0.04, 0.01] },
  });
});

test('samples with no joints or no time are left out, and of two at one time the first is kept; values that are not numbers are not taken', () => {
  const r = record([device('arm-1')], [trace('arm-1', [
    { t: 0, position: [1, 2, 0] },
    { t: 1, joints: { shoulder: 0.1, elbow: 'far' } },
    { joints: { shoulder: 9 } },
    { t: 1, joints: { shoulder: 0.5 } },
    { t: 2, joints: { shoulder: 0.3 } },
  ])]);
  assert.deepEqual(motionOf(r, 'arm-1'), { t: [0, 1], joints: { shoulder: [0.1, 0.3] } });
});

test('a device with no joint samples has no motion: a thing, a robot that only drives, one with no trace', () => {
  const r = record([device('arm-1'), device('cart'), { id: 'box', type: 'item' }], [
    trace('cart', [{ t: 0, position: [0, 0, 0], yaw: 0 }, { t: 1, position: [1, 0, 0], yaw: 0 }]),
    trace('box', [{ t: 0, position: [0, 0, 0] }]),
  ]);
  assert.equal(motionOf(r, 'arm-1'), null);
  assert.equal(motionOf(r, 'cart'), null);
  assert.equal(motionOf(r, 'box'), null);
  assert.equal(motionOf(r, 'nobody'), null);
});

test('the traces of one device are read together, in the order of their times', () => {
  const r = record([device('arm-1')], [swing('arm-1', [0, 1]), trace('arm-1', [{ t: 0.5, joints: { shoulder: 0.5 } }])]);
  assert.deepEqual(motionOf(r, 'arm-1'), { t: [0, 0.5, 1], joints: { shoulder: [0, 0.5, 1] } });
});

test('the joints at a time: linear between samples, the first and the last held', () => {
  const motion = { t: [0, 2, 4], joints: { shoulder: [0, 1, 0], gripper: [0.04, 0.04, 0] } };
  assert.deepEqual(jointsAt(motion, -1), { shoulder: 0, gripper: 0.04 });
  assert.deepEqual(jointsAt(motion, 0), { shoulder: 0, gripper: 0.04 });
  assert.deepEqual(jointsAt(motion, 1), { shoulder: 0.5, gripper: 0.04 });
  assert.deepEqual(jointsAt(motion, 2), { shoulder: 1, gripper: 0.04 });
  assert.deepEqual(jointsAt(motion, 3), { shoulder: 0.5, gripper: 0.02 });
  assert.deepEqual(jointsAt(motion, 9), { shoulder: 0, gripper: 0 });
  assert.equal(durationOf(motion), 4);
  assert.deepEqual(jointsAt({ t: [0], joints: { shoulder: [0.3] } }, 5), { shoulder: 0.3 });
  assert.equal(durationOf({ t: [0], joints: { shoulder: [0.3] } }), 0);
});

test('the robots to compare: joint traces in both records and the same product, a version apart being the same', () => {
  const a = record([device('arm-1', 'physical-sandbox/arm:1'), device('other', 'physical-sandbox/so101:1'), { id: 'box', type: 'item' }],
    [swing('arm-1', [0, 1]), swing('other', [0, 1]), trace('box', [{ t: 0, position: [0, 0, 0] }])]);
  const b = record([device('arm-9', 'physical-sandbox/arm')], [swing('arm-9', [0, 1])]);
  assert.deepEqual(candidates(a, b), [{ a: 'arm-1', b: 'arm-9', name: 'arm-1', product: 'physical-sandbox/arm:1' }]);
  // no joint trace in B: none
  assert.deepEqual(candidates(a, record([device('arm-9')], [])), []);
  // another product: none
  assert.deepEqual(candidates(record([device('arm-1')], [swing('arm-1', [0, 1])]), record([device('x', 'acme/arm:1')], [swing('x', [0, 1])])), []);
});

test('robots are paired by the same outside name first, then in order (as a record sent with its motion alone)', () => {
  const a = record([device('a1'), device('a2'), device('a3')], [swing('a1', [0, 1]), swing('a2', [0, 1]), swing('a3', [0, 1])], { left: 'a1', right: 'a2' });
  const b = record([device('b1'), device('b2'), device('a3')], [swing('b1', [0, 1]), swing('b2', [0, 1]), swing('a3', [0, 1])], { right: 'b1', left: 'b2' });
  assert.deepEqual(candidates(a, b).map((c) => [c.a, c.b, c.name]), [['a1', 'b2', 'left'], ['a2', 'b1', 'right'], ['a3', 'a3', 'a3']]);
  // no names in common: in order, each of B used once
  const plain = record([device('b1'), device('b2')], [swing('b1', [0, 1]), swing('b2', [0, 1])]);
  assert.deepEqual(candidates(a, plain).map((c) => [c.a, c.b]), [['a1', 'b1'], ['a2', 'b2']]);
});

test('the device standing for a robot of the record: the same id, else the same name, else the first of its product', () => {
  const c = { a: 'arm-1', b: 'arm-9', name: 'left', product: 'physical-sandbox/arm:1' };
  const thing = { id: 'box', type: 'item' };
  assert.equal(standingOf({ devices: [thing, device('x'), device('arm-1')], names: {} }, c), 'arm-1');
  assert.equal(standingOf({ devices: [device('x'), device('y')], names: { left: 'y' } }, c), 'y');
  assert.equal(standingOf({ devices: [device('other', 'acme/arm:1'), device('x', 'physical-sandbox/arm:2')], names: {} }, c), 'x');
  assert.equal(standingOf({ devices: [device('arm-1', 'acme/arm:1')], names: {} }, c), null, 'the same id on another product is another robot');
  assert.equal(standingOf({ devices: [thing], names: {} }, c), null);
  assert.equal(standingOf(null, c), null);
});

test('the picked robot is compared when it is a candidate; else the first, said when there are several', () => {
  const cands = [
    { a: 'a1', b: 'b1', name: 'left', product: 'p' },
    { a: 'a2', b: 'b2', name: 'right', product: 'p' },
  ];
  assert.deepEqual(chooseCandidate(cands, ['s1', 's2'], 's2'), { candidate: cands[1], said: false });
  assert.deepEqual(chooseCandidate(cands, ['s1', 's2'], null), { candidate: cands[0], said: true });
  assert.deepEqual(chooseCandidate(cands, ['s1', 's2'], 'elsewhere'), { candidate: cands[0], said: true });
  assert.deepEqual(chooseCandidate(cands, [null, null], null), { candidate: cands[0], said: true });
  assert.deepEqual(chooseCandidate([cands[0]], ['s1'], null), { candidate: cands[0], said: false });
  assert.equal(chooseCandidate([], [], null), null);
});

test('where a robot of the record was put: its pose, zeros where it says none; and what the comparison is placed by', () => {
  const r = record([device('arm-1', 'p', { pose: { xyz: [1, 2, 0.5], rpy: [0, 0, 0.7] } }), device('bare')], []);
  assert.deepEqual(poseOfDevice(r, 'arm-1'), { xyz: [1, 2, 0.5], rpy: [0, 0, 0.7] });
  assert.deepEqual(poseOfDevice(r, 'bare'), { xyz: [0, 0, 0], rpy: [0, 0, 0] });
  assert.deepEqual(poseOfDevice(r, 'nobody'), { xyz: [0, 0, 0], rpy: [0, 0, 0] });
  assert.deepEqual(placedOf({ xyz: [1, 2, 0.5], rpy: [0, 0, 0.7] }), { x: 1, y: 2, yaw: 0.7 });
});

test('a record is called by its file, or by its PS.com name and version', () => {
  assert.equal(labelOfSource({ file: 'walk.record.json' }), 'walk.record.json');
  assert.equal(labelOfSource({ ref: 'ada/walk', version: '3', own: true }), 'ada/walk:3');
  assert.equal(labelOfSource({ ref: 'ada/walk' }), 'ada/walk');
  assert.equal(labelOfSource(null), '');
});

test('the palette: eight colours, A orange and B blue to begin with', () => {
  assert.equal(PALETTE.length, 8);
  assert.equal(new Set(PALETTE).size, 8);
  for (const colour of PALETTE) assert.equal(isColour(colour), true, colour);
  assert.deepEqual(DEFAULT_COLOURS, { a: '#ff8a3d', b: '#3d8bff' });
  assert.ok(PALETTE.includes(DEFAULT_COLOURS.a) && PALETTE.includes(DEFAULT_COLOURS.b));
  assert.equal(isColour('#12ab9F'), true);
  assert.equal(isColour('red'), false);
  assert.equal(isColour('#fff'), false);
  assert.equal(isColour(null), false);
});

test('a number is shown to three significant digits, and one that is not known as a dash', () => {
  assert.equal(shownNumber(0.0123456), '0.0123');
  assert.equal(shownNumber(12.3456), '12.3');
  assert.equal(shownNumber(1234.5), '1230');
  assert.equal(shownNumber(0), '0');
  assert.equal(shownNumber(9.9), '9.9');
  assert.equal(shownNumber(0.00000123), '0.00000123');
  assert.equal(shownNumber(null), '—');
  assert.equal(shownNumber(NaN), '—');
});

test('the chart is one line through the gaps over the time, as wide and as high as its box; a time has its place across', () => {
  const series = { t: [0, 1, 2], tool_gap_m: [0, 0.2, 0.1] };
  assert.equal(chartPath(series, 100, 40), 'M0,40 L50,0 L100,20');
  // nothing to draw a line through
  assert.equal(chartPath({ t: [0], tool_gap_m: [0.1] }, 100, 40), '');
  // no gap anywhere: along the foot
  assert.equal(chartPath({ t: [0, 1], tool_gap_m: [0, 0] }, 100, 40), 'M0,40 L100,40');
});

/** The comparison of two swings of the test arm, with one grasp each. */
function compared() {
  const a = { t: [0, 1, 2, 3], joints: { shoulder: [0, 0.4, 0.8, 0.8], gripper: [0.04, 0.04, 0, 0] } };
  const b = { t: [0, 1, 2, 3, 4], joints: { shoulder: [0, 0.2, 0.6, 1, 1], gripper: [0.04, 0.04, 0.04, 0, 0] } };
  return compareMotions({ bundle: armBundle(), a, b, placed: { x: 0, y: 0, yaw: 0 }, stepS: 0.5, labels: { a: 'a.json', b: 'b.json' } });
}

test('the rows written to compare.csv are the ones psbx writes, without the site\'s', () => {
  const d = compared() as Record<string, any>;
  const rows = csvRows(d);
  assert.deepEqual(rows.map((r) => r.item), [
    'step', 'tool_deviation.max', 'tool_deviation.mean', 'shape_deviation',
    'joints.shoulder.max', 'joints.shoulder.mean', 'joints.gripper.max', 'joints.gripper.mean',
    'duration.a', 'duration.b', 'duration.diff', 'jerk.a', 'jerk.b', 'grip_threshold',
    'grasp_count.a', 'grasp_count.b', 'grasps.0.tool_gap', 'grasps.0.b_s',
    'unknown.clearance', 'unknown.reach', 'unknown.world',
  ]);
  const row = (item: string) => rows.find((r) => r.item === item)!;
  assert.deepEqual(row('step'), { item: 'step', value: 0.5, unit: 's', at_s: null, note: '' });
  assert.deepEqual(row('tool_deviation.max'), { item: 'tool_deviation.max', value: d.tool_deviation_m.max, unit: 'm', at_s: d.tool_deviation_m.at_s, note: '' });
  assert.deepEqual(row('joints.shoulder.max'), { item: 'joints.shoulder.max', value: d.joints.shoulder.max_rad, unit: 'rad', at_s: d.joints.shoulder.at_s, note: '' });
  assert.deepEqual(row('duration.diff'), { item: 'duration.diff', value: 1, unit: 's', at_s: null, note: '' });
  assert.equal(row('jerk.a').unit, 'm/s^3');
  assert.equal(row('grip_threshold').unit, 'rad');
  assert.ok(row('grip_threshold').note);
  assert.deepEqual(row('grasp_count.a'), { item: 'grasp_count.a', value: 1, unit: 'count', at_s: null, note: '' });
  assert.deepEqual(row('grasps.0.tool_gap'), { item: 'grasps.0.tool_gap', value: d.grasps[0].tool_gap_m, unit: 'm', at_s: d.grasps[0].a_s, note: '' });
  assert.deepEqual(row('grasps.0.b_s'), { item: 'grasps.0.b_s', value: d.grasps[0].b_s, unit: 's', at_s: null, note: '' });
  assert.deepEqual(row('unknown.reach'), { item: 'unknown.reach', value: null, unit: '', at_s: null, note: d.unknown_reasons.reach });
});

test('with no grasp found the counts carry the reason, no threshold row is written when there is none, and grasps is not known', () => {
  const still = { t: [0, 1, 2, 3], joints: { shoulder: [0, 0.4, 0.8, 0.8] } };
  const d = compareMotions({ bundle: armBundle(), a: still, b: still, stepS: 0.5 });
  const rows = csvRows(d);
  assert.equal(rows.some((r) => r.item === 'grip_threshold'), false);
  assert.equal(rows.find((r) => r.item === 'grasp_count.a')!.note, d.unknown_reasons.grasps);
  assert.deepEqual(rows.at(-1), { item: 'unknown.grasps', value: null, unit: '', at_s: null, note: d.unknown_reasons.grasps });
});

test('compare.csv: the heading, one line per row, empty where there is no value, quoted where a field needs it', () => {
  const text = csvText([
    { item: 'step', value: 0.5, unit: 's', at_s: null, note: '' },
    { item: 'tool_deviation.max', value: 0.0125, unit: 'm', at_s: 1.5, note: '' },
    { item: 'jerk.a', value: null, unit: 'm/s^3', at_s: null, note: '' },
    { item: 'jerk.b', value: NaN, unit: 'm/s^3', at_s: null, note: '' },
    { item: 'unknown.grasps', value: null, unit: '', at_s: null, note: 'none, at "0.02"' },
  ]);
  assert.equal(text, [
    'item,value,unit,at_s,note',
    'step,0.5,s,,',
    'tool_deviation.max,0.0125,m,1.5,',
    'jerk.a,,m/s^3,,',
    'jerk.b,,m/s^3,,',
    'unknown.grasps,,,,"none, at ""0.02"""',
    '',
  ].join('\r\n'));
});

// ---- a robot with two or more arms: each arm's own tool-tip gap (2026-12-13) ----

test('the arms of a comparison: each chain with its gap, in the bundle\'s order; none for a robot with one tool', () => {
  const d = twoArms();
  assert.deepEqual(armsOf(d).map((a) => a.name), ['left_arm', 'right_arm']);
  assert.deepEqual(armsOf(d)[1], { name: 'right_arm', ...d.chains.right_arm });
  assert.deepEqual(armsOf(compared()), []);
  assert.deepEqual(armsOf({}), []);
});

test('the lines of the arms are drawn on one scale, in colours that are not the two robots\'', () => {
  const series = { t: [0, 1, 2], tool_gap_m: [0, 0.1, 0.05] };
  // against a top of 0.2 the same line is half as high
  assert.equal(chartPath(series, 100, 40), 'M0,40 L50,0 L100,20');
  assert.equal(chartPath(series, 100, 40, 0.2), 'M0,40 L50,20 L100,30');
  assert.ok(ARM_COLOURS.length >= 2 && new Set(ARM_COLOURS).size === ARM_COLOURS.length);
  for (const colour of ARM_COLOURS) {
    assert.equal(isColour(colour), true);
    assert.equal((PALETTE as readonly string[]).includes(colour), false, `${colour} is one a robot can have`);
  }
});

test('compare.csv of a two-arm robot: every row as before, then each arm\'s largest gap (with its time and its tip link) and mean', () => {
  const d = twoArms();
  const { chains, ...single } = d;
  const rows = csvRows(d);
  const before = csvRows(single);
  assert.deepEqual(rows.slice(0, before.length), before);
  assert.deepEqual(rows.slice(before.length), [
    { item: 'chains.left_arm.tool_deviation.max', value: chains.left_arm.max, unit: 'm', at_s: chains.left_arm.at_s, note: 'left_tip_link' },
    { item: 'chains.left_arm.tool_deviation.mean', value: chains.left_arm.mean, unit: 'm', at_s: null, note: '' },
    { item: 'chains.right_arm.tool_deviation.max', value: chains.right_arm.max, unit: 'm', at_s: chains.right_arm.at_s, note: 'right_tip_link' },
    { item: 'chains.right_arm.tool_deviation.mean', value: chains.right_arm.mean, unit: 'm', at_s: null, note: '' },
  ]);
  assert.equal(before.at(-1)!.item.startsWith('unknown.'), true);
});
