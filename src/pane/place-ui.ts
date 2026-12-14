/**
 * The hand on the stage, as on PS.com's video screen (video-view.js, 2026-12-03):
 *
 * - 「配置」 in the bar lists the robots (`GET machines`: the catalog, the psbx cache, local
 *   folders); one chosen is put where the floor is clicked next (`POST scene/place`).
 * - A click on a robot (its body, as PS.com picks) picks it: an orange ring at its feet and 「置き直す」 / 「移動」 /
 *   「削除」 beside it. A click away from the robots, or on the one picked again, lets go (2026-12-13:
 *   a floor click used to send it, so only Esc let go).
 * - 「移動」 (only for a robot that drives) starts the move mode: the place under the pointer is shown as
 *   where it would go (a dotted ring and a dotted way from its feet), and each click on the floor sends
 *   it there (`POST scene/goto`: the hub drives it). Esc, the right button or a click on it again ends it.
 * - A drag on a robot carries it, see-through, and puts it down where it is let go; 「置き直す」
 *   carries it under the pointer until the next click. Esc or the right button puts it back.
 * - ← → turn the picked robot 15° where it stands; Delete or Backspace takes it away; Esc and the
 *   right button let go.
 * - 「色…」 (a robot's, not a thing's; 2e and design §14, 2026-12-14) opens 「色なし」, 「色あり」, the eight swatches
 *   of 「比べる」 and a free colour, kept in the robot's `render` (`POST scene/render`): 色なし sends `kind: 'plain'`
 *   (all in the plain look), 色あり `kind: 'product'` (no render: its product's colours, what a robot placed
 *   has), a colour `colorHex` (all in that one colour). 色あり cannot be pressed, and says why, for a robot
 *   whose bundle has no colours. The menu stays open after a choice, as on PS.com.
 * - Nothing is moved by hand while a record plays (as PS.com's video screen: no drag, no keys, no
 *   menu); a floor click then says why.
 *
 * Moving and turning are `POST scene/place` under the robot's own id, at the place and facing it is
 * drawn with now (where it drove to, not where it was first put); removing is `POST scene/remove`.
 */
import type { Api } from './comms-client.js';
import { PaneError } from './comms-client.js';
import { PALETTE, isColour } from './compare-rules.js';
import type { PaneScene } from './stage.js';
import { buttonOf, lang, onLang, say as word, type WordKey } from './words.js';
import { ALL, LOCAL, defaultChoiceOf, isServerList, listChoicesOf, rowsOfList, type ListChoice, type ListWords } from './place-lists.js';

const listWords = (): ListWords => ({ defaultName: word('listDefault'), own: word('listOwn'), records: word('listRecords'), all: word('listAll'), local: word('listLocal') });

type Json = Record<string, any>;

/** `category`, `maker` and `names` (display names in every language): what the 配置 filter searches, when given. */
export interface MachineRow { ref: string; label: string; source: string; kind: string; category?: string; maker?: string; names?: string[]; display?: { ja?: string; en?: string } }

/**
 * The name a robot is listed by, in a language: the catalog's display name in it, else the label
 * the list gave it (the Japanese name first) — PS.com products.js productName.
 */
export function nameIn(row: MachineRow, language: 'ja' | 'en'): string {
  return row.display?.[language] || row.label;
}
/** `xy`: where it stands on the site [m]; `yawDeg`: the way it faces, whole degrees in -180..180. */
export interface PlacedRow { id: string; product: string; note: string | null; xy: [number, number]; yawDeg: number }

/** Degrees a press of ← or → turns a placed robot by (PS.com TURN_STEP). */
export const TURN_STEP_DEG = 15;
/** How far the pointer goes before a press on a robot is a drag [px] (PS.com CLICK_SLOP_PX). */
export const DRAG_SLOP_PX = 5;

const wrapDeg = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** Where a robot comes from (src/core/machines.ts MachineSource), in words. */
const SOURCE_WORDS: Record<string, WordKey> = { catalog: 'sourceCatalog', cache: 'sourceCache', local: 'sourceLocal' };

/** The catalog's categories in words (PS.com catalog.category.*; catalog-names.js's list). */
const CATEGORY_WORDS: Record<string, WordKey> = {
  arm: 'categoryArm', mobile: 'categoryMobile', humanoid: 'categoryHumanoid', quadruped: 'categoryQuadruped', drone: 'categoryDrone',
  'end-effector': 'categoryEndEffector', vehicle: 'categoryVehicle', fixture: 'categoryFixture', figure: 'categoryFigure',
};

/** A category in the pane's language; one the pane has no words for is shown as it is (PS.com app.js categoryLabel). */
export const categoryLabel = (category: string): string => (Object.hasOwn(CATEGORY_WORDS, category) ? word(CATEGORY_WORDS[category]) : category);

/** More robots than this and 配置 has a filter box (PS.com placing.js SEARCH_ABOVE). */
export const SEARCH_ABOVE = 20;

/**
 * Whether a robot answers the filter: every word must be found in its label, its display names,
 * its name (the ref's, without the handle and the version), its maker or its category (the words
 * and the catalog's own), ignoring case — PS.com placing.js matchesQuery.
 */
