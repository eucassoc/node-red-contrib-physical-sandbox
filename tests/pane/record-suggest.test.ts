// The record search field (src/pane/record-lists.ts recordSuggest, 2026-12-15, the owner): マイカタログ and PS.com の公開記録
// alike — no button: the candidates come up under the field as one types, and one is chosen by a click.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { recordSuggest } from '../../src/pane/record-lists.js';
import { setLang, say as word } from '../../src/pane/words.js';

setLang('ja');
const tick = () => new Promise((done) => setTimeout(done, 5));

async function mounted(fn: (o: { root: HTMLElement; input: HTMLInputElement; window: any; asked: string[]; picked: unknown[]; typed: string[] }) => Promise<void>,
  rows: (q: string) => { ref: string; version: string; title?: string }[] | 'offline' = () => []) {
  const dom = new JSDOM('<!doctype html><body></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  try {
    const asked: string[] = [];
    const picked: unknown[] = [];
    const typed: string[] = [];
    const root = recordSuggest({
      name: 'ref', placeholder: 'publicPlaceholder', waitMs: 0,
      find: async (q) => { asked.push(q); const got = rows(q); return got === 'offline' ? { rows: [], offline: true } : { rows: got }; },
      line: (r) => `${r.title ?? r.ref}`,
      pick: (r) => { picked.push(r); },
      direct: (text) => (text.includes('/') ? (typed.push(text), true) : false),
    });
    dom.window.document.body.append(root);
    const input = root.querySelector('input') as HTMLInputElement;
    await fn({ root, input, window: dom.window, asked, picked, typed });
  } finally {
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  }
}

const ROWS = [{ ref: 'a/one', version: '1', title: 'G1 walk' }, { ref: 'a/two', version: '2', title: 'G1_Node-RED_Test' }];
const type = async (window: any, input: HTMLInputElement, text: string) => { input.value = text; input.dispatchEvent(new window.Event('input')); await tick(); };

test('there is no button; as one types, the candidates stand under the field, and a click on one picks it', async () => {
  await mounted(async ({ root, input, window, asked, picked }) => {
    assert.equal(root.querySelector('button[type="submit"], select'), null);
    assert.equal(input.placeholder, '名前 または handle/name');
    await type(window, input, 'g1');
    assert.deepEqual(asked, ['g1']);
    const items = [...root.querySelectorAll<HTMLButtonElement>('.ps-suggest-item')];
    assert.deepEqual(items.map((b) => b.textContent), ['G1 walk', 'G1_Node-RED_Test']);
    items[1].click();
    assert.deepEqual(picked, [ROWS[1]]);
    assert.equal(root.querySelectorAll('.ps-suggest-item').length, 0, 'the list goes once one is picked');
    assert.equal(input.value, '');
  }, () => ROWS);
});

test('nothing found, or PS.com away, is said under the field; an empty field asks with no words', async () => {
  await mounted(async ({ root, input, window, asked }) => {
    await type(window, input, 'zzz');
    assert.equal(root.querySelector('.ps-suggest-none')!.textContent, word('suggestNone'));
    await type(window, input, 'away');
    assert.equal(root.querySelector('.ps-suggest-none')!.textContent, word('publicOffline'));
    await type(window, input, '');
    assert.deepEqual(asked.at(-1), '');
  }, (q) => (q === 'away' ? 'offline' : []));
});

test('Enter on handle/name opens it as it is; Enter on words picks the first candidate; ↓ ↑ move through them', async () => {
  await mounted(async ({ root, input, window, picked, typed }) => {
    await type(window, input, 'a/three:4');
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    assert.deepEqual(typed, ['a/three:4']);
    await type(window, input, 'g1');
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    assert.equal(root.querySelector('.ps-suggest-item[aria-selected="true"]')!.textContent, 'G1_Node-RED_Test');
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    assert.deepEqual(picked, [ROWS[1]]);
  }, () => ROWS);
});

test('an answer that comes after a later one is not shown (typing on)', async () => {
  const slow: Record<string, number> = { g: 30, g1: 0 };
  const dom = new JSDOM('<!doctype html><body></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  try {
    const root = recordSuggest({
      name: 'ref', placeholder: 'publicPlaceholder', waitMs: 0,
      find: async (q) => { await new Promise((r) => setTimeout(r, slow[q] ?? 0)); return { rows: [{ ref: `x/${q}`, version: '1', title: q }] }; },
      line: (r) => r.title ?? r.ref, pick: () => {},
    });
    dom.window.document.body.append(root);
    const input = root.querySelector('input') as HTMLInputElement;
    await type(dom.window, input, 'g');
    await type(dom.window, input, 'g1');
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual([...root.querySelectorAll('.ps-suggest-item')].map((b) => b.textContent), ['g1']);
  } finally {
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  }
});
