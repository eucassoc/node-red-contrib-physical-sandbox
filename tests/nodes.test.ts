// The nodes, run in node-red-node-test-helper: `ps in` takes MQTT messages into the hub, `ps play`
// plays a record out. The helper loads no plugins, so each test gives the nodes a stub hub (or a real
// one, for the stops) through RED.plugins.get('physical-sandbox') (or none, to see what a node does
// without the plugin).
import { test, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import psInNode from '../src/nodes/ps-in.js';
import psPlayNode from '../src/nodes/ps-play.js';
import { PsComClient } from '../src/core/pscom-client.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';
import { createHub } from '../src/plugin/hub.js';
import { messagesToRecord } from '../src/core/stream.js';
import { readSettings } from '../src/plugin/settings.js';
import { FakePsCom } from './helpers/fake-pscom.js';
import { catalogUnderscore } from './helpers/node-catalog.js';

const require = createRequire(import.meta.url);
const helper = require('node-red-node-test-helper');

before(() => helper.init(require.resolve('node-red')));
afterEach(async () => { await helper.unload(); });

type Pushed = { message: any; from: string; opts: any };

/** A hub as the nodes use it: what was pushed, the scene's site, a clock, a PS.com client and its events (`emit` makes one). */
function stubHub(opts: { clock?: ReturnType<typeof fakeClock>; client?: unknown; site?: string } = {}) {
  const pushed: Pushed[] = [];
  const listeners = new Set<(event: any) => void>();
  const handListeners = new Set<(message: any) => void>();
  return {
    pushed,
    listeners,
    handListeners,
    onHand(listener: (message: any) => void) {
      handListeners.add(listener);
      return () => { handListeners.delete(listener); };
    },
    hand(message: any) { for (const listener of handListeners) listener(message); },
    onEvent(listener: (event: any) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    emit(event: any) { for (const listener of listeners) listener(event); },
    clock: opts.clock ?? fakeClock(),
    client: opts.client,
    scene: () => ({ site: opts.site ?? 'local' }),
    push(message: unknown, from: string, o?: unknown) {
      pushed.push({ message, from, opts: o });
      return true;
    },
  };
}

/** The node modules, given a RED whose plugins answer with `hub` (or with nothing). */
function withHub(hub: unknown, lang: 'en-US' | 'ja' = 'ja') {
  return [psInNode, psPlayNode].map((fn) => (red: any) => {
    red._ = catalogUnderscore(lang);
    red.plugins.get = (id: string) => (id === 'physical-sandbox' && hub ? { type: 'physical-sandbox', hub } : undefined);
    return fn(red);
  });
}

const tick = () => new Promise((done) => setImmediate(done));
async function settle(): Promise<void> { for (let i = 0; i < 5; i += 1) await tick(); }

/** Everything the helper node at `id` is sent. */
function collect(id: string): any[] {
  const got: any[] = [];
  helper.getNode(id).on('input', (msg: any) => got.push(msg));
  return got;
}

/** Every status the node has been given, in order. */
function statuses(node: any): any[] {
  const seen: any[] = [];
  const original = node.status.bind(node);
  node.status = (s: any) => { seen.push(s); return original(s); };
  return seen;
}

const inFlow = (extra: Record<string, unknown> = {}) => [
  { id: 'in', type: 'ps in', name: '', site: '', wires: [['out']], ...extra },
  { id: 'out', type: 'helper' },
];

// ---- ps in ----

test('ps in takes a payload object, JSON text or a Buffer as mqtt in gives it, into the hub and on to its output', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), inFlow());
  const out = collect('out');
  const node = helper.getNode('in');
  const payload = { at: 5, joints: { j: 0.5 } };
  node.receive({ topic: 'ps/local/arm/state', payload, qos: 0, retain: false });
  node.receive({ topic: 'ps/local/arm/state', payload: JSON.stringify({ ...payload, at: 6 }), qos: 0, retain: false });
  node.receive({ topic: 'ps/local/arm/event', payload: Buffer.from(JSON.stringify({ at: 7, name: 'grip' })), qos: 0, retain: false });
  await settle();
  assert.deepEqual(hub.pushed.map((p) => [p.message.topic, p.from, p.opts]), [
    ['ps/local/arm/state', 'mqtt', { retained: false, source: 'in' }],
    ['ps/local/arm/state', 'mqtt', { retained: false, source: 'in' }],
    ['ps/local/arm/event', 'mqtt', { retained: false, source: 'in' }],
  ]);
  assert.deepEqual(hub.pushed[0].message.payload, payload);
  assert.equal(hub.pushed[1].message.payload, JSON.stringify({ ...payload, at: 6 }), 'the hub reads the text itself');
  assert.ok(Buffer.isBuffer(hub.pushed[2].message.payload), 'the hub reads the bytes itself');
  assert.deepEqual(out.map((m) => m.topic), ['ps/local/arm/state', 'ps/local/arm/state', 'ps/local/arm/event']);
});

test('ps in gives a payload without at the time it came (the hub\'s clock), on a copy, also on its output', async () => {
  const clock = fakeClock();
  const hub = stubHub({ clock });
  await helper.load(withHub(hub), inFlow());
  const out = collect('out');
  const node = helper.getNode('in');
  const seen = statuses(node);
  const now = clock.now();
  const joints = { shoulder_pan: 0.5 };
  const given = { joints };
  node.receive({ topic: 'ps/local/arm/state', payload: given });
  node.receive({ topic: 'ps/local/arm/state', payload: JSON.stringify({ joints }) });
  node.receive({ topic: 'ps/local/arm/state', payload: Buffer.from(JSON.stringify({ joints })) });
  node.receive({ topic: 'ps/local/arm/state', payload: { at: 5, joints } });
  await settle();
  assert.deepEqual(hub.pushed.map((p) => (p.message as any).payload), [
    { joints, at: now }, { joints, at: now }, { joints, at: now }, { at: 5, joints },
  ]);
  assert.deepEqual(out.map((m) => m.payload), [{ joints, at: now }, { joints, at: now }, { joints, at: now }, { at: 5, joints }]);
  assert.equal(Object.hasOwn(given, 'at'), false, 'the message given is not written on');
  assert.deepEqual(seen.filter((s) => s?.fill), [], 'nothing unreadable');
  // an at that is not a number is still unreadable
  node.receive({ topic: 'ps/local/arm/state', payload: { at: 'soon', joints } });
  await settle();
  assert.equal(hub.pushed.length, 4);
  assert.equal(seen.at(-1)?.text, '読み込めないメッセージ');
});

test('ps in passes a retained message to the hub as retained', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), inFlow());
  helper.getNode('in').receive({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } }, retain: true });
  await settle();
  assert.deepEqual(hub.pushed.map((p) => p.opts), [{ retained: true, source: 'in' }]);
});

test('ps in drops what is not a message without throwing, and says so once with a yellow status', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), inFlow());
  const out = collect('out');
  const node = helper.getNode('in');
  const seen = statuses(node);
  const errors: unknown[] = [];
  node.on('call:error', (call: unknown) => errors.push(call));
  for (const msg of [
    { topic: 'ps/local/arm/state', payload: 42 },
    { topic: 'ps/local/arm/state', payload: 'not json' },
    { topic: 'ps/local/arm/state', payload: Buffer.from([0xff, 0x00]) },
    { topic: 'ps/local/arm/state', payload: { at: 'soon', joints: { j: 1 } } }, // an at that is not a number (none at all is given the time it came)
    { topic: 'sensors/temp', payload: { at: 1 } },
    { topic: 'ps/local/arm/wave', payload: { at: 1 } },
    { payload: { at: 1 } },
    { topic: 'ps/local/arm/state', payload: null },
    { topic: 'ps/local/arm/state', payload: [1, 2] },
  ]) node.receive(msg);
  await settle();
  assert.deepEqual(hub.pushed, []);
  assert.deepEqual(out, []);
  assert.deepEqual(errors, []);
  const yellow = seen.filter((s) => s?.text === '読み込めないメッセージ');
  assert.equal(yellow.length, 1, JSON.stringify(seen));
  assert.equal(yellow[0].fill, 'yellow');
  node.receive({ topic: 'ps/local/arm/state', payload: { at: 2, joints: { j: 1 } } });
  await settle();
  assert.equal(hub.pushed.length, 1, 'a good message still goes after a bad one');
});

