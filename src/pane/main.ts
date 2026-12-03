/**
 * The pane page: the stage over the background, and the panel beside it (background, floor,
 * robots, playback, saving, PS.com). The same page runs in the editor's sidebar (an iframe the
 * editor forwards the hub's messages to) and in a window of its own (which hears `/comms` itself).
 */
import { adminRootOf, commsUrlOf, connectComms, createApi, createPaneAnswers, listenToEditor, PaneError, tokenInUse, tokenOf, type PaneHandlers } from './comms-client.js';
import { mountFloorUi } from './floor-ui.js';
import { mountPlaceUi } from './place-ui.js';
import { collisionMarks, mountRecordsUi, type PaneStatus } from './records-ui.js';
import { createPaneStage, type GeoFound, type GeoPlace, type PaneScene } from './stage.js';
import { buttonOf, labelOf, lang, say as word, setLang, type WordKey } from './words.js';
import { ADDRESS_LINKS, findFineAddress, foundLineKey, type FineAddress } from './address-search.js';
import { parseLatLon } from '../pscom/geo-frame.js';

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
const stage = createPaneStage(canvas, {
  resolveBundle,
  fetchImpl: fetchWithAuth,
  overlay,
  canOrbit: () => !floorPicking(),
});

// ---- the background ----

let background: HTMLImageElement | HTMLVideoElement | null = null;
let backgroundUrl: string | null = null;
let backgroundKey: string | null = null;
let backgroundSize: { width: number; height: number } | null = null;

function dropBackground(): void {
  background?.remove();
  if (backgroundUrl) URL.revokeObjectURL(backgroundUrl);
  background = null;
  backgroundUrl = null;
  backgroundSize = null;
  stage.setBackground(null, null);
}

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

async function showGeo(place: GeoPlace): Promise<void> {
  dropBackground();
  drawCredit({ town: null, credits: [{ id: 'gsi', href: 'https://maps.gsi.go.jp/development/ichiran.html' }], problem: null });
  say(word('geoLoading'));
  const found = await stage.setGeo(place);
  if (!found) return;   // another place came meanwhile
  drawCredit(found);
  say(found.problem ? word(PROBLEM_WORD[found.problem] ?? 'geoLookupFailed') : word('geoShown', { town: found.town ?? '' }));
}

/** The scene's background, fetched again when it changed (or this pane just sent a new one). */
async function showBackground(bg: PaneScene['background'], force = false): Promise<void> {
  const key = bg ? (bg.kind === 'geo' ? `geo:${bg.lat},${bg.lon},${bg.bearingDeg}` : `${bg.kind}:${bg.name}`) : null;
  if (key === backgroundKey && !force) return;
  backgroundKey = key;
  if (bg?.kind === 'geo') { await showGeo(bg); return; }
  // A picture, or nothing: the public background is taken down
  void stage.setGeo(null);
  drawCredit(null);
  if (!bg) { dropBackground(); return; }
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
  element.className = 'ps-background';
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
  background?.remove();
  if (backgroundUrl) URL.revokeObjectURL(backgroundUrl);
  background = element;
  backgroundUrl = url;
  backgroundSize = size;
  stageBox.prepend(element);
  stage.setBackground(element, size);
}

const backgroundSection = byId<HTMLElement>('ps-background-section');
const backgroundHeading = labelOf('background', 'h2');
const backgroundRow = document.createElement('div');
backgroundRow.className = 'ps-row';
const chooseLabel = labelOf('chooseBackground', 'label');
chooseLabel.className = 'ps-button ps-file';
const chooseInput = document.createElement('input');
chooseInput.type = 'file';
chooseInput.name = 'background';
chooseInput.accept = 'image/png,image/jpeg,image/webp,video/mp4,video/webm,video/quicktime';
chooseLabel.append(chooseInput);
backgroundRow.append(chooseLabel);
const backgroundHint = labelOf('backgroundHint', 'p');
backgroundHint.className = 'ps-hint';
const geoLabel = labelOf('geoLabel', 'label');
const geoRow = document.createElement('div');
geoRow.className = 'ps-row';
const geoInput = document.createElement('input');
geoInput.type = 'text';
geoInput.name = 'place';
geoInput.className = 'ps-geo-input';
geoInput.placeholder = '北海道河西郡更別村 / 42.65132, 143.18545';
geoInput.autocomplete = 'off';
(geoLabel as HTMLLabelElement).htmlFor = 'ps-geo-input';
geoInput.id = 'ps-geo-input';
const geoShowButton = buttonOf('geoShow');
const geoOffButton = buttonOf('geoOff');
geoRow.append(geoInput, geoShowButton, geoOffButton);
const geoHint = labelOf('geoHint', 'p');
geoHint.className = 'ps-hint';
// How fine the place found for the address is, and whose data it is: kept until the next search
const geoFound = document.createElement('p');
geoFound.className = 'ps-line ps-geo-found';
geoFound.hidden = true;
const geoFoundCredit = document.createElement('p');
geoFoundCredit.className = 'ps-hint ps-geo-found-credit';
geoFoundCredit.hidden = true;
const floorRoot = document.createElement('div');
backgroundSection.append(backgroundHeading, backgroundRow, backgroundHint, geoLabel, geoRow, geoFound, geoFoundCredit, geoHint, floorRoot);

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
 * looked up here in the browser by GSI's address search, and only the place found goes to the hub.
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
geoInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') void sendTyped(); });
geoOffButton.addEventListener('click', () => { showFound(null); void sendPlace({ off: true }); });

