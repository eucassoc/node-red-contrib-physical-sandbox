// What is sent to the stage when a record is chosen (app/src/record-send.js): its position (the
// placement), its motion, or both. With the motion alone, what stands stays where it stands and
// moves as the record's robots did, each from where it was put.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sendPlan, sendSteps } from '../../src/pscom/record-send.js';

const r3 = (v) => Math.round(v * 1000) / 1000 + 0;
const arm = (id, xyz, yaw = 0, product = 'physical-sandbox/so101:1') => ({ id, product, pose: { xyz, rpy: [0, 0, yaw] } });
const RECORD = {
  schemaVersion: 3,
  floor: { source: 'corners', corners: [] },
  equipment: { site: { id: 'local' }, devices: [arm('so101-1', [0, 0, 0]), arm('scout-1', [1, 0, 0], 0, 'physical-sandbox/scout:1')] },
  names: { left: 'so101-1', 'scout-1': 'scout-1' },
  routes: [{ routeId: 'r-scout-1', deviceId: 'scout-1', waypoints: [{ order: 0, t: 0, position: [2, 0, 0] }, { order: 1, t: 1, position: [2, 1, 0] }] }],
  traces: [
    { deviceId: 'so101-1', samples: [{ t: 0, joints: { shoulder: 0 } }, { t: 1, joints: { shoulder: 0.5 } }] },
    { deviceId: 'scout-1', samples: [{ t: 0, position: [1, 0, 0], yaw: 0 }, { t: 1, position: [2, 0, 0], yaw: 0 }, { t: 2, position: [2, 1, 0.1], yaw: Math.PI / 2 }] },
  ],
};
const frozen = JSON.stringify(RECORD);

test('position and motion: the record as it is, standing in place of what stands', () => {
  const plan = sendPlan(RECORD, [arm('so101-9', [5, 5, 0.74])], { position: true, motion: true });
  assert.equal(plan.stand, true);
  assert.deepEqual(plan.record, RECORD);
  assert.deepEqual([plan.matched, plan.unmatched], [[], []]);
});

test('position alone: the record stands, and nothing moves', () => {
  const plan = sendPlan(RECORD, [], { position: true, motion: false });
  assert.equal(plan.stand, true);
  assert.deepEqual([plan.record.routes, plan.record.traces], [[], []]);
  assert.deepEqual(plan.record.equipment, RECORD.equipment);
});

test('neither: nothing is sent', () => {
  assert.deepEqual(sendPlan(RECORD, [arm('so101-9', [5, 5, 0])], { position: false, motion: false }), { stand: false, record: null, matched: [], unmatched: [] });
});

test('motion alone: an arm put on a table top keeps its place and takes the record\'s joints', () => {
  const placed = [{ ...arm('so101-9', [5, 5, 0.74], 1), name: 'so101-9' }];
  const plan = sendPlan(RECORD, placed, { position: false, motion: true });
  assert.equal(plan.stand, false);
  // What stands is the equipment; the record's own places are not in it
  assert.deepEqual(plan.record.equipment.devices.map((d) => [d.id, d.pose.xyz]), [['so101-9', [5, 5, 0.74]]]);
  assert.deepEqual(plan.record.names, { 'so101-9': 'so101-9' });
  assert.deepEqual(plan.record.traces, [{ deviceId: 'so101-9', samples: RECORD.traces[0].samples }]);
  assert.deepEqual(plan.matched, [{ from: 'left', to: 'so101-9' }]);
  // The scout of the record has no robot here to move
  assert.deepEqual(plan.unmatched, ['scout-1']);
  assert.deepEqual(plan.record.routes, []);
});

test('motion alone: a robot that drives sets out from where it was put, facing as it was put', () => {
  // Put at (10, 0) at 0.5 m up, turned a quarter to the left: the record's path turns with it
  const placed = [{ ...arm('scout-7', [10, 0, 0.5], Math.PI / 2, 'physical-sandbox/scout:1'), name: 'car' }];
  const plan = sendPlan(RECORD, placed, { position: false, motion: true });
  const [trace] = plan.record.traces;
  assert.equal(trace.deviceId, 'scout-7');
  assert.deepEqual(trace.samples.map((s) => [s.t, s.position.map(r3), r3(s.yaw)]), [
    [0, [10, 0, 0.5], r3(Math.PI / 2)],
    [1, [10, 1, 0.5], r3(Math.PI / 2)],
    [2, [9, 1, 0.6], r3(Math.PI)],
  ]);
  // Its route too, from its recorded place (1, 0) facing +X
  assert.deepEqual(plan.record.routes.map((r) => [r.deviceId, r.waypoints.map((w) => w.position.map(r3))]), [['scout-7', [[10, 1, 0.5], [9, 1, 0.5]]]]);
  assert.deepEqual(plan.matched, [{ from: 'scout-1', to: 'car' }]);
  assert.deepEqual(plan.unmatched, ['left']);
});

