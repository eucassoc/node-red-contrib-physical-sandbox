/**
 * A LeRobot dataset in a folder of this computer and an Isaac Lab recording (HDF5) of this computer, as a
 * record of the pane — for 「記録を開く」 and for 「比べる」, as a Hugging Face episode is (lerobot.ts).
 * The files are read by this page and never sent: a folder's with lerobot-read.js's localDataset (its
 * Parquet files a slice at a time, by hyparquet), a HDF5 file's with isaac-read.js over jsfive (the whole
 * file in memory, so a file over HDF5_LIMIT_MB is refused before it is read). Both readers are had when
 * the first file is read. The same rules as PS.com's dataset-rules.js (createFolderReader, createIsaacReader).
 *
 * The Isaac Lab reading is written against sample files only (tests/fixtures/isaac-*.hdf5), not a real
 * Isaac Lab recording, and the time between its samples is assumed (isaac-read.js's ISAAC_STEP_S): said so.
 */
import { localDataset, readEpisode } from '../pscom/lerobot-read.js';
import { ISAAC_STEP_S, isaacRecording, readIsaacDemo } from '../pscom/isaac-read.js';
import { DatasetRefusal, LEROBOT_REFUSALS, heldText, lerobotMotion, motionFor, recordFrom, refusalText, type DatasetRecord } from './lerobot.js';
import { buttonOf, labelOf, onLang, say as word, type WordKey } from './words.js';

type Json = Record<string, any>;
type Say = (text: string) => void;

/** An episode field's text: a whole number from 0 (empty is 0), else null. */
export function episodeOf(text: string): number | null {
  const typed = String(text ?? '').trim();
  if (typed === '') return 0;
  return /^\d+$/.test(typed) ? Number(typed) : null;
}

/** The name of the LeRobot dataset in a folder chosen (its files, as <input webkitdirectory> hands them), or null when it has none. */
export const folderNameOf = (files: ArrayLike<File> | null | undefined): string | null => (localDataset(files, {}) as { name: string } | null)?.name ?? null;

/** lerobot-read.js's refusals for a dataset in a folder: said of a folder of this computer, not of a fetch. */
const FOLDER_REFUSALS: Record<string, WordKey> = {
  ...LEROBOT_REFUSALS, offline: 'folderInfo', 'not-found': 'folderInfo', 'not-public': 'folderInfo', 'bad-data': 'folderBadData', unreadable: 'folderUnreadable',
};

/** Reads an episode of the dataset in a folder: `(files, episodeText)`; throws a DatasetRefusal when it cannot. */
export type FolderReader = (files: ArrayLike<File>, episodeText: string) => Promise<DatasetRecord>;

/**
 * What reads an episode of a LeRobot dataset in a folder of this computer, as createDatasetReader's does
 * one on Hugging Face, with `source: { folder, episode }` and the label `name#3`. Nothing is fetched.
 */
export function createFolderReader(deps: {
  /** hyparquet's parquetMetadataAsync and parquetReadObjects, had only when the folder has a dataset. */
  parquet: () => Promise<any>;
  /** The bundle.json of a product of the catalog (as the stage has it). */
  bundleOf: (product: string) => Promise<Json>;
  now?: () => string;
}): FolderReader {
  const now = deps.now ?? (() => new Date().toISOString());
  return async (files, episodeText) => {
    const episode = episodeOf(episodeText);
    if (episode === null) throw new DatasetRefusal('localBadEpisode');
    if (!folderNameOf(files)) throw new DatasetRefusal('localNoFolder');
    const dataset = localDataset(files, await deps.parquet()) as { name: string; ref: Json; deps: Json };
    let read: Json;
    try {
      read = await readEpisode({ ...dataset.ref, episode } as any, dataset.deps as any);
    } catch (e) {
      const code = String((e as { code?: unknown })?.code ?? '');
      if (!Object.hasOwn(FOLDER_REFUSALS, code)) throw e;
      throw new DatasetRefusal(FOLDER_REFUSALS[code], code === 'no-episode' ? { n: episode } : {});
    }
    const { motion, product } = await lerobotMotion(read, deps.bundleOf);
    const { name } = dataset;
    return {
      record: recordFrom({ motion, product, repo: name, episode, createdAt: now(), source: { folder: name, episode } }),
      label: `${name}#${episode}`,
      held: Array.isArray(motion.held) ? motion.held : [],
    };
  };
}

/**
 * The largest HDF5 file opened, in MB (PS.com's HDF5_LIMIT_MB). jsfive reads a file whole into the page's
 * memory, so a file over this is refused before it is read, rather than the pane freezing. A recording of
 * joints alone is far under it; one with camera images can be many GB, of which only the joints are used.
 */
