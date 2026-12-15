/**
 * The pane page: the stage over the background, under one bar of what the hand does on the picture
 * (背景 ▾, 床を決定, 配置) and 記録 ▾ (opening, playing and saving records, and 衝突時). The agent's
 * frames are 「エージェントに映像を渡す」 on the bar (agent-frames-ui.ts). The same page runs in the editor's sidebar (an iframe the
 * editor forwards the hub's messages to) and in a window of its own (which hears `/comms` itself).
 */
import { adminRootOf, commsUrlOf, connectComms, createApi, createPaneAnswers, listenToEditor, PaneError, tokenInUse, tokenOf, type PaneHandlers } from './comms-client.js';
import { mountAgentFramesUi } from './agent-frames-ui.js';
import { mountFloorUi } from './floor-ui.js';
import { mountFloorTools, type FloorTools } from './floor-tools.js';
import { mountFlowTabs } from './flow-tabs.js';
import { mountPlaceUi } from './place-ui.js';
import { cameraHintKey, collisionLines, collisionMarks, mountRecordsUi, playingLine, unsentLines, type PaneStatus } from './records-ui.js';
import { createPaneStage, type GeoFound, type GeoPlace, type PaneScene } from './stage.js';
import { buttonOf, labelOf, lang, onLang, say as word, setLang, type WordKey } from './words.js';
import { ADDRESS_LINKS, findFineAddress, foundLineKey, type FineAddress } from './address-search.js';
import { parseLatLon } from '../pscom/geo-frame.js';
import { collisionWord, OPEN_3D, OPEN_COLLISION } from './background-menu.js';
import { CameraError, listCameras, openCamera, type OpenCamera } from './video-source.js';
import { createFeed } from './feed.js';
import { mountCompareUi } from './compare-ui.js';
import { mountLoginUi } from './login-ui.js';
import { createDatasetReader } from './lerobot.js';
import { createFolderReader, createIsaacReader } from './local-data.js';

type Json = Record<string, any>;

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function storage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

const adminRoot = adminRootOf(location.pathname);
const inEditor = window.parent !== window;
document.documentElement.lang = lang();
/**
 * The editor's token (null without adminAuth). In a window of its own the pane reads it where the
 * editor keeps it (same origin); in the sidebar the editor hands it over first (see the end). It
 * goes only in `Authorization` headers and in `/comms`' `{auth}`, never in an address.
 */
// A kept token is checked before anything is sent with it (tokenInUse, at the end): until then, none
let token: string | null = null;
const api = createApi({ base: adminRoot, token: () => token });
const authHeaders = (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

// ---- what the pane says ----

const message = byId<HTMLParagraphElement>('ps-message');
let messageTimer: ReturnType<typeof setTimeout> | null = null;
function say(text: string, title = ''): void {
  message.textContent = text;
  message.title = title;
  if (messageTimer) clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { message.textContent = ''; }, 10_000);
}

// ---- the stage ----

const stageBox = byId<HTMLDivElement>('ps-stage');
const canvas = byId<HTMLCanvasElement>('ps-canvas');
const overlay = document.getElementById('ps-overlay') as unknown as SVGSVGElement;

/**
 * A bundle the routes resolve, its files under Node-RED (the catalog's through the plugin).
 * The bundle and its meshes are fetched with the token (fetchWithAuth). A texture is not:
 * robot-build.js loads it with THREE.TextureLoader, which sends no header, so under adminAuth a
 * textured robot is drawn without its texture (a known limit).
 */
async function resolveBundle(product: string) {
  const resolved = await api.get(`bundles/resolve?product=${encodeURIComponent(product)}`);
  const inNodeRed = (path: string) => `${adminRoot}${String(path).replace(/^\/+/, '')}`;
  return {
    bundleUrl: inNodeRed(resolved.bundleUrl),
    meshUrl: (relative: string) => {
      const parts = String(relative).split('/');
      if (parts.some((p) => p === '' || p === '.' || p === '..')) throw new Error(`${relative} is not a file of the bundle`);
      return inNodeRed(resolved.meshBase + parts.map(encodeURIComponent).join('/'));
    },
  };
}

const fetchWithAuth = (url: string, init: Json = {}) => fetch(url, { ...init, headers: { ...authHeaders(), ...(init.headers ?? {}) } });

let floorPicking = (): boolean => false;
/** A robot held by the pointer (place-ui): the camera does not turn under it. */
let holdingRobot = (): boolean => false;
const stage = createPaneStage(canvas, {
  resolveBundle,
  fetchImpl: fetchWithAuth,
  overlay,
  canOrbit: () => !floorPicking() && !holdingRobot(),
  // A robot found in a building or street furniture of the background: the hub tells the flows and,
  // under a stopping setting, holds the robot (it has no shapes of its own). Only the name, the kind
  // and the state's at are sent: nothing of the map or the picture
  onSolid: (name, kind, at) => { api.post('scene/solid-hit', { name, kind, at }).catch(() => { /* an older hub, or Node-RED away: the red still shows here */ }); },
});

// ---- the background ----

let background: HTMLImageElement | HTMLVideoElement | null = null;
let backgroundUrl: string | null = null;
let backgroundKey: string | null = null;
let backgroundSize: { width: number; height: number } | null = null;

/** This computer's camera while it is the background (2026-12-12): its stream is stopped with it. */
let cameraOpen: OpenCamera | null = null;
const CAMERA_KEY = 'ps-pane-camera';

