/**
 * **「エージェントに映像を渡す」 on the bar, right after 映像配信** (2026-12-15, the owner; it was the `ps account`
 * node's switch): while it is on, the agent connected over MCP (`ps_pane_frames`) may take this pane's
 * picture, the background included, which goes through the agent to its AI company (never to PS.com).
 * Off by default. The hub keeps it (`POST agent-frames {on}`, agent-frames.json) and says it in its
 * status (`agentFrames`), so every pane shows the same; the button shows only where the hub says it
 * can (`status.can.agent`: Node-RED's hub; psbx's stage says false for now). Amber while on, as
 * PS.com's 「コマを渡す」.
 */
import type { Api } from './comms-client.js';
import { PaneError } from './comms-client.js';
import { buttonOf, onLang, say as word } from './words.js';

type Json = Record<string, any>;

export interface AgentFramesUi {
  setStatus(status: { agentFrames?: boolean; can?: { agent?: boolean } }): void;
}

export function mountAgentFramesUi(o: {
  /** The element the button goes right after (the feed button 映像配信). */
  after: HTMLElement;
  api: Api;
  say: (text: string) => void;
}): AgentFramesUi {
  const button = buttonOf('agentFrames');
  button.id = 'ps-agent-frames';
  button.hidden = true;
  o.after.after(button);
  let on = false;
  const title = () => { button.title = word('agentFramesHint'); };
  title();
  onLang(title);

  function show(): void {
    button.setAttribute('aria-pressed', String(on));
  }

  button.addEventListener('click', async () => {
    const next = !on;
    try {
      const answer: Json = await o.api.post('agent-frames', { on: next });
      on = answer.status?.agentFrames === true;
      show();
      o.say(word(on ? 'agentFramesOn' : 'agentFramesOff'));
    } catch (e) {
      o.say(e instanceof PaneError ? e.message : word('failed'));
    }
  });

  show();
  return {
    setStatus(status) {
      button.hidden = status.can?.agent !== true;
      on = status.agentFrames === true;
      show();
    },
  };
}
