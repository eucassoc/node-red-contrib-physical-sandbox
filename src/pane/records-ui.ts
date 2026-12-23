/**
 * 記録 ▾: what the stream holds (「流れている動きを記録中（n 件）」, 「記録を空にする」), which record a
 * save over writes (the opened one), the two saves, the export, and the copies kept while PS.com
 * could not be reached (red, with 「再送信する」, and 「ダウンロード」 and 「取り除く」 on each).
 *
 * What to do on a hit (衝突時) is under 再生; the agent's frames are 「エージェントに映像を渡す」 on the bar
 * (agent-frames-ui.ts), and signing in is 「PS.com ログイン」 at the end of the bar. A record is opened here, or played by a
 * message to `ps out`. What plays and the hits are said in the bands over the picture (collisionLines, playingLine).
 *
 * Everything the pane shows here comes from the hub's retained status, so every pane shows the same.
 */
import type { Api } from './comms-client.js';
import { PaneError } from './comms-client.js';
import { buttonOf, labelOf, lang, relabel, say as word, onLang, type WordKey } from './words.js';
import { datasetField, datasetRefOf, refusalText, type DatasetReader, type DatasetRecord } from './lerobot.js';
import { episodeOf, folderField, folderNameOf, hdf5Field, localNote, type LocalReaders } from './local-data.js';
import { episodeLine, fillList, listEpisodes, listOwn, onChosen, ownRecordField, ownRecordLine, publicRecordField, type Episode, type OwnRecord } from './record-lists.js';

type Json = Record<string, any>;

/** The hub's status (src/plugin/hub.ts Status), as the pane reads it. */
export interface PaneStatus {
  login?: { signedIn: boolean; handle: string | null };
  /** `local`: the robots only this computer has that a copy names; `file`: where it is kept (absent from an older hub). */
  unsent?: { name: string; ref: string; mode: string; title?: string; local?: string[]; file?: string }[];
  playing?: { source: string; t: number; duration: number } | null;
  agentFrames?: boolean;
  /** While a ps frames node is deployed: how often and how large the picture may go to the flow (absent from an older hub). */
  feed?: { fps: number; maxSide: number } | null;
  recorded?: number;
  opened?: { ref: string; version: string; own: boolean } | { file: string } | null;
  /** The stream holds as many states as it keeps: later ones are shown, not recorded. */
  full?: boolean;
  defaultSite?: string;
  /** Who serves the pane when it is not Node-RED (`psbx`), and what that host can do that Node-RED does with its nodes (absent on Node-RED). */
  host?: string;
  /** `agent`: the pane shows 「エージェントに映像を渡す」 (Node-RED's hub; psbx's stage says false for now). */
  /** The stage's 現地 (the shown scene's site), and the latest motion of another site not shown (2026-12-15; absent from an older hub). */
  site?: string;
  otherSite?: { site: string; at: number } | null;
  can?: { open?: boolean; trials?: boolean; pscom?: boolean; compare?: boolean; agent?: boolean };
  /** What to do on a hit and the hits now, by outside names (absent from an older hub). */
  collision?: {
    mode: CollisionMode;
    pairs: [string, string][];
    stopped: { name: string; with: string; kind?: 'robot' | 'building' | 'furniture' }[];
    paused: boolean;
    /** The robots a pane found in a building or street furniture (absent from a hub before 2026-12-09). */
    solid?: { name: string; kind: 'building' | 'furniture' }[];
    /** The robots whose setting stops on a hit (absent from a hub before 2026-12-09). */
    stops?: string[];
  };
}

/** What to do on a hit (src/plugin/collisions.ts CollisionMode). */
export type CollisionMode = 'off' | 'notify' | 'stopRobot' | 'stopAll';

/** The bands' lines: each pair hitting now, each robot stopped, and the pause. */
export function collisionLines(status: PaneStatus | null): string[] {
  const collision = status?.collision;
  if (!collision) return [];
  return [
    ...(collision.pairs ?? []).map(([a, b]) => word('collisionNow', { a, b })),
    ...(collision.stopped ?? []).map((s) => word('collisionStopped', { a: s.name, b: s.with })),
    ...(collision.paused ? [word('collisionPaused')] : []),
  ];
}