test('ps in clears its yellow once a message is read, and says why the pane did not show one', async () => {
  const hub = stubHub();
  const answers: any[] = [
    { ok: true },
    { ok: false, reason: 'other-site', site: 'site', paneSite: 'local' },
    { ok: false, reason: 'nothing', name: 'so101-1' },
    { ok: true, warning: { reason: 'no-device', name: 'so101-1' } },
    { ok: true, warning: { reason: 'overridden', name: 'so101-1' } },
    { ok: true },
  ];
  (hub as any).take = (message: unknown, from: string, opts: unknown) => { hub.pushed.push({ message, from, opts }); return answers.shift(); };
  await helper.load(withHub(hub), inFlow());
  const node = helper.getNode('in');
  const seen = statuses(node);
  const send = async (payload: unknown) => { node.receive({ topic: 'ps/site/so101-1/state', payload }); await settle(); return seen.at(-1); };
  assert.equal((await send(42)).text, '読み込めないメッセージ');
  assert.deepEqual(await send({ at: 1, joints: { j: 1 } }), {}, 'a message read and shown clears the yellow');
  const said = [];
  for (let i = 2; i <= 5; i += 1) said.push(await send({ at: i, joints: { j: 1 } }));
  assert.deepEqual(said.map((s) => [s.fill, s.text]), [
    ['yellow', '現地 site は、ペインの現地（local）と違うため反映せず'],
    ['yellow', '動かす値がないため反映せず（so101-1）'],
    ['yellow', 'ペインに so101-1 がいません'],
    ['yellow', '再生中のため、so101-1 は再生の動きで上書きされます'],
  ]);
  assert.deepEqual(await send({ at: 6, joints: { j: 1 } }), {});
});

test('ps in with a site takes that site\'s messages only', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), inFlow({ site: 'farm' }));
  const out = collect('out');
  const node = helper.getNode('in');
  node.receive({ topic: 'ps/yard/arm/state', payload: { at: 1, joints: { j: 1 } } });
  node.receive({ topic: 'ps/farm/arm/state', payload: { at: 2, joints: { j: 1 } } });
  await settle();
  assert.deepEqual(hub.pushed.map((p) => p.message.topic), ['ps/farm/arm/state']);
  assert.deepEqual(out.map((m) => m.topic), ['ps/farm/arm/state']);
});

test('a ps in sends the hub\'s hit on its second output, and only its own site\'s', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), [
    { id: 'in', type: 'ps in', name: '', site: '', wires: [['out'], ['events']] },
    { id: 'yard', type: 'ps in', name: '', site: 'yard', wires: [['yardOut'], ['yardEvents']] },
    { id: 'out', type: 'helper' },
    { id: 'events', type: 'helper' },
    { id: 'yardOut', type: 'helper' },
    { id: 'yardEvents', type: 'helper' },
  ]);
  const out = collect('out');
  const events = collect('events');
  const yardOut = collect('yardOut');
  const yardEvents = collect('yardEvents');
  const hit = { topic: 'ps/local/a/event', payload: { at: 1000, event: 'hit', with: 'b' } };
  hub.emit(hit);
  await settle();
  assert.notEqual(events[0]?.payload, hit.payload, 'each node sends a copy of the payload');
  assert.deepEqual(events.map((m) => ({ topic: m.topic, payload: m.payload })), [
    { topic: 'ps/local/a/event', payload: { at: 1000, event: 'hit', with: 'b' } },
  ]);
  assert.equal(out.length, 0, 'not on the first output');
  assert.equal(yardEvents.length, 0, 'another site\'s ps in does not send it');
  assert.equal(yardOut.length, 0);
  // the first output still passes messages on as before
  helper.getNode('in').receive({ topic: 'ps/local/a/state', payload: { at: 1, joints: { j: 1 } } });
  await settle();
  assert.deepEqual(out.map((m) => m.topic), ['ps/local/a/state']);
  assert.equal(events.length, 1);
  // a node that is closed stops hearing the hub
  await helper.unload();
  assert.equal(hub.listeners.size, 0);
});

test('a ps in sends what the hand does in a pane on its first output, as MQTT\'s, marked from: pane; only its own site\'s', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), [
    { id: 'in', type: 'ps in', name: '', site: '', wires: [['out'], ['events']] },
    { id: 'yard', type: 'ps in', name: '', site: 'yard', wires: [['yardOut'], ['yardEvents']] },
    { id: 'out', type: 'helper' },
    { id: 'events', type: 'helper' },
    { id: 'yardOut', type: 'helper' },
    { id: 'yardEvents', type: 'helper' },
  ]);
  const out = collect('out');
  const events = collect('events');
  const yardOut = collect('yardOut');
  const state = { topic: 'ps/local/scout-1/state', payload: { at: 1000, type: 'mover', position: [1, 0, 0], yaw: 0.5 } };
  hub.hand(state);
  hub.hand({ topic: 'ps/local/scout-1/event', payload: { at: 1100, event: 'arrived' } });
  await settle();
  assert.deepEqual(out.map((m) => ({ topic: m.topic, payload: m.payload, from: m.from })), [
    { topic: 'ps/local/scout-1/state', payload: { at: 1000, type: 'mover', position: [1, 0, 0], yaw: 0.5 }, from: 'pane' },
    { topic: 'ps/local/scout-1/event', payload: { at: 1100, event: 'arrived' }, from: 'pane' },
  ]);
  assert.notEqual(out[0].payload, state.payload, 'each node sends a copy of the payload');
  assert.equal(events.length, 0, 'not on the second output');
  assert.equal(yardOut.length, 0, 'another site\'s ps in does not send it');
  assert.equal(hub.pushed.length, 0, 'the hub has it already: nothing is pushed back');
  await helper.unload();
  assert.equal(hub.handListeners.size, 0);
});

test('ps in without the plugin says so with a red status, and still passes the message on', async () => {
  await helper.load(withHub(null), inFlow());
  const out = collect('out');
  const node = helper.getNode('in');
  const seen = statuses(node);
  node.receive({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } } });
  await settle();
  assert.deepEqual(out.map((m) => m.topic), ['ps/local/arm/state']);
  assert.deepEqual(seen.at(-1), { fill: 'red', shape: 'ring', text: 'プラグインが読み込まれていません' });
});

test('ps in with a site that is not a site name says so in red and takes nothing', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), inFlow({ site: 'a/b' }));
  const out = collect('out');
  const node = helper.getNode('in');
  const seen = statuses(node);
  node.receive({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } } });
  await settle();
  assert.deepEqual(hub.pushed, []);
  assert.deepEqual(out, []);
  assert.deepEqual(seen.at(-1), { fill: 'red', shape: 'ring', text: '現地の名前が正しくありません' });
});

// ---- ps play ----

