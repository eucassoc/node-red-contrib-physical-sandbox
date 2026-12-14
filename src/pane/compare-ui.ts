/**
 * 「比べる」: two records' motions of one robot, drawn twice on the stage (each see-through, in its own
 * colour) and played on the page's own clock, with the numbers of compare.js in a panel over the
 * stage. Offered only where the hub's status says `can.compare`.
 *
 * Record A is the opened one (`GET record/opened`), else given first; record B is given next. Each
 * is a record file, an episode of a trial or a record of PS.com read through the hub (where its
 * status says `can.trials`, `can.pscom`), or a LeRobot episode on Hugging Face read by the page
 * (lerobot.ts), or an episode of a LeRobot folder or a demo of an Isaac Lab HDF5 of this computer, read by the
 * page (local-data.ts). Nothing of it goes to the hub or into a record: the numbers are worked out here, and the two files written
 * (compare.json, compare.csv) are saved by the browser.
 */
import type { Api } from './comms-client.js';
import type { PaneStatus } from './records-ui.js';
import {
  ARM_COLOURS, DEFAULT_COLOURS, PALETTE, armsOf, candidates, chartPath, chooseCandidate, csvRows, csvText, durationOf, isColour, isRecord,
  jointsAt, labelOfSource, motionOf, placedOf, poseOfDevice, poseOfStanding, shownNumber, standingOf, type Motion, type Pose,
} from './compare-rules.js';
import { compareMotions } from '../pscom/compare.js';
import { datasetField, datasetRefOf, refusalText, type DatasetReader, type DatasetRecord } from './lerobot.js';
import { episodeOf, folderField, folderNameOf, hdf5Field, localNote, type LocalReaders } from './local-data.js';
import { PaneError } from './comms-client.js';
import { episodeLine, fillList, listEpisodes, listOwn, onChosen, ownRecordLine, type Episode, type OwnRecord } from './record-lists.js';
import { buttonOf, labelOf, onLang, say as word, type WordKey } from './words.js';

type Json = Record<string, any>;
type Side = 'a' | 'b';

/** Whether the hub says the pane may compare (a hub before 2026-12-13 says nothing). */
export const compareOffered = (status: PaneStatus | null): boolean => status?.can?.compare === true;

/** What 「比べる」 asks of the stage (stage.ts). */
export interface CompareStage {
  addGhost(key: string, o: { product: string; pose: Pose; colour: string }): Promise<Json>;
  setGhostColour(key: string, colour: string): void;
  setGhostJoints(key: string, joints: Record<string, number>): void;
  removeGhost(key: string): void;
  setHidden(id: string | null): void;
  picked(): string | null;
  /** The orbit camera takes in all that stands (where it has one). */
  fit?(): void;
}

export interface CompareUi {
  setStatus(status: PaneStatus): void;
  /** A record chosen as its file's text: A when A is asked for, else B. */
  chosen(text: string, file: string): Promise<void>;
  comparing(): boolean;
  /** The comparison shown (compare.js's result), or null. */
  result(): Json | null;
  /** 「比べるのをやめる」. */
  stop(): void;
}

const KEYS: Record<Side, string> = { a: 'compare-a', b: 'compare-b' };
const CHART = { width: 240, height: 56 };
const SVG = 'http://www.w3.org/2000/svg';
const UNKNOWN_WORDS: Record<string, WordKey> = { clearance: 'compareUnknownClearance', reach: 'compareUnknownReach', world: 'compareUnknownWorld', grasps: 'compareGrasps' };
const REFUSED_WORDS: Record<string, WordKey> = { 'different-joints': 'compareDifferentJoints', 'too-long': 'compareTooLong' };