export const HDF5_LIMIT_MB = 512;
const MB = 1024 * 1024;

/** isaac-read.js's refusals, each with its own sentence. */
const ISAAC_REFUSALS: Record<string, WordKey> = {
  'not-isaac': 'notIsaac', 'no-robot': 'isaacNoRobot', 'no-episode': 'noDemo', relative: 'isaacRelative', 'bad-data': 'isaacBadData',
};
const isaacRefusal = (e: unknown, params: Record<string, unknown> = {}): unknown => {
  const code = String((e as { code?: unknown })?.code ?? '');
  if (!Object.hasOwn(ISAAC_REFUSALS, code)) return e;
  return new DatasetRefusal(ISAAC_REFUSALS[code], code === 'no-episode' ? params : {});
};

/** A HDF5 file read for its demos: what `read` needs. */
export interface IsaacListed {
  name: string;
  env: string;
  demos: { name: string; index: number; steps: number }[];
  robot: Json;
  file: unknown;
}
export interface IsaacReader {
  /** Reads the file (refused over HDF5_LIMIT_MB): its demos. */
  list(file: File): Promise<IsaacListed>;
  /** One demo (by its number) as a record: `source: { isaacLab, demo }`, the label `file#1`, `assumedStep`. */
  read(listed: IsaacListed, index: number): Promise<DatasetRecord>;
}

export function createIsaacReader(deps: {
  /** jsfive (its File), had when the first file is read. */
  hdf5: () => Promise<{ File: new (buffer: ArrayBuffer, name: string) => unknown }>;
  bundleOf: (product: string) => Promise<Json>;
  now?: () => string;
}): IsaacReader {
  const now = deps.now ?? (() => new Date().toISOString());
  async function list(file: File): Promise<IsaacListed> {
    const name = String(file?.name ?? '');
    const size = Number(file?.size);
    if (!(size <= HDF5_LIMIT_MB * MB)) throw new DatasetRefusal('hdf5TooLarge', { file: name, mb: Math.ceil(size / MB), limit: HDF5_LIMIT_MB });
    const { File: Hdf5File } = await deps.hdf5();
    let opened: unknown;
    try {
      opened = new Hdf5File(await file.arrayBuffer(), name);
    } catch {
      throw new DatasetRefusal('notHdf5', { file: name });
    }
    let recording: Json;
    try {
      recording = isaacRecording(opened);
    } catch (e) {
      throw isaacRefusal(e);
    }
    return { name, env: recording.env, demos: recording.demos, robot: recording.robot, file: opened };
  }

  async function read(listed: IsaacListed, index: number): Promise<DatasetRecord> {
    let demo: Json;
    try {
      demo = readIsaacDemo(listed.file, index);
    } catch (e) {
      throw isaacRefusal(e, { n: index });
    }
    const { motion, product } = await motionFor(demo, {
      robot: listed.robot, product: listed.robot.product, bundleOf: deps.bundleOf, noRobot: () => new DatasetRefusal('isaacNoRobot'),
    });
    const demoName = listed.demos.find((d) => d.index === index)?.name ?? `demo_${index}`;
    return {
      record: recordFrom({ motion, product, repo: listed.name, episode: index, createdAt: now(), source: { isaacLab: listed.name, demo: demoName } }),
      label: `${listed.name}#${index}`,
      held: Array.isArray(motion.held) ? motion.held : [],
      assumedStep: demo.assumedStep === true,
    };
  }

  return { list, read };
}

/** What is said with an episode or a demo read: what is held, and for an Isaac Lab demo that its step is assumed; '' for neither. */
export function localNote(got: DatasetRecord): string {
  return [heldText(got), got.assumedStep ? word('isaacAssumed', { s: ISAAC_STEP_S }) : ''].filter(Boolean).join(' ');
}

/** The readers of this computer's files, handed to 記録 ▾ and to 「比べる」. */
export interface LocalReaders {
  folder: FolderReader;
  isaac: IsaacReader;
}

// ---- the two fields ----

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] => {
  const made = document.createElement(tag);
  if (className) made.className = className;
  return made;
};

/** A chooser's button and the name of what was chosen beside it, over the hidden input it clicks. */
function pickRow(key: WordKey, input: HTMLInputElement): { row: HTMLElement; name: HTMLElement } {
  const row = make('div', 'ps-row ps-local-pick');
  const pick = buttonOf(key, 'ps-button ps-small');
  pick.addEventListener('click', () => input.click());
  const name = make('span', 'ps-line ps-local-name');
  row.append(pick, name, input);
  return { row, name };
}

