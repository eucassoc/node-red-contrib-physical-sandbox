import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseDatasets, findAddress, lookupBackground, GSI_PHOTO, GSI_TILES_PAGE } from '../../src/pscom/geo-lookup.js';

const item = (name, format, lod, texture, url) => ({ name, format, lod, texture, url });
// As the PLATEAU catalogue answers for a ward of Tokyo and for Sarabetsu (2026-11-26)
const WARD = [
  { type: { code: 'bldg' }, year: 2025, items: [
    item('LOD1', 'CESIUM3DTILES', 1, 'TEXTURE', 'https://x/bldg_lod1/tileset.json'),
    item('LOD2', 'CESIUM3DTILES', 2, 'TEXTURE', 'https://x/bldg_lod2/tileset.json'),
    item('LOD2（テクスチャなし）', 'CESIUM3DTILES', 2, 'NONE', 'https://x/bldg_lod2_no_texture/tileset.json')] },
  { type: { code: 'tran' }, year: 2025, items: [
    item('LOD1', 'MVT', 1, null, 'https://x/tran_lod1/{z}/{x}/{y}.mvt'),
    item('LOD2', 'MVT', 2, null, 'https://x/tran_lod2/{z}/{x}/{y}.mvt'),
    item('LOD3', 'CESIUM3DTILES', 3, 'TEXTURE', 'https://x/tran_lod3/tileset.json')] },
  { type: { code: 'frn' }, year: 2025, items: [
    item('LOD1', 'CESIUM3DTILES', 1, 'TEXTURE', 'https://x/frn_lod1/tileset.json'),
    item('LOD3', 'CESIUM3DTILES', 3, 'TEXTURE', 'https://x/frn_lod3/tileset.json')] },
  { type: { code: 'veg' }, year: 2025, items: [item('LOD1', 'CESIUM3DTILES', 1, 'TEXTURE', 'https://x/veg/tileset.json')] },
];

test('the finest buildings (plain over textured), the finest street furniture, the finest road polygons', () => {
  // A ward's textured LOD2 tiles fill the tile cache (about 430 MB) with coarse tiles alone, so
  // the finer ones never load (Chiyoda, 2026-11-26: 28 tiles, 498 MB). The plain set of the same
  // LOD is 17 MB there, and its roofs are painted from the photo anyway.
  assert.deepEqual(chooseDatasets(WARD), {
    buildings: 'https://x/bldg_lod2_no_texture/tileset.json',
    furniture: 'https://x/frn_lod3/tileset.json',
    roads: 'https://x/tran_lod2/{z}/{x}/{y}.mvt',
    year: 2025,
  });
});

test('what a town does not have is null, and only https addresses are taken', () => {
  assert.deepEqual(chooseDatasets([]), { buildings: null, furniture: null, roads: null, year: null });
  const odd = [{ type: { code: 'bldg' }, year: 2023, items: [item('LOD1', 'CESIUM3DTILES', 1, 'TEXTURE', 'http://x/tileset.json'), item('LOD1', 'CESIUM3DTILES', 1, 'TEXTURE', 'javascript:alert(1)')] }];
  assert.equal(chooseDatasets(odd).buildings, null);
  assert.deepEqual(chooseDatasets('nonsense'), { buildings: null, furniture: null, roads: null, year: null });
  // buildings with no textured set: the plain one is better than none
  const plain = [{ type: { code: 'bldg' }, year: 2024, items: [item('LOD2（テクスチャなし）', 'CESIUM3DTILES', 2, 'NONE', 'https://x/plain/tileset.json')] }];
  assert.equal(chooseDatasets(plain).buildings, 'https://x/plain/tileset.json');
  // a finer LOD still wins over plainness: Sarabetsu's LOD3 comes textured only, and is light
  const village = [{ type: { code: 'bldg' }, year: 2023, items: [
    item('LOD1', 'CESIUM3DTILES', 1, 'NONE', 'https://x/lod1/tileset.json'),
    item('LOD3', 'CESIUM3DTILES', 3, 'TEXTURE', 'https://x/lod3/tileset.json')] }];
  assert.equal(chooseDatasets(village).buildings, 'https://x/lod3/tileset.json');
});

function fakeFetch(answers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const hit = answers.find((a) => String(url).startsWith(a.at));
    if (!hit || hit.fail) throw new Error('down');
    return { ok: hit.status ? hit.status < 400 : true, status: hit.status ?? 200, json: async () => hit.body };
  };
  return { fetchImpl, calls };
}