function dropBackground(): void {
  background?.remove();
  if (backgroundUrl) URL.revokeObjectURL(backgroundUrl);
  cameraOpen?.dispose();
  cameraOpen = null;
  background = null;
  backgroundUrl = null;
  backgroundSize = null;
  stage.setBackground(null, null);
  showPlayback(null);
  void showCameraChoice();
}

/** The background element in place: shown behind the stage, the stage told its size. */
function putBackground(element: HTMLImageElement | HTMLVideoElement, size: { width: number; height: number }, url: string | null, camera: OpenCamera | null = null): void {
  background?.remove();
  if (backgroundUrl) URL.revokeObjectURL(backgroundUrl);
  if (cameraOpen && cameraOpen !== camera) cameraOpen.dispose();
  cameraOpen = camera;
  element.className = 'ps-background';
  background = element;
  backgroundUrl = url;
  backgroundSize = size;
  stageBox.prepend(element);
  stage.setBackground(element, size);
  showPlayback(element instanceof HTMLVideoElement && !camera ? element : null);
  void showCameraChoice();
}

/**
 * This computer's camera as the background: the one chosen last here (kept in this browser), or the
 * browser's own choice. A camera refused is said, and the background stays empty until asked again.
 */
async function showCamera(key: string, deviceId: string | null = null): Promise<void> {
  let kept: string | null = null;
  try { kept = storage()?.getItem(CAMERA_KEY) ?? null; } catch { /* none */ }
  let opened: OpenCamera;
  try {
    opened = await openCamera(deviceId ?? kept).catch((e: unknown) => {
      // The camera kept here is gone (unplugged): the browser's own choice instead
      if (!deviceId && kept && e instanceof CameraError && e.key === 'cameraDenied') return openCamera(null);
      throw e;
    });
  } catch (e) {
    dropBackground();
    say(word(e instanceof CameraError ? e.key : 'cameraDenied'));
    return;
  }
  if (backgroundKey !== key) { opened.dispose(); return; } // another came meanwhile
  try { if (opened.deviceId) storage()?.setItem(CAMERA_KEY, opened.deviceId); } catch { /* not kept */ }
  putBackground(opened.element, { width: opened.width, height: opened.height }, null, opened);
  say(word('cameraShown'));
}

// The camera to use, beside 背景 ▾ while a camera is the background and there is more than one
const cameraSelect = document.createElement('select');
cameraSelect.id = 'ps-camera';
cameraSelect.hidden = true;
const cameraAria = () => { cameraSelect.setAttribute('aria-label', word('camera')); };
async function showCameraChoice(): Promise<void> {
  const cameras = cameraOpen ? await listCameras() : [];
  cameraSelect.hidden = cameras.length < 2;
  cameraAria();
  cameraSelect.replaceChildren(...cameras.map((c) => {
    const option = document.createElement('option');
    option.value = c.deviceId;
    option.textContent = c.label ?? word('cameraN', { n: c.n });
    option.selected = c.deviceId === cameraOpen?.deviceId;
    return option;
  }));
}
cameraSelect.addEventListener('change', () => {
  if (backgroundKey === 'camera') void showCamera('camera', cameraSelect.value || null);
});

// A video's playback (PS.com #video-playback): pause, play, and where in it, while a video is the background
const playback = document.createElement('span');
playback.id = 'ps-playback';
playback.hidden = true;
const playButton = buttonOf('pause');
const seek = document.createElement('input');
Object.assign(seek, { type: 'range', min: '0', max: '1000', value: '0', id: 'ps-seek' });
playback.append(playButton, seek);
let playbackOf: HTMLVideoElement | null = null;
let seeking = false;
function drawPlayButton(): void {
  const key: WordKey = playbackOf && !playbackOf.paused ? 'pause' : 'play';
  playButton.dataset.word = key;
  playButton.textContent = word(key);
  seek.setAttribute('aria-label', word('seek'));
}
const onVideoTime = (): void => {
  if (!playbackOf || seeking || !(playbackOf.duration > 0)) return;
  seek.value = String(Math.round((playbackOf.currentTime / playbackOf.duration) * 1000));
};
function showPlayback(video: HTMLVideoElement | null): void {
  if (playbackOf) for (const e of ['timeupdate', 'play', 'pause']) playbackOf.removeEventListener(e, e === 'timeupdate' ? onVideoTime : drawPlayButton);
  playbackOf = video;
  playback.hidden = !video;
  if (!video) return;
  video.addEventListener('timeupdate', onVideoTime);
  video.addEventListener('play', drawPlayButton);
  video.addEventListener('pause', drawPlayButton);
  drawPlayButton();
  onVideoTime();
}
playButton.addEventListener('click', () => {
  if (!playbackOf) return;
  if (playbackOf.paused) void playbackOf.play().catch(() => undefined); else playbackOf.pause();
});
seek.addEventListener('input', () => {
  seeking = true;
  if (playbackOf && playbackOf.duration > 0) playbackOf.currentTime = (Number(seek.value) / 1000) * playbackOf.duration;
});
seek.addEventListener('change', () => { seeking = false; });

// ---- a public background: the credit, always on the stage while it is shown ----

const credit = byId<HTMLDivElement>('ps-credit');
function drawCredit(found: GeoFound | null): void {
  credit.hidden = !found;
  if (!found) return;
  const links = found.credits.map((c) => {
    const link = labelOf(c.id === 'plateau' ? 'creditPlateau' : 'creditGsi', 'a') as HTMLAnchorElement;
    Object.assign(link, { href: c.href, target: '_blank', rel: 'noopener noreferrer' });
    return link;
  });
  credit.replaceChildren(labelOf('creditLead'), ...links.flatMap((link, i) => (i ? [' ／ ', link] : [link])), labelOf('creditTail'));
}

