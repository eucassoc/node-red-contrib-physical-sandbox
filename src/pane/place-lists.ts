/**
 * 配置's lists (2026-12-14; the design's 7 節「ペイン」, growth drafts/2026-12-12-asset-lists): what to
 * choose from first, as on PS.com's stage (stage-lists.js). Signed in, the account's PS.com lists
 * (`GET lists`, the default one opened first) and its two automatic ones; then the pane's own two:
 * the machines in this computer's folders (the pane's 「フォルダ」, an automatic list of its own), and
 * everything 配置 listed before lists (the catalog, the psbx cache and the folders). Signed out or
 * offline, the pane's two only, everything opened first.
 *
 * No DOM here: place-ui.ts draws it.
 */
import type { MachineRow } from './place-ui.js';

type Json = Record<string, any>;

/** The pane's own lists: everything 配置 lists, and this computer's folders. */
export const ALL = 'pane:all';
export const LOCAL = 'pane:local';

export interface ListChoice { id: string; label: string; default: boolean }
export interface ListWords { defaultName: string; own: string; records: string; all: string; local: string }

/** Whether a choice is a PS.com list (read through `GET lists/{id}`). */
export const isServerList = (id: string): boolean => id !== ALL && id !== LOCAL && /^[a-z0-9:]+$/.test(id);

const idOf = (l: unknown): string | null => (l && typeof (l as Json).id === 'string' && /^[a-z0-9:]+$/.test((l as Json).id) ? (l as Json).id : null);

/** The lists to choose from, labelled. */
export function listChoicesOf(answer: Json | null | undefined, words: ListWords): ListChoice[] {
  const out: ListChoice[] = [];
  if (answer?.signedIn === true) {
    for (const l of Array.isArray(answer.lists) ? answer.lists : []) {
      const id = idOf(l);
      if (id) out.push({ id, label: typeof l.name === 'string' && l.name ? l.name : words.defaultName, default: l.default === true });
    }
    for (const l of Array.isArray(answer.auto) ? answer.auto : []) {
      const id = idOf(l);
      if (id === 'auto:own') out.push({ id, label: words.own, default: false });
      else if (id === 'auto:records') out.push({ id, label: words.records, default: false });
    }
  }
  out.push({ id: LOCAL, label: words.local, default: false }, { id: ALL, label: words.all, default: false });
  return out;
}

/** The list opened first: the account's default, else everything. */
export function defaultChoiceOf(choices: ListChoice[]): string {
  return choices.find((c) => c.default)?.id ?? ALL;
}

/**
 * A list's items as rows to place. A PS.com list's items (as `GET lists/{id}` gives them) take the
 * machines list's row where it has the same ref, else a catalog row made from the item; what cannot
 * be used (gone, private) is counted. The pane's own lists are the machines list's rows.
 */
export function rowsOfList(list: Json[] | string, machines: MachineRow[]): { rows: MachineRow[]; unavailable: number } {
  if (list === ALL) return { rows: machines, unavailable: 0 };
  if (list === LOCAL) return { rows: machines.filter((m) => m.source === 'local'), unavailable: 0 };
  const rows: MachineRow[] = [];
  let unavailable = 0;
  for (const item of Array.isArray(list) ? list : []) {
    if (item?.status !== 'ok' || typeof item.ref !== 'string') { unavailable += 1; continue; }
    const listed = machines.find((m) => m.ref === item.ref);
    if (listed) { rows.push(listed); continue; }
    const display = item.display && typeof item.display === 'object' ? item.display : {};
    rows.push({
      ref: item.ref,
      label: display.ja || display.en || item.item || item.ref,
      source: 'catalog',
      kind: typeof item.kind === 'string' ? item.kind : 'machine',
      ...(typeof item.category === 'string' ? { category: item.category } : {}),
      ...(typeof item.maker === 'string' ? { maker: item.maker } : {}),
      display: { ja: display.ja, en: display.en },
    });
  }
  return { rows, unavailable };
}