test('coordinates → the town → its datasets, with the credits to show', async () => {
  const { fetchImpl, calls } = fakeFetch([
    { at: 'https://mreversegeocoder.gsi.go.jp/', body: { results: { muniCd: '01639', lv01Nm: '字更別' } } },
    { at: 'https://api.plateauview.mlit.go.jp/', body: { data: { area: { name: '更別村' }, datasets: WARD } } },
  ]);
  const found = await lookupBackground({ lat: 42.65132, lon: 143.18545 }, fetchImpl);
  assert.equal(found.town, '更別村');
  assert.equal(found.buildings, 'https://x/bldg_lod2_no_texture/tileset.json');
  assert.equal(found.photo, GSI_PHOTO);
  assert.deepEqual(found.credits.map((c) => c.id), ['gsi', 'plateau']);
  assert.equal(found.credits[0].href, GSI_TILES_PAGE);
  assert.ok(calls.some((c) => /mreversegeocoder.*lat=42\.65132&lon=143\.18545/.test(c.url)));
  const asked = calls.find((c) => c.url.endsWith('/graphql'));
  assert.match(asked.init.body, /01639/);
  assert.equal(asked.init.method, 'POST');
  assert.deepEqual(found.others, [], 'the town GSI named, and no other');
});

test('a town PLATEAU has not made, or a lookup that is down, still gives the photo ground', async () => {
  const none = fakeFetch([
    { at: 'https://mreversegeocoder.gsi.go.jp/', body: { results: { muniCd: '01999', lv01Nm: '' } } },
    { at: 'https://api.plateauview.mlit.go.jp/', body: { data: { area: null, datasets: [] } } },
  ]);
  const a = await lookupBackground({ lat: 43, lon: 143 }, none.fetchImpl);
  assert.equal(a.buildings, null);
  assert.equal(a.photo, GSI_PHOTO);
  assert.deepEqual(a.credits.map((c) => c.id), ['gsi']);
  assert.equal(a.problem, 'no-plateau');

  const down = fakeFetch([{ at: 'https://mreversegeocoder.gsi.go.jp/', fail: true }]);
  const b = await lookupBackground({ lat: 43, lon: 143 }, down.fetchImpl);
  assert.equal(b.buildings, null);
  assert.equal(b.problem, 'lookup-failed');
  assert.equal(down.calls.filter((c) => c.url.endsWith('/graphql')).length, 0, 'the catalogue is not asked without a town');

  // at sea or abroad: the geocoder knows no town
  const sea = fakeFetch([{ at: 'https://mreversegeocoder.gsi.go.jp/', body: {} }]);
  assert.equal((await lookupBackground({ lat: 30, lon: 150 }, sea.fetchImpl)).problem, 'no-town');
});

test('a town code that is not five digits never reaches the catalogue', async () => {
  const odd = fakeFetch([{ at: 'https://mreversegeocoder.gsi.go.jp/', body: { results: { muniCd: '1") { x } #' } } }]);
  const found = await lookupBackground({ lat: 43, lon: 143 }, odd.fetchImpl);
  assert.equal(found.problem, 'no-town');
  assert.equal(odd.calls.filter((c) => c.url.endsWith('/graphql')).length, 0);
});

test('an address is turned into a place by GSI\'s address search; the first answer is taken', async () => {
  const { fetchImpl, calls } = fakeFetch([
    { at: 'https://msearch.gsi.go.jp/', body: [
      { geometry: { coordinates: [143.187836, 42.650387], type: 'Point' }, type: 'Feature', properties: { title: '北海道河西郡更別村' } },
      { geometry: { coordinates: [143.19, 42.64], type: 'Point' }, type: 'Feature', properties: { title: '更別' } }] },
  ]);
  assert.deepEqual(await findAddress('  北海道河西郡更別村 ', fetchImpl), { place: { lat: 42.650387, lon: 143.187836, title: '北海道河西郡更別村' }, problem: null });
  assert.match(calls[0].url, /^https:\/\/msearch\.gsi\.go\.jp\/address-search\/AddressSearch\?q=/);
  assert.equal(new URL(calls[0].url).searchParams.get('q'), '北海道河西郡更別村', 'trimmed, and sent encoded');
});

