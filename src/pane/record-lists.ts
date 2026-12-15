/**
 * The lists a record is chosen from, shared by 「記録を開く」 and 「比べる」: the episodes of the trials
 * the hub lists (`GET trials`) and the signed-in person's records of PS.com (`GET records/mine`),
 * each a <select> under a title, one taken by choosing it.
 */
import type { Api } from './comms-client.js';
import { buttonOf, onLang, say as word, type WordKey } from './words.js';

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

/**
 * **PS.com の公開記録** (2026-12-15, the owner): a field that takes a name as well as handle/name, with
 * its button (`button`). handle/name is given to `open` as it is; other words are looked for in PS.com's
 * public records by the hub, and what is found is listed under the field, to be chosen (even one alone):
 * `open` is given its `handle/name:version`. The words go to PS.com's search only.
 */
export function publicRecordField(api: Api, say: (text: string) => void, button: WordKey, open: (ref: string) => void | Promise<void>): HTMLFormElement {
  const form = document.createElement('form');
  form.className = 'ps-row ps-public';
  form.dataset.form = 'pscom';
  const input = document.createElement('input');
  Object.assign(input, { name: 'ref', type: 'text', autocomplete: 'off', placeholder: word('publicPlaceholder') });
  onLang(() => { input.placeholder = word('publicPlaceholder'); });
  const go = buttonOf(button);
  go.type = 'submit';
  const found = document.createElement('select');
  found.className = 'ps-select';
  found.name = 'found';
  found.hidden = true;
  let rows: FoundRecord[] = [];
  form.append(input, go, found);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    rows = [];
    found.hidden = true;
    if (isRecordName(text)) { input.value = ''; await open(text); return; }
    let answer: any;
    try { answer = await api.get(`records/search?q=${encodeURIComponent(text)}`); } catch { answer = { offline: true }; }
    rows = (Array.isArray(answer?.rows) ? answer.rows : []).filter((r: any): r is FoundRecord => typeof r?.ref === 'string' && typeof r?.version === 'string');
    if (rows.length === 0) { say(word(answer?.offline ? 'publicOffline' : 'publicNone', { q: text })); return; }
    const head = document.createElement('option');
    head.value = '';
    head.textContent = word('publicFound', { n: rows.length });
    found.replaceChildren(head, ...rows.map((r, i) => Object.assign(document.createElement('option'), { value: String(i), textContent: foundLine(r) })));
    found.selectedIndex = 0;
    found.hidden = false;
  });
  onChosen(found, () => rows, (r) => open(`${r.ref}:${r.version}`));
  return form;
}
