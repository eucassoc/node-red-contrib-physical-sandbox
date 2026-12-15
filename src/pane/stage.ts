/**
 * The pane's stage: the scene's robots and items drawn over the background picture, moved by the
 * stream's state messages.
 *
 * Built from PS.com's record page stage (lp/assets/catalog/stage-replay.js): the whole site hangs
 * from one group turned ROS to three by robot-build.js's `rosToThree` (and the quarter turn of
 * PS.com's video stage, devices/view.js standOn, so ROS lands on the site frame), each device on a holder
 * placed in ROS (`rotation.order = 'ZYX'`), a robot lifted onto the floor along ROS +Z. Items are
 * boxes (`shape.sizeM`, `render.colorHex`), centred on their place as PS.com's devices/view.js draws them. A robot
 * is drawn by its `render` (2e and design §14, 2026-12-14): none or `{kind: 'product'}`, 色あり, in its product's
 * colours (each visual's texture, else its `colorHex` and `opacity` in the bundle, else the plain look); `{kind:
 * 'plain'}`, 色なし, all in the plain look with no texture; `{colorHex}`, 好きな色, all in that one opaque colour.
 *
 * Over a background the renderer is transparent and draws only into the picture's rectangle
 * (`fitRect`, `renderer.setViewport`); with a solved camera it looks through the real camera,
 * exactly as PS.com's video-view.js `applyCamera` does. Three's world is the site frame (y up), the
 * world the camera was solved in. Without a camera the orbit camera of orbit.js is used.
 *
 * The renderer, the robot builder and the clock are passed in for the tests.
 */
import * as THREE from 'three';
import * as defaultRobotBuild from '../pscom/robot-build.js';
import { floorHit, frustumOf, projectPoint, rayThroughPixel } from '../pscom/camera-model.js';
import { AIM_PATH, AIM_PATH_MIN_M, AIM_RING, CANNOT_RING, DRIVE_PATH, TARGET_RING, bandOnFloor, dashedRingOnFloor, type Faces, type Ray } from './hand-marks.js';
import { createLegMotion, motionOf, type LegMotion } from './leg-motion.js';
import { fitRect } from '../pscom/fit-rect.js';
import { DISTANCE_LIMITS, DRAG_LIFT, ELEVATION_LIMITS, WIDE_DISTANCE_LIMITS, defaultOrbit, dragKind, dragOrbit, focusOrbit, orbitEye, panOrbit, wheelFactor, zoomOrbit, orbitFromCamera, cameraFits } from '../pscom/orbit.js';
import { createGeoBackground } from '../pscom/geo-background.js';
import { applyState as storeState, newStore, parseTopic } from '../pscom/state.js';
import { sizeOf as sizeOfBundle } from '../pscom/collision.js';
import { DEFAULTS as DRIVE_DEFAULTS } from '../pscom/drive-defaults.js';
import { poseOf } from '../pscom/solids.js';
import type { Background3D, Background3DKind, MakeBackground3D } from './background-3d.js';
import { bare, isColour } from './compare-rules.js';

type Json = Record<string, any>;
type FetchLike = (url: string, init?: any) => Promise<any>;
type Xyz = [number, number, number];

/** What the pane knows of a scene (src/core/stream.ts Scene, as the hub sends it). */
export interface PaneScene {
  site: string;
  siteFrameId?: string | null;
  background?: { kind: 'still' | 'video' | 'splat' | 'usd'; name: string } | GeoPlace | { kind: 'camera' } | null;
  camera?: SolvedCamera | null;
  floor?: { corners: { x: number; y: number; z: number }[]; edgesM: [number, number] } | null;
  devices: Json[];
  names: Record<string, string>;
  streamNames?: Record<string, string>;
}

/** A public background's place (PS.com geo-frame.js anchor): the site's origin on the earth. */
export interface GeoPlace { kind: 'geo'; lat: number; lon: number; bearingDeg: number }

/** What the public background was drawn from (PS.com geo-lookup.js lookupBackground). */
export interface GeoFound {
  town: string | null;
  credits: { id: string; href: string }[];
  problem: null | 'no-town' | 'no-plateau' | 'lookup-failed';
}

export interface SolvedCamera {
  intr: { fx: number; fy: number; cx: number; cy: number; width: number; height: number; dist: number[] };
  extr: { R: number[]; t: number[] };
}

export interface ResolvedBundle { bundleUrl: string; meshUrl: (relative: string) => string }

export interface StageOptions {
  resolveBundle: (product: string) => Promise<ResolvedBundle>;
  robotBuild?: { buildRobot: (...args: any[]) => Promise<any>; rosToThree: () => any };
  renderer?: (canvas: any) => any;
  now?: () => number;
  fetchImpl?: FetchLike;
  /** A new 2D canvas for `frame()` (tests give a fake one). */
  makeCanvas?: () => any;
  /** An element laid exactly over the picture with it (the floor corners' marks). */
  overlay?: any;
  /** Whether a drag on the stage may turn the orbit camera now (not while corners are clicked). */
  canOrbit?: () => boolean;
  /** Where the Draco decoder's files are (a public background's buildings are Draco-compressed). */
  dracoPath?: string;
  /**
   * The shapes a robot can hit (solids.js): the public background's buildings and street furniture
   * by default; tests give their own. Null: none (no background shown).
   */
  solidSource?: () => { solidOf(size: unknown, pose: { at: any; forward: any }): string | null; watch?(points: any[]): void } | null;
  /**
   * A robot's state put it into a shape of `kind`, or out of every one (null), as of `at`: what the
   * pane tells the hub (POST scene/solid-hit), by the robot's outside name. Once per change.
   */
  onSolid?: (name: string, kind: string | null, at: number) => void;
  /** What makes a 3D background (a 3DGS, a USD) from its bytes: Spark and three's USD loader by default; tests give a fake. */
  make3D?: MakeBackground3D;
}

export interface FrameOptions { states?: { topic: string; payload: Json }[]; maxSide?: number }

/** One frame drawn: its size and its encodings. */
export interface FramePicture {
  width: number;
  height: number;
  encode(type: 'image/png' | 'image/jpeg', quality?: number): Promise<Blob>;
}

