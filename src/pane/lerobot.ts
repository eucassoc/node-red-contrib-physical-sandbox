/**
 * A LeRobot episode on Hugging Face as a record of the pane: the page itself reads it from
 * huggingface.co (lerobot-read.js, PS.com's), turns its values into the joint angles of the
 * catalog's robot by its bundle's limits, and hands back a record like one read from a file — for
 * 「記録を開く」 and for 「比べる」. Nothing of the dataset goes to the hub from here.
 */
import { catalogProductFor, motionOf, parseDatasetRef, readEpisode, readableRobots, recordOf, robotByNames, robotFor } from '../pscom/lerobot-read.js';
import { buttonOf, labelOf, say as word, type WordKey } from './words.js';

type Json = Record<string, any>;

/** Why an episode could not be had, as a word of the pane. */
export class DatasetRefusal extends Error {
  constructor(readonly key: WordKey, readonly params: Record<string, unknown> = {}) {
    super(key);
  }
}

/** What the pane says for something thrown while an episode was read (`fallback`: for anything not a refusal). */
export const refusalText = (e: unknown, fallback: WordKey = 'failed'): string => (e instanceof DatasetRefusal ? word(e.key, e.params) : word(fallback));

/** lerobot-read.js's refusals (its `code`), each with its own sentence. */
export const LEROBOT_REFUSALS: Record<string, WordKey> = {
  offline: 'datasetOffline', 'not-found': 'datasetNotFound', 'not-public': 'datasetNotPublic', version: 'datasetVersion',
  'no-feature': 'datasetNoFeature', 'no-episode': 'datasetNoEpisode', 'bad-data': 'datasetBadData',
  unreadable: 'datasetUnreadable',
};

/**
 * The dataset and the episode the field names: what parseDatasetRef takes ("org/name", "org/name#3",
 * the address); an episode in the text comes first, else the episode field, else 0. Null when it
 * names none.
 */
export function datasetRefOf(text: string, episodeText: string): { repo: string; episode: number } | null {
  const ref = parseDatasetRef(text);
  if (!ref) return null;
  if (ref.episode !== null) return { repo: ref.repo, episode: ref.episode };
  const typed = String(episodeText ?? '').trim();
  if (typed !== '' && !/^\d+$/.test(typed)) return null;
  return { repo: ref.repo, episode: typed === '' ? 0 : Number(typed) };
}

/** A robot's joint limits from its bundle.json: `{name: [lower, upper]}` for each joint that moves and has both. */
export function limitsOf(bundle: unknown): Record<string, [number, number]> {
  const joints = Array.isArray((bundle as Json)?.joints) ? (bundle as Json).joints : [];
  const out: Record<string, [number, number]> = {};
  for (const joint of joints) {
    if (typeof joint?.name !== 'string' || joint.type === 'fixed' || !Number.isFinite(joint.lower) || !Number.isFinite(joint.upper)) continue;
    out[joint.name] = [joint.lower, joint.upper];
  }
  return out;
}

/** An episode read: the record, and what it is called (`org/name#3`). */
export interface DatasetRecord {
  record: Json;
  label: string;
  /** What the dataset has but is not moved (a gripper whose values are not the finger joint's angle). */
  held?: string[];
  /** The time between samples was not in the file and was assumed (an Isaac Lab recording). */
  assumedStep?: boolean;
}
/** A line to add to what is said when part of the dataset was not moved; '' when all of it was. */
export function heldText(got: DatasetRecord): string {
  const held = got.held ?? [];
  if (!held.length) return '';
  // Many (the fingers of two hands): the first two and how many more
  return word('datasetHeld', { names: held.length > 3 ? word('datasetHeldMany', { first: held.slice(0, 2).join(', '), n: held.length - 2 }) : held.join(', ') });
}
/** Reads what the field names; throws a DatasetRefusal when it cannot. */
export type DatasetReader = (text: string, episodeText: string) => Promise<DatasetRecord>;

/** lerobot-read.js's recordOf, typed for the pane. */
export const recordFrom = recordOf as unknown as (o: Json) => Json;

/**
 * The motion of what was read (`{ names, t, values, info }`) as radians of a catalog robot, with its
 * `product`: `robot` is the table it is read by (null: told by its joints' names, robotByNames); its
 * limits are its bundle's. Throws a DatasetRefusal: notDrawn, datasetUnits, datasetNoLimits, or `noRobot()`.
 */