/** An arm moving over a second (samples at 0, 0.5 and 1 s) and a box set down at 0.5 s. */
const record = {
  schemaVersion: 3,
  frame: { frameId: 'site', up: '+Y', unit: 'm' },
  equipment: {
    site: { id: 'rec-site' },
    devices: [
      { id: 'arm', product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } },
      { id: 'box', type: 'item', parent: 'site', pose: { xyz: [1, 0, 0], rpy: [0, 0, 0] } },
    ],
  },
  names: { arm: 'arm', box: 'box' },
  traces: [
    { deviceId: 'arm', samples: [{ t: 0, joints: { j: 0 } }, { t: 0.5, joints: { j: 0.5 } }, { t: 1, joints: { j: 1 } }] },
    { deviceId: 'box', samples: [{ t: 0.5, position: [1, 0, 0.2] }] },
  ],
  markers: [],
  routes: [],
};

const playFlow = (extra: Record<string, unknown> = {}) => [
  { id: 'play', type: 'ps play', name: '', source: 'inline', record: JSON.stringify(record), ref: '', loop: false, speed: 1, wires: [['out']], ...extra },
  { id: 'out', type: 'helper' },
];

const START = 1_000_000;

test('ps play plays the record\'s states in time: out on its output and into the hub from the record', async () => {
  const clock = fakeClock(START);
  const hub = stubHub({ clock, site: 'farm' });
  await helper.load(withHub(hub), playFlow());
  const out = collect('out');
  const node = helper.getNode('play');
  const seen = statuses(node);
  node.receive({ payload: 'start' });
  await settle();
  assert.deepEqual(out.map((m) => [m.topic, m.payload]), [['ps/farm/arm/state', { at: START, joints: { j: 0 } }]]);
  assert.equal(out[0].retain, undefined, 'retaining is mqtt out\'s choice');
  clock.advance(499);
  await settle();
  assert.equal(out.length, 1);
  clock.advance(1);
  await settle();
  assert.deepEqual(out.slice(1).map((m) => [m.topic, m.payload]), [
    ['ps/farm/arm/state', { at: START + 500, joints: { j: 0.5 } }],
    ['ps/farm/box/state', { at: START + 500, type: 'item', parent: 'site', xyz: [1, 0, 0.2] }],
  ]);
  clock.advance(500);
  await settle();
  assert.equal(out.length, 4);
  assert.deepEqual(out[3].payload, { at: START + 1000, joints: { j: 1 } });
  assert.deepEqual(hub.pushed.map((p) => [p.message, p.from]), out.map((m) => [{ topic: m.topic, payload: m.payload }, 'record']));
  assert.ok(seen.some((s) => s.text === '再生中 1/4'), JSON.stringify(seen));
  assert.equal(seen.at(-1).text, '再生終了 4/4');
  clock.advance(5000);
  await settle();
  assert.equal(out.length, 4, 'nothing after the end');
});

test('ps play: stop keeps where it was, start begins again from the start, rewind goes back without sending', async () => {
  const clock = fakeClock(START);
  const hub = stubHub({ clock });
  await helper.load(withHub(hub), playFlow());
  const out = collect('out');
  const node = helper.getNode('play');
  const seen = statuses(node);
  node.receive({ payload: 'start' });
  clock.advance(600);
  await settle();
  assert.equal(out.length, 3);
  node.receive({ payload: 'stop' });
  await settle();
  assert.equal(seen.at(-1).text, '停止 3/4');
  clock.advance(5000);
  await settle();
  assert.equal(out.length, 3, 'nothing while stopped');

  node.receive({ payload: { command: 'start' } });
  await settle();
  assert.equal(out.length, 4);
  assert.deepEqual(out[3].payload, { at: START + 5600, joints: { j: 0 } }, 'from the start again');
  clock.advance(500);
  await settle();
  assert.equal(out.length, 6);

  node.receive({ payload: 'start' }); // while playing: from the start again
  await settle();
  assert.deepEqual(out.slice(6).map((m) => m.payload.joints?.j), [0]);

  node.receive({ payload: 'rewind' });
  await settle();
  assert.equal(out.length, 7, 'rewind sends nothing');
  assert.equal(seen.at(-1).text, '先頭 0/4');
  clock.advance(5000);
  await settle();
  assert.equal(out.length, 7);
});

test('ps play takes speed and loop with the command, over its settings', async () => {
  const clock = fakeClock(START);
  const hub = stubHub({ clock });
  await helper.load(withHub(hub), playFlow());
  const out = collect('out');
  const node = helper.getNode('play');
  node.receive({ payload: { command: 'start', speed: 2, loop: true } });
  await settle();
  clock.advance(250);
  await settle();
  assert.deepEqual(out.map((m) => m.payload.at - START), [0, 250, 250]);
  clock.advance(250); // the end, and round again
  await settle();
  assert.deepEqual(out.map((m) => m.payload.joints?.j ?? null), [0, 0.5, null, 1, 0]);
  assert.equal(out[4].payload.at, START + 500);
  node.receive({ payload: 'stop' });
  clock.advance(5000);
  await settle();
  assert.equal(out.length, 5);
});

test('ps play plays its loop setting, and leaves alone what is not a command', async () => {
  const clock = fakeClock(START);
  const hub = stubHub({ clock });
  await helper.load(withHub(hub), playFlow({ loop: true }));
  const out = collect('out');
  const node = helper.getNode('play');
  const warnings: unknown[] = [];
  node.on('call:warn', (call: any) => warnings.push(call.args[0]));
  node.receive({ payload: 1731300000000 }); // an inject's timestamp
  node.receive({ payload: 'play' });
  await settle();
  assert.deepEqual(out, []);
  assert.equal(warnings.length, 2);
  node.receive({ payload: 'start' });
  clock.advance(1000);
  await settle();
  assert.equal(out.length, 5, 'round again at the end');
});

test('ps play with a broken inline record says so in red and sends nothing', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), playFlow({ record: '{"traces": [' }));
  const out = collect('out');
  const node = helper.getNode('play');
  const seen = statuses(node);
  node.receive({ payload: 'start' });
  await settle();
  assert.deepEqual(out, []);
  assert.deepEqual(seen.at(-1), { fill: 'red', shape: 'ring', text: '記録の JSON を読み込めませんでした' });
});

test('ps play without the plugin says so with a red status', async () => {
  await helper.load(withHub(null), playFlow());
  const out = collect('out');
  const node = helper.getNode('play');
  const seen = statuses(node);
  node.receive({ payload: 'start' });
  await settle();
  assert.deepEqual(out, []);
  assert.deepEqual(seen.at(-1), { fill: 'red', shape: 'ring', text: 'プラグインが読み込まれていません' });
});