/** The stage's marks (stage.ts setCollision): both robots of each pair hit, the stopped ones stopped. */
export function collisionMarks(status: PaneStatus | null): { hit: string[]; stopped: string[] } {
  const collision = status?.collision;
  return {
    // A robot in a building or street furniture (a pane found it: 2026-12-09) is red as a pair is
    hit: [...new Set([...(collision?.pairs ?? []).flat(), ...(collision?.solid ?? []).map((s) => s.name)])],
    stopped: [...new Set((collision?.stopped ?? []).map((s) => s.name))],
  };
}

/** The hub's STREAM_MAX (src/plugin/hub.ts), for the line that says the recording is full. */
export const STREAM_MAX = 200_000;

/** How long the same other site's motion is not said again [ms] (the hubs' OTHER_SITE_MS). */
export const OTHER_SITE_MS = 30_000;

/**
 * What 「新しい記録として保存」 sends: the name as typed (spaces and any letters, as on PS.com), or
 * none. The catalog name is not asked for; the plugin makes it.
 */
export function newSaveBody(typed: string): { mode: 'new'; title?: string } {
  const title = typed.trim();
  return { mode: 'new', ...(title ? { title } : {}) };
}

/** Which saves are offered: 上書き保存 only over the signed-in person's own opened PS.com record. */
export function saveButtons(status: PaneStatus | null): { over: boolean; asNew: boolean } {
  const opened = status?.opened;
  return { over: Boolean(opened && 'ref' in opened && opened.own === true && status?.login?.signedIn), asNew: true };
}

/** Whether the pane itself opens records (the hub says so: `status.can.open`). */
export const openOffered = (status: PaneStatus | null): boolean => status?.can?.open === true;

/** Whether the hub lists the episodes of trials (psbx: run into the work folder; Node-RED: by its ps trial nodes). */
export const trialsOffered = (status: PaneStatus | null): boolean => status?.can?.trials === true;

/** Whether the hub opens records of PS.com by name (psbx: with the sign-in of `psbx login`, or none for a public one). */
export const pscomOffered = (status: PaneStatus | null): boolean => openOffered(status) && status?.can?.pscom === true;

// The lists a record is chosen from are shared with 「比べる」 (record-lists.ts)
export { episodeLine, ownRecordLine, type Episode, type OwnRecord };

/** Which hint stands under 「カメラを使う」: Node-RED's speaks of the flow, another host's does not. */
export const cameraHintKey = (status: PaneStatus | null): 'cameraHint' | 'cameraHintAlone' => (status?.host ? 'cameraHintAlone' : 'cameraHint');

/** What 「記録を開く」 sends: the record, the name of its file, and the two boxes (位置, 動き). */
export function openBody(record: unknown, file: string, boxes: { position: boolean; motion: boolean }): Json {
  return { record, file, position: boxes.position, motion: boxes.motion };
}

export const recordingLine = (status: PaneStatus | null): string => word('recording', { n: Number(status?.recorded ?? 0) });

export const fullLine = (status: PaneStatus | null): string | null => (status?.full ? word('recordingFull', { n: STREAM_MAX }) : null);

/** `said`, then once the names no robot answers to that a save or an export left out. */
function withSkipped(said: string, answer: Json): string {
  const skipped = Array.isArray(answer.skipped) ? answer.skipped.filter((n: unknown) => typeof n === 'string') : [];
  return skipped.length ? `${said} ${word('skipped', { names: skipped.join(word('nameSeparator')) })}` : said;
}

/** Why a save was kept, in the pane's language (`reasonWords` of the answer; `reason` is the Japanese the tools show). */
const keptReason = (answer: Json): string => {
  const both = answer.reasonWords;
  const chosen = both && typeof both === 'object' ? both[lang()] : undefined;
  return typeof chosen === 'string' ? chosen : String(answer.reason ?? '');
};

/** What the pane says after a save: saved, unchanged or kept, then the names left out. */
export const savedText = (answer: Json): string => withSkipped(answer.saved === false
  ? word('savedKept', { reason: keptReason(answer) })
  : word(answer.unchanged ? 'savedUnchanged' : 'saved', { ref: answer.ref, version: answer.version }), answer);