/**
 * The folder's field: a folder chooser and the folder's name, the episode (0 to begin with), one button,
 * and a line saying where the files go. The files chosen are kept until another folder is chosen; `go`
 * is given them with the episode typed, and the button waits until it is done.
 */
export function folderField(o: { button: WordKey; hint: WordKey; say: Say; go: (files: File[], episodeText: string) => Promise<void> }): {
  block: HTMLFormElement; input: HTMLInputElement; episode: HTMLInputElement; name: HTMLElement;
} {
  const block = make('form', 'ps-local ps-folder');
  const input = make('input');
  input.type = 'file';
  input.name = 'folder';
  input.setAttribute('webkitdirectory', '');
  input.hidden = true;
  const { row: pick, name } = pickRow('folderPick', input);
  const row = make('div', 'ps-row');
  const number = labelOf('datasetEpisode', 'label');
  number.className = 'ps-field ps-dataset-episode';
  const episode = make('input');
  Object.assign(episode, { name: 'episode', type: 'number', min: '0', step: '1', value: '0' });
  number.append(episode);
  const button = buttonOf(o.button);
  button.type = 'submit';
  row.append(number, button);
  const hint = labelOf(o.hint, 'p');
  hint.className = 'ps-hint';
  block.append(pick, row, hint);

  let files: File[] | null = null;
  input.addEventListener('change', () => {
    const chosen = Array.from(input.files ?? []);
    input.value = ''; // the same folder can be chosen again
    if (!chosen.length) return;
    const folder = folderNameOf(chosen);
    files = folder ? chosen : null;
    name.textContent = folder ?? '';
    if (!folder) o.say(word('localNoFolder'));
  });
  block.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    if (!files) { o.say(word('folderFirst')); return; }
    button.disabled = true;
    try { await o.go(files, episode.value); } finally { button.disabled = false; }
  });
  return { block, input, episode, name };
}

/**
 * The HDF5 field: a file chooser and the file's name, its demos (with their steps) listed once it is
 * chosen and read with `list`, one button, the line saying the step is assumed, and where the file goes.
 */
export function hdf5Field(o: {
  button: WordKey; hint: WordKey; say: Say;
  list: (file: File) => Promise<IsaacListed>;
  go: (listed: IsaacListed, index: number) => Promise<void>;
}): { block: HTMLFormElement; input: HTMLInputElement; demos: HTMLSelectElement; name: HTMLElement } {
  const block = make('form', 'ps-local ps-hdf5');
  const input = make('input');
  input.type = 'file';
  input.name = 'hdf5';
  input.accept = '.hdf5,.h5';
  input.hidden = true;
  const { row: pick, name } = pickRow('hdf5Pick', input);
  const row = make('div', 'ps-row');
  const demos = make('select', 'ps-select');
  demos.name = 'demo';
  demos.hidden = true;
  const button = buttonOf(o.button);
  button.type = 'submit';
  row.append(demos, button);
  const assumed = make('p', 'ps-hint');
  assumed.dataset.word = 'isaacAssumed';
  const hint = labelOf(o.hint, 'p');
  hint.className = 'ps-hint';
  block.append(pick, row, assumed, hint);

  let listed: IsaacListed | null = null;
  let busy = false;
  const fill = (): void => {
    assumed.textContent = word('isaacAssumed', { s: ISAAC_STEP_S });
    demos.setAttribute('aria-label', word('hdf5Demo'));
    if (!listed) return;
    for (const [i, demo] of listed.demos.entries()) {
      const option = demos.options[i];
      if (option) option.textContent = word('hdf5DemoOption', { name: demo.name, steps: Number.isFinite(demo.steps) ? demo.steps : '?' });
    }
  };
  fill();
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = ''; // the same file can be chosen again
    if (!file || busy) return;
    busy = true;
    listed = null;
    demos.replaceChildren();
    demos.hidden = true;
    name.textContent = file.name;
    o.say(word('hdf5Reading', { file: file.name }));
    try {
      listed = await o.list(file);
    } catch (e) {
      name.textContent = '';
      o.say(refusalText(e, 'localFailed'));
      return;
    } finally {
      busy = false;
    }
    demos.replaceChildren(...listed.demos.map((demo) => Object.assign(make('option'), { value: String(demo.index) })));
    fill();
    demos.hidden = false;
    o.say('');
  });
  block.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || button.disabled) return;
    if (!listed) { o.say(word('hdf5First')); return; }
    button.disabled = true;
    try { await o.go(listed, Number(demos.value)); } finally { button.disabled = false; }
  });
  // The demos' lines and the assumed step in the language shown now
  onLang(fill);
  return { block, input, demos, name };
}
