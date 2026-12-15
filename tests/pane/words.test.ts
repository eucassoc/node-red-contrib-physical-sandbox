// The pane's words (src/pane/words.ts): Japanese with its English beside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORDS } from '../../src/pane/words.js';
import { readCatalog } from '../helpers/node-catalog.js';

/** A key's words in one language, filled in (as the pane's `say` does). */
const fill = (language: 'ja' | 'en') => (key: keyof typeof WORDS, params: Record<string, unknown> = {}): string =>
  WORDS[key][language].replace(/\{(\w+)\}/g, (all, name) => (Object.hasOwn(params, name) ? String(params[name]) : all));
const ja = fill('ja');
const en = fill('en');


test('every word has its Japanese and its English, with the same {names} to fill', () => {
  const japanese = /[぀-ヿ一-鿿]/;
  const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [key, { ja: jp, en: english }] of Object.entries(WORDS)) {
    assert.ok(jp && english, key);
    assert.doesNotMatch(english, japanese, `${key}: the English has no Japanese`);
    assert.deepEqual(names(english), names(jp), `${key}: the same names`);
  }
});

test('a word is filled by name, and a name not given is left as it is', () => {
  assert.equal(ja('recording', { n: 3 }), '流れている動きを記録中（3 件）');
  assert.equal(en('recording', { n: 3 }), 'Recording the stream (3)');
  assert.equal(ja('unsent'), 'PS.com 未保存: {name}');
});

test('the words of a hit are the fixed ones', () => {
  const both = (key: keyof typeof WORDS) => [WORDS[key].ja, WORDS[key].en];
  assert.deepEqual(both('collisionNow'), ['当たり: {a} と {b}', 'Hit: {a} and {b}']);
  assert.deepEqual(both('collisionStopped'), ['{a} は {b} に当たるので止まりました', '{a} stopped before hitting {b}']);
  assert.deepEqual(both('collisionPaused'), ['当たったので一時停止しました', 'Paused: a hit']);
  // the old ps play's setting (kept one version), and 「続ける」 the ps account's, in the same words; ps in and
  // ps out have none: the pane's 衝突時 is the one setting (2026-12-15)
  for (const node of ['ps-play'] as const) {
    const [jaNode, enNode] = (['ja', 'en-US'] as const).map((lang) => readCatalog(node, lang)[node]);
    const both2 = (pick: (c: any) => string) => [pick(jaNode), pick(enNode)];
    assert.deepEqual(both2((c) => c.label.collision), ['衝突時', 'On a hit'], node);
    assert.deepEqual(both2((c) => c.collision.off), ['調べない', 'Do not check'], node);
    assert.deepEqual(both2((c) => c.collision.notify), ['知らせるだけ', 'Only tell'], node);
    assert.deepEqual(both2((c) => c.collision.stopRobot), ['当たったロボットを止める', 'Stop the robot that hit'], node);
    assert.deepEqual(both2((c) => c.collision.stopAll), ['全体を止める', 'Stop everything'], node);
  }
  const [jaAccount, enAccount] = (['ja', 'en-US'] as const).map((lang) => readCatalog('ps-account', lang)['ps-account']);
  assert.deepEqual([jaAccount.button.resume, enAccount.button.resume], ['続ける', 'Go on']);
});

test('every word is used by the pane: none is left behind by a part that moved to the nodes', () => {
  const dir = join(import.meta.dirname, '..', '..', 'src', 'pane');
  const source = ['main.ts', 'records-ui.ts', 'place-ui.ts', 'floor-ui.ts', 'stage.ts', 'address-search.ts', 'comms-client.ts', 'flow-tabs.ts', 'background-menu.ts', 'eye-lineup.ts', 'fixed-ui.ts', 'floor-tools.ts', 'video-source.ts', 'feed.ts', 'compare-ui.ts', 'lerobot.ts', 'local-data.ts', 'record-lists.ts', 'login-ui.ts']
    .map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
  const unused = Object.keys(WORDS).filter((key) => !new RegExp(`['"]${key}['"]`).test(source));
  assert.deepEqual(unused, []);
});
