// Copied from app/src/geo-lookup.js of ps-com (commit 3640bc2).
// Copied 2026-11-26, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * From a latitude and longitude to the public data a background is drawn from. **Touches neither
 * three nor the DOM**; `fetch` is handed in.
 *
 * Two public doors, both open to a browser (CORS `*`, no key; looked at on 2026-11-26):
 *   1. GSI's reverse geocoder: the coordinates → the municipality's five-digit code.
 *   2. PLATEAU's data catalogue (GraphQL): the code → that municipality's datasets.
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
const QUERY = 'query($code: AreaCode!) { area(code: $code) { name } datasets(input: { areaCodes: [$code] }) { year type { code } ... on PlateauDataset { items { name url format lod texture } } } }';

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
 * An address (or a place name) → `{ place: { lat, lon, title }, problem: null }`, by GSI's address
 * search, the one GSI's own map uses (CORS `*`, no key). The first answer is taken.
 * GSI says (gsimaps issue 29, 2015) it is meant mainly for its own map, may not last and may change
 * without notice; so, like PLATEAU, a failure only says so: problem 'not-found' or 'search-failed'.
 * Only the typed words go; the place found is what a record keeps, never the address.
 */
const ADDRESS_SEARCH = 'https://msearch.gsi.go.jp/address-search/AddressSearch';
export async function findAddress(text, fetchImpl = globalThis.fetch) {
  const words = String(text ?? '').trim().slice(0, 100);
  if (!words) return { place: null, problem: 'not-found' };
  let answers;
  try {
    const answer = await fetchImpl(`${ADDRESS_SEARCH}?q=${encodeURIComponent(words)}`);
    if (!answer.ok) return { place: null, problem: 'search-failed' };
    answers = await answer.json();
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

/**
 * What to draw at a place: `{ photo, buildings, furniture, roads, town, year, credits, problem }`.
 * `problem` is null, or why there is only the photo ground: 'no-town' (the sea, abroad),
 * 'no-plateau' (a town PLATEAU has not made), 'lookup-failed' (a door was down).
 */
export async function lookupBackground({ lat, lon }, fetchImpl = globalThis.fetch) {
  const bare = (problem) => ({ photo: GSI_PHOTO, buildings: null, furniture: null, roads: null, town: null, year: null, credits: [GSI_CREDIT], problem });
  let code;
  try {
    const answer = await fetchImpl(`${GEOCODER}?lat=${lat}&lon=${lon}`);
    if (!answer.ok) return bare('lookup-failed');
    code = (await answer.json())?.results?.muniCd;
  } catch {
    return bare('lookup-failed');
  }
  if (typeof code !== 'string' || !/^\d{5}$/.test(code)) return bare('no-town');
  let data;
  try {
    const answer = await fetchImpl(CATALOGUE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: { code } }),
    });
    if (!answer.ok) return bare('lookup-failed');
    data = (await answer.json())?.data;
  } catch {
    return bare('lookup-failed');
  }
  const chosen = chooseDatasets(data?.datasets);
  if (!chosen.buildings && !chosen.roads && !chosen.furniture) return bare('no-plateau');
  return {
    photo: GSI_PHOTO,
    ...chosen,
    town: typeof data?.area?.name === 'string' ? data.area.name.slice(0, 40) : null,
    credits: [GSI_CREDIT, PLATEAU_CREDIT],
    problem: null,
  };
}
