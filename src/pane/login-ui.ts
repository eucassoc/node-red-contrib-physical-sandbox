/**
 * **「PS.com ログイン」 at the end of the bar** (2026-12-15, the owner; psbx's stage and Node-RED's pane, not
 * PS.com, which has its own account): pressed, the hub asks PS.com for a code (`login/start`) and the
 * message says where to enter it — the PS.com app's 「VR ゴーグルをつなぐ」, as `psbx login` says — then the
 * hub is asked every few seconds whether it was allowed (`login/poll`). Signed in, the same button signs out
 * (`login/logout`). The token is the hub's (Node-RED's one sign-in, psbx's `psbx login` file), never the page's.
 */
import type { Api } from './comms-client.js';
import { PaneError } from './comms-client.js';
import { buttonOf, relabel, say as word } from './words.js';

type Json = Record<string, any>;

/** How often the hub is asked whether the code was allowed [ms]. */
export const POLL_MS = 3000;

export interface LoginUi {
  setStatus(status: { login?: { signedIn: boolean; handle: string | null } }): void;
}

export function mountLoginUi(o: {
  bar: HTMLElement;
  api: Api;
  say: (text: string) => void;
  /** Runs `fn` after POLL_MS (a test runs it by hand). */
  later?: (fn: () => void) => void;
}): LoginUi {
  const later = o.later ?? ((fn: () => void) => { setTimeout(fn, POLL_MS); });
  const button = buttonOf('login');
  button.id = 'ps-login';
  o.bar.append(button);
  let signedIn = false;
  let handle: string | null = null;
  /** Each press starts a new wait: an older one stops asking. */
  let waiting = 0;
  const fail = (e: unknown) => o.say(e instanceof PaneError ? e.message : word('failed'));

  function show(): void {
    relabel(button, signedIn ? 'logout' : 'login');
    button.title = signedIn && handle ? word('loginAs', { handle }) : '';
  }

  function poll(turn: number): void {
    later(async () => {
      if (turn !== waiting) return;
      let answer: Json;
      try { answer = await o.api.get('login/poll'); } catch (e) { fail(e); return; }
      if (turn !== waiting) return;
      if (answer.status === 'approved') {
        signedIn = true;
        handle = answer.login?.handle ?? null;
        show();
        o.say(word('loginDone', { handle: handle ?? '' }));
        return;
      }
      if (answer.status === 'expired') { o.say(word('loginExpired')); return; }
      poll(turn);
    });
  }

  button.addEventListener('click', async () => {
    if (signedIn) {
      waiting += 1;
      try {
        const answer = await o.api.post('login/logout', {});
        signedIn = Boolean(answer.login?.signedIn);
        handle = answer.login?.handle ?? null;
        show();
        o.say(word('loggedOut'));
      } catch (e) { fail(e); }
      return;
    }
    const turn = ++waiting;
    try {
      const started = await o.api.post('login/start', {});
      o.say(word('loginCode', { code: String(started.userCode ?? ''), url: String(started.url ?? '') }));
      poll(turn);
    } catch (e) { fail(e); }
  });

  show();
  return {
    setStatus(status) {
      const now = Boolean(status.login?.signedIn);
      if (now) waiting += 1;   // signed in elsewhere (another pane, psbx login): no more asking
      signedIn = now;
      handle = status.login?.handle ?? null;
      show();
    },
  };
}