/** What the pane says after an export: the file, then the names left out. */
export const exportedText = (answer: Json): string => withSkipped(word('exported', { file: answer.file ?? answer.name }), answer);

export function openedLine(status: PaneStatus | null): string {
  const opened = status?.opened;
  const site = status?.site;
  // With the stage's 現地 where the hub says it (2026-12-15)
  if (site) {
    if (!opened) return word('openedNoneAt', { site });
    return 'ref' in opened ? word('openedRefAt', { ref: opened.ref, version: opened.version, site }) : word('openedFileAt', { file: opened.file, site });
  }
  if (!opened) return word('openedNone');
  return 'ref' in opened ? word('openedRef', { ref: opened.ref, version: opened.version }) : word('openedFile', { file: opened.file });
}

/** What plays that is not a PS.com record or a file, said in words (src/plugin/hub.ts run sources). */
const PLAYING_SOURCES: Record<string, WordKey> = { agent: 'sourceAgent', record: 'sourceRecord', mqtt: 'sourceMqtt' };

export function playingLine(status: PaneStatus | null): string | null {
  const playing = status?.playing;
  if (!playing) return null;
  const named = Object.hasOwn(PLAYING_SOURCES, playing.source) ? word(PLAYING_SOURCES[playing.source]) : playing.source;
  return word('playing', { source: named, d: Math.round(playing.duration * 10) / 10 });
}

/**
 * The red lines of the kept copies: a copy that names a robot only this computer has says so (it never
 * goes to PS.com as it is: 「再送信する」 cannot send it), and `file` says where it is kept.
 */
export const unsentLines = (status: PaneStatus | null): { name: string; text: string; local: string; file?: string }[] =>
  (status?.unsent ?? []).map((u) => ({
    name: u.name,
    text: u.title ? word('unsentTitled', { title: u.title, name: u.name }) : word('unsent', { name: u.name }),
    local: Array.isArray(u.local) && u.local.length ? word('unsentLocal', { robots: u.local.join(word('nameSeparator')) }) : '',
    ...(typeof u.file === 'string' ? { file: u.file } : {}),
  }));

