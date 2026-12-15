/**
 * 「床を決定」: four corners clicked on the picture in order (1→2→3→4), the lengths of edges 1→2
 * and 2→3, then 決定, which asks the hub to solve the camera (`POST scene/floor`). On a 3D background
 * (a 3DGS or a USD) the same steps and words: each corner is also the point of the file clicked, and
 * the hub is sent those points and the eye instead of the pixels.
 *
 * `floorStep` is the whole of what happens, as plain data (the tests drive it); `mountFloorUi`
 * draws it and sends the request.
 */
import type { Api } from './comms-client.js';
import { PaneError } from './comms-client.js';
import { relabel, buttonOf, labelOf, onLang, say as word } from './words.js';
import type { WordKey } from './words.js';

export interface Point3 { x: number; y: number; z: number }
/** A corner where it was clicked on the page (drawn there); on a 3D background, also the point of the file it met. */
export interface Pixel { u: number; v: number; point?: Point3 }

/** A note made from a word key keeps the key and its parameters, so it can be said again in another language. */
export interface NoteWord { key: WordKey; params?: Record<string, unknown> }
interface Noted { note: string | null; noteWord?: NoteWord; otherWays?: boolean }

export type FloorState =
  | ({ step: 'idle' } & Noted)
  | ({ step: 'corners'; corners: Pixel[]; edges: [string, string] } & Noted)
  | ({ step: 'lengths'; corners: Pixel[]; edges: [string, string] } & Noted)
  | ({ step: 'deciding'; corners: Pixel[]; edges: [string, string] } & Noted);

export type FloorAction =
  | { type: 'start'; edges?: [number, number] | null }
  /** `point`: on a 3D background, the point of the file met (null: it met none); left out on a picture. */
  | { type: 'click'; at: Pixel; point?: Point3 | null }
  | { type: 'edge'; index: 0 | 1; text: string }
  | { type: 'decide' }
  | { type: 'answered'; edgesM: [number, number] }
  /** `flat`: the corners gave no view (too little perspective): the other ways are offered (PS.com fixed-flow.js). */
  | { type: 'refused'; note: string; flat?: boolean }
  /** 「ほかの方法」 pressed: 「目で合わせる」 is offered. */
  | { type: 'otherWays' }
  | { type: 'startOver' }
  | { type: 'cancel' };

export const idleFloor = (): FloorState => ({ step: 'idle', note: null });

