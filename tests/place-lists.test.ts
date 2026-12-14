import test from 'node:test';
import assert from 'node:assert/strict';
import { listLabelsOf, menuGroupsOf, rowsOfList } from '../src/pane/place-lists.js';
import type { MachineRow } from '../src/pane/place-ui.js';

const words = { defaultName: 'デフォルトのリスト', own: '自分の登録', records: '記録で使った物', local: 'このパソコンのフォルダ' };

test('the PS.com lists are labelled: their names, the default\'s word, the automatic lists\' words', () => {
  const lists = listLabelsOf({ signedIn: true, lists: [{ id: 'a1', name: '', default: true }, { id: 'b2', name: '倉庫' }], auto: [{ id: 'auto:own' }, { id: 'auto:records' }] }, words);
  assert.deepEqual(lists.map((l) => [l.id, l.label]), [['a1', 'デフォルトのリスト'], ['b2', '倉庫'], ['auto:own', '自分の登録'], ['auto:records', '記録で使った物']]);
  assert.deepEqual(listLabelsOf({ signedIn: false, lists: [], auto: [] }, words), []);
});

const machines: MachineRow[] = [
  { ref: 'physical-sandbox/so101:1', label: 'SO-101', source: 'catalog', kind: 'machine', display: { ja: 'SO-101', en: 'SO-101' } },
  { ref: 'cache:x', label: 'Cached', source: 'cache', kind: 'machine' },
  { ref: 'local:0/mine', label: 'My arm', source: 'local', kind: 'machine' },
];

test('signed in, Place is one menu: each list a heading over its items, then this computer\'s folders', () => {
  const groups = menuGroupsOf([
    { label: 'デフォルトのリスト', items: [{ item: 'physical-sandbox/so101', version: '1', status: 'ok', ref: 'physical-sandbox/so101:1' }] },
    { label: '空', items: [{ item: 'x/y', status: 'missing' }] },
  ], machines, words);
  assert.deepEqual(groups!.map((g) => [g.label, g.rows.map((r) => r.ref)]), [
    ['デフォルトのリスト', ['physical-sandbox/so101:1']],
    ['このパソコンのフォルダ', ['local:0/mine']],
  ]);
});

test('signed out (no lists), Place is everything 配置 lists, by where it comes from', () => {
  const groups = menuGroupsOf([], machines, words);
  assert.equal(groups, null);
});

test('a list\'s items take the machines list\'s row, else a catalog row made from the item', () => {
  const { rows, unavailable } = rowsOfList([
    { item: 'physical-sandbox/so101', version: '1', status: 'ok', ref: 'physical-sandbox/so101:1' },
    { item: 'physical-sandbox/ur5', version: '1', status: 'ok', ref: 'physical-sandbox/ur5:1', display: { ja: 'UR5（6軸）', en: 'UR5' }, category: 'arm' },
    { item: 'jiro/gone', status: 'missing' },
  ], machines);
  assert.deepEqual(rows.map((r) => [r.ref, r.label]), [['physical-sandbox/so101:1', 'SO-101'], ['physical-sandbox/ur5:1', 'UR5（6軸）']]);
  assert.equal(unavailable, 1);
});
