// 2026-12-15 (the owner): the switch 「エージェントに映像を渡す」 moves from the ps account node into the pane,
// a button on the bar right after 「映像配信」, shown only where the hub says it can (status.can.agent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { mountAgentFramesUi } from '../../src/pane/agent-frames-ui.js';
import { forgetLangListeners, setLang, say as word } from '../../src/pane/words.js';

function mounted(answers: Record<string, any[]>) {
  const dom = new JSDOM('<!doctype html><body><div id="bar"><button id="ps-feed"></button><button id="ps-login"></button></div></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  setLang('ja');
  const said: string[] = [];
  const posts: { path: string; body: any }[] = [];
  const api = {
    get: async () => ({}),
    post: (path: string, body: any) => {
      posts.push({ path, body });
      const a = (answers[`POST ${path}`] ?? []).shift();
      return a instanceof Error ? Promise.reject(a) : Promise.resolve(a ?? {});
    },
    upload: async () => ({}),
    url: (p: string) => p,
  } as any;
  const bar = dom.window.document.getElementById('bar')!;
  const feed = dom.window.document.getElementById('ps-feed')!;
  const ui = mountAgentFramesUi({ after: feed, api, say: (t: string) => said.push(t) });
  const button = () => bar.querySelector('#ps-agent-frames') as HTMLButtonElement;
  const tick = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); };
  const done = () => {
    setLang(null); forgetLangListeners(); dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  };
  return { ui, bar, feed, button, said, posts, tick, done };
}

test('the button sits right after the feed button, before the sign-in, labelled in both languages with a title on where the picture goes', () => {
  const m = mounted({});
  try {
    assert.equal(m.feed.nextElementSibling, m.button());
    assert.equal(m.button().nextElementSibling?.id, 'ps-login');
    assert.equal(m.button().textContent, 'エージェントに映像を渡す');
    assert.equal(m.button().getAttribute('aria-pressed'), 'false');
    assert.equal(m.button().title, word('agentFramesHint'));
    assert.match(m.button().title, /背景/);
    assert.match(m.button().title, /AI/);
    setLang('en');
    assert.equal(m.button().textContent, 'Give the agent the picture');
  } finally { m.done(); }
});

test('hidden until the hub says it can (can.agent): psbx\'s stage says agent: false, an older hub says nothing', () => {
  const m = mounted({});
  try {
    assert.equal(m.button().hidden, true, 'hidden before any status');
    m.ui.setStatus({ agentFrames: false, can: { agent: false } });
    assert.equal(m.button().hidden, true);
    m.ui.setStatus({ agentFrames: false });
    assert.equal(m.button().hidden, true);
    m.ui.setStatus({ agentFrames: false, can: { agent: true } });
    assert.equal(m.button().hidden, false);
  } finally { m.done(); }
});

test('the status drives aria-pressed; pressed, it asks the hub for the other state and says so', async () => {
  const m = mounted({
    'POST agent-frames': [{ status: { agentFrames: true, can: { agent: true } } }, { status: { agentFrames: false, can: { agent: true } } }],
  });
  try {
    m.ui.setStatus({ agentFrames: false, can: { agent: true } });
    m.button().click(); await m.tick();
    assert.deepEqual(m.posts, [{ path: 'agent-frames', body: { on: true } }]);
    assert.equal(m.button().getAttribute('aria-pressed'), 'true');
    assert.equal(m.said.at(-1), word('agentFramesOn'));
    m.button().click(); await m.tick();
    assert.deepEqual(m.posts.at(-1), { path: 'agent-frames', body: { on: false } });
    assert.equal(m.button().getAttribute('aria-pressed'), 'false');
    assert.equal(m.said.at(-1), word('agentFramesOff'));
    // turned on elsewhere (another pane): the status says it
    m.ui.setStatus({ agentFrames: true, can: { agent: true } });
    assert.equal(m.button().getAttribute('aria-pressed'), 'true');
  } finally { m.done(); }
});

test('a refused press says why and leaves the button as it was', async () => {
  const m = mounted({ 'POST agent-frames': [new Error('boom')] });
  try {
    m.ui.setStatus({ agentFrames: false, can: { agent: true } });
    m.button().click(); await m.tick();
    assert.equal(m.button().getAttribute('aria-pressed'), 'false');
    assert.equal(m.said.at(-1), word('failed'));
  } finally { m.done(); }
});

test('the pane mounts it after the feed button and before the sign-in, amber while on (PS.com\'s 「コマを渡す」)', () => {
  const dir = join(import.meta.dirname, '..', '..', 'src', 'pane');
  const main = readFileSync(join(dir, 'main.ts'), 'utf8');
  const at = main.indexOf('mountAgentFramesUi({ after: feedButton');
  assert.ok(at > 0 && at < main.indexOf('mountLoginUi('), 'after 映像配信, before 「PS.com ログイン」');
  assert.match(main, /agentFrames\.setStatus\(/);
  assert.match(readFileSync(join(dir, 'index.html'), 'utf8'), /#ps-agent-frames\[aria-pressed="true"\][^{]*\{ background: #b26a00; border-color: #ffd166/);
});