/** A length as typed: a number above zero, else null. */
export function lengthOf(text: string): number | null {
  const n = Number(String(text).trim().replace(/,/g, '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

const shown = (n: number) => String(Math.round(n * 1000) / 1000);

/** The next state. A click counts only while corners are asked for; 決定 only with both lengths. */
export function floorStep(state: FloorState, action: FloorAction): FloorState {
  switch (action.type) {
    case 'start': {
      const edges: [string, string] = action.edges ? [shown(action.edges[0]), shown(action.edges[1])] : ['', ''];
      return { step: 'corners', corners: [], edges, note: null };
    }
    case 'cancel':
      return idleFloor();
    case 'startOver':
      return state.step === 'idle' ? state : { step: 'corners', corners: [], edges: state.edges, note: null };
    case 'click': {
      if (state.step !== 'corners') return state;
      // On a 3D background a click that meets nothing of it is no corner
      if (action.point === null) return { ...state, note: word('missedBackground'), noteWord: { key: 'missedBackground' } };
      const at: Pixel = action.point ? { u: action.at.u, v: action.at.v, point: { x: action.point.x, y: action.point.y, z: action.point.z } } : { u: action.at.u, v: action.at.v };
      const corners = [...state.corners, at];
      return { step: corners.length === 4 ? 'lengths' : 'corners', corners, edges: state.edges, note: null, ...(state.otherWays ? { otherWays: true } : {}) };
    }
    case 'edge': {
      if (state.step !== 'lengths' && state.step !== 'corners') return state;
      const edges: [string, string] = [...state.edges];
      edges[action.index] = action.text;
      return { ...state, edges };
    }
    case 'decide': {
      if (state.step !== 'lengths') return state;
      if (lengthOf(state.edges[0]) === null || lengthOf(state.edges[1]) === null) return { ...state, note: word('badLength'), noteWord: { key: 'badLength' } };
      return { ...state, step: 'deciding', note: null, noteWord: undefined };
    }
    case 'answered': {
      const params = { a: shown(action.edgesM[0]), b: shown(action.edgesM[1]) };
      return { step: 'idle', note: word('floorDecided', params), noteWord: { key: 'floorDecided', params } };
    }
    case 'refused':
      // Clicked the wrong way round, or too flat: the corners again, keeping the lengths (too flat: the other ways offered)
      return state.step === 'idle' ? state : { step: 'corners', corners: [], edges: state.edges, note: action.note, ...(action.flat || state.otherWays ? { otherWays: true } : {}) };
    case 'otherWays':
      return state.step === 'idle' ? state : { ...state, otherWays: true };
    default:
      return state;
  }
}

/**
 * What `POST scene/floor` is sent for a state that is deciding; null otherwise. Corners with points
 * (a 3D background) go as the points and `eye` (where they were clicked from, in the file's own
 * coordinates; null: nothing to send); a picture's as pixels with its size.
 */
export function floorRequest(state: FloorState, size: { width: number; height: number }, eye?: Point3 | null):
  { pixels: Pixel[]; edgesM: [number, number]; width: number; height: number } | { points: Point3[]; edgesM: [number, number]; eye: Point3 } | null {
  if (state.step !== 'deciding' || state.corners.length !== 4) return null;
  const a = lengthOf(state.edges[0]);
  const b = lengthOf(state.edges[1]);
  if (a === null || b === null) return null;
  if (state.corners.every((c) => c.point)) {
    if (!eye) return null;
    return { points: state.corners.map((c) => ({ ...c.point! })), edgesM: [a, b], eye: { x: eye.x, y: eye.y, z: eye.z } };
  }
  return { pixels: state.corners.map(({ u, v }) => ({ u, v })), edgesM: [a, b], width: size.width, height: size.height };
}

/** The line that says what to do now. */
export function floorPrompt(state: FloorState): string | null {
  if (state.step === 'corners') return word('cornerNext', { n: state.corners.length + 1 });
  if (state.step === 'lengths') return word('lengthsHint');
  if (state.step === 'deciding') return word('deciding');
  return null;
}

const SVG = 'http://www.w3.org/2000/svg';

export interface FloorUi {
  /** A click on the stage: true when the floor took it (corners are being asked for). */
  click(clientX: number, clientY: number): boolean;
  /** Whether corners are being clicked (the orbit camera stays still meanwhile). */
  picking(): boolean;
  /** The scene changed: its floor's lengths are offered next time. */
  setKnownEdges(edges: [number, number] | null): void;
  /** 床を決定 as if pressed (the fixed points' 床を指定し直す). */
  start(): void;
  /** The button's words, as PS.com's: 床を指定する on a picture, 床を決定 on a 3D background. */
  setWords(on3D: boolean): void;
}

/**
 * The floor's part of the pane: the 「床を決定」 button, the prompt, the two lengths, 決定・最初から・やめる,
 * and the clicked corners drawn as numbered marks on `overlay` (an <svg> laid over the picture).
 */
export function mountFloorUi(opts: {
  root: HTMLElement;
  overlay: SVGSVGElement;
  api: Api;
  pixelAt: (clientX: number, clientY: number) => Pixel | null;
  pictureSize: () => { width: number; height: number } | null;
  /**
   * On a 3D background, the point of the file under a point of the page (null: none there);
   * undefined when the background is no 3D one (a picture's corners are pixels only).
   */
  pointAt?: (clientX: number, clientY: number) => Point3 | null | undefined;
  /** Where the eye is in the 3D background file's own coordinates (sent with its points). */
  eye?: () => Point3 | null;
  /** Where the 「床を決定」 button goes (the bar), else at the top of `root`. */
  startRoot?: HTMLElement;
  /** Whether the floor is being decided (the prompt, the lengths, 決定 are shown): the panel is shown only then. */
  onShown?: (shown: boolean) => void;
  /** Where a note is said when the floor is not being decided (the pane's message), else in the prompt. */
  say?: (text: string) => void;
  /** 床を決定 pressed: the floor's other tools stop (floor-tools.ts). */
  onStart?: () => void;
  /** The hub decided the floor: its answer and what was sent (the fixed points follow on a picture). */
  onDecided?: (answer: Record<string, any>, sent: Record<string, any>) => void;
  /** 「目で合わせる」 (PS.com's line-up by eye, reached through the other ways): true when it started. */
  onByEye?: () => boolean;
  /** Whether the other ways are offered now (on a picture; not on a 3D background). */
  byEyeOffered?: () => boolean;
}): FloorUi {
  const { root, overlay, api } = opts;
  let state = idleFloor();
  let known: [number, number] | null = null;
  /** The last note given to `say` (a language change says nothing again). */
  let said: string | null = null;

  const startButton = buttonOf('decideFloor');
  const prompt = document.createElement('p');
  prompt.className = 'ps-prompt';
  const lengths = document.createElement('div');
  lengths.className = 'ps-row';
  const inputs = [0, 1].map((i) => {
    const wrap = document.createElement('label');
    wrap.className = 'ps-field';
    wrap.append(labelOf(i === 0 ? 'edge12' : 'edge23'));
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.size = 6;
    input.dataset.edge = String(i + 1);
    input.addEventListener('input', () => go({ type: 'edge', index: i as 0 | 1, text: input.value }));
    wrap.append(input);
    lengths.append(wrap);
    return input;
  });
  const decideButton = buttonOf('decide', 'ps-button ps-primary');
  const overButton = buttonOf('startOver');
  const cancelButton = buttonOf('cancel');
  const actions = document.createElement('div');
  actions.className = 'ps-row';
  actions.append(decideButton, overButton, cancelButton);
  // The other ways (PS.com fixed-flow.js otherWays): the line-up by eye, the last resort
  const otherButton = buttonOf('otherWays', 'ps-link');
  const eyeButton = buttonOf('byEye');
  if (opts.onByEye) actions.append(otherButton, eyeButton);
  if (opts.startRoot) {
    opts.startRoot.append(startButton);
    root.append(prompt, lengths, actions);
  } else {
    root.append(startButton, prompt, lengths, actions);
  }

  function start(): void {
    if (!opts.pictureSize()) { if (opts.say) opts.say(word('needPicture')); else show(word('needPicture')); return; }
    opts.onStart?.();
    go({ type: 'start', edges: known });
  }
  startButton.addEventListener('click', () => {
    // Pressed again while the corners are clicked: they are let go (as Esc does). Only the button:
    // start() is called from elsewhere too (the fixed points' 床をもう一度指定する)
    if (state.step === 'corners') { go({ type: 'cancel' }); return; }
    start();
  });
  otherButton.addEventListener('click', () => go({ type: 'otherWays' }));
  eyeButton.addEventListener('click', () => {
    if (!opts.onByEye?.()) return;
    state = idleFloor();
    draw();
  });
  document.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape' && state.step === 'corners') go({ type: 'cancel' });
  });
  decideButton.addEventListener('click', () => { go({ type: 'decide' }); void send(); });
  overButton.addEventListener('click', () => go({ type: 'startOver' }));
  cancelButton.addEventListener('click', () => go({ type: 'cancel' }));

  function show(text: string | null, title = ''): void {
    prompt.textContent = text ?? '';
    prompt.title = title;
    prompt.hidden = !text;
  }

  function go(action: FloorAction): void {
    state = floorStep(state, action);
    draw();
  }

  async function send(): Promise<void> {
    const size = opts.pictureSize();
    const body = size ? floorRequest(state, size, opts.eye?.() ?? null) : null;
    if (!body) return;
    try {
      const answer = await api.post('scene/floor', body);
      go({ type: 'answered', edgesM: answer.edgesM ?? body.edgesM });
      opts.onDecided?.(answer, body);
    } catch (e) {
      go({ type: 'refused', note: e instanceof PaneError ? e.message : word('failed'), flat: e instanceof PaneError && e.reason === 'flat' });
    }
  }

  function draw(): void {
    const active = state.step !== 'idle';
    // **No panel over the picture while its corners are clicked** (2026-12-12, the owner: it covered
    // them in the narrow pane): with a message line, what to do is said there, and the panel opens for
    // the lengths once the fourth corner is in
    // After a floor too flat to solve, the other ways are offered on the panel until a corner is clicked again
    const offering = state.step === 'corners' && state.corners.length === 0 && Boolean((state as { otherWays?: boolean }).otherWays);
    const open = active && !(state.step === 'corners' && opts.say && !offering);
    // In the bar the button stays, pressed while the floor is being decided (PS.com's bar keeps its
    // buttons); while the corners are clicked, pressed again it lets them go
    if (opts.startRoot) { startButton.setAttribute('aria-pressed', String(active)); startButton.disabled = active && state.step !== 'corners'; } else startButton.hidden = active;
    lengths.hidden = !active;
    actions.hidden = !active;
    decideButton.disabled = state.step !== 'lengths';
    overButton.disabled = state.step === 'deciding';
    const offered = active && (opts.byEyeOffered?.() ?? true);
    otherButton.hidden = !offered || Boolean(state.otherWays);
    eyeButton.hidden = !offered || !state.otherWays;
    if (state.step !== 'idle') {
      const { edges } = state;
      inputs.forEach((input, i) => { if (input.value !== edges[i]) input.value = edges[i]; });
    }
    const text = state.noteWord ? word(state.noteWord.key, state.noteWord.params) : state.note ?? floorPrompt(state);
    if (!open && opts.say) {
      show(null);
      // Said once; a corner's line said before goes when there is nothing to say now
      if (text !== said && (text || said)) opts.say(text ?? '');
      said = text;
    } else {
      show(text);
      // In the panel now: the line said before goes
      if (said && opts.say) opts.say('');
      said = null;
    }
    drawMarks();
    opts.onShown?.(open);
  }

  function drawMarks(): void {
    overlay.replaceChildren();
    const size = opts.pictureSize();
    const corners = state.step === 'idle' ? [] : state.corners;
    if (!size || !corners.length) return;
    overlay.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
    const r = Math.max(size.width, size.height) / 90;
    if (corners.length > 1) {
      const path = document.createElementNS(SVG, 'polyline');
      path.setAttribute('points', [...corners, ...(corners.length === 4 ? [corners[0]] : [])].map((c) => `${c.u},${c.v}`).join(' '));
      path.setAttribute('class', 'ps-floor-edge');
      path.setAttribute('stroke-width', String(r / 3));
      overlay.append(path);
    }
    corners.forEach((c, i) => {
      const dot = document.createElementNS(SVG, 'circle');
      dot.setAttribute('cx', String(c.u));
      dot.setAttribute('cy', String(c.v));
      dot.setAttribute('r', String(r));
      dot.setAttribute('class', 'ps-floor-corner');
      const text = document.createElementNS(SVG, 'text');
      text.setAttribute('x', String(c.u));
      text.setAttribute('y', String(c.v));
      text.setAttribute('font-size', String(r * 1.4));
      text.setAttribute('class', 'ps-floor-number');
      text.textContent = String(i + 1);
      overlay.append(dot, text);
    });
  }

  draw();
  // The prompt and the note are text set once: say them again in the new language
  onLang(draw);

  return {
    click(clientX, clientY) {
      if (state.step !== 'corners') return false;
      const at = opts.pixelAt(clientX, clientY);
      if (!at) return true;
      const point = opts.pointAt?.(clientX, clientY);
      go(point === undefined ? { type: 'click', at } : { type: 'click', at, point });
      return true;
    },
    picking: () => state.step === 'corners',
    setKnownEdges(edges) {
      known = edges;
    },
    start,
    setWords(on3D) {
      relabel(startButton, on3D ? 'decideFloor' : 'specifyFloor');
    },
  };
}