export interface PaneStage {
  setScene(scene: PaneScene): Promise<void>;
  applyState(message: { topic: string; payload: Json }): boolean;
  /** The robots whose setting stops on a hit (the hub's `collision.stops`): their drawing is held where it would go into a building. */
  setSolidStops(names: string[]): void;
  /** Forget every state: each device back at its pose, its joints at zero. */
  clearStates(): void;
  setCamera(camera: SolvedCamera | null): void;
  /** 床を表示 (PS.com video.grid): whether the floor's frame is drawn over a picture; on the empty stage it always is. */
  setFloorShown(shown: boolean): void;
  /** The picture under the 3D (an <img> or <video>) and its own size in pixels, or none. */
  setBackground(media: any, size: { width: number; height: number } | null): void;
  /**
   * A public background round the site's origin (PS.com geo-background.js: PLATEAU and GSI, fetched
   * by the browser straight from them), or none. Resolves with what it was drawn from, or null
   * when another place came meanwhile.
   */
  setGeo(place: GeoPlace | null): Promise<GeoFound | null>;
  /**
   * A 3D background (a 3DGS or a USD) from its file's bytes, or none (null). The grid, the picture
   * and a public background go; the orbit camera looks at it once it is there. Resolves true when
   * it is shown, false when another background came meanwhile; rejects when the file cannot be read.
   */
  setBackground3D(kind: Background3DKind | null, bytes?: Uint8Array, fileName?: string): Promise<boolean>;
  /** Give the 3DGS shown its collision mesh (.collision.glb); null when no 3DGS is shown. */
  setBackgroundCollision(bytes: Uint8Array): Promise<{ triangles: number } | 'not-glb' | 'mismatch' | null>;
  /** Where the 3D background stands on the site: its .frame.json matrix (file → site, column-major), or none (as the file is). */
  setBackgroundFrame(matrix: number[] | null): void;
  /**
   * The point of the 3D background under a point of the page, in the file's own coordinates (what
   * 「床を決定」 sends), or null: off it, or before it was drawn once (Spark finds points only then).
   */
  backgroundPointAt(clientX: number, clientY: number): { x: number; y: number; z: number } | null;
  /** Where the eye is, in the 3D background file's own coordinates, or null with none. */
  backgroundEye(): { x: number; y: number; z: number } | null;
  /**
   * The surface to put a robot on under a point of the page, on a USD background (2026-12-11):
   * `level` with where (ROS [x, y, z], z its height) and whether a footprint of `radiusM` fits; it
   * is drawn (orange, yellow when it does not fit). Not level (a wall, a side, nothing of it): drawn
   * nothing. Null when the background has no surfaces (a picture, a 3DGS, a town): the floor then.
   */
  surfaceAt(clientX: number, clientY: number, radiusM?: number | null): { level: boolean; xyz?: [number, number, number]; fits?: boolean } | null;
  /** Take the drawn surface away. */
  clearSurface(): void;
  /**
   * Settles when the public background shown now is drawn enough to stop saying it is loading
   * (PS.com geo-background.js `drawn`; 2026-12-08), at once when there is none.
   */
  whenGeoDrawn(): Promise<void>;
  fit(): void;
  /** Size and place everything again (the canvas changed size). */
  layout(): void;
  /**
   * The background and the 3D in one PNG, at the picture's own size, or smaller so that its
   * longest side is `maxSide`. With `states` (the latest of each device at a stream time) those
   * are drawn instead of what the stage shows: on the stage's own copy, put back right after the
   * drawing (in the same task, so nothing live comes in between and nothing else sees it). A video
   * background is drawn as it shows now. The 3D is drawn at the canvas's size and scaled to the
   * picture's: a narrow pane gives a blurrier robot.
   */
  frame(o?: FrameOptions): Promise<Blob>;
  /** The same drawing, kept to be encoded (as PNG, as JPEG at a quality) as often as needed. */
  picture(o?: FrameOptions): FramePicture;
  /** A point of the page as a pixel of the picture ({u, v} in its own pixels), or null off it. */
  pixelAt(clientX: number, clientY: number): { u: number; v: number } | null;
  /** A point of the page as a point on the floor, ROS [x, y] metres, or null when it misses it. */
  floorPointAt(clientX: number, clientY: number): [number, number] | null;
  /** A point on the floor (ROS [x, y] metres) as a point of the page, or null when it is not in view. */
  pagePointOf(xy: [number, number]): { x: number; y: number } | null;
  /**
   * The robots that hit (`hit`) and that were stopped before they would (`stopped`), by the
   * topics' outside names: each drawn red with a red ring on the ground at its feet, the others
   * as they were. Called with the same marks again it changes nothing.
   */
  setCollision(marks: CollisionMarks): void;
  /**
   * The robots on their way by hand (hub DRIVE_TOPIC), by outside name: an orange dotted ring
   * where each goes and the way it takes as a band, as PS.com's targetMarker and machine path
   * (ROS x, y on the site). Faces, drawn over everything: lines could not be seen (2026-12-09).
   */
  setDriveMarks(marks: Record<string, { target: [number, number]; path: [number, number][]; defaults?: boolean; cannot?: [number, number][] }>): void;
  /**
   * Bring the orbit camera to a robot, as close as its size asks (PS.com orbit.js focusOrbit;
   * 2026-12-08): on a town's background one is a few pixels. False when it is not drawn, or the
   * camera is a picture's solved one, which does not move.
   */
  focusOn(id: string): boolean;
  /**
   * A place pointed at for the picked robot (ROS x, y): a dotted ring there and a dotted way to it
   * from the robot's feet, as PS.com's aimRing and pathLine; null for none.
   */
  setAim(id: string | null, xy: [number, number] | null): void;
  /**
   * The device a point of the page is on, or null: the nearest whose cylinder (its spread on the
   * floor, its height) the eye's ray through that point meets, as PS.com's pickMover — a click
   * on a robot's body finds it, not only one at its feet.
   */
  robotAt(clientX: number, clientY: number): string | null;
  /** The picked robot (a device id): a solid orange ring at its feet, as PS.com's selection ring; null for none. */
  setPicked(id: string | null): void;
  /** The robot picked now (a device id), or null. */
  picked(): string | null;
  /**
   * A ghost (「比べる」): a robot drawn see-through in one colour at a pose (ROS), beside the scene's
   * devices and not one of them, under a key of the caller's. Its bundle is the stage's own when it
   * holds a robot of that product (a version apart is the same), else resolved and fetched as a
   * device's. Resolves with the bundle; rejects when the robot cannot be had. One asked for again
   * under its key takes the place of the one before.
   */
  addGhost(key: string, o: { product: string; pose: { xyz: Xyz; rpy: Xyz }; colour: string }): Promise<Json>;
  /** A ghost's colour (`#rrggbb`). */
  setGhostColour(key: string, colour: string): void;
  /** A ghost's joints by name; one it does not have is passed over. */
  setGhostJoints(key: string, joints: Record<string, number>): void;
  removeGhost(key: string): void;
  /** For tests: a ghost's joint value. */
  ghostJointOf(key: string, name: string): number | undefined;
  /** Hide one of the scene's devices (while its ghosts stand in its place), or none (null): the one hidden before is shown again. */
  setHidden(id: string | null): void;
  /** The robot under the pointer: an orange dashed ring at its feet, as PS.com's hover ring; null for none. */
  setHovered(id: string | null): void;
  /** A robot carried by hand: drawn see-through (45 %) at `xy` (ROS x, y); null puts it back where it was. */
  carry(id: string, xy: [number, number] | null, height?: number): void;
  /** How far a robot reaches out from where it stands, over the floor [m] (at least the pick radius); null when not known. */
  footprintOf(id: string): number | null;
  /** Whether a robot drives (the hub's rule, plugin/hand-drive.ts handSpecOf: by its bundle's locomotion); null while it is not drawn. */
  drives(id: string): boolean | null;
  /** Whether a robot's bundle has its product's colours (a visual's `colorHex` or texture), for 色あり; null while it is not drawn. */
  hasProductLook(id: string): boolean | null;
  /** The things of the scene that carry no size (a record written before psbx gave them one): not drawn, as on PS.com. */
  unsizedItems(): string[];
  /** Where a device is drawn now on the floor (ROS x, y): its latest state, else its pose. */
  whereIs(id: string): [number, number] | null;
  /** The way a device faces now [rad about ROS +Z]: its latest state's yaw, else its pose's. */
  headingOf(id: string): number | null;
  /** The devices that could not be drawn: { deviceId, product, error }. */
  missing(): { deviceId: string; product: string; error: string }[];
  /** For tests and the agent: where a device's holder is (ROS) and a joint's value. */
  placeOf(id: string): { position: Xyz; rpy: Xyz } | null;
  jointOf(id: string, name: string): number | undefined;
  readonly scene: any;
  readonly camera: any;
  dispose(): void;
}

/** The robots marked by a hit, by outside name. */
export interface CollisionMarks { hit: string[]; stopped: string[] }

type MarkKind = 'hit' | 'stopped';

/** The sky behind an empty stage and the grid's lines (PS.com catalog.css). */
const COLOURS = { sky: 0xe7eef7, gridMajor: 0x9aa8bb, grid: 0xc3cedc, floor: 0xff9a3c };
const ABOVE_GRID = 0.004;
/** What the hand does is orange, as on PS.com (COLOR_ROBOT): the picked and hovered rings, where a robot goes. */
const HAND_COLOUR = 0xff9a3c;
/** A corner a robot cannot take (PS.com app.js COLOR_BLOCKED). */
const BLOCKED_COLOUR = 0xff5a3c;
/** The least cylinder a pointer picks a thing by [m]: a small part is still found. */
const PICK_RADIUS_MIN = 0.12;
const PICK_HEIGHT_MIN = 0.1;
/** A robot that hit is bright red; one stopped before it would hit is a deeper red. */
const MARK_COLOURS: Record<MarkKind, number> = { hit: 0xff2d2d, stopped: 0xb3001b };
/** The ring's radius when the robot's size is not known yet. */
const MARK_RADIUS = 0.4;
const DEFAULT_BOX: Xyz = [0.2, 0.2, 0.2];
const DEFAULT_BOX_COLOUR = '#8a8a8a';
/** How far the eye may turn up or down round a 3D background whose up is not known yet [rad]. */
const FREE_ELEVATION = 1.45;
/** How see-through a ghost is: two of them over each other are both seen. */
const GHOST_OPACITY = 0.55;

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isXyz = (v: unknown): v is Xyz => Array.isArray(v) && v.length === 3 && v.every(isNumber);
const own = (table: Record<string, string> | undefined, key: string) => (table && Object.hasOwn(table, key) ? table[key] : undefined);
/** The site frame (y up) as ROS (record-upgrade.js siteToRos). */
const siteToRos = ({ x, y, z }: { x: number; y: number; z: number }): Xyz => [x, 0 - z, y];

const defaultRenderer = (canvas: any) => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  return renderer;
};
const defaultNow = () => globalThis.performance?.now?.() ?? Date.now();

/**
 * The default maker of a 3D background: Spark (a 3DGS) and three's USD loader are loaded only when
 * one is opened, so a pane that never opens one (and the tests) never loads them.
 */
const lazy3D: MakeBackground3D = (kind, args) => {
  const group = new THREE.Group();
  let inner: Background3D | null = null;
  let gone = false;
  const ready = (kind === 'splat'
    ? import('../pscom/bg3d/splat-background.js').then((m) => m.createSplatBackground(args))
    : import('../pscom/bg3d/usd-background.js').then((m) => m.createUsdBackground(args))
  ).then(async (made: Background3D) => {
    if (gone) { made.dispose(); return; }
    inner = made;
    group.add(made.group);
    await made.ready;
  });
  return {
    group,
    ready,
    pointAt: (raycaster) => inner?.pointAt(raycaster) ?? null,
    bounds: () => inner?.bounds() ?? null,
    // What the made background offers, handed on (a USD's shapes to hit, a 3DGS's once its mesh is there)
    get shapes() { return inner?.shapes; },
    get surfaceAt() {
      const surfaceAt = inner?.surfaceAt;
      return surfaceAt ? (raycaster: any, radiusM: number | null) => surfaceAt(raycaster, radiusM) : undefined;
    },
    standAgain: () => inner?.standAgain?.(),
    useCollision: (bytes) => (inner?.useCollision ? inner.useCollision(bytes) : Promise.reject(new Error('not-splat'))),
    dispose() { gone = true; inner?.dispose(); group.removeFromParent(); },
  };
};

interface Held {
  device: Json;
  /** What the drawing depends on: a change rebuilds it. */
  look: string;
  /** The pose last set from the scene, to see whether the scene moved it. */
  pose: string;
  holder: any;
  robot: any | null;
  isItem: boolean;
  /** The hit mark shown: the robot body it reddened, each mesh's own material, the ring. */
  mark: { kind: MarkKind; robot: any | null; materials: Map<any, any>; ring: any } | null;
  /** Its legs or wheels, drawn moving while its states move it (leg-motion.ts); null when nothing steps or rolls. */
  legs: LegMotion | null;
  /** The cylinder a pointer picks it by: its spread on the floor and its height [m] (PS.com boundsOf). */
  size: { radius: number; height: number } | null;
  /**
   * How the robot body is drawn now (`skinOf`), the materials made for it (this robot's alone, let go
   * when the look changes or the robot goes) and each mesh's own material as built; null: as built.
   */
  skin: { key: Skin; made: any[]; own: Map<any, any> } | null;
}