test('ps play reads a record source through the plugin\'s client, once; a private one signed out answers in red', async () => {
  const fake = await new FakePsCom().start();
  try {
    fake.seed('ada', 'walk', '2', record, { visibility: 'public' });
    fake.seed('ada', 'secret', '1', record, { visibility: 'private' });
    const client = new PsComClient({ base: fake.base, tokenFile: join(mkdtempSync(join(tmpdir(), 'ps-play-')), 'token.json') });
    let opened = 0;
    const counting = Object.assign(Object.create(client), {
      openRecord: (ref: string) => { opened += 1; return client.openRecord(ref); },
    });
    const clock = fakeClock(START);
    const hub = stubHub({ clock, client: counting });
    await helper.load(withHub(hub), [
      ...playFlow({ source: 'record', ref: 'ada/walk' }),
      { id: 'secret', type: 'ps play', name: '', source: 'record', record: '', ref: 'ada/secret:1', loop: false, speed: 1, wires: [['out']] },
    ]);
    const out = collect('out');
    const node = helper.getNode('play');
    const seen = statuses(node);
    node.receive({ payload: 'start' });
    for (let i = 0; i < 50 && !out.length; i += 1) await new Promise((done) => setTimeout(done, 10));
    assert.deepEqual(out.map((m) => m.payload), [{ at: clock.now(), joints: { j: 0 } }]);
    assert.ok(seen.some((s) => s.text === '記録を取得中'));
    node.receive({ payload: 'start' });
    await settle();
    assert.equal(out.length, 2, 'the second start plays at once');
    assert.equal(opened, 1, 'the record is read once');

    const secret = helper.getNode('secret');
    const secretSeen = statuses(secret);
    const errors: unknown[] = [];
    secret.on('call:error', (call: any) => errors.push(call.args[0]));
    secret.receive({ payload: 'start' });
    for (let i = 0; i < 50 && !secretSeen.some((s) => s.fill === 'red'); i += 1) await new Promise((done) => setTimeout(done, 10));
    const red = secretSeen.find((s) => s.fill === 'red');
    assert.match(red?.text ?? '', /記録が見つかりませんでした（ada\/secret:1）/);
    assert.match(red.text, /PS\.com アカウントの設定でログイン/);
    assert.equal(errors.length, 1, 'the error goes to catch nodes too');
    assert.equal(out.length, 2);
  } finally { await fake.stop(); }
});

test('ps play with PS.com out of reach says so in red', async () => {
  const client = new PsComClient({ base: 'http://127.0.0.1:9', tokenFile: join(mkdtempSync(join(tmpdir(), 'ps-play-')), 'token.json') });
  const hub = stubHub({ client });
  await helper.load(withHub(hub), playFlow({ source: 'record', ref: 'ada/walk' }));
  const node = helper.getNode('play');
  const seen = statuses(node);
  node.on('call:error', () => {});
  node.receive({ payload: 'start' });
  for (let i = 0; i < 100 && !seen.some((s) => s.fill === 'red'); i += 1) await new Promise((done) => setTimeout(done, 10));
  assert.equal(seen.find((s) => s.fill === 'red')?.text, 'PS.com に接続できませんでした');
});

test('ps play plays at the speed of its settings, kept between 0.1 and 10', async () => {
  for (const [speed, steps] of [
    [2, [[249, 1], [1, 3], [250, 4]]],
    ['50', [[99, 3], [1, 4]]],          // 10 times
    [0.01, [[4999, 1], [1, 3]]],        // a tenth
  ] as const) {
    const clock = fakeClock(START);
    const hub = stubHub({ clock });
    await helper.load(withHub(hub), playFlow({ speed }));
    const out = collect('out');
    helper.getNode('play').receive({ payload: 'start' });
    await settle();
    for (const [ms, count] of steps) {
      clock.advance(ms);
      await settle();
      assert.equal(out.length, count, `speed ${speed}, at ${clock.now() - START} ms`);
    }
    await helper.unload();
  }
});

test('ps play stops playing when it is closed (a deploy or a removal)', async () => {
  const clock = fakeClock(START);
  const hub = stubHub({ clock });
  await helper.load(withHub(hub), playFlow({ loop: true }));
  const out = collect('out');
  const node = helper.getNode('play');
  node.receive({ payload: 'start' });
  await settle();
  assert.equal(out.length, 1);
  await node.close();
  assert.equal(clock.pending(), 0, 'no timer left');
  clock.advance(5000);
  await settle();
  assert.equal(out.length, 1);
  assert.equal(hub.pushed.length, 1);
});

test('ps play with a record that has no motion says so in yellow', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), playFlow({ record: JSON.stringify({ ...record, traces: [] }) }));
  const out = collect('out');
  const node = helper.getNode('play');
  const seen = statuses(node);
  node.receive({ payload: 'start' });
  await settle();
  assert.deepEqual(out, []);
  assert.deepEqual(seen.at(-1), { fill: 'yellow', shape: 'ring', text: '記録に再生できる動きがありません' });
});

test('ps play with a ref that is not handle/name[:version] says so in red without asking PS.com', async () => {
  for (const ref of ['walk', 'ada/Walk', 'ada/walk:1:2', 'ada/w']) {
    let asked = 0;
    const hub = stubHub({ client: { openRecord: async () => { asked += 1; return { record }; }, status: () => ({ signedIn: false, handle: null }) } });
    await helper.load(withHub(hub), playFlow({ source: 'record', ref }));
    const node = helper.getNode('play');
    const seen = statuses(node);
    const errors: unknown[] = [];
    node.on('call:error', (call: any) => errors.push(call.args[0]));
    node.receive({ payload: 'start' });
    await settle();
    assert.equal(asked, 0, ref);
    assert.deepEqual(seen.at(-1), { fill: 'red', shape: 'ring', text: '記録の名前は handle/name か handle/name:バージョン で指定してください' }, ref);
    assert.equal(errors.length, 1);
    await helper.unload();
  }
});

test('ps play shows other failures as they are: a TypeError from the client, a throw while starting', async () => {
  const cases: [string, () => unknown, () => unknown][] = [
    ['boom', async () => { throw new TypeError('boom'); }, () => ({ site: 'local' })],
    ['no scene', async () => ({ record }), () => { throw new Error('no scene'); }],
  ];
  for (const [text, openRecord, scene] of cases) {
    const hub = { ...stubHub({ client: { openRecord, status: () => ({ signedIn: true, handle: 'ada' }) } }), scene };
    await helper.load(withHub(hub), playFlow({ source: 'record', ref: 'ada/walk' }));
    const node = helper.getNode('play');
    const seen = statuses(node);
    const errors: any[] = [];
    node.on('call:error', (call: any) => errors.push(call.args[0]));
    node.receive({ payload: 'start' });
    for (let i = 0; i < 50 && !errors.length; i += 1) await new Promise((done) => setTimeout(done, 5));
    assert.deepEqual(seen.at(-1), { fill: 'red', shape: 'ring', text }, text);
    assert.equal(errors.length, 1, text);
    await helper.unload();
  }
});

test('ps play words a PS.com refusal from the plugin\'s own copy of the error classes (a separate bundle)', async () => {
  const foreign = (name: string, extra: object = {}) => Object.assign(new Error(name === 'Refused' ? 'not-found' : name), { name, ...extra });
  const cases: [Error, string][] = [
    [foreign('Refused', { code: 'not-found', status: 404 }), '記録が見つかりませんでした（ada/walk）'],
    [foreign('Offline'), 'PS.com に接続できませんでした'],
    [foreign('SignIn'), 'PS.com にログインしてください（このノードの PS.com アカウントの設定）'],
  ];
  for (const [error, text] of cases) {
    const hub = stubHub({ client: { openRecord: async () => { throw error; }, status: () => ({ signedIn: true, handle: 'ada' }) } });
    await helper.load(withHub(hub), playFlow({ source: 'record', ref: 'ada/walk' }));
    const node = helper.getNode('play');
    const seen = statuses(node);
    node.on('call:error', () => {});
    node.receive({ payload: 'start' });
    await settle();
    assert.equal((seen.at(-1) as any).text, text, error.name);
    await helper.unload();
  }
});

