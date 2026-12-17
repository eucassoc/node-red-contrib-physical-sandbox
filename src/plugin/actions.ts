/**
 * What the pane and the agent both do to the scene, the stream and the records, in one place: the
 * routes (routes.ts) answer the pane with these and the MCP tools (tools/*.ts) call them in
 * process, so a robot placed, a record opened or a save goes by the same rules either way.
 *
 * A refusal is an `Answer`: the HTTP status the route gives it, the words for the person (案内文調)
 * and a reason code for the pane (and the agent).
 *
 * The catalog's manifests and bundle.json files are kept in a small cache that the bundle routes
 * share, and the kind of each robot of the last listing (machine or object) is noted for placing it.
 */
import { autoCatalogName, autoTitle, cleanTitle } from '../core/record-name.js';
import { deviceStem, parseRef } from '../pscom/catalog-client.js';
import { isTopicName } from '../pscom/state.js';
import { boxesFor, sendPlan, sendSteps } from '../pscom/record-send.js';
import { asVersion3, messagesToRecord, type Device } from '../core/stream.js';
import { defaultCacheRoot, readBundleJson, type MachineRow } from '../core/machines.js';
import { filled, Offline, Refused, SignIn, Taken, type Both } from '../core/pscom-client.js';
import { refusalBoth, save, UNSENT_WORDS, type SaveResult } from '../core/unsent.js';
import { Busy, type Hub, type Opened, type Status } from './hub.js';
import { episodeRecord, NoEpisode } from './trials.js';

type Json = Record<string, any>;
type FetchLike = (url: string, init?: any) => Promise<any>;

