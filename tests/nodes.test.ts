// The ps in node, run in node-red-node-test-helper: what the pane gives out, on its two outputs. The
// helper loads no plugins, so each test gives the node a stub hub through
// RED.plugins.get('physical-sandbox') (or none, to see what the node does without the plugin).
import { test, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import psInNode from '../src/nodes/ps-in.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';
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
  const playedListeners = new Set<(message: any) => void>();
  const cameListeners = new Set<(message: any) => void>();
  return {
    pushed,
    listeners,
    handListeners,
    playedListeners,
    onHand(listener: (message: any) => void) {
      handListeners.add(listener);
      return () => { handListeners.delete(listener); };
    },
    hand(message: any) { for (const listener of handListeners) listener(message); },
    onPlayed(listener: (message: any) => void) {
      playedListeners.add(listener);
      return () => { playedListeners.delete(listener); };
    },
    played(message: any) { for (const listener of playedListeners) listener(message); },
    cameListeners,
    onCame(listener: (message: any) => void) {
      cameListeners.add(listener);
      return () => { cameListeners.delete(listener); };
    },
    came(message: any) { for (const listener of cameListeners) listener(message); },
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
  return [psInNode].map((fn) => (red: any) => {
    red._ = catalogUnderscore(lang);
    red.plugins.get = (id: string) => (id === 'physical-sandbox' && hub ? { type: 'physical-sandbox', hub } : undefined);
    return fn(red);
  });
}

const tick = () => new Promise((done) => setImmediate(done));
async function settle(): Promise<void> { for (let i = 0; i < 5; i += 1) await tick(); }

/** Everything the helper node at `id` is sent. */
function statuses(node: any): any[] {
  const seen: any[] = [];
  const original = node.status.bind(node);
  node.status = (s: any) => { seen.push(s); return original(s); };
  return seen;
}

function collect(id: string): any[] {
  const got: any[] = [];
  helper.getNode(id).on('input', (msg: any) => got.push(msg));
  return got;
}

/** What the test helper saw node `id` given through `method` (status, warn), in order: deploy-time calls too. */
function calls(method: 'status' | 'warn', id: string): any[] {
  return (helper as any)._NodePrototype[method].getCalls().filter((c: any) => c.thisValue?.id === id).map((c: any) => c.args[0]);
}

// ---- ps in: what the pane gives out; no input ----

test('ps in sends the states of a record the pane plays on its first output, as MQTT\'s, marked from: record, whatever site an older flow set on it', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), [
    { id: 'in', type: 'ps in', name: '', wires: [['out'], ['events']] },
    { id: 'older', type: 'ps in', name: '', site: 'yard', wires: [['olderOut'], []] },
    { id: 'out', type: 'helper' }, { id: 'events', type: 'helper' }, { id: 'olderOut', type: 'helper' },
  ]);
  const out = collect('out');
  const events = collect('events');
  const olderOut = collect('olderOut');
  const state = { topic: 'ps/local/arm/state', payload: { at: 1000, joints: { j: 0.5 } } };
  hub.played(state);
  await settle();
  assert.deepEqual(out.map((m) => ({ topic: m.topic, payload: m.payload, from: m.from })), [
    { topic: 'ps/local/arm/state', payload: { at: 1000, joints: { j: 0.5 } }, from: 'record' },
  ]);
  assert.notEqual(out[0].payload, state.payload, 'each node sends a copy of the payload');
  assert.equal(events.length, 0);
  assert.deepEqual(olderOut.map((m) => m.topic), ['ps/local/arm/state'], 'the site an older flow set is not a filter any more');
  await helper.unload();
  assert.equal(hub.playedListeners.size, 0, 'a node that is closed stops hearing');
});

test('ps in sends what a ps out or the agent brought into the pane on its first output, marked from: flow or from: agent', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), [
    { id: 'in', type: 'ps in', name: '', wires: [['out'], ['events']] },
    { id: 'out', type: 'helper' }, { id: 'events', type: 'helper' },
  ]);
  const out = collect('out');
  const events = collect('events');
  const state = { topic: 'ps/local/scout-1/state', payload: { at: 1000, position: [1, 2, 0], yaw: 0.5 }, from: 'flow' };
  hub.came(state);
  hub.came({ topic: 'ps/local/scout-1/state', payload: { at: 1100, position: [1, 3, 0] }, from: 'agent' });
  await settle();
  assert.deepEqual(out.map((m) => ({ topic: m.topic, payload: m.payload, from: m.from })), [
    { topic: 'ps/local/scout-1/state', payload: { at: 1000, position: [1, 2, 0], yaw: 0.5 }, from: 'flow' },
    { topic: 'ps/local/scout-1/state', payload: { at: 1100, position: [1, 3, 0] }, from: 'agent' },
  ]);
  assert.notEqual(out[0].payload, state.payload, 'the node sends a copy of the payload');
  assert.equal(events.length, 0);
  await helper.unload();
  assert.equal(hub.cameListeners.size, 0, 'a node that is closed stops hearing');
});