/** A real hub on mode stopRobot with a at x −3, b at the origin and c 5 m off; the record moves a into b and c alongside, every 0.1 s; every event heard. */
async function stopHub(clock: ReturnType<typeof fakeClock>, more: Record<string, number[]> = {}) {
  const userDir = mkdtempSync(join(tmpdir(), 'ps-nodes-'));
  const hub = createHub(fakeRed({ userDir }).RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network in this test'); } });
  const robot = (id: string, xyz: number[]) => ({ id, product: 'physical-sandbox/delivery:1', owner: 'viewer', parent: 'site', pose: { xyz, rpy: [0, 0, 0] } });
  const extra = Object.entries(more).map(([id, xyz]) => robot(id, xyz));
  const names: Record<string, string> = { a: 'a', b: 'b', c: 'c' };
  for (const id of Object.keys(more)) names[id] = id;
  hub.setScene({ devices: [robot('a', [-3, 0, 0]), robot('b', [0, 0, 0]), robot('c', [0, 5, 0]), ...extra] as any, names });
  hub.useBundles(async () => ({ dimensions: { lengthM: 0.89, widthM: 0.58, heightM: 0.353 } }));
  await hub.sizesReady();
  hub.setCollisionMode('stopRobot');
  // a along x from -3 to 3 (into b) and c from 0 to 6 (y 5, apart), every 0.1 s
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const messages: any[] = [];
  for (let i = 0; i <= 60; i += 1) {
    messages.push({ topic: 'ps/local/a/state', payload: { at: i * 100, position: [r1(-3 + i * 0.1), 0, 0], yaw: 0 }, at: i * 100 });
    messages.push({ topic: 'ps/local/c/state', payload: { at: i * 100, position: [r1(i * 0.1), 5, 0], yaw: 0 }, at: i * 100 });
  }
  const crossing = messagesToRecord(hub.scene(), messages).record;
  const events: any[] = [];
  hub.onEvent((e) => events.push(e));
  return { hub, crossing, events };
}
const xsOf = (out: any[], name: string) => out.filter((m) => m.topic === `ps/local/${name}/state`).map((m) => m.payload.position[0]);
const kinds = (events: any[]) => events.map((e) => [e.topic, e.payload.event, e.payload.with]);

test('ps play does not send on the states of a robot that stopped', async () => {
  const clock = fakeClock(START);
  const { hub, crossing } = await stopHub(clock);
  await helper.load(withHub(hub), playFlow({ record: JSON.stringify(crossing) }));
  const out = collect('out');
  const node = helper.getNode('play');
  node.receive({ payload: 'start' });
  await settle();
  clock.advance(7000);
  await settle();
  assert.ok(xsOf(out, 'a').at(-1) < -0.89, `a went out up to ${xsOf(out, 'a').at(-1)}`);
  assert.equal(xsOf(out, 'c').at(-1), 6);
  out.length = 0;
  node.receive({ payload: 'start' });
  await settle();
  assert.deepEqual(xsOf(out, 'a'), [-3]);
  hub.close();
});

test('ps play frees the robot it stopped when its play ends', async () => {
  const clock = fakeClock(START);
  const { hub, crossing, events } = await stopHub(clock);
  await helper.load(withHub(hub), playFlow({ record: JSON.stringify(crossing) }));
  helper.getNode('play').receive({ payload: 'start' });
  await settle();
  clock.advance(3000);
  await settle();
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }]);
  clock.advance(4000);
  await settle();
  assert.deepEqual(hub.status().collision.stopped, []);
  assert.deepEqual(kinds(events), [
    ['ps/local/a/event', 'hit', 'b'], ['ps/local/b/event', 'hit', 'a'],
    ['ps/local/a/event', 'clear', 'b'], ['ps/local/b/event', 'clear', 'a'],
  ]);
  hub.close();
});

test('a looped ps play moves the stopped robot again from the start of the next round', async () => {
  const clock = fakeClock(START);
  const { hub, crossing } = await stopHub(clock);
  await helper.load(withHub(hub), playFlow({ record: JSON.stringify(crossing), loop: true }));
  const out = collect('out');
  helper.getNode('play').receive({ payload: 'start' });
  await settle();
  clock.advance(5999);
  await settle();
  assert.ok(xsOf(out, 'a').at(-1) < -0.89);
  out.length = 0;
  clock.advance(1001); // the round ends at 6 s and the next one begins at once
  await settle();
  assert.equal(xsOf(out, 'a')[0], -3, 'the next round starts a at −3');
  helper.getNode('play').receive({ payload: 'stop' });
  await settle();
  hub.close();
});

test('the stop command of ps play frees the robot it stopped', async () => {
  const clock = fakeClock(START);
  const { hub, crossing, events } = await stopHub(clock);
  await helper.load(withHub(hub), playFlow({ record: JSON.stringify(crossing) }));
  helper.getNode('play').receive({ payload: 'start' });
  await settle();
  clock.advance(3000);
  await settle();
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }]);
  helper.getNode('play').receive({ payload: 'stop' });
  await settle();
  assert.deepEqual(hub.status().collision.stopped, []);
  assert.deepEqual(kinds(events).slice(2), [['ps/local/a/event', 'clear', 'b'], ['ps/local/b/event', 'clear', 'a']]);
  hub.close();
});

test('a ps play node pauses with the hub and goes on with it', async () => {
  const clock = fakeClock(START);
  const { hub, crossing } = await stopHub(clock);
  hub.setCollisionMode('stopAll');
  await helper.load(withHub(hub, 'en-US'), playFlow({ record: JSON.stringify(crossing) }));
  const out = collect('out');
  const node = helper.getNode('play');
  const seen = statuses(node);
  node.receive({ payload: 'start' });
  await settle();
  clock.advance(3000);
  await settle();
  assert.equal(hub.status().collision.paused, true);
  assert.deepEqual(seen.at(-1), { fill: 'yellow', shape: 'ring', text: 'Paused (a hit)' });
  const a = xsOf(out, 'a').at(-1);
  assert.ok(a < -0.89, `a went out up to ${a}`);
  const sent = out.length;
  clock.advance(2000);
  await settle();
  assert.equal(out.length, sent, 'nothing goes out while paused');
  hub.resume();
  clock.advance(7000);
  await settle();
  assert.equal(xsOf(out, 'c').at(-1), 6);
  assert.equal(xsOf(out, 'a').at(-1), a);
  hub.close();
});

test('a ps play node stays paused when its next message stops another robot as it goes on', async () => {
  const clock = fakeClock(START);
  // d in c's way: a and c stop in the same tick
  const { hub, crossing } = await stopHub(clock, { d: [3, 5, 0] });
  hub.setCollisionMode('stopAll');
  await helper.load(withHub(hub, 'en-US'), playFlow({ record: JSON.stringify(crossing) }));
  const out = collect('out');
  const node = helper.getNode('play');
  const seen = statuses(node);
  const pauses: boolean[] = [];
  hub.onPause((paused) => pauses.push(paused));
  node.receive({ payload: 'start' });
  await settle();
  clock.advance(3000);
  await settle();
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }]);
  hub.resume();
  await settle();
  assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }, { name: 'c', with: 'd', kind: 'robot' }]);
  assert.equal(hub.status().collision.paused, true);
  assert.equal(pauses.at(-1), true, `heard ${JSON.stringify(pauses)}`);
  assert.deepEqual(seen.at(-1), { fill: 'yellow', shape: 'ring', text: 'Paused (a hit)' });
  const sent = out.length;
  clock.advance(2000);
  await settle();
  assert.equal(out.length, sent, 'nothing goes out while paused');
  hub.close();
});