// What the person is told (案内文調), in both languages: the pane picks one by Node-RED's language, `reason` beside
// each is the code. The agent's tools (tools/*.ts) use the Japanese (WORDS) and add their own English.
export const PLAIN = {
  notJson: { ja: '送られた内容を読み込めませんでした', en: 'The content sent could not be read' },
  tooLarge: { ja: '送られた内容が大きすぎます（20 MB まで）', en: 'The content sent is too large (20 MB at most)' },
  backgroundTooLarge: { ja: '背景のファイルが大きすぎます（50 MB まで）', en: 'The background file is too large (50 MB at most)' },
  notPicture: { ja: '背景には画像（PNG・JPEG・WebP）か動画（MP4・WebM・QuickTime）を選択してください', en: 'Choose an image (PNG, JPEG, WebP) or a video (MP4, WebM, QuickTime) for the background' },
  sceneFileTooLarge: { ja: '3DGS と USD のファイルは 1 GB までです', en: 'A 3DGS or USD file can be 1 GB at most' },
  notSplat: { ja: '3DGS には .ply か .spz のファイルを選択してください', en: 'Choose a .ply or .spz file for a 3DGS' },
  collisionNeedsSplat: { ja: '先に 3DGS の背景を開いてください', en: 'Open a 3DGS background first' },
  notCollisionMesh: { ja: '.collision.glb（glTF のバイナリ）を選んでください', en: 'Choose a .collision.glb (binary glTF)' },
  collisionTooLarge: { ja: '当たりの形のファイルは 200 MB までです', en: 'A collision mesh file can be 200 MB at most' },
  notUsd: { ja: 'USD には .usd・.usda・.usdc・.usdz のファイルを選択してください', en: 'Choose a .usd, .usda, .usdc or .usdz file for a USD' },
  usdRefs: { ja: 'この USD は、ほかのファイル（{files}）を参照しているので開けません。1 つのファイルにまとめて書き出してください', en: 'This USD refers to other files ({files}), so it cannot be opened. Export it as one file' },
  noBackground: { ja: '背景は選択されていません', en: 'No background is chosen' },
  feedNotJpeg: { ja: 'フローに流す映像は JPEG で送ってください', en: 'Send the picture for the flow as a JPEG' },
  feedTooLarge: { ja: 'フローに流す映像が大きすぎます（1 枚 4 MB まで）', en: 'The picture for the flow is too large (4 MB at most)' },
  noFeed: { ja: 'ps frames ノードがデプロイされていないので、映像はフローに流れません', en: 'No ps frames node is deployed, so the picture does not go to the flow' },
  badCameraBackground: { ja: 'カメラの背景は {"on": true} か {"off": true} で指定してください', en: 'Give the camera background as {"on": true} or {"off": true}' },
  badGeoPlace: { ja: '緯度と経度を「42.65132, 143.18545」の形で指定してください', en: 'Give the latitude and longitude as "42.65132, 143.18545"' },
  geoNotFound: { ja: 'この住所は見つかりませんでした。市町村名から入力するか、緯度と経度を入力してください', en: 'The address was not found. Try starting from the municipality, or enter the latitude and longitude' },
  geoSearchFailed: { ja: '住所を検索できませんでした。時間をおいてもう一度お試しいただくか、緯度と経度を入力してください', en: 'The address could not be searched. Please try again later, or enter the latitude and longitude' },
  badFloor: { ja: '床の角 4 つ（映像の上の位置と映像の大きさ）と、角 1→2・角 2→3 の長さ（m）を指定してください', en: 'Give the 4 corners of the floor (positions on the picture, and the size of the picture) and the lengths of edges 1→2 and 2→3 (m)' },
  reversed: { ja: '角の順番が逆です。角 1 から、同じ回り方でもう一度指定してください', en: 'The corners are in the wrong order. Start from corner 1 and give them again in the same direction' },
  newReversed: { ja: '床の角の順番が逆回りです。映像の上で、角 1 から時計回りにもう一度指定してください', en: 'The floor corners go the wrong way round. Click them again on the picture, clockwise from corner 1' },
  flat: { ja: '床の遠近が足りず画角を求められません。カメラをもっと見下ろす位置に置いて、角をもう一度指定してください', en: 'The floor has too little perspective to work out the view. Place the camera higher, looking down, and give the corners again' },
  notPlane: { ja: '床の角 4 つが同じ面に乗っていません。床の上の角を、角 1 から時計回りにもう一度指定してください', en: 'The 4 floor corners are not on one plane. Click corners on the floor again, clockwise from corner 1' },
  badCamera: { ja: 'カメラは intr（fx・fy・cx・cy・width・height・dist）と extr（回転 R の 9 つの数と t の 3 つの数）で指定してください', en: 'Give the camera as intr (fx, fy, cx, cy, width, height, dist) and extr (the 9 numbers of the rotation R and the 3 numbers of t)' },
  cameraNeedsPicture: { ja: 'カメラを合わせるのは、背景が映像（画像・動画・カメラ）のときだけです', en: 'A camera is lined up only on a picture background (a still, a video or a camera)' },
  badFixedSite: { ja: '基準点の場所の情報が正しくありません（映像の画素は含められません）', en: 'The fixed points\' place is not in the expected form (it cannot carry pixels of the picture)' },
  badPlace: { ja: 'ロボットと置く位置（x, y）を指定してください', en: 'Give a robot and where to place it (x, y)' },
  idTaken: { ja: 'その名前はもう使われています。別の名前を指定してください', en: 'That name is already in use. Give another name' },
  noDevice: { ja: 'その名前のロボットはありません', en: 'There is no robot of that name' },
  badRender: { ja: '色は #rrggbb の形（例: #ff8a3d）か、色なし（null）で指定してください', en: 'Give the colour as #rrggbb (for example #ff8a3d), or null for no colour' },
  badRenderKind: { ja: '見た目は kind に "plain"（色なし）か "product"（色あり）、または colorHex に色を指定してください', en: 'Give kind as "plain" (no colour) or "product" (product colours), or a colour in colorHex' },
  noTab: { ja: 'ペインにそのタブはありません', en: 'The pane has no such tab' },
  lastTab: { ja: '最後のタブは消せません', en: 'The last tab cannot be removed' },
  badTabName: { ja: 'タブの名前を文字で指定してください', en: 'Give the tab\'s name as text' },
  badGoto: { ja: 'ロボットと行き先（x, y）を指定してください', en: 'Give a robot and where it goes (x, y)' },
  gotoPlaying: { ja: '再生中は、床をクリックしてロボットを動かせません。再生を停止してから操作してください', en: 'A robot cannot be sent while a record plays. Stop the playback first' },
  gotoItem: { ja: '物は床をクリックしても動きません。「置き直す」で置き場所を変えてください', en: 'An object does not move to a floor click. Use Re-place to move it' },
  noProduct: { ja: 'そのロボットは見つかりませんでした', en: 'That robot was not found' },
  noRecord: { ja: '記録か、PS.com の記録の名前（handle/name）を指定してください', en: 'Give a record, or the name of a PS.com record (handle/name)' },
  nothingSent: { ja: '「位置」か「動き」を選んでください', en: 'Choose Position or Motion' },
  noEpisode: { ja: 'その試験の回は見つかりませんでした', en: 'That episode of a trial was not found' },
  badCollisionMode: { ja: '衝突時は off・notify・stopRobot・stopAll のどれかを指定してください', en: 'Give off, notify, stopRobot or stopAll for what to do on a hit' },
  badAgentFrames: { ja: '「エージェントに映像を渡す」は {"on": true} か {"on": false} で指定してください', en: 'Give "Give the agent the picture" as {"on": true} or {"on": false}' },
  offline: { ja: 'PS.com に接続できませんでした', en: 'PS.com could not be reached' },
  signIn: { ja: 'PS.com にログインしてください', en: 'Sign in to PS.com' },
  notFound: { ja: '記録が見つかりませんでした', en: 'The record was not found' },
  badName: { ja: '名前は英小文字・数字・ハイフン（-）の 2〜39 文字で、先頭と末尾は英小文字か数字にしてください', en: 'A name is 2–39 of a-z, 0-9 and -, starting and ending with a letter or digit' },
  notOwn: { ja: '上書き保存できるのは、ログイン中のアカウントの PS.com の記録だけです', en: 'Only a PS.com record of the signed-in account can be saved over' },
  noPane: { ja: '画面はまだ用意されていません', en: 'The pane is not ready yet' },
  notPane: { ja: 'Physical Sandbox の画面から操作してください', en: 'Use the Physical Sandbox pane for this' },
  busy: { ja: '保存中です。終わるまでお待ちください', en: 'A save is under way. Please wait until it finishes' },
  noUnsent: { ja: 'その名前の PS.com 未保存の記録はありません', en: 'There is no record of that name that is not on PS.com' },
  badSite: { ja: '現地の名前が正しくありません（英数字など 1〜80 文字で、/ + # は使えません）', en: 'The site name is not valid (1–80 characters such as letters and digits; / + # are not allowed)' },
} as const;

