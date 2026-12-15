// `ps out`: into the pane, as Node-RED's `mqtt out` is the end of a flow. It takes MQTT's
// `ps/<site>/<id>/<kind>` messages into the hub (its status says why one was not shown), has no
// output, and plays a record handed to it (`record`, `ref`, `{trial, episode}`) with the
// pane's own play (actions.play). Run in node-red-node-test-helper with a stub hub and stub actions.
import { test, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import psOutNode from '../src/nodes/ps-out.js';
import { Answer, PLAIN } from '../src/plugin/actions.js';
import { fakeClock } from './helpers/fake-red.js';
import { catalogUnderscore } from './helpers/node-catalog.js';

const require = createRequire(import.meta.url);
const helper = require('node-red-node-test-helper');

before(() => helper.init(require.resolve('node-red')));
afterEach(async () => { await helper.unload(); });

type Pushed = { message: any; from: string; opts: any };

/** A hub as ps out uses it: what was pushed, a clock, the flow tabs and the live sources it was told of. */
function stubHub(opts: { clock?: ReturnType<typeof fakeClock> } = {}) {
  const pushed: Pushed[] = [];
  const calls: any[] = [];
  return {
    pushed,
    calls,
    clock: opts.clock ?? fakeClock(),
    scene: () => ({ site: 'local' }),
    push(message: unknown, from: string, o?: unknown) {
      pushed.push({ message, from, opts: o });
      return true;
    },
    joinTab(tab: unknown, id: string) { calls.push(['join', tab, id]); return { id: () => (tab === 'tab-gone' ? null : typeof tab === 'string' && tab ? tab : 'tab-1'), leave: () => { calls.push(['leave', tab, id]); } }; },
    showTab(id: string) { calls.push(['show', id]); return true; },
    useLiveSource(id: string) { calls.push(['live', id]); return { release: () => { calls.push(['unlive', id]); } }; },
    releaseStopsOf(id: string) { calls.push(['release', id]); return true; },
  };
}

/** Actions whose play notes what it was asked, and answers as the hub's does (or throws `fail`). */
function stubActions(fail?: unknown) {
  const played: any[] = [];
  return {
    played,
    async play(body: any) {
      played.push(body);
      if (fail) throw fail;
      return { source: body.ref ?? (body.trial ? `${body.trial} #${body.episode}` : body.file), count: 3, duration: 1, status: {} };
    },
  };
}

function withPlugin(hub: unknown, actions: unknown = stubActions(), lang: 'en-US' | 'ja' = 'ja') {
  return [(red: any) => {
    red._ = catalogUnderscore(lang);
    red.plugins.get = (id: string) => (id === 'physical-sandbox' && hub ? { type: 'physical-sandbox', hub, actions } : undefined);
    return psOutNode(red);
  }];
}

const tick = () => new Promise((done) => setImmediate(done));
async function settle(): Promise<void> { for (let i = 0; i < 5; i += 1) await tick(); }

function collect(id: string): any[] {
  const got: any[] = [];
  helper.getNode(id).on('input', (msg: any) => got.push(msg));
  return got;
}

function statuses(node: any): any[] {
  const seen: any[] = [];
  const original = node.status.bind(node);
  node.status = (s: any) => { seen.push(s); return original(s); };
  return seen;
}

// A wire out of it (none can be drawn in the editor) shows that it sends nothing
const outFlow = (extra: Record<string, unknown> = {}) => [
  { id: 'out', type: 'ps out', name: '', wires: [['seen']], ...extra },
  { id: 'seen', type: 'helper' },
];

// ---- MQTT's messages into the pane ----

test('ps out takes a payload object, JSON text or a Buffer as mqtt in gives it into the hub, and sends nothing on', async () => {
  const hub = stubHub();
  await helper.load(withPlugin(hub), outFlow());
  const seen = collect('seen');
  const node = helper.getNode('out');
  const payload = { at: 5, joints: { j: 0.5 } };
  node.receive({ topic: 'ps/local/arm/state', payload, qos: 0, retain: false });
  node.receive({ topic: 'ps/local/arm/state', payload: JSON.stringify({ ...payload, at: 6 }), qos: 0, retain: false });
  node.receive({ topic: 'ps/local/arm/event', payload: Buffer.from(JSON.stringify({ at: 7, name: 'grip' })), qos: 0, retain: false });
  await settle();
  assert.deepEqual(hub.pushed.map((p) => [p.message.topic, p.from, p.opts]), [
    ['ps/local/arm/state', 'mqtt', { retained: false, source: 'out', tab: 'tab-1' }],
    ['ps/local/arm/state', 'mqtt', { retained: false, source: 'out', tab: 'tab-1' }],
    ['ps/local/arm/event', 'mqtt', { retained: false, source: 'out', tab: 'tab-1' }],
  ]);
  assert.deepEqual(hub.pushed[0].message.payload, payload);
  assert.equal(hub.pushed[1].message.payload, JSON.stringify({ ...payload, at: 6 }), 'the hub reads the text itself');
  assert.ok(Buffer.isBuffer(hub.pushed[2].message.payload), 'the hub reads the bytes itself');
  assert.deepEqual(seen, [], 'no output');
});

test('ps out gives a payload without at the time it came (the hub\'s clock), on a copy', async () => {
  const clock = fakeClock();
  const hub = stubHub({ clock });
  await helper.load(withPlugin(hub), outFlow());
  const node = helper.getNode('out');
  const now = clock.now();
  const joints = { shoulder_pan: 0.5 };
  const given = { joints };
  node.receive({ topic: 'ps/local/arm/state', payload: given });
  node.receive({ topic: 'ps/local/arm/state', payload: JSON.stringify({ joints }) });
  node.receive({ topic: 'ps/local/arm/state', payload: { at: 5, joints } });
  await settle();
  assert.deepEqual(hub.pushed.map((p) => p.message.payload), [{ joints, at: now }, { joints, at: now }, { at: 5, joints }]);
  assert.equal(Object.hasOwn(given, 'at'), false, 'the message given is not written on');
});

test('ps out passes a retained message to the hub as retained', async () => {
  const hub = stubHub();
  await helper.load(withPlugin(hub), outFlow());
  helper.getNode('out').receive({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } }, retain: true });
  await settle();
  assert.deepEqual(hub.pushed.map((p) => p.opts), [{ retained: true, source: 'out', tab: 'tab-1' }]);
});

