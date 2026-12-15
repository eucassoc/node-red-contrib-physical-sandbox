/**
 * The pane's tabs (2026-12-15, the owner; were one per Node-RED flow tab): a row under the bar, with
 * one tab or more, and ＋ at its end that adds one. Each tab is named 「タブ n」 unless the person named
 * it; a double click renames it in place (Enter or leaving the field keeps the name, Esc does not).
 * With two or more, each has × (shown as the pointer comes over it), which removes it with its scene
 * after asking. The hub shows one tab at a time (its status says which, `shown`, and lists them,
 * `tabs`); a press asks it (`tabs/show`, `tabs/add`, `tabs/rename`, `tabs/remove`), and every pane
 * follows the status. A hub with no tabs (psbx's stage) has no row.
 */
import type { Api } from './comms-client.js';
import { PaneError } from './comms-client.js';
import { onLang, say as word } from './words.js';

/** A tab as the hub lists it (src/plugin/hub.ts PaneTab). */
export interface PaneTabRow { id: string; n: number; label?: string }

/** What the row reads of the hub's status. */
export interface TabsStatus {
  tabs?: PaneTabRow[];
  shown?: string | null;
}

/** A tab's name: the person's, else 「タブ n」. */
export const tabName = (t: PaneTabRow): string => t.label || word('tabN', { n: t.n });

export function mountPaneTabs(o: { root: HTMLElement; api: Api; say(text: string): void; confirm?(text: string): boolean }): { setStatus(status: TabsStatus | null): void } {
  const { root } = o;
  const ask = o.confirm ?? ((text: string) => window.confirm(text));
  let tabs: PaneTabRow[] | null = null;
  let shown: string | null = null;
  /** The tab being renamed: the row is not drawn again under the field. */
  let renaming: string | null = null;
  root.setAttribute('role', 'tablist');

  const post = (path: string, body: Record<string, unknown>): void => {
    o.api.post(path, body).catch((e: unknown) => { o.say(e instanceof PaneError ? e.message : word('failed')); });
  };

  function rename(tab: PaneTabRow, button: HTMLButtonElement): void {
    renaming = tab.id;
    const field = document.createElement('input');
    field.type = 'text';
    field.className = 'ps-tab-name';
    field.value = tabName(tab);
    field.maxLength = 40;
    field.setAttribute('aria-label', word('tabRename'));
    let done = false;
    const finish = (keep: boolean): void => {
      if (done) return;
      done = true;
      renaming = null;
      const name = field.value.trim();
      if (keep && name !== tabName(tab)) post('tabs/rename', { id: tab.id, label: name });
      draw();
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); finish(true); }
      if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    });
    field.addEventListener('blur', () => finish(true));
    button.replaceWith(field);
    field.focus();
    field.select();
  }

  function draw(): void {
    root.setAttribute('aria-label', word('paneTabs'));
    root.hidden = tabs === null;
    if (tabs === null) { root.replaceChildren(); return; }
    const many = tabs.length > 1;
    const items = tabs.map((t) => {
      const item = document.createElement('span');
      item.className = 'ps-tab-item';
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'ps-tab';
      tab.dataset.tab = t.id;
      tab.textContent = tabName(t);
      tab.title = word('tabHint');
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(t.id === shown));
      tab.addEventListener('click', () => { if (t.id !== shown) post('tabs/show', { id: t.id }); });
      tab.addEventListener('dblclick', () => rename(t, tab));
      item.append(tab);
      if (many) {
        const cross = document.createElement('button');
        cross.type = 'button';
        cross.className = 'ps-tab-remove';
        cross.dataset.word = 'tabRemove';
        cross.textContent = '×';
        cross.title = word('tabRemove');
        cross.setAttribute('aria-label', `${word('tabRemove')}: ${tabName(t)}`);
        cross.addEventListener('click', () => { if (ask(word('tabRemoveAsk', { name: tabName(t) }))) post('tabs/remove', { id: t.id }); });
        item.append(cross);
      }
      return item;
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'ps-tab-add';
    add.dataset.word = 'tabAdd';
    add.textContent = '＋';
    add.title = word('tabAdd');
    add.setAttribute('aria-label', word('tabAdd'));
    add.addEventListener('click', () => post('tabs/add', {}));
    root.replaceChildren(...items, add);
  }
  onLang(draw);

  return {
    setStatus(status) {
      const listed = Array.isArray(status?.tabs) ? status!.tabs.filter((t) => t && typeof t.id === 'string' && Number.isInteger(t.n)) : null;
      const next = listed && listed.length > 0 ? listed.map((t) => ({ id: t.id, n: t.n, ...(typeof t.label === 'string' && t.label ? { label: t.label } : {}) })) : null;
      const nextShown = typeof status?.shown === 'string' ? status.shown : null;
      // The status comes many times a second while a stream runs: the row is drawn again only when it changed
      if (nextShown === shown && JSON.stringify(next) === JSON.stringify(tabs)) return;
      tabs = next;
      shown = nextShown;
      if (renaming === null) draw();
    },
  };
}