export async function motionFor(read: Json, o: { robot: Json | null; product: string; bundleOf: (product: string) => Promise<Json>; noRobot: () => DatasetRefusal }): Promise<{ motion: Json; product: string }> {
  let bundle: Json;
  try { bundle = await o.bundleOf(o.product); } catch { throw new DatasetRefusal('notDrawn', { product: o.product }); }
  const robot = o.robot ?? robotByNames(read.info, o.product, limitsOf(bundle));
  if (!robot) throw o.noRobot();
  try {
    return { motion: motionOf(read, robot, limitsOf(bundle)), product: robot.product };
  } catch (e) {
    // Values in other units than the robot's table is for (an arm recorded in degrees) are said, not drawn wrongly
    throw new DatasetRefusal((e as { code?: unknown })?.code === 'units' ? 'datasetUnits' : 'datasetNoLimits', { product: robot.product });
  }
}

/**
 * A LeRobot episode's motion. The robot: one with a table of its own (the SO arm, the OpenArm), else a
 * robot of the catalog that the dataset's type names and whose joints the dataset names as the catalog
 * does. Any other is said by its type, with the robots that are read: never guessed.
 */
export function lerobotMotion(read: Json, bundleOf: (product: string) => Promise<Json>): Promise<{ motion: Json; product: string }> {
  const noRobot = (): DatasetRefusal => new DatasetRefusal('datasetNoRobot', {
    type: typeof read.info?.robot_type === 'string' && read.info.robot_type ? read.info.robot_type : '?',
    robots: (readableRobots() as string[]).join(', '),
  });
  const robot: Json | null = robotFor(read.info);
  const product: string | null = robot?.product ?? catalogProductFor(read.info);
  if (!product) return Promise.reject(noRobot());
  return motionFor(read, { robot, product, bundleOf, noRobot });
}

export function createDatasetReader(deps: {
  /** The page's own fetch: straight to huggingface.co, never with the hub's token. */
  fetchImpl: (url: string, init?: any) => Promise<any>;
  /** hyparquet, loaded when the first dataset is read. */
  parquet: () => Promise<any>;
  /** The bundle.json of a product of the catalog (as the stage has it). */
  bundleOf: (product: string) => Promise<Json>;
  now?: () => string;
}): DatasetReader {
  const now = deps.now ?? (() => new Date().toISOString());
  return async (text, episodeText) => {
    const ref = datasetRefOf(text, episodeText);
    if (!ref) throw new DatasetRefusal('datasetBadRef');
    let read: Json;
    try {
      read = await readEpisode(ref, { fetchImpl: deps.fetchImpl, parquet: await deps.parquet() });
    } catch (e) {
      const code = String((e as { code?: unknown })?.code ?? '');
      if (!Object.hasOwn(LEROBOT_REFUSALS, code)) throw e;
      throw new DatasetRefusal(LEROBOT_REFUSALS[code], code === 'no-episode' ? { n: ref.episode } : {});
    }
    const { motion, product } = await lerobotMotion(read, deps.bundleOf);
    const held: string[] = Array.isArray(motion.held) ? motion.held : [];
    return { record: recordFrom({ motion, product, repo: ref.repo, episode: ref.episode, createdAt: now() }), label: `${ref.repo}#${ref.episode}`, held };
  };
}

/**
 * The field of a dataset: its name or address, the episode (0 to begin with), one button, and a
 * line saying where the data goes. `go` is given what was typed; the button waits until it is done.
 */
export function datasetField(o: { button: WordKey; hint: WordKey; go: (text: string, episodeText: string) => Promise<void> }): { block: HTMLFormElement; text: HTMLInputElement; episode: HTMLInputElement } {
  const block = document.createElement('form');
  block.className = 'ps-dataset';
  const row = document.createElement('div');
  row.className = 'ps-row';
  const name = labelOf('datasetLabel', 'label');
  name.className = 'ps-field ps-dataset-name';
  const text = document.createElement('input');
  Object.assign(text, { name: 'dataset', type: 'text', autocomplete: 'off', placeholder: 'org/name#3' });
  name.append(text);
  const number = labelOf('datasetEpisode', 'label');
  number.className = 'ps-field ps-dataset-episode';
  const episode = document.createElement('input');
  Object.assign(episode, { name: 'episode', type: 'number', min: '0', step: '1', value: '0' });
  number.append(episode);
  const button = buttonOf(o.button);
  button.type = 'submit';
  row.append(name, number, button);
  const hint = labelOf(o.hint, 'p');
  hint.className = 'ps-hint';
  block.append(row, hint);
  block.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!text.value.trim() || button.disabled) return;
    button.disabled = true;
    try { await o.go(text.value, episode.value); } finally { button.disabled = false; }
  });
  return { block, text, episode };
}
