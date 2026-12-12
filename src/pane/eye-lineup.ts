/**
 * Lining a picture up by eye (PS.com video-view.js: placeHandles, onHandle*, zoom, startLineUp,
 * finishLineUp, eyeCamera; index.html #video-handles). The floor frame — the scene's floor, or a
 * patch of 1 m squares six across — lies on the picture, and the person moves it until it sits on
 * the real floor: grabbed anywhere and slid, turned with 回転 at its centre, the camera's look-down,
 * tilt and height set by dragging 見下ろし・傾き・高さ up and down, the lens with ＋／− (and the
 * wheel, and the + and − keys). 決定 sends the camera (`eyeCameraOf`) to the hub.
 *
 * As in PS.com the camera stands above the world's origin looking along −z, and the frame lays the
 * site on that world (floor-pose.js, frame-handles.js). The stage draws in site coordinates, so the
 * camera it is given is the same camera seen from the site (`eyeCameraOf`).
 *
 * Reached only through 「ほかの方法」 on the floor's panel, as PS.com keeps it (the last resort).
 */
import { DEFAULT_POSE, fitStart } from '../pscom/floor-pose.js';
import {
  PITCH_DEG_PER_PX, QUARTER, clampInto, clipPolygon, floorSlopM, frameCenter, heightFromDrag, heightToFollow, iconEdges, inFrontPart,
  insideQuad, onFrameFloor, pitchFromDrag, pushOut, rollFromDrag, roomInside, slideFrame, turnFrame, turnToward, zoomBy,
} from '../pscom/frame-handles.js';
import { extrinsicsFromPose, floorHit, intrinsicsFromFov, projectPoint, rayThroughPixel } from '../pscom/camera-model.js';
import { buttonOf, labelOf, say as word } from './words.js';
import type { SolvedCamera } from './stage.js';

export interface Pose { fovDeg: number; pitchDeg: number; rollDeg: number; heightM: number }
export interface Frame { origin: { x: number; y: number; z: number }; yaw: number }
interface Flat { x: number; z: number }
interface Pt { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }

/** PS.com video-view.js's constants, the same numbers. */
const GRID_REACH_M = 3;
const WHEEL_STEP = 100;
const GRAB_SLOP_PX = 12;
const FIT_MARGIN = 0.08;
const ICON_MIN_DEPTH_M = 0.1;
const ICON_MARGIN_PX = 28;
const ICON_GAP_PX = 10;
const TURN_ROOM_PX = 56;
const FOLLOW = { pitch: -1, roll: 1 };
const CLICK_SLOP_PX = 5;

/**
 * The line-up by eye as a camera in site coordinates (PS.com video-view.js eyeCamera): the camera
 * of `pose` above the world's origin, the site laid on the world by `frame`
 * (world = W·site + origin, W turning +x towards +z by the yaw).
 */
export function eyeCameraOf(pose: Pose, frame: Frame, width: number, height: number): SolvedCamera {
  const intr = intrinsicsFromFov(pose.fovDeg, width, height);
  const e = extrinsicsFromPose(pose, frame);
  const c = Math.cos(frame.yaw);
  const s = Math.sin(frame.yaw);
  const W = [c, 0, -s, 0, 1, 0, s, 0, c];
  const R = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => e.R[i * 3] * W[j] + e.R[i * 3 + 1] * W[3 + j] + e.R[i * 3 + 2] * W[6 + j]));
  const o = [frame.origin.x, 0, frame.origin.z];
  const t = [0, 1, 2].map((i) => e.R[i * 3] * o[0] + e.R[i * 3 + 1] * o[1] + e.R[i * 3 + 2] * o[2] + e.t[i]);
  return { intr, extr: { R, t } };
}

/** The frame's corners in site coordinates: the scene's floor, or the grid's outer square (PS.com siteFrame). */
export function siteQuadOf(floorCorners: { x: number; z: number }[] | null): Flat[] {
  if (floorCorners && floorCorners.length === 4) return floorCorners.map((c) => ({ x: c.x, z: c.z }));
  const r = GRID_REACH_M;
  return [{ x: -r, z: -r }, { x: r, z: -r }, { x: r, z: r }, { x: -r, z: r }];
}

/** Where the line-up starts: the whole frame in view (PS.com onByEye: fitStart from the default pose). */
export function startOf(quad: Flat[], width: number, height: number): { pose: Pose; frame: Frame } {
  return fitStart(quad, { ...DEFAULT_POSE }, width / height, FIT_MARGIN) as { pose: Pose; frame: Frame };
}

