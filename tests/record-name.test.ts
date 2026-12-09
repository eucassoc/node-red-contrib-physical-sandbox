import test from 'node:test';
import assert from 'node:assert/strict';
import { autoCatalogName, autoTitle, cleanTitle } from '../src/core/record-name.js';

const NAME = /^[a-z0-9][a-z0-9-]{0,37}[a-z0-9]$/;

test('the catalog name nobody types is made as PS.com makes it: rec-r-<ms>-<six of a-z0-9>', () => {
  const name = autoCatalogName(1796707089690, () => 0.5);
  assert.match(name, /^rec-r-1796707089690-[a-z0-9]{6}$/);
  assert.match(name, NAME);
  assert.notEqual(autoCatalogName(1, Math.random), autoCatalogName(1, Math.random));
});

test('a record saved without a name is named by the time and its first robot, as PS.com does', () => {
  const at = new Date(2026, 11, 9, 10, 5).getTime();
  assert.equal(autoTitle(at, [{ product: 'physical-sandbox/g1:1' }]), '12/09 10:05 g1');
  assert.equal(autoTitle(at, [{ product: 'physical-sandbox/g1:1' }, { product: 'x/scout' }, { product: 'tractor' }]), '12/09 10:05 g1 +2');
  assert.equal(autoTitle(at, []), '12/09 10:05');
});

test('the name people type may hold spaces and any letters; only its ends are trimmed and its length kept to 80', () => {
  assert.equal(cleanTitle('  東京駅 テスト_1  '), '東京駅 テスト_1');
  assert.equal(cleanTitle('   '), undefined);
  assert.equal(cleanTitle(7), undefined);
  assert.equal(cleanTitle('a'.repeat(200))?.length, 80);
});