const PROBLEM_WORD: Record<string, WordKey> = { 'no-plateau': 'geoNoPlateau', 'no-town': 'geoNoTown', 'lookup-failed': 'geoLookupFailed' };

/** The sign in the middle of the stage while a town's background is on its way (2026-12-08). */
const geoLoading = byId<HTMLDivElement>('ps-geo-loading');
let geoLoadingFor: GeoPlace | null = null;
function showGeoLoading(place: GeoPlace | null): void {
  geoLoadingFor = place;
  byId<HTMLSpanElement>('ps-geo-loading-text').textContent = word('geoLoading');
  geoLoading.hidden = !place && !loading3D;
}

// ---- a 3D background (a 3DGS or a USD; 2026-12-10): fetched with the token, drawn by the stage ----

/** The 3D background shown, by its key (kind:name), and the floor its frame was fetched for. */
let shown3D: string | null = null;
let frameFloor: string | null = null;
let loading3D: string | null = null;
function show3DLoading(key: string | null): void {
  loading3D = key;
  byId<HTMLSpanElement>('ps-geo-loading-text').textContent = word('geoLoading');
  geoLoading.hidden = !key && !geoLoadingFor;
}
/** 背景 ▾'s item for a 3DGS's collision mesh (made with the menu, below): shown only while a 3DGS is. */
let collisionItems: HTMLElement[] = [];
let collisionShown = false;
function showCollisionItem(shown: boolean): void {
  collisionShown = shown;
  for (const item of collisionItems) item.hidden = !shown;
}
function drop3D(): void {
  showCollisionItem(false);
  if (!shown3D && !loading3D) return;
  shown3D = null;
  frameFloor = null;
  show3DLoading(null);
  void stage.setBackground3D(null);
}