test('ps in takes no input: a message sent to it reaches neither the hub nor its outputs, and it says nothing', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), [
    { id: 'in', type: 'ps in', name: '', wires: [['out'], ['events']] },
    { id: 'out', type: 'helper' }, { id: 'events', type: 'helper' },
  ]);
  const out = collect('out');
  const events = collect('events');
  helper.getNode('in').receive({ topic: 'ps/local/arm/state', payload: { at: 1, joints: { j: 0.5 } } });
  await settle();
  assert.deepEqual(hub.pushed, []);
  assert.deepEqual([out.length, events.length], [0, 0]);
  assert.deepEqual(calls('warn', 'in'), []);
  assert.deepEqual(calls('status', 'in'), []);
});

test('ps in without the plugin says so with a red status', async () => {
  await helper.load(withHub(null), [{ id: 'in', type: 'ps in', name: '', wires: [[], []] }]);
  assert.deepEqual(calls('status', 'in').at(-1), { fill: 'red', shape: 'ring', text: 'プラグインが読み込まれていません' });
});

test('a ps in of an older flow whose site is no site name works as any other and says nothing in red', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), [
    { id: 'in', type: 'ps in', name: '', site: 'a/b', wires: [['out'], ['events']] },
    { id: 'out', type: 'helper' }, { id: 'events', type: 'helper' },
  ]);
  const events = collect('events');
  hub.emit({ topic: 'ps/local/a/event', payload: { at: 1000, event: 'hit', with: 'b' } });
  await settle();
  assert.equal(events.length, 1);
  assert.deepEqual(calls('status', 'in').filter((s) => s?.fill === 'red'), []);
});

test('a ps in sends the hub\'s hit on its second output, whatever site an older flow set on it', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), [
    { id: 'in', type: 'ps in', name: '', wires: [['out'], ['events']] },
    { id: 'older', type: 'ps in', name: '', site: 'yard', wires: [['olderOut'], ['olderEvents']] },
    { id: 'out', type: 'helper' },
    { id: 'events', type: 'helper' },
    { id: 'olderOut', type: 'helper' },
    { id: 'olderEvents', type: 'helper' },
  ]);
  const out = collect('out');
  const events = collect('events');
  const olderOut = collect('olderOut');
  const olderEvents = collect('olderEvents');
  const hit = { topic: 'ps/local/a/event', payload: { at: 1000, event: 'hit', with: 'b' } };
  hub.emit(hit);
  await settle();
  assert.notEqual(events[0]?.payload, hit.payload, 'each node sends a copy of the payload');
  assert.deepEqual(events.map((m) => ({ topic: m.topic, payload: m.payload })), [
    { topic: 'ps/local/a/event', payload: { at: 1000, event: 'hit', with: 'b' } },
  ]);
  assert.equal(out.length, 0, 'not on the first output');
  assert.deepEqual(olderEvents.map((m) => m.topic), ['ps/local/a/event'], 'the site an older flow set is not a filter any more');
  assert.equal(olderOut.length, 0);
  // a node that is closed stops hearing the hub
  await helper.unload();
  assert.equal(hub.listeners.size, 0);
});

test('a ps in sends what the hand does in a pane on its first output, as MQTT\'s, marked from: pane, whatever site an older flow set on it', async () => {
  const hub = stubHub();
  await helper.load(withHub(hub), [
    { id: 'in', type: 'ps in', name: '', wires: [['out'], ['events']] },
    { id: 'older', type: 'ps in', name: '', site: 'yard', wires: [['olderOut'], ['olderEvents']] },
    { id: 'out', type: 'helper' },
    { id: 'events', type: 'helper' },
    { id: 'olderOut', type: 'helper' },
    { id: 'olderEvents', type: 'helper' },
  ]);
  const out = collect('out');
  const events = collect('events');
  const olderOut = collect('olderOut');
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
  assert.deepEqual(olderOut.map((m) => m.topic), ['ps/local/scout-1/state', 'ps/local/scout-1/event'], 'the site an older flow set is not a filter any more');
  assert.equal(hub.pushed.length, 0, 'the hub has it already: nothing is pushed back');
  await helper.unload();
  assert.equal(hub.handListeners.size, 0);
});

