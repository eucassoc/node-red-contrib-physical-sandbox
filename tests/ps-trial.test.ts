// `ps trial`: starts psbx's trial (`psbx sim trial run --json`) as a child process and sends each
// episode on as it ends. A stand-in for psbx prints what psbx prints.
import { test, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import psTrialNode, { trialArgs } from '../src/nodes/ps-trial.js';
import { readCatalog } from './helpers/node-catalog.js';

const require = createRequire(import.meta.url);
const helper = require('node-red-node-test-helper');

before(() => helper.init(require.resolve('node-red')));
afterEach(async () => { await helper.unload(); });

/** A program that answers as `psbx sim trial run --json` does: writes its arguments down, then `body`. */
function fakePsbx(body: string): { command: string; argsFile: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ps-trial-'));
  const argsFile = join(dir, 'args.json');
  const command = join(dir, 'psbx');
  writeFileSync(command, `#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
const out = process.argv[process.argv.indexOf('--out') + 1];
const line = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
${body}
`);
  chmodSync(command, 0o755);
  return { command, argsFile, dir };
}

function withWords(lang: 'en-US' | 'ja' = 'ja', hub?: unknown) {
  const catalog = readCatalog('ps-trial', lang);
  return [(red: any) => {
    if (hub) red.plugins.get = (id: string) => (id === 'physical-sandbox' ? { type: 'physical-sandbox', hub } : undefined);
    red._ = (key: string, opts: Record<string, unknown> = {}) => {
      let at: any = catalog;
      for (const part of key.split('.')) at = at?.[part];
      return typeof at === 'string' ? at.replace(/__(\w+)__/g, (_: string, name: string) => String(opts[name] ?? '')) : key;
    };
    return psTrialNode(red);
  }];
}

const flow = (extra: Record<string, unknown>) => [
  { id: 'trial', type: 'ps trial', name: '', field: 'cell', policy: 'pose', episodes: 2, seed: 5, vary: '', task: '', outDir: '', command: 'psbx', wires: [['episodes'], ['done']], ...extra },
  { id: 'episodes', type: 'helper' }, { id: 'done', type: 'helper' },
];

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
async function until(what: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 20));
  }
}

test('the arguments of the trial are the node\'s settings, and a message\'s win over them', () => {
  const config = { field: 'cell', policy: 'pose', episodes: 20, seed: 3, vary: '{"box-1": {"dy": [0, 0.02]}}', task: '/t/rules.task.json' };
  assert.deepEqual(trialArgs(config, {}, '/out/pick'), ['sim', 'trial', 'run', '--json', '--field', 'cell', '--policy', 'pose',
    '--episodes', '20', '--seed', '3', '--out', '/out/pick', '--vary', '{"box-1": {"dy": [0, 0.02]}}', '--task', '/t/rules.task.json']);
  assert.deepEqual(trialArgs(config, { episodes: 5, seed: 9, vary: { 'box-1': { dx: 0.01 } }, policy: 'ada/policy' }, '/o').slice(7),
    ['ada/policy', '--episodes', '5', '--seed', '9', '--out', '/o', '--vary', '{"box-1":{"dx":0.01}}', '--task', '/t/rules.task.json']);
  // nothing varied and no rules: neither argument
  assert.deepEqual(trialArgs({ field: 'cell', policy: 'pose', episodes: 1, seed: 0, vary: '', task: '' }, {}, '/o').slice(-2), ['--out', '/o']);
  assert.throws(() => trialArgs({ ...config, episodes: 0 }, {}, '/o'), /episodes/);
  assert.throws(() => trialArgs({ ...config, vary: '{box' }, {}, '/o'), /vary/);
});