test('an address with no answer, a search that is down, and nothing typed', async () => {
  const none = fakeFetch([{ at: 'https://msearch.gsi.go.jp/', body: [] }]);
  assert.deepEqual(await findAddress('どこにもない町', none.fetchImpl), { place: null, problem: 'not-found' });
  const odd = fakeFetch([{ at: 'https://msearch.gsi.go.jp/', body: [{ geometry: { coordinates: ['x', 200] } }] }]);
  assert.deepEqual(await findAddress('変な答え', odd.fetchImpl), { place: null, problem: 'not-found' }, 'an answer that is not a place on the earth');
  const down = fakeFetch([{ at: 'https://msearch.gsi.go.jp/', fail: true }]);
  assert.deepEqual(await findAddress('更別村', down.fetchImpl), { place: null, problem: 'search-failed' });
  const refused = fakeFetch([{ at: 'https://msearch.gsi.go.jp/', status: 503, body: null }]);
  assert.deepEqual(await findAddress('更別村', refused.fetchImpl), { place: null, problem: 'search-failed' });
  const blank = fakeFetch([]);
  assert.deepEqual(await findAddress('   ', blank.fetchImpl), { place: null, problem: 'not-found' });
  assert.equal(blank.calls.length, 0, 'nothing typed is not sent');
});

test('a door that never answers is given up on: only the photo ground, and the reason', async () => {
  // The first wait fires at once; the fetch itself never settles (GSI's reverse geocoder, 2026-12-08)
  const wait = (fn) => { fn(); };
  const silent = () => new Promise(() => {});
  const found = await lookupBackground({ lat: 35.68143, lon: 139.76545 }, silent, { wait });
  assert.equal(found.problem, 'lookup-failed');
  assert.equal(found.photo, GSI_PHOTO);
  assert.equal(found.buildings, null);
});

test('a door given up on is told to stop (the request is aborted)', async () => {
  let signal = null;
  const silent = (_url, init) => { signal = init?.signal ?? null; return new Promise(() => {}); };
  await lookupBackground({ lat: 35.68143, lon: 139.76545 }, silent, { wait: (fn) => { fn(); } });
  assert.equal(signal?.aborted, true);
});

test('an address search that never answers is given up on', async () => {
  const found = await findAddress('東京駅', () => new Promise(() => {}), { wait: (fn) => { fn(); } });
  assert.deepEqual(found, { place: null, problem: 'search-failed' });
});

// ---- PLATEAU's own search by a box of longitude and latitude (2026-12-08) ----
// It answers by the square-kilometre mesh, so near a border it names several towns.
const NEAR = 'https://api.plateauview.mlit.go.jp/datacatalog/citygml/';
const GRAPH = 'https://api.plateauview.mlit.go.jp/datacatalog/graphql';
const town = (cityCode, n) => [
  { type: { code: 'bldg' }, year: 2025, cityCode, items: [item('LOD2', 'CESIUM3DTILES', 2, 'NONE', `https://x/${n}/bldg/tileset.json`)] },
  { type: { code: 'tran' }, year: 2025, cityCode, items: [item('LOD2', 'MVT', 2, null, `https://x/${n}/tran/{z}/{x}/{y}.mvt`)] },
];
const TWO = { cities: [{ cityCode: '13101', cityName: '千代田区' }, { cityCode: '13102', cityName: '中央区' }] };
/** A fetch whose GSI reverse geocoder never answers; the rest as `answers`. */
function gsiSilent(answers) {
  const fake = fakeFetch(answers);
  const fetchImpl = (url, init) => (String(url).startsWith('https://mreversegeocoder.gsi.go.jp/') ? new Promise(() => {}) : fake.fetchImpl(url, init));
  return { fetchImpl, calls: fake.calls };
}

test('GSI silent: PLATEAU is asked which towns are near, and all of them are drawn', async () => {
  const { fetchImpl, calls } = gsiSilent([
    { at: NEAR, body: TWO },
    { at: GRAPH, body: { data: { area: { name: '千代田区' }, datasets: [...town('13101', 'chiyoda'), ...town('13102', 'chuo')] } } },
  ]);
  const found = await lookupBackground({ lat: 35.68143, lon: 139.76545 }, fetchImpl, { townWaitMs: 5 });
  assert.equal(found.problem, null);
  assert.equal(found.buildings, 'https://x/chiyoda/bldg/tileset.json');
  assert.deepEqual(found.others, [{ buildings: 'https://x/chuo/bldg/tileset.json', furniture: null, roads: 'https://x/chuo/tran/{z}/{x}/{y}.mvt' }]);
  assert.equal(found.town, '千代田区・中央区');
  const near = calls.find((c) => c.url.startsWith(NEAR));
  assert.match(near.url, /citygml\/r:139\.7652\d*,35\.6812\d*,139\.7656\d*,35\.6816\d*$/, 'a small box round the place: west, south, east, north');
  const asked = JSON.parse(calls.find((c) => c.url === GRAPH).init.body);
  assert.deepEqual(asked.variables.codes, ['13101', '13102']);
});

