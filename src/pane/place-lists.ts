/**
 * 配置's lists (2026-12-14; the design's 7 節「ペイン」, growth drafts/2026-12-12-asset-lists), as one
 * menu (the owner, the same day: fewer controls). Signed in, each of the account's PS.com lists is a
 * heading over the items it holds (`GET lists`, `GET lists/{id}`), and this computer's folders are
 * the last heading (the pane's own automatic list). Signed out or offline there are no lists, and
 * 配置 lists everything as it did before lists, by where it comes from.
 *
 * No DOM here: place-ui.ts draws it.
 */
import type { MachineRow } from './place-ui.js';

type Json = Record<string, any>;

export interface ListWords { defaultName: string; own: string; records: string; local: string }
export interface ListLabel { id: string; label: string }
export interface MenuGroup { label: string; rows: MachineRow[] }

const idOf = (l: unknown): string | null => (l && typeof (l as Json).id === 'string' && /^[a-z0-9:]+$/.test((l as Json).id) ? (l as Json).id : null);

/** The account's PS.com lists, labelled, in order (none signed out). */
export function listLabelsOf(answer: Json | null | undefined, words: ListWords): ListLabel[] {
  if (answer?.signedIn !== true) return [];
  const out: ListLabel[] = [];
  for (const l of Array.isArray(answer.lists) ? answer.lists : []) {
    const id = idOf(l);
    if (id) out.push({ id, label: typeof l.name === 'string' && l.name ? l.name : words.defaultName });
  }
  for (const l of Array.isArray(answer.auto) ? answer.auto : []) {
    const id = idOf(l);
    if (id === 'auto:own') out.push({ id, label: words.own });
    else if (id === 'auto:records') out.push({ id, label: words.records });
  }
  return out;
}

/**
 * A list's items as rows to place: the machines list's row where it has the same ref, else a catalog
 * row made from the item; what cannot be used (gone, private) is counted.
 */
export function rowsOfList(items: Json[], machines: MachineRow[]): { rows: MachineRow[]; unavailable: number } {
  const rows: MachineRow[] = [];
  let unavailable = 0;
  for (const item of Array.isArray(items) ? items : []) {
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

/**
 * 配置's groups with lists: each list (in order) over its items, then this computer's folders; a group
 * with nothing to place is left out. Null when there are no lists (signed out, offline): 配置 then
 * lists everything by where it comes from.
 */
export function menuGroupsOf(lists: { label: string; items: Json[] }[], machines: MachineRow[], words: ListWords): MenuGroup[] | null {
  if (lists.length === 0) return null;
  const groups: MenuGroup[] = lists.map(({ label, items }) => ({ label, rows: rowsOfList(items, machines).rows }));
  groups.push({ label: words.local, rows: machines.filter((m) => m.source === 'local') });
  return groups.filter((g) => g.rows.length > 0);
}
