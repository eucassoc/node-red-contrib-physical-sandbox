// The episodes of the trials run by `ps trial` (or by psbx): read from the hub's trial folders by the
// rules of psbx's hub/trials.py. Tests for src/plugin/trials.ts and the hub's trial folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { episodeRecord, listEpisodes, NoEpisode } from '../src/plugin/trials.js';
import { createHub } from '../src/plugin/hub.js';
import { readSettings } from '../src/plugin/settings.js';
import { fakeClock, fakeRed } from './helpers/fake-red.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'ps-trials-'));

const RECORD = {
  schemaVersion: 3, frame: { frameId: 'site', up: '+Y', unit: 'm' }, markers: [],
  equipment: { site: { id: 'local' }, devices: [{ id: 'arm', product: 'physical-sandbox/so101:1', owner: 'viewer', parent: 'site', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } }] },
  names: { arm: 'arm' },
  traces: [{ deviceId: 'arm', samples: [{ t: 0, joints: { j: 0 } }, { t: 1, joints: { j: 1 } }] }],
  routes: [],
};

type Line = Record<string, unknown> & { write?: boolean };

/** A trial folder `<folder>/<name>` as psbx writes it: episodes.jsonl and the recordings it names. */
function makeTrial(folder: string, name = 'pick', lines?: Line[]): string {
  const dir = join(folder, name);
  mkdirSync(join(dir, 'episodes'), { recursive: true });
  const given: Line[] = lines ?? [
    { episode: 0, seed: 7, result: 'success', reason: null, record: 'episodes/0000.record.json' },
    { episode: 1, seed: 8, result: 'fail', reason: 'dropped', record: 'episodes/0001.record.json' },
    { episode: 2, seed: 9, result: 'unknown', reason: null, record: 'episodes/0002.record.json' },
  ];
  writeFileSync(join(dir, 'episodes.jsonl'), given.map((line) => JSON.stringify(line) + '\n').join(''));
  for (const line of given) {
    if (line.write !== false && typeof line.record === 'string' && line.record.startsWith('episodes/')) {
      writeFileSync(join(dir, line.record), JSON.stringify(RECORD));
    }
  }
  return dir;
}

test('the episodes are listed by trial, then number, with how each ended (reason only when it did not succeed)', () => {
  const folder = tmp();
  makeTrial(folder, 'pick');
  makeTrial(folder, 'again', [{ episode: 0, seed: 1, result: 'success', reason: 'not said for a success', record: 'episodes/0000.record.json' }]);
  assert.deepEqual(listEpisodes([folder]), [
    { trial: 'again', episode: 0, result: 'success' },
    { trial: 'pick', episode: 0, result: 'success' },
    { trial: 'pick', episode: 1, result: 'fail', reason: 'dropped' },
    { trial: 'pick', episode: 2, result: 'unknown' },
  ]);
  assert.deepEqual(listEpisodes([join(folder, 'nothing')]), []);
  assert.deepEqual(listEpisodes([]), []);
});

test('an episode whose recording is gone, outside its trial, or whose line is not right is left out', () => {
  const folder = tmp();
  writeFileSync(join(folder, 'secret.record.json'), JSON.stringify(RECORD));
  const dir = makeTrial(folder, 'odd', [
    { episode: 0, seed: 1, result: 'success', record: 'episodes/0000.record.json', write: false },
    { episode: 1, seed: 1, result: 'success', record: '../secret.record.json' },
    { episode: 2, seed: 1, result: 'other', record: 'episodes/0002.record.json' },
    { episode: 'x', seed: 1, result: 'success', record: 'episodes/0003.record.json' },
    { episode: true, seed: 1, result: 'success', record: 'episodes/0005.record.json' },
    { episode: 6.5, seed: 1, result: 'success', record: 'episodes/0006.record.json' },
    { episode: 7, seed: 1, result: 'success', record: 7 },
    { episode: 8, seed: 1, result: 'success', record: 'episodes' },
    { episode: 4, seed: 1, result: 'success', record: 'episodes/0004.record.json' },
  ]);
  appendFileSync(join(dir, 'episodes.jsonl'), 'not json\n[1, 2]\n');
  assert.deepEqual(listEpisodes([folder]), [{ trial: 'odd', episode: 4, result: 'success' }]);
  assert.throws(() => episodeRecord([folder], 'odd', 1), NoEpisode);
});

