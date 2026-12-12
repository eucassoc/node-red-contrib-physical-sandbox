/**
 * What PS.com's video screen does with the floor besides clicking its corners (2026-12-12, the
 * owner's decision: the pane as PS.com's video screen, AR left out), on a picture background (a
 * still, a video, this computer's camera; not a town, not a 3D file):
 *
 * - 床を表示 (PS.com video.grid): the floor's frame — or with no floor, a patch of 1 m squares six
 *   across — drawn over the picture or not. The empty stage always has its grid (stage.ts).
 * - The line-up by eye with its icons and ＋／− (eye-lineup.ts), reached through 「ほかの方法」.
 * - The fixed points (fixed-ui.ts), after the floor's corners.
 *
 * Mounted by main.ts with a few lines: the bar's toggle, the layers over the stage, the bands.
 */
import * as THREE from 'three';
import { fitRect } from '../pscom/fit-rect.js';
import type { Api } from './comms-client.js';
import { PaneError } from './comms-client.js';
import { mountEyeLineUp, type Rect } from './eye-lineup.js';
import { mountFixedPoints, type Media } from './fixed-ui.js';
import type { PaneStage, SolvedCamera } from './stage.js';
import { buttonOf, say as word } from './words.js';

type Json = Record<string, any>;

/** The patch of squares (PS.com video-view.js GRID_CELLS, GRID_M): six 1 m squares across, with its edge. */
const GRID_CELLS = 3;
const GRID_M = 1;

/** The squares laid on the site's floor round its origin, drawn over the picture (PS.com buildGrid). */
export function makeFloorPatch(): any {
  const group = new THREE.Group();
  group.name = 'floor-patch';
  const y = 0.003;
  const reach = GRID_CELLS * GRID_M;
  const lines: number[] = [];
  for (let i = -GRID_CELLS; i <= GRID_CELLS; i += 1) {
    lines.push(i * GRID_M, y, -reach, i * GRID_M, y, reach);
    lines.push(-reach, y, i * GRID_M, reach, y, i * GRID_M);
  }
  const mesh = new THREE.LineSegments(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lines, 3)),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthTest: false }),
  );
  mesh.renderOrder = 3;
  const edge = new THREE.LineLoop(
    new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-reach, y, -reach, reach, y, -reach, reach, y, reach, -reach, y, reach], 3)),
    new THREE.LineBasicMaterial({ color: 0xff9a3c, depthTest: false }),
  );
  edge.renderOrder = 4;
  const fill = new THREE.Mesh(
    new THREE.PlaneGeometry(reach * 2, reach * 2).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xd8dce2, transparent: true, opacity: 0.25, depthWrite: false, side: THREE.DoubleSide }),
  );
  fill.position.y = y / 2;
  fill.renderOrder = 2;
  group.add(fill, mesh, edge);
  group.visible = false;
  return group;
}

/**
 * Whether the floor is drawn over a picture: asked for (床を表示), or while it is being lined up
 * by eye or checked with the fixed points (PS.com buildGrid: `done ? gridWanted : mode === 'eye' || solved`).
 * With a floor its frame is drawn, else the patch of squares; never without a camera to draw it by.
 */
export function floorDrawn(o: { picture: boolean; camera: boolean; hasFloor: boolean; wanted: boolean; lining: boolean }): { frame: boolean; patch: boolean } {
  const shown = o.picture && o.camera && (o.wanted || o.lining);
  return { frame: !o.picture || shown, patch: shown && !o.hasFloor };
}

