/**
 * The lists a record is chosen from, shared by 「記録を開く」 and 「比べる」: the episodes of the trials
 * the hub lists (`GET trials`) and the signed-in person's records of PS.com (`GET records/mine`),
 * each a <select> under a title, one taken by choosing it.
 */
import type { Api } from './comms-client.js';
import { onLang, say as word, type WordKey } from './words.js';

/** One of the signed-in person's records as the hub lists it, and its line in the list. */
export interface OwnRecord { ref: string; version: string; title?: string }
export const ownRecordLine = (r: OwnRecord): string => (r.title ? word('ownRecordLine', { title: r.title, ref: r.ref }) : r.ref);

/** An episode of a trial as the hub lists it. */
export interface Episode { trial: string; episode: number; result: 'success' | 'fail' | 'unknown'; reason?: string }

const RESULT_WORDS: Record<Episode['result'], WordKey> = { success: 'trialSuccess', fail: 'trialFail', unknown: 'trialUnknown' };

/** An episode's line in the list: its trial, its number, how it ended (and why, when it did not succeed). */
export function episodeLine(e: Episode): string {
  const result = word(RESULT_WORDS[e.result] ?? 'trialUnknown');
  return word('episodeLine', { trial: e.trial, n: e.episode, result: e.reason ? word('episodeWhy', { result, reason: e.reason }) : result });
}

/** The episodes of the hub's trials; none when it cannot be asked. */
export async function listEpisodes(api: Api): Promise<Episode[]> {
  let rows: unknown = [];
  try { rows = (await api.get('trials')).episodes; } catch { rows = []; }
  return (Array.isArray(rows) ? rows : []).filter((e): e is Episode => typeof e?.trial === 'string' && Number.isInteger(e?.episode) && typeof e?.result === 'string');
}

/** The signed-in person's records of PS.com; none when signed out or when it cannot be asked. */
export async function listOwn(api: Api): Promise<OwnRecord[]> {
  let rows: unknown = [];
  try { rows = (await api.get('records/mine')).rows; } catch { rows = []; }
  return (Array.isArray(rows) ? rows : []).filter((r): r is OwnRecord => typeof r?.ref === 'string' && typeof r?.version === 'string');
}

/** A list written into its <select>: its title first, then a line per row; hidden when it has none. */
export function fillList<T>(select: HTMLSelectElement, title: WordKey, rows: T[], line: (row: T) => string): void {
  const head = document.createElement('option');
  head.value = '';
  head.textContent = word(title);
  select.replaceChildren(head, ...rows.map((row, i) => {
    const option = document.createElement('option');
    option.value = String(i);
    option.textContent = line(row);
    return option;
  }));
  select.selectedIndex = 0;
  select.hidden = rows.length === 0;
}

/** `pick` is given the row chosen in a list; the list goes back to its title, so the same one can be chosen again. */
export function onChosen<T>(select: HTMLSelectElement, rows: () => T[], pick: (row: T) => void | Promise<void>): void {
  select.addEventListener('change', async () => {
    const chosen = rows()[Number(select.value)];
    const picked = select.value !== '' && chosen;
    select.selectedIndex = 0;
    if (picked) await pick(chosen);
  });
}

/** A public record of PS.com as the hub finds it (`GET records/search`), and its line in the list. */
export interface FoundRecord { ref: string; version: string; title?: string; updated?: string }
export const foundLine = (r: FoundRecord): string => word('publicLine', { title: r.title || r.ref, ref: r.ref, version: r.version, date: r.updated || '' });

/** handle/name, with a version or without: opened as it is, never looked for. */
export const isRecordName = (text: string): boolean => /^[^\s/:]+\/[^\s/:]+(:[^\s/:]+)?$/.test(text);

/** What a search for candidates answers: the rows, and whether PS.com could not be reached. */
export interface Found<T> { rows: T[]; offline?: boolean }

/**
 * **A record search field** (2026-12-15, the owner), マイカタログ and PS.com の公開記録 alike: no button; as
 * one types, the candidates (`find`, asked `waitMs` after the last key) stand under the field, and a
 * click on one picks it (`pick`). ↓ ↑ move through them and Enter picks the one marked, else the
 * first; Enter on what `direct` takes (handle/name, typed whole) gives it straight. An answer that
 * comes after a later one is dropped. Nothing found, or PS.com out of reach, is said under the field.
 */