/** Save a text as a file from the browser. */
function saveFile(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export interface RecordsUi {
  setStatus(status: PaneStatus): void;
  /** Open a record given as its file's text (「記録を開く」, once a file is chosen). */
  openText(text: string, file: string): Promise<void>;
  /** Ask the hub for the episodes of its trials again and list them (nothing where it lists none). */
  refreshEpisodes(): Promise<void>;
  /** Ask the hub for the signed-in person's PS.com records again and list them. */
  refreshOwn(): Promise<void>;
}

export function mountRecordsUi(opts: {
  /** 記録 ▾'s own items. */
  saveRoot: HTMLElement;
  /** Where the two saves stand on the bar, as PS.com's do (2026-12-14); without it they stay in 記録 ▾. */
  barRoot?: HTMLElement;
  api: Api;
  say: (text: string, title?: string) => void;
  /** Reads a LeRobot episode on Hugging Face as a record; with it 「記録を開く」 has the dataset's field. */
  dataset?: DatasetReader;
  /** Reads a LeRobot folder and an Isaac Lab HDF5 of this computer; with them 「記録を開く」 has their two fields. */
  local?: LocalReaders;
}): RecordsUi {
  const { api } = opts;
  // What was said last, so a note can be added to it (a dataset's gripper that is not moved)
  let lastSaid = '';
  const say = (text: string, title?: string): void => { lastSaid = text; opts.say(text, title); };
  let status: PaneStatus | null = null;
  /** The other-site motion said last. */
  let otherSaid: { site: string; at: number } | null = null;

  const fail = (e: unknown) => say(e instanceof PaneError ? e.message : word('failed'));
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] => {
    const made = document.createElement(tag);
    if (className) made.className = className;
    return made;
  };

  // ---- the stream and saving ----

  // Which record a save over writes: the one opened (here, by a ps out, or saved last)
  const openedText = el('p', 'ps-line ps-opened');
  const recordingRow = el('div', 'ps-row');
  const recordingText = el('span', 'ps-line ps-recording');
  const clearButton = buttonOf('clearRecording', 'ps-button');
  recordingRow.append(recordingText, clearButton);
  const fullText = el('p', 'ps-line ps-error');
  fullText.hidden = true;
  const saveRow = el('div', 'ps-row');
  const overButton = buttonOf('saveOver', 'ps-button ps-primary');
  const newButton = buttonOf('saveNew');
  const exportButton = buttonOf('exportRecord', 'ps-button');
  saveRow.append(overButton, newButton, exportButton);

  const newForm = el('form', 'ps-form');
  newForm.hidden = true;
  const nameField = labelOf('nameLabel', 'label');
  nameField.className = 'ps-field';
  const nameInput = el('input');
  nameInput.name = 'title';
  nameInput.type = 'text';
  nameInput.autocomplete = 'off';
  nameField.append(nameInput);
  const formRow = el('div', 'ps-row');
  const saveNewButton = buttonOf('save', 'ps-button ps-primary');
  saveNewButton.type = 'submit';
  const cancelNewButton = buttonOf('cancel');
  formRow.append(saveNewButton, cancelNewButton);
  newForm.append(nameField, formRow);

  const unsentList = el('ul', 'ps-list ps-unsent');
  const resendButton = buttonOf('resend', 'ps-menu-item');
  resendButton.hidden = true;
  resendButton.addEventListener('click', async () => {
    try {
      const answer = await api.post('unsent/send');
      say(word('resent', { n: Array.isArray(answer.sent) ? answer.sent.length : 0 }));
    } catch (e) {
      fail(e);
    }
  });
  // ---- opening and playing (`status.can.open`) ----

  // Made the first time the hub says it can
  type OpenUi = {
    /** The ways to open, after 再生 and what stands under it. */
    block: HTMLElement; pscom: HTMLButtonElement; ownRow: HTMLButtonElement; own: HTMLElement; ownNone: HTMLElement;
  };
  let openUi: OpenUi | null = null;

  // ---- 再生 and what stands under it, on every host (2026-12-15, the owner: the same on PS.com, psbx and Node-RED) ----

  const playRow = el('div', 'ps-play');
  const stopButton = buttonOf('stopPlaying', 'ps-menu-item');
  const againButton = buttonOf('playAgain', 'ps-menu-item');
  stopButton.hidden = true;
  playRow.append(againButton, stopButton);
  // What of the record goes to the stage: PS.com's two boxes (record-send.js)
  const sendBlock = el('div', 'ps-send');
  const sendRow = el('div', 'ps-row');
  const sendTitle = labelOf('sendTitle', 'span');
  sendTitle.className = 'ps-line';
  const box = (name: 'position' | 'motion', key: 'sendPosition' | 'sendMotion') => {
    const label = el('label', 'ps-check');
    const input = el('input');
    input.type = 'checkbox';
    input.name = name;
    input.checked = true;
    label.append(input, ' ', labelOf(key, 'span'));
    return { label, input };
  };
  const positionBox = box('position', 'sendPosition');
  const motionBox = box('motion', 'sendMotion');
  sendRow.append(sendTitle, positionBox.label, motionBox.label);
  const sendHint = labelOf('sendHint', 'p');
  sendHint.className = 'ps-hint';
  sendBlock.append(sendRow, sendHint);
  const boxesNow = () => ({ position: positionBox.input.checked, motion: motionBox.input.checked });
  // 衝突時 (PS.com's, moved here from its bar): what the hub does on a hit
  const collisionRow = el('div', 'ps-row ps-collision');
  const collisionTitle = labelOf('collisionTitle', 'span');
  collisionTitle.className = 'ps-line';
  const collisionSelect = el('select', 'ps-select');
  collisionSelect.name = 'collision';
  const COLLISION_MODES: [CollisionMode, WordKey][] = [['off', 'collisionOff'], ['notify', 'collisionNotify'], ['stopRobot', 'collisionStopRobot'], ['stopAll', 'collisionStopAll']];
  const fillCollision = () => collisionSelect.replaceChildren(...COLLISION_MODES.map(([mode, key]) => Object.assign(el('option'), { value: mode, textContent: word(key) })));
  fillCollision();
  collisionRow.append(collisionTitle, collisionSelect);
  collisionSelect.addEventListener('change', () => {
    void api.post('collision/mode', { mode: collisionSelect.value }).catch(fail);
  });
  // The episodes of the trials the hub lists, one opened by choosing it: a list under 再生 as 衝突時 is,
  // titled 「試験の回を開く…」 — **only while an episode of a trial is the record open** (2026-12-15, the owner:
  // 「試験の記録を開いていない時に出さない」), to go from one episode to another
  const trialsBlock = el('div', 'ps-row ps-trials');
  const episodeSelect = el('select', 'ps-select');
  episodeSelect.name = 'episode';
  episodeSelect.hidden = true;
  onChosen(episodeSelect, () => episodes, openEpisode);
  trialsBlock.append(episodeSelect);
  const exportRow = el('div', 'ps-row');
  exportRow.append(exportButton);
  const playBlock = el('div', 'ps-play-block');
  playBlock.append(openedText, sendBlock, collisionRow, trialsBlock, recordingRow, fullText, exportRow);

  stopButton.addEventListener('click', () => { api.post('stream/stop').catch(fail); });
  againButton.addEventListener('click', async () => {
    if (againButton.dataset.word === 'playResume') { api.post('stream/resume').catch(fail); return; }
    if (!status?.opened) { say(word('playOpenFirst')); return; }
    const sent = boxesNow();
    if (!sent.position && !sent.motion) { say(word('sendNothing')); return; }
    try { await api.post('stream/play', { replay: true, ...sent }); } catch (e) { fail(e); }
  });

  /** What the hub answers a play with: the names of the record's robots that had no partner standing. */
  const unmatchedOf = (answer: Json): string[] => (Array.isArray(answer.unmatched) ? answer.unmatched.filter((n: unknown) => typeof n === 'string') : []);

  /** After a play was asked for: what was opened, and the robots whose motion was not sent. */
  function sayOpened(file: string, answer: Json): void {
    const unmatched = unmatchedOf(answer);
    const opened = word('openedPlaying', { file });
    say(unmatched.length ? `${opened} ${word('sendUnmatched', { names: unmatched.join(word('nameSeparator')) })}` : opened);
  }

  let episodes: Episode[] = [];
  /** Whether the record open is an episode of a trial the hub lists (opened as `<trial> #<n>`). */
  const episodeOpen = (): boolean => {
    const opened = status?.opened;
    return Boolean(opened && 'file' in opened && episodes.some((e) => `${e.trial} #${e.episode}` === opened.file));
  };
  function showTrials(): void {
    trialsBlock.hidden = !trialsOffered(status) || !episodeOpen();
  }
  let episodesAsked = -Infinity;
  const EPISODES_EVERY_MS = 5000;
  const OWN_EVERY_MS = 30000; // PS.com is asked: not at every status

  async function refreshEpisodes(): Promise<void> {
    if (!trialsOffered(status)) return;
    episodesAsked = Date.now();
    episodes = await listEpisodes(api);
    fillList(episodeSelect, 'trialEpisodes', episodes, episodeLine);
    showTrials();
  }

  let ownRows: OwnRecord[] = [];
  let ownAsked = -Infinity;

  async function refreshOwn(): Promise<void> {
    if (!openUi || !pscomOffered(status)) return;
    ownAsked = Date.now();
    ownRows = await listOwn(api);
    openUi.own.hidden = ownRows.length === 0;
    openUi.ownNone.hidden = ownRows.length > 0;
  }

  async function openRef(ref: string): Promise<void> {
    const sent = boxesNow();
    if (!sent.position && !sent.motion) { say(word('sendNothing')); return; }
    try {
      const answer = await api.post('stream/play', { ref, ...sent });
      sayOpened(typeof answer.source === 'string' ? answer.source : ref, answer);
    } catch (err) {
      fail(err);
    }
  }

  async function openEpisode(e: Episode): Promise<void> {
    const sent = boxesNow();
    if (!sent.position && !sent.motion) { say(word('sendNothing')); return; }
    try {
      sayOpened(`${e.trial} #${e.episode}`, await api.post('stream/play', { trial: e.trial, episode: e.episode, ...sent }));
    } catch (err) {
      fail(err);
    }
  }

  async function openText(text: string, file: string): Promise<void> {
    const sent = boxesNow();
    if (!sent.position && !sent.motion) { say(word('sendNothing')); return; }
    let record: unknown;
    try { record = JSON.parse(text); } catch { record = null; }
    if (typeof record !== 'object' || record === null || Array.isArray(record)) { say(word('openNotRecord', { file })); return; }
    // An episode of a listed trial (its record names it `<trial> #<n>`) is opened as that episode (2026-12-15)
    const named = (record as { name?: unknown }).name;
    const label = typeof named === 'string' && episodes.some((e) => `${e.trial} #${e.episode}` === named) ? named : file;
    try {
      sayOpened(label, await api.post('stream/play', openBody(record, label, sent)));
    } catch (e) {
      fail(e);
    }
  }

  /**
   * An episode read by the page (from Hugging Face, a folder or a HDF5 file of this computer) and opened as
   * a record file is: only the record goes to the hub. `reading` is said first; what is held and an assumed
   * step are said with what was opened.
   */
  async function openRead(reading: string | null, get: () => Promise<DatasetRecord>, fallback: WordKey = 'failed'): Promise<void> {
    const sent = boxesNow();
    if (!sent.position && !sent.motion) { say(word('sendNothing')); return; }
    if (reading) say(reading);
    let got: DatasetRecord;
    try { got = await get(); } catch (e) { say(refusalText(e, fallback)); return; }
    try {
      sayOpened(got.label, await api.post('stream/play', openBody(got.record, got.label, sent)));
      const note = localNote(got);
      if (note && lastSaid) say(`${lastSaid} ${note}`);
    } catch (e) {
      fail(e);
    }
  }

  /** A LeRobot episode on Hugging Face, read by the page and opened as a record file is. */
  function openDataset(read: DatasetReader, text: string, episodeText: string): Promise<void> {
    const ref = datasetRefOf(text, episodeText);
    return openRead(ref ? word('datasetReading', { repo: ref.repo, n: ref.episode }) : null, () => read(text, episodeText));
  }

  /**
   * **Rows of 記録 ▾, as PS.com's** (2026-12-14, the owner): a way is one row, its field unfolded under it
   * only when pressed, one at a time. Returns `way(key, content)`, which adds a row to `block` and gives it.
   */
  function foldRows(block: HTMLElement): (key: WordKey, content: HTMLElement) => HTMLButtonElement {
    const folds: { button: HTMLButtonElement; fold: HTMLElement }[] = [];
    return (key, content) => {
      const button = buttonOf(key, 'ps-menu-item');
      button.setAttribute('aria-expanded', 'false');
      const fold = el('div', 'ps-fold');
      fold.hidden = true;
      fold.append(content);
      button.addEventListener('click', () => {
        const open = fold.hidden;
        for (const f of folds) {
          f.fold.hidden = !(open && f.fold === fold);
          f.button.setAttribute('aria-expanded', String(!f.fold.hidden));
        }
      });
      block.append(button, fold);
      folds.push({ button, fold });
      return button;
    };
  }

  /** The two ways to open this computer's files, as rows of `way` (foldRows). */
  function localBlock(local: LocalReaders, way: (key: WordKey, content: HTMLElement) => HTMLButtonElement): void {
    way('folderOpen', folderField({
      button: 'folderGo', hint: 'localHintOpen', say,
      go: (files, episodeText) => {
        const n = episodeOf(episodeText);
        return openRead(n === null ? null : word('folderReading', { name: folderNameOf(files), n }), () => local.folder(files, episodeText), 'localFailed');
      },
    }).block);
    way('hdf5Open', hdf5Field({
      button: 'hdf5Go', hint: 'localHintOpen', say, list: (file) => local.isaac.list(file),
      go: (listed, index) => openRead(null, () => local.isaac.read(listed, index), 'localFailed'),
    }).block);
  }

  function makeOpenUi(): OpenUi {
    const openBlock = el('div', 'ps-open-ways');
    const openButton = buttonOf('openRecord', 'ps-menu-item');
    // The signed-in person's own PS.com records from a list (マイカタログ), and PS.com's public records
    // by a name or handle/name (PS.com の公開記録), each a row of its own (2026-12-15, the owner)
    const ownField = ownRecordField(() => ownRows, openRef);
    ownField.hidden = true;
    const ownNone = el('p', 'ps-hint');
    ownNone.append(labelOf('ownNone'));
    const publicForm = publicRecordField(api, openRef);
    const fileInput = el('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.hidden = true;
    // The ways to open, in PS.com's order, each a row: マイカタログ (one's own PS.com records), PS.com's
    // public records, a file, Hugging Face, a LeRobot folder, an Isaac Lab HDF5
    const way = foldRows(openBlock);
    const mine = el('div', 'ps-mine');
    mine.append(ownField, ownNone);
    const ownRow = way('myCatalog', mine);
    const pscomRow = way('publicRecords', publicForm);
    openBlock.append(openButton);
    const reader = opts.dataset;
    if (reader) way('datasetRow', datasetField({ button: 'datasetOpen', hint: 'datasetHintOpen', go: (text, episodeText) => openDataset(reader, text, episodeText) }).block);
    if (opts.local) localBlock(opts.local, way);
    openBlock.append(fileInput);

    openButton.addEventListener('click', () => { fileInput.click(); });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = ''; // the same file can be chosen again
      if (file) await openText(await file.text(), file.name);
    });
    return { block: openBlock, pscom: pscomRow, ownRow, own: ownField, ownNone };
  }

  // **The same on PS.com, psbx and Node-RED** (2026-12-15, the owner): the saves on the bar; in 記録 ▾
  // 再生 and what stands under it, the ways to open (`.ps-open`, where 比べる… goes after), and last
  // the saves not sent yet, only while there are some
  saveRow.append(overButton, newButton);
  const playSlot = el('div', 'ps-play-slot');
  playSlot.append(playRow, playBlock);
  const openSlot = el('div', 'ps-open');
  const unsentBox = el('div', 'ps-unsent-box');
  unsentBox.append(unsentList, resendButton);
  if (opts.barRoot) {
    // The name of a new record floats under the bar, as 「配置…」's menu does
    newForm.classList.add('ps-save-name');
    opts.barRoot.append(saveRow, newForm);
    opts.saveRoot.append(playSlot, openSlot, unsentBox);
  } else {
    opts.saveRoot.append(playSlot, openSlot, saveRow, newForm, unsentBox);
  }

  clearButton.addEventListener('click', () => { api.post('stream/clear').catch(fail); });

  async function save(body: Json): Promise<boolean> {
    say(word('saving'));
    try {
      const said = savedText(await api.post('record/save', body));
      // Not signed in, the save is kept on this computer: how to sign in is said with it
      const signedIn = Boolean(status?.login?.signedIn);
      say(signedIn ? said : `${said} ${word(status?.host === 'psbx' ? 'saveSignInPsbx' : 'saveSignIn')}`);
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  overButton.addEventListener('click', () => { void save({ mode: 'over' }); });
  newButton.addEventListener('click', () => {
    newForm.hidden = false;
    nameInput.focus();
  });
  cancelNewButton.addEventListener('click', () => { newForm.hidden = true; });
  newForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (await save(newSaveBody(nameInput.value))) {
      newForm.hidden = true;
      nameInput.value = '';
    }
  });
  exportButton.addEventListener('click', async () => {
    try {
      const answer = await api.post('record/export', {});
      say(exportedText(answer));
    } catch (e) {
      fail(e);
    }
  });

  function setStatus(next: PaneStatus): void {
    status = next;
    openedText.textContent = openedLine(status);
    recordingText.textContent = recordingLine(status);
    clearButton.disabled = !status.recorded;
    const full = fullLine(status);
    fullText.textContent = full ?? '';
    fullText.hidden = !full;

    const offered = saveButtons(status);
    overButton.hidden = !offered.over;
    newButton.hidden = !offered.asNew;

    unsentList.replaceChildren();
    const unsent = unsentLines(status);
    for (const line of unsent) {
      const item = el('li', 'ps-error');
      item.dataset.unsent = line.name;
      if (line.file) item.title = line.file;
      // A copy can be taken out (2026-12-23, growth pending 39): a local robot's record goes up with psbx push
      const downloadButton = buttonOf('downloadUnsent', 'ps-button ps-small');
      downloadButton.addEventListener('click', async () => {
        try {
          const answer = await api.get(`unsent/record?name=${encodeURIComponent(line.name)}`);
          saveFile(String(answer.file ?? `${line.name}.record.json`), JSON.stringify(answer.record, null, 1) + '\n', 'application/json');
          say(word('downloadedUnsent', { name: line.name }));
        } catch (e) {
          fail(e);
        }
      });
      // A copy that will never go (another account's, a local robot's) can be taken away
      const removeButton = buttonOf('remove', 'ps-button ps-small');
      removeButton.addEventListener('click', async () => {
        if (!window.confirm(word('removeUnsentAsk', { name: line.name }))) return;
        try {
          await api.post('unsent/remove', { name: line.name });
          say(word('removedUnsent', { name: line.name }));
        } catch (e) {
          fail(e);
        }
      });
      item.append(line.text + line.local, ' ', downloadButton, ' ', removeButton);
      unsentList.append(item);
    }
    resendButton.hidden = unsent.length === 0;

    // 再生 and what stands under it: the record open, or what is being recorded
    const opened = Boolean(status.opened);
    // A play a hit paused (衝突時 全体を止める): 再生 says 再開 beside 停止 and goes on (PS.com's replayBar)
    const paused = Boolean(status.playing && status.collision?.paused);
    stopButton.hidden = !status.playing;
    againButton.hidden = Boolean(status.playing) && !paused;
    relabel(againButton, paused ? 'playResume' : 'playAgain');
    openedText.hidden = !opened && !status.site;
    // ステージに送信 always (2026-12-16, the owner): 「位置」 is taken off before a record is opened, or the
    // first opening stands the record and moves what was put by hand to the record's place
    sendBlock.hidden = false;
    collisionRow.hidden = !opened || !status.collision;
    if (status.collision) collisionSelect.value = status.collision.mode;
    recordingRow.hidden = !opened && !status.recorded;
    exportRow.hidden = recordingRow.hidden;
    showTrials();
    // The list is asked for again now and then: a trial may have been run since
    if (trialsOffered(status) && Date.now() - episodesAsked > EPISODES_EVERY_MS) void refreshEpisodes();
    unsentBox.hidden = unsent.length === 0;
    // Motion of another 現地 the hub did not show: said each time the hub tells a new one (it tells one site at most every 30 s)
    // (the hub keeps the latest time; a site is said again only 30 s after it was last said, another at once)
    const other = status.otherSite;
    if (other && (!otherSaid || other.site !== otherSaid.site || other.at - otherSaid.at >= OTHER_SITE_MS)) {
      otherSaid = { site: other.site, at: other.at };
      say(word('otherSiteSeen', { other: other.site, site: status.site ?? '' }));
    }

    if (openOffered(status) && !openUi) {
      openUi = makeOpenUi();
      openSlot.append(openUi.block);
    }
    if (openUi) {
      openUi.block.hidden = !openOffered(status);
      openUi.pscom.hidden = !pscomOffered(status);
      openUi.ownRow.hidden = !pscomOffered(status);
      if (!pscomOffered(status)) for (const row of [openUi.pscom, openUi.ownRow]) { (row.nextElementSibling as HTMLElement).hidden = true; row.setAttribute('aria-expanded', 'false'); }
      if (pscomOffered(status) && Date.now() - ownAsked > OWN_EVERY_MS) void refreshOwn();
    }
  }

  onLang(() => { fillCollision(); if (status) setStatus(status); });

  return { setStatus, openText, refreshEpisodes, refreshOwn };
}