test('the stop command of a paused ps play node ends the hub\'s pause', async () => {
  const clock = fakeClock(START);
  const { hub, crossing } = await stopHub(clock);
  hub.setCollisionMode('stopAll');
  await helper.load(withHub(hub), playFlow({ record: JSON.stringify(crossing) }));
  const pauses: boolean[] = [];
  hub.onPause((paused) => pauses.push(paused));
  const node = helper.getNode('play');
  node.receive({ payload: 'start' });
  await settle();
  clock.advance(3000);
  await settle();
  assert.equal(hub.status().collision.paused, true);
  node.receive({ payload: 'stop' });
  await settle();
  assert.equal(hub.status().collision.paused, false);
  assert.deepEqual(pauses, [true, false]);
  assert.deepEqual(hub.status().collision.stopped, []);
  hub.close();
});

// ---- the final review (2026-12-01) ----

/** A real hub on stopRobot, a at x −3 and b at x 3; the record swaps them by separate arcs (they never meet); every event heard. */
async function swapHub(clock: ReturnType<typeof fakeClock>) {
  const userDir = mkdtempSync(join(tmpdir(), 'ps-nodes-'));
  const hub = createHub(fakeRed({ userDir }).RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network in this test'); } });
  const robot = (id: string, xyz: number[]) => ({ id, product: 'physical-sandbox/delivery:1', owner: 'viewer', parent: 'site', pose: { xyz, rpy: [0, 0, 0] } });
  hub.setScene({ devices: [robot('a', [-3, 0, 0]), robot('b', [3, 0, 0])] as any, names: { a: 'a', b: 'b' } });
  hub.useBundles(async () => ({ dimensions: { lengthM: 0.89, widthM: 0.58, heightM: 0.353 } }));
  await hub.sizesReady();
  hub.setCollisionMode('stopRobot');
  const messages: any[] = [];
  for (let i = 0; i <= 60; i += 1) {
    const x = Math.round((-3 + i * 0.1) * 10) / 10;
    const y = 3 * Math.sin((Math.PI * i) / 60);
    messages.push({ topic: 'ps/local/b/state', payload: { at: i * 100, position: [-x, -y, 0], yaw: 0 }, at: i * 100 });
    messages.push({ topic: 'ps/local/a/state', payload: { at: i * 100, position: [x, y, 0], yaw: 0 }, at: i * 100 });
  }
  const swap = messagesToRecord(hub.scene(), messages).record;
  const events: any[] = [];
  hub.onEvent((e) => events.push(e));
  return { hub, swap, events };
}

test('a ps play node started again does not stop the robots at the start, where the others ended', async () => {
  const clock = fakeClock(START);
  const { hub, swap, events } = await swapHub(clock);
  await helper.load(withHub(hub), playFlow({ record: JSON.stringify(swap) }));
  const out = collect('out');
  const node = helper.getNode('play');
  node.receive({ payload: 'start' });
  await settle();
  clock.advance(7000);
  await settle();
  out.length = 0;
  node.receive({ payload: 'start' });
  await settle();
  clock.advance(7000);
  await settle();
  assert.deepEqual(kinds(events), [], 'no hit');
  assert.deepEqual(hub.status().collision.stopped, []);
  assert.equal(xsOf(out, 'a').at(-1), 3);
  assert.equal(xsOf(out, 'b').at(-1), -3);
  hub.close();
});

test('a looped ps play node\'s next round does not stop the robots at the start', async () => {
  const clock = fakeClock(START);
  const { hub, swap, events } = await swapHub(clock);
  await helper.load(withHub(hub), playFlow({ record: JSON.stringify(swap), loop: true }));
  const out = collect('out');
  helper.getNode('play').receive({ payload: 'start' });
  await settle();
  clock.advance(6000);
  await settle();
  out.length = 0;
  clock.advance(5900);
  await settle();
  assert.deepEqual(kinds(events), [], 'no hit in round 2');
  assert.ok(xsOf(out, 'a').at(-1) > 2.5, `a went up to ${xsOf(out, 'a').at(-1)}`);
  helper.getNode('play').receive({ payload: 'stop' });
  await settle();
  hub.close();
});

test('a ps play node closed while its robot is stopped frees it and ends the hub\'s pause', async () => {
  const clock = fakeClock(START);
  const { hub, crossing, events } = await stopHub(clock);
  hub.setCollisionMode('stopAll');
  await helper.load(withHub(hub), playFlow({ record: JSON.stringify(crossing) }));
  const node = helper.getNode('play');
  node.receive({ payload: 'start' });
  await settle();
  clock.advance(3000);
  await settle();
  assert.equal(hub.status().collision.paused, true);
  await node.close();
  assert.equal(hub.status().collision.paused, false);
  assert.deepEqual(hub.status().collision.stopped, []);
  assert.deepEqual(kinds(events).slice(2), [['ps/local/a/event', 'clear', 'b'], ['ps/local/b/event', 'clear', 'a']]);
  hub.close();
});

test('a ps play node whose start fails frees the robots its last play stopped', async () => {
  const clock = fakeClock(START);
  const { hub, crossing } = await stopHub(clock);
  hub.setCollisionMode('stopAll');
  // The scene can no longer be read at the second start (the record cannot be played)
  let broken = false;
  const failing = Object.assign(Object.create(hub), { scene: () => { if (broken) throw new Error('no scene'); return hub.scene(); } });
  await helper.load(withHub(failing), playFlow({ record: JSON.stringify(crossing) }));
  const node = helper.getNode('play');
  const errors: unknown[] = [];
  node.on('call:error', (call: any) => errors.push(call.args[0]));
  node.receive({ payload: 'start' });
  await settle();
  clock.advance(3000);
  await settle();
  assert.equal(hub.status().collision.paused, true);
  broken = true;
  node.receive({ payload: 'start' });
  await settle();
  assert.equal(errors.length, 1);
  assert.equal(hub.status().collision.paused, false);
  assert.deepEqual(hub.status().collision.stopped, []);
  hub.close();
});

test('ps in takes messages from a hub that has no onEvent (an older plugin)', async () => {
  const { onEvent: _none, ...hub } = stubHub();
  await helper.load(withHub(hub), inFlow());
  const out = collect('out');
  helper.getNode('in').receive({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } } });
  await settle();
  assert.deepEqual(out.map((m) => m.topic), ['ps/local/arm/state']);
  assert.equal(hub.pushed.length, 1);
});

test('two plays at once: a ps play node\'s start does not un-check the robots the hub\'s own play moves, and the reverse', async () => {
  // b stands at the origin; its trace (one state where it stands) starts at 7 s
  const lateB = (hub: any) => {
    const record = messagesToRecord(hub.scene(), [{ topic: 'ps/local/b/state', payload: { at: 0, position: [0, 0, 0], yaw: 0 }, at: 0 }]).record as any;
    for (const t of record.traces) for (const sample of t.samples) sample.t = 7;
    return record;
  };
  // Which one plays b's late trace (the other plays a into b), and which one starts first
  const cases = [['hub', 'hub first'], ['hub', 'node first'], ['node', 'hub first'], ['node', 'node first']];
  for (const [playsB, order] of cases) {
    const clock = fakeClock(START);
    const { hub, crossing } = await stopHub(clock);
    const [hubRecord, nodeRecord] = playsB === 'hub' ? [lateB(hub), crossing] : [crossing, lateB(hub)];
    await helper.load(withHub(hub), playFlow({ record: JSON.stringify(nodeRecord) }));
    if (order === 'hub first') hub.play(hubRecord);
    helper.getNode('play').receive({ payload: 'start' });
    await settle();
    if (order === 'node first') hub.play(hubRecord);
    clock.advance(3000);
    await settle();
    assert.deepEqual(hub.status().collision.stopped, [{ name: 'a', with: 'b', kind: 'robot' }], `the ${playsB} plays b, ${order}`);
    helper.getNode('play').receive({ payload: 'stop' });
    await settle();
    hub.close();
    await helper.unload();
  }
});