test('ps trial sends each episode as it ends with the path of its record, then the summary', async () => {
  const fake = fakePsbx(`
line({ episode: 0, seed: 5, result: 'success', reason: null, durationS: 7.4, record: 'episodes/0000.record.json' });
line({ episode: 1, seed: 6, result: 'fail', reason: 'dropped', durationS: 6.4, record: 'episodes/0001.record.json' });
line({ summary: { episodes: 2, success: 1, fail: 1, unknown: 0, out } });`);
  await helper.load(withWords(), flow({ command: fake.command, outDir: fake.dir, name: 'pick' }));
  const [episodes, done] = [collect('episodes'), collect('done')];
  const node = helper.getNode('trial');
  const seen = statuses(node);
  node.receive({ payload: 'start' });
  await until(() => done.length === 1);
  const out = done[0].payload.out;
  assert.match(out, /pick-\d{8}-\d{6}$/, 'a new folder each start, under the folder given');
  assert.ok(out.startsWith(fake.dir));
  assert.deepEqual(episodes.map((m) => [m.payload.episode, m.payload.result, m.record, m.topic]), [
    [0, 'success', join(out, 'episodes/0000.record.json'), 'trial/episode'],
    [1, 'fail', join(out, 'episodes/0001.record.json'), 'trial/episode']]);
  assert.deepEqual(done[0].payload, { episodes: 2, success: 1, fail: 1, unknown: 0, out });
  const args = JSON.parse(readFileSync(fake.argsFile, 'utf8'));
  assert.deepEqual(args.slice(0, 12), ['sim', 'trial', 'run', '--json', '--field', 'cell', '--policy', 'pose', '--episodes', '2', '--seed', '5']);
  assert.ok(seen.some((s) => s.text === '回 1/2（できた 1）'), JSON.stringify(seen));
  assert.deepEqual(seen.at(-1), { fill: 'green', shape: 'ring', text: '終了 2 回（できた 1・できなかった 1・分からない 0）' });
});

test('ps trial says how to get psbx when it is not there, and what psbx said when it fails', async () => {
  await helper.load(withWords(), flow({ command: '/no/such/psbx' }));
  const node = helper.getNode('trial');
  const seen = statuses(node);
  node.receive({ payload: 'start' });
  await until(() => seen.some((s) => s.fill === 'red'));
  assert.equal(seen.at(-1).text, 'psbx が見つかりません（pip install \'physical-sandbox[sim]\'）');
  await helper.unload();
  const fake = fakePsbx(`process.stderr.write("psbx: no field 'desk': there is cell\\n"); process.exit(2);`);
  await helper.load(withWords('en-US'), flow({ command: fake.command, outDir: fake.dir }));
  const again = helper.getNode('trial');
  const said = statuses(again);
  again.receive({ payload: 'start' });
  await until(() => said.some((s) => s.fill === 'red'));
  assert.equal(said.at(-1).text, "psbx: no field 'desk': there is cell");
});

test('stop ends the trial, a second start while one runs is refused, and a payload that is no command is warned of', async () => {
  const fake = fakePsbx(`
line({ episode: 0, seed: 5, result: 'success', reason: null, durationS: 7.4, record: 'episodes/0000.record.json' });
setTimeout(() => {}, 60000);`);
  await helper.load(withWords(), flow({ command: fake.command, outDir: fake.dir }));
  const [episodes, done] = [collect('episodes'), collect('done')];
  const node = helper.getNode('trial');
  const seen = statuses(node);
  node.receive({ payload: 'start' });
  await until(() => episodes.length === 1);
  node.receive({ payload: 'start' });
  node.receive({ payload: 'dance' });
  node.receive({ payload: 'stop' });
  await until(() => seen.some((s) => s.text === '止めました（1 回まで）'));
  assert.equal(done.length, 0, 'a stopped trial has no summary');
  assert.equal(episodes.length, 1);
});

test('a deployed ps trial tells the hub its folder (the one set, else the default), and takes it away when it closes', async () => {
  const used: string[][] = [];
  const hub = {
    useTrialFolder(id: string, folder: string) {
      used.push(['use', id, folder]);
      return () => { used.push(['leave', id, folder]); };
    },
  };
  const dir = mkdtempSync(join(tmpdir(), 'ps-trial-'));
  await helper.load(withWords('ja', hub), [
    ...flow({ outDir: dir }),
    { id: 'plain', type: 'ps trial', name: '', field: 'cell', policy: 'pose', episodes: 1, seed: 0, vary: '', task: '', outDir: '', command: 'psbx', wires: [[], []] },
  ]);
  const uses = new Map(used.filter(([what]) => what === 'use').map(([, id, folder]) => [id, folder]));
  assert.deepEqual([...uses.keys()].sort(), ['plain', 'trial']);
  assert.equal(uses.get('trial'), dir);
  assert.ok(uses.get('plain')!.endsWith(join('physical-sandbox', 'trials')), uses.get('plain'));
  await helper.unload();
  assert.deepEqual(used.filter(([what]) => what === 'leave').map(([, id]) => id).sort(), ['plain', 'trial']);
});

test('a ps trial with no hub (the plugin not loaded) still runs', async () => {
  await helper.load(withWords(), flow({}));
  assert.ok(helper.getNode('trial'));
});