/** One of PLAIN's Japanese sentences. */
export type PlainJa = (typeof PLAIN)[keyof typeof PLAIN]['ja'];

/** The Japanese of each (what the tools and the routes' `error` carry). */
export const WORDS = Object.fromEntries(Object.entries(PLAIN).map(([key, both]) => [key, both.ja])) as { [K in keyof typeof PLAIN]: (typeof PLAIN)[K]['ja'] };

/**
 * How a sentence with no English is met. Under the tests (`PS_STRICT_WORDS=1`, set by the npm
 * scripts) it is an error, so a missing English fails a test. At run time the refusal stays the
 * refusal it was (its status, error and reason): it is said in Japanese, and one warning names the
 * sentence (the plugin sets `warn` to Node-RED's log).
 */
export const untranslated = {
  strict: process.env.PS_STRICT_WORDS === '1',
  warn: (message: string): void => { console.warn(message); },
};

/** PLAIN's words whose Japanese is `japanese` (the types keep any other sentence out; see `untranslated`). */
export function plainOf(japanese: string): Both {
  const both = Object.values(PLAIN).find((b) => b.ja === japanese);
  if (both) return both;
  if (untranslated.strict) throw new TypeError(`no English for: ${japanese}`);
  untranslated.warn(`physical-sandbox: no English for: ${japanese}`);
  return { ja: japanese, en: japanese };
}

/** A catalog name (pscom-client.ts NAME). */
export const NAME = /^[a-z0-9][a-z0-9-]{0,37}[a-z0-9]$/;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * An answer other than 200, with the words for the person and a reason code for the pane. The words
 * are one of PLAIN's (given by its Japanese) or a sentence made with both languages; the Japanese is
 * `message`, as the agent's tools show it.
 */
export class Answer extends Error {
  readonly words: Both;
  constructor(readonly status: number, words: PlainJa | Both, readonly reason: string, readonly extra: Json = {}) {
    const both = typeof words === 'string' ? plainOf(words) : words;
    super(both.ja);
    this.words = both;
  }
}

/**
 * [length, width, height] from a bundle's `dimensions`: {lengthM,widthM,heightM} (what psbx and
 * PS.com's page write), an array, or {length,width,height}/{x,y,z}.
 */
function dimensionsOf(bundle: unknown): [number, number, number] | null {
  const own = isObject(bundle) ? bundle.dimensions : undefined;
  const numbers = (list: unknown[]) => (list.length === 3 && list.every((n) => finite(n) && (n as number) > 0) ? list as [number, number, number] : null);
  if (Array.isArray(own)) return numbers(own);
  if (isObject(own)) return numbers([own.lengthM ?? own.length ?? own.x, own.widthM ?? own.width ?? own.y, own.heightM ?? own.height ?? own.z].map(Number));
  return null;
}