/** The tools' looks, PS.com's (index.html #video-handles, app.css #video-anchors, #video-fixed-panel). */
const STYLE = `
#ps-handles { position: absolute; z-index: 2; touch-action: none; cursor: grab; }
#ps-handles.ps-off-frame { cursor: default; }
#ps-handles .ps-frame-icon { position: absolute; transform: translate(-50%, -50%); display: flex; align-items: center; gap: 4px;
  padding: 5px 9px 5px 6px; border-radius: 999px; border: 2px solid #fff; background: rgba(20,24,32,0.78); color: #fff; font: inherit;
  font-size: 13px; font-weight: 700; white-space: nowrap; touch-action: none; cursor: ns-resize; user-select: none; }
#ps-handles .ps-frame-icon svg { width: 18px; height: 18px; flex: none; }
#ps-handles #ps-handle-turn { cursor: grab; background: rgba(255,154,60,0.92); border-color: #fff; }
#ps-handles.ps-coarse .ps-frame-icon.ps-pose { display: none; }
#ps-zoom { position: absolute; right: 12px; bottom: 12px; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; cursor: default; }
#ps-zoom .ps-zoom { display: flex; flex-direction: column; border-radius: 10px; overflow: hidden; border: 1px solid #4a5160; background: rgba(20,24,32,0.85); }
#ps-zoom .ps-zoom button { width: 40px; height: 40px; border: 0; background: transparent; color: #fff; font-size: 22px; line-height: 1; cursor: pointer; }
#ps-zoom .ps-zoom button + button { border-top: 1px solid #4a5160; }
#ps-zoom .ps-handle-done, #ps-zoom .ps-handle-cancel { padding: 10px 18px; border-radius: 10px; border: 0; background: #4b9fea; color: #fff;
  font: inherit; font-weight: 700; cursor: pointer; }
#ps-zoom .ps-handle-cancel { padding: 6px 12px; background: rgba(20,24,32,0.85); border: 1px solid #4a5160; font-weight: 400; }
#ps-anchors { position: absolute; z-index: 2; pointer-events: none; }
#ps-anchors.ps-taking { pointer-events: auto; cursor: crosshair; }
#ps-anchors .ps-anchor-dot { position: absolute; width: 22px; height: 22px; margin: -11px 0 0 -11px; box-sizing: border-box;
  border-radius: 50%; border: 3px solid #9be7f2; background: rgba(42,143,163,0.55); color: #fff; font-size: 12px; font-weight: 700;
  line-height: 16px; text-align: center; user-select: none; text-shadow: 0 0 2px #000; }
#ps-anchors .ps-anchor-dot.corner { border-radius: 3px; border-color: #ffb454; background: rgba(214,118,20,0.6); }
#ps-anchors .ps-anchor-dot.raised { border-radius: 4px; }
#ps-anchors .ps-anchor-dot.floor { cursor: context-menu; }
#ps-anchors .ps-anchor-dot.movable { pointer-events: auto; cursor: grab; }
#ps-anchors .ps-anchor-dot.picked { box-shadow: 0 0 0 3px #fff, 0 0 8px 3px #9be7f2; }
#ps-fixed-panel { position: absolute; right: 8px; bottom: 8px; z-index: 3; max-width: min(96%, 420px); padding: 8px 10px;
  border-radius: 10px; background: rgba(20, 24, 32, 0.92); --ps-ink: #e8eaee; --ps-muted: #aab2c0; --ps-line: #4a5160;
  --ps-paper: #2b303b; --ps-accent: #4b9fea; color: var(--ps-ink); }
#ps-measure { max-width: min(92vw, 360px); }
`;

export interface FloorTools {
  /** The toggle for the bar (床を表示). */
  barItem: HTMLElement;
  /** The bands over the picture, first in #ps-bands. */
  bands: HTMLElement[];
  /** The scene as the hub sent it, with the camera the pane shows instead while lining up or following points. */
  sceneSeen(scene: Json): Json;
  /** The floor was decided on the picture by its corners (floor-ui.ts's answer and what it sent). */
  floorDecided(answer: Json, sent: Json): void;
  /** 床を決定 pressed again: what was being done with the floor stops. */
  floorStarted(): void;
  /** 「目で合わせる」: the line-up by eye. False when there is no picture to line up on. */
  byEye(): boolean;
  /** Whether the floor's tools hold the picture's clicks now. */
  busy(): boolean;
}

