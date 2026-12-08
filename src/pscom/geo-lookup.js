// Copied from app/src/geo-lookup.js of ps-com (commit 25505cc).
// Copied 2026-12-08, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * From a latitude and longitude to the public data a background is drawn from. **Touches neither
 * three nor the DOM**; `fetch` is handed in.
 *
 * Three public doors, all open to a browser (CORS `*`, no key; looked at on 2026-11-26 and 2026-12-08):
 *   1. GSI's reverse geocoder: the coordinates → the municipality's five-digit code.
 *   1'. PLATEAU's CityGML search by a box: the towns near the coordinates, when 1 is late or down.
 *   2. PLATEAU's data catalogue (GraphQL): the code(s) → the datasets.
 * The ground photo is a GSI tile layer and needs no lookup.
 *
 * PLATEAU's delivery is a trial with no promise of service (its own words), so every failure here
 * ends in "the photo ground only", never in an error the screen cannot show.
 *
 * Terms (read 2026-11-26): GSI tiles loaded and shown as they are need a credit and a link to
 * the tile list, no application. PLATEAU's open data is under the Public Data License 1.0
 * (compatible with CC BY 4.0), copyright with each municipality; credit MLIT PLATEAU and say it
 * was processed.
 */

/** The seamless aerial photo, to zoom 18. */
export const GSI_PHOTO = 'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg';
export const GSI_PHOTO_MAX_ZOOM = 18;
/** The page a credit of GSI tiles links to (GSI asks for it). */
export const GSI_TILES_PAGE = 'https://maps.gsi.go.jp/development/ichiran.html';
export const PLATEAU_PAGE = 'https://www.mlit.go.jp/plateau/';

const GEOCODER = 'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress';
const CATALOGUE = 'https://api.plateauview.mlit.go.jp/datacatalog/graphql';
/** PLATEAU's search of its CityGML files by a box (`r:west,south,east,north`): the towns that have files there. */
const NEAR_TOWNS = 'https://api.plateauview.mlit.go.jp/datacatalog/citygml/';
const QUERY = 'query($code: AreaCode!, $codes: [AreaCode!]!) { area(code: $code) { name } datasets(input: { areaCodes: $codes }) { year type { code } ... on PlateauDataset { cityCode wardCode items { name url format lod texture } } } }';

