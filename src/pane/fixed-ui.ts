/**
 * The fixed points (基準点) of PS.com's video screen (fixed-points-view.js), on a picture background
 * (a still, a video, this computer's camera). The floor's corners and lengths are floor-ui.ts's (the
 * hub solves the camera); from there it is PS.com's steps (fixed-flow.js): the floor is drawn and
 * checked, its corners (orange squares) can be dragged, four fixed objects where they meet the floor
 * can be clicked (aqua circles; a height above one by right-click), and 決定 keeps the place.
 *
 * **The small pictures of the points stay in this browser** (anchor-store.js, IndexedDB): what the
 * hub keeps with the scene (`POST scene/fixed-site`) is site-registry.js's site file, which never
 * holds a pixel. While a video or the camera plays the points are followed (patch-track.js): the
 * band says when the camera moved, how far off the points are (lineup.*), and the depth (depth.*);
 * points lost turn the band red, and it stays red until the floor is specified again.
 */
import { FIXED_IDLE, bandWords, canDecide, depthOf, depthWords, fixedGuidance, followSolve, nextFixedStep as nextStep, anchorAt, saysMoved, MOVED_SHOW_MS } from '../pscom/fixed-flow.js';
import { lineup as lineupRecord, PATCH_PX, MIN_ANCHORS } from '../pscom/fixed-points.js';
import { newSite } from '../pscom/site-registry.js';
import { takePatch, trackPoints, driftState } from '../pscom/patch-track.js';
import { createFrameGrab } from '../pscom/frame-grab.js';
import { createAnchorStore } from '../pscom/anchor-store.js';
import { projectPoint } from '../pscom/camera-model.js';
import type { Api } from './comms-client.js';
import { PaneError } from './comms-client.js';
import { buttonOf, labelOf, lang, onLang, say as word, type WordKey } from './words.js';
import type { SolvedCamera } from './stage.js';
import type { Rect } from './eye-lineup.js';

type Json = Record<string, any>;
/** fixed-flow.js's steps, its events as plain objects. */
const nextFixedStep = nextStep as (state: Json, event: Json) => Json;
interface Pixel { u: number; v: number }
interface Xyz { x: number; y: number; z: number }

/** How often the points are looked for again while followed [ms] (PS.com TRACK_EVERY_MS). */
export const TRACK_EVERY_MS = 500;
const DRAG_MIN_PX = 4;

/** PS.com's message keys, as the pane's words. */
const PSCOM_WORDS: Record<string, WordKey> = {
  'fixed.offFloor': 'fixedOffFloor', 'fixed.checkFloor': 'fixedCheckFloor', 'fixed.collinear': 'fixedCollinear',
  'fixed.tooClose': 'fixedTooClose', 'anchor.pickN': 'anchorPickN', 'anchor.notFound': 'anchorNotFound',
  'lineup.eye': 'lineupEye', 'lineup.tracked': 'lineupTracked', 'lineup.cameraInfo': 'lineupCameraInfo',
  'lineup.moved': 'lineupMoved', 'lineup.lost': 'lineupLost', 'lineup.noPatches': 'lineupNoPatches',
  'lineup.firstDay': 'lineupFirstDay', 'lineup.corners': 'lineupCorners', 'depth.yes': 'depthYes', 'depth.no': 'depthNo',
};

/** PS.com's words `{key, params}` in the pane's language ('' for none, or for a key the pane does not have). */
export function wordsOf(w: { key: string; params?: Record<string, unknown> } | null | undefined): string {
  const key = w ? PSCOM_WORDS[w.key] : undefined;
  return key ? word(key, w!.params ?? {}) : '';
}

export interface Media { element: HTMLImageElement | HTMLVideoElement; width: number; height: number; kind: 'image' | 'video' | 'camera' }

/** A site as the hub keeps it (site-registry.js). */
export interface FixedSite { id: string; fixedPoints: { id: string; kind: string; site: Xyz; note?: string; baseId?: string }[]; lineups: Json[]; camera: Json | null; floor: Json | null }

/**
 * Where a decided site's points are followed from on a picture opened again (this page, or after a
 * reload): the points whose small pictures this browser has, at the pixel they were kept at. The
 * band's state: followed, untracked with none of the pictures here (lineup.noPatches), or decided on
 * the floor's corners alone (lineup.corners). A still is never followed.
 */