/** Why something is not known yet, in the pane's language (compare.js gives its reasons in Japanese only). */
function whyOf(d: Json, name: string): string {
  if (!Object.hasOwn(UNKNOWN_WORDS, name)) return String(d.unknown_reasons?.[name] ?? '');
  if (name !== 'grasps') return word('compareWhyDepth');
  if (!Object.hasOwn(d.joints, 'gripper')) return word('compareWhyNoGripper');
  if (d.grip_threshold === null) return word('compareWhyGripStill');
  return word('compareWhyNoGrasp', { v: shownNumber(d.grip_threshold) });
}

/** What an arm is called: the words for the left and the right one, any other chain by its own name. */
const ARM_WORDS: Record<string, WordKey> = { left_arm: 'compareArmLeft', right_arm: 'compareArmRight' };
const armName = (name: string): string => (Object.hasOwn(ARM_WORDS, name) ? word(ARM_WORDS[name]) : name);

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

export function mountCompareUi(opts: {
  /** 記録 ▾'s items: 「比べる…」 is laid there the first time the hub offers it. */
  menuRoot: HTMLElement;
  /** The panel over the stage (hidden while nothing is compared). */
  panel: HTMLElement;
  api: Api;
  stage: CompareStage;
  /** The scene shown now: its devices and their outside names. */
  scene: () => { devices?: Json[]; names?: Record<string, string> } | null;
  say: (text: string, title?: string) => void;
  /** Reads a LeRobot episode on Hugging Face as a record; with it 「比べる」 has the dataset's field. */
  dataset?: DatasetReader;
  /** Reads a LeRobot folder and an Isaac Lab HDF5 of this computer; with them 「比べる」 has 「フォルダ」 and 「HDF5」. */
  local?: LocalReaders;
  /** Called when a comparison starts (the menus close). */
  onStart?: () => void;
  /** The page's clock and the saving of a file; the tests give their own. */
  frame?: (fn: (ms: number) => void) => number;
  cancelFrame?: (handle: number) => void;
  save?: (name: string, text: string, type: string) => void;
}): CompareUi {
  const { api, stage, panel } = opts;
  // What was said last, so a note can be added to it (a dataset's gripper that is not moved)
  let lastSaid = '';
  const say = (text: string, title?: string): void => { lastSaid = text; opts.say(text, title); };
  const frame = opts.frame ?? ((fn) => requestAnimationFrame(fn));
  const cancelFrame = opts.cancelFrame ?? ((handle) => cancelAnimationFrame(handle));
  const save = opts.save ?? saveFile;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] => {
    const made = document.createElement(tag);
    if (className) made.className = className;
    return made;
  };

  let status: PaneStatus | null = null;
  const colours: Record<Side, string> = { ...DEFAULT_COLOURS };

  // ---- 記録 ▾: the button, what the chooser asks for, the chooser ----

  // Made the first time the hub says it can (an older hub's 記録 holds nothing new)
  /** A way to give a record that is folded under the row of buttons: its button, its input, what it does when unfolded. */
  type Fold = { button: HTMLButtonElement; fold: HTMLElement; offered: () => boolean; opened?: () => void | Promise<void> };
  let startUi: { block: HTMLElement; ask: HTMLElement; input: HTMLInputElement; folds: Fold[] } | null = null;

  /** One way unfolded (the others folded), or none. */
  function unfold(which: Fold | null): void {
    for (const f of startUi?.folds ?? []) {
      const open = f === which;
      f.fold.hidden = !open;
      f.button.setAttribute('aria-expanded', String(open));
    }
    void which?.opened?.();
  }

  /** A record the hub read (an episode of a trial, a record of PS.com) taken as a chosen file is. */
  async function fromHub(path: string, name: string, labelOf_: (answer: Json) => string): Promise<void> {
    begin();
    say(word('compareReading', { name }));
    let answer: Json;
    // What the hub refuses (a private record, no such episode) is said in its own words
    try { answer = await api.get(path); } catch (e) { say(e instanceof PaneError ? e.message : word('failed')); return; }
    const label = labelOf_(answer);
    if (!isRecord(answer.record)) { say(word('compareNotRecord', { file: label })); return; }
    await take({ record: answer.record, label }, false);
  }

  /**
   * A record read by the page (a dataset's episode, a folder's, a HDF5's demo) taken as a chosen file is;
   * `reading` is said first, and what is held or an assumed step with what is said after.
   */
  async function fromPage(reading: string | null, get: () => Promise<DatasetRecord>, fallback: WordKey = 'failed'): Promise<void> {
    begin();
    if (reading) say(reading);
    let got: DatasetRecord;
    try { got = await get(); } catch (e) { say(refusalText(e, fallback)); return; }
    await take(got, false);
    const note = localNote(got);
    if (note && lastSaid) say(`${lastSaid} ${note}`);
  }

  /** The line over the ways: what is asked for (B), or that a record must be opened first; none for null. */
  function showAsk(what: 'b' | 'openFirst' | null): void {
    if (!startUi) return;
    startUi.ask.hidden = what === null;
    startUi.ask.textContent = what === null ? '' : word(what === 'b' ? 'compareChooseB' : 'compareOpenFirst');
  }

  function makeStartUi(): NonNullable<typeof startUi> {
    const block = el('div', 'ps-compare-start');
    const button = buttonOf('compare', 'ps-menu-item');
    button.setAttribute('aria-expanded', 'false');
    // **As PS.com's 比べる…** (2026-12-14, the owner): pressed, the ways to give B come up under it, the
    // first a PS record file; pressed again, they go
    const ways = el('div', 'ps-compare-ways');
    ways.hidden = true;
    const row = el('div', 'ps-row');
    const ask = el('p', 'ps-hint ps-compare-ask');
    ask.hidden = true;
    const input = el('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.hidden = true;
    const fileWay = buttonOf('compareFromFile', 'ps-button ps-small');
    row.append(fileWay);
    ways.append(row);
    block.append(button, ways, input);
    button.addEventListener('click', () => {
      ways.hidden = !ways.hidden;
      button.setAttribute('aria-expanded', String(!ways.hidden));
      if (ways.hidden) { unfold(null); return; }
      begin();
    });
    fileWay.addEventListener('click', () => {
      begin();
      if (status?.opened) input.click();
    });
    // The other ways, each a small button in the row that unfolds its own input under it (one at a time)
    const folds: Fold[] = [];
    const way = (key: WordKey, content: HTMLElement, offered: () => boolean, opened?: () => void | Promise<void>): void => {
      const toggle = buttonOf(key, 'ps-button ps-small');
      toggle.setAttribute('aria-expanded', 'false');
      const fold = el('div', 'ps-compare-fold');
      fold.hidden = true;
      fold.append(content);
      const made: Fold = { button: toggle, fold, offered, opened };
      toggle.addEventListener('click', () => unfold(fold.hidden ? made : null));
      row.append(toggle);
      ways.append(fold);
      folds.push(made);
    };

    // マイカタログ, as PS.com's: one's own PS.com records from a list, or one by its name; read by the hub, never by the page
    let ownRows: OwnRecord[] = [];
    const pscomForm = el('form', 'ps-row');
    pscomForm.dataset.form = 'pscom';
    const refInput = el('input');
    Object.assign(refInput, { name: 'ref', type: 'text', autocomplete: 'off', placeholder: 'handle/name' });
    const pscomButton = buttonOf('comparePscom');
    pscomButton.type = 'submit';
    const ownSelect = el('select', 'ps-select');
    ownSelect.name = 'own';
    ownSelect.hidden = true;
    pscomForm.append(refInput, pscomButton, ownSelect);
    const readRef = (ref: string) => fromHub(`records/get?ref=${encodeURIComponent(ref)}`, ref,
      (answer) => (typeof answer.ref === 'string' && answer.version !== undefined && answer.version !== null ? `${answer.ref}:${answer.version}` : ref));
    pscomForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const ref = refInput.value.trim();
      if (!ref) return;
      refInput.value = '';
      await readRef(ref);
    });
    onChosen(ownSelect, () => ownRows, (r) => readRef(r.ref));
    way('compareFromPscom', pscomForm, () => status?.can?.pscom === true, async () => {
      ownRows = await listOwn(api);
      fillList(ownSelect, 'compareOwnRecords', ownRows, ownRecordLine);
    });

    // A LeRobot episode on Hugging Face in place of a file: pasted, and compared with one press
    const reader = opts.dataset;
    if (reader) {
      way('compareFromDataset', datasetField({
        button: 'datasetCompare',
        hint: 'datasetHintCompare',
        go: (text, episodeText) => {
          const ref = datasetRefOf(text, episodeText);
          return fromPage(ref ? word('datasetReading', { repo: ref.repo, n: ref.episode }) : null, () => reader(text, episodeText));
        },
      }).block, () => true);
    }
    // An episode of a LeRobot folder, a demo of an Isaac Lab HDF5 of this computer: read in the page, sent nowhere
    const local = opts.local;
    if (local) {
      way('compareFromFolder', folderField({
        button: 'folderCompareGo', hint: 'localHintCompare', say,
        go: (files, episodeText) => {
          const n = episodeOf(episodeText);
          return fromPage(n === null ? null : word('folderReading', { name: folderNameOf(files), n }), () => local.folder(files, episodeText), 'localFailed');
        },
      }).block, () => true);
      way('compareFromHdf5', hdf5Field({
        button: 'hdf5CompareGo', hint: 'localHintCompare', say, list: (file) => local.isaac.list(file),
        go: (listed, index) => fromPage(null, () => local.isaac.read(listed, index), 'localFailed'),
      }).block, () => true);
    }
    // An episode of a trial, from the hub's list (asked for when it is unfolded): psbx's own, after PS.com's ways
    let episodes: Episode[] = [];
    const episodeSelect = el('select', 'ps-select');
    episodeSelect.name = 'episode';
    episodeSelect.hidden = true;
    onChosen(episodeSelect, () => episodes, (e) => fromHub(
      `trials/record?trial=${encodeURIComponent(e.trial)}&episode=${e.episode}`, `${e.trial} #${e.episode}`, () => `${e.trial} #${e.episode}`));
    way('compareFromTrial', episodeSelect, () => status?.can?.trials === true, async () => {
      episodes = await listEpisodes(api);
      fillList(episodeSelect, 'compareTrialEpisodes', episodes, episodeLine);
    });

    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.value = ''; // the same file can be chosen again
      if (file) await chosen(await file.text(), file.name);
    });
    // What is asked for, under the ways (PS.com's #video-compare-ask)
    ways.append(ask);
    return { block, ask, input, folds };
  }

  /**
   * A record is about to be given: **A is the opened one, always** (2026-12-14, the owner: 「開いている記録と
   * 比較対象だけ」). With none opened there is nothing to compare from: said, and nothing more is asked.
   */
  function begin(): void {
    showAsk(status?.opened ? 'b' : 'openFirst');
  }

  async function chosen(text: string, file: string): Promise<void> {
    let record: unknown;
    try { record = JSON.parse(text); } catch { record = null; }
    if (!isRecord(record)) { say(word('compareNotRecord', { file })); return; }
    await take({ record, label: file }, true);
  }

  /** A record given (a file's, a dataset's episode, the hub's): B, against the opened record as A. */
  async function take(given: { record: Json; label: string }, _fromFile: boolean): Promise<void> {
    let a: { record: Json; label: string } | null = null;
    let answer: Json = {};
    try { answer = await api.get('record/opened'); } catch { answer = {}; }
    if (answer.record !== undefined && answer.record !== null) {
      const label = labelOfSource(answer.source) || 'A';
      if (!isRecord(answer.record)) { say(word('compareNotRecord', { file: label })); return; }
      a = { record: answer.record, label };
    }
    if (!a) {
      // Nothing opened to compare from (or the hub has none to give): B is not taken as A
      showAsk('openFirst');
      say(word('compareOpenFirst'));
      return;
    }
    showAsk(null);
    await start(a, given);
  }

  // ---- the comparison shown ----

  interface Shown {
    result: Json;
    labels: Record<Side, string>;
    motions: Record<Side, Motion>;
    duration: number;
    t: number;
    playing: boolean;
    /** The page's clock at the frame before [ms]; null before the first frame of a play. */
    last: number | null;
    handle: number | null;
  }
  let shown: Shown | null = null;
  /** A start still building its robots when another start or a stop came is dropped. */
  let runs = 0;
  /** The parts of the panel the clock writes. */
  let live: { play: HTMLButtonElement; seek: HTMLInputElement; clock: HTMLElement; marker: SVGElement } | null = null;

  function removeGhosts(): void {
    stage.removeGhost(KEYS.a);
    stage.removeGhost(KEYS.b);
  }

  function stop(): void {
    runs += 1;
    if (shown?.handle != null) cancelFrame(shown.handle);
    shown = null;
    live = null;
    removeGhosts();
    stage.setHidden(null);
    panel.replaceChildren();
    panel.hidden = true;
  }

  async function start(a: { record: Json; label: string }, b: { record: Json; label: string }): Promise<void> {
    const list = candidates(a.record, b.record);
    const scene = opts.scene();
    const standing = list.map((candidate) => standingOf(scene, candidate));
    const chose = chooseCandidate(list, standing, stage.picked());
    if (!chose) { say(word('compareNoRobot')); return; }
    const { candidate } = chose;
    const motions = { a: motionOf(a.record, candidate.a)!, b: motionOf(b.record, candidate.b)! };
    // Both stand where the scene's own robot stands now (the person may have moved it); only the motion is
    // the records'. With no such robot in the scene, where record A put it
    const pose = poseOfStanding(scene, standing[list.indexOf(candidate)]) ?? poseOfDevice(a.record, candidate.a);
    stop();
    const run = runs;
    let bundle: Json;
    try {
      [bundle] = await Promise.all((['a', 'b'] as const).map((side) => stage.addGhost(KEYS[side], { product: candidate.product, pose, colour: colours[side] })));
    } catch {
      if (run === runs) { removeGhosts(); say(word('notDrawn', { product: candidate.product })); }
      return;
    }
    if (run !== runs) return;
    let result: Json;
    try {
      result = compareMotions({ bundle, a: motions.a, b: motions.b, placed: placedOf(pose), labels: { a: a.label, b: b.label } });
    } catch (e) {
      removeGhosts();
      const code = String((e as { code?: unknown })?.code ?? '');
      say(word(Object.hasOwn(REFUSED_WORDS, code) ? REFUSED_WORDS[code] : 'compareFailed'));
      return;
    }
    // The scene's own robot, if it stands, is not drawn under the two
    const stands = standing[list.indexOf(candidate)];
    stage.setHidden(stands);
    // No robot of the scene shows where the two are: the eye takes them in
    if (stands === null) stage.fit?.();
    shown = {
      result, motions, labels: { a: a.label, b: b.label },
      duration: Math.max(durationOf(motions.a), durationOf(motions.b)),
      t: 0, playing: false, last: null, handle: null,
    };
    opts.onStart?.();
    drawPanel();
    play();
    say(chose.said ? word('compareUsing', { name: candidate.name }) : word('compareStarted', { a: a.label, b: b.label }));
  }

  // ---- the clock: the page's own (no hub call) ----

  /** Both robots, the slider, the time and the chart's marker at the clock's time. */
  function showTime(): void {
    if (!shown) return;
    stage.setGhostJoints(KEYS.a, jointsAt(shown.motions.a, shown.t));
    stage.setGhostJoints(KEYS.b, jointsAt(shown.motions.b, shown.t));
    if (!live) return;
    live.seek.value = String(shown.t);
    live.clock.textContent = word('compareClock', { t: shown.t.toFixed(2), d: shown.duration.toFixed(2) });
    const x = String(Math.round((shown.duration > 0 ? shown.t / shown.duration : 0) * CHART.width * 100) / 100);
    live.marker.setAttribute('x1', x);
    live.marker.setAttribute('x2', x);
  }

  function showPlaying(): void {
    if (!shown || !live) return;
    const key: WordKey = shown.playing ? 'pause' : 'play';
    live.play.dataset.word = key;
    live.play.textContent = word(key);
  }

  function tick(ms: number): void {
    if (!shown || !shown.playing) return;
    shown.handle = null;
    if (shown.last !== null) shown.t = Math.min(shown.duration, shown.t + Math.max(0, ms - shown.last) / 1000);
    shown.last = ms;
    if (shown.t >= shown.duration) shown.playing = false; else shown.handle = frame(tick);
    showTime();
    showPlaying();
  }

  function play(): void {
    if (!shown || shown.playing) return;
    if (shown.t >= shown.duration) shown.t = 0; // from the end: from the start again
    shown.playing = true;
    shown.last = null;
    shown.handle = frame(tick);
    showTime();
    showPlaying();
  }

  function pause(): void {
    if (!shown) return;
    if (shown.handle != null) cancelFrame(shown.handle);
    shown.handle = null;
    shown.playing = false;
    showPlaying();
  }

  function goTo(t: number): void {
    if (!shown || !Number.isFinite(t)) return;
    shown.t = Math.min(shown.duration, Math.max(0, t));
    shown.last = null;
    showTime();
  }

  // ---- the panel ----

  /** One robot's line: its colour (pressed, the eight swatches and a free colour show) and its label. */
  function sideOf(side: Side, label: string): HTMLElement {
    const box = el('div', 'ps-compare-side');
    box.dataset.side = side;
    const line = el('div', 'ps-row');
    const swatch = el('button', 'ps-compare-swatch');
    swatch.type = 'button';
    const name = el('span', 'ps-compare-label');
    name.textContent = label;
    const palette = el('div', 'ps-row ps-compare-palette');
    palette.hidden = true;
    const free = el('input');
    free.type = 'color';
    const paint = (colour: string): void => {
      if (!isColour(colour)) return;
      colours[side] = colour;
      swatch.dataset.colour = colour;
      swatch.style.background = colour;
      free.value = colour;
      stage.setGhostColour(KEYS[side], colour);
    };
    swatch.dataset.colour = colours[side];
    swatch.style.background = colours[side];
    swatch.setAttribute('aria-label', word('compareColour', { label }));
    swatch.title = word('compareColour', { label });
    swatch.addEventListener('click', () => { palette.hidden = !palette.hidden; });
    for (const colour of PALETTE) {
      const choice = el('button', 'ps-compare-swatch');
      choice.type = 'button';
      choice.dataset.colour = colour;
      choice.style.background = colour;
      choice.setAttribute('aria-label', colour);
      choice.addEventListener('click', () => paint(colour));
      palette.append(choice);
    }
    free.value = colours[side];
    free.setAttribute('aria-label', word('compareFreeColour'));
    free.title = word('compareFreeColour');
    free.addEventListener('input', () => paint(free.value));
    palette.append(free);
    line.append(swatch, name);
    box.append(line, palette);
    return box;
  }

  /** The tool gap over the time: one line, or for a robot with two or more arms one line each, named under it. */
  function chartOf(d: Json): { chart: SVGElement; marker: SVGElement; legend: HTMLElement | null } {
    const chart = document.createElementNS(SVG, 'svg');
    chart.setAttribute('class', 'ps-compare-chart');
    chart.setAttribute('viewBox', `0 0 ${CHART.width} ${CHART.height}`);
    chart.setAttribute('preserveAspectRatio', 'none');
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', word('compareChart'));
    const arms = armsOf(d);
    let legend: HTMLElement | null = null;
    if (arms.length) {
      // On one scale, so that the arms can be told apart by how far each is off
      const top = Math.max(...arms.map((arm) => arm.max));
      legend = el('div', 'ps-compare-legend');
      arms.forEach((arm, i) => {
        const colour = ARM_COLOURS[i % ARM_COLOURS.length];
        const line = document.createElementNS(SVG, 'path');
        line.setAttribute('d', chartPath({ t: d.series.t, tool_gap_m: arm.tool_gap_m }, CHART.width, CHART.height, top));
        line.setAttribute('stroke', colour);
        line.style.stroke = colour; // over the page's one colour for a line
        chart.append(line);
        const entry = el('span');
        const mark = el('i');
        mark.dataset.colour = colour;
        mark.style.background = colour;
        entry.append(mark, armName(arm.name));
        legend!.append(entry);
      });
    } else {
      const line = document.createElementNS(SVG, 'path');
      line.setAttribute('d', chartPath(d.series, CHART.width, CHART.height));
      chart.append(line);
    }
    const marker = document.createElementNS(SVG, 'line');
    marker.setAttribute('class', 'ps-compare-marker');
    marker.setAttribute('y1', '0');
    marker.setAttribute('y2', String(CHART.height));
    chart.append(marker);
    return { chart, marker, legend };
  }

  function tableOf(d: Json): HTMLTableElement {
    const table = el('table', 'ps-compare-table');
    const row = (name: string, head: string, value?: string): HTMLTableRowElement => {
      const tr = el('tr');
      tr.dataset.row = name;
      const th = el('th');
      th.textContent = head;
      tr.append(th);
      if (value === undefined) {
        // a heading over the rows under it
        th.colSpan = 2;
        tr.className = 'ps-compare-heading';
      } else {
        const td = el('td');
        td.textContent = value;
        tr.append(td);
      }
      table.append(tr);
      return tr;
    };
    const seconds = (v: number) => v.toFixed(2);
    // A largest gap: pressed, the clock goes to its time and stops there
    const maxRow = (name: string, head: string, gap: { max: number; at_s: number }): void => {
      const max = row(name, head, word('compareMaxValue', { v: shownNumber(gap.max), t: seconds(gap.at_s) }));
      max.classList.add('ps-compare-jump');
      max.tabIndex = 0;
      max.title = word('compareJump');
      const jump = (): void => { pause(); goTo(gap.at_s); };
      max.addEventListener('click', jump);
      max.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); jump(); } });
    };
    const arms = armsOf(d);
    if (arms.length) {
      // A robot with two or more arms: each arm's own gap. The single tool's two rows would only say
      // one of the arms again, so they are left to the files written
      for (const arm of arms) {
        maxRow(`arm-${arm.name}-max`, word('compareArmMax', { arm: armName(arm.name) }), arm);
        row(`arm-${arm.name}-mean`, word('compareArmMean', { arm: armName(arm.name) }), word('compareMetres', { v: shownNumber(arm.mean) }));
      }
    } else {
      const tool = d.tool_deviation_m;
      maxRow('toolMax', word('compareToolMax'), tool);
      row('toolMean', word('compareToolMean'), word('compareMetres', { v: shownNumber(tool.mean) }));
    }
    row('shape', word('compareShape'), word('compareMetres', { v: shownNumber(d.shape_deviation_m) }));
    row('duration', word('compareDuration'), word('compareDurationValue', { a: seconds(d.duration_s.a), b: seconds(d.duration_s.b), diff: seconds(d.duration_s.diff) }));
    row('jerk', word('compareJerk'), word('compareJerkValue', { a: shownNumber(d.jerk.a), b: shownNumber(d.jerk.b) }));
    row('grasps', word('compareGrasps'), word('compareGraspCounts', { a: d.grasp_counts.a, b: d.grasp_counts.b }));
    (d.grasps as Json[]).forEach((g, i) => {
      row(`grasp-${i}`, word('compareGraspN', { n: i + 1 }), word('compareGraspValue', { v: shownNumber(g.tool_gap_m), a: seconds(g.a_s), b: seconds(g.b_s) }));
    });
    row('joints', word('compareJoints'));
    for (const [name, j] of Object.entries(d.joints as Record<string, Json>)) {
      row(`joint-${name}`, name, word('compareJointValue', { max: shownNumber(j.max_rad), t: seconds(j.at_s), mean: shownNumber(j.mean_rad) }));
    }
    row('unknown', word('compareUnknown'));
    for (const name of d.unknown as string[]) {
      row(`unknown-${name}`, Object.hasOwn(UNKNOWN_WORDS, name) ? word(UNKNOWN_WORDS[name]) : name, whyOf(d, name));
    }
    return table;
  }

  function drawPanel(): void {
    if (!shown) return;
    const d = shown.result;
    const head = el('div', 'ps-compare-head');
    head.append(sideOf('a', shown.labels.a), sideOf('b', shown.labels.b));

    const clockRow = el('div', 'ps-row');
    const playButton = buttonOf('play');
    playButton.addEventListener('click', () => { if (shown?.playing) pause(); else play(); });
    const seek = el('input', 'ps-compare-seek');
    Object.assign(seek, { type: 'range', min: '0', max: String(shown.duration), step: 'any' });
    seek.setAttribute('aria-label', word('compareTime'));
    seek.addEventListener('input', () => goTo(Number(seek.value)));
    const clock = el('span', 'ps-compare-clock');
    clockRow.append(playButton, seek, clock);

    const { chart, marker, legend } = chartOf(d);

    const actions = el('div', 'ps-row');
    const exportButton = buttonOf('compareExport');
    exportButton.addEventListener('click', () => {
      save('compare.json', `${JSON.stringify(d, null, 1)}\n`, 'application/json');
      save('compare.csv', csvText(csvRows(d)), 'text/csv');
      say(word('compareExported'));
    });
    const stopButton = buttonOf('compareStop');
    stopButton.addEventListener('click', stop);
    actions.append(exportButton, stopButton);

    panel.replaceChildren(head, clockRow, chart, ...(legend ? [legend] : []), tableOf(d), actions);
    panel.hidden = false;
    live = { play: playButton, seek, clock, marker };
    showTime();
    showPlaying();
  }

  function setStatus(next: PaneStatus): void {
    // Another record opened while comparing: the stage now plays that one, so the comparison ends
    if (shown && JSON.stringify(next.opened ?? null) !== JSON.stringify(status?.opened ?? null)) stop();
    status = next;
    const offered = compareOffered(status);
    if (offered && !startUi) {
      startUi = makeStartUi();
      // Under 「記録を開く」 where the menu has it, else at its top
      const open = opts.menuRoot.querySelector('.ps-open');
      if (open) open.after(startUi.block); else opts.menuRoot.prepend(startUi.block);
    }
    if (startUi) {
      startUi.block.hidden = !offered;
      // A way the hub does not offer (any more) has no button, and is folded
      for (const f of startUi.folds) {
        f.button.hidden = !f.offered();
        if (f.button.hidden && !f.fold.hidden) unfold(null);
      }
    }
  }

  // Written again in the new language; the labels made with labelOf follow by themselves
  onLang(() => {
    if (startUi && !startUi.ask.hidden) showAsk(status?.opened ? 'b' : 'openFirst');
    drawPanel();
  });

  return { setStatus, chosen, comparing: () => shown !== null, result: () => shown?.result ?? null, stop };
}