const https = (url) => (typeof url === 'string' && /^https:\/\/[^\s"'<>]+$/.test(url) ? url : null);

function finest(datasets, code, format, { preferPlain = false } = {}) {
  let best = null;
  for (const set of Array.isArray(datasets) ? datasets : []) {
    if (set?.type?.code !== code) continue;
    for (const it of Array.isArray(set.items) ? set.items : []) {
      const url = https(it?.url);
      if (!url || it.format !== format) continue;
      const rank = (Number(it.lod) || 0) * 2 + (preferPlain && it.texture !== 'TEXTURE' ? 1 : 0);
      // a plain set of the same LOD wins (a city's textured tiles are too heavy to refine: the
      // tile cache fills with the coarse ones); a finer LOD wins over plainness
      const better = !best || (Number(it.lod) || 0) > best.lod || ((Number(it.lod) || 0) === best.lod && rank > best.rank);
      if (better) best = { url, lod: Number(it.lod) || 0, rank, year: Number(set.year) || null };
    }
  }
  return best;
}

/** Out of a municipality's datasets: the buildings, the street furniture and the road polygons to draw. */
export function chooseDatasets(datasets) {
  const buildings = finest(datasets, 'bldg', 'CESIUM3DTILES', { preferPlain: true });
  const furniture = finest(datasets, 'frn', 'CESIUM3DTILES');
  const roads = finest(datasets, 'tran', 'MVT');
  return {
    buildings: buildings?.url ?? null,
    furniture: furniture?.url ?? null,
    roads: roads?.url ?? null,
    year: buildings?.year ?? roads?.year ?? furniture?.year ?? null,
  };
}

/**
 * How long a lookup door is waited for. GSI's reverse geocoder went silent on 2026-12-08: without a
 * limit the stage said "loading" for ever. A door that is late is treated as one that is down.
 */
export const LOOKUP_WAIT_MS = 10000;

/** `fetchImpl(url, init)` and its JSON, or a throw when no answer came within `waitMs` (the request is aborted). */
async function askJson(fetchImpl, url, init, { waitMs = LOOKUP_WAIT_MS, wait = (fn, ms) => setTimeout(fn, ms) } = {}) {
  const stop = new AbortController();
  let timer;
  const late = new Promise((_, fail) => { timer = wait(() => { stop.abort(); fail(new Error('late')); }, waitMs); });
  try {
    return await Promise.race([
      (async () => {
        const answer = await fetchImpl(url, { ...init, signal: stop.signal });
        return answer.ok ? { ok: true, status: answer.status, body: await answer.json() } : { ok: false, status: answer.status, body: null };
      })(),
      late,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * An address (or a place name) → `{ place: { lat, lon, title }, problem: null }`, by GSI's address
 * search, the one GSI's own map uses (CORS `*`, no key). The first answer is taken.
 * GSI says (gsimaps issue 29, 2015) it is meant mainly for its own map, may not last and may change
 * without notice; so, like PLATEAU, a failure only says so: problem 'not-found' or 'search-failed'.
 * Only the typed words go; the place found is what a record keeps, never the address.
 */
const ADDRESS_SEARCH = 'https://msearch.gsi.go.jp/address-search/AddressSearch';
export async function findAddress(text, fetchImpl = globalThis.fetch, waiting = {}) {
  const words = String(text ?? '').trim().slice(0, 100);
  if (!words) return { place: null, problem: 'not-found' };
  let answers;
  try {
    const answer = await askJson(fetchImpl, `${ADDRESS_SEARCH}?q=${encodeURIComponent(words)}`, undefined, waiting);
    if (!answer.ok) return { place: null, problem: 'search-failed' };
    answers = answer.body;
  } catch {
    return { place: null, problem: 'search-failed' };
  }
  const first = Array.isArray(answers) ? answers[0] : null;
  const [lon, lat] = Array.isArray(first?.geometry?.coordinates) ? first.geometry.coordinates : [];
  const isPlace = typeof lat === 'number' && typeof lon === 'number' && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  if (!isPlace) return { place: null, problem: 'not-found' };
  const title = typeof first.properties?.title === 'string' ? first.properties.title.slice(0, 80) : words;
  return { place: { lat, lon, title }, problem: null };
}

const GSI_CREDIT = Object.freeze({ id: 'gsi', href: GSI_TILES_PAGE });
const PLATEAU_CREDIT = Object.freeze({ id: 'plateau', href: PLATEAU_PAGE });

/** How long GSI is waited for before PLATEAU's own answer of which towns are near is taken instead. */
export const TOWN_WAIT_MS = 4000;
/** Half the side of the box PLATEAU is asked about, in degrees (about 20 m). */
const NEAR_DEG = 0.0002;
/** No more towns than this are drawn at once (a corner where many meet). */
const MAX_TOWNS = 6;
const isCode = (code) => typeof code === 'string' && /^\d{5}$/.test(code);

/** What was kept of a place, as far as it can be trusted: https addresses only, short words. */
function fromMemory(kept) {
  if (!kept || typeof kept !== 'object') return null;
  const part = (o) => ({ buildings: https(o?.buildings), furniture: https(o?.furniture), roads: https(o?.roads) });
  const first = part(kept);
  const others = (Array.isArray(kept.others) ? kept.others : []).slice(0, MAX_TOWNS).map(part);
  if (!first.buildings && !first.furniture && !first.roads && !others.length) return null;
  return {
    photo: GSI_PHOTO, ...first, others,
    town: typeof kept.town === 'string' ? kept.town.slice(0, 40) : null,
    year: Number(kept.year) || null,
    credits: [GSI_CREDIT, PLATEAU_CREDIT], problem: null, remembered: true,
  };
}

/**
 * What to draw at a place: `{ photo, buildings, furniture, roads, others, town, year, credits, problem }`.
 * `others` are more towns' `{ buildings, furniture, roads }` to draw with the first (see below).
 * `problem` is null, or why there is only the photo ground: 'no-town' (the sea, abroad),
 * 'no-plateau' (a town PLATEAU has not made), 'lookup-failed' (a door was down, or did not answer within LOOKUP_WAIT_MS).
 *
 * Which town: GSI's reverse geocoder names exactly one, and when it answers within TOWN_WAIT_MS
 * that one is drawn. When it does not (it went silent on 2026-12-08), PLATEAU's own search by a
 * box of longitude and latitude is taken: it answers by the square-kilometre mesh, so near a border
 * it names several towns, and all of them are drawn (up to MAX_TOWNS).
 *
 * `waiting.memory` (`{ get(key), set(key, value) }`, optional): a place found is kept by its
 * latitude and longitude to four decimals, and drawn from there when the doors are down.
 */
export async function lookupBackground({ lat, lon }, fetchImpl = globalThis.fetch, waiting = {}) {
  const bare = (problem) => ({ photo: GSI_PHOTO, buildings: null, furniture: null, roads: null, others: [], town: null, year: null, credits: [GSI_CREDIT], problem });
  const key = `${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
  const down = () => {
    let kept = null;
    try { kept = fromMemory(waiting.memory?.get(key)); } catch { kept = null; }
    return kept ?? bare('lookup-failed');
  };

  // Both asked at once: the second is only read when the first is late or down
  const gsi = askJson(fetchImpl, `${GEOCODER}?lat=${lat}&lon=${lon}`, undefined, { ...waiting, waitMs: waiting.townWaitMs ?? Math.min(TOWN_WAIT_MS, waiting.waitMs ?? TOWN_WAIT_MS) })
    .then((a) => (a.ok ? { answered: true, code: a.body?.results?.muniCd } : { answered: false }), () => ({ answered: false }));
  const box = [lon - NEAR_DEG, lat - NEAR_DEG, lon + NEAR_DEG, lat + NEAR_DEG].map((n) => n.toFixed(5)).join(',');
  const near = askJson(fetchImpl, `${NEAR_TOWNS}r:${box}`, undefined, waiting)
    .then((a) => (a.ok ? { answered: true, cities: Array.isArray(a.body?.cities) ? a.body.cities : [] } : { answered: a.status === 404, cities: [] }), () => ({ answered: false, cities: [] }));

  const one = await gsi;
  let codes, names = null;
  if (one.answered && isCode(one.code)) {
    codes = [one.code];
  } else {
    const many = await near;
    const cities = many.cities.filter((c) => isCode(c?.cityCode)).slice(0, MAX_TOWNS);
    if (!cities.length) {
      if (one.answered) return bare('no-town');
      return many.answered ? bare('no-plateau') : down();
    }
    codes = cities.map((c) => c.cityCode);
    names = new Map(cities.map((c) => [c.cityCode, typeof c.cityName === 'string' ? c.cityName : '']));
  }

  let data;
  try {
    const answer = await askJson(fetchImpl, CATALOGUE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: { code: codes[0], codes } }),
    }, waiting);
    if (!answer.ok) return down();
    data = answer.body?.data;
  } catch {
    return down();
  }
  const sets = Array.isArray(data?.datasets) ? data.datasets : [];
  // One town: all that came is its own. Several: each town's sets apart, towns with nothing left out
  const towns = names
    ? codes.map((code) => ({ code, ...chooseDatasets(sets.filter((d) => (d?.wardCode ?? d?.cityCode) === code)) })).filter((t) => t.buildings || t.roads || t.furniture)
    : [{ code: codes[0], ...chooseDatasets(sets) }].filter((t) => t.buildings || t.roads || t.furniture);
  if (!towns.length) return bare('no-plateau');
  const [first, ...rest] = towns;
  const town = names
    ? towns.map((t) => names.get(t.code)).filter(Boolean).join('・')
    : (typeof data?.area?.name === 'string' ? data.area.name : '');
  const found = {
    photo: GSI_PHOTO,
    buildings: first.buildings, furniture: first.furniture, roads: first.roads, year: first.year,
    others: rest.map((t) => ({ buildings: t.buildings, furniture: t.furniture, roads: t.roads })),
    town: town ? town.slice(0, 40) : null,
    credits: [GSI_CREDIT, PLATEAU_CREDIT],
    problem: null,
  };
  try { waiting.memory?.set(key, { buildings: found.buildings, furniture: found.furniture, roads: found.roads, others: found.others, town: found.town, year: found.year }); } catch { /* not kept */ }
  return found;
}