export function matchesQuery(row: MachineRow, query: string): boolean {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const name = /^[^/]+\/([^:]+)/.exec(row.ref)?.[1] ?? row.ref;
  const text = [row.label, ...(row.names ?? []), name, row.maker, row.category ? categoryLabel(row.category) : null, row.category]
    .filter((part) => typeof part === 'string').join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
}

/** The rows of a `GET machines` answer that can be placed. */
export function machineRows(answer: unknown): MachineRow[] {
  const machines = (answer as Json)?.machines;
  if (!Array.isArray(machines)) return [];
  const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
  return machines
    .filter((m) => m && typeof m.ref === 'string' && m.ref)
    .map((m) => {
      const row: MachineRow = { ref: m.ref, label: typeof m.label === 'string' && m.label ? m.label : m.ref, source: String(m.source ?? ''), kind: String(m.kind ?? 'machine') };
      const category = text(m.category);
      const maker = text(m.maker);
      const names = Array.isArray(m.names) ? m.names.filter((n: unknown) => typeof n === 'string' && n) : [];
      if (category) row.category = category;
      if (maker) row.maker = maker;
      if (names.length) row.names = names;
      const display: { ja?: string; en?: string } = {};
      for (const key of ['ja', 'en'] as const) if (text(m.display?.[key])) display[key] = m.display[key];
      if (Object.keys(display).length) row.display = display;
      return row;
    });
}

/**
 * What a drive answer says on the band (PS.com app.js describePath): that it runs on the default
 * figures, and how many corners it cannot take; '' for nothing.
 */
export function driveWords(answer: unknown): string {
  const a = (answer ?? {}) as Json;
  const lines: string[] = [];
  if (a.defaults === true) lines.push(word('defaultMotion'));
  const cannot = typeof a.cannot === 'number' && a.cannot > 0 ? a.cannot : 0;
  if (cannot > 0) lines.push(word('cannotTurn', { n: cannot }));
  return lines.join(word('sentenceSep'));
}

/** The placed devices of a scene, each with the reason it is not drawn when it is not. */
export function placedRows(scene: PaneScene | null, missing: { deviceId: string; product: string }[] = []): PlacedRow[] {
  if (!scene) return [];
  return scene.devices.map((d) => {
    const product = typeof d.product === 'string' ? d.product : '';
    const lost = missing.some((m) => m.deviceId === d.id);
    const xy: [number, number] = [num(d.pose?.xyz?.[0]), num(d.pose?.xyz?.[1])];
    const yawDeg = wrapDeg(Math.round((num(d.pose?.rpy?.[2]) * 180) / Math.PI));
    return { id: d.id, product, note: lost ? word('notDrawn', { product: product || d.id }) : null, xy, yawDeg };
  });
}

/** What `POST scene/place` is sent for a product put at a floor point (ROS x, y), at a height (a surface's; the floor 0). */
export const placeRequest = (product: string, point: [number, number], height = 0) => ({ product, xyz: [point[0], point[1], height], yaw: 0 });

/**
 * A placed robot put somewhere else (`xy`) or turned (`yawDeg`): `POST scene/place` under its own
 * id, which moves it (src/plugin/actions.ts). What is not given stays as the row has it.
 */
export function moveRequest(row: PlacedRow, to: { xy?: [number, number]; yawDeg?: number; height?: number }) {
  const xy = to.xy ?? row.xy;
  // No height: the hub keeps the one it stands at
  const xyz = to.height === undefined ? [xy[0], xy[1]] : [xy[0], xy[1], to.height];
  return { id: row.id, product: row.product, xyz, yaw: ((to.yawDeg ?? row.yawDeg) * Math.PI) / 180 };
}

/** How near a click has to be to where a robot stands, on the page [px]. */
export const PICK_REACH_PX = 70;

/** The placed robot standing nearest a click on the page, within reach; null when none is. */
export function rowAt(rows: PlacedRow[], at: { x: number; y: number }, pageOf: (xy: [number, number]) => { x: number; y: number } | null): PlacedRow | null {
  let best: PlacedRow | null = null;
  let bestD = PICK_REACH_PX;
  for (const row of rows) {
    const p = pageOf(row.xy);
    if (!p) continue;
    const d = Math.hypot(p.x - at.x, p.y - at.y);
    if (d <= bestD) { best = row; bestD = d; }
  }
  return best;
}

/** The facing after a key: ← turns left (counter-clockwise from above), → right. Null for any other key. */
export function turnedBy(yawDeg: number, key: string): number | null {
  if (key === 'ArrowLeft') return wrapDeg(yawDeg + TURN_STEP_DEG);
  if (key === 'ArrowRight') return wrapDeg(yawDeg - TURN_STEP_DEG);
  return null;
}

/**
 * What a click on the stage does, by what is under it (PS.com video-rules.js clickPlan, 2026-12-13): on a
 * robot it is picked, on the one picked it is let go of; away from every robot the one picked is let go
 * of, on the floor or off it; in the move mode a click on the floor sends the robot there.
 */