export function mountFloorTools(o: {
  stage: PaneStage;
  stageBox: HTMLElement;
  canvas: HTMLElement;
  api: Api;
  say: (text: string) => void;
  media: () => Media | null;
  /** The floor's corners again (floor-ui.ts's start). */
  startCorners: () => void;
}): FloorTools {
  let scene: Json | null = null;
  let wanted = false;
  document.head.append(Object.assign(document.createElement('style'), { textContent: STYLE }));

  const toggle = buttonOf('showFloor');
  toggle.id = 'ps-floor-shown';
  toggle.setAttribute('aria-pressed', 'false');
  toggle.hidden = true;
  toggle.addEventListener('click', () => { wanted = !wanted; refresh(); });

  const patch = makeFloorPatch();
  o.stage.scene.add(patch);

  const rect = (): Rect => {
    const m = o.media();
    return m ? fitRect(o.canvas.clientWidth, o.canvas.clientHeight, m.width, m.height) : { x: 0, y: 0, w: 0, h: 0 };
  };
  const send = (camera: SolvedCamera | null) => { o.stage.setCamera(camera ?? (scene?.camera as SolvedCamera | null) ?? null); refresh(); };

  const eye = mountEyeLineUp({
    root: o.stageBox,
    size: () => { const m = o.media(); return m ? { width: m.width, height: m.height } : null; },
    rect,
    onCamera: send,
    onDone: (camera) => {
      fixed.byEye();
      void o.api.post('scene/camera', { camera }).then(() => {
        o.say(word('howTo'));
      }).catch((e: unknown) => {
        send(null);
        o.say(e instanceof PaneError ? e.message : word('failed'));
      });
      // Shown as lined up until the hub's scene comes back with it
      o.stage.setCamera(camera);
      pending = camera;
      refresh();
    },
    say: o.say,
  });
  /** The camera sent by eye, shown until the scene carries it. */
  let pending: SolvedCamera | null = null;

  const fixed = mountFixedPoints({
    root: o.stageBox,
    api: o.api,
    say: o.say,
    media: o.media,
    rect,
    onCamera: send,
    onRedo: () => o.startCorners(),
  });

  function refresh(): void {
    const m = o.media();
    const picture = Boolean(m);
    const camera = Boolean(eye.camera() ?? fixed.camera() ?? scene?.camera);
    const hasFloor = Array.isArray(scene?.floor?.corners) && scene!.floor.corners.length === 4;
    const drawn = floorDrawn({ picture, camera, hasFloor, wanted, lining: eye.active() || fixed.busy() });
    o.stage.setFloorShown(drawn.frame);
    patch.visible = drawn.patch;
    toggle.hidden = !picture;
    toggle.disabled = !camera || eye.active();
    toggle.setAttribute('aria-pressed', String(wanted && camera));
    toggle.textContent = word('showFloor');
  }

  let lastMedia: unknown = null;
  const relayout = () => { eye.layout(); fixed.layout(); refresh(); };
  new ResizeObserver(relayout).observe(o.canvas);
  // The background changes under the tools (another picture, a town, a 3D file): the line-up stops
  setInterval(() => {
    const m = o.media();
    if (m?.element !== lastMedia) {
      lastMedia = m?.element ?? null;
      if (!m) { eye.cancel(); fixed.stop(); }
      if (m && scene) fixed.setScene(scene);
      relayout();
    }
  }, 200);

  return {
    barItem: toggle,
    bands: fixed.bands,
    sceneSeen(next) {
      scene = next;
      if (pending && JSON.stringify(next.camera) === JSON.stringify(pending)) pending = null;
      fixed.setScene(next);
      refresh();
      const local = eye.camera() ?? fixed.camera() ?? pending;
      return local ? { ...next, camera: local } : next;
    },
    floorDecided(answer, sent) {
      const m = o.media();
      const camera = answer?.camera as SolvedCamera | undefined;
      // On a 3D background the corners are points of the file: no picture to keep points on
      if (!m || !camera || !Array.isArray(sent?.pixels)) return;
      const corners = answer.floor?.corners;
      if (!Array.isArray(corners) || corners.length !== 4) return;
      fixed.begin({ camera, corners, edgesM: answer.edgesM ?? sent.edgesM, pixels: sent.pixels, residualPx: answer.residualPx, residualM: answer.residualM });
      refresh();
    },
    floorStarted() {
      eye.cancel();
      fixed.stop();
      refresh();
    },
    byEye() {
      fixed.stop();
      const corners = Array.isArray(scene?.floor?.corners) && scene!.floor.corners.length === 4 ? scene!.floor.corners : null;
      const started = eye.start(corners);
      refresh();
      return started;
    },
    busy: () => eye.active() || fixed.busy(),
  };

}
