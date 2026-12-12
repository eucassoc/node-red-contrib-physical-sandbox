/**
 * 記録 ▾: what the stream holds (「流れている動きを記録中（n 件）」, 「記録を空にする」), which record a
 * save over writes (the opened one), the two saves, the export, and the copies kept while PS.com
 * could not be reached (red, with 「再送信する」, and 「取り除く」 on each).
 *
 * The pane's settings are not here (0.5.2): what to do on a hit and the agent's frames are the
 * `ps pane` config node's, signing in is the `ps account` node's, and playing is the `ps play`
 * nodes'. What plays and the hits are said in the bands over the picture (collisionLines, playingLine).
 *
 * Everything the pane shows here comes from the hub's retained status, so every pane shows the same.
 */
import type { Api } from './comms-client.js';
import { PaneError } from './comms-client.js';
import { buttonOf, labelOf, lang, say as word, onLang, type WordKey } from './words.js';

type Json = Record<string, any>;

/** The hub's status (src/plugin/hub.ts Status), as the pane reads it. */
export interface PaneStatus {
  login?: { signedIn: boolean; handle: string | null };
  unsent?: { name: string; ref: string; mode: string; title?: string }[];
  playing?: { source: string; t: number; duration: number } | null;
  agentFrames?: boolean;
  /** While a ps frames node is deployed: how often and how large the picture may go to the flow (absent from an older hub). */
  feed?: { fps: number; maxSide: number } | null;
  recorded?: number;
  opened?: { ref: string; version: string; own: boolean } | { file: string } | null;
  /** The stream holds as many states as it keeps: later ones are shown, not recorded. */
  full?: boolean;
  defaultSite?: string;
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

export const unsentLines = (status: PaneStatus | null): { name: string; text: string }[] =>
  (status?.unsent ?? []).map((u) => ({ name: u.name, text: u.title ? word('unsentTitled', { title: u.title, name: u.name }) : word('unsent', { name: u.name }) }));

export interface RecordsUi {
  setStatus(status: PaneStatus): void;
}

export function mountRecordsUi(opts: {
  saveRoot: HTMLElement;
  api: Api;
  say: (text: string, title?: string) => void;
}): RecordsUi {
  const { api, say } = opts;
  let status: PaneStatus | null = null;

  const fail = (e: unknown) => say(e instanceof PaneError ? e.message : word('failed'));
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] => {
    const made = document.createElement(tag);
    if (className) made.className = className;
    return made;
  };

  // ---- the stream and saving ----

  // Which record a save over writes: the one opened (by a ps play node, or saved last)
  const openedText = el('p', 'ps-line');
  const recordingRow = el('div', 'ps-row');
  const recordingText = el('span', 'ps-line');
  const clearButton = buttonOf('clearRecording');
  recordingRow.append(recordingText, clearButton);
  const fullText = el('p', 'ps-line ps-error');
  fullText.hidden = true;
  const saveRow = el('div', 'ps-row');
  const overButton = buttonOf('saveOver', 'ps-button ps-primary');
  const newButton = buttonOf('saveNew');
  const exportButton = buttonOf('exportRecord');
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
  const resendButton = buttonOf('resend', 'ps-button ps-small');
  resendButton.hidden = true;
  resendButton.addEventListener('click', async () => {
    try {
      const answer = await api.post('unsent/send');
      say(word('resent', { n: Array.isArray(answer.sent) ? answer.sent.length : 0 }));
    } catch (e) {
      fail(e);
    }
  });
  // Saving to PS.com needs the sign-in of the nodes' settings; until then a save is kept on this computer
  const saveSignIn = labelOf('saveSignIn', 'p');
  saveSignIn.className = 'ps-hint';
  opts.saveRoot.append(openedText, recordingRow, fullText, saveRow, saveSignIn, newForm, unsentList, resendButton);

  clearButton.addEventListener('click', () => { api.post('stream/clear').catch(fail); });

  async function save(body: Json): Promise<boolean> {
    say(word('saving'));
    try {
      say(savedText(await api.post('record/save', body)));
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
      item.append(line.text, ' ', removeButton);
      unsentList.append(item);
    }
    resendButton.hidden = unsent.length === 0;

    saveSignIn.hidden = Boolean(status.login?.signedIn);
  }

  onLang(() => { if (status) setStatus(status); });

  return { setStatus };
}