test('ps out drops what is not a message without throwing, and says so once with a yellow status', async () => {
  const hub = stubHub();
  const actions = stubActions();
  await helper.load(withPlugin(hub, actions), outFlow());
  const node = helper.getNode('out');
  const seen = statuses(node);
  const errors: unknown[] = [];
  node.on('call:error', (call: unknown) => errors.push(call));
  for (const msg of [
    { topic: 'ps/local/arm/state', payload: 42 },
    { topic: 'ps/local/arm/state', payload: 'not json' },
    { topic: 'ps/local/arm/state', payload: { at: 'soon', joints: { j: 1 } } },
    { topic: 'sensors/temp', payload: { at: 1 } },
    { payload: { at: 1 } },
    { topic: 'ps/local/arm/state', payload: null },
  ]) node.receive(msg);
  await settle();
  assert.deepEqual(hub.pushed, []);
  assert.deepEqual(actions.played, [], 'nothing is played');
  assert.deepEqual(errors, []);
  const yellow = seen.filter((s) => s?.text === '読み込めないメッセージ');
  assert.equal(yellow.length, 1, JSON.stringify(seen));
  assert.equal(yellow[0].fill, 'yellow');
});

test('ps out says why the pane did not show a message, and clears it with the next one shown', async () => {
  const hub = stubHub();
  const answers: any[] = [
    { ok: false, reason: 'other-site', site: 'site', paneSite: 'local' },
    { ok: false, reason: 'nothing', name: 'so101-1' },
    { ok: false, reason: 'held', name: 'so101-1' },
    { ok: true, warning: { reason: 'no-device', name: 'so101-1' } },
    { ok: true, warning: { reason: 'overridden', name: 'so101-1' } },
    { ok: true },
  ];
  (hub as any).take = (message: unknown, from: string, opts: unknown) => { hub.pushed.push({ message, from, opts }); return answers.shift(); };
  await helper.load(withPlugin(hub), outFlow());
  const node = helper.getNode('out');
  const seen = statuses(node);
  const said = [];
  for (let i = 1; i <= 6; i += 1) {
    node.receive({ topic: 'ps/site/so101-1/state', payload: { at: i, joints: { j: 1 } } });
    await settle();
    said.push(seen.at(-1));
  }
  assert.deepEqual(said.slice(0, 5).map((s) => [s.fill, s.text]), [
    ['yellow', '現地 site は、ペインの現地（local）と違うため反映せず'],
    ['yellow', '動かす値がないため反映せず（so101-1）'],
    ['yellow', 'so101-1 は止まっているため反映せず'],
    ['yellow', 'ペインに so101-1 がいません'],
    ['yellow', '再生中のため、so101-1 は再生の動きで上書きされます'],
  ]);
  assert.deepEqual(said[5], {});
});