export function resumeOf(site: FixedSite, entries: { pointId: string; patch: unknown; pixel: Pixel | null }[], moving: boolean) {
  const anchors = site.fixedPoints.filter((p) => p.kind === 'floor' || p.kind === 'raised');
  const last = site.lineups?.[0];
  const lineup = last ? { method: last.method, residualPx: last.residualPx ?? null, residualM: last.residualM ?? null, ...(last.residualM == null && last.method === 'tracked' ? { firstDay: true } : {}) } : null;
  const items = anchors.flatMap((p) => {
    const e = entries.find((x) => x.pointId === p.id && x.patch && x.pixel);
    return e ? [{ id: p.id, patch: e.patch, world: p.site, pixel: e.pixel! }] : [];
  });
  const cornersOnly = anchors.length === 0;
  const points = anchors.map((p) => ({ ...p, note: p.note ?? '', pixel: items.find((i) => i.id === p.id)?.pixel ?? { u: 0, v: 0 } }));
  const tracked = moving && items.length > 0;
  const state = {
    ...FIXED_IDLE, step: tracked ? 'tracking' : 'untracked', siteId: site.id, lineup, points,
    cornersOnly, noPatches: !cornersOnly && items.length === 0,
  };
  return { state, items: tracked ? items : [] };
}

export interface FixedPoints {
  /** The floor was decided on the picture (floor-ui.ts): its camera, its corners, and where they were clicked. */
  begin(o: { camera: SolvedCamera; corners: Xyz[]; edgesM: [number, number]; pixels: Pixel[]; residualPx?: number | null; residualM?: number | null }): void;
  /** The scene as the hub sent it: a decided site is followed again when nothing else is under way. */
  setScene(scene: Json): void;
  /** The floor is being specified again from the bar, the picture went, or another kind of background came. */
  stop(): void;
  /** Lined up by eye: the band says so (lineup.eye). */
  byEye(): void;
  /** The camera the points have moved the picture's to, while they are followed (null: the scene's). */
  camera(): SolvedCamera | null;
  /** Whether the floor is being checked or points picked (the panel is up). */
  busy(): boolean;
  /** The bands over the picture: the line-up, the depth, the legend (main.ts puts them first in #ps-bands). */
  bands: HTMLElement[];
  layout(): void;
}