export function clickPlan({ hit, selected, moving, floor }: { hit: string | null; selected: string | null; moving: boolean; floor: boolean }): 'pick' | 'clear' | 'send' | 'none' {
  if (hit) return hit === selected ? 'clear' : 'pick';
  if (!selected) return 'none';
  if (moving) return floor ? 'send' : 'none';
  return 'clear';
}

/** What the stage shows of the hand (src/pane/stage.ts). */
export interface HandStage {
  whereIs(id: string): [number, number] | null;
  headingOf(id: string): number | null;
  setPicked(id: string | null): void;
  setHovered(id: string | null): void;
  /** Draw a robot see-through at `xy` (on a surface `height` m high), or back where it was (null). */
  carry(id: string, xy: [number, number] | null, height?: number): void;
  /** Show or hide the robots' paths on the stage (the stage's setPathsShown; PS.com showMachinePath). */
  setPathsShown?(shown: boolean): void;
  /** Bring the eye to a robot (the stage's focusOn); a stage with a fixed camera has none. */
  focusOn?(id: string): boolean;
  /** The device whose body a point of the page is on (the stage's robotAt, PS.com pickMover), or null. */
  robotAt?(clientX: number, clientY: number): string | null;
  /** Where the picked robot would be sent, shown before the click (the stage's setAim); null for none. */
  setAim?(id: string | null, xy: [number, number] | null): void;
  /**
   * The level surface under a point of the page, shown lit (the stage's surfaceAt): ROS [x, y, z] when
   * it is level, `{ level: false }` when it is not; null when the background has no surfaces (it is
   * not a drawn USD), and the floor is used as before.
   */
  surfaceAt?(clientX: number, clientY: number, radiusM?: number | null): { level: boolean; xyz?: [number, number, number]; fits?: boolean } | null;
  /** Stop showing the surface lit. */
  clearSurface?(): void;
  /** How far a robot reaches out from where it stands, over the floor [m]; null when not known. */
  footprintOf?(id: string): number | null;
  /** Whether a robot drives (its bundle's locomotion: an arm bolted down does not); null while it is not drawn yet. */
  drives?(id: string): boolean | null;
  /** Whether a robot's bundle has its product's colours (for 色あり); null while it is not drawn yet. */
  hasProductLook?(id: string): boolean | null;
}

/** A robot's look in 「色…」: 色なし, 色あり, or a colour (`#rrggbb`). */
type Choice = 'plain' | 'product' | string;

/** The look a device's `render` gives (design §14): a colour, `kind: 'plain'` 色なし, else (none too) 色あり. */
export function choiceOf(render: unknown): Choice {
  const r = render as Json | null | undefined;
  if (isColour(r?.colorHex)) return String(r!.colorHex).toLowerCase();
  return r?.kind === 'plain' ? 'plain' : 'product';
}

/** Where a robot would be put: a floor point, and the height of the surface it is on (none: the floor). */
type Spot = { xy: [number, number]; height?: number };

export interface PlaceUi {
  setScene(scene: PaneScene, missing: { deviceId: string; product: string }[]): void;
  refresh(): Promise<void>;
  /** A robot is held by the pointer (pressed on, or carried): the camera does not turn now. */
  holding(): boolean;
  /** Let go of everything: what was picked, a carry (put back), a placing. */
  cancel(): void;
  /** 配置's filter box, laid in the bar before 配置: shown only when the list is long (PS.com #video-robot-filter). */
  filter: HTMLInputElement;
  /** The list 配置 shows (place-lists.ts), laid in the bar before the filter (PS.com #video-list). */
  listSelect: HTMLSelectElement;
  /** The button that hides and shows the robots' paths on the stage (PS.com menu.hideMachinePath / showMachinePath). */
  pathToggle: HTMLButtonElement;
}

