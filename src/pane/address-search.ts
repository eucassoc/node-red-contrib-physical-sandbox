/**
 * An address → a place, as fine as the open data allows, and how fine that is (`level`).
 *
 * 1. Geolonia's address data (japanese-addresses-v2, CC BY 4.0, made from the Digital Agency's
 *    Address Base Registry), fetched by this browser from its public CDN (CORS `*`, no key): the
 *    prefecture and municipality list, then the municipality's towns, then only that town's slice
 *    of its 住居表示 (block and house number) or 地番 (land lot number) file, by an HTTP Range.
 *    So the CDN learns the prefecture, the municipality and which town, never the numbers typed.
 * 2. When that stops at the town (or finds nothing), GSI's address search (geo-lookup.js, the
 *    whole text goes to GSI): in many towns it knows the block (…３番), which is then taken.
 *
 * Only the place found leaves the pane (the hub keeps latitude and longitude, never the address).
 * Geolonia says its CDN is free without limits for now and may be stopped or changed; any failure
 * here only falls back to GSI, then to "not found" / "search failed".
 */
import { findAddress } from '../pscom/geo-lookup.js';
import type { WordKey } from './words.js';

export const ABR_BASE = 'https://japanese-addresses-v2.geoloniamaps.com/api/ja';

/**
 * How fine the place is: `go` the house number (住居表示 号), `ban` the block (番, 街区), `chiban`
 * the land lot (地番), `town` the town or 字 (町丁目), `city` the municipality, `gsi` GSI's answer
 * whose fineness only its title tells.
 */
export type AddressLevel = 'go' | 'ban' | 'chiban' | 'town' | 'city' | 'gsi';

export interface FineAddress {
  lat: number;
  lon: number;
  /** The address as the data names what was found (to the level found). */
  title: string;
  level: AddressLevel;
  /** Where the place came from: Geolonia's data, or GSI's address search. */
  source: 'abr' | 'gsi';
  /** Whether numbers (番地, 番, 号) were typed after the town. */
  numbersTyped: boolean;
}

type Json = Record<string, any>;

