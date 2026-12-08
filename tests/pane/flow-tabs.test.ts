// The pane's row of tabs, one per flow tab that has a scene (src/pane/flow-tabs.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountFlowTabs } from '../../src/pane/flow-tabs.js';
import { PaneError } from '../../src/pane/comms-client.js';
import { setLang } from '../../src/pane/words.js';

setLang('ja');

async function mounted(fn: (o: { root: HTMLElement; posts: [string, unknown][]; said: string[]; tabs: ReturnType<typeof mountFlowTabs> }) => Promise<void> | void, post?: () => Promise<any>) {
  const dom = new JSDOM('<!doctype html><body><div id="ps-flows" hidden></div></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  try {
    const root = dom.window.document.getElementById('ps-flows') as unknown as HTMLElement;
    const posts: [string, unknown][] = [];
    const said: string[] = [];
    const api = { get: async () => ({}), upload: async () => ({}), url: (p: string) => p, post: async (path: string, body: unknown) => { posts.push([path, body]); return post ? post() : {}; } } as any;
    const tabs = mountFlowTabs({ root, api, say: (text) => said.push(text) });
    await fn({ root, posts, said, tabs });
  } finally {
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  }
}

const A = { id: 'A', label: 'Flow A' };
const B = { id: 'B', label: '倉庫' };

test('with no flow tab or one, there is no row of tabs: the pane looks as before', async () => {
  await mounted(({ root, tabs }) => {
    assert.equal(root.hidden, true);
    for (const status of [{}, { flows: [], shown: null }, { flows: [A], shown: 'A' }, { flows: 'x' } as any]) {
      tabs.setStatus(status);
      assert.equal(root.hidden, true, JSON.stringify(status));
      assert.equal(root.children.length, 0);
    }
  });
});

test('with two flow tabs or more, each has a tab labelled as the flow tab; the one shown is marked', async () => {
  await mounted(({ root, tabs }) => {
    tabs.setStatus({ flows: [A, B], shown: 'B' });
    assert.equal(root.hidden, false);
    assert.equal(root.getAttribute('role'), 'tablist');
    const buttons = [...root.querySelectorAll('button')];
    assert.deepEqual(buttons.map((b) => b.textContent), ['Flow A', '倉庫']);
    assert.deepEqual(buttons.map((b) => b.getAttribute('aria-selected')), ['false', 'true']);
    assert.deepEqual(buttons.map((b) => b.getAttribute('role')), ['tab', 'tab']);
    assert.equal(buttons[0].title, 'フロー「Flow A」のロボットを表示');
    setLang('en');
    assert.equal(root.querySelector('button')!.title, 'Show the robots of flow “Flow A”');
    setLang('ja');
    // back to one: the row goes
    tabs.setStatus({ flows: [B], shown: 'B' });
    assert.equal(root.hidden, true);
    assert.equal(root.children.length, 0);
  });
});

test('a click on a tab asks the hub to show that flow tab\'s scene; the tab shown asks nothing', async () => {
  await mounted(async ({ root, tabs, posts }) => {
    tabs.setStatus({ flows: [A, B], shown: 'B' });
    const [a, b] = [...root.querySelectorAll('button')];
    b.click();
    assert.deepEqual(posts, []);
    a.click();
    assert.deepEqual(posts, [['flow/show', { id: 'A' }]]);
    // the mark follows the hub's status, not the click
    assert.equal(a.getAttribute('aria-selected'), 'false');
    tabs.setStatus({ flows: [A, B], shown: 'A' });
    assert.deepEqual([...root.querySelectorAll('button')].map((x) => x.getAttribute('aria-selected')), ['true', 'false']);
  });
});

test('a refused click says the hub\'s words', async () => {
  await mounted(async ({ root, tabs, said }) => {
    tabs.setStatus({ flows: [A, B], shown: 'B' });
    root.querySelector('button')!.click();
    await new Promise((done) => setTimeout(done, 0));
    assert.deepEqual(said, ['そのフローのタブはありません']);
  }, async () => { throw new PaneError('そのフローのタブはありません', 'no-flow', 404); });
});