export function recordSuggest<T>(o: {
  name: string; placeholder: WordKey; waitMs?: number;
  find(q: string): Promise<Found<T>>; line(row: T): string; pick(row: T): void | Promise<void>;
  direct?(text: string): boolean;
}): HTMLElement {
  const root = document.createElement('div');
  root.className = 'ps-suggest';
  const input = document.createElement('input');
  Object.assign(input, { name: o.name, type: 'text', autocomplete: 'off', placeholder: word(o.placeholder) });
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  onLang(() => { input.placeholder = word(o.placeholder); });
  const list = document.createElement('div');
  list.className = 'ps-suggest-list';
  list.setAttribute('role', 'listbox');
  root.append(input, list);
  let rows: T[] = [];
  let marked = -1;
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clear = (): void => { rows = []; marked = -1; list.replaceChildren(); };
  const choose = async (row: T): Promise<void> => { clear(); input.value = ''; await o.pick(row); };
  function draw(offline: boolean): void {
    if (rows.length === 0) {
      const none = document.createElement('p');
      none.className = 'ps-hint ps-suggest-none';
      none.textContent = word(offline ? 'publicOffline' : 'suggestNone');
      list.replaceChildren(none);
      return;
    }
    list.replaceChildren(...rows.map((row, i) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'ps-suggest-item';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(i === marked));
      item.textContent = o.line(row);
      // mousedown: the field keeps its focus until the click lands
      item.addEventListener('mousedown', (event) => event.preventDefault());
      item.addEventListener('click', () => { void choose(row); });
      return item;
    }));
  }
  async function ask(): Promise<void> {
    const n = ++asked;
    let got: Found<T>;
    try { got = await o.find(input.value.trim()); } catch { got = { rows: [], offline: true }; }
    if (n !== asked) return; // a later key was pressed: its answer is the one shown
    rows = Array.isArray(got.rows) ? got.rows.slice(0, 20) : [];
    marked = -1;
    if (!rows.length && !input.value.trim() && got.offline !== true) { clear(); return; } // no words, nothing to offer: nothing said
    draw(got.offline === true);
  }
  input.addEventListener('input', () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void ask(); }, o.waitMs ?? 250);
  });
  input.addEventListener('focus', () => { if (!list.childElementCount) void ask(); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!rows.length) return;
      event.preventDefault();
      marked = event.key === 'ArrowDown' ? (marked + 1) % rows.length : (marked <= 0 ? rows.length : marked) - 1;
      draw(false);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const text = input.value.trim();
      if (text && o.direct?.(text)) { clear(); input.value = ''; return; }
      const row = rows[marked >= 0 ? marked : 0];
      if (row) void choose(row);
    } else if (event.key === 'Escape') {
      clear();
    }
  });
  return root;
}

/**
 * **PS.com の公開記録** (2026-12-15, the owner): a name or handle/name, the candidates from PS.com's public
 * records (the hub's `records/search`) under the field as one types; one picked is opened by its
 * `handle/name:version`, handle/name typed whole and Enter opens it as it is. The words go to PS.com's search only.
 */
export function publicRecordField(api: Api, open: (ref: string) => void | Promise<void>): HTMLElement {
  const field = recordSuggest<FoundRecord>({
    name: 'ref', placeholder: 'publicPlaceholder',
    async find(q) {
      if (!q || isRecordName(q)) return { rows: [] };
      let answer: any;
      try { answer = await api.get(`records/search?q=${encodeURIComponent(q)}`); } catch { return { rows: [], offline: true }; }
      const rows = (Array.isArray(answer?.rows) ? answer.rows : []).filter((r: any): r is FoundRecord => typeof r?.ref === 'string' && typeof r?.version === 'string');
      return { rows, offline: answer?.offline === true };
    },
    line: foundLine,
    pick: (r) => open(`${r.ref}:${r.version}`),
    direct: (text) => { if (!isRecordName(text)) return false; void open(text); return true; },
  });
  field.classList.add('ps-public');
  field.dataset.form = 'pscom';
  return field;
}

/**
 * **マイカタログ** (2026-12-15, the owner): the signed-in person's own PS.com records (`rows()`, the hub's
 * `records/mine`) found by the words typed (in the name or handle/name); with no words, the newest.
 */
export function ownRecordField(rows: () => OwnRecord[], open: (ref: string) => void | Promise<void>): HTMLElement {
  const field = recordSuggest<OwnRecord>({
    name: 'own', placeholder: 'ownPlaceholder',
    async find(q) {
      const words = q.toLowerCase();
      return { rows: rows().filter((r) => !words || `${r.title ?? ''} ${r.ref}`.toLowerCase().includes(words)) };
    },
    line: ownRecordLine,
    pick: (r) => open(r.ref),
  });
  field.classList.add('ps-own');
  return field;
}