test('the partner is of the same product: the same name first, then the ones put first; another version is the same product', () => {
  const placed = [
    { ...arm('so101-2', [1, 1, 0], 0, 'physical-sandbox/so101:2'), name: 'right' },
    { ...arm('so101-3', [2, 2, 0], 0, 'physical-sandbox/so101'), name: 'left' },
    { ...arm('ur5-1', [3, 3, 0], 0, 'physical-sandbox/ur5:1'), name: 'scout-1' },
  ];
  const plan = sendPlan(RECORD, placed, { position: false, motion: true });
  assert.deepEqual(plan.matched, [{ from: 'left', to: 'left' }], 'the same name, not the first put');
  assert.deepEqual(plan.unmatched, ['scout-1'], 'a name alone is not enough: another product has other joints');
  const two = { ...RECORD, equipment: { ...RECORD.equipment, devices: [arm('a', [0, 0, 0]), arm('b', [1, 0, 0])] }, names: { a: 'a', b: 'b' },
    routes: [], traces: [{ deviceId: 'a', samples: [{ t: 0, joints: { j: 1 } }] }, { deviceId: 'b', samples: [{ t: 0, joints: { j: 2 } }] }] };
  const order = sendPlan(two, placed, { position: false, motion: true });
  assert.deepEqual(order.matched, [{ from: 'a', to: 'right' }, { from: 'b', to: 'left' }], 'in the order they were put');
});

test('the record given is never changed', () => {
  sendPlan(RECORD, [{ ...arm('scout-7', [10, 0, 0.5], 1, 'physical-sandbox/scout:1'), name: 'car' }], { position: false, motion: true });
  assert.equal(JSON.stringify(RECORD), frozen);
});

test('motion alone, keeping the ones with no partner (a node that sends on): their motion goes as the record has it', () => {
  const placed = [{ ...arm('so101-9', [5, 5, 0.74], 1), name: 'desk' }];
  const plan = sendPlan(RECORD, placed, { position: false, motion: true, keepUnmatched: true });
  assert.deepEqual(plan.unmatched, ['scout-1']);
  assert.deepEqual(plan.record.equipment.devices.map((d) => d.id), ['so101-9', 'scout-1']);
  assert.deepEqual(plan.record.names, { desk: 'so101-9', 'scout-1': 'scout-1' });
  assert.deepEqual(plan.record.traces.map((t) => t.deviceId), ['so101-9', 'scout-1']);
  assert.deepEqual(plan.record.traces[1], RECORD.traces[1], 'as recorded');
  assert.deepEqual(plan.record.routes, RECORD.routes);
  // With nothing standing, the whole record goes as it is
  const empty = sendPlan(RECORD, [], { position: false, motion: true, keepUnmatched: true });
  assert.deepEqual([empty.record.traces, empty.record.routes, empty.record.names], [RECORD.traces, RECORD.routes, RECORD.names]);
});

test('motion alone: a motion whose first sample says no place sets out from where the record put the robot', () => {
  // joints first, a place later: the place is 0.1 m from where the robot stood in the record
  const record = {
    ...RECORD,
    routes: [],
    traces: [{ deviceId: 'so101-1', samples: [{ t: 0, joints: { shoulder: 0 } }, { t: 1, joints: { shoulder: 0.5 }, position: [0.1, 0, 0] }] }],
  };
  const same = sendPlan(record, [arm('so101-1', [0, 0, 0])], { position: false, motion: true });
  assert.deepEqual(same.record.traces[0].samples[1].position, [0.1, 0, 0], 'put where the record had it: the motion as recorded');
  const moved = sendPlan(record, [arm('so101-1', [2, 3, 0.74], Math.PI / 2)], { position: false, motion: true });
  assert.deepEqual(moved.record.traces[0].samples[1].position.map(r3), [2, 3.1, 0.74]);
});

test('the steps a list takes for the two boxes: whether it stands the record, and what it replays', () => {
  // both: as before the boxes — another record is stood, the one standing is only replayed
  assert.deepEqual(sendSteps({ position: true, motion: true, same: false }), { stand: true, replay: 'record' });
  assert.deepEqual(sendSteps({ position: true, motion: true, same: true }), { stand: false, replay: 'record' });
  // position alone: stood (again, when it is the one standing: back to where the record has it), nothing replayed
  assert.deepEqual(sendSteps({ position: true, motion: false, same: false }), { stand: true, replay: null });
  assert.deepEqual(sendSteps({ position: true, motion: false, same: true }), { stand: true, replay: null });
  // motion alone: nothing is stood, the motion goes to what stands
  assert.deepEqual(sendSteps({ position: false, motion: true, same: false }), { stand: false, replay: 'standing' });
  assert.deepEqual(sendSteps({ position: false, motion: true, same: true }), { stand: false, replay: 'standing' });
  // neither
  assert.deepEqual(sendSteps({ position: false, motion: false, same: false }), { stand: false, replay: null });
});