// ---- ps in on the scene of the pane's tab it names (2026-12-15) ----
const START = 1_000_000;

function flowHub() {
  const calls: any[] = [];
  const handListeners = new Set<(m: any) => void>();
  const eventListeners = new Set<(m: any) => void>();
  const hub = {
    calls,
    shown: 'tab-1' as string,
    hand(m: any) { for (const l of handListeners) l(m); },
    emit(m: any) { for (const l of eventListeners) l(m); },
    clock: fakeClock(START),
    scene: () => ({ site: 'rec-site' }),
    joinTab(tab: unknown, id: string) { calls.push(['join', tab, id]); return { id: () => (tab === 'tab-1' || tab === 'tab-2' ? tab : tab === '' || tab === undefined ? 'tab-1' : null), leave: () => { calls.push(['leave', tab, id]); } }; },
    showTab(id: string) { calls.push(['show', id]); return true; },
    shownTab: () => hub.shown,
    take(message: any, from: string, opts: any) { calls.push(['take', message.topic, from, opts]); return { ok: true }; },
    onHand(l: (m: any) => void) { handListeners.add(l); return () => { handListeners.delete(l); }; },
    onEvent(l: (m: any) => void) { eventListeners.add(l); return () => { eventListeners.delete(l); }; },
  };
  return hub;
}

const tabs = [{ id: 'tabA', type: 'tab', label: 'A' }, { id: 'tabB', type: 'tab', label: 'B' }];

test('a ps in joins the pane\'s tab it names (an older one names none: the leftmost) and leaves when it is closed', async () => {
  const hub = flowHub();
  await helper.load(withHub(hub), [...tabs, { id: 'in', type: 'ps in', z: 'tabA', name: '', tab: 'tab-2', wires: [['out'], []] }, { id: 'older', type: 'ps in', z: 'tabA', name: '', wires: [[], []] }, { id: 'out', type: 'helper', z: 'tabA' }]);
  assert.deepEqual(hub.calls.filter((c) => c[0] === 'join').sort(), [['join', 'tab-2', 'in'], ['join', undefined, 'older']].sort());
  await helper.unload();
  assert.ok(hub.calls.some((c) => c[0] === 'leave' && c[2] === 'in'));
});

test('a ps in whose tab was removed says so in red and sends nothing', async () => {
  const hub = flowHub();
  hub.shown = 'tab-1';
  await helper.load(withHub(hub), [...tabs, { id: 'in', type: 'ps in', z: 'tabA', name: '', tab: 'tab-7', wires: [['out'], ['events']] }, { id: 'out', type: 'helper', z: 'tabA' }, { id: 'events', type: 'helper', z: 'tabA' }]);
  const seen = statuses(helper.getNode('in'));
  const out = collect('out');
  hub.hand({ topic: 'ps/local/arm/state', payload: { at: 1, type: 'mover', position: [0, 0, 0], yaw: 0 } });
  await settle();
  assert.equal(out.length, 0);
  assert.deepEqual(seen.at(-1), { fill: 'red', shape: 'ring', text: 'ペインのタブがありません（ノードを開いてタブを選んでください）' });
});

test('a ps in sends on the hand\'s messages and the hits only while its own tab of the pane is the one shown', async () => {
  const hub = flowHub();
  await helper.load(withHub(hub), [...tabs,
    { id: 'in', type: 'ps in', z: 'tabA', name: '', tab: 'tab-2', wires: [['out'], ['events']] },
    { id: 'out', type: 'helper', z: 'tabA' }, { id: 'events', type: 'helper', z: 'tabA' }]);
  const out = collect('out');
  const events = collect('events');
  const moved = { topic: 'ps/local/arm/state', payload: { at: 1, type: 'mover', position: [0, 0, 0], yaw: 0 } };
  const hit = { topic: 'ps/local/arm/event', payload: { at: 1, event: 'hit', with: 'b' } };
  hub.hand(moved);
  hub.emit(hit);
  await settle();
  assert.deepEqual([out.length, events.length], [0, 0], 'tab 1 is shown: they are its robots');
  hub.shown = 'tab-2';
  hub.hand(moved);
  hub.emit(hit);
  await settle();
  assert.deepEqual([out.length, events.length], [1, 1]);
});