test('an episode opens as a record of its own named after its trial, with where it came from', () => {
  const folder = tmp();
  makeTrial(folder);
  const record = episodeRecord([folder], 'pick', 1);
  assert.equal(record.name, 'pick #1');
  assert.deepEqual(record.source, { trial: 'pick', episode: 1, seed: 8, result: 'fail' });
  assert.deepEqual(record.traces, RECORD.traces);
  for (const [trial, episode] of [['pick', 9], ['nothing', 0], ['../pick', 0], ['a/pick', 0], ['a\\pick', 0], ['.', 0], ['..', 0], ['', 0], ['pick', '0'], ['pick', true], [3, 0]] as const) {
    assert.throws(() => episodeRecord([folder], trial, episode), NoEpisode, `${String(trial)} ${String(episode)}`);
  }
});

test('a recording that is not a record does not open', () => {
  const folder = tmp();
  const dir = makeTrial(folder, 'bad', [{ episode: 0, seed: 1, result: 'success', record: 'episodes/0000.record.json' }]);
  writeFileSync(join(dir, 'episodes/0000.record.json'), '[1, 2]');
  assert.throws(() => episodeRecord([folder], 'bad', 0), NoEpisode);
  writeFileSync(join(dir, 'episodes/0000.record.json'), '{not json');
  assert.throws(() => episodeRecord([folder], 'bad', 0), NoEpisode);
});

test('a trial of the same name in two folders: the first folder\'s is the one, the later one is left out', () => {
  const [first, second] = [tmp(), tmp()];
  makeTrial(first, 'pick', [{ episode: 0, seed: 1, result: 'success', record: 'episodes/0000.record.json' }]);
  makeTrial(second, 'pick', [{ episode: 5, seed: 2, result: 'fail', reason: 'late', record: 'episodes/0005.record.json' }]);
  makeTrial(second, 'aside', [{ episode: 0, seed: 3, result: 'unknown', record: 'episodes/0000.record.json' }]);
  assert.deepEqual(listEpisodes([first, second]), [
    { trial: 'aside', episode: 0, result: 'unknown' },
    { trial: 'pick', episode: 0, result: 'success' },
  ]);
  assert.equal(episodeRecord([first, second], 'pick', 0).source.seed, 1);
  assert.throws(() => episodeRecord([first, second], 'pick', 5), NoEpisode);
  assert.equal(episodeRecord([first, second], 'aside', 0).name, 'aside #0');
});

test('the hub knows the default trial folder first, then each ps trial node\'s folder while it is deployed', () => {
  const userDir = tmp();
  const hub = createHub(fakeRed({ userDir }).RED, { userDir, settings: readSettings({}, { userDir, env: {} }), clock: fakeClock(), fetchImpl: async () => { throw new Error('no network'); } });
  try {
    const own = join(userDir, 'physical-sandbox', 'trials');
    assert.deepEqual(hub.trialFolders(), [own]);
    const other = tmp();
    const leave = hub.useTrialFolder('n1', other);
    const same = hub.useTrialFolder('n2', own); // a node on the default folder adds nothing
    const twice = hub.useTrialFolder('n3', other);
    assert.deepEqual(hub.trialFolders(), [own, other]);
    leave();
    assert.deepEqual(hub.trialFolders(), [own, other], 'another node still uses it');
    twice();
    same();
    assert.deepEqual(hub.trialFolders(), [own]);
    assert.equal(hub.status().can.trials, true);
  } finally { hub.close(); }
});