export interface EyeLineUp {
  /** Start lining up on a picture `size`, on the scene's floor (or the grid's square with none). */
  start(floorCorners: { x: number; z: number }[] | null): boolean;
  /** Stop without sending anything. */
  cancel(): void;
  active(): boolean;
  /** The camera being lined up, while it is (the stage looks through it). */
  camera(): SolvedCamera | null;
  /** The picture moved or changed size: the icons follow. */
  layout(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** PS.com index.html's icons, the same paths. */
const ICONS: Record<string, { paths: string[]; width: string }> = {
  pitch: { paths: ['M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z', 'M12 10v6m-3-3 3 3 3-3'], width: '2.2' },
  roll: { paths: ['M3 16 21 8', 'M5 20a9 9 0 0 1 0-12m14 8a9 9 0 0 0 0-12'], width: '2.2' },
  height: { paths: ['M12 3v18m-4-14 4-4 4 4m-8 10 4 4 4-4'], width: '2.2' },
  turn: { paths: ['M20 12a8 8 0 1 1-2.3-5.7', 'M20 3v5h-5'], width: '2.4' },
};

function icon(kind: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': ICONS[kind].width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  for (const d of ICONS[kind].paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

export function mountEyeLineUp(o: {
  /** Where the layer goes (the stage's box, which the canvas fills). */
  root: HTMLElement;
  /** The picture's own size, or null when there is none. */
  size: () => { width: number; height: number } | null;
  /** Where the picture sits in `root` [px]. */
  rect: () => Rect;
  /** The camera to look through while lining up (null: back to the scene's). */
  onCamera: (camera: SolvedCamera | null) => void;
  /** 決定: the camera lined up. */
  onDone: (camera: SolvedCamera) => void;
  say: (text: string) => void;
}): EyeLineUp {
  let pose: Pose = { ...DEFAULT_POSE };
  let frame: Frame = { origin: { x: 0, y: 0, z: 0 }, yaw: 0 };
  let quad: Flat[] = siteQuadOf(null);
  let on = false;
  let rect: Rect = { x: 0, y: 0, w: 0, h: 0 };

  const layer = document.createElement('div');
  layer.id = 'ps-handles';
  layer.hidden = true;
  const handles: Record<string, HTMLButtonElement> = {};
  for (const [kind, key] of [['pitch', 'handlePitch'], ['roll', 'handleRoll'], ['height', 'handleHeight'], ['turn', 'handleTurn']] as const) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = kind === 'turn' ? 'ps-frame-icon' : 'ps-frame-icon ps-pose';
    button.id = `ps-handle-${kind}`;
    button.dataset.handle = kind;
    button.append(icon(kind), labelOf(key));
    handles[kind] = button;
    layer.append(button);
  }
  const zoomBox = document.createElement('div');
  zoomBox.id = 'ps-zoom';
  const zoomButtons = document.createElement('div');
  zoomButtons.className = 'ps-zoom';
  const zoomIn = Object.assign(document.createElement('button'), { type: 'button', id: 'ps-zoom-in', textContent: '＋' });
  const zoomOut = Object.assign(document.createElement('button'), { type: 'button', id: 'ps-zoom-out', textContent: '−' });
  zoomButtons.append(zoomIn, zoomOut);
  const doneButton = buttonOf('handleDone', 'ps-handle-done');
  doneButton.id = 'ps-handle-done';
  const cancelButton = buttonOf('cancel', 'ps-handle-cancel');
  zoomBox.append(zoomButtons, doneButton, cancelButton);
  layer.append(zoomBox);
  o.root.append(layer);
  const labelZoom = () => {
    zoomIn.setAttribute('aria-label', word('zoomIn'));
    zoomOut.setAttribute('aria-label', word('zoomOut'));
    zoomIn.title = word('zoomIn');
    zoomOut.title = word('zoomOut');
  };
  labelZoom();

  const coarse = () => globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;

  // ---- the camera of the pose, in the world (the camera above the origin) ----

  const picture = () => o.size() ?? { width: 1, height: 1 };
  const worldCamera = () => {
    const { width, height } = picture();
    return { intr: intrinsicsFromFov(pose.fovDeg, width, height), extr: extrinsicsFromPose(pose, frame) };
  };
  const siteCamera = (): SolvedCamera => { const { width, height } = picture(); return eyeCameraOf(pose, frame, width, height); };

  /** A world floor point on screen over the picture [px], or behind. */
  function worldToScreen(world: Flat): Pt & { behind: boolean } {
    const { intr, extr } = worldCamera();
    const p = projectPoint(intr, extr, { x: world.x, y: 0, z: world.z });
    if (!p) return { x: 0, y: 0, behind: true };
    return { x: (p.u / intr.width) * rect.w, y: (p.v / intr.height) * rect.h, behind: false };
  }
  function worldOf(site: Flat, at: Frame = frame): Flat {
    const c = Math.cos(at.yaw);
    const s = Math.sin(at.yaw);
    return { x: at.origin.x + site.x * c - site.z * s, z: at.origin.z + site.x * s + site.z * c };
  }
  const toScreen = (site: Flat) => worldToScreen(worldOf(site));
  /** Where a place over the picture meets the floor (world), or null. */
  function floorAt(point: Pt): Flat | null {
    const { intr, extr } = worldCamera();
    if (!(rect.w > 0 && rect.h > 0)) return null;
    const hit = floorHit(rayThroughPixel(intr, extr, (point.x / rect.w) * intr.width, (point.y / rect.h) * intr.height), 0);
    return hit ? { x: hit.x, z: hit.z } : null;
  }
  function screenQuad(): Pt[] | null {
    const q = quad.map(toScreen);
    return q.some((p) => p.behind) ? null : q;
  }
  function visiblePart(): Pt[] {
    const inFront = inFrontPart(quad.map((c) => worldOf(c)), pose, ICON_MIN_DEPTH_M) as Flat[];
    let part: Pt[] = inFront.map((p) => worldToScreen(p));
    for (const side of [(p: Pt) => p.x, (p: Pt) => rect.w - p.x, (p: Pt) => p.y, (p: Pt) => rect.h - p.y]) {
      if (part.length) part = clipPolygon(part, side) as Pt[];
    }
    return part;
  }
  function overFrame(point: Pt): boolean {
    const floor = floorAt(point);
    if (floor) {
      const neighbours = [{ x: GRAB_SLOP_PX, y: 0 }, { x: 0, y: GRAB_SLOP_PX }].map((d) => floorAt({ x: point.x + d.x, y: point.y + d.y }));
      if (onFrameFloor(quad, frame, floor, floorSlopM(floor, neighbours))) return true;
    }
    return insideQuad(point, screenQuad(), GRAB_SLOP_PX);
  }

  // ---- the icons on the frame (PS.com placeHandles) ----

  /** Where the icons' edges were last found on screen: what the height drag follows. */
  let anchors: { top: Pt; right: Pt; bottom: Pt } | null = null;
  function placeHandles(): void {
    layer.hidden = !on;
    anchors = null;
    if (!on) return;
    Object.assign(layer.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
    layer.classList.toggle('ps-coarse', coarse());
    const box = { left: 0, top: 0, right: rect.w, bottom: rect.h };
    const put = (kind: string, point: Pt) => {
      const at = clampInto(point, box, ICON_MARGIN_PX);
      Object.assign(handles[kind].style, { left: `${at.x}px`, top: `${at.y}px` });
    };
    let q = screenQuad();
    let centre: Pt & { behind?: boolean } = toScreen(frameCenter(quad));
    if (!q || centre.behind) {
      const part = visiblePart();
      if (part.length) {
        q = part;
        if (centre.behind || !insideQuad(centre, part)) {
          const mean = frameCenter(part.map((p) => ({ x: p.x, z: p.y })));
          centre = { x: mean.x, y: mean.z };
        }
      }
    }
    if (!q) {
      const mid = { x: rect.w / 2, y: rect.h / 2 };
      put('turn', mid);
      put('pitch', { x: mid.x, y: mid.y - 60 });
      put('roll', { x: mid.x + 90, y: mid.y });
      put('height', { x: mid.x, y: mid.y + 60 });
      return;
    }
    const standOff = (kind: string, point: Pt) => {
      const el = handles[kind];
      const half = { w: (el.offsetWidth || 80) / 2, h: (el.offsetHeight || 30) / 2 };
      put(kind, pushOut(point, centre, ICON_GAP_PX, half));
    };
    const edges = iconEdges(q) as { top: Pt; right: Pt; bottom: Pt };
    anchors = edges;
    standOff('pitch', edges.top);
    standOff('roll', edges.right);
    standOff('height', edges.bottom);
    if (roomInside(q, centre) >= TURN_ROOM_PX) put('turn', centre);
    else standOff('turn', q.reduce((best, p) => (p.x < best.x ? p : best)));
  }

  function refresh(): void {
    if (!on) return;
    o.onCamera(siteCamera());
    placeHandles();
  }

  function zoom(steps: number): void {
    pose = zoomBy(pose, steps) as Pose;
    refresh();
  }

  // ---- presses: the frame slides, the icons set the camera ----

  const over = (event: PointerEvent): Pt => {
    const box = layer.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  let slide: { frame: Frame; from: Flat | null; pointerId: number } | null = null;
  let handle: { kind: string; pointerId: number; down: Pt; pose: Pose; frame: Frame; moved: boolean; grabAngle: number | null; near: { forwardM: number; y: number } | null } | null = null;

  layer.addEventListener('pointerdown', (event) => {
    if (!on || event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('#ps-zoom')) return;
    const iconEl = target.closest<HTMLElement>('.ps-frame-icon');
    event.preventDefault();
    try { (iconEl ?? layer).setPointerCapture(event.pointerId); } catch { /* not capturable */ }
    const point = over(event);
    if (iconEl) {
      const kind = iconEl.dataset.handle!;
      handle = { kind, pointerId: event.pointerId, down: point, pose, frame, moved: false, grabAngle: null, near: null };
      if (kind === 'height' && anchors) {
        const floor = floorAt(anchors.bottom);
        if (floor && -floor.z > 0) handle.near = { forwardM: -floor.z, y: anchors.bottom.y };
      }
      return;
    }
    // The frame is taken hold of anywhere on it; a press off it does nothing
    if (overFrame(point)) slide = { frame, from: floorAt(point), pointerId: event.pointerId };
  });

  layer.addEventListener('pointermove', (event) => {
    if (!on) return;
    const point = over(event);
    if (slide && event.pointerId === slide.pointerId) {
      const to = floorAt(point);
      if (!to) return;
      if (!slide.from) { slide = { ...slide, frame, from: to }; return; }
      frame = slideFrame(slide.frame, slide.from, to) as Frame;
      refresh();
      return;
    }
    if (!handle || event.pointerId !== handle.pointerId) {
      layer.classList.toggle('ps-off-frame', !overFrame(point));
      return;
    }
    const dy = point.y - handle.down.y;
    if (Math.hypot(point.x - handle.down.x, dy) > CLICK_SLOP_PX) handle.moved = true;
    if (!handle.moved) return;
    if (handle.kind === 'pitch') {
      const perPx = handle.pose.fovDeg / rect.h / PITCH_DEG_PER_PX;
      pose = pitchFromDrag(handle.pose, FOLLOW.pitch * dy * perPx) as Pose;
    } else if (handle.kind === 'roll') {
      pose = rollFromDrag(handle.pose, FOLLOW.roll * dy) as Pose;
    } else if (handle.kind === 'height') {
      pose = (handle.near ? heightToFollow(handle.pose, handle.near.forwardM, handle.near.y + dy, rect.h) : heightFromDrag(handle.pose, -dy)) as Pose;
    } else if (handle.kind === 'turn') {
      const centre = frameCenter(quad);
      const floor = floorAt(point);
      if (handle.grabAngle === null) {
        if (!floor) return;
        const c = worldOf(centre);
        handle.frame = frame;
        handle.grabAngle = Math.atan2(floor.z - c.z, floor.x - c.x);
      }
      frame = turnToward(handle.frame, centre, handle.grabAngle, floor) as Frame;
    }
    refresh();
  });

  const up = (event: PointerEvent) => {
    if (slide && event.pointerId === slide.pointerId) slide = null;
    if (!handle || event.pointerId !== handle.pointerId) return;
    const held = handle;
    handle = null;
    // A click on 回転 is a quarter turn, clockwise seen from above
    if (held.kind === 'turn' && !held.moved && event.type === 'pointerup') {
      frame = turnFrame(frame, frameCenter(quad), QUARTER) as Frame;
      refresh();
    }
  };
  layer.addEventListener('pointerup', up);
  layer.addEventListener('pointercancel', up);
  // The wheel zooms while lining up, as ＋／− do: away from you zooms in
  layer.addEventListener('wheel', (event) => {
    if (!on) return;
    event.preventDefault();
    zoom(-event.deltaY / WHEEL_STEP);
  }, { passive: false });
  zoomIn.addEventListener('click', () => zoom(1));
  zoomOut.addEventListener('click', () => zoom(-1));
  doneButton.addEventListener('click', () => {
    if (!on) return;
    const camera = siteCamera();
    stop();
    o.onDone(camera);
  });
  cancelButton.addEventListener('click', () => { if (on) { stop(); o.onCamera(null); } });
  document.addEventListener('keydown', (event) => {
    if (!on) return;
    if (event.key === '+' || event.key === '=') { zoom(1); event.preventDefault(); }
    else if (event.key === '-' || event.key === '_') { zoom(-1); event.preventDefault(); }
    else if (event.key === 'Escape') { stop(); o.onCamera(null); }
  });

  function stop(): void {
    on = false;
    slide = null;
    handle = null;
    placeHandles();
  }

  return {
    start(floorCorners) {
      const size = o.size();
      if (!size) return false;
      quad = siteQuadOf(floorCorners);
      ({ pose, frame } = startOf(quad, size.width, size.height));
      on = true;
      rect = o.rect();
      refresh();
      // Placed again once the icons have a size
      requestAnimationFrame(() => placeHandles());
      o.say(word(coarse() ? 'handlesHintTouch' : 'handlesHint'));
      return true;
    },
    cancel() { if (on) { stop(); o.onCamera(null); } },
    active: () => on,
    camera: () => (on ? siteCamera() : null),
    layout() {
      rect = o.rect();
      labelZoom();
      placeHandles();
    },
  };
}

