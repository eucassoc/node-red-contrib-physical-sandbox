import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL, LOCAL, listChoicesOf, defaultChoiceOf, rowsOfList, isServerList } from '../src/pane/place-lists.js';
import type { MachineRow } from '../src/pane/place-ui.js';

const words = { defaultName: 'デフォルトのリスト', own: '自分の登録', records: '記録で使った物', all: 'すべて（カタログ・キャッシュ・フォルダ）', local: 'このパソコンのフォルダ' };

test('signed in, the account\'s lists come first, then its automatic ones, then the pane\'s folder and everything', () => {
  const choices = listChoicesOf({ signedIn: true, lists: [{ id: 'a1', name: '', default: true }, { id: 'b2', name: '倉庫' }], auto: [{ id: 'auto:own' }, { id: 'auto:records' }] }, words);
  assert.deepEqual(choices.map((c) => [c.id, c.label]), [
    ['a1', 'デフォルトのリスト'], ['b2', '倉庫'], ['auto:own', '自分の登録'], ['auto:records', '記録で使った物'],
    [LOCAL, 'このパソコンのフォルダ'], [ALL, 'すべて（カタログ・キャッシュ・フォルダ）'],
  ]);
  assert.equal(defaultChoiceOf(choices), 'a1');
  assert.equal(isServerList('a1') && isServerList('auto:own'), true);
  assert.equal(isServerList(LOCAL) || isServerList(ALL), false);
});

test('signed out (or offline), only the folder and everything, and everything is the first opened', () => {
  const choices = listChoicesOf({ signedIn: false, lists: [], auto: [] }, words);
  assert.deepEqual(choices.map((c) => c.id), [LOCAL, ALL]);
  assert.equal(defaultChoiceOf(choices), ALL);
});

const machines: MachineRow[] = [
  { ref: 'physical-sandbox/so101:2', label: 'SO-101', source: 'catalog', kind: 'machine', display: { ja: 'SO-101', en: 'SO-101' } },
  { ref: 'local:0/mine', label: 'My arm', source: 'local', kind: 'machine' },
];

test('a list\'s items as rows to place: what the machines list has, else a catalog row made from the item; what cannot be used counted apart', () => {
  const { rows, unavailable } = rowsOfList([
    { item: 'physical-sandbox/so101', version: 'latest', status: 'ok', ref: 'physical-sandbox/so101:2' },
    { item: 'physical-sandbox/ur5', version: '1', status: 'ok', ref: 'physical-sandbox/ur5:1', display: { ja: 'UR5（6軸）', en: 'UR5' }, category: 'arm', kind: 'machine' },
    { item: 'jiro/gone', version: '1', status: 'missing' },
  ], machines);
  assert.deepEqual(rows.map((r) => [r.ref, r.label, r.source]), [
    ['physical-sandbox/so101:2', 'SO-101', 'catalog'],
    ['physical-sandbox/ur5:1', 'UR5（6軸）', 'catalog'],
  ]);
  assert.equal(unavailable, 1);
});

test('the folder list is the machines from this computer\'s folders, and everything is all of them', () => {
  assert.deepEqual(rowsOfList(LOCAL, machines).rows.map((r) => r.ref), ['local:0/mine']);
  assert.deepEqual(rowsOfList(ALL, machines).rows.map((r) => r.ref), ['physical-sandbox/so101:2', 'local:0/mine']);
});