test('ps out takes every site\'s messages, whatever site an older flow set on it: the hub says which the pane does not show', async () => {
  const hub = stubHub();
  await helper.load(withPlugin(hub), outFlow({ site: 'farm' }));
  const node = helper.getNode('out');
  const seen = statuses(node);
  node.receive({ topic: 'ps/yard/arm/state', payload: { at: 1, joints: { j: 1 } } });
  node.receive({ topic: 'ps/farm/arm/state', payload: { at: 2, joints: { j: 1 } } });
  await settle();
  assert.deepEqual(hub.pushed.map((p) => p.message.topic), ['ps/yard/arm/state', 'ps/farm/arm/state']);
  assert.deepEqual(seen.filter((s) => s?.fill === 'red'), []);
  await helper.unload();

  // A site that is no site name, set by an older flow, takes them as well
  const other = stubHub();
  await helper.load(withPlugin(other), outFlow({ site: 'a/b' }));
  const bad = helper.getNode('out');
  const badSeen = statuses(bad);
  bad.receive({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } } });
  await settle();
  assert.deepEqual(other.pushed.map((p) => p.message.topic), ['ps/local/arm/state']);
  assert.deepEqual(badSeen.filter((s) => s?.fill === 'red'), []);
});

test('ps out without the plugin says so with a red status', async () => {
  await helper.load(withPlugin(null), outFlow());
  const node = helper.getNode('out');
  const seen = statuses(node);
  node.receive({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } } });
  node.receive({ record: { schemaVersion: 3 } });
  await settle();
  assert.deepEqual(seen.at(-1), { fill: 'red', shape: 'ring', text: 'プラグインが読み込まれていません' });
});

test('ps out joins the pane\'s tab it names, its robots follow the pane\'s 衝突時, a release frees them, and it leaves when closed', async () => {
  const hub = stubHub();
  (hub as any).take = (message: any, from: string, opts: any) => { hub.calls.push(['take', message.topic, from, opts]); return { ok: true }; };
  await helper.load(withPlugin(hub), [{ id: 'tabB', type: 'tab', label: 'B' }, { id: 'out', type: 'ps out', z: 'tabB', name: '', tab: 'tab-2', wires: [] }]);
  assert.deepEqual(hub.calls, [['join', 'tab-2', 'out'], ['live', 'out']]);
  const node = helper.getNode('out');
  node.receive({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } } });
  node.receive({ topic: 'release' });
  await settle();
  assert.deepEqual(hub.calls.slice(2), [
    ['take', 'ps/local/arm/state', 'mqtt', { retained: false, source: 'out', tab: 'tab-2' }],
    ['release', 'out'],
  ]);
  await helper.unload();
  assert.deepEqual(hub.calls.slice(-2).sort(), [['leave', 'tab-2', 'out'], ['unlive', 'out']].sort());
});

test('ps out whose tab was removed takes nothing into the pane and says so in red', async () => {
  const hub = stubHub();
  (hub as any).take = (message: any, from: string, opts: any) => { hub.calls.push(['take', message.topic, from, opts]); return opts.tab === null ? { ok: false, reason: 'no-tab' } : { ok: true }; };
  await helper.load(withPlugin(hub), [{ id: 'tabB', type: 'tab', label: 'B' }, { id: 'out', type: 'ps out', z: 'tabB', name: '', tab: 'tab-gone', wires: [] }]);
  const node = helper.getNode('out');
  const seen = statuses(node);
  node.receive({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 1 } } });
  await settle();
  assert.deepEqual(hub.calls.at(-1), ['take', 'ps/local/arm/state', 'mqtt', { retained: false, source: 'out', tab: null }]);
  assert.deepEqual(seen.at(-1), { fill: 'red', shape: 'ring', text: 'ペインのタブがありません（ノードを開いてタブを選んでください）' });
});

// ---- a record handed in: opened and played in the pane ----

const walk = { schemaVersion: 3, name: 'walk', equipment: { site: { id: 'local' }, devices: [] }, traces: [] };

