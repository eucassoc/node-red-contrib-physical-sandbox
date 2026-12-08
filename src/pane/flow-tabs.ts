/**
 * The pane's row of tabs, under its bar: one tab per Node-RED flow tab that has a scene (PS nodes
 * deployed on it), labelled as the flow tab. The hub shows one scene at a time (its status says
 * which, `shown`, and lists the tabs, `flows`); a click asks it to show another (`flow/show`), and
 * every pane follows the status. With no flow tab or only one there is no row: the pane looks as
 * it did before the tabs.
 */
import type { Api } from './comms-client.js';
import { PaneError } from './comms-client.js';
import { onLang, say as word } from './words.js';

/** What the row reads of the hub's status (src/plugin/hub.ts Status). */
export interface FlowsStatus {
  flows?: { id: string; label: string }[];
  shown?: string | null;
}

export function mountFlowTabs(o: { root: HTMLElement; api: Api; say(text: string): void }): { setStatus(status: FlowsStatus | null): void } {
  const { root } = o;
  let flows: { id: string; label: string }[] = [];
  let shown: string | null = null;
  root.setAttribute('role', 'tablist');

  function draw(): void {
    root.setAttribute('aria-label', word('flowTabs'));
    root.hidden = flows.length < 2;
    if (root.hidden) { root.replaceChildren(); return; }
    root.replaceChildren(...flows.map(({ id, label }) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'ps-flow-tab';
      tab.dataset.flow = id;
      tab.textContent = label;
      tab.title = word('flowTabShow', { label });
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(id === shown));
      tab.addEventListener('click', () => {
        if (id === shown) return;
        o.api.post('flow/show', { id }).catch((e: unknown) => { o.say(e instanceof PaneError ? e.message : word('failed')); });
      });
      return tab;
    }));
  }
  onLang(draw);

  return {
    setStatus(status) {
      const listed = Array.isArray(status?.flows) ? status.flows.filter((f) => f && typeof f.id === 'string') : [];
      const next = listed.map((f) => ({ id: f.id, label: typeof f.label === 'string' && f.label ? f.label : f.id }));
      const nextShown = typeof status?.shown === 'string' ? status.shown : null;
      // The status comes many times a second while a stream runs: the row is drawn again only when it changed
      if (nextShown === shown && JSON.stringify(next) === JSON.stringify(flows)) return;
      flows = next;
      shown = nextShown;
      draw();
    },
  };
}
