/**
 * The episodes of the trials run on this computer (`ps trial`, or `psbx sim trial run`), offered in
 * the pane: each by its trial, its number and how it ended, and opened as a record of its own. The
 * same rules as psbx's stage hub (hub/trials.py), over several folders instead of one.
 *
 * A trial is a folder `<trial folder>/<trial>/` with `episodes.jsonl`: one line per episode, with
 * `episode` (a whole number), `result` (success, fail or unknown) and `record` (the recording's path
 * inside the trial's folder). Lines that are not so, or whose recording is not a file inside the
 * trial's folder, are left out. The hub's trial folders come in order (the default one first); a
 * trial of the same name in a later folder is left out.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';

type Json = Record<string, any>;

const RESULTS = new Set(['success', 'fail', 'unknown']);

/** One episode listed: `reason` says why one did not succeed. */
export interface EpisodeRow { trial: string; episode: number; result: string; reason?: string }

/** There is no such episode (or its recording is not a record): the words say which. */
export class NoEpisode extends Error {}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether `path` is `root` itself or inside it. */
function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** The lines of a trial's episodes.jsonl that name an episode whose recording is in the trial's own folder. */
function linesOf(trial: string): { line: Json; path: string }[] {
  let text: string;
  let root: string;
  try {
    text = readFileSync(join(trial, 'episodes.jsonl'), 'utf8');
    root = realpathSync(trial);
  } catch { return []; }
  const out: { line: Json; path: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line: unknown;
    try { line = JSON.parse(raw); } catch { continue; }
    if (!isObject(line)) continue;
    const { episode, result, record } = line;
    if (typeof episode !== 'number' || !Number.isInteger(episode) || !RESULTS.has(result) || typeof record !== 'string') continue;
    let path: string;
    try {
      path = realpathSync(join(trial, record));
      if (!inside(root, path) || !statSync(path).isFile()) continue;
    } catch { continue; }
    out.push({ line, path });
  }
  return out;
}

/** The trials of the folders by name, each from the first folder that has it. */
function trialsOf(folders: string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const folder of folders) {
    let names: string[];
    try { names = readdirSync(folder); } catch { continue; }
    for (const name of names.sort()) {
      if (found.has(name)) continue;
      try { if (!statSync(join(folder, name, 'episodes.jsonl')).isFile()) continue; } catch { continue; }
      found.set(name, join(folder, name));
    }
  }
  return found;
}

/** `[{trial, episode, result, reason?}]`, by trial then number. */
export function listEpisodes(folders: string[]): EpisodeRow[] {
  const out: EpisodeRow[] = [];
  const trials = [...trialsOf(folders)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [trial, dir] of trials) {
    for (const { line } of linesOf(dir).sort((a, b) => a.line.episode - b.line.episode)) {
      const row: EpisodeRow = { trial, episode: line.episode, result: line.result };
      if (typeof line.reason === 'string' && line.reason && line.result !== 'success') row.reason = line.reason;
      out.push(row);
    }
  }
  return out;
}

/** Whether `trial` can name a trial's folder: no path separator, not `.` or `..`. */
export function isTrialName(trial: unknown): trial is string {
  return typeof trial === 'string' && trial !== '' && !/[\\/\0]/.test(trial) && trial !== '.' && trial !== '..';
}

/**
 * One episode's recording as a record of its own (named `<trial> #<n>`, with where it came from in
 * `source`); NoEpisode when there is no such episode. The trial's own file is not changed.
 */
export function episodeRecord(folders: string[], trial: unknown, episode: unknown): Json {
  if (!isTrialName(trial) || typeof episode !== 'number' || !Number.isInteger(episode)) throw new NoEpisode('no such episode');
  const dir = trialsOf(folders).get(trial);
  const found = dir ? linesOf(dir).find(({ line }) => line.episode === episode) : undefined;
  if (!found) throw new NoEpisode(`${trial} has no episode ${episode}`);
  let record: unknown;
  try { record = JSON.parse(readFileSync(found.path, 'utf8')); } catch (e) {
    throw new NoEpisode(`${trial} #${episode}: ${(e as Error).message}`);
  }
  if (!isObject(record)) throw new NoEpisode(`${trial} #${episode} is not a record`);
  return {
    ...record,
    name: `${trial} #${episode}`,
    source: { trial, episode, seed: found.line.seed ?? null, result: found.line.result },
  };
}