/** Whether a bundle draws anything: a link with a visual. The pane draws such a thing by its bundle, as a robot. */
function drawn(bundle: unknown): boolean {
  const links = isObject(bundle) ? bundle.links : undefined;
  return isObject(links) && Object.values(links).some((link) => isObject(link) && Array.isArray(link.visuals) && link.visuals.length > 0);
}

/** A small cache of the catalog's manifests and bundle.json files (a version never changes), by ref. */
class CatalogCache {
  private readonly refs = new Map<string, { at: number; files: Map<string, { ok: boolean; status: number; bytes: Buffer }> }>();
  constructor(private readonly fetchImpl: FetchLike, private readonly maxRefs = 50, private readonly ttlMs = 10 * 60_000) {}

  /** A fetch for one ref: its manifest and bundle.json come from the cache after the first time. */
  fetchFor(ref: string, token: string | undefined): FetchLike {
    return async (url, init) => {
      if (!/\/manifest$|\/bundle\.json$/.test(new URL(url).pathname)) return this.fetchImpl(url, init);
      const key = `${token ?? ''}|${ref}`; // a private robot's files are never given to another account
      let entry = this.refs.get(key);
      if (!entry || Date.now() - entry.at > this.ttlMs) {
        entry = { at: Date.now(), files: new Map() };
        this.refs.set(key, entry);
        while (this.refs.size > this.maxRefs) this.refs.delete(this.refs.keys().next().value!);
      }
      let file = entry.files.get(url);
      if (!file) {
        const res = await this.fetchImpl(url, init);
        const bytes = res.arrayBuffer ? Buffer.from(await res.arrayBuffer()) : Buffer.from(JSON.stringify(await res.json()));
        file = { ok: res.ok, status: res.status, bytes };
        if (res.ok) entry.files.set(url, file);
      }
      const { ok, status, bytes } = file;
      return {
        ok, status,
        json: async () => JSON.parse(bytes.toString('utf8')),
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        headers: { get: () => null },
      };
    };
  }
}

/** What `play` answers: the source played, its messages and length, the robots of the record with none to move. */
export interface PlayAnswer { source: string; count: number; duration: number; unmatched: string[]; status: Status }

export interface ActionOptions {
  cacheRoot?: string;
  fetchImpl?: FetchLike;
}

export interface Actions {
  /** Where robots are found on this machine. */
  readonly roots: { cacheRoot: string; localDirs: string[] };
  /** The catalog and how it is reached. */
  readonly catalog: { catalogBase: string; fetchImpl: FetchLike };
  /** A fetch for one catalog ref, through the cache. */
  catalogFetchFor(ref: string, token: string | undefined): FetchLike;
  /** The kinds of a listing's robots, for placing them later. */
  noteListed(rows: MachineRow[]): void;
  /** A product's bundle.json (local robots, the cache, then the catalog), or null. */
  bundleJson(product: string): Promise<Json | null>;
  /** Place a robot or a box (`{id?, product, xyz, yaw?}`), or move one placed already. */
  place(body: Json): Promise<{ device: Device }>;
  /** Send a placed robot to a floor point by hand (`{id, to: [x, y]}`), as PS.com's floor click (hub.goto). */
  goto(body: Json): Promise<{ kind: 'drive' | 'face'; defaults: boolean; durationS: number; cannot: number }>;
  /** Take a device off the scene (`{id}`). */
  remove(body: Json): { removed: string };
  /**
   * 「色…」 (2e; 色あり, design §14): how a placed device is drawn, kept in its `render`. In one colour
   * (`{id, colorHex: '#rrggbb'}`: `render.colorHex`, and a `kind` of plain or product goes); the colour
   * taken away (`colorHex: null`: the colour only, and `render` with it when nothing else is left in
   * it); 色なし (`{id, kind: 'plain'}`: `render` is `{kind: 'plain'}`); 色あり (`{id, kind: 'product'}`:
   * `render` taken away, as a robot with none is drawn in its product's colours).
   */
  render(body: Json): { device: Device };
  /** Take another site's messages (`{site}`), or the plugin's own with none. */
  setSite(body: Json): { site: string; status: Status };
  /**
   * Open a record and play it (`{record, file?}`, `{ref}` from PS.com, `{trial, episode}` an episode
   * of a trial run on this computer (opened as a file record `<trial> #<n>`), or `{replay: true}`, the
   * record played last again, else the opened one, from the hub's copy), with `loop` and `speed`.
   * The two boxes of PS.com's 記録を開く (`position`, `motion`; each sent unless false; record-send.js),
   * as psbx's stage hub: with the position the stage is stood as the record; with the motion alone
   * what stands stays, and each robot of the record moves one of the same product standing, from
   * where that one was put (`unmatched`: the record's robots with none to move); neither is refused.
   */
  play(body: Json): Promise<PlayAnswer>;
  /** A record of PS.com by its name (`handle/name[:version]`), read and not opened (「比べる」). */
  fetchRecord(ref: unknown): Promise<{ record: Json; ref: string; version: string; latest: string; own: boolean }>;
  /**
   * Save the stream (`{mode: 'new'|'over', name?, title?}`) as hub.recordNow writes it: one save at a
   * time, kept when PS.com cannot be reached. Saved, it is the opened record and the stream is re-based on it.
   */
  save(body: Json): Promise<SaveResult & { skipped: string[] }>;
  /** 「記録を空にする」 (the pane's button and ps_stream_clear): hub.clearStream, after a save under way. */
  clear(): Promise<{ status: Status }>;
}

