// The nodes' catalogs and help in Japanese and English: the same keys in both, help for both,
// statuses resolved from the runtime's language, and no key left in a template that has no entry.
import { test, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import psOutNode from '../src/nodes/ps-out.js';
import { catalogUnderscore, readCatalog } from './helpers/node-catalog.js';
import { repoRoot } from './helpers/built-package.js';

const require = createRequire(import.meta.url);
const helper = require('node-red-node-test-helper');
before(() => helper.init(require.resolve('node-red')));
afterEach(async () => { await helper.unload(); });

const NODES = ['ps-in', 'ps-out', 'ps-frames', 'ps-trial'] as const;
const japanese = /[぀-ヿ一-鿿]/;

function flatten(o: Record<string, any>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === 'string') out[prefix + k] = v;
    else Object.assign(out, flatten(v, `${prefix}${k}.`));
  }
  return out;
}

test('the en-US and ja catalogs of each node have the same keys, none empty, and the English has no Japanese', () => {
  for (const node of NODES) {
    const en = flatten(readCatalog(node, 'en-US'));
    const ja = flatten(readCatalog(node, 'ja'));
    assert.deepEqual(Object.keys(ja).sort(), Object.keys(en).sort(), node);
    for (const [key, text] of Object.entries(en)) {
      assert.ok(text.trim() && ja[key].trim(), `${node} ${key}: neither is empty`);
      assert.doesNotMatch(text, japanese, `${node} ${key}: English text`);
      if (!key.endsWith('.palette')) assert.match(ja[key], japanese, `${node} ${key}: Japanese text`); // the node's own name stays ps in / ps out
      // the same placeholders in both
      assert.deepEqual(text.match(/__\w+__/g)?.sort(), ja[key].match(/__\w+__/g)?.sort(), `${node} ${key}: placeholders`);
    }
  }
});

test('each node has help in both languages, with the node\'s own help block, and the English help has no Japanese', () => {
  for (const node of NODES) {
    for (const lang of ['en-US', 'ja']) {
      const file = join(repoRoot, 'src', 'nodes', 'locales', lang, `${node}.html`);
      assert.ok(existsSync(file), file);
      const html = readFileSync(file, 'utf8');
      assert.match(html, new RegExp(`data-help-name="${node.replace('-', ' ')}"`));
      if (lang === 'en-US') assert.doesNotMatch(html, japanese, `${node} English help`);
      else assert.match(html, japanese);
    }
  }
});

test('ps in and ps out have no site setting (2026-12-15): a site is chosen by mqtt in\'s topic', () => {
  for (const node of ['ps-in', 'ps-out'] as const) {
    const editor = readFileSync(join(repoRoot, 'src', 'nodes', `${node}.html`), 'utf8');
    assert.doesNotMatch(editor, /node-input-site|\bsite:\s*\{/, `${node} editor`);
    for (const lang of ['en-US', 'ja'] as const) {
      assert.equal(flatten(readCatalog(node, lang))['label.site'], undefined, `${node} ${lang} label`);
      const help = readFileSync(join(repoRoot, 'src', 'nodes', 'locales', lang, `${node}.html`), 'utf8');
      assert.doesNotMatch(help, /<b>(Site|現地)<\/b>/, `${node} ${lang} help`);
    }
  }
});

test('every catalog key a template or a node asks for exists in the catalog', () => {
  for (const node of NODES) {
    const keys = flatten(readCatalog(node, 'en-US'));
    // ps in and ps out say why the pane did not show a message through to-pane.ts's keys
    const files = [`${node}.html`, `${node}.ts`, ...(node === 'ps-in' || node === 'ps-out' ? ['to-pane.ts'] : [])];
    const sources = files.map((file) => readFileSync(join(repoRoot, 'src', 'nodes', file), 'utf8')).join('\n');
    const asked = [...sources.matchAll(new RegExp(`${node}\\.(?:palette|[a-zA-Z]+\\.[a-zA-Z]+)`, 'g'))].map((m) => m[0]);
    for (const key of new Set(asked)) assert.ok(key in keys, `${key} is in the ${node} catalog`);
    // and no key is left unused
    for (const key of Object.keys(keys)) {
      const last = key.split('.').slice(1).join('.');
      assert.ok(sources.includes(key) || (key.includes('.status.') && sources.includes(`'${key.split('.').at(-1)}'`)), `${key} is used (${last})`);
    }
  }
});

for (const [lang, expected] of [['ja', 'プラグインが読み込まれていません'], ['en-US', 'The plugin is not loaded']] as const) {
  test(`a node's status text is the ${lang} catalog's, resolved, never a key`, async () => {
    const withLang = [psOutNode].map((fn) => (red: any) => {
      red._ = catalogUnderscore(lang);
      red.plugins.get = () => undefined;
      return fn(red);
    });
    await helper.load(withLang, [{ id: 'n', type: 'ps out', wires: [] }]);
    const seen: any[] = [];
    const node = helper.getNode('n');
    const original = node.status.bind(node);
    node.status = (s: any) => { seen.push(s); return original(s); };
    node.receive({ topic: 'ps/a/b/state', payload: { at: 1 } });
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(seen.length, 1);
    for (const s of seen) {
      assert.equal(s.text, expected);
      assert.doesNotMatch(s.text, /^ps-out\./);
    }
  });
}

test('the English statuses say it as the pane does', () => {
  const en = flatten(readCatalog('ps-out', 'en-US'));
  assert.equal(en['ps-out.status.offline'], 'PS.com could not be reached');
  assert.match(en['ps-out.status.notFound'], /^The PS.com record was not found \(__ref__\)$/);
});