const KANJI_DIGITS: Record<string, number> = { 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const KANJI_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** Runs of kanji numbers as digits: 二十三 → 23, 一〇五 → 105, 百五 → 105. */
export function kanjiNumbersToArabic(text: string): string {
  return text.replace(/[〇一二三四五六七八九十百千]+/g, (run) => {
    if (![...run].some((c) => Object.hasOwn(KANJI_UNITS, c))) return [...run].map((c) => KANJI_DIGITS[c]).join('');
    let total = 0;
    let current = 0;
    for (const c of run) {
      if (Object.hasOwn(KANJI_UNITS, c)) { total += (current || 1) * KANJI_UNITS[c]; current = 0; } else current = KANJI_DIGITS[c];
    }
    return String(total + current);
  });
}

/**
 * The form two spellings of one address share: full-width to half (NFKC), no spaces, 大字 and 字
 * dropped, ヶ/ケ/が/ガ as ケ, の/ノ/之 as ノ, kanji numbers as digits, a dash after a digit as -.
 */
export function addressKey(text: string): string {
  const plain = String(text ?? '').normalize('NFKC').replace(/\s+/g, '')
    .replace(/大字/g, '').replace(/字/g, '')
    .replace(/[ヶケがガ]/g, 'ケ').replace(/[のノ之]/g, 'ノ');
  return kanjiNumbersToArabic(plain).replace(/(\d)[‐‑‒–—―−ーｰ-]/g, '$1-').replace(/^[‐‑‒–—―−ー-](?=\d)/, '-');
}

/** The first two numbers after the town: 93番地 → [93, null], 3番1号 / 3-1 / 93ノ2 → [3, 1] … */
export function parseNumbers(rest: string): [number | null, number | null] {
  const m = /^-?(\d+)(?:番地|番|-|ノ)?(\d+)?/.exec(rest);
  if (!m) return [null, null];
  return [Number(m[1]), m[2] === undefined ? null : Number(m[2])];
}

const enc = encodeURIComponent;

/** What was fetched, per fetch (a test's fake fetch never sees another's answers). */
const caches = new WeakMap<object, Map<string, Promise<Json>>>();
function getJson(url: string, fetchImpl: typeof fetch): Promise<Json> {
  let cache = caches.get(fetchImpl);
  if (!cache) { cache = new Map(); caches.set(fetchImpl, cache); }
  let got = cache.get(url);
  if (!got) {
    got = (async () => {
      const answer = await fetchImpl(url);
      if (!answer.ok) throw new Error(String(answer.status));
      return (await answer.json()) as Json;
    })();
    got.catch(() => cache!.delete(url));   // a failure is asked again next time
    cache.set(url, got);
  }
  return got;
}

/** One town's rows of a CSV file (its byte range), each row's cells; the two heading lines skipped. */
async function csvRows(url: string, range: { start: number; length: number }, fetchImpl: typeof fetch): Promise<string[][]> {
  const end = range.start + range.length - 1;
  const answer = await fetchImpl(url, { headers: { Range: `bytes=${range.start}-${end}` } });
  if (!answer.ok) throw new Error(String(answer.status));
  let bytes = new Uint8Array(await answer.arrayBuffer());
  if (answer.status !== 206) bytes = bytes.subarray(range.start, end + 1);   // the whole file came: cut it here
  return new TextDecoder().decode(bytes).split('\n').slice(2).filter(Boolean).map((line) => line.split(','));
}

const pointOf = (lng: unknown, lat: unknown): { lat: number; lon: number } | null => {
  const lo = Number(lng);
  const la = Number(lat);
  return lng !== '' && lat !== '' && lng != null && lat != null && Number.isFinite(lo) && Number.isFinite(la) && Math.abs(la) <= 90 && Math.abs(lo) <= 180 ? { lat: la, lon: lo } : null;
};

interface CityHit { pref: string; city: Json; file: string; rest: string }

/** The prefecture and municipality the text starts with (the prefecture may be left out when only one municipality matches). */
function findCity(text: string, prefs: Json[]): CityHit | null {
  const cityNames = (c: Json): string[] => {
    const tail = `${c.city ?? ''}${c.ward ?? ''}`;
    return [`${c.county ?? ''}${tail}`, tail].map(addressKey).filter(Boolean);
  };
  const best = (from: string, cities: { pref: string; city: Json }[]): { hit: CityHit | null; ties: number } => {
    let hit: CityHit | null = null;
    let length = 0;
    let ties = 0;
    for (const { pref, city } of cities) {
      for (const name of cityNames(city)) {
        if (!from.startsWith(name)) continue;
        if (name.length > length) {
          length = name.length;
          ties = 1;
          hit = { pref, city, file: `${city.county ?? ''}${city.city ?? ''}${city.ward ?? ''}`, rest: from.slice(name.length) };
        } else if (name.length === length && hit?.city !== city) ties += 1;
      }
    }
    return { hit, ties };
  };
  for (const p of prefs) {
    const prefKey = addressKey(p.pref);
    if (prefKey && text.startsWith(prefKey)) {
      return best(text.slice(prefKey.length), (p.cities ?? []).map((city: Json) => ({ pref: p.pref, city }))).hit;
    }
  }
  const { hit, ties } = best(text, prefs.flatMap((p) => (p.cities ?? []).map((city: Json) => ({ pref: p.pref, city }))));
  return ties === 1 ? hit : null;   // 府中市 is in two prefectures: then GSI decides
}

interface TownHit { town: Json; partial: boolean; rest: string }

/** The town (町丁目 or 字) the rest starts with, the longest that fits. */
function findTown(rest: string, towns: Json[]): TownHit | null {
  let hit: TownHit | null = null;
  let length = 0;
  const offer = (key: string, town: Json, partial: boolean) => {
    if (!key || !rest.startsWith(key)) return;
    if (key.length > length || (key.length === length && hit?.partial && !partial)) {
      length = key.length;
      hit = { town, partial, rest: rest.slice(key.length) };
    }
  };
  for (const t of towns) {
    const oaza = addressKey(t.oaza_cho ?? '');
    offer(addressKey(`${t.oaza_cho ?? ''}${t.chome ?? ''}${t.koaza ?? ''}`), t, false);
    // 霞が関1-3-1: the 丁目 written as the first number
    if (oaza && Number.isInteger(t.chome_n) && !t.koaza) offer(`${oaza}${t.chome_n}-`, t, false);
    if (oaza && (t.chome || t.koaza)) offer(oaza, t, true);
  }
  return hit;
}

/** The place by Geolonia's data alone; null when the municipality is not made out. Throws when the data cannot be fetched. */
async function findInData(typed: string, fetchImpl: typeof fetch): Promise<FineAddress | null> {
  const text = addressKey(typed);
  const prefs = (await getJson(`${ABR_BASE}.json`, fetchImpl))?.data;
  if (!Array.isArray(prefs)) return null;
  const city = findCity(text, prefs);
  if (!city) return null;
  const cityTitle = `${city.pref}${city.file}`;
  const cityPoint = Array.isArray(city.city.point) ? pointOf(city.city.point[0], city.city.point[1]) : null;
  const atCity = (): FineAddress | null => (cityPoint ? { ...cityPoint, title: cityTitle, level: 'city', source: 'abr', numbersTyped: false } : null);

  const towns = (await getJson(`${ABR_BASE}/${enc(city.pref)}/${enc(city.file)}.json`, fetchImpl))?.data;
  const found = Array.isArray(towns) ? findTown(city.rest, towns) : null;
  if (!found) return atCity();
  const { town } = found;
  const townTitle = found.partial ? `${cityTitle}${town.oaza_cho}` : `${cityTitle}${town.oaza_cho ?? ''}${town.chome ?? ''}${town.koaza ?? ''}`;
  const [n1, n2] = parseNumbers(found.rest);
  const townPoint = Array.isArray(town.point) ? pointOf(town.point[0], town.point[1]) : null;
  const atTown = (): FineAddress | null => (townPoint
    ? { ...townPoint, title: townTitle, level: 'town', source: 'abr', numbersTyped: n1 !== null }
    : atCity());
  if (found.partial || n1 === null) return atTown();

  const ranges = town.csv_ranges ?? {};
  const fileOf = (kind: string) => `${ABR_BASE}/${enc(city.pref)}/${enc(`${city.file}-${kind}.txt`)}`;
  const at = (row: string[]) => pointOf(row[3], row[4]);
  try {
    if (ranges['住居表示']) {
      const rows = (await csvRows(fileOf('住居表示'), ranges['住居表示'], fetchImpl)).filter((r) => Number(r[0]) === n1 && at(r));
      const exact = n2 === null ? undefined : rows.find((r) => Number(r[1]) === n2);
      if (exact) return { ...at(exact)!, title: `${townTitle}${n1}番${n2}号`, level: 'go', source: 'abr', numbersTyped: true };
      if (rows[0]) return { ...at(rows[0])!, title: `${townTitle}${n1}番`, level: 'ban', source: 'abr', numbersTyped: true };
    }
    if (ranges['地番']) {
      const rows = (await csvRows(fileOf('地番'), ranges['地番'], fetchImpl)).filter((r) => Number(r[0]) === n1 && at(r));
      const exact = n2 === null ? undefined : rows.find((r) => Number(r[1]) === n2);
      if (exact) return { ...at(exact)!, title: `${townTitle}${n1}番地${n2}`, level: 'chiban', source: 'abr', numbersTyped: true };
      const lot = rows.find((r) => !r[1]) ?? rows[0];
      if (lot) return { ...at(lot)!, title: `${townTitle}${n1}番地`, level: 'chiban', source: 'abr', numbersTyped: true };
    }
  } catch {
    // the town's file did not come: the town is still known
  }
  return atTown();
}

/** GSI's title ends in a block number (…霞が関一丁目３番): as fine as a block. */
const GSI_BLOCK = /[0-9０-９]+番$/;

/**
 * An address → `{ place, problem }`: the place as fine as Geolonia's data or GSI's address search
 * finds it, or problem 'not-found' / 'search-failed' (as findAddress of geo-lookup.js).
 */
export async function findFineAddress(typed: string, fetchImpl: typeof fetch = globalThis.fetch): Promise<{ place: FineAddress | null; problem: 'not-found' | 'search-failed' | null }> {
  const words = String(typed ?? '').trim().slice(0, 100);
  if (!words) return { place: null, problem: 'not-found' };
  let data: FineAddress | null = null;
  try { data = await findInData(words, fetchImpl); } catch { data = null; }
  if (data && (data.level === 'go' || data.level === 'ban' || data.level === 'chiban')) return { place: data, problem: null };

  const gsi = await findAddress(words, fetchImpl);
  if (gsi.place && GSI_BLOCK.test(gsi.place.title)) {
    return { place: { lat: gsi.place.lat, lon: gsi.place.lon, title: gsi.place.title, level: 'ban', source: 'gsi', numbersTyped: true }, problem: null };
  }
  if (data) return { place: data, problem: null };
  if (gsi.place) return { place: { lat: gsi.place.lat, lon: gsi.place.lon, title: gsi.place.title, level: 'gsi', source: 'gsi', numbersTyped: false }, problem: null };
  return { place: null, problem: gsi.problem === 'search-failed' ? 'search-failed' : 'not-found' };
}

/** The words of the line under the address: how fine the place found is. */
export function foundLineKey(place: FineAddress): WordKey {
  switch (place.level) {
    case 'go': return 'geoFoundGo';
    case 'ban': return 'geoFoundBan';
    case 'chiban': return 'geoFoundChiban';
    case 'town': return place.numbersTyped ? 'geoFoundTownNoNumber' : 'geoFoundTown';
    case 'city': return 'geoFoundCity';
    default: return 'geoFoundGsi';
  }
}

/** Where the credits of the address data link to. */
export const ADDRESS_LINKS = {
  geolonia: 'https://github.com/geolonia/japanese-addresses-v2',
  abr: 'https://www.digital.go.jp/policies/base_registry_address',
  ccBy: 'https://creativecommons.org/licenses/by/4.0/deed.ja',
  registryMaps: 'https://www.geospatial.jp/ckan/dataset/houmusyouchizu-riyoukiyaku/resource/47871bf1-4c85-48f7-a8fe-b27c6643c1c5',
  gsi: 'https://maps.gsi.go.jp/',
} as const;
