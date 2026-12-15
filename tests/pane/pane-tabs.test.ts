// The pane's tabs (src/pane/pane-tabs.ts, 2026-12-15, the owner): always a row under the bar, ＋ at its
// end; a double click renames a tab in place, × (with two or more) removes one after asking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountPaneTabs } from '../../src/pane/pane-tabs.js';
import { PaneError } from '../../src/pane/comms-client.js';
import { setLang } from '../../src/pane/words.js';

setLang('ja');

async function mounted(fn: (o: { root: HTMLElement; window: any; posts: [string, unknown][]; said: string[]; asked: string[]; tabs: ReturnType<typeof mountPaneTabs> }) => Promise<void> | void, post?: () => Promise<any>, confirmed = true) {
  const dom = new JSDOM('<!doctype html><body><div id="ps-tabs" hidden></div></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  try {
    const root = dom.window.document.getElementById('ps-tabs') as unknown as HTMLElement;
    const posts: [string, unknown][] = [];
    const said: string[] = [];
    const asked: string[] = [];
    const api = { get: async () => ({}), upload: async () => ({}), url: (p: string) => p, post: async (path: string, body: unknown) => { posts.push([path, body]); return post ? post() : {}; } } as any;
    const tabs = mountPaneTabs({ root, api, say: (text) => said.push(text), confirm: (text) => { asked.push(text); return confirmed; } });
    await fn({ root, window: dom.window, posts, said, asked, tabs });
  } finally {
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  }
}

const T1 = { id: 'tab-1', n: 1 };
const T2 = { id: 'tab-2', n: 2, label: '広場' };
const tabButtons = (root: HTMLElement) => [...root.querySelectorAll<HTMLButtonElement>('button.ps-tab')];
const tick = () => new Promise((done) => setTimeout(done, 0));

test('where the hub has tabs, the row is there with one tab too, ＋ at its end; where it has none (psbx), no row', async () => {
  await mounted(({ root, tabs }) => {
    tabs.setStatus({ tabs: [T1], shown: 'tab-1' });
    assert.equal(root.hidden, false);
    assert.equal(root.getAttribute('role'), 'tablist');
    assert.deepEqual(tabButtons(root).map((b) => b.textContent), ['タブ 1']);
    assert.equal(root.lastElementChild!.getAttribute('data-word'), 'tabAdd');
    assert.equal(root.lastElementChild!.textContent, '＋');
    for (const status of [{}, { tabs: 'x' } as any, null]) {
      tabs.setStatus(status);
      assert.equal(root.hidden, true, JSON.stringify(status));
      assert.equal(root.children.length, 0);
    }
  });
});

test('each tab is named 「タブ n」 unless the person named it; the one shown is marked; English says Tab n', async () => {
  await mounted(({ root, tabs }) => {
    tabs.setStatus({ tabs: [T1, T2], shown: 'tab-2' });
    const buttons = tabButtons(root);
    assert.deepEqual(buttons.map((b) => b.textContent), ['タブ 1', '広場']);
    assert.deepEqual(buttons.map((b) => b.getAttribute('aria-selected')), ['false', 'true']);
    assert.deepEqual(buttons.map((b) => b.getAttribute('role')), ['tab', 'tab']);
    setLang('en');
    assert.equal(tabButtons(root)[0].textContent, 'Tab 1');
    setLang('ja');
  });
});

test('a click shows a tab (the one shown asks nothing); ＋ adds one; the mark follows the hub\'s status', async () => {
  await mounted(async ({ root, tabs, posts }) => {
    tabs.setStatus({ tabs: [T1, T2], shown: 'tab-2' });
    const [a, b] = tabButtons(root);
    b.click();
    assert.deepEqual(posts, []);
    a.click();
    (root.querySelector('[data-word="tabAdd"]') as HTMLButtonElement).click();
    assert.deepEqual(posts, [['tabs/show', { id: 'tab-1' }], ['tabs/add', {}]]);
    assert.equal(a.getAttribute('aria-selected'), 'false');
    tabs.setStatus({ tabs: [T1, T2], shown: 'tab-1' });
    assert.deepEqual(tabButtons(root).map((x) => x.getAttribute('aria-selected')), ['true', 'false']);
  });
});

test('a double click renames a tab in place: Enter or leaving the field keeps it, Esc does not', async () => {
  await mounted(async ({ root, window, tabs, posts }) => {
    tabs.setStatus({ tabs: [T1, T2], shown: 'tab-1' });
    tabButtons(root)[0].dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
    let field = root.querySelector('input.ps-tab-name') as HTMLInputElement;
    assert.ok(field);
    assert.equal(field.value, 'タブ 1');
    field.value = '倉庫';
    field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    assert.deepEqual(posts, [['tabs/rename', { id: 'tab-1', label: '倉庫' }]]);
    assert.equal(root.querySelector('input.ps-tab-name'), null);
    tabButtons(root)[1].dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
    field = root.querySelector('input.ps-tab-name') as HTMLInputElement;
    field.value = 'nope';
    field.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick();
    assert.equal(posts.length, 1, 'Esc keeps the name');
    assert.deepEqual(tabButtons(root).map((b) => b.textContent), ['タブ 1', '広場']);
    tabButtons(root)[1].dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
    field = root.querySelector('input.ps-tab-name') as HTMLInputElement;
    field.value = '中庭';
    field.dispatchEvent(new window.FocusEvent('blur'));
    await tick();
    assert.deepEqual(posts.at(-1), ['tabs/rename', { id: 'tab-2', label: '中庭' }]);
  });
});

test('× stands on each tab while there are two or more, and removes one after asking; said no, nothing goes', async () => {
  await mounted(async ({ root, tabs, posts, asked }) => {
    tabs.setStatus({ tabs: [T1], shown: 'tab-1' });
    assert.equal(root.querySelectorAll('[data-word="tabRemove"]').length, 0, 'one tab: no ×');
    tabs.setStatus({ tabs: [T1, T2], shown: 'tab-1' });
    const crosses = [...root.querySelectorAll<HTMLButtonElement>('[data-word="tabRemove"]')];
    assert.equal(crosses.length, 2);
    crosses[1].click();
    assert.deepEqual(asked, ['タブ「広場」を消しますか？中のステージ（背景・ロボット・記録）も消えます']);
    assert.deepEqual(posts, [['tabs/remove', { id: 'tab-2' }]]);
  });
  await mounted(async ({ root, tabs, posts }) => {
    tabs.setStatus({ tabs: [T1, T2], shown: 'tab-1' });
    (root.querySelector('[data-word="tabRemove"]') as HTMLButtonElement).click();
    assert.deepEqual(posts, []);
  }, undefined, false);
});

test('a refused press says the hub\'s words', async () => {
  await mounted(async ({ root, tabs, said }) => {
    tabs.setStatus({ tabs: [T1, T2], shown: 'tab-2' });
    tabButtons(root)[0].click();
    await tick();
    assert.deepEqual(said, ['ペインにそのタブはありません']);
  }, async () => { throw new PaneError('ペインにそのタブはありません', 'no-tab', 404); });
});