test('ps out plays msg.record with the pane\'s own play: its tab of the pane shown first, the position and the motion sent', async () => {
  const hub = stubHub();
  const actions = stubActions();
  await helper.load(withPlugin(hub, actions), [{ id: 'tabA', type: 'tab', label: 'A' }, { id: 'out', type: 'ps out', z: 'tabA', name: '', tab: 'tab-3', wires: [] }]);
  const node = helper.getNode('out');
  const seen = statuses(node);
  node.receive({ topic: 'anything', record: walk });
  await settle();
  assert.deepEqual(actions.played, [{ record: walk, file: 'walk', position: true, motion: true }]);
  assert.deepEqual(hub.calls.filter((c) => c[0] === 'show'), [['show', 'tab-3']]);
  assert.deepEqual(hub.pushed, [], 'nothing taken as MQTT');
  assert.deepEqual(seen.at(-1), { fill: 'green', shape: 'dot', text: 'walk を再生しています' });
});

test('ps out plays a PS.com record by ref, an episode of a trial, or the same under payload; loop, speed, position and motion go with it', async () => {
  const hub = stubHub();
  const actions = stubActions();
  await helper.load(withPlugin(hub, actions), outFlow());
  const node = helper.getNode('out');
  node.receive({ ref: 'ada/walk:2' });
  node.receive({ trial: 'pick', episode: 3 });
  node.receive({ payload: { ref: 'ada/walk', loop: true, speed: 2 } });
  node.receive({ topic: 'go', payload: { trial: 'pick', episode: 0 }, motion: false });
  await settle();
  assert.deepEqual(actions.played, [
    { ref: 'ada/walk:2', position: true, motion: true },
    { trial: 'pick', episode: 3, position: true, motion: true },
    { ref: 'ada/walk', loop: true, speed: 2, position: true, motion: true },
    { trial: 'pick', episode: 0, position: true, motion: false },
  ]);
});

test('ps out plays the record file ps trial hands on (msg.record a path), named by its file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ps-out-'));
  const file = join(dir, 'episode-0003.json');
  const { name: _n, ...unnamed } = walk;
  writeFileSync(file, JSON.stringify(unnamed));
  const hub = stubHub();
  const actions = stubActions();
  await helper.load(withPlugin(hub, actions), outFlow());
  const node = helper.getNode('out');
  const seen = statuses(node);
  node.on('call:error', () => {});
  node.receive({ topic: 'trial/episode', payload: { episode: 3, result: 'fail' }, record: file });
  await settle();
  assert.deepEqual(actions.played, [{ record: unnamed, file: 'episode-0003.json', position: true, motion: true }]);
  node.receive({ record: join(dir, 'missing.json') });
  await settle();
  assert.equal(actions.played.length, 1);
  assert.deepEqual(seen.at(-1), { fill: 'red', shape: 'ring', text: '記録を読み込めませんでした' });
});

for (const [lang, words] of [
  ['ja', ['PS.com の記録が見つかりませんでした（ada/none）', 'PS.com に接続できませんでした', 'その試験の回は見つかりませんでした']],
  ['en-US', ['The PS.com record was not found (ada/none)', 'PS.com could not be reached', 'That episode of a trial was not found']],
] as const) {
  test(`ps out says a refused play in the ${lang} catalog's words, red`, async () => {
    const fails = [
      new Answer(404, { ja: `${PLAIN.notFound.ja}（ada/none）`, en: `${PLAIN.notFound.en} (ada/none)` }, 'not-found'),
      new Answer(503, PLAIN.offline.ja, 'offline'),
      new Answer(400, PLAIN.noEpisode.ja, 'no-record'),
    ];
    const asked = [{ ref: 'ada/none' }, { ref: 'ada/walk' }, { trial: 'pick', episode: 99 }];
    for (const [i, fail] of fails.entries()) {
      const hub = stubHub();
      await helper.load(withPlugin(hub, stubActions(fail), lang), outFlow());
      const node = helper.getNode('out');
      const seen = statuses(node);
      const errors: unknown[] = [];
      node.on('call:error', (e: unknown) => errors.push(e));
      node.receive(asked[i]);
      await settle();
      assert.deepEqual(seen.at(-1), { fill: 'red', shape: 'ring', text: words[i] });
      assert.equal(errors.length, 1, 'a catch node can hear it');
      await helper.unload();
    }
  });
}