test('GSI answers: its town alone is drawn, whatever PLATEAU says is near', async () => {
  const { fetchImpl, calls } = fakeFetch([
    { at: 'https://mreversegeocoder.gsi.go.jp/', body: { results: { muniCd: '13102' } } },
    { at: NEAR, body: TWO },
    { at: GRAPH, body: { data: { area: { name: '中央区' }, datasets: town('13102', 'chuo') } } },
  ]);
  const found = await lookupBackground({ lat: 35.6812, lon: 139.77 }, fetchImpl);
  assert.equal(found.buildings, 'https://x/chuo/bldg/tileset.json');
  assert.deepEqual(found.others, []);
  assert.equal(found.town, '中央区');
  assert.deepEqual(JSON.parse(calls.find((c) => c.url === GRAPH).init.body).variables.codes, ['13102']);
});

test('GSI silent and PLATEAU has nothing near: the photo ground, PLATEAU has not made it', async () => {
  const { fetchImpl } = gsiSilent([{ at: NEAR, status: 404, body: { error: 'not found' } }]);
  const found = await lookupBackground({ lat: 30, lon: 150 }, fetchImpl, { townWaitMs: 5 });
  assert.equal(found.problem, 'no-plateau');
  assert.deepEqual(found.others, []);
});

test('town codes from PLATEAU that are not five digits are left out, and at most six towns are asked for', async () => {
  const many = { cities: ['1") {x} #', '13101', '13102', '13103', '13104', '13105', '13106', '13107'].map((cityCode) => ({ cityCode, cityName: 'x' })) };
  const { fetchImpl, calls } = gsiSilent([{ at: NEAR, body: many }, { at: GRAPH, body: { data: { datasets: town('13101', 'a') } } }]);
  await lookupBackground({ lat: 35.68, lon: 139.76 }, fetchImpl, { townWaitMs: 5 });
  assert.deepEqual(JSON.parse(calls.find((c) => c.url === GRAPH).init.body).variables.codes, ['13101', '13102', '13103', '13104', '13105', '13106']);
});

test('a place once looked up is remembered: with every door down it is drawn from memory', async () => {
  const kept = new Map();
  const memory = { get: (k) => kept.get(k), set: (k, v) => { kept.set(k, v); } };
  const up = fakeFetch([
    { at: 'https://mreversegeocoder.gsi.go.jp/', body: { results: { muniCd: '13101' } } },
    { at: NEAR, body: TWO },
    { at: GRAPH, body: { data: { area: { name: '千代田区' }, datasets: town('13101', 'chiyoda') } } },
  ]);
  const first = await lookupBackground({ lat: 35.681431, lon: 139.765512 }, up.fetchImpl, { memory });
  assert.equal(first.problem, null);
  assert.deepEqual([...kept.keys()], ['35.6814,139.7655'], 'kept by the place to four decimals (about ten metres)');

  const down = fakeFetch([]);
  const again = await lookupBackground({ lat: 35.68143, lon: 139.76548 }, down.fetchImpl, { memory });
  assert.equal(again.problem, null);
  assert.equal(again.buildings, 'https://x/chiyoda/bldg/tileset.json');
  assert.equal(again.town, '千代田区');
  assert.equal(again.remembered, true);

  // What was kept is not trusted blindly: an address that is not https is dropped
  kept.set('35.6814,139.7655', { ...first, buildings: 'javascript:alert(1)' });
  assert.equal((await lookupBackground({ lat: 35.68143, lon: 139.76548 }, down.fetchImpl, { memory })).buildings, null);
  // A memory that throws (storage refused) is as none
  const broken = { get: () => { throw new Error('no'); }, set: () => { throw new Error('no'); } };
  assert.equal((await lookupBackground({ lat: 35.68143, lon: 139.76548 }, down.fetchImpl, { memory: broken })).problem, 'lookup-failed');
  assert.equal((await lookupBackground({ lat: 35.68143, lon: 139.76545 }, up.fetchImpl, { memory: broken })).problem, null);
});
