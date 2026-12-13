/**
 * The lists a record is chosen from, shared by 「記録を開く」 and 「比べる」: the episodes of the trials
 * the hub lists (`GET trials`) and the signed-in person's records of PS.com (`GET records/mine`),
 * each a <select> under a title, one taken by choosing it.
 */
import type { Api } from './comms-client.js';
import { say as word, type WordKey } from './words.js';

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