// 2026-12-03: the pane's 再生 is the ps play nodes': each is listed for the pane, which starts and stops it
async function plainHub(clock: ReturnType<typeof fakeClock>) {
  const userDir = mkdtempSync(join(tmpdir(), 'ps-nodes-'));
  return createHub(fakeRed({ userDir }).RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock, fetchImpl: async () => { throw new Error('no network in this test'); } });
}

test('a ps play node is listed for the pane by its name, started and stopped from it, and goes when it is closed', async () => {
  const clock = fakeClock(START);
  const hub = await plainHub(clock);
  await helper.load(withHub(hub), playFlow({ name: 'pick and place' }));
  const out = collect('out');
  assert.deepEqual(hub.plays(), [{ id: 'play', label: 'pick and place', playing: false }]);
  assert.equal(hub.commandPlay('play', 'start'), true);
  await settle();
  assert.equal(hub.plays()[0].playing, true);
  assert.ok(out.length > 0, 'it plays as a start command does');
  hub.commandPlay('play', 'stop');
  await settle();
  assert.equal(hub.plays()[0].playing, false);
  await helper.unload();
  assert.deepEqual(hub.plays(), []);
  hub.close();
});

test('a ps play node with "open in the pane" opens its record there before it plays: the record\'s site and robots', async () => {
  const clock = fakeClock(START);
  const hub = await plainHub(clock);
  await helper.load(withHub(hub), playFlow({ openInPane: true }));
  helper.getNode('play').receive({ payload: 'start' });
  await settle();
  assert.equal(hub.scene().site, 'rec-site');
  assert.deepEqual(hub.scene().devices.map((d) => d.id), ['arm', 'box']);
  assert.ok(hub.openedRecord());
  hub.close();
});

test('a ps play node without "open in the pane" leaves the pane as it is', async () => {
  const clock = fakeClock(START);
  const hub = await plainHub(clock);
  await helper.load(withHub(hub), playFlow());
  helper.getNode('play').receive({ payload: 'start' });
  await settle();
  assert.equal(hub.scene().site, 'local');
  assert.deepEqual(hub.scene().devices, []);
  hub.close();
});

// ---- 「ペインに送信」: 位置 and 動き (2026-12-12; before, the one box 「ペインに開く」) ----

/** A hub whose pane has an arm put on a table top, answering to `desk`. */
async function hubWithDeskArm(clock: ReturnType<typeof fakeClock>) {
  const hub = await plainHub(clock);
  hub.setScene({ devices: [{ id: 'so101-9', product: 'physical-sandbox/so101', owner: 'viewer', parent: 'site', pose: { xyz: [5, 5, 0.74], rpy: [0, 0, 1] } }] as any, names: { desk: 'so101-9' } });
  return hub;
}

test('sent with the motion alone, the robot that stands keeps its place and moves as the record\'s: the messages are its own', async () => {
  const clock = fakeClock(START);
  const hub = await hubWithDeskArm(clock);
  await helper.load(withHub(hub), playFlow({ sendPosition: false, sendMotion: true }));
  const out = collect('out');
  helper.getNode('play').receive({ payload: 'start' });
  await settle();
  clock.advance(1000);
  await settle();
  assert.deepEqual(hub.scene().devices.map((d) => [d.id, d.pose?.xyz]), [['so101-9', [5, 5, 0.74]]], 'nothing is stood in its place');
  assert.equal(hub.scene().site, 'local');
  const arm = out.filter((m) => m.topic === 'ps/local/desk/state');
  assert.deepEqual(arm.map((m) => m.payload.joints), [{ j: 0 }, { j: 0.5 }, { j: 1 }]);
  // The record's box has nothing standing to move: it goes on as recorded (a node sends on to mqtt out)
  assert.deepEqual(out.filter((m) => m.topic === 'ps/local/box/state').map((m) => m.payload.xyz), [[1, 0, 0.2]]);
  hub.close();
});

test('sent with the position alone, the pane stands as the record and is not moved; the output still flows', async () => {
  const clock = fakeClock(START);
  const hub = await hubWithDeskArm(clock);
  let pushes = 0;
  const pushPlayed = hub.pushPlayed.bind(hub);
  (hub as any).pushPlayed = (...args: [unknown, any]) => { pushes += 1; return pushPlayed(...args); };
  await helper.load(withHub(hub), playFlow({ sendPosition: true, sendMotion: false }));
  const out = collect('out');
  helper.getNode('play').receive({ payload: 'start' });
  await settle();
  clock.advance(1000);
  await settle();
  assert.deepEqual(hub.scene().devices.map((d) => d.id), ['arm', 'box'], 'the record\'s robots stand');
  assert.equal(pushes, 0, 'nothing moves the pane');
  assert.equal(out.length, 4, 'what the node sends on is as before');
  hub.close();
});

test('sent with neither, the pane is left as it is and the output flows as recorded', async () => {
  const clock = fakeClock(START);
  const hub = await hubWithDeskArm(clock);
  let pushes = 0;
  const pushPlayed = hub.pushPlayed.bind(hub);
  (hub as any).pushPlayed = (...args: [unknown, any]) => { pushes += 1; return pushPlayed(...args); };
  await helper.load(withHub(hub), playFlow({ sendPosition: false, sendMotion: false }));
  const out = collect('out');
  helper.getNode('play').receive({ payload: 'start' });
  await settle();
  clock.advance(1000);
  await settle();
  assert.deepEqual(hub.scene().devices.map((d) => d.id), ['so101-9']);
  assert.equal(pushes, 0);
  assert.deepEqual(out.map((m) => m.topic), ['ps/local/arm/state', 'ps/local/arm/state', 'ps/local/box/state', 'ps/local/arm/state']);
  hub.close();
});

test('a node from before the two boxes reads 「ペインに開く」 on as both, off as the motion alone', async () => {
  const { sendOf } = await import('../src/nodes/ps-play.js');
  assert.deepEqual(sendOf({ openInPane: true }), { position: true, motion: true });
  assert.deepEqual(sendOf({ openInPane: false }), { position: false, motion: true });
  assert.deepEqual(sendOf({}), { position: false, motion: true });
  assert.deepEqual(sendOf({ openInPane: true, sendPosition: false, sendMotion: false }), { position: false, motion: false }, 'the boxes win once they are there');
  assert.deepEqual(sendOf({ sendPosition: true }), { position: true, motion: true });
});

// ---- a scene per flow tab (2026-12-08) ----

/** A hub that notes what the nodes ask of it about flow tabs, in order. */
function flowHub() {
  const calls: any[] = [];
  const handListeners = new Set<(m: any) => void>();
  const eventListeners = new Set<(m: any) => void>();
  const hub = {
    calls,
    shown: 'tabA' as string | null,
    hand(m: any) { for (const l of handListeners) l(m); },
    emit(m: any) { for (const l of eventListeners) l(m); },
    clock: fakeClock(START),
    scene: () => ({ site: 'rec-site' }),
    joinFlow(z: unknown, id: string) { calls.push(['join', z, id]); return { id: z === 'tabA' || z === 'tabB' ? z : null, leave: () => { calls.push(['leave', z, id]); } }; },
    showFlow(id: string) { calls.push(['show', id]); return true; },
    shownFlow: () => hub.shown,
    open(record: any) { calls.push(['open', record.equipment.site.id]); },
    take(message: any, from: string, opts: any) { calls.push(['take', message.topic, from, opts]); return { ok: true }; },
    pushPlayed(message: any, opts: any) { calls.push(['played', message.topic, opts]); return { held: false }; },
    playStarted(_starts: unknown, opts: any) { calls.push(['started', opts]); },
    playEnded(opts: any) { calls.push(['ended', opts]); },
    onHand(l: (m: any) => void) { handListeners.add(l); return () => { handListeners.delete(l); }; },
    onEvent(l: (m: any) => void) { eventListeners.add(l); return () => { eventListeners.delete(l); }; },
  };
  return hub;
}