chooseInput.addEventListener('change', async () => {
  const file = chooseInput.files?.[0];
  chooseInput.value = '';
  if (!file) return;
  try {
    const answer = await api.upload('scene/background', file, file.name);
    say(word('backgroundSent', { name: answer.background?.name ?? file.name }));
    await showBackground(answer.background ?? null, true);
  } catch (e) {
    say(e instanceof PaneError ? e.message : word('failed'));
  }
});

// ---- the floor, the robots, the records ----

const floor = mountFloorUi({
  root: floorRoot,
  overlay,
  api,
  pixelAt: (x, y) => stage.pixelAt(x, y),
  pictureSize: () => backgroundSize,
});
floorPicking = () => floor.picking();
canvas.addEventListener('click', (event) => {
  floor.click(event.clientX, event.clientY);
  stageBox.classList.toggle('ps-picking', floor.picking());
});
new MutationObserver(() => stageBox.classList.toggle('ps-picking', floor.picking())).observe(floorRoot, { subtree: true, childList: true, characterData: true });

const robotsSection = byId<HTMLElement>('ps-robots-section');
robotsSection.append(labelOf('robots', 'h2'));
const placedSection = byId<HTMLElement>('ps-placed-section');
placedSection.append(labelOf('placed', 'h2'));
const place = mountPlaceUi({
  robotsRoot: robotsSection,
  placedRoot: placedSection,
  api,
  dropTarget: canvas,
  floorPointAt: (x, y) => stage.floorPointAt(x, y),
  say,
  // The corners being clicked own the floor's clicks; a robot waiting for its place shows the same cursor
  busy: () => floor.picking(),
  pagePointOf: (xy) => stage.pagePointOf(xy),
  menuRoot: stageBox,
  onArmed: (armed) => stageBox.classList.toggle('ps-placing', armed),
});

const playSection = byId<HTMLElement>('ps-play-section');
playSection.append(labelOf('playback', 'h2'));
const saveSection = byId<HTMLElement>('ps-save-section');
saveSection.append(labelOf('records', 'h2'));
const accountSection = byId<HTMLElement>('ps-account-section');
accountSection.append(labelOf('account', 'h2'));
const records = mountRecordsUi({ playRoot: playSection, saveRoot: saveSection, accountRoot: accountSection, api, say });

// ---- what the hub says ----

let scene: PaneScene | null = null;
let deviceIds = '';
/** This page, for the plugin's count of open panes. */
const page = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
/**
 * Whether this pane's switch 「エージェントに映像を渡す」 shows on (the hub's status sets it, as it
 * sets the switch): the hub asks only while it is on, and the pane looks again before drawing.
 */
let sharesFrames = false;
const answers = createPaneAnswers(api, page, {
  allowed: () => sharesFrames,
  // Another sidebar tab selected (the iframe has no size) or the browser tab in the background
  shown: () => canvas.clientWidth > 0 && canvas.clientHeight > 0 && document.visibilityState !== 'hidden',
  picture: (o) => stage.picture(o as { states?: { topic: string; payload: Json }[]; maxSide: number }),
});

const handlers: PaneHandlers = {
  scene(next) {
    scene = next as PaneScene;
    const shown = scene;
    floor.setKnownEdges(shown.floor?.edgesM ?? null);
    records.setSite(shown.site);
    void showBackground(shown.background ?? null);
    place.setScene(shown, stage.missing());
    const ids = JSON.stringify(shown.devices.map((d) => d.id));
    void stage.setScene(shown).then(() => {
      if (scene !== shown) return;
      place.setScene(shown, stage.missing());
      // A new set of devices on the empty stage: the orbit camera takes them all in
      // (not on a public background: the town is the view there, and one robot in it is small)
      if (ids !== deviceIds && !shown.camera && shown.background?.kind !== 'geo') stage.fit();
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
    records.setStatus(status as PaneStatus);
    // The robots that hit, red on the stage (and in the agent's frames); none from an older hub
    stage.setCollision(collisionMarks(status as PaneStatus));
  },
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