/** How a robot body is drawn: 色あり (`'product'`), 色なし (`'plain'`) or 好きな色 (a `#rrggbb`). */
type Skin = 'product' | 'plain' | string;

/** The plain look, as robot-build.js draws a visual with no texture. */
const PLAIN_LOOK = { color: 0xc6cad0, metalness: 0.15, roughness: 0.62 };

const isOpacity = (v: unknown): v is number => isNumber(v) && v >= 0 && v < 1;

/** Whether a bundle has colours of its product (design §14): a visual with a `colorHex` or a texture. */
export function hasProductColours(bundle: unknown): boolean {
  const links = (bundle as Json)?.links;
  if (!isObject(links)) return false;
  return Object.values(links).some((link: any) => Array.isArray(link?.visuals)
    && link.visuals.some((v: any) => isColour(v?.colorHex) || (typeof v?.texture === 'string' && v.texture !== '')));
}

/**
 * Each mesh of a built robot and the bundle visual it was made from. robot-build.js hangs a link's
 * meshes on it in the bundle's order and leaves out one it could not load: when a link has fewer
 * meshes than visuals, a visual is matched only by a mesh standing at its origin.
 */
function visualsOf(robot: any): Map<any, Json> {
  const found = new Map<any, Json>();
  for (const [name, link] of Object.entries((robot?.data?.links ?? {}) as Record<string, any>)) {
    const group = robot.linkGroups?.get(name);
    const visuals = Array.isArray(link?.visuals) ? link.visuals : [];
    if (!group || visuals.length === 0) continue;
    const meshes = group.children.filter((c: any) => c.isMesh);
    const short = meshes.length < visuals.length;
    let i = 0;
    for (const visual of visuals) {
      const mesh = meshes[i];
      if (!mesh) break;
      const xyz = isXyz(visual?.origin?.xyz) ? visual.origin.xyz : [0, 0, 0];
      if (short && mesh.position.distanceTo(new THREE.Vector3(xyz[0], xyz[1], xyz[2])) > 1e-6) continue;
      found.set(mesh, visual);
      i += 1;
    }
  }
  return found;
}