async function show3D(bg: { kind: 'splat' | 'usd'; name: string }, key: string): Promise<void> {
  dropBackground();
  shown3D = null;
  show3DLoading(key);
  try {
    // From Node-RED with the token, never by handing Spark or the loader an address
    const res = await fetchWithAuth(api.url('scene/background'), { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (backgroundKey !== key) return; // another came meanwhile
    if (!(await stage.setBackground3D(bg.kind, bytes, bg.name)) || backgroundKey !== key) return;
    shown3D = key;
    showCollisionItem(bg.kind === 'splat');
    await showFrame();
    if (bg.kind === 'splat') await loadCollision(key);
  } catch {
    say(word('backgroundLost'));
    if (backgroundKey === key) { backgroundKey = null; void stage.setBackground3D(null); } // the next scene tries again
  } finally {
    if (loading3D === key) show3DLoading(null);
  }
}

/** A 3DGS's collision mesh kept by the hub (this very 3DGS's), taken quietly when there is one. */
async function loadCollision(key: string): Promise<void> {
  const res = await fetchWithAuth(api.url('scene/background-collision'), { cache: 'no-store' }).catch(() => null);
  if (!res || res.status !== 200 || shown3D !== key) return;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (shown3D === key) await stage.setBackgroundCollision(bytes);
}

/** The 3D background's frame (where it stands on the site), fetched again when the floor changed. */
async function showFrame(): Promise<void> {
  frameFloor = JSON.stringify(scene?.floor ?? null);
  const res = await fetchWithAuth(api.url('scene/background-frame'), { cache: 'no-store' }).catch(() => null);
  const frame = res?.ok ? await res.json().catch(() => null) : null;
  if (!shown3D) return;
  stage.setBackgroundFrame(Array.isArray(frame?.matrix) ? frame.matrix : null);
  stage.fit();
}

/** A point of the page on the canvas, for the corners' marks on a 3D background (it has no picture). */
function canvasPixel(clientX: number, clientY: number): { u: number; v: number } | null {
  const box = canvas.getBoundingClientRect();
  const u = clientX - box.left, v = clientY - box.top;
  return u >= 0 && v >= 0 && u <= box.width && v <= box.height ? { u, v } : null;
}

async function showGeo(place: GeoPlace): Promise<void> {
  dropBackground();
  drop3D();
  showGeoLoading(place);
  // Down again once enough is drawn, unless another place was asked for meanwhile
  const drawn = (): void => { void stage.whenGeoDrawn().then(() => { if (geoLoadingFor === place) showGeoLoading(null); }); };
  drawCredit({ town: null, credits: [{ id: 'gsi', href: 'https://maps.gsi.go.jp/development/ichiran.html' }], problem: null });
  say(word('geoLoading'));
  // A lookup that failed has nothing more coming: the sign goes with it
  const found = await stage.setGeo(place).catch((e: unknown) => { if (geoLoadingFor === place) showGeoLoading(null); throw e; });
  if (!found) { if (geoLoadingFor === place) showGeoLoading(null); return; }   // another place came meanwhile
  drawn();
  drawCredit(found);
  say(found.problem ? word(PROBLEM_WORD[found.problem] ?? 'geoLookupFailed') : word('geoShown', { town: found.town ?? '' }));
}

/** The scene's background, fetched again when it changed (or this pane just sent a new one). */
async function showBackground(bg: PaneScene['background'], force = false): Promise<void> {
  const key = bg ? (bg.kind === 'geo' ? `geo:${bg.lat},${bg.lon},${bg.bearingDeg}` : bg.kind === 'camera' ? 'camera' : `${bg.kind}:${bg.name}`) : null;
  if (key === backgroundKey && !force) return;
  backgroundKey = key;
  if (bg?.kind === 'geo') { await showGeo(bg); return; }
  // A picture, or nothing: the public background is taken down
  showGeoLoading(null);
  void stage.setGeo(null);
  drawCredit(null);
  if (!bg) { dropBackground(); drop3D(); return; }
  if (bg.kind === 'camera') { drop3D(); await showCamera(key!); return; }
  if (bg.kind === 'splat' || bg.kind === 'usd') { await show3D(bg as { kind: 'splat' | 'usd'; name: string }, key!); return; }
  drop3D();
  let blob: Blob;
  try {
    const res = await fetchWithAuth(api.url('scene/background'), { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    blob = await res.blob();
  } catch {
    say(word('backgroundLost'));
    if (backgroundKey === key) backgroundKey = null; // the next scene tries again
    return;
  }
  if (backgroundKey !== key) return; // another came meanwhile
  const url = URL.createObjectURL(blob);
  const element = bg.kind === 'video' ? document.createElement('video') : document.createElement('img');
  element.src = url;
  if (element instanceof HTMLVideoElement) {
    Object.assign(element, { muted: true, loop: true, autoplay: true, playsInline: true });
    await new Promise((done) => { element.onloadedmetadata = done; element.onerror = done; });
    void element.play().catch(() => undefined);
  } else {
    await element.decode().catch(() => undefined);
  }
  const size = element instanceof HTMLVideoElement
    ? { width: element.videoWidth, height: element.videoHeight }
    : { width: element.naturalWidth, height: element.naturalHeight };
  if (backgroundKey !== key || !(size.width > 0 && size.height > 0)) { URL.revokeObjectURL(url); return; }
  putBackground(element, size, url);
}

// ---- the bar (PS.com's #video-bar): 背景 ▾, 床を決定, 配置, 記録 ▾ ----

const bar = byId<HTMLDivElement>('ps-bar');
/** A menu of the bar: a <details> whose items drop under the bar; one open at a time. */
function barMenu(key: WordKey, opts: { end?: boolean } = {}): { menu: HTMLDetailsElement; items: HTMLDivElement } {
  const menu = document.createElement('details');
  menu.className = opts.end ? 'ps-menu ps-menu-end' : 'ps-menu';
  menu.append(labelOf(key, 'summary'));
  const items = document.createElement('div');
  items.className = 'ps-menu-items';
  menu.append(items);
  menu.addEventListener('toggle', () => {
    if (!menu.open) return;
    for (const other of bar.querySelectorAll<HTMLDetailsElement>('details.ps-menu')) if (other !== menu) other.open = false;
    keepInPane(items);
  });
  // **One field open at a time** (PS.com's the same): a row unfolded folds the one that was, in any block
  items.addEventListener('click', (event) => {
    const row = (event.target as HTMLElement | null)?.closest?.('button.ps-menu-item[aria-expanded]') as HTMLButtonElement | null;
    if (!row) return;
    setTimeout(() => {
      if (row.getAttribute('aria-expanded') !== 'true') return;
      for (const other of items.querySelectorAll<HTMLButtonElement>('button.ps-menu-item[aria-expanded="true"]')) if (other !== row) other.click();
    }, 0);
  }, true);
  return { menu, items };
}
/** Under its button, moved left only as far as it would go past the pane's right edge (6 px kept). */
function keepInPane(items: HTMLElement): void {
  items.style.left = '0px';
  const over = items.getBoundingClientRect().right - (document.documentElement.clientWidth - 6);
  if (over > 0) items.style.left = `${-Math.ceil(over)}px`;
}
const closeMenus = () => { for (const menu of bar.querySelectorAll<HTMLDetailsElement>('details.ps-menu')) menu.open = false; };
// A press anywhere off the menus closes them (as a menu does)
document.addEventListener('pointerdown', (event) => {
  if (!(event.target as HTMLElement | null)?.closest?.('details.ps-menu')) closeMenus();
});

// 背景 ▾: a picture or a video of this computer, a public background by address, or none
const backgroundMenu = barMenu('background');
const chooseLabel = labelOf('chooseBackground', 'label');
chooseLabel.className = 'ps-button ps-file ps-menu-item';
const chooseInput = document.createElement('input');
chooseInput.type = 'file';
chooseInput.name = 'background';
chooseInput.accept = 'image/png,image/jpeg,image/webp,video/mp4,video/webm,video/quicktime';
chooseLabel.append(chooseInput);
/**
 * **A row's note is its title** (2026-12-15, the owner: 背景 ▾ as PS.com's, rows only): what was a line
 * under the row is shown when the pointer rests on it, in the pane's language.
 */
const titled = (element: HTMLElement, key: () => WordKey): void => {
  const write = () => { element.title = word(key()); };
  write();
  onLang(write);
};
titled(chooseLabel, () => 'backgroundHint');
const cameraButton = buttonOf('openCamera', 'ps-button ps-menu-item');
// Where the pane is not Node-RED's (the hub's status says its host), the note does not speak of a flow
let cameraHintNow: WordKey = 'cameraHint';
titled(cameraButton, () => cameraHintNow);
function setCameraHint(status: PaneStatus): void {
  cameraHintNow = cameraHintKey(status);
  cameraButton.title = word(cameraHintNow);
}
cameraButton.addEventListener('click', () => {
  closeMenus();
  showFound(null);
  // Asked again: the camera opens again (one refused before, now allowed)
  void api.post('scene/background-camera', { on: true }).then((answer) => showBackground(answer.background ?? null, true))
    .catch((e: unknown) => say(e instanceof PaneError ? e.message : word('failed')));
});
const geoOpenButton = buttonOf('geoLabel', 'ps-button ps-menu-item');
const geoOffButton = buttonOf('geoOff', 'ps-button ps-menu-item');
// A 3DGS and a USD (2026-12-10), after the old items, each a file chooser as 「背景を選択」
const open3D = OPEN_3D.flatMap((item) => {
  const label = labelOf(item.word, 'label');
  label.className = 'ps-button ps-file ps-menu-item';
  const input = document.createElement('input');
  input.type = 'file';
  input.name = item.want;
  input.accept = item.accept;
  label.append(input);
  input.addEventListener('change', () => { const file = input.files?.[0]; input.value = ''; void sendBackground(file, item.want); });
  if (item.hint) titled(label, () => item.hint!);
  return [label];
});
// A 3DGS's collision mesh (2026-12-11): only while a 3DGS is the background
const collisionLabel = labelOf(OPEN_COLLISION.word, 'label');
collisionLabel.className = 'ps-button ps-file ps-menu-item';
const collisionInput = document.createElement('input');
collisionInput.type = 'file';
collisionInput.name = 'collision';
collisionInput.accept = OPEN_COLLISION.accept;
collisionLabel.append(collisionInput);
titled(collisionLabel, () => OPEN_COLLISION.hint);
collisionItems = [collisionLabel];
showCollisionItem(collisionShown);
collisionInput.addEventListener('change', () => {
  const file = collisionInput.files?.[0];
  collisionInput.value = '';
  void sendCollision(file);
});

/** A collision mesh chosen: read and checked against the 3DGS here first, then kept by the hub. */
async function sendCollision(file: File | undefined): Promise<void> {
  closeMenus();
  if (!file) return;
  try {
    const answer = await stage.setBackgroundCollision(new Uint8Array(await file.arrayBuffer()));
    if (typeof answer === 'object' && answer) await api.upload('scene/background-collision', file, file.name);
    const said = collisionWord(answer);
    say(word(said.key, said.vars));
  } catch (e) {
    say(e instanceof PaneError ? e.message : word('failed'));
  }
}

// The address, in a field that unfolds under its row (2026-12-15, the owner: no dialog; PS.com's the same)
const geoFold = document.createElement('div');
geoFold.className = 'ps-fold ps-geo';
geoFold.hidden = true;
const geoLabel = labelOf('geoAskLabel', 'label');
geoLabel.className = 'ps-field';
const geoRow = document.createElement('div');
geoRow.className = 'ps-row';
const geoInput = document.createElement('input');
geoInput.type = 'text';
geoInput.name = 'place';
geoInput.className = 'ps-geo-input';
geoInput.placeholder = '北海道河西郡更別村 / 42.65132, 143.18545';
geoInput.autocomplete = 'off';
geoInput.id = 'ps-geo-input';
const geoShowButton = buttonOf('geoShow', 'ps-button ps-small');
geoRow.append(geoInput, geoShowButton);
const geoHint = labelOf('geoHint', 'p');
geoHint.className = 'ps-hint';
// How fine the place found for the address is, and whose data it is: kept until the next search
const geoFound = document.createElement('p');
geoFound.className = 'ps-line ps-geo-found';
geoFound.hidden = true;
const geoFoundCredit = document.createElement('p');
geoFoundCredit.className = 'ps-hint ps-geo-found-credit';
geoFoundCredit.hidden = true;
geoFold.append(geoLabel, geoRow, geoFound, geoFoundCredit, geoHint);
geoOpenButton.setAttribute('aria-expanded', 'false');
geoOpenButton.addEventListener('click', () => {
  geoFold.hidden = !geoFold.hidden;
  geoOpenButton.setAttribute('aria-expanded', String(!geoFold.hidden));
  if (!geoFold.hidden) geoInput.focus();
});
// 背景 ▾ in PS.com's order and words: 録画・写真を開く, カメラを使う, the address, 3DGS, USD, (the 3DGS's
// collision mesh), 背景を外す
backgroundMenu.items.append(chooseLabel, cameraButton, geoOpenButton, geoFold, ...open3D, collisionLabel, geoOffButton);

const linkTo = (href: string, text: string): HTMLAnchorElement => Object.assign(document.createElement('a'), { href, textContent: text, target: '_blank', rel: 'noopener noreferrer' });
function showFound(place: FineAddress | null): void {
  geoFound.hidden = !place;
  geoFoundCredit.hidden = !place;
  if (!place) { geoFound.replaceChildren(); geoFoundCredit.replaceChildren(); return; }
  geoFound.replaceChildren(labelOf(foundLineKey(place), 'span', { title: place.title }));
  if (place.source === 'gsi') {
    geoFoundCredit.replaceChildren(labelOf('addressCreditGsi'), ' (', linkTo(ADDRESS_LINKS.gsi, 'GSI'), ')');
    return;
  }
  const parts: (Node | string)[] = [labelOf('addressCredit'), ' (', linkTo(ADDRESS_LINKS.geolonia, 'Geolonia'), ' / ',
    linkTo(ADDRESS_LINKS.abr, 'ABR'), ' / ', linkTo(ADDRESS_LINKS.ccBy, 'CC BY 4.0'), ')'];
  if (place.level === 'chiban') parts.push(' ／ ', labelOf('addressCreditChiban'), ' (', linkTo(ADDRESS_LINKS.registryMaps, 'geospatial.jp'), ')');
  geoFoundCredit.replaceChildren(...parts);
}
/** The pane's own fetch for the address data, kept as one (the data it fetched is kept with it); never the editor token. */
const plainFetch = globalThis.fetch.bind(globalThis);

async function sendPlace(body: Json): Promise<void> {
  try {
    const answer = await api.post('scene/background-geo', body);
    await showBackground(answer.background ?? null, true);
  } catch (e) {
    say(e instanceof PaneError ? e.message : word('failed'));
  }
}
/**
 * What was typed: numbers go to the hub as they are (it reads them); anything else is an address,
 * looked up here in the browser (address-search.ts), and only the place found goes to the hub.
 */
async function sendTyped(): Promise<void> {
  const typed = geoInput.value;
  showFound(null);
  if (parseLatLon(typed) || !typed.trim()) { await sendPlace({ text: typed }); return; }
  say(word('geoSearching'));
  const { place, problem } = await findFineAddress(typed, plainFetch);
  if (!place) { say(word(problem === 'search-failed' ? 'geoSearchFailed' : 'geoNotFound')); return; }
  showFound(place);
  await sendPlace({ lat: place.lat, lon: place.lon });
}
geoShowButton.addEventListener('click', () => { void sendTyped(); });
geoInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void sendTyped(); } });
geoOffButton.addEventListener('click', () => {
  closeMenus();
  showFound(null);
  // Whatever the background is (a picture, a video, a 3D file, a town, the camera), the hub takes it away
  if (backgroundKey === null) { say(word('backgroundNone')); return; }
  void api.post('scene/background-off', {}).then((answer) => showBackground(answer.background ?? null, true))
    .catch((e: unknown) => say(e instanceof PaneError ? e.message : word('failed')));
});

chooseInput.addEventListener('change', () => {
  const file = chooseInput.files?.[0];
  chooseInput.value = '';
  void sendBackground(file);
});

/** A background file chosen in 背景 ▾: sent, then shown as the hub took it. */
async function sendBackground(file: File | undefined, want?: string): Promise<void> {
  closeMenus();
  if (!file) return;
  try {
    const answer = await api.upload('scene/background', file, file.name, want);
    say(word('backgroundSent', { name: answer.background?.name ?? file.name }));
    await showBackground(answer.background ?? null, true);
  } catch (e) {
    say(e instanceof PaneError ? e.message : word('failed'));
  }
}

// 床を決定: the button in the bar, the corners on the picture, the lengths in the panel over its lower right
const floorStart = document.createElement('span');
floorStart.style.display = 'contents';
const floorPanel = byId<HTMLDivElement>('ps-floor-panel');
const floor = mountFloorUi({
  root: floorPanel,
  startRoot: floorStart,
  overlay,
  api,
  pixelAt: (x, y) => stage.pixelAt(x, y) ?? (shown3D ? canvasPixel(x, y) : null),
  pictureSize: () => backgroundSize ?? (shown3D ? { width: canvas.clientWidth, height: canvas.clientHeight } : null),
  // On a 3D background each corner is the point of the file clicked, sent with the eye
  pointAt: (x, y) => (shown3D ? stage.backgroundPointAt(x, y) : undefined),
  eye: () => stage.backgroundEye(),
  onShown: (shown) => { floorPanel.hidden = !shown; },
  say,
  // 床を表示, the line-up by eye and the fixed points (floor-tools.ts), on a picture
  onStart: () => floorTools?.floorStarted(),
  onDecided: (answer, sent) => floorTools?.floorDecided(answer, sent),
  onByEye: () => floorTools?.byEye() ?? false,
  byEyeOffered: () => Boolean(background && !shown3D),
});
let floorTools: FloorTools | null = null;
floorPicking = () => floor.picking();
canvas.addEventListener('click', (event) => {
  floor.click(event.clientX, event.clientY);
  stageBox.classList.toggle('ps-picking', floor.picking());
});
new MutationObserver(() => stageBox.classList.toggle('ps-picking', floor.picking())).observe(floorPanel, { subtree: true, childList: true, characterData: true, attributes: true });

// 配置 and the hand on the stage (place-ui.ts)
const placeSelect = document.createElement('select');
placeSelect.id = 'ps-place';
// 「配置…」 opens a menu of two steps, the lists then their items (PS.com place-menu.js); the select, hidden, holds the choice
placeSelect.hidden = true;
const placeButton = document.createElement('button');
placeButton.type = 'button';
placeButton.id = 'ps-place-button';
const placeWrap = document.createElement('span');
placeWrap.className = 'ps-place-wrap';
placeWrap.append(placeButton, placeSelect);
// 配置済み: what is placed (place-ui.ts)
const devicesSelect = document.createElement('select');
devicesSelect.id = 'ps-devices';
let playingNow = false;
const place = mountPlaceUi({
  select: placeSelect,
  placeButton,
  devicesSelect,
  api,
  surface: canvas,
  floorPointAt: (x, y) => stage.floorPointAt(x, y),
  pagePointOf: (xy) => stage.pagePointOf(xy),
  stage,
  say,
  // The corners being clicked own the floor's clicks
  busy: () => floor.picking(),
  playing: () => playingNow,
  menuRoot: stageBox,
  onArmed: (armed) => stageBox.classList.toggle('ps-placing', armed),
});
holdingRobot = () => place.holding();

// A LeRobot episode on Hugging Face as a record (lerobot.ts): fetched by this page straight from
// huggingface.co with its own fetch (never the editor's token), the Parquet reader loaded when the
// first one is read; the robot's limits are its bundle's, had as the stage has a bundle
/** The bundle.json of a product of the catalog, had as the stage has a bundle (its joints' limits). */
const bundleOfProduct = async (product: string) => {
  const res = await fetchWithAuth((await resolveBundle(product)).bundleUrl);
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
};
const readDataset = createDatasetReader({
  fetchImpl: (url, init) => globalThis.fetch(url, init),
  parquet: () => import('hyparquet'),
  bundleOf: bundleOfProduct,
});
// A LeRobot folder and an Isaac Lab HDF5 of this computer (local-data.ts): read by this page and sent
// nowhere; hyparquet and jsfive (public domain, with pako) are had when the first file is read
const readLocal = {
  folder: createFolderReader({ parquet: () => import('hyparquet'), bundleOf: bundleOfProduct }),
  isaac: createIsaacReader({ hdf5: () => import('jsfive'), bundleOf: bundleOfProduct }),
};

// 記録 ▾ (records-ui.ts)
const saveMenu = barMenu('records');
// The two saves on the bar, before 記録 ▾, as PS.com's (2026-12-14, the owner)
const saveBar = document.createElement('span');
saveBar.className = 'ps-save-bar';
const records = mountRecordsUi({ saveRoot: saveMenu.items, barRoot: saveBar, api, say, dataset: readDataset, local: readLocal });

// 「比べる…」 in 記録 ▾, its two robots on the stage and its panel over it (compare-ui.ts): where the hub offers it
const compare = mountCompareUi({
  menuRoot: saveMenu.items,
  panel: byId<HTMLDivElement>('ps-compare'),
  api,
  stage,
  scene: () => scene,
  say,
  onStart: closeMenus,
  dataset: readDataset,
  local: readLocal,
});

// この映像をフローに流す (the ps frames node, 2026-12-12; PS.com's 「この絵を配る」): only while a ps frames
// node is deployed, off until the person presses it, red while it is on (feed.ts)
const feedButton = buttonOf('feed', 'ps-feed');
feedButton.id = 'ps-feed';
feedButton.setAttribute('aria-pressed', 'false');
feedButton.hidden = true;
const feedTitle = () => { feedButton.title = word('feedHint'); };
feedTitle();
/** Whether the pane is shown: another sidebar tab selected (the iframe has no size) or the browser tab in the background is not. */
const paneShown = () => canvas.clientWidth > 0 && canvas.clientHeight > 0 && document.visibilityState !== 'hidden';
const feed = createFeed({
  shown: paneShown,
  picture: (o) => stage.picture(o),
  async send(jpeg) {
    const res = await fetchWithAuth(api.url('frames/feed'), { method: 'POST', headers: { 'X-PS-Pane': '1', 'Content-Type': 'image/jpeg' }, body: jpeg });
    if (res.ok) return { ok: true };
    let body: any = null;
    try { body = await res.json(); } catch { body = null; }
    const both = body?.message;
    const text = both && typeof both === 'object' && typeof both[lang()] === 'string' ? both[lang()] : typeof body?.error === 'string' ? body.error : word('failed');
    return { ok: false, reason: typeof body?.reason === 'string' ? body.reason : String(res.status), message: text };
  },
  said: (text) => say(text),
  changed: () => {
    feedButton.hidden = !feed.offered();
    feedButton.setAttribute('aria-pressed', String(feed.on()));
  },
});
feedButton.addEventListener('click', () => {
  feed.setOn(!feed.on());
  if (feed.on()) say(word('feedOn'));
});

bar.append(backgroundMenu.menu, cameraSelect, playback, floorStart, placeWrap, devicesSelect, saveBar, saveMenu.menu, feedButton);
onLang(() => { drawPlayButton(); cameraAria(); void showCameraChoice(); feedTitle(); });

// The tabs under the bar: one per flow tab that has a scene, none with fewer than two (flow-tabs.ts)
const flowTabs = mountFlowTabs({ root: byId<HTMLDivElement>('ps-flows'), api, say });

// 床を表示, the line-up by eye (its icons, ＋／−) and the fixed points: PS.com's video screen (floor-tools.ts)
floorTools = mountFloorTools({
  stage, stageBox, canvas, api, say, startCorners: () => floor.start(),
  media: () => (background && backgroundSize && !shown3D
    ? { element: background, ...backgroundSize, kind: backgroundKey === 'camera' ? 'camera' : background instanceof HTMLVideoElement ? 'video' : 'image' }
    : null),
});
// 床を表示 before 映像配信, as PS.com's bar; then 「エージェントに映像を渡す」 (agent-frames-ui.ts) and
// 「PS.com ログイン」 last (login-ui.ts, 2026-12-15)
feedButton.before(floorTools.barItem);
const agentFrames = mountAgentFramesUi({ after: feedButton, api, say });
const login = mountLoginUi({ bar, api, say });
byId<HTMLDivElement>('ps-bands').prepend(...floorTools.bands);

// ---- the bands (PS.com #video-bands): what plays, the hits, the copies PS.com does not have ----

const bands = byId<HTMLDivElement>('ps-bands');
function drawBands(status: PaneStatus): void {
  const lines: { text: string; error?: boolean }[] = [];
  const playingText = playingLine(status);
  if (playingText) lines.push({ text: playingText });
  for (const text of collisionLines(status)) lines.push({ text, error: true });
  for (const { text } of unsentLines(status)) lines.push({ text, error: true });
  bands.replaceChildren(...(floorTools?.bands ?? []), ...lines.map(({ text, error }) => Object.assign(document.createElement('span'), { textContent: text, className: error ? 'ps-error' : '' })));
}

// ---- what the hub says ----

let scene: PaneScene | null = null;
let deviceIds = '';
/** The things with no size last said (stage.unsizedItems), as JSON. */
let unsizedSaid = '[]';
/** The town's background the scene last showed (its JSON), '' for none. */
let shownTown = '';
/** This page, for the plugin's count of open panes. */
const page = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
/**
 * Whether the agent may have the frames (「エージェントに映像を渡す」 on the bar, kept by the hub, in its
 * status): the hub asks only while it is on, and the pane looks again before drawing.
 */
let sharesFrames = false;
const answers = createPaneAnswers(api, page, {
  allowed: () => sharesFrames,
  // Another sidebar tab selected (the iframe has no size) or the browser tab in the background
  shown: paneShown,
  picture: (o) => stage.picture(o as { states?: { topic: string; payload: Json }[]; maxSide: number }),
});

let toldHowTo = false;
const handlers: PaneHandlers = {
  scene(next) {
    // The first scene: how the hand works on this stage, as PS.com's video screen says it
    if (!toldHowTo) { toldHowTo = true; say(word('howTo')); }
    scene = next as PaneScene;
    const shown = scene;
    floor.setKnownEdges(shown.floor?.edgesM ?? null);
    // PS.com's words: 床を指定する on a picture, 床を決定 on a 3D background
    const kind = (shown.background as { kind?: string } | null | undefined)?.kind;
    floor.setWords(kind === 'splat' || kind === 'usd');
    void showBackground(shown.background ?? null);
    // The floor decided again (here or in another pane): the 3D background's frame, not its file
    if (shown3D && JSON.stringify(shown.floor ?? null) !== frameFloor) void showFrame();
    place.setScene(shown, stage.missing());
    const ids = JSON.stringify(shown.devices.map((d) => d.id));
    void stage.setScene(floorTools?.sceneSeen(shown) as PaneScene ?? shown).then(() => {
      if (scene !== shown) return;
      place.setScene(shown, stage.missing());
      // Things with no size are not drawn (stage.ts): said once each time the list of them changes
      const unsized = stage.unsizedItems();
      if (JSON.stringify(unsized) !== unsizedSaid) {
        unsizedSaid = JSON.stringify(unsized);
        if (unsized.length) say(word('unsizedItems', { n: unsized.length, ids: unsized.join(', ') }));
      }
      // A new set of devices on the empty stage: the orbit camera takes them all in
      // (not on a public background: the town is the view there, and one robot in it is small)
      if (ids !== deviceIds && !shown.camera && shown.background?.kind !== 'geo') stage.fit();
      // On a town's background the eye goes to the first robot instead, when the robots or the town
      // change: 60 m off, it was a few pixels and had to be looked for (2026-12-08)
      const town = shown.background?.kind === 'geo' ? JSON.stringify(shown.background) : '';
      if (town && shown.devices.length && (ids !== deviceIds || town !== shownTown)) stage.focusOn(shown.devices[0].id);
      shownTown = town;
      deviceIds = ids;
    });
  },
  state(m) { stage.applyState(m as { topic: string; payload: Json }); },
  snapshot(messages) {
    if (!messages.length) { stage.clearStates(); return; }
    for (const m of messages) stage.applyState(m as { topic: string; payload: Json });
  },
  status(status) {
    sharesFrames = status.agentFrames === true;
    // A ps frames node deployed (or none): the button shows, and while pressed the picture goes
    feed.setFeed((status as PaneStatus).feed);
    records.setStatus(status as PaneStatus);
    login.setStatus(status as PaneStatus);
    agentFrames.setStatus(status as PaneStatus);
    compare.setStatus(status as PaneStatus);
    setCameraHint(status as PaneStatus);
    flowTabs.setStatus(status);
    drawBands(status as PaneStatus);
    // Nothing is moved by hand while a record plays (as on PS.com's video screen)
    playingNow = Boolean((status as PaneStatus).playing);
    // The robots that hit, red on the stage (and in the agent's frames); none from an older hub
    stage.setCollision(collisionMarks(status as PaneStatus));
    // The robots whose drawing stops before a building of the background (stage.ts solidHold)
    stage.setSolidStops((status as PaneStatus).collision?.stops ?? []);
  },
  drive(marks) { stage.setDriveMarks(marks as Parameters<typeof stage.setDriveMarks>[0]); },
  request(request) { void answers.request(request); },
  cancel(id) { answers.cancel(id); },
};

// In the sidebar the editor sends its token and its language before anything else: the robot list waits for it
if (inEditor) {
  let listed = false;
  listenToEditor(window, handlers, (given, language) => {
    setLang(language);
    token = given;
    if (!listed) { listed = true; void place.refresh(); }
  });
} else {
  // In a window of its own: the editor's kept token, only when this Node-RED knows a user for it
  // (a stale one sent to a Node-RED without adminAuth stops Node-RED)
  void tokenInUse(tokenOf(storage(), adminRoot), adminRoot, globalThis.fetch.bind(globalThis)).then((checked) => {
    token = checked;
    connectComms({ url: commsUrlOf(location, adminRoot), token, handlers });
    void place.refresh();
  });
}

// For checking the page by hand and for the agent (part 2): the stage as it is
(globalThis as any).psPane = { stage, scene: () => scene };
