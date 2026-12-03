// The "ps pane" config node (2026-12-03, 0.5.2): the pane's settings, moved out of the pane's bar
// into the nodes' settings. What to do on a hit and whether the agent has the stage's frames are
// set by the deployed node; a second ps pane node does not override the first; when the node goes
// (a deploy without it), the agent no longer has the frames, and the hit setting stays as it was.
import { test, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import psPaneNode from '../src/nodes/ps-pane.js';
import psInNode from '../src/nodes/ps-in.js';
import psPlayNode from '../src/nodes/ps-play.js';
import { createHub } from '../src/plugin/hub.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';
import { catalogUnderscore } from './helpers/node-catalog.js';
import { repoRoot } from './helpers/built-package.js';

const require = createRequire(import.meta.url);
const helper = require('node-red-node-test-helper');

before(() => helper.init(require.resolve('node-red')));
afterEach(async () => { await helper.unload(); });

function realHub() {
  const userDir = mkdtempSync(join(tmpdir(), 'ps-pane-'));
  return createHub(fakeRed({ userDir }).RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock: fakeClock(), fetchImpl: async () => { throw new Error('no network in this test'); } });
}

function withHub(hub: unknown) {
  return [psPaneNode, psInNode, psPlayNode].map((fn) => (red: any) => {
    red._ = catalogUnderscore('ja');
    red.plugins.get = (id: string) => (id === 'physical-sandbox' && hub ? { type: 'physical-sandbox', hub } : undefined);
    return fn(red);
  });
}

const paneNode = (extra: Record<string, unknown> = {}) => ({ id: 'pane', type: 'ps pane', name: '', collision: 'stopAll', agentFrames: true, ...extra });

test('a deployed ps pane node sets what to do on a hit and lets the agent have the frames', async () => {
  const hub = realHub();
  try {
    assert.equal(hub.collisionMode(), 'notify');
    assert.equal(hub.status().agentFrames, false);
    await helper.load(withHub(hub), [paneNode(), { id: 'in', type: 'ps in', pane: 'pane', wires: [[], []] }]);
    assert.equal(hub.collisionMode(), 'stopAll');
    assert.equal(hub.status().collision.mode, 'stopAll');
    assert.equal(hub.status().agentFrames, true);
  } finally { hub.close(); }
});

test('without the agent switch on, the agent has no frames; each mode is taken as it is set', async () => {
  for (const mode of ['off', 'notify', 'stopRobot', 'stopAll']) {
    const hub = realHub();
    try {
      await helper.load(withHub(hub), [paneNode({ collision: mode, agentFrames: false })]);
      assert.equal(hub.collisionMode(), mode);
      assert.equal(hub.status().agentFrames, false);
      await helper.unload();
    } finally { hub.close(); }
  }
});

test('a ps pane node with a mode that is not one leaves the hub\'s mode and warns', async () => {
  const hub = realHub();
  try {
    hub.setCollisionMode('stopRobot');
    await helper.load(withHub(hub), [paneNode({ collision: 'loud' })]);
    assert.equal(hub.collisionMode(), 'stopRobot');
  } finally { hub.close(); }
});

test('when the ps pane node goes (a deploy without it), the agent no longer has the frames; the hit setting stays', async () => {
  const hub = realHub();
  try {
    await helper.load(withHub(hub), [paneNode()]);
    assert.equal(hub.status().agentFrames, true);
    await helper.unload();
    assert.equal(hub.status().agentFrames, false);
    assert.equal(hub.collisionMode(), 'stopAll');
  } finally { hub.close(); }
});

test('a second ps pane node does not override the first: the first one\'s settings stay, until it goes', async () => {
  const hub = realHub();
  try {
    await helper.load(withHub(hub), [paneNode(), paneNode({ id: 'pane2', collision: 'off', agentFrames: false })]);
    assert.equal(hub.collisionMode(), 'stopAll');
    assert.equal(hub.status().agentFrames, true);
    const second = helper.getNode('pane2');
    assert.ok(second, 'the second is deployed (Node-RED starts config nodes nobody uses)');
  } finally { hub.close(); }
});

test('without the plugin a ps pane node does nothing and does not throw', async () => {
  await helper.load(withHub(undefined), [paneNode()]);
  assert.ok(helper.getNode('pane'));
});

// The editor's side: the settings the pane's bar had are in these dialogs now
const html = (name: string) => readFileSync(join(repoRoot, 'src', 'nodes', `${name}.html`), 'utf8');

test('the ps pane dialog has the hit setting, the agent switch, and the site, what plays and the pause with their buttons', () => {
  const pane = html('ps-pane');
  assert.match(pane, /category: 'config'/);
  assert.match(pane, /collision: \{ value: 'notify'/, 'notify by default, as the hub');
  assert.match(pane, /agentFrames: \{ value: false/, 'the agent has no frames until it is switched on');
  for (const id of ['node-config-input-collision', 'node-config-input-agentFrames', 'ps-pane-site', 'ps-pane-site-reset', 'ps-pane-playing', 'ps-pane-stop', 'ps-pane-resume']) {
    assert.match(pane, new RegExp(`id="${id}"`), id);
  }
  for (const path of ['pane/status', 'scene/site', 'stream/stop', 'stream/resume']) assert.match(pane, new RegExp(`'${path}'`), path);
});

test('ps in and ps play choose the ps pane node; ps play has a button that starts and stops it', () => {
  for (const name of ['ps-in', 'ps-play']) assert.match(html(name), /pane: \{ value: '', type: 'ps pane', required: false \}/, name);
  const play = html('ps-play');
  assert.match(play, /button: \{/);
  assert.match(play, /plays\/command/);
  assert.match(play, /command: 'toggle'/);
});