export function createActions(hub: Hub, opts: ActionOptions = {}): Actions {
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  const roots = { cacheRoot: opts.cacheRoot ?? defaultCacheRoot(), localDirs: hub.settings.localMachineDirs };
  const catalog = { catalogBase: hub.settings.catalogBase, fetchImpl };
  const catalogCache = new CatalogCache(fetchImpl);
  /** The kind of each robot of the last listing (machine or object), for placing it. */
  const listedKinds = new Map<string, MachineRow['kind']>();

  async function bundleJson(product: string): Promise<Json | null> {
    const token = hub.client.bearer();
    return readBundleJson(product, { ...catalog, ...roots, token }, (ref) => catalogCache.fetchFor(ref, token));
  }

  async function place(body: Json): Promise<{ device: Device }> {
    const { id, product, xyz, yaw } = body;
    const productOk = typeof product === 'string' && (parseRef(product) !== null || (isTopicName(product) && !product.includes(':')));
    if (!productOk || !(Array.isArray(xyz) && finite(xyz[0]) && finite(xyz[1])) || (yaw !== undefined && !finite(yaw))) {
      throw new Answer(400, WORDS.badPlace, 'bad-place');
    }
    if (id !== undefined && !isTopicName(id)) throw new Answer(400, WORDS.badPlace, 'bad-place');
    // A third value is the height its feet stand at (a table top; 2026-12-11): it must be a number
    const given = xyz.length >= 3 && xyz[2] !== undefined;
    if (given && !finite(xyz[2])) throw new Answer(400, WORDS.badPlace, 'bad-place');
    const height = given ? xyz[2] as number : null;
    const turn = finite(yaw) ? yaw : 0;

    // An object whose bundle draws something stands as its own shape, as PS.com places one (a
    // device with no type: the pane draws its bundle). Only an object that draws nothing, or whose
    // bundle cannot be read, is an item: a box of its own size (bundle.json's dimensions), else
    // 0.2 m. A robot found nowhere is refused. Asked before the scene is read: from reading it to
    // setScene nothing may wait, or two places at once (or a record opened meanwhile) would write
    // over each other
    const moving = id !== undefined && hub.scene().devices.some((d) => d.id === id);
    let kind = listedKinds.get(product);
    let bundle: Json | null = null;
    if (!moving && kind !== 'machine') {
      try { bundle = await bundleJson(product); } catch { bundle = null; }
      // A robot the listing did not have and that resolves nowhere could never be drawn
      if (!bundle && kind === undefined) throw new Answer(404, WORDS.noProduct, 'no-product');
      kind ??= bundle?.kind === 'object' ? 'object' : 'machine';
    }

    const scene = hub.scene();
    const devices = [...scene.devices];
    const names = { ...scene.names };

    const at = id === undefined ? -1 : devices.findIndex((d) => d.id === id);
    if (at >= 0) {
      // Placed again: moved and turned, keeping its height (unless one is given), roll and pitch
      const held = devices[at];
      const box = held.type === 'item' && Array.isArray((held as Json).shape?.sizeM) ? (held as Json).shape.sizeM[2] / 2 : 0;
      const z = height !== null ? height + box : finite(held.pose?.xyz?.[2]) ? held.pose!.xyz[2] : 0;
      const rpy = held.pose?.rpy ?? [0, 0, 0];
      devices[at] = { ...held, pose: { xyz: [xyz[0], xyz[1], z], rpy: [rpy[0], rpy[1], turn] } };
      hub.setScene({ devices });
      // Moved by hand: it says where it now stands (into the stream, the panes and `ps in`)
      hub.handMoved(id);
      return { device: devices[at] };
    }

    const taken = (name: string) => devices.some((d) => d.id === name) || Object.hasOwn(names, name);
    let newId: string;
    if (id !== undefined) {
      if (taken(id)) throw new Answer(409, WORDS.idTaken, 'id-taken');
      newId = id;
    } else {
      const stem = deviceStem(product);
      let n = 1;
      while (taken(`${stem}-${n}`)) n += 1;
      newId = `${stem}-${n}`;
    }

    // A box is drawn centred on its pose (PS.com devices/view.js): half its height up, it stands on the floor
    const sizeM = kind === 'object' && !drawn(bundle) ? dimensionsOf(bundle) ?? [0.2, 0.2, 0.2] : null;
    const device: Device = {
      id: newId, product, owner: 'viewer', parent: 'site',
      pose: { xyz: [xyz[0], xyz[1], (height ?? 0) + (sizeM ? sizeM[2] / 2 : 0)], rpy: [0, 0, turn] },
      ...(sizeM ? { type: 'item', shape: { sizeM } } : {}),
    };
    devices.push(device);
    names[newId] = newId;
    hub.setScene({ devices, names });
    return { device };
  }

  async function goto(body: Json): Promise<{ kind: 'drive' | 'face'; defaults: boolean; durationS: number; cannot: number }> {
    const { id, to } = body;
    if (typeof id !== 'string' || !(Array.isArray(to) && finite(to[0]) && finite(to[1]))) throw new Answer(400, PLAIN.badGoto, 'bad-goto');
    const answer = await hub.goto(id, [to[0], to[1]]);
    if (!('problem' in answer)) return answer;
    if (answer.problem === 'playing') throw new Answer(409, PLAIN.gotoPlaying, 'playing');
    if (answer.problem === 'item') throw new Answer(409, PLAIN.gotoItem, 'item');
    throw new Answer(404, WORDS.noDevice, 'no-device');
  }

  function remove(body: Json): { removed: string } {
    const { id } = body;
    const scene = hub.scene();
    if (typeof id !== 'string' || !scene.devices.some((d) => d.id === id)) throw new Answer(404, WORDS.noDevice, 'no-device');
    const drop = (table: Record<string, string> = {}) => Object.fromEntries(Object.entries(table).filter(([, to]) => to !== id));
    const streamNames = drop(scene.streamNames);
    hub.setScene({
      devices: scene.devices.filter((d) => d.id !== id),
      names: drop(scene.names),
      streamNames: Object.keys(streamNames).length ? streamNames : undefined,
    });
    return { removed: id };
  }

  function render(body: Json): { device: Device } {
    const { id, colorHex, kind } = body;
    const byKind = Object.hasOwn(body, 'kind');
    if (byKind) {
      if ((kind !== 'plain' && kind !== 'product') || Object.hasOwn(body, 'colorHex')) throw new Answer(400, WORDS.badRenderKind, 'bad-render-kind');
    } else if (!(colorHex === null || (typeof colorHex === 'string' && /^#[0-9a-f]{6}$/i.test(colorHex)))) throw new Answer(400, WORDS.badRender, 'bad-render');
    const scene = hub.scene();
    const at = typeof id === 'string' ? scene.devices.findIndex((d) => d.id === id) : -1;
    if (at < 0) throw new Answer(404, WORDS.noDevice, 'no-device');
    const devices = [...scene.devices];
    const { render: was, ...rest } = devices[at];
    let kept: Json;
    if (kind === 'plain') kept = { kind: 'plain' };
    else if (kind === 'product') kept = {};
    else {
      kept = isObject(was) ? { ...was } : {};
      delete kept.colorHex;
      // A colour takes the place of a kind of look; null takes the colour only
      if (colorHex !== null) {
        if (kept.kind === 'plain' || kept.kind === 'product') delete kept.kind;
        kept.colorHex = colorHex.toLowerCase();
      }
    }
    devices[at] = Object.keys(kept).length ? { ...rest, render: kept } : rest as Device;
    hub.setScene({ devices });
    return { device: devices[at] };
  }

  function setSite(body: Json): { site: string; status: Status } {
    const { site } = body;
    if (site !== undefined && site !== null && !isTopicName(site)) throw new Answer(400, WORDS.badSite, 'bad-site');
    const scene = hub.setSite(typeof site === 'string' ? site : undefined);
    return { site: scene.site, status: hub.status() };
  }

  /** A record of PS.com by its name, refused in the pane's words (and a token PS.com refused forgotten). */
  async function fetchRecord(ref: unknown): Promise<{ record: Json; ref: string; version: string; latest: string; own: boolean }> {
    if (typeof ref !== 'string' || !ref.trim()) throw new Answer(400, WORDS.noRecord, 'bad-ref');
    const asked = ref.trim();
    let got;
    try {
      got = await hub.client.openRecord(asked);
    } catch (e) {
      hub.refreshStatus(); // a token PS.com refused is forgotten
      if (e instanceof Offline) throw new Answer(503, WORDS.offline, 'offline');
      if (e instanceof SignIn) throw new Answer(401, WORDS.signIn, 'sign-in');
      if (e instanceof Refused && e.status === 404) throw new Answer(404, { ja: `${WORDS.notFound}（${asked}）`, en: `${PLAIN.notFound.en} (${asked})` }, 'not-found');
      // A refusal made here carries its own words (a PS.com item that is not a record, a bad name); PS.com's bare codes do not
      if (e instanceof Refused || e instanceof TypeError) throw new Answer(400, e instanceof Refused && e.words ? e.words : PLAIN.noRecord, e instanceof Refused ? e.code : 'bad-ref');
      throw e;
    }
    return { record: got.record, ref: asked.split(':')[0], version: got.version, latest: got.latest, own: got.own };
  }

  /**
   * The record played last (by `play`), with what it is opened as when stood, and the opened record
   * at that time: 再生 plays it again while that is still the opened one (another record opened
   * since: the opened one is played).
   */
  let lastPlayed: { record: Json; source: string; opened: Opened; openedThen: Opened | null } | null = null;

  /** The robots standing that a record's motion can move (not the items), by the names they answer to. */
  function placedRobots(): (Device & { name: string })[] {
    const scene = hub.scene();
    const nameOf = (id: string): string => {
      for (const table of [scene.names, scene.streamNames ?? {}]) {
        const name = Object.keys(table).find((k) => table[k] === id);
        if (name !== undefined) return name;
      }
      return id;
    };
    return scene.devices.filter((d) => d.type !== 'item').map((d) => ({ ...d, name: nameOf(d.id) }));
  }

  async function play(body: Json): Promise<PlayAnswer> {
    const { record, ref, file, loop, speed, replay } = body;
    const position = body.position !== false;
    const motion = body.motion !== false;
    // What is played: the record, the name it is played under, what it is opened as when stood, and
    // whether it is the opened record itself (sent with its motion, it is not stood again)
    let played: { record: Json; source: string; opened: Opened };
    let same = false;
    if (replay === true) {
      // 再生・頭へ: from the hub's copy (PS.com is not asked)
      const opened = hub.openedRecord();
      if (lastPlayed && lastPlayed.openedThen === opened) {
        played = lastPlayed;
      } else if (opened) {
        const source = 'ref' in opened ? `${opened.ref}:${opened.version}` : opened.file;
        played = { record: opened.record, source, opened };
      } else {
        throw new Answer(400, WORDS.noRecord, 'no-record');
      }
      // The record already open: with its motion, the stream, the live recording and the opened record stay as they are
      same = opened !== null && opened.record === played.record;
    } else if (typeof ref === 'string' && ref) {
      // Asked of PS.com before the stage is touched
      const got = await fetchRecord(ref);
      const opened: Opened = { ref: got.ref, version: got.version, latest: got.latest, own: got.own, record: got.record };
      played = { record: got.record, source: `${got.ref}:${got.version}`, opened };
    } else if ('trial' in body) {
      // An episode of a trial in the hub's trial folders (trials.ts), as psbx's stage opens one
      const { trial, episode } = body;
      let got: Json;
      try {
        got = episodeRecord(hub.trialFolders(), trial, episode);
      } catch (e) {
        if (e instanceof NoEpisode) throw new Answer(400, WORDS.noEpisode, 'no-record', { detail: e.message });
        throw e;
      }
      const source = `${trial} #${episode}`;
      played = { record: got, source, opened: { file: source, record: got } };
    } else if (isObject(record)) {
      const source = typeof file === 'string' && file ? file : 'record';
      played = { record, source, opened: { file: source, record } };
    } else {
      throw new Answer(400, WORDS.noRecord, 'no-record');
    }
    if (!position && !motion) throw new Answer(400, WORDS.nothingSent, 'nothing');

    // A dataset's episode says no place: with a robot of its product standing, its motion alone (case A, 2026-12-15)
    const boxes = boxesFor(played.record, placedRobots() as { product?: string }[], { position, motion });
    const steps = sendSteps({ ...boxes, same });
    const how = { loop: loop === true, speed: finite(speed) ? speed : undefined, source: played.source };
    let unmatched: string[] = [];
    let result = { count: 0, duration: 0 };
    if (steps.stand) hub.open(played.record, played.opened);
    if (steps.replay === 'record') {
      result = hub.play(played.record, how);
    } else if (steps.replay === 'standing') {
      let plan;
      try {
        plan = sendPlan(asVersion3(played.record), placedRobots() as Parameters<typeof sendPlan>[1], { position: false, motion: true });
      } catch (e) {
        if (e instanceof TypeError) throw new Answer(400, WORDS.noRecord, 'no-record', { detail: e.message });
        throw e;
      }
      unmatched = plan.unmatched;
      // The record laid is the opened one (2026-12-16, the owner: 記録 ▾ named the one stood before, 比べる
      // took it as A, and a save wrote it and not the motion played): what stands, as the stage would write
      // it, with the motion laid on it and the record's name
      // A stage that cannot be written as a record (its floor is smaller than a record's may be: a strip of
      // tape; a save says so itself): the record laid is the plan, on what stands
      let stage: Json;
      try { stage = messagesToRecord(hub.scene(), []).record; } catch { stage = plan.record as Json; }
      const laid: Json = {
        ...stage,
        ...(typeof played.record?.name === 'string' && played.record.name ? { name: played.record.name } : {}),
        routes: (plan.record as Json | null)?.routes ?? [],
        traces: (plan.record as Json | null)?.traces ?? [],
      };
      // The states are the plan's (read as before): the stage's floor in `laid` is not read back as a record's
      hub.lay(laid, { ...played.opened, record: laid, laid: true }, plan.record as Json);
      result = hub.play(plan.record, how);
    }
    lastPlayed = { ...played, openedThen: hub.openedRecord() };
    return { source: played.source, ...result, unmatched, status: hub.status() };
  }

  async function saveStream(body: Json): Promise<SaveResult & { skipped: string[] }> {
    const { mode, name, title } = body;
    // The name people read is free and may be left out; the catalog name is made for them, as
    // PS.com makes it. One that is given (an agent that wants a readable address) is still checked
    const given = name !== undefined && name !== null && name !== '';
    if (mode === 'new' && given && (typeof name !== 'string' || !NAME.test(name))) throw new Answer(400, WORDS.badName, 'bad-name');
    const typed = cleanTitle(title);
    const words = mode === 'new' ? typed ?? autoTitle(Date.now(), hub.scene().devices) : typed;
    if (mode !== 'new' && mode !== 'over') throw new Answer(400, WORDS.notJson, 'bad-mode');
    try {
      return await hub.exclusiveSave(async () => {
        // Everything is read here, inside the one save at a time: the opened record and its latest
        // version are the ones this save goes over
        const opened = hub.openedRecord();
        let target: { ref: string; mode: 'new' | 'over'; base: string | null };
        if (mode === 'new') {
          target = { ref: given ? name : autoCatalogName(Date.now()), mode: 'new', base: null };
        } else {
          if (!opened || !('ref' in opened) || !opened.own) throw new Answer(409, WORDS.notOwn, 'not-own');
          target = { ref: opened.ref, mode: 'over', base: opened.latest };
        }
        const { record, skipped } = hub.recordNow({ title: words, basedOn: mode === 'new' });
        let result;
        try {
          result = await save(hub.dirs.unsent, hub.sender, record, target);
        } catch (e) {
          if (e instanceof Taken) throw new Answer(409, e.words ?? filled(UNSENT_WORDS.nameTaken, { ref: target.ref }), 'taken');
          if (e instanceof Refused) throw new Answer(e.status >= 400 && e.status < 500 ? e.status : 400, e.words ?? refusalBoth(e), e.code);
          throw e;
        } finally {
          hub.refreshStatus();
        }
        // The saved record is the opened one and the stream is re-based on it, unless another was
        // opened while this one was saved
        if (result.saved && hub.openedRecord() === opened) {
          hub.rebase({ ref: result.ref, version: result.version, latest: result.version, own: true, record });
        }
        if (result.saved) hub.noteSent(result.unsentSend?.sent);
        return { ...result, skipped };
      });
    } catch (e) {
      if (e instanceof Busy) throw new Answer(409, WORDS.busy, 'busy');
      throw e;
    }
  }

  return {
    roots,
    catalog,
    catalogFetchFor: (ref, token) => catalogCache.fetchFor(ref, token),
    noteListed: (rows) => { for (const row of rows) listedKinds.set(row.ref, row.kind); },
    bundleJson,
    place,
    goto,
    remove,
    render,
    setSite,
    play,
    fetchRecord,
    save: saveStream,
    clear: () => hub.afterSaves(() => { hub.clearStream(); return { status: hub.status() }; }),
  };
}