export function mountPlaceUi(opts: {
  /** 「配置」 in the bar. */
  select: HTMLSelectElement;
  /** 「配置済み」 in the bar: the robots placed; one chosen is picked and looked at (2026-12-08). */
  devicesSelect?: HTMLSelectElement;
  api: Api;
  /** What the pointer acts on (the stage's canvas). */
  surface: HTMLElement;
  floorPointAt: (clientX: number, clientY: number) => [number, number] | null;
  /** Where a floor point (ROS [x, y]) is on the page: what a click on a robot is told by. */
  pagePointOf: (xy: [number, number]) => { x: number; y: number } | null;
  stage: HandStage;
  say: (text: string, title?: string) => void;
  /** Whether the floor's clicks belong to something else now (the corners being picked). */
  busy?: () => boolean;
  /** Whether a record plays now: nothing is moved by hand then. */
  playing?: () => boolean;
  /** What the picked robot's menu is laid in (the stage's box). */
  menuRoot?: HTMLElement;
  /** The stage's cursor: a robot waits for its place (placing or carrying). */
  onArmed?: (armed: boolean) => void;
}): PlaceUi {
  const { api, select, surface, stage } = opts;
  const playing = () => opts.playing?.() === true;
  const fail = (e: unknown) => opts.say(e instanceof PaneError ? e.message : word('failed'));

  // ---- 配置 ----

  let machines: MachineRow[] = [];
  let offline = false;
  // The list 配置 shows (place-lists.ts): its choices, the one open, and its items (a PS.com list's, or the pane's own id)
  let choices: ListChoice[] = listChoicesOf(null, listWords());
  let openId = ALL;
  let opened: Json[] | string = ALL;
  const listSelect = document.createElement('select');
  listSelect.id = 'ps-place-list';
  listSelect.addEventListener('change', () => {
    listSelect.blur?.();
    void openList(listSelect.value).then(drawSelect);
  });
  function drawLists(): void {
    choices = choices.map((c) => ({ ...c, label: relabel(c) }));
    listSelect.replaceChildren(...choices.map((c) => Object.assign(document.createElement('option'), { value: c.id, textContent: c.label })));
    listSelect.value = openId;
    listSelect.setAttribute('aria-label', word('placeList'));
  }
  function relabel(c: ListChoice): string {
    const w = listWords();
    if (c.id === ALL) return w.all;
    if (c.id === LOCAL) return w.local;
    if (c.id === 'auto:own') return w.own;
    if (c.id === 'auto:records') return w.records;
    return c.label;
  }
  async function openList(id: string): Promise<void> {
    if (!isServerList(id)) { openId = id; opened = id; return; }
    try {
      const answer = await api.get(`lists/${id}`);
      openId = id;
      opened = Array.isArray(answer?.items) ? answer.items : [];
    } catch {
      opts.say(word('listUnreadable'));
      listSelect.value = openId;
    }
  }
  onLang(drawLists);
  // 名前やカテゴリで絞り込む: there only when the list is long; it narrows every group (PS.com fillRobots)
  const filter = document.createElement('input');
  filter.type = 'search';
  filter.id = 'ps-place-filter';
  filter.hidden = true;
  filter.addEventListener('input', () => drawSelect());
  function drawSelect(): void {
    filter.placeholder = word('placeFilter');
    filter.setAttribute('aria-label', word('placeFilter'));
    const { rows, unavailable } = rowsOfList(opened, machines);
    const everything = openId === ALL;
    // Everything: the filter only when long, as before lists. A list: always, and it also finds the rest of the catalog
    const searchable = everything ? machines.length > SEARCH_ABOVE : true;
    filter.hidden = !searchable;
    // A query typed before the box went is dropped with it
    if (!searchable) filter.value = '';
    const keep = select.value;
    const prompt = document.createElement('option');
    prompt.value = '';
    prompt.textContent = word('placePrompt');
    const groups = new Map<string, HTMLOptGroupElement>();
    const listLabel = choices.find((c) => c.id === openId)?.label ?? '';
    const shown = everything ? rows : [
      ...rows.map((row) => ({ ...row, source: 'pane:list' })),
      // 「カタログから」: what the filter finds outside the list (PS.com placing.js listGroups)
      ...(filter.value.trim() ? machines.filter((m) => !rows.some((r) => r.ref === m.ref)).map((m) => ({ ...m, source: 'pane:more' })) : []),
    ];
    for (const row of shown) {
      if (!matchesQuery(row, filter.value)) continue;
      let group = groups.get(row.source);
      if (!group) {
        group = document.createElement('optgroup');
        group.label = row.source === 'pane:list' ? listLabel
          : row.source === 'pane:more' ? word('listFromCatalog')
          : Object.hasOwn(SOURCE_WORDS, row.source) ? word(SOURCE_WORDS[row.source]) : row.source;
        groups.set(row.source, group);
      }
      const option = document.createElement('option');
      option.value = row.ref;
      option.textContent = nameIn(row, lang());
      // The category beside the ref, on the pointer (PS.com lists by name only, and finds by category)
      option.title = row.category ? `${row.ref} · ${categoryLabel(row.category)}` : row.ref;
      group.append(option);
    }
    select.replaceChildren(prompt, ...groups.values());
    select.value = [...select.options].some((o) => o.value === keep) ? keep : '';
    select.title = offline ? word('robotsOffline')
      : !everything && rows.length === 0 ? word('listEmpty')
      : unavailable ? word('listUnavailable', { n: unavailable })
      : machines.length ? '' : word('robotsNone');
    select.setAttribute('aria-label', word('place'));
  }
  onLang(drawSelect);

  // ---- 配置済み: what is placed (not "robots": it will not always be one). On a town's background one is a few pixels, and had to be looked for ----

  const devicesSelect = opts.devicesSelect ?? null;
  function drawDevices(): void {
    if (!devicesSelect) return;
    const option = (value: string, text: string, disabled = false) => Object.assign(document.createElement('option'), { value, textContent: text, disabled });
    const labelOf = (row: PlacedRow) => {
      // A placed product may be named without its version (physical-sandbox/g1 for physical-sandbox/g1:1)
      const bare = (ref: string) => ref.replace(/:\d+$/, '');
      const listed = machines.find((m) => m.ref === row.product || bare(m.ref) === bare(row.product));
      const name = listed ? nameIn(listed, lang()) : undefined;
      return name && name !== row.id ? `${name}（${row.id}）` : row.id;
    };
    devicesSelect.replaceChildren(
      option('', word('devicesPrompt')),
      ...(rows.length ? rows.map((row) => option(row.id, labelOf(row))) : [option('', word('devicesNone'), true)]),
    );
    devicesSelect.value = '';
    devicesSelect.setAttribute('aria-label', word('devices'));
  }
  onLang(drawDevices);
  devicesSelect?.addEventListener('change', () => {
    const id = devicesSelect.value;
    devicesSelect.value = '';
    devicesSelect.blur();
    if (!id || !rowOf(id)) return;
    // Picked as a click on it picks it; its menu comes up where it is drawn, so it can be sent or re-placed from here
    cancel();
    stage.focusOn?.(id);
    const where = stage.whereIs(id);
    const at = where ? opts.pagePointOf(where) : null;
    const box = surface.getBoundingClientRect();
    pick(id, at ? { x: box.left + at.x, y: box.top + at.y } : { x: box.left + box.width / 2, y: box.top + box.height / 2 });
    opts.say(playing() ? '' : word(canMove(id) ? 'picked' : 'pickedStill'));
  });

  async function refresh(): Promise<void> {
    let answer: Json;
    try {
      answer = await api.get('machines');
    } catch (e) {
      fail(e);
      return;
    }
    offline = answer.offline === true;
    machines = machineRows(answer);
    // The lists: the account's (signed in), then the pane's own two; the one open stays open where it still is
    let lists: Json | null = null;
    try { lists = await api.get('lists'); } catch { lists = null; }
    const firstTime = choices.length <= 2 && openId === ALL;
    choices = listChoicesOf(lists, listWords());
    const wanted = !firstTime && choices.some((c) => c.id === openId) ? openId : defaultChoiceOf(choices);
    await openList(wanted);
    drawLists();
    drawDevices();
    drawSelect();
    if (offline) opts.say(word('robotsOffline'));
  }

  // ---- what is picked, carried, placed ----

  let rows: PlacedRow[] = [];
  let picked: string | null = null;
  /** A robot carried: by a drag (`drag`) or after 置き直す (until the next click). */
  let carrying: { id: string; by: 'drag' | 'menu'; at: Spot | null } | null = null;
  /** A press on a robot that may become a drag. */
  let pressed: { id: string; x: number; y: number } | null = null;
  let pressedAt: { x: number; y: number } | null = null;
  /** A press that ended a drag (or a cancelled one): its click is not a click. */
  let swallowClick = false;

  const rowOf = (id: string | null): PlacedRow | null => rows.find((r) => r.id === id) ?? null;
  /** The rows where each robot is drawn now (a drive moves it from where it was put). */
  const drawnRows = (): PlacedRow[] => rows.map((r) => {
    const xy = stage.whereIs(r.id);
    return xy ? { ...r, xy } : r;
  });
  /**
   * The placed thing a point of the page is on: the one whose body is there, as PS.com picks
   * (the stage's cylinder), else the one standing nearest within reach — a robot that could not
   * be drawn has no body, and one on a town's background is a few pixels.
   */
  const robotAt = (x: number, y: number): PlacedRow | null => rowOf(stage.robotAt?.(x, y) ?? null) ?? rowAt(drawnRows(), { x, y }, opts.pagePointOf);
  /** Where a robot is drawn now, and its facing in degrees. */
  function nowOf(row: PlacedRow): PlacedRow {
    const xy = stage.whereIs(row.id) ?? row.xy;
    const heading = stage.headingOf(row.id);
    return { ...row, xy, yawDeg: heading === null ? row.yawDeg : (heading * 180) / Math.PI };
  }

  const menu = document.createElement('div');
  menu.className = 'ps-pick-menu';
  menu.hidden = true;
  const menuReplace = buttonOf('replace', 'ps-button');
  const menuMove = buttonOf('moveTo', 'ps-button');
  const menuRemove = buttonOf('removePlaced', 'ps-button ps-danger');
  const menuColour = buttonOf('colourMenu', 'ps-button');
  // 色…: 色なし, 色あり, the swatches of 「比べる」 and any colour, under the menu's buttons
  const palette = document.createElement('div');
  palette.className = 'ps-pick-palette';
  palette.hidden = true;
  const colourNone = buttonOf('colourNone', 'ps-button ps-small');
  const colourProduct = buttonOf('colourProduct', 'ps-button ps-small');
  /** Why 色あり cannot be pressed, under the colours while it cannot. */
  const colourNote = document.createElement('span');
  colourNote.className = 'ps-pick-note';
  colourNote.hidden = true;
  const swatches = PALETTE.map((colour) => {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'ps-compare-swatch';
    swatch.dataset.colour = colour;
    swatch.style.background = colour;
    swatch.setAttribute('aria-label', colour);
    swatch.title = colour;
    return swatch;
  });
  const freeColour = document.createElement('input');
  freeColour.type = 'color';
  function drawFreeColour(): void {
    freeColour.setAttribute('aria-label', word('compareFreeColour'));
    freeColour.title = word('compareFreeColour');
  }
  drawFreeColour();
  onLang(drawFreeColour);
  palette.append(colourNone, colourProduct, ...swatches, freeColour, colourNote);
  menu.append(menuReplace, menuMove, menuColour, menuRemove, palette);
  (opts.menuRoot ?? surface.parentElement)?.append(menu);

  const armed = () => carrying !== null || select.value !== '';
  const showArmed = () => opts.onArmed?.(armed());

  function showMenu(at: { x: number; y: number }): void {
    if (playing()) { menu.hidden = true; return; }
    // 「移動」 only for one that drives: an arm bolted down, or a thing, has nowhere to go
    menuMove.hidden = !(picked && canMove(picked));
    menuColour.hidden = !(picked && !isItem(picked));
    palette.hidden = true;
    menu.hidden = false;
    // Beside the click, kept inside the stage; over it in the lower part of the picture (PS.com showPickMenu)
    const box = (menu.parentElement ?? surface).getBoundingClientRect();
    const left = at.x - box.left + 14;
    const y = at.y - box.top;
    const top = y > box.height * 0.6 ? y - menu.offsetHeight - 14 : y + 14;
    menu.style.left = `${Math.max(8, Math.min(left, box.width - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(top, box.height - menu.offsetHeight - 8))}px`;
  }

  let aimed = false;
  /** Show where the picked robot would go (`xy`), or nothing. */
  function aim(xy: [number, number] | null): void {
    if (!xy && !aimed) return;
    aimed = xy !== null;
    stage.setAim?.(xy ? picked : null, xy);
  }

  /** The move mode: the robot whose menu's 「移動」 was pressed, until it is let go of. */
  let moving: string | null = null;
  const isMoving = (): boolean => moving !== null && moving === picked;
  /** Whether a floor click can send it: a robot (not a thing) that drives. One not drawn yet is taken to. */
  const canMove = (id: string): boolean => rowOf(id) !== null && !isItem(id) && stage.drives?.(id) !== false;

  function pick(id: string | null, at?: { x: number; y: number }): void {
    if (id !== picked) aim(null);
    moving = null;
    picked = id;
    stage.setPicked(id);
    if (id && at) showMenu(at);
    else menu.hidden = true;
  }

  /** Put a carried robot back where it was drawn before. */
  function dropCarry(): void {
    hideSurface();
    if (!carrying) return;
    stage.carry(carrying.id, null);
    carrying = null;
    showArmed();
  }

  function cancel(): void {
    dropCarry();
    pressed = null;
    if (select.value) { select.value = ''; showArmed(); }
    pick(null);
  }

  /**
   * Where a robot would be put by a point of the page: on a drawn USD the level surface under it (a
   * table top as well as the floor), shown lit; 'notLevel' when what is there is not level; else the
   * floor point, or null off the floor.
   */
  let surfaceShown = false;
  function spotAt(x: number, y: number): Spot | 'notLevel' | null {
    // A robot carried is lit yellow where it would stick out; one not placed yet has no size here
    const radius = carrying ? stage.footprintOf?.(carrying.id) ?? null : null;
    const found = stage.surfaceAt?.(x, y, radius) ?? null;
    if (found === null) {
      const xy = opts.floorPointAt(x, y);
      return xy ? { xy } : null;
    }
    surfaceShown = true;
    if (!found.level || !found.xyz) return 'notLevel';
    return { xy: [found.xyz[0], found.xyz[1]], height: found.xyz[2] };
  }
  function hideSurface(): void {
    if (!surfaceShown) return;
    surfaceShown = false;
    stage.clearSurface?.();
  }

  async function move(row: PlacedRow, to: { xy?: [number, number]; yawDeg?: number; height?: number }): Promise<boolean> {
    try {
      await api.post('scene/place', moveRequest(nowOf(row), to));
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }

  async function putDown(spot: Spot): Promise<void> {
    const held = carrying;
    if (!held) return;
    const row = rowOf(held.id);
    carrying = null;
    showArmed();
    hideSurface();
    const to = spot.height === undefined ? { xy: spot.xy } : { xy: spot.xy, height: spot.height };
    if (row && (await move(row, to))) opts.say(word('replaced', { name: row.id }));
    // The scene and its state have come (or the move failed): the robot is drawn from them again
    stage.carry(held.id, null);
  }

  async function remove(id: string): Promise<void> {
    if (picked === id) pick(null);
    try {
      await api.post('scene/remove', { id });
    } catch (e) {
      fail(e);
    }
  }

  async function sendTo(id: string, to: [number, number]): Promise<void> {
    try {
      const answer = await api.post('scene/goto', { id, to });
      opts.say(driveWords(answer));
    } catch (e) {
      fail(e);
    }
  }

  menuReplace.addEventListener('click', () => {
    const id = picked;
    menu.hidden = true;
    aim(null);
    if (!id || playing()) return;
    carrying = { id, by: 'menu', at: null };
    showArmed();
    opts.say(word('replaceHint'));
  });
  menuMove.addEventListener('click', () => {
    const id = picked;
    menu.hidden = true;
    if (!id || playing() || !canMove(id)) return;
    moving = id;
    opts.say(word('moving'));
  });
  /** Whether the picked robot can be drawn in its product's colours: not when the stage says its bundle has none. */
  const canProduct = (): boolean => !(picked && stage.hasProductLook?.(picked) === false);
  /** The choice shown pressed: 色なし, 色あり or a colour; a robot with no product colours looks as 色なし does. */
  function pressChoice(choice: Choice): void {
    const shown = choice === 'product' && !canProduct() ? 'plain' : choice;
    colourNone.setAttribute('aria-pressed', String(shown === 'plain'));
    colourProduct.setAttribute('aria-pressed', String(shown === 'product'));
    for (const swatch of swatches) swatch.setAttribute('aria-pressed', String(swatch.dataset.colour === shown));
  }
  /** 色あり offered, or not and why. */
  function drawProduct(): void {
    const can = canProduct();
    colourProduct.disabled = !can;
    colourProduct.title = can ? '' : word('colourNoProduct');
    // As on PS.com: the reason is in its name too
    if (can) colourProduct.removeAttribute('aria-label');
    else colourProduct.setAttribute('aria-label', lang() === 'ja' ? `${word('colourProduct')}（${word('colourNoProduct')}）` : `${word('colourProduct')} (${word('colourNoProduct')})`);
    colourNote.textContent = word('colourNoProduct');
    colourNote.hidden = can;
  }
  onLang(drawProduct);
  /** Show the picked robot's look as chosen: its button or swatch pressed, the free colour at its colour. */
  function drawPalette(): void {
    const choice = picked ? choiceOfDevice.get(picked) ?? 'product' : 'product';
    drawProduct();
    pressChoice(choice);
    if (isColour(choice)) freeColour.value = choice;
  }
  async function choose(choice: Choice): Promise<void> {
    const id = picked;
    if (!id || playing() || isItem(id)) return;
    if (choice === 'product' && !canProduct()) return;
    if (choice !== 'plain' && choice !== 'product' && !isColour(choice)) return;
    // As on PS.com: the menu and the colours stay open so another can be tried; the one chosen shows
    // pressed at once (the scene that comes back says the same)
    const chosen = choice === 'plain' || choice === 'product' ? choice : choice.toLowerCase();
    pressChoice(chosen);
    try {
      await api.post('scene/render', chosen === 'plain' || chosen === 'product' ? { id, kind: chosen } : { id, colorHex: chosen });
    } catch (e) {
      fail(e);
    }
  }
  menuColour.addEventListener('click', () => {
    if (!picked || playing()) return;
    drawPalette();
    palette.hidden = !palette.hidden;
  });
  colourNone.addEventListener('click', () => { void choose('plain'); });
  colourProduct.addEventListener('click', () => { void choose('product'); });
  for (const swatch of swatches) swatch.addEventListener('click', () => { if (swatch.dataset.colour) void choose(swatch.dataset.colour); });
  // Once the colour is chosen (the browser's picker closed), not at each step of choosing it
  freeColour.addEventListener('change', () => { void choose(freeColour.value); });

  menuRemove.addEventListener('click', () => {
    menu.hidden = true;
    if (picked && !playing()) void remove(picked);
  });

  select.addEventListener('change', () => {
    select.blur?.();
    if (select.value) {
      dropCarry();
      aim(null);
      pick(null);
      opts.say(word('clickFloor'));
    }
    showArmed();
  });

  // ---- the pointer ----

  // Taken before the stage's own handlers (capture on the stage's box): a press on a robot holds it, so the camera stays
  const onDown = (event: MouseEvent) => {
    if (event.target !== surface) return;
    pressedAt = { x: event.clientX, y: event.clientY };
    if (event.button !== 0 || opts.busy?.() || armed() || playing()) { pressed = null; return; }
    const hit = robotAt(event.clientX, event.clientY);
    pressed = hit ? { id: hit.id, x: event.clientX, y: event.clientY } : null;
  };
  (surface.parentElement ?? surface).addEventListener('pointerdown', onDown as EventListener, true);

  surface.addEventListener('pointermove', (event: MouseEvent) => {
    const at = (): [number, number] | null => opts.floorPointAt(event.clientX, event.clientY);
    if (pressed && !carrying && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > DRAG_SLOP_PX) {
      carrying = { id: pressed.id, by: 'drag', at: null };
      pick(pressed.id);
      showArmed();
    }
    if (carrying) {
      const spot = spotAt(event.clientX, event.clientY);
      if (spot && spot !== 'notLevel') {
        carrying.at = spot;
        if (spot.height === undefined) stage.carry(carrying.id, spot.xy);
        else stage.carry(carrying.id, spot.xy, spot.height);
      }
      stage.setHovered(null);
      aim(null);
      return;
    }
    // 配置: the surface it would be put on is shown lit
    if (select.value && !opts.busy?.()) { spotAt(event.clientX, event.clientY); return; }
    hideSurface();
    if (opts.busy?.()) { aim(null); return; }
    const over = robotAt(event.clientX, event.clientY);
    stage.setHovered(over?.id ?? null);
    // In the move mode with the pointer on the floor: a click here sends it, so show where (PS.com updateMoveAim)
    const sendable = isMoving() && picked !== null && canMove(picked) && !playing() && !over && !select.value;
    aim(sendable ? at() : null);
  });
  surface.addEventListener('pointerleave', () => { aim(null); hideSurface(); });

  surface.addEventListener('pointerup', (event: MouseEvent) => {
    const was = pressed;
    pressed = null;
    if (!was) return;
    if (carrying?.by === 'drag') {
      swallowClick = true;
      const here = spotAt(event.clientX, event.clientY);
      const spot = here && here !== 'notLevel' ? here : carrying.at;
      if (spot) void putDown(spot);
      else dropCarry();
    }
  });

  surface.addEventListener('click', async (event: MouseEvent) => {
    if (swallowClick) { swallowClick = false; return; }
    if (opts.busy?.()) return;
    // A drag that turned the camera ends in a click too: only a click that stayed put acts
    if (pressedAt && Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) > DRAG_SLOP_PX) return;
    const point = opts.floorPointAt(event.clientX, event.clientY);
    // 配置: the chosen robot goes where the floor is clicked
    if (select.value) {
      const product = select.value;
      const spot = spotAt(event.clientX, event.clientY);
      if (spot === 'notLevel') { opts.say(word('notLevel')); return; }
      if (!spot) { opts.say(word('offFloor')); return; }
      select.value = '';
      showArmed();
      hideSurface();
      opts.say('');
      try { await api.post('scene/place', placeRequest(product, spot.xy, spot.height ?? 0)); } catch (e) { fail(e); }
      return;
    }
    // 置き直す: the carried robot is put down here
    if (carrying) {
      const spot = spotAt(event.clientX, event.clientY);
      if (spot === 'notLevel') { opts.say(word('notLevel')); return; }
      if (!spot) { opts.say(word('offFloor')); return; }
      await putDown(spot);
      return;
    }
    const hit = robotAt(event.clientX, event.clientY);
    const plan = clickPlan({ hit: hit?.id ?? null, selected: picked, moving: isMoving(), floor: point !== null });
    if (plan === 'pick' && hit) {
      pick(hit.id, { x: event.clientX, y: event.clientY });
      opts.say(playing() ? '' : word(canMove(hit.id) ? 'picked' : 'pickedStill'));
      return;
    }
    if (plan === 'send' && picked && point) {
      if (playing()) { opts.say(word('gotoPlaying')); return; }
      // The mode stays: the next click on the floor sends it on from there
      aim(null);
      if (canMove(picked)) await sendTo(picked, point);
      return;
    }
    if (plan === 'clear') { pick(null); opts.say(''); }
  });

  // The right button is AR's cancel (PS.com onContextMenu): it puts a carried robot back and lets go
  surface.addEventListener('contextmenu', (event: MouseEvent) => {
    event.preventDefault();
    cancel();
    opts.say('');
  });

  surface.ownerDocument?.addEventListener('keydown', async (event: KeyboardEvent) => {
    if ((event.target as HTMLElement | null)?.closest?.('input, select, textarea, dialog')) return;
    if (event.key === 'Escape') {
      if (picked || carrying || select.value) { cancel(); opts.say(''); }
      return;
    }
    const row = rowOf(picked);
    if (!row || playing() || carrying) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      await remove(row.id);
      return;
    }
    const now = nowOf(row);
    const yawDeg = turnedBy(now.yawDeg, event.key);
    if (yawDeg === null) return;
    event.preventDefault();
    await move(row, { yawDeg });
  });

  let items = new Set<string>();
  const isItem = (id: string) => items.has(id);
  /** Each placed robot's look as its `render` says: a colour (lower case), 色なし, else 色あり. */
  let choiceOfDevice = new Map<string, Choice>();

  function setScene(scene: PaneScene, missing: { deviceId: string; product: string }[]): void {
    rows = placedRows(scene, missing);
    drawDevices();
    items = new Set(scene.devices.filter((d) => d.type === 'item').map((d) => d.id));
    choiceOfDevice = new Map(scene.devices.map((d): [string, Choice] => [d.id, choiceOf(d.render)]));
    // What was picked or carried is gone (removed, or another record opened): nothing waits any more
    if (picked !== null && !rowOf(picked)) pick(null);
    if (carrying && !rowOf(carrying.id)) { carrying = null; showArmed(); }
    const lost = rows.filter((r) => r.note).map((r) => r.note!);
    if (lost.length) opts.say(lost.join(' / '));
  }

  // ---- ロボットの経路を隠す / 表示する (PS.com showMachinePath: the way and the corners' marks; where it goes stays) ----

  let pathsShown = true;
  const pathToggle = document.createElement('button');
  pathToggle.type = 'button';
  pathToggle.id = 'ps-path-toggle';
  pathToggle.className = 'ps-button';
  function drawPathToggle(): void {
    pathToggle.textContent = word(pathsShown ? 'hideMachinePath' : 'showMachinePath');
  }
  drawPathToggle();
  onLang(drawPathToggle);
  pathToggle.addEventListener('click', () => {
    pathsShown = !pathsShown;
    stage.setPathsShown?.(pathsShown);
    drawPathToggle();
  });

  return {
    setScene,
    refresh,
    holding: () => pressed !== null || carrying !== null,
    cancel,
    filter,
    listSelect,
    pathToggle,
  };
}