export function mountFixedPoints(o: {
  root: HTMLElement;
  api: Api;
  say: (text: string) => void;
  media: () => Media | null;
  rect: () => Rect;
  /** The camera to look through now (null: the scene's). */
  onCamera: (camera: SolvedCamera | null) => void;
  /** 床を指定し直す with no points: the floor's corners again (floor-ui.ts). */
  onRedo: () => void;
  store?: ReturnType<typeof createAnchorStore>;
  grab?: () => { gray: Uint8Array; width: number; height: number; scale: number } | null;
  now?: () => number;
}): FixedPoints {
  const store = o.store ?? createAnchorStore();
  const grabber = createFrameGrab(640);
  const grab = o.grab ?? (() => {
    const m = o.media();
    return m ? grabber.grab(m.element, m.width, m.height) : null;
  });
  const now = o.now ?? (() => performance.now());

  let flow: Json = FIXED_IDLE;
  /** The camera the points stand on (site = world). */
  let camera: SolvedCamera | null = null;
  /** The camera the points moved it to while followed, shown instead of the scene's. */
  let moved: SolvedCamera | null = null;
  let siteCorners: Xyz[] | null = null;
  let edgesM: [number, number] | null = null;
  /** Where the floor's corners are on the picture (clicked, or moved since). */
  let corners: Pixel[] = [];
  let showPoints = false;
  let track: Json | null = null;
  let rect: Rect = { x: 0, y: 0, w: 0, h: 0 };
  /** The site resumed or decided on this page, and the media element it was for. */
  let siteId: string | null = null;
  let mediaOf: unknown = null;
  let run = 0;

  // ---- the parts on the picture ----

  const layer = document.createElement('div');
  layer.id = 'ps-anchors';
  layer.hidden = true;
  const panel = document.createElement('div');
  panel.id = 'ps-fixed-panel';
  panel.hidden = true;
  const prompt = document.createElement('p');
  prompt.className = 'ps-prompt';
  const redoButton = buttonOf('fixedRedo');
  const pointsButton = buttonOf('fixedShowPoints');
  const decideButton = buttonOf('decide', 'ps-button ps-primary');
  decideButton.id = 'ps-fixed-decide';
  const actions = document.createElement('div');
  actions.className = 'ps-row';
  actions.append(redoButton, pointsButton, decideButton);
  panel.append(prompt, actions);
  // One number: a height above a fixed point (PS.com #video-measure)
  const dialog = document.createElement('dialog');
  dialog.id = 'ps-measure';
  const dialogTitle = labelOf('fixedRaise', 'p');
  const dialogLabel = labelOf('fixedHeightM', 'label');
  dialogLabel.className = 'ps-field';
  const dialogInput = Object.assign(document.createElement('input'), { type: 'number', min: '0', step: 'any', inputMode: 'decimal' });
  dialogLabel.append(dialogInput);
  const dialogOk = buttonOf('decide', 'ps-button ps-primary');
  const dialogCancel = buttonOf('cancel');
  const dialogRow = document.createElement('div');
  dialogRow.className = 'ps-row';
  dialogRow.append(dialogOk, dialogCancel);
  dialog.append(dialogTitle, dialogLabel, dialogRow);
  o.root.append(layer, panel, dialog);

  const lineupBand = document.createElement('span');
  lineupBand.id = 'ps-lineup';
  lineupBand.hidden = true;
  const depthBand = document.createElement('span');
  depthBand.id = 'ps-depth';
  depthBand.hidden = true;
  const legendBand = document.createElement('span');
  legendBand.id = 'ps-legend';
  legendBand.hidden = true;

  /** PS.com punct.sentenceSep. */
  const sentences = (...parts: string[]) => parts.filter(Boolean).join(lang() === 'ja' ? '。' : '. ');

  function guide(prefix = ''): void {
    const text = sentences(prefix, wordsOf(fixedGuidance(flow)));
    prompt.textContent = text;
    prompt.hidden = !text;
  }

  function step(event: Json): void {
    const before = flow.step;
    flow = nextFixedStep(flow, event);
    if (flow.step !== before) { armed = null; dragging = null; }
    render();
  }

  // ---- pixels and the screen ----

  const toScreen = (p: Pixel) => { const m = o.media()!; return { x: (p.u / m.width) * rect.w, y: (p.v / m.height) * rect.h }; };
  function toPixel(event: { clientX: number; clientY: number }): Pixel {
    const m = o.media()!;
    const box = layer.getBoundingClientRect();
    return { u: ((event.clientX - box.left) / rect.w) * m.width, v: ((event.clientY - box.top) / rect.h) * m.height };
  }

  function dot(pixel: Pixel, label: string, kind: string, id?: string): HTMLElement {
    const at = toScreen(pixel);
    const item = Object.assign(document.createElement('span'), { className: `ps-anchor-dot ${kind}`, textContent: label });
    if (id) item.dataset.id = id;
    Object.assign(item.style, { left: `${at.x}px`, top: `${at.y}px` });
    return item;
  }

  const picking = () => flow.step === 'picking-anchors';
  const cornersMovable = () => picking() && corners.length === 4 && camera !== null;
  function pointsShown(): boolean {
    if (showPoints) return true;
    if (picking()) return !canDecide(flow);
    return false;
  }
  const movableClass = (id: string) => (picking() && camera ? (armed?.id === id ? ' movable picked' : ' movable') : '');

  function dots(): HTMLElement[] {
    const out: HTMLElement[] = [];
    const shownCamera = moved ?? camera;
    if (shownCamera && siteCorners && ['picking-anchors', 'deciding', 'tracking', 'untracked'].includes(flow.step) && (picking() || showPoints)) {
      siteCorners.forEach((c, i) => {
        const at = projectPoint(shownCamera.intr, shownCamera.extr, c);
        const id = `c${i + 1}`;
        const movable = cornersMovable() ? (armed?.id === id ? ' movable picked' : ' movable') : '';
        if (at) out.push(dot({ u: at.u, v: at.v }, String(i + 1), `corner${movable}`, id));
      });
    }
    if (['picking-anchors', 'deciding', 'tracking', 'untracked'].includes(flow.step) && pointsShown()) {
      flow.points.forEach((p: Json, i: number) => {
        const pixel = track?.pixels?.[p.id] ?? p.pixel;
        out.push(dot(pixel, String(i + 1), p.kind === 'raised' ? 'raised' : `floor${movableClass(p.id)}`, p.id));
      });
    }
    return out;
  }

  function render(): void {
    const m = o.media();
    const open = Boolean(m) && flow.step !== 'idle' && flow.step !== 'by-eye';
    layer.hidden = !open;
    if (open) {
      Object.assign(layer.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
      layer.classList.toggle('ps-taking', Boolean(armed) || picking());
      layer.replaceChildren(...dots());
    }
    const legend = open && layer.children.length !== 0;
    legendBand.hidden = !legend;
    legendBand.textContent = legend ? word(pointsShown() && flow.points.length ? 'fixedLegend' : 'fixedLegendFloor') : '';
    const busy = ['picking-anchors', 'deciding'].includes(flow.step);
    panel.hidden = !(m && busy);
    decideButton.disabled = !canDecide(flow);
    redoButton.hidden = !picking();
    pointsButton.hidden = !(picking() && flow.points.length > 0 && (showPoints || !pointsShown()));
    pointsButton.textContent = word(showPoints ? 'fixedHidePoints' : 'fixedShowPoints');
    renderBands();
  }

  function renderBands(): void {
    const m = o.media();
    const w = m ? bandWords(flow, now()) : null;
    lineupBand.hidden = !w;
    lineupBand.classList.toggle('ps-error', Boolean(w?.lost));
    lineupBand.textContent = w ? wordsOf(w) : '';
    depthBand.hidden = !m;
    depthBand.textContent = m ? wordsOf(depthWords(depthOf())) : '';
  }

  // ---- picking: a fixed object where it meets the floor, a height above one, a corner moved ----

  function addAnchor(pixel: Pixel): void {
    if (!camera) return;
    step({ type: 'anchor', site: anchorAt(camera.intr, camera.extr, pixel), pixel, note: '' });
    guide();
  }

  async function raise(id: string): Promise<void> {
    const base = flow.points.find((p: Json) => p.id === id);
    if (!base || !camera) return;
    const heightM = await measure();
    if (heightM == null || !picking() || !flow.points.includes(base) || !camera) return;
    const above = projectPoint(camera.intr, camera.extr, { x: base.site.x, y: base.site.y + heightM, z: base.site.z });
    if (!above) { o.say(word('fixedOffFloor')); return; }
    step({ type: 'raise', baseId: base.id, heightM, pixel: { u: above.u, v: above.v } });
    guide();
  }

  function measure(): Promise<number | null> {
    dialogInput.value = '';
    return new Promise((resolve) => {
      const done = (value: number | null) => {
        dialogOk.onclick = null;
        dialogCancel.onclick = null;
        dialog.onclose = null;
        if (dialog.open) dialog.close();
        resolve(value);
      };
      dialogOk.onclick = () => { const n = Number(dialogInput.value); done(Number.isFinite(n) && n > 0 ? n : null); };
      dialogCancel.onclick = () => done(null);
      dialog.onclose = () => done(null);
      if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
      dialogInput.focus();
    });
  }

  function putFloorPoint(id: string, pixel: Pixel): void {
    if (!camera) return;
    const site = anchorAt(camera.intr, camera.extr, pixel);
    const raisedPixels: Record<string, Pixel> = {};
    if (site) {
      const base = flow.points.find((p: Json) => p.id === id);
      for (const p of flow.points) {
        if (p.kind !== 'raised' || p.baseId !== id) continue;
        const above = projectPoint(camera.intr, camera.extr, { x: site.x, y: site.y + (p.site.y - base.site.y), z: site.z });
        if (above) raisedPixels[p.id] = { u: above.u, v: above.v };
      }
    }
    step({ type: 'move-anchor', id, site, pixel, raisedPixels });
    guide();
  }

  /**
   * A floor corner put at `pixel`: the hub solves the camera again from the four corners (as
   * 床を決定 does), and every fixed point is placed again from where it is in the picture. Refused,
   * with nothing changed, when the corners do not solve or a point then misses the floor.
   */
  async function moveCorner(id: string, pixel: Pixel): Promise<void> {
    const index = Number(id.slice(1)) - 1;
    const m = o.media();
    if (!m || !edgesM || corners.length !== 4) return;
    const next = corners.map((p, i) => (i === index ? { u: pixel.u, v: pixel.v } : p));
    const mine = run;
    let answer: Json;
    try {
      answer = await o.api.post('scene/floor', { pixels: next, edgesM, width: m.width, height: m.height });
    } catch {
      if (mine === run) { render(); o.say(word('fixedCornerRefused')); }
      return;
    }
    if (mine !== run || !picking()) return;
    const solved = answer.camera as SolvedCamera | undefined;
    if (!solved) return;
    const placed = new Map<string, Xyz>();
    for (const p of flow.points) {
      if (p.kind !== 'floor') continue;
      const site = anchorAt(solved.intr, solved.extr, p.pixel);
      if (!site) { render(); o.say(word('fixedCornerRefused')); return; }
      placed.set(p.id, site);
    }
    const points = flow.points.map((p: Json) => {
      if (p.kind === 'floor') return { ...p, site: placed.get(p.id) };
      const base = flow.points.find((b: Json) => b.id === p.baseId);
      const site = placed.get(p.baseId)!;
      const heightM = p.site.y - base.site.y;
      const above = projectPoint(solved.intr, solved.extr, { x: site.x, y: site.y + heightM, z: site.z });
      return { ...p, site: { x: site.x, y: site.y + heightM, z: site.z }, pixel: above ? { u: above.u, v: above.v } : p.pixel };
    });
    camera = solved;
    corners = next;
    if (Array.isArray(answer.edgesM)) edgesM = [answer.edgesM[0], answer.edgesM[1]];
    step({ type: 'corners-moved', scale: next, points });
    guide();
  }

  /** A dot being dragged, or pressed and waiting for the press that puts it. */
  let dragging: { id: string; kind: 'floor' | 'corner'; el: HTMLElement; from: { x: number; y: number }; moved: boolean } | null = null;
  let armed: { id: string; kind: 'floor' | 'corner' } | null = null;

  function movableAt(target: EventTarget | null): { id: string; kind: 'floor' | 'corner'; el: HTMLElement } | null {
    const el = (target as HTMLElement | null)?.closest?.<HTMLElement>('.ps-anchor-dot');
    const id = el?.dataset.id;
    if (!el || !id) return null;
    if (picking() && camera && el.classList.contains('floor')) return { id, kind: 'floor', el };
    if (el.classList.contains('corner') && cornersMovable()) return { id, kind: 'corner', el };
    return null;
  }
  function put(chosen: { id: string; kind: 'floor' | 'corner' }, pixel: Pixel): void {
    if (chosen.kind === 'corner') void moveCorner(chosen.id, pixel);
    else putFloorPoint(chosen.id, pixel);
  }

  layer.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !o.media()) return;
    event.preventDefault();
    const pixel = toPixel(event);
    const movable = movableAt(event.target);
    if (movable) {
      dragging = { ...movable, from: { x: event.clientX, y: event.clientY }, moved: false };
      try { movable.el.setPointerCapture(event.pointerId); } catch { /* not capturable */ }
      return;
    }
    if (armed) { const chosen = armed; armed = null; put(chosen, pixel); return; }
    if (picking()) addAnchor(pixel);
  });
  layer.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const dx = event.clientX - dragging.from.x;
    const dy = event.clientY - dragging.from.y;
    if (!dragging.moved && Math.hypot(dx, dy) < DRAG_MIN_PX) return;
    dragging.moved = true;
    const box = layer.getBoundingClientRect();
    Object.assign(dragging.el.style, { left: `${event.clientX - box.left}px`, top: `${event.clientY - box.top}px` });
  });
  layer.addEventListener('pointerup', (event) => {
    if (!dragging) return;
    const done = dragging;
    dragging = null;
    if (done.moved) { armed = null; put(done, toPixel(event)); return; }
    armed = armed?.id === done.id ? null : { id: done.id, kind: done.kind };
    render();
    if (armed) {
      const n = armed.kind === 'corner' ? Number(armed.id.slice(1)) : flow.points.findIndex((p: Json) => p.id === armed!.id) + 1;
      prompt.textContent = word(armed.kind === 'corner' ? 'fixedCornerMoveHint' : 'fixedMoveHint', { n });
      prompt.hidden = false;
    } else guide();
  });
  layer.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    const id = (event.target as HTMLElement | null)?.closest?.<HTMLElement>('.ps-anchor-dot.floor')?.dataset.id;
    if (picking() && id) void raise(id);
  });

  // ---- deciding ----

  async function decide(): Promise<void> {
    const m = o.media();
    if (!picking() || !canDecide(flow) || !m || !camera) return;
    const mine = run;
    step({ type: 'decide' });
    const at = Date.now();
    const scalePoints = (siteCorners ?? []).map((c, i) => ({ id: `c${i + 1}`, kind: 'scale', site: c, note: '' }));
    const lineup = lineupRecord({ method: flow.lineup?.method ?? 'tracked', residualPx: flow.lineup?.residualPx, residualM: flow.lineup?.residualM, at });
    const site = newSite({
      floor: siteCorners ? { source: 'corners', corners: siteCorners } : null,
      fixedPoints: [...scalePoints, ...flow.points], lineup,
      camera: { width: m.width, height: m.height, intr: camera.intr, extr: camera.extr },
    }) as FixedSite;
    // The pictures of the place decided before on this browser are of no use now
    if (siteId) { try { await store.remove(siteId); } catch { /* left behind: looked for in vain */ } }
    const frame = grab();
    const items: Json[] = [];
    for (const p of flow.points) {
      const patch = frame ? takePatch(frame.gray, frame.width, frame.height, p.pixel.u * frame.scale, p.pixel.v * frame.scale) : null;
      if (!patch) continue;
      try { await store.put(site.id, p.id, { patch, thumb: null, size: PATCH_PX, pixel: p.pixel }); } catch { /* kept for this page only */ }
      items.push({ id: p.id, patch, world: p.site, pixel: p.pixel });
    }
    let failed = '';
    try {
      await o.api.post('scene/fixed-site', { site });
    } catch (e) {
      failed = e instanceof PaneError && e.message ? sentences(word('fixedSaveFailed'), e.message) : word('fixedSaveFailed');
    }
    if (mine !== run) return;
    siteId = site.id;
    mediaOf = m.element;
    step({
      type: 'decided', siteId: site.id, patches: items.length, grabFailed: frame === null,
      method: flow.lineup?.method, firstDay: flow.lineup?.firstDay, residualPx: flow.lineup?.residualPx, residualM: flow.lineup?.residualM,
    });
    // A still cannot move: tick does not read it (PS.com)
    if (items.length && frame) startTracking(items, frame.scale);
    guide();
    o.say(sentences(failed, word('howTo')));
    render();
  }

  // ---- following the points (PS.com tick, follow) ----

  function startTracking(items: Json[], scale: number): void {
    const ref = Object.fromEntries(items.map((i) => [i.id, { u: i.pixel.u * scale, v: i.pixel.v * scale }]));
    track = {
      scale,
      items: items.map((i) => ({ id: i.id, patch: i.patch, last: ref[i.id] })),
      world: Object.fromEntries(items.map((i) => [i.id, i.world])),
      prev: { ref, lostStreak: {} },
      pixels: Object.fromEntries(items.map((i) => [i.id, i.pixel])),
      next: 0,
      scaleKnown: true,
    };
  }

  function tick(): void {
    const m = o.media();
    // The picture changed under the points: what was followed is not in it
    if (mediaOf && m?.element !== mediaOf && ['tracking', 'untracked'].includes(flow.step)) { reset(); o.onCamera(null); return; }
    const at = now();
    if (flow.step === 'tracking' && track && m && m.kind !== 'image' && at >= track.next) {
      track.next = at + TRACK_EVERY_MS;
      const frame = grab();
      if (frame && Math.abs(frame.scale - track.scale) < 1e-9) follow(frame, at);
    }
    if (flow.movedAt != null && at - flow.movedAt < MOVED_SHOW_MS + TRACK_EVERY_MS) renderBands();
    if (!layer.hidden && track) render();
  }

  function follow(frame: { gray: Uint8Array; width: number; height: number }, at: number): void {
    if (!camera || !track) return;
    const results = trackPoints(frame.gray, frame.width, frame.height, track.items);
    const drift = driftState(track.prev, results);
    track.prev = drift;
    for (const r of results) {
      if (!r.found) continue;
      const item = track.items.find((i: Json) => i.id === r.id);
      item.last = { u: r.u, v: r.v };
      track.pixels[r.id] = { u: r.u / track.scale, v: r.v / track.scale };
    }
    const lose = () => { if (!flow.lost) { step({ type: 'lost' }); o.say(word('lineupLost')); } };
    if (drift.lostIds.length) { lose(); return; }
    if (!drift.moved) return;
    const points = results.filter((r: Json) => r.found).map((r: Json) => ({ id: r.id, world: track!.world[r.id], pixel: track!.pixels[r.id] }));
    const solved = followSolve((moved ?? camera).intr, points, (moved ?? camera).extr);
    if (solved.lost) { lose(); return; }
    if (!solved.extr) return;
    moved = { intr: camera.intr, extr: solved.extr };
    track.prev = { ref: Object.fromEntries(results.filter((r: Json) => r.found).map((r: Json) => [r.id, { u: r.u, v: r.v }])), lostStreak: drift.lostStreak };
    step({ type: 'moved', residualPx: solved.residualPx, residualM: solved.residualM, at });
    o.onCamera(moved);
    if (saysMoved(flow)) o.say(word('lineupMoved'));
  }

  // ---- the rest ----

  function reset(): void {
    run += 1;
    flow = FIXED_IDLE;
    track = null;
    moved = null;
    armed = null;
    dragging = null;
    mediaOf = null;
    showPoints = false;
    render();
    guide();
  }

  redoButton.addEventListener('click', () => {
    // Points on the floor come off first; with none, the floor's corners are specified again
    if (picking() && flow.points.length) { step({ type: 'redo' }); guide(); return; }
    reset();
    void o.api.post('scene/fixed-site', { off: true }).catch(() => undefined);
    o.onRedo();
  });
  pointsButton.addEventListener('click', () => { showPoints = !showPoints; render(); });
  decideButton.addEventListener('click', () => { void decide(); });
  onLang(() => { guide(); render(); });
  setInterval(tick, 100);

  /** The site resumed: the scene's camera, the points followed when their pictures are here. */
  async function resume(scene: Json): Promise<void> {
    const site = scene.fixedSite as FixedSite;
    const m = o.media();
    if (!m || !scene.camera) return;
    const mine = ++run;
    let entries: Json[] = [];
    try { entries = await store.list(site.id); } catch { entries = []; }
    if (mine !== run || o.media()?.element !== m.element) return;
    const { state, items } = resumeOf(site, entries as never, m.kind !== 'image');
    camera = scene.camera;
    siteCorners = site.fixedPoints.filter((p) => p.kind === 'scale').map((p) => p.site);
    if (siteCorners.length !== 4) siteCorners = scene.floor?.corners ?? null;
    flow = state;
    siteId = site.id;
    mediaOf = m.element;
    moved = null;
    track = null;
    // Followed from the next frame read (a video's first frame may not be decoded yet)
    if (items.length) {
      const scale = 640 / m.width;
      startTracking(items, scale);
    }
    render();
  }

  return {
    begin(b) {
      reset();
      camera = b.camera;
      siteCorners = b.corners.map(({ x, y, z }) => ({ x, y, z }));
      edgesM = b.edgesM;
      corners = b.pixels.map(({ u, v }) => ({ u, v }));
      siteId = null;
      flow = nextFixedStep(FIXED_IDLE, {
        type: 'start', hasFloor: true, notes: [], corners: siteCorners,
        // The first day has no residual: the camera was solved from the very corners it would be measured on (fixed-flow.js)
        given: { lineup: { method: 'tracked', residualPx: null, residualM: null, firstDay: true } },
      });
      // The floor the points stand on: how far apart they have to be is its size's (fixed-flow.js anchorProblems)
      flow = { ...flow, siteCorners, scale: corners };
      rect = o.rect();
      guide();
      render();
    },
    setScene(scene) {
      const m = o.media();
      if (!m || flow.step === 'picking-anchors' || flow.step === 'deciding') return;
      const site = scene.fixedSite as FixedSite | undefined;
      if (!site) {
        // Taken away (the floor decided again elsewhere, a camera lined up by eye): nothing is followed
        if (siteId && ['tracking', 'untracked'].includes(flow.step)) { reset(); siteId = null; o.onCamera(null); }
        return;
      }
      if (site.id === siteId && mediaOf === m.element) return;
      void resume(scene);
    },
    stop() {
      const was = flow.step !== 'idle';
      reset();
      siteId = null;
      if (was) o.onCamera(null);
    },
    byEye() {
      reset();
      siteId = null;
      flow = nextFixedStep(nextFixedStep({ ...FIXED_IDLE, step: 'flat' }, { type: 'other-ways' }), { type: 'by-eye' });
      renderBands();
    },
    camera: () => moved,
    busy: () => ['picking-anchors', 'deciding'].includes(flow.step),
    bands: [lineupBand, depthBand, legendBand],
    layout() {
      rect = o.rect();
      render();
    },
  };
}
