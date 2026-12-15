// A round trip through a real broker: a record's states → `mqtt out` → aedes → `mqtt in` → `ps out` →
// the hub, with Node-RED's own MQTT nodes, for each Output setting of `mqtt in` (an object, text, a
// Buffer); and with a real hub, a record the pane plays, out of `ps in` and back through the broker,
// is not kept as live.
import { test, after, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { Aedes } from 'aedes';
import psInNode from '../src/nodes/ps-in.js';
import psOutNode from '../src/nodes/ps-out.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub, realClock, validMessage } from '../src/plugin/hub.js';
import { recordToMessages } from '../src/core/stream.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeRed } from './helpers/fake-red.js';

const require = createRequire(import.meta.url);
const helper = require('node-red-node-test-helper');
const mqttNode = require(require.resolve('@node-red/nodes/core/network/10-mqtt.js', { paths: [require.resolve('node-red')] }));

let broker: Aedes;
let server: Server;
let port: number;

before(async () => {
  helper.init(require.resolve('node-red'));
  broker = await Aedes.createBroker();
  server = createServer(broker.handle);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => { await helper.unload(); });

after(async () => {
  await new Promise<void>((done) => broker.close(() => done()));
  await new Promise<void>((done) => server.close(() => done()));
});

/** The nodes (with `hub` as the plugin's) and the flow: mqtt out → broker → mqtt in → ps out, and a helper beside it. */
function roundTrip(hub: unknown, datatype: string) {
  const nodes = [mqttNode, psInNode, psOutNode].map((fn) => (red: any) => {
    red.plugins.get = (id: string) => (id === 'physical-sandbox' ? { type: 'physical-sandbox', hub } : undefined);
    return fn(red);
  });
  return [nodes, [
    { id: 'b', type: 'mqtt-broker', broker: '127.0.0.1', port: String(port), clientid: '', autoConnect: true, usetls: false, protocolVersion: '4', keepalive: '60', cleansession: true },
    { id: 'out', type: 'mqtt out', broker: 'b', topic: '', qos: '0', retain: '', wires: [] },
    { id: 'in', type: 'mqtt in', broker: 'b', topic: 'ps/#', qos: '0', datatype, inputs: 0, wires: [['psout', 'seen']] },
    { id: 'psout', type: 'ps out', site: '', wires: [] },
    { id: 'seen', type: 'helper' },
  ]] as const;
}

const record = {
  schemaVersion: 3,
  frame: { frameId: 'site', up: '+Y', unit: 'm' },
  equipment: {
    site: { id: 'local' },
    devices: [
      { id: 'arm', product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } },
      { id: 'box', type: 'item', parent: 'site', pose: { xyz: [1, 0, 0], rpy: [0, 0, 0] } },
    ],
  },
  names: { arm: 'arm', box: 'box' },
  traces: [
    // as a record is written (a trace starts at t = 0; position, yaw, joints), so saving its own stream over it changes nothing
    { deviceId: 'arm', samples: [{ t: 0, joints: { j: 0 } }, { t: 0.05, joints: { j: 0.5 } }, { t: 0.1, position: [0.1, 0, 0], yaw: 0.2, joints: { j: 1 } }] },
    { deviceId: 'box', samples: [{ t: 0, position: [1, 0, 0.2] }] },
  ],
  markers: [],
  routes: [],
};

for (const datatype of ['auto-detect', 'utf8', 'buffer']) {
  test(`a record's states → mqtt out → broker → mqtt in (${datatype}) → ps out: the hub gets the same states`, { timeout: 10_000 }, async () => {
    const pushed: { message: any; from: string; retained?: boolean }[] = [];
    const hub = {
      clock: realClock,
      scene: () => ({ site: 'local' }),
      onEvent: () => () => {},
      push(message: unknown, from: string, opts?: { retained?: boolean }) {
        pushed.push({ message: validMessage(message), from, retained: opts?.retained });
        return true;
      },
    };
    const subscribed = new Promise<void>((done) => broker.once('subscribe', () => done()));
    await helper.load(...roundTrip(hub, datatype));
    await subscribed;
    const seen: any[] = [];
    helper.getNode('seen').on('input', (msg: any) => seen.push(msg));
    const sent = recordToMessages(record, { site: 'local' }).messages.map(({ topic, payload }) => ({ topic, payload }));
    for (const message of sent) helper.getNode('out').receive(structuredClone(message));

    for (let i = 0; i < 200 && (pushed.filter((p) => p.from === 'mqtt').length < 4 || seen.length < 4); i += 1) await new Promise((done) => setTimeout(done, 10));
    const played = sent.map((m) => validMessage(m));
    const heard = pushed.filter((p) => p.from === 'mqtt');
    assert.equal(played.length, 4);
    assert.deepEqual(heard.map((p) => p.message), played, 'the same messages, in the same order');
    assert.deepEqual(heard.map((p) => p.retained), [false, false, false, false]);
    assert.equal(seen.length, 4, 'and out of mqtt in');
    const kind = datatype === 'buffer' ? 'buffer' : datatype === 'utf8' ? 'string' : 'object';
    assert.ok(seen.every((m) => (kind === 'buffer' ? Buffer.isBuffer(m.payload) : typeof m.payload === kind)), `${kind} payloads`);
  });
}

test('a record the pane plays goes out of ps in, through the broker and back into ps out: it moves the pane but is not kept twice', { timeout: 20_000 }, async () => {
  const userDir = mkdtempSync(join(tmpdir(), 'ps-broker-'));
  const settings = readSettings({ localMachineDirs: [] }, { userDir, env: {} });
  const red = fakeRed({ userDir });
  const hub = createHub(red.RED, { userDir, settings, pollMs: 0 });
  try {
    const nodes = [mqttNode, psInNode, psOutNode].map((fn) => (r: any) => {
      r.plugins.get = (id: string) => (id === 'physical-sandbox' ? { type: 'physical-sandbox', hub } : undefined);
      return fn(r);
    });
    const subscribed = new Promise<void>((done) => broker.once('subscribe', () => done()));
    await helper.load(nodes, [
      { id: 'b', type: 'mqtt-broker', broker: '127.0.0.1', port: String(port), clientid: '', autoConnect: true, usetls: false, protocolVersion: '4', keepalive: '60', cleansession: true },
      { id: 'psin', type: 'ps in', site: '', wires: [['pub'], []] },
      { id: 'pub', type: 'mqtt out', broker: 'b', topic: '', qos: '0', retain: '', wires: [] },
      { id: 'sub', type: 'mqtt in', broker: 'b', topic: 'ps/#', qos: '0', datatype: 'auto-detect', inputs: 0, wires: [['psout', 'seen']] },
      { id: 'psout', type: 'ps out', site: '', wires: [] },
      { id: 'seen', type: 'helper' },
    ]);
    await subscribed;
    const seen: any[] = [];
    helper.getNode('seen').on('input', (msg: any) => seen.push(msg));
    hub.open(record, { file: 'walk', record });
    const recorded = hub.status().recorded;
    const buffer = hub.streamBuffer();
    hub.play(record);
    for (let i = 0; i < 300 && seen.length < 4; i += 1) await new Promise((done) => setTimeout(done, 10));
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(seen.length, 4, 'every played state went out of ps in and came back');
    assert.ok(seen.every((m) => m.topic.startsWith('ps/local/')));
    assert.equal(hub.status().recorded, recorded, 'the echoes are not kept');
    assert.deepEqual(hub.streamBuffer(), buffer, 'the opened record\'s states, on its own time');
  } finally {
    hub.close();
    await red.close();
  }
});
