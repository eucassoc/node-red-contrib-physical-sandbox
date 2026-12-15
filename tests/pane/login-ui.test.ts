// 2026-12-15 (the owner): 「映像配信の右、最後尾に PS.com ログイン。押したらコードが出て、このコードを PS.com で
// 入力するようメッセージと共に出す（psbx と Node-RED のみ）」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountLoginUi } from '../../src/pane/login-ui.js';
import { forgetLangListeners, setLang, say as word } from '../../src/pane/words.js';

function mounted(answers: Record<string, any[]>) {
  const dom = new JSDOM('<!doctype html><body><div id="bar"></div></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  setLang('ja');
  const said: string[] = [];
  const calls: string[] = [];
  const timers: (() => void)[] = [];
  const next = (key: string) => { calls.push(key); const list = answers[key] ?? []; const a = list.shift(); if (a instanceof Error) return Promise.reject(a); return Promise.resolve(a ?? {}); };
  const api = { get: (p: string) => next(`GET ${p}`), post: (p: string) => next(`POST ${p}`), upload: async () => ({}), url: (p: string) => p } as any;
  const bar = dom.window.document.getElementById('bar')!;
  const ui = mountLoginUi({ bar, api, say: (t: string) => said.push(t), later: (fn: () => void) => { timers.push(fn); } });
  const button = () => bar.querySelector('#ps-login') as HTMLButtonElement;
  const tick = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); };
  const done = () => {
    setLang(null); forgetLangListeners(); dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  };
  return { ui, bar, button, said, calls, timers, tick, done };
}

test('signed out, the bar ends with 「PS.com ログイン」; pressed, it says the code to enter on PS.com, and polls until it is allowed', async () => {
  const m = mounted({
    'POST login/start': [{ userCode: 'ABCD-1234', url: 'https://physicalsandbox.com/app/?new' }],
    'GET login/poll': [{ status: 'pending' }, { status: 'approved', login: { signedIn: true, handle: 'taro' } }],
  });
  try {
    m.ui.setStatus({ login: { signedIn: false, handle: null } } as any);
    assert.equal(m.bar.lastElementChild, m.button());
    assert.equal(m.button().textContent, 'PS.com ログイン');
    m.button().click();
    await m.tick();
    assert.equal(m.said.at(-1), word('loginCode', { code: 'ABCD-1234', url: 'https://physicalsandbox.com/app/?new' }));
    assert.match(m.said.at(-1)!, /ABCD-1234/);
    assert.match(m.said.at(-1)!, /VR ゴーグルをつなぐ/);
    m.timers.shift()!(); await m.tick();
    assert.equal(m.timers.length, 1, 'still pending: asks again');
    m.timers.shift()!(); await m.tick();
    assert.equal(m.said.at(-1), word('loginDone', { handle: 'taro' }));
    assert.equal(m.timers.length, 0);
  } finally { m.done(); }
});

test('a code that expires says to press again; signed in, the button signs out', async () => {
  const m = mounted({
    'POST login/start': [{ userCode: 'WXYZ-0000', url: 'https://physicalsandbox.com/app/?new' }],
    'GET login/poll': [{ status: 'expired' }],
    'POST login/logout': [{ login: { signedIn: false, handle: null } }],
  });
  try {
    m.ui.setStatus({ login: { signedIn: false, handle: null } } as any);
    m.button().click(); await m.tick();
    m.timers.shift()!(); await m.tick();
    assert.equal(m.said.at(-1), word('loginExpired'));
    m.ui.setStatus({ login: { signedIn: true, handle: 'taro' } } as any);
    assert.equal(m.button().textContent, 'PS.com ログアウト');
    assert.equal(m.button().title, word('loginAs', { handle: 'taro' }));
    m.button().click(); await m.tick();
    assert.ok(m.calls.includes('POST login/logout'));
    assert.equal(m.said.at(-1), word('loggedOut'));
  } finally { m.done(); }
});