const tabs = [{ id: 'tabA', type: 'tab', label: 'A' }, { id: 'tabB', type: 'tab', label: 'B' }];

test('a ps in joins the scene of its flow tab, gives its states to the hub with that tab, and leaves when it is closed', async () => {
  const hub = flowHub();
  await helper.load(withHub(hub), [...tabs, { id: 'in', type: 'ps in', z: 'tabB', name: '', site: '', wires: [['out'], []] }, { id: 'out', type: 'helper', z: 'tabB' }]);
  assert.deepEqual(hub.calls, [['join', 'tabB', 'in']]);
  const out = collect('out');
  helper.getNode('in').receive({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } } });
  await settle();
  assert.deepEqual(hub.calls[1], ['take', 'ps/local/arm/state', 'mqtt', { retained: false, source: 'in', flow: 'tabB' }]);
  assert.equal(out.length, 1, 'the state goes on to the output whichever tab is shown');
  await helper.unload();
  assert.deepEqual(hub.calls.at(-1), ['leave', 'tabB', 'in']);
});

test('a ps in sends on the hand\'s messages and the hits only while its own flow tab is the one shown', async () => {
  const hub = flowHub();
  await helper.load(withHub(hub), [...tabs,
    { id: 'in', type: 'ps in', z: 'tabB', name: '', site: '', wires: [['out'], ['events']] },
    { id: 'out', type: 'helper', z: 'tabB' }, { id: 'events', type: 'helper', z: 'tabB' }]);
  const out = collect('out');
  const events = collect('events');
  const moved = { topic: 'ps/local/arm/state', payload: { at: 1, type: 'mover', position: [0, 0, 0], yaw: 0 } };
  const hit = { topic: 'ps/local/arm/event', payload: { at: 1, event: 'hit', with: 'b' } };
  hub.hand(moved);
  hub.emit(hit);
  await settle();
  assert.deepEqual([out.length, events.length], [0, 0], 'tab A is shown: they are its robots');
  hub.shown = 'tabB';
  hub.hand(moved);
  hub.emit(hit);
  await settle();
  assert.deepEqual([out.length, events.length], [1, 1]);
});

test('a ps play shows its flow tab\'s scene first, then opens and plays there, every state with its tab', async () => {
  const hub = flowHub();
  await helper.load(withHub(hub), [...tabs, { ...playFlow({ openInPane: true })[0], z: 'tabA' }, { id: 'out', type: 'helper', z: 'tabA' }]);
  assert.deepEqual(hub.calls, [['join', 'tabA', 'play']]);
  helper.getNode('play').receive({ payload: 'start' });
  await settle();
  assert.deepEqual(hub.calls.slice(1, 5), [
    ['show', 'tabA'],
    ['open', 'rec-site'],
    ['started', { flow: 'tabA' }],
    ['played', 'ps/rec-site/arm/state', { source: 'play', flow: 'tabA' }],
  ]);
  helper.getNode('play').receive({ payload: 'stop' });
  await settle();
  assert.deepEqual(hub.calls.at(-1), ['ended', { flow: 'tabA' }]);
  await helper.unload();
  assert.ok(hub.calls.some((c) => c[0] === 'leave' && c[2] === 'play'));
});

test('two ps play nodes on two flow tabs each play into their own scene, and the last one started is the one shown', async () => {
  const clock = fakeClock(START);
  const real = await plainHub(clock);
  await helper.load(withHub(real), [...tabs,
    { ...playFlow({ openInPane: true })[0], id: 'playA', z: 'tabA' },
    { ...playFlow()[0], id: 'playB', z: 'tabB' },
    { id: 'out', type: 'helper' }]);
  assert.deepEqual(real.status().flows.map((f) => f.id), ['tabA', 'tabB']);
  helper.getNode('playA').receive({ payload: 'start' });
  await settle();
  assert.equal(real.status().shown, 'tabA');
  assert.deepEqual(real.scene().devices.map((d) => d.id), ['arm', 'box']);
  helper.getNode('playB').receive({ payload: 'start' });
  await settle();
  assert.equal(real.status().shown, 'tabB');
  assert.deepEqual(real.scene().devices, [], 'without "open in the pane" nothing is put into tab B\'s scene');
  real.showFlow('tabA');
  assert.deepEqual(real.scene().devices.map((d) => d.id), ['arm', 'box']);
  real.close();
});

// ---- msg.record: a record handed to ps play by the message (an episode of a trial, a record a flow made) ----

const other = { ...record, traces: [{ deviceId: 'arm', samples: [{ t: 0, joints: { j: 9 } }] }] };

test('ps play plays the record of msg.record in place of the node\'s own: an object as it is, a string as a file', async () => {
  const clock = fakeClock(START);
  const hub = stubHub({ clock, site: 'farm' });
  await helper.load(withHub(hub), playFlow());
  const out = collect('out');
  const node = helper.getNode('play');
  node.receive({ payload: 'start', record: other });
  await settle();
  assert.deepEqual(out.map((m) => m.payload.joints), [{ j: 9 }]);
  // a file, and a payload that is no command (what `ps trial` sends: the episode's line) starts it
  const { writeFileSync } = await import('node:fs');
  const file = join(mkdtempSync(join(tmpdir(), 'ps-play-')), '0007.record.json');
  writeFileSync(file, JSON.stringify({ ...other, traces: [{ deviceId: 'arm', samples: [{ t: 0, joints: { j: 7 } }] }] }));
  node.receive({ payload: { episode: 7, result: 'fail' }, record: file });
  await settle();
  assert.deepEqual(out.map((m) => m.payload.joints), [{ j: 9 }, { j: 7 }]);
  // without msg.record the node's own record plays, as before
  node.receive({ payload: 'start' });
  await settle();
  assert.deepEqual(out.at(-1).payload.joints, { j: 0 });
});

test('ps play says so in red when msg.record is no record, and plays nothing', async () => {
  const hub = stubHub({ clock: fakeClock(START) });
  await helper.load(withHub(hub), playFlow());
  const out = collect('out');
  const node = helper.getNode('play');
  const seen = statuses(node);
  for (const bad of ['/no/such/file.record.json', 42, [record]]) {
    node.receive({ payload: 'start', record: bad });
    await settle();
  }
  assert.equal(out.length, 0);
  assert.deepEqual(seen.filter((s) => s.fill === 'red').map((s) => s.text), Array(3).fill('msg.record の記録を読み込めませんでした'));
  // a payload that is no command, without a record, is still refused with the old words
  node.receive({ payload: { episode: 1 } });
  await settle();
  assert.equal(out.length, 0);
});

test('the position of a msg.record goes to the pane under the record\'s own name', async () => {
  const opened: any[] = [];
  const hub = { ...stubHub({ clock: fakeClock(START) }), open: (r: any, from: any) => { opened.push([r.name, from.file]); } };
  await helper.load(withHub(hub), playFlow({ sendPosition: true, sendMotion: true }));
  helper.getNode('play').receive({ payload: 'start', record: { ...other, name: 'pick-1 #7' } });
  await settle();
  assert.deepEqual(opened, [['pick-1 #7', 'pick-1 #7']]);
});