export function createPaneStage(canvas: any, opts: StageOptions): PaneStage {
  const build = opts.robotBuild ?? (defaultRobotBuild as unknown as NonNullable<StageOptions['robotBuild']>);
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  const now = opts.now ?? defaultNow;
  const canOrbit = opts.canOrbit ?? (() => true);

  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb7c2d0, 2.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(3, 6, 4);
  scene.add(sun);
  const grid = new THREE.GridHelper(20, 20, COLOURS.gridMajor, COLOURS.grid);
  scene.add(grid);

  // The site in ROS, hung in three's world, which is the site frame the camera was solved in:
  // rosToThree, then the quarter turn about +y that PS.com's devices/view.js standOn adds so ROS
  // +X runs along the site's +x (corner 1→2). Together a ROS point (x, y, z) lands on the site's
  // (x, z, −y), record-upgrade.js rosToSite
  const site = new THREE.Group();
  site.name = 'site';
  site.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2).multiply(build.rosToThree());
  scene.add(site);
  let floorLine: any = null;

  const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 600);
  const renderer = (opts.renderer ?? defaultRenderer)(canvas);
  renderer.setPixelRatio?.(Math.min(globalThis.devicePixelRatio ?? 1, 2));

  let current: PaneScene = { site: 'local', devices: [], names: {} };
  const held = new Map<string, Held>();
  /** The things of the last scene with no size, not drawn (unsizedItems). */
  const unsized: string[] = [];
  const store = newStore();
  const missingList: { deviceId: string; product: string; error: string }[] = [];
  /** A build finished after its device was removed or changed is thrown away. */
  let generation = 0;
  const builds = new Map<string, number>();

  let solved: SolvedCamera | null = null;
  let media: any = null;
  let mediaSize: { width: number; height: number } | null = null;
  let rect = { x: 0, y: 0, w: 1, h: 1 };
  let orbit = defaultOrbit();
  /** The public background shown, if any (geo-background.js). */
  let geo: { place: GeoPlace; made: any } | null = null;
  /** The 3D background shown, if any: its content under a holder carrying the file → site matrix. */
  let bg3d: { kind: Background3DKind; made: Background3D; holder: any; ready: boolean; drawn: boolean; framed: boolean } | null = null;
  const make3D: MakeBackground3D = opts.make3D ?? lazy3D;
  const limits = (): { min: number; max: number } => (geo || bg3d ? WIDE_DISTANCE_LIMITS : DISTANCE_LIMITS);

  // ---- the scene ----

  function lookOf(device: Json): string {
    // A robot's colours are put over the robot as it is built (skin): another look does not build it again
    let render = device.render ?? null;
    if (device.type !== 'item' && isObject(render)) {
      const { colorHex: _colour, ...rest } = render;
      if (rest.kind === 'plain' || rest.kind === 'product') delete rest.kind;
      render = Object.keys(rest).length ? rest : null;
    }
    return JSON.stringify([device.product ?? null, device.type ?? null, device.shape ?? null, render]);
  }

  /** How a robot is drawn, by its `render`: a colour, 色なし (`kind: 'plain'`), else 色あり. */
  function skinOf(h: Held): Skin {
    const render = h.device.render;
    if (isColour(render?.colorHex)) return render.colorHex.toLowerCase();
    return render?.kind === 'plain' ? 'plain' : 'product';
  }

  /** Each mesh of the robot body back on its own material; the materials made for its look let go. */
  function unskin(h: Held): void {
    if (!h.skin) return;
    for (const [mesh, material] of h.skin.own) mesh.material = material;
    for (const material of h.skin.made) material.dispose();
    h.skin = null;
  }

  /**
   * The materials of a look, mesh by mesh, and those made for it. Made ones are this robot's alone, never
   * one of the robot's own (which meshes share, and which hold its textures); 色あり keeps the own
   * material of a visual with no colour of its own (its texture, or the plain look).
   */
  function materialsOf(h: Held, key: Skin, own: Map<any, any>): { of: Map<any, any>; made: any[] } {
    const of = new Map<any, any>();
    const made: any[] = [];
    if (key !== 'product') {
      const material = key === 'plain' ? new THREE.MeshStandardMaterial(PLAIN_LOOK) : new THREE.MeshStandardMaterial({ color: key, metalness: 0.1, roughness: 0.6 });
      made.push(material);
      for (const mesh of own.keys()) of.set(mesh, material);
      return { of, made };
    }
    const visuals = visualsOf(h.robot);
    const byColour = new Map<string, any>();
    for (const [mesh, material] of own) {
      const visual = visuals.get(mesh);
      // A texture wins over a colour on the same part, as PS.com's robot-build.js draws it
      if (!isColour(visual?.colorHex) || (typeof visual?.texture === 'string' && visual.texture !== '')) { of.set(mesh, material); continue; }
      const opacity = isOpacity(visual.opacity) ? visual.opacity : 1;
      const name = `${visual.colorHex.toLowerCase()} ${opacity}`;
      let coloured = byColour.get(name);
      if (!coloured) {
        coloured = new THREE.MeshStandardMaterial({
          color: visual.colorHex.toLowerCase(), metalness: PLAIN_LOOK.metalness, roughness: PLAIN_LOOK.roughness,
          ...(opacity < 1 ? { transparent: true, opacity, depthWrite: false } : {}),
        });
        byColour.set(name, coloured);
        made.push(coloured);
      }
      of.set(mesh, coloured);
    }
    return { of, made };
  }

  /**
   * The robot drawn as its device says (skinOf). Another colour is changed in the one material in place.
   * Under a hit's red the look is changed under the mark (it comes back when the mark goes); a carried
   * robot is given its look when it is put down.
   */
  function paint(h: Held): void {
    if (!h.robot || carried.has(h.device.id)) return;
    const key = skinOf(h);
    if (h.skin?.key === key) return;
    if (h.skin && isColour(h.skin.key) && isColour(key)) {
      h.skin.made[0].color.set(key);
      h.skin.key = key;
      return;
    }
    const mark = h.mark;
    // The materials under the mark are the ones changed
    if (mark) for (const [mesh, material] of mark.materials) mesh.material = material;
    unskin(h);
    const own = new Map<any, any>();
    h.robot.rosRoot.traverse((node: any) => { if (node.isMesh && node.material) own.set(node, node.material); });
    const { of, made } = materialsOf(h, key, own);
    for (const [mesh, material] of of) {
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(() => material) : material;
    }
    h.skin = { key, made, own };
    if (mark) {
      for (const mesh of mark.materials.keys()) {
        mark.materials.set(mesh, mesh.material);
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(() => markMaterials[mark.kind]) : markMaterials[mark.kind];
      }
    }
  }

  function setPose(h: Held): void {
    const xyz = isXyz(h.device.pose?.xyz) ? h.device.pose.xyz : [0, 0, 0];
    const rpy = isXyz(h.device.pose?.rpy) ? h.device.pose.rpy : [0, 0, 0];
    h.holder.position.set(xyz[0], xyz[1], xyz[2]);
    h.holder.rotation.set(rpy[0], rpy[1], rpy[2], 'ZYX');
  }

  function zeroJoints(h: Held): void {
    h.robot?.resetJoints();
    // Standing as PS.com stands it (gait.js applyStance), not with every joint at zero
    if (h.robot) h.legs?.stand(h.robot, store.get(h.device.id)?.joints);
  }

  /** The size a pointer picks a holder by, measured facing ROS +X so that turning does not widen it. */
  function measure(h: Held): void {
    const yaw = h.holder.rotation.z;
    h.holder.rotation.z = 0;
    h.holder.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(h.robot?.rosRoot ?? h.holder);
    h.holder.rotation.z = yaw;
    h.holder.updateWorldMatrix(true, true);
    if (box.isEmpty()) { h.size = null; return; }
    const size = box.getSize(new THREE.Vector3());
    // three's world is y up: the floor's spread is x and z
    h.size = { radius: Math.max(PICK_RADIUS_MIN, Math.max(size.x, size.z) / 2), height: Math.max(PICK_HEIGHT_MIN, size.y) };
  }

  /** The latest state held for a device, applied to its holder and robot. */
  function showState(h: Held): void {
    const state = store.get(h.device.id);
    if (!state) return;
    if (h.isItem) {
      if (isXyz(state.xyz)) h.holder.position.set(state.xyz[0], state.xyz[1], state.xyz[2]);
      mount(h, state.parent);
      return;
    }
    if (isXyz(state.position)) h.holder.position.set(state.position[0], state.position[1], state.position[2]);
    if (isNumber(state.yaw)) h.holder.rotation.set(h.holder.rotation.x, h.holder.rotation.y, state.yaw, 'ZYX');
    if (h.robot) {
      for (const [name, value] of Object.entries(state.joints ?? {})) {
        if (isNumber(value) && h.robot.jointNodes.has(name)) h.robot.setJoint(name, value);
      }
    }
  }

  /** Hang a holder on its parent device when that one is drawn, else on the site. */
  function mount(h: Held, parentId: unknown): void {
    const parent = typeof parentId === 'string' && parentId !== 'site' && parentId !== h.device.id ? held.get(deviceIdOf(parentId) ?? parentId) : undefined;
    let to = parent ? parent.holder : site;
    // Never under itself (two devices naming each other as parent)
    for (let up = to; up; up = up.parent) if (up === h.holder) { to = site; break; }
    if (h.holder.parent !== to) to.add(h.holder);
  }

  function disposeObject(object: any): void {
    object.traverse?.((node: any) => {
      node.geometry?.dispose?.();
      for (const material of [node.material].flat()) {
        material?.map?.dispose?.();
        material?.dispose?.();
      }
    });
  }

  function drop(id: string): void {
    const h = held.get(id);
    if (!h) return;
    unmark(h);
    // Its own materials back on it, so that they are let go with it
    unskin(h);
    h.holder.parent?.remove(h.holder);
    disposeObject(h.holder);
    held.delete(id);
    builds.delete(id);
    store.delete(id);
  }

  function boxOf(device: Json): any {
    const size = isXyz(device.shape?.sizeM) && device.shape.sizeM.every((n: number) => n > 0) ? device.shape.sizeM : DEFAULT_BOX;
    const colour = typeof device.render?.colorHex === 'string' && /^#[0-9a-f]{6}$/i.test(device.render.colorHex) ? device.render.colorHex : DEFAULT_BOX_COLOUR;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(size[0], size[1], size[2]),
      new THREE.MeshStandardMaterial({ color: Number.parseInt(colour.slice(1), 16) }),
    );
    mesh.name = 'box';
    return mesh;
  }

  async function buildInto(h: Held, product: string): Promise<void> {
    const mine = ++generation;
    builds.set(h.device.id, mine);
    try {
      const { bundleUrl, meshUrl } = await opts.resolveBundle(product);
      const response = await fetchImpl(bundleUrl);
      if (!response.ok) throw new Error(`${bundleUrl}: ${response.status}`);
      const robot = await build.buildRobot(await response.json(), { meshUrlOf: meshUrl, fetchImpl, label: product });
      if (builds.get(h.device.id) !== mine) { disposeObject(robot.object); return; }
      // The builder lifts its object onto the floor in three's y; here the lift is ROS +Z
      const lift = new THREE.Group();
      lift.name = 'lift';
      lift.position.z = robot.object.position.y;
      lift.add(robot.rosRoot);
      h.holder.add(lift);
      h.robot = robot;
      h.legs = (() => { const motion = motionOf(product, robot.data); return motion ? createLegMotion(motion) : null; })();
      h.legs?.stand(robot, store.get(h.device.id)?.joints);
      measure(h);
      showState(h);
      paint(h);
      showMark(h);
    } catch (error) {
      if (builds.get(h.device.id) !== mine) return;
      missingList.push({ deviceId: h.device.id, product, error: String((error as Error)?.message ?? error) });
    }
  }

  function drawFloor(floor: PaneScene['floor']): void {
    if (floorLine) { site.remove(floorLine); disposeObject(floorLine); floorLine = null; }
    if (!floor || !Array.isArray(floor.corners) || floor.corners.length !== 4) return;
    const points = floor.corners.map(siteToRos).map(([x, y, z]) => new THREE.Vector3(x, y, z + ABOVE_GRID));
    floorLine = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: COLOURS.floor }));
    floorLine.name = 'floor';
    site.add(floorLine);
    showFloorLine();
  }

  /** Over a picture the floor's frame is drawn only when it is asked to be (床を表示); elsewhere always. */
  let floorShown = true;
  function showFloorLine(): void {
    if (floorLine) floorLine.visible = !media || floorShown;
  }
  function setFloorShown(shown: boolean): void {
    floorShown = Boolean(shown);
    showFloorLine();
  }

  function deviceIdOf(outside: string): string | undefined {
    return own(current.names, outside) ?? own(current.streamNames, outside);
  }

  async function setScene(next: PaneScene): Promise<void> {
    current = {
      site: next?.site || 'local',
      siteFrameId: next?.siteFrameId ?? null,
      background: next?.background ?? null,
      camera: next?.camera ?? null,
      floor: next?.floor ?? null,
      devices: Array.isArray(next?.devices) ? next.devices.filter((d) => d && typeof d.id === 'string') : [],
      names: next?.names ?? {},
      ...(next?.streamNames ? { streamNames: next.streamNames } : {}),
    };
    const ids = new Set(current.devices.map((d) => d.id));
    for (const id of [...held.keys()]) {
      const h = held.get(id)!;
      const device = current.devices.find((d) => d.id === id);
      if (!ids.has(id) || !device || lookOf(device) !== h.look) drop(id);
    }
    for (let i = missingList.length - 1; i >= 0; i -= 1) if (!held.has(missingList[i].deviceId)) missingList.splice(i, 1);

    const waits: Promise<void>[] = [];
    unsized.length = 0;
    for (const device of current.devices) {
      // A thing with no size is not drawn: no size is made up (PS.com's equipment-rules.js unsizedItemsOf)
      if (device.type === 'item' && !(isXyz(device.shape?.sizeM) && device.shape.sizeM.every((n: number) => n > 0))) {
        unsized.push(device.id);
        if (held.has(device.id)) drop(device.id);
        continue;
      }
      let h = held.get(device.id);
      if (!h) {
        const holder = new THREE.Group();
        holder.name = `device:${device.id}`;
        holder.rotation.order = 'ZYX';
        const isItem = device.type === 'item';
        holder.visible = device.id !== hiddenId;
        h = { device, look: lookOf(device), pose: '', holder, robot: null, isItem, mark: null, legs: null, size: null, skin: null };
        held.set(device.id, h);
        if (isItem) { holder.add(boxOf(device)); site.add(holder); measure(h); }
        else if (typeof device.product === 'string' && device.product) waits.push(buildInto(h, device.product));
      }
      h.device = device;
      paint(h);
      const pose = JSON.stringify(device.pose ?? null);
      if (pose !== h.pose) {
        h.pose = pose;
        setPose(h);
      }
    }
    // Mounted on another device that is drawn, else on the site; then the latest states again
    for (const h of held.values()) {
      mount(h, h.isItem ? store.get(h.device.id)?.parent ?? h.device.parent : h.device.parent);
      showState(h);
    }
    drawFloor(current.floor);
    // The outside names may have changed: the marks follow them
    for (const h of held.values()) showMark(h);
    setCamera(current.camera ?? null);
    await Promise.all(waits);
  }

  // ---- the shapes of the background (stage 2 of the collision checks, 2026-12-09) ----

  /** The robots whose setting stops on a hit (the hub's status `collision.stops`), by outside name. */
  let solidStops = new Set<string>();
  /** The shape each robot was last found in, by outside name (one that is in none is not in here). */
  const inSolid = new Map<string, string>();
  /** A USD background's meshes, or a 3DGS's collision mesh, as shapes (2026-12-11): told as `object`. */
  const usdShapes = () => {
    const shapes = bg3d?.ready ? bg3d.made.shapes : undefined;
    return shapes ? { solidOf: (size: unknown, pose: { at: any; forward: any }) => (shapes.solidOf(size, pose) ? 'object' : null) } : null;
  };
  const solidSource = opts.solidSource ?? (() => geo?.made ?? usdShapes());
  const solidPoint = new THREE.Vector3();
  const toWorld = ([x, y, z]: number[]) => site.localToWorld(solidPoint.set(x, y, z)).clone();

  /**
   * Where a robot's state would put it, against the shapes (a building, street furniture): a change
   * is told (onSolid). Only a robot standing on the site itself (one riding another follows it).
   * True when the state is not to be drawn: it goes into a shape and the robot's setting stops it
   * (the hub then holds its next states), so it stays where it was, before the wall.
   */
  /** When the shapes were last asked to stay loaded round the robots [ms] (watchRobots). */
  let watchedAt = -Infinity;
  /**
   * Keep the buildings round the robots loaded whatever the camera looks at (geo-background.js's
   * unseen camera, `watch`): at most twice a second, from where the robots on the site stand.
   */
  function watchRobots(shapes: { watch?(points: any[]): void }): void {
    if (!shapes.watch || now() - watchedAt < 500) return;
    watchedAt = now();
    site.updateMatrixWorld(true);
    const points: any[] = [];
    for (const other of held.values()) {
      if (other.isItem || other.holder.parent !== site) continue;
      points.push(other.holder.getWorldPosition(new THREE.Vector3()));
    }
    shapes.watch(points);
  }

  function solidHold(name: string, h: Held, payload: Json): boolean {
    const shapes = solidSource();
    if (!shapes || h.isItem || h.holder.parent !== site) return false;
    watchRobots(shapes);
    const was = store.get(h.device.id);
    const position = isXyz(payload.position) ? payload.position : isXyz(was?.position) ? was.position : null;
    if (!position) return false;
    const yaw = isNumber(payload.yaw) ? payload.yaw : isNumber(was?.yaw) ? was.yaw : 0;
    site.updateMatrixWorld(true);
    const kind = shapes.solidOf(sizeOfBundle(h.robot?.data), poseOf({ position, yaw }, toWorld));
    if ((inSolid.get(name) ?? null) !== kind) {
      if (kind) inSolid.set(name, kind); else inSolid.delete(name);
      opts.onSolid?.(name, kind, isNumber(payload.at) ? payload.at : now());
    }
    return Boolean(kind) && solidStops.has(name);
  }

  function setSolidStops(names: string[]): void {
    solidStops = new Set(names);
  }

  function applyState(message: { topic: string; payload: Json }): boolean {
    const topic = parseTopic(message?.topic);
    if (!topic || topic.kind !== 'state' || topic.site !== current.site) return false;
    const id = deviceIdOf(topic.id);
    const h = id === undefined ? undefined : held.get(id);
    if (!h || !message.payload || typeof message.payload !== 'object') return false;
    if (solidHold(topic.id, h, message.payload)) return false;
    if (!storeState(store, { id: h.device.id, type: h.isItem ? 'item' : 'mover' }, message.payload)) return false;
    showState(h);
    // Its legs or wheels follow where the states put it (not where a hand carries it or the scene puts it)
    if (!h.isItem) h.legs?.seen([h.holder.position.x, h.holder.position.y], h.holder.rotation.z, now() / 1000);
    return true;
  }

  function clearStates(): void {
    store.clear();
    showHeld();
  }

  // ---- the hit marks ----

  /** The outside names marked now (a robot built later, or a name given later, gets its mark then). */
  let marked: Map<string, MarkKind> = new Map();
  /** One red per kind, shared by every marked mesh; never one of the robots' own materials. */
  const markMaterials: Record<MarkKind, any> = {
    hit: new THREE.MeshStandardMaterial({ color: MARK_COLOURS.hit, emissive: 0x5a0000, metalness: 0.1, roughness: 0.6 }),
    stopped: new THREE.MeshStandardMaterial({ color: MARK_COLOURS.stopped, emissive: 0x3a0000, metalness: 0.1, roughness: 0.6 }),
  };

  function kindOf(h: Held): MarkKind | null {
    if (h.isItem) return null;
    let kind: MarkKind | null = null;
    for (const [name, k] of marked) {
      if (deviceIdOf(name) !== h.device.id) continue;
      if (k === 'stopped') return k;
      kind = k;
    }
    return kind;
  }

  /** Each mesh of the robot body back on its own material, the ring taken away. */
  function unmark(h: Held): void {
    const mark = h.mark;
    if (!mark) return;
    for (const [mesh, material] of mark.materials) mesh.material = material;
    mark.ring.parent?.remove(mark.ring);
    mark.ring.geometry.dispose();
    mark.ring.material.dispose();
    h.mark = null;
  }

  /** The ring's radius: half the robot's widest spread on the ground. */
  function radiusOf(h: Held): number {
    if (!h.robot?.rosRoot) return MARK_RADIUS;
    h.robot.rosRoot.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(h.robot.rosRoot);
    if (box.isEmpty()) return MARK_RADIUS;
    const size = box.getSize(new THREE.Vector3());
    // three's world is y up: the ground's spread is x and z
    return Math.max(0.15, Math.hypot(size.x, size.z) / 2 + 0.05);
  }

  /** The device's mark as `marked` says, made again only when it changed (or the robot was built since). */
  function showMark(h: Held): void {
    const kind = kindOf(h);
    if (h.mark?.kind === kind && h.mark.robot === h.robot) return;
    if (!kind && !h.mark) return;
    unmark(h);
    if (!kind) return;
    const materials = new Map<any, any>();
    h.robot?.rosRoot?.traverse((node: any) => {
      if (!node.isMesh || !node.material) return;
      materials.set(node, node.material);
      node.material = Array.isArray(node.material) ? node.material.map(() => markMaterials[kind]) : markMaterials[kind];
    });
    const radius = radiusOf(h);
    // In the holder (ROS, z up): the ring lies on the floor round its feet
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(radius * 0.82, radius, 48),
      new THREE.MeshBasicMaterial({ color: MARK_COLOURS[kind], side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    ring.name = 'collision-mark';
    ring.position.z = ABOVE_GRID * 2;
    ring.renderOrder = 1;
    h.holder.add(ring);
    h.mark = { kind, robot: h.robot, materials, ring };
  }

  // ---- what the hand does: the picked and hovered rings, a carried robot, the drives under way ----

  /** PS.com placing-rules.js: the ring is 0.3 m, smaller round a small robot (selectionRingScale, ringIsThin). */
  const RING_M = 0.3;
  function ringScaleOf(h: Held): { scale: number; thin: boolean } {
    const r = radiusOf(h);
    return { scale: Math.min(1, (r * 1.25) / RING_M), thin: r < RING_M };
  }
  /**
   * A mark of the hand as faces (hand-marks.ts): drawn over everything (PS.com's marks have
   * depthTest off), or a public background's ground, a few centimetres up, hides it.
   */
  function handMesh(faces: Faces, name: string): any {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(faces.positions, 3));
    geometry.setIndex(faces.indices);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: HAND_COLOUR, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }));
    mesh.name = name;
    mesh.renderOrder = 6;
    return mesh;
  }
  function dropNamed(parent: any, name: string): void {
    for (const child of [...parent.children]) {
      if (child.name !== name) continue;
      parent.remove(child);
      child.geometry?.dispose?.();
      child.material?.dispose?.();
    }
  }
  let pickedId: string | null = null;
  let hoveredId: string | null = null;
  function showRings(): void {
    for (const h of held.values()) {
      dropNamed(h.holder, 'picked-ring');
      dropNamed(h.holder, 'hover-ring');
      const { scale, thin } = ringScaleOf(h);
      if (h.device.id === pickedId) {
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(RING_M, thin ? RING_M * 1.06 : RING_M * 1.27, 48),
          new THREE.MeshBasicMaterial({ color: HAND_COLOUR, side: THREE.DoubleSide, transparent: true, depthTest: false, depthWrite: false }),
        );
        ring.name = 'picked-ring';
        ring.scale.setScalar(scale);
        ring.position.z = ABOVE_GRID * 3;
        ring.renderOrder = 6;
        h.holder.add(ring);
      } else if (h.device.id === hoveredId) {
        // PS.com's hoverRing: built at radius 1 and scaled, a line's width round a small robot (hoverLine)
        const ring = handMesh(dashedRingOnFloor(thin ? { width: 0.03, dashes: 24 } : { width: 0.12, dashes: 16 }), 'hover-ring');
        ring.scale.setScalar(RING_M * 1.13 * scale);
        ring.position.z = ABOVE_GRID * 3;
        h.holder.add(ring);
      }
    }
  }
  function setPicked(id: string | null): void { if (id !== pickedId) { pickedId = id; showRings(); } }

  // ---- ghosts: robots drawn see-through beside the scene's, and the device hidden under them (「比べる」) ----

  const ghosts = new Map<string, { holder: any; robot: any; material: any }>();
  /** A ghost whose build finished after it was taken away or asked for again is thrown away. */
  const ghostBuilds = new Map<string, number>();
  let hiddenId: string | null = null;

  function removeGhost(key: string): void {
    ghostBuilds.delete(key);
    const ghost = ghosts.get(key);
    if (!ghost) return;
    ghost.holder.parent?.remove(ghost.holder);
    disposeObject(ghost.holder);
    ghost.material.dispose();
    ghosts.delete(key);
  }

  async function addGhost(key: string, o: { product: string; pose: { xyz: Xyz; rpy: Xyz }; colour: string }): Promise<Json> {
    removeGhost(key);
    const mine = ++generation;
    ghostBuilds.set(key, mine);
    // The stage's own robot of that product, if it holds one: its bundle, and its files for the meshes
    const own = [...held.values()].find((h) => h.robot && bare(h.device.product) === bare(o.product));
    const product = own ? String(own.device.product) : o.product;
    const { bundleUrl, meshUrl } = await opts.resolveBundle(product);
    let bundle: Json | undefined = own?.robot.data;
    if (!bundle) {
      const response = await fetchImpl(bundleUrl);
      if (!response.ok) throw new Error(`${bundleUrl}: ${response.status}`);
      bundle = (await response.json()) as Json;
    }
    const robot = await build.buildRobot(bundle, { meshUrlOf: meshUrl, fetchImpl, label: product });
    if (ghostBuilds.get(key) !== mine) { disposeObject(robot.object); return bundle; }
    // Every mesh in the one see-through colour; its own materials are let go (a ghost never shows them)
    const material = new THREE.MeshStandardMaterial({ color: isColour(o.colour) ? o.colour : '#888888', transparent: true, opacity: GHOST_OPACITY, depthWrite: false, metalness: 0.1, roughness: 0.6 });
    robot.rosRoot.traverse((node: any) => {
      if (!node.isMesh || !node.material) return;
      for (const was of [node.material].flat()) was.dispose?.();
      node.material = material;
    });
    const holder = new THREE.Group();
    holder.name = `ghost:${key}`;
    holder.position.set(o.pose.xyz[0], o.pose.xyz[1], o.pose.xyz[2]);
    holder.rotation.set(o.pose.rpy[0], o.pose.rpy[1], o.pose.rpy[2], 'ZYX');
    // As a device: the builder's lift onto the floor is ROS +Z here
    const lift = new THREE.Group();
    lift.name = 'lift';
    lift.position.z = robot.object.position.y;
    lift.add(robot.rosRoot);
    holder.add(lift);
    site.add(holder);
    ghosts.set(key, { holder, robot, material });
    return bundle;
  }

  function setGhostColour(key: string, colour: string): void {
    if (isColour(colour)) ghosts.get(key)?.material.color.set(colour);
  }

  function setGhostJoints(key: string, joints: Record<string, number>): void {
    const robot = ghosts.get(key)?.robot;
    if (!robot) return;
    for (const [name, value] of Object.entries(joints ?? {})) {
      if (isNumber(value) && robot.jointNodes.has(name)) robot.setJoint(name, value);
    }
  }

  function setHidden(id: string | null): void {
    hiddenId = id;
    for (const h of held.values()) h.holder.visible = h.device.id !== hiddenId;
  }
  function setHovered(id: string | null): void { if (id !== hoveredId) { hoveredId = id; showRings(); } }

  /** A carried robot's own materials, put back when it is let go. */
  const carried = new Map<string, Map<any, any>>();
  function carry(id: string, xy: [number, number] | null, height?: number): void {
    const h = held.get(id);
    if (!h) return;
    if (xy === null) {
      const kept = carried.get(id);
      if (!kept) return;
      for (const [mesh, material] of kept) { mesh.material.dispose?.(); mesh.material = material; }
      carried.delete(id);
      paint(h);
      setPose(h);
      showState(h);
      return;
    }
    if (!carried.has(id)) {
      const kept = new Map<any, any>();
      h.holder.traverse((node: any) => {
        if (!node.isMesh || !node.material || ['picked-ring', 'hover-ring', 'collision-mark'].includes(node.name)) return;
        kept.set(node, node.material);
        const see = (m: any) => Object.assign(m.clone(), { transparent: true, opacity: 0.45 });
        node.material = Array.isArray(node.material) ? node.material.map(see) : see(node.material);
      });
      carried.set(id, kept);
    }
    h.holder.position.x = xy[0];
    h.holder.position.y = xy[1];
    // On a drawn USD's table top (place-ui's surfaces); a box stands on it by half its size, as the hub puts it
    if (height !== undefined) {
      const size = isXyz(h.device.shape?.sizeM) && h.device.shape.sizeM.every((n: number) => n > 0) ? h.device.shape.sizeM : DEFAULT_BOX;
      h.holder.position.z = height + (h.isItem ? size[2] / 2 : 0);
    }
  }

  function footprintOf(id: string): number | null {
    return held.get(id)?.size?.radius ?? null;
  }

  function drives(id: string): boolean | null {
    const data = held.get(id)?.robot?.data as { locomotion?: unknown } | undefined;
    if (!data) return null;
    // Nothing said: the hub drives it as a wheeled robot on assumed figures; a kind it has no figures for (Static) stays
    if (typeof data.locomotion !== 'string' || !data.locomotion) return true;
    return Object.hasOwn(DRIVE_DEFAULTS, data.locomotion);
  }

  function headingOf(id: string): number | null {
    const h = held.get(id);
    return h ? h.holder.rotation.z : null;
  }

  function whereIs(id: string): [number, number] | null {
    const h = held.get(id);
    return h ? [h.holder.position.x, h.holder.position.y] : null;
  }

  const driveGroup = new THREE.Group();
  driveGroup.name = 'drive-marks';
  site.add(driveGroup);
  type DriveMarks = Record<string, { target: [number, number]; path: [number, number][]; cannot?: [number, number][] }>;
  let driveMarks: DriveMarks = {};
  const isXy = (p: unknown): p is [number, number] => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
  function setDriveMarks(marks: DriveMarks): void {
    driveMarks = marks ?? {};
    for (const child of [...driveGroup.children]) {
      driveGroup.remove(child);
      child.geometry?.dispose?.();
      child.material?.dispose?.();
    }
    for (const mark of Object.values(driveMarks)) {
      const t = mark?.target;
      if (!isXy(t)) continue;
      const ring = handMesh(dashedRingOnFloor(TARGET_RING), 'drive-target');
      ring.position.set(t[0], t[1], ABOVE_GRID * 3);
      driveGroup.add(ring);
      const way = (Array.isArray(mark.path) ? mark.path : []).filter(isXy);
      if (way.length >= 2) driveGroup.add(handMesh(bandOnFloor(way, DRIVE_PATH), 'drive-path'));
      // A corner it cannot take: a red dotted ring there (PS.com COLOR_BLOCKED)
      for (const at of (Array.isArray(mark.cannot) ? mark.cannot : []).filter(isXy)) {
        const blocked = handMesh(dashedRingOnFloor(CANNOT_RING), 'drive-cannot');
        blocked.material.color.setHex(BLOCKED_COLOUR);
        blocked.position.set(at[0], at[1], ABOVE_GRID * 3);
        driveGroup.add(blocked);
      }
    }
  }

  // ---- a place pointed at for the picked robot (PS.com updateMoveAim: aimRing and pathLine) ----

  const aimGroup = new THREE.Group();
  aimGroup.name = 'aim-marks';
  site.add(aimGroup);
  function setAim(id: string | null, xy: [number, number] | null): void {
    for (const child of [...aimGroup.children]) {
      aimGroup.remove(child);
      child.geometry?.dispose?.();
      child.material?.dispose?.();
    }
    const h = id === null ? undefined : held.get(id);
    if (!h || !xy || !Number.isFinite(xy[0]) || !Number.isFinite(xy[1])) return;
    const ring = handMesh(dashedRingOnFloor(AIM_RING), 'aim-ring');
    ring.position.set(xy[0], xy[1], ABOVE_GRID * 3);
    aimGroup.add(ring);
    const from: [number, number] = [h.holder.position.x, h.holder.position.y];
    if (Math.hypot(xy[0] - from[0], xy[1] - from[1]) >= AIM_PATH_MIN_M) aimGroup.add(handMesh(bandOnFloor([from, xy], AIM_PATH), 'aim-path'));
  }

  // ---- which robot a point of the page is on (PS.com pickMover: the cylinder on its feet) ----

  function rayAt(clientX: number, clientY: number): Ray | null {
    if (solved) {
      const pixel = pixelAt(clientX, clientY);
      if (!pixel) return null;
      const ray = rayThroughPixel(solved.intr, solved.extr, pixel.u, pixel.v);
      return { origin: [ray.origin.x, ray.origin.y, ray.origin.z], direction: [ray.dir.x, ray.dir.y, ray.dir.z] };
    }
    const p = canvasPoint(clientX, clientY);
    if (p.x < 0 || p.y < 0 || p.x > rect.w || p.y > rect.h) return null;
    const caster = new THREE.Raycaster();
    caster.setFromCamera(new THREE.Vector2((p.x / rect.w) * 2 - 1, -(p.y / rect.h) * 2 + 1), camera);
    const { origin, direction } = caster.ray;
    return { origin: [origin.x, origin.y, origin.z], direction: [direction.x, direction.y, direction.z] };
  }

  /**
   * **The robot whose own shape is under the point, or null** (2026-12-14, the owner: dragging the
   * background near a robot took hold of it — the cylinder round it reached well past its body).
   * The ray is cast at the drawn meshes; the nearest hit names the robot it belongs to.
   */
  function robotAt(clientX: number, clientY: number): string | null {
    const ray = rayAt(clientX, clientY);
    if (!ray) return null;
    scene.updateMatrixWorld(true);
    const caster = new THREE.Raycaster(new THREE.Vector3(...ray.origin), new THREE.Vector3(...ray.direction).normalize());
    const owners = new Map<any, string>();
    const holders: any[] = [];
    for (const h of held.values()) {
      if (!h.holder.visible) continue;
      owners.set(h.holder, h.device.id);
      holders.push(h.holder);
    }
    for (const hit of caster.intersectObjects(holders, true)) {
      if (!hit.object.visible) continue;
      for (let node: any = hit.object; node; node = node.parent) {
        if (owners.has(node)) return owners.get(node)!;
      }
    }
    return null;
  }

  function setCollision(marks: CollisionMarks): void {
    const next = new Map<string, MarkKind>();
    for (const name of Array.isArray(marks?.hit) ? marks.hit : []) if (typeof name === 'string') next.set(name, 'hit');
    for (const name of Array.isArray(marks?.stopped) ? marks.stopped : []) if (typeof name === 'string') next.set(name, 'stopped');
    marked = next;
    for (const h of held.values()) showMark(h);
  }

  // ---- the picture and the camera ----

  /** The picture's own size: the background's, else the solved camera's. */
  function pictureSize(): { width: number; height: number } | null {
    if (mediaSize) return mediaSize;
    if (solved && solved.intr.width > 0 && solved.intr.height > 0) return { width: solved.intr.width, height: solved.intr.height };
    return null;
  }

  function layout(): void {
    const width = Math.max(1, canvas.clientWidth || 1);
    const height = Math.max(1, canvas.clientHeight || 1);
    renderer.setSize(width, height, false);
    const size = pictureSize();
    rect = size ? fitRect(width, height, size.width, size.height) : { x: 0, y: 0, w: width, h: height };
    const place = { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` };
    if (media?.style) Object.assign(media.style, place);
    if (opts.overlay?.style) Object.assign(opts.overlay.style, place);
    // WebGL counts a viewport's y from the bottom
    renderer.setViewport(rect.x, height - rect.y - rect.h, rect.w, rect.h);
    applyCamera();
  }

  /** PS.com video-view.js applyCamera: through the solved camera, else the orbit camera. */
  function applyCamera(): void {
    camera.near = geo ? 0.2 : 0.05;
    camera.far = geo ? 4000 : 600;
    if (solved) {
      const { intr, extr } = solved;
      const r = extr.R;
      const f = frustumOf(intr);
      camera.fov = f.fovDeg;
      // setViewOffset sets the aspect to the full frame's: the stretched one goes in after it
      camera.setViewOffset(f.view.fullWidth, f.view.fullHeight, f.view.offsetX, f.view.offsetY, f.view.width, f.view.height);
      camera.aspect = f.aspect;
      camera.position.set(
        -(r[0] * extr.t[0] + r[3] * extr.t[1] + r[6] * extr.t[2]),
        -(r[1] * extr.t[0] + r[4] * extr.t[1] + r[7] * extr.t[2]),
        -(r[2] * extr.t[0] + r[5] * extr.t[1] + r[8] * extr.t[2]),
      );
      const basis = new THREE.Matrix4().makeBasis(
        new THREE.Vector3(r[0], r[1], r[2]),
        new THREE.Vector3(-r[3], -r[4], -r[5]),
        new THREE.Vector3(-r[6], -r[7], -r[8]),
      );
      camera.quaternion.setFromRotationMatrix(basis);
    } else {
      camera.clearViewOffset();
      camera.aspect = rect.w / rect.h;
      camera.fov = 50;
      const eye = orbitEye(orbit);
      camera.position.set(eye.x, eye.y, eye.z);
      camera.lookAt(orbit.target.x, orbit.target.y, orbit.target.z);
    }
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
  }

  /** The scene's camera, whether it is looked through or not (fitCamera). */
  let given: SolvedCamera | null = null;
  /** The camera the orbit last started from, so a drag is not undone by the next scene. */
  let orbitFrom = '';
  function setCamera(next: SolvedCamera | null): void {
    const usable = next && next.intr && next.extr && Array.isArray(next.extr.R) && next.extr.R.length === 9 && Array.isArray(next.extr.t) ? next : null;
    given = usable;
    fitCamera();
    layout();
  }

  /**
   * **Where the scene's camera is used** (2026-12-15, a record keeps the camera its floor was decided with):
   * over a picture whose sides keep its ratio, looked through; with no background, the orbit starts where it
   * stood, looking where it looked (once per camera: a drag is the person's); over a picture of another shape,
   * a town or a 3D file, not at all.
   */
  function fitCamera(): void {
    if (!given) { solved = null; return; }
    if (mediaSize) { solved = cameraFits(given, mediaSize) ? given : null; return; }
    solved = null;
    if (media || geo || bg3d) return;
    const key = JSON.stringify(given);
    if (key === orbitFrom) return;
    const start = orbitFromCamera(given);
    if (start) { orbit = start; orbitFrom = key; }
  }

  function setBackground(next: any, size: { width: number; height: number } | null): void {
    media = next;
    mediaSize = next && size && size.width > 0 && size.height > 0 ? size : null;
    fitCamera();
    // Over a picture: nothing but the 3D is drawn (no sky, no grid). A public background has its own sky
    if (media) dropBackground3D();
    if (!geo) scene.background = media ? null : new THREE.Color(COLOURS.sky);
    grid.visible = !media && !geo && !bg3d;
    showFloorLine();
    layout();
  }

  function dropBackground3D(): void {
    clearSurface();
    if (!bg3d) return;
    bg3d.made.dispose();
    bg3d.holder.removeFromParent();
    bg3d = null;
    grid.visible = !media && !geo;
  }

  async function setBackground3D(kind: Background3DKind | null, bytes?: Uint8Array, fileName = ''): Promise<boolean> {
    dropBackground3D();
    if (!kind || !bytes) { layout(); return false; }
    // Nothing else under it: no picture (its camera does not look into it), no town, no grid
    dropGeo();
    solved = null;
    media = null;
    mediaSize = null;
    scene.background = new THREE.Color(COLOURS.sky);
    grid.visible = false;
    const holder = new THREE.Group();
    holder.name = 'background-3d';
    holder.matrixAutoUpdate = false;
    const made = make3D(kind, { renderer, scene, bytes, fileName });
    holder.add(made.group);
    scene.add(holder);
    const mine = { kind, made, holder, ready: false, drawn: false, framed: false };
    bg3d = mine;
    layout();
    await made.ready;
    if (bg3d !== mine) return false;
    mine.ready = true;
    fit();
    return true;
  }

  /**
   * Give the 3DGS shown its collision mesh (splat-transform's .collision.glb): what a robot hits in
   * it and the surfaces it is put on. Null when no 3DGS is shown; 'not-glb' or 'mismatch' when the
   * file is refused (the mesh taken before, if any, stays).
   */
  async function setBackgroundCollision(bytes: Uint8Array): Promise<{ triangles: number } | 'not-glb' | 'mismatch' | null> {
    const mine = bg3d;
    if (!mine || mine.kind !== 'splat' || !mine.ready || !mine.made.useCollision) return null;
    try {
      const got = await mine.made.useCollision(bytes);
      clearSurface();
      return bg3d === mine ? got : null;
    } catch (e) {
      const why = e instanceof Error ? e.message : '';
      return why === 'mismatch' ? 'mismatch' : 'not-glb';
    }
  }

  function setBackgroundFrame(matrix: number[] | null): void {
    if (!bg3d) return;
    bg3d.framed = Boolean(matrix && matrix.length === 16 && matrix.every(isNumber));
    if (bg3d.framed) bg3d.holder.matrix.fromArray(matrix!);
    else bg3d.holder.matrix.identity();
    // Standing on the site, up is the site's: the eye comes back to look down on its floor (as the
    // stage first does) when it was under or level with it
    if (bg3d.framed) orbit = { ...orbit, elevation: orbit.elevation < defaultOrbit().elevation ? defaultOrbit().elevation : Math.min(ELEVATION_LIMITS.max, orbit.elevation) };
    bg3d.holder.matrixWorldNeedsUpdate = true;
    bg3d.holder.updateWorldMatrix(true, true);
    bg3d.made.standAgain?.();
  }

  /** World → the 3D background file's own coordinates. */
  function toFile(world: any): { x: number; y: number; z: number } {
    bg3d!.holder.updateWorldMatrix(true, false);
    const p = world.clone().applyMatrix4(bg3d!.holder.matrixWorld.clone().invert());
    return { x: p.x, y: p.y, z: p.z };
  }

  function backgroundPointAt(clientX: number, clientY: number): { x: number; y: number; z: number } | null {
    if (!bg3d?.drawn) return null;
    const p = canvasPoint(clientX, clientY);
    if (p.x < 0 || p.y < 0 || p.x > rect.w || p.y > rect.h) return null;
    const caster = new THREE.Raycaster();
    caster.setFromCamera(new THREE.Vector2((p.x / rect.w) * 2 - 1, -(p.y / rect.h) * 2 + 1), camera);
    scene.updateMatrixWorld(true);
    const hit = bg3d.made.pointAt(caster);
    return hit ? toFile(new THREE.Vector3(hit.x, hit.y, hit.z)) : null;
  }

  /** The surface drawn now, if any (one of the background's overlays). */
  let shownSurface: any = null;
  const SURFACE_COLOURS = { fits: HAND_COLOUR, over: 0xffd400 };
  function clearSurface(): void {
    if (shownSurface) { shownSurface.visible = false; shownSurface.removeFromParent(); }
    shownSurface = null;
  }
  function surfaceAt(clientX: number, clientY: number, radiusM: number | null = null): { level: boolean; xyz?: [number, number, number]; fits?: boolean } | null {
    const made = bg3d?.drawn ? bg3d.made : null;
    if (!made?.surfaceAt) { clearSurface(); return null; }
    const p = canvasPoint(clientX, clientY);
    if (p.x < 0 || p.y < 0 || p.x > rect.w || p.y > rect.h) { clearSurface(); return { level: false }; }
    const caster = new THREE.Raycaster();
    caster.setFromCamera(new THREE.Vector2((p.x / rect.w) * 2 - 1, -(p.y / rect.h) * 2 + 1), camera);
    scene.updateMatrixWorld(true);
    const found = made.surfaceAt(caster, radiusM);
    if (!found || !found.level || !found.overlay) { clearSurface(); return { level: false }; }
    if (shownSurface !== found.overlay) { clearSurface(); shownSurface = found.overlay; scene.add(shownSurface); }
    shownSurface.visible = true;
    const colour = found.fits || !radiusM ? SURFACE_COLOURS.fits : SURFACE_COLOURS.over;
    shownSurface.traverse((o: any) => { if (o.material) o.material.color?.setHex(colour); });
    const ros = site.worldToLocal(new THREE.Vector3(found.point.x, found.point.y, found.point.z));
    return { level: true, xyz: [ros.x, ros.y, ros.z], fits: found.fits || !radiusM };
  }

  function backgroundEye(): { x: number; y: number; z: number } | null {
    return bg3d ? toFile(camera.position) : null;
  }

  function dropGeo(): void {
    if (!geo) return;
    geo.made.dispose();
    geo = null;
    scene.background = media ? null : new THREE.Color(COLOURS.sky);
    grid.visible = !media;
  }

  async function setGeo(place: GeoPlace | null): Promise<GeoFound | null> {
    const same = geo && place && geo.place.lat === place.lat && geo.place.lon === place.lon && geo.place.bearingDeg === place.bearingDeg;
    if (same) return geo!.made.ready;
    dropGeo();
    if (!place) { layout(); return null; }
    dropBackground3D();
    // The picture's camera does not look at a town: the orbit camera, from above the origin
    solved = null;
    scene.background = null;
    const made = createGeoBackground({
      renderer, camera, scene,
      anchor: { lat: place.lat, lon: place.lon, bearingDeg: place.bearingDeg },
      // Straight to the providers: never with Node-RED's token
      fetchImpl: ((url: any, init?: any) => fetch(url, init)) as typeof fetch,
      casters: () => [site],
      dracoPath: opts.dracoPath ?? new URL('./draco/', import.meta.url).href,
    });
    geo = { place, made };
    scene.add(made.group);
    grid.visible = false;
    orbit = { ...defaultOrbit(), distance: 60, elevation: 0.6 };
    layout();
    const found = (await made.ready) as GeoFound;
    return geo?.made === made ? found : null;
  }

  function focusOn(id: string): boolean {
    const h = held.get(id);
    if (!h || solved) return false;
    scene.updateMatrixWorld(true);
    const at = h.holder.getWorldPosition(new THREE.Vector3());
    orbit = focusOrbit(orbit, { x: at.x, y: at.y, z: at.z }, radiusOf(h), limits() as typeof DISTANCE_LIMITS);
    applyCamera();
    return true;
  }

  function fit(): void {
    if (solved) return;
    scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(site);
    // A 3D background is what there is to see: its box, where it stands on the site
    const own = bg3d?.ready ? bg3d.made.bounds() : null;
    if (own && !own.isEmpty()) box.union(own.clone().applyMatrix4(bg3d!.holder.matrixWorld));
    if (box.isEmpty()) box.set(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 1, 1));
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const fov = THREE.MathUtils.degToRad(50);
    const across = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * (rect.w / rect.h)));
    const distance = Math.max(1, (Math.max(sphere.radius, 0.4) / Math.sin(across / 2)) * 1.1);
    const { min, max } = limits();
    // A 3DGS is mostly a room scanned from within: from outside, its walls and floaters hide it.
    // The eye is put inside it, a seventh of its box's diagonal from its middle
    const inside = bg3d?.kind === 'splat' && own && !own.isEmpty() ? own.getSize(new THREE.Vector3()).length() / 7 : null;
    orbit = { ...orbit, target: { x: sphere.center.x, y: sphere.center.y, z: sphere.center.z }, distance: Math.min(max, Math.max(min, inside ?? distance)) };
    applyCamera();
  }

  // ---- points of the page ----

  function canvasPoint(clientX: number, clientY: number): { x: number; y: number } {
    const box = canvas.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    return { x: clientX - box.left - rect.x, y: clientY - box.top - rect.y };
  }

  function pixelAt(clientX: number, clientY: number): { u: number; v: number } | null {
    const size = pictureSize();
    if (!size) return null;
    const p = canvasPoint(clientX, clientY);
    if (p.x < 0 || p.y < 0 || p.x > rect.w || p.y > rect.h) return null;
    return { u: (p.x / rect.w) * size.width, v: (p.y / rect.h) * size.height };
  }

  function floorPointAt(clientX: number, clientY: number): [number, number] | null {
    let hit: { x: number; z: number } | null = null;
    if (solved) {
      const pixel = pixelAt(clientX, clientY);
      if (!pixel) return null;
      hit = floorHit(rayThroughPixel(solved.intr, solved.extr, pixel.u, pixel.v), 0);
    } else {
      const p = canvasPoint(clientX, clientY);
      if (p.x < 0 || p.y < 0 || p.x > rect.w || p.y > rect.h) return null;
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2((p.x / rect.w) * 2 - 1, -(p.y / rect.h) * 2 + 1), camera);
      const point = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
      hit = point ? { x: point.x, z: point.z } : null;
    }
    if (!hit) return null;
    // three (the site frame, y up) to ROS
    return [hit.x + 0, 0 - hit.z];
  }

  function pagePointOf(xy: [number, number]): { x: number; y: number } | null {
    const box = canvas.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    // ROS to three (the site frame, y up): the way back from floorPointAt
    const site = { x: xy[0], y: 0, z: -xy[1] };
    if (solved) {
      const size = pictureSize();
      const pixel = projectPoint(solved.intr, solved.extr, site);
      if (!size || !pixel) return null;
      return { x: box.left + rect.x + (pixel.u / size.width) * rect.w, y: box.top + rect.y + (pixel.v / size.height) * rect.h };
    }
    const p = new THREE.Vector3(site.x, site.y, site.z).project(camera);
    if (p.z < -1 || p.z > 1) return null;
    return { x: box.left + rect.x + ((p.x + 1) / 2) * rect.w, y: box.top + rect.y + ((1 - p.y) / 2) * rect.h };
  }

  // ---- one picture of it all ----

  /** Every device back at its pose and its joints at zero, then the states held now shown. */
  function showHeld(): void {
    for (const h of held.values()) {
      setPose(h);
      zeroJoints(h);
      mount(h, h.device.parent);
      showState(h);
    }
  }

  function picture(o: FrameOptions = {}): FramePicture {
    const size = pictureSize() ?? { width: Math.round(rect.w), height: Math.round(rect.h) };
    const scale = isNumber(o.maxSide) && o.maxSide > 0 ? Math.min(1, o.maxSide / Math.max(size.width, size.height)) : 1;
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    const out = opts.makeCanvas ? opts.makeCanvas() : document.createElement('canvas');
    out.width = width;
    out.height = height;
    const context = out.getContext('2d');
    if (media) context.drawImage(media, 0, 0, width, height);
    const live = o.states ? new Map(store) : null;
    try {
      if (o.states) {
        clearStates();
        for (const message of o.states) applyState(message);
      }
      // The 3D is drawn now and copied before anything else runs: the drawing buffer is still whole
      renderer.render(scene, camera);
      const ratio = renderer.getPixelRatio?.() ?? 1;
      context.drawImage(canvas, rect.x * ratio, rect.y * ratio, rect.w * ratio, rect.h * ratio, 0, 0, width, height);
    } finally {
      if (live) {
        store.clear();
        for (const [id, held] of live) store.set(id, held);
        showHeld();
      }
    }
    return {
      width,
      height,
      encode: (type, quality) => new Promise((resolve, reject) => {
        out.toBlob((blob: Blob | null) => (blob ? resolve(blob) : reject(new Error('the frame could not be made'))), type, quality);
      }),
    };
  }

  const frame = (o: FrameOptions = {}): Promise<Blob> => picture(o).encode('image/png');

  // ---- the orbit camera: dragged to turn, wheeled to zoom ----

  // A drag slides the ground and Shift-drag turns, as on PLATEAU VIEW, with a public background or without (dragKind)
  let drag: { x: number; y: number; pan: boolean } | null = null;
  const onDown = (event: any) => {
    if (solved || !canOrbit() || event.button > 0) return;
    drag = { x: event.clientX, y: event.clientY, pan: dragKind({ shift: Boolean(event.shiftKey) }) === 'pan' };
  };
  const onMove = (event: any) => {
    if (!drag) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    const before = orbit;
    orbit = drag.pan ? panOrbit(orbit, dx, dy) : dragOrbit(orbit, dx, dy);
    // A 3D background whose floor is not decided yet has no known up (a 3DGS is often -Y up): the
    // eye may turn under it too, to see its floor from the side its room is on
    if (!drag.pan && bg3d && !bg3d.framed) {
      orbit = { ...orbit, elevation: Math.min(FREE_ELEVATION, Math.max(-FREE_ELEVATION, before.elevation + dy * DRAG_LIFT)) };
    }
    drag = { x: event.clientX, y: event.clientY, pan: drag.pan };
    applyCamera();
  };
  const onUp = () => { drag = null; };
  const onWheel = (event: any) => {
    if (solved) return;
    event.preventDefault?.();
    orbit = zoomOrbit(orbit, wheelFactor(event.deltaY), limits() as typeof DISTANCE_LIMITS);
    applyCamera();
  };
  const handlers: [string, (event: any) => void][] = [['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onUp], ['pointercancel', onUp], ['wheel', onWheel]];
  for (const [type, fn] of handlers) canvas.addEventListener?.(type, fn, type === 'wheel' ? { passive: false } : undefined);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => layout()) : null;
  observer?.observe(canvas);

  setBackground(null, null);
  renderer.setAnimationLoop((): void => {
    geo?.made.update();
    if (bg3d?.ready) bg3d.made.shapes?.tend();
    const tS = now() / 1000;
    for (const h of held.values()) if (h.robot && h.legs) h.legs.frame(h.robot, tS, store.get(h.device.id)?.joints);
    renderer.render(scene, camera);
    if (bg3d?.ready) bg3d.drawn = true;
  });

  return {
    setScene,
    applyState,
    setSolidStops,
    clearStates,
    setCamera,
    setFloorShown,
    setBackground,
    setGeo,
    setBackground3D,
    setBackgroundCollision,
    setBackgroundFrame,
    backgroundPointAt,
    backgroundEye,
    surfaceAt,
    clearSurface,
    whenGeoDrawn: () => (geo?.made as { drawn?: Promise<void> } | undefined)?.drawn ?? Promise.resolve(),
    fit,
    layout,
    frame,
    picture,
    pixelAt,
    floorPointAt,
    pagePointOf,
    setCollision,
    setDriveMarks,
    focusOn,
    setAim,
    robotAt,
    setPicked,
    picked: () => pickedId,
    addGhost,
    setGhostColour,
    setGhostJoints,
    removeGhost,
    ghostJointOf: (key, name) => ghosts.get(key)?.robot.jointNodes.get(name)?.value,
    setHidden,
    setHovered,
    carry,
    footprintOf,
    drives,
    hasProductLook: (id) => { const h = held.get(id); return h?.robot ? hasProductColours(h.robot.data) : null; },
    unsizedItems: () => [...unsized],
    whereIs,
    headingOf,
    missing: () => missingList.map((m) => ({ ...m })),
    placeOf(id) {
      const h = held.get(id);
      if (!h) return null;
      return { position: h.holder.position.toArray() as Xyz, rpy: [h.holder.rotation.x, h.holder.rotation.y, h.holder.rotation.z] };
    },
    jointOf: (id, name) => held.get(id)?.robot?.jointNodes.get(name)?.value,
    scene,
    camera,
    dispose() {
      renderer.setAnimationLoop(null);
      dropGeo();
      dropBackground3D();
      for (const [type, fn] of handlers) canvas.removeEventListener?.(type, fn);
      observer?.disconnect();
      for (const h of held.values()) unmark(h);
      for (const ghost of ghosts.values()) ghost.material.dispose();
      disposeObject(scene);
      markMaterials.hit.dispose();
      markMaterials.stopped.dispose();
      renderer.dispose();
    },
  };
}
