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
  assert.match(calls[0].url, /lat=42\.65132&lon=143\.18545/);
  assert.match(calls[1].init.body, /01639/);
  assert.equal(calls[1].init.method, 'POST');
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
  assert.equal(down.calls.length, 1, 'the catalogue is not asked without a town');

  // at sea or abroad: the geocoder knows no town
  const sea = fakeFetch([{ at: 'https://mreversegeocoder.gsi.go.jp/', body: {} }]);
  assert.equal((await lookupBackground({ lat: 30, lon: 150 }, sea.fetchImpl)).problem, 'no-town');
});

test('a town code that is not five digits never reaches the catalogue', async () => {
  const odd = fakeFetch([{ at: 'https://mreversegeocoder.gsi.go.jp/', body: { results: { muniCd: '1") { x } #' } } }]);
  const found = await lookupBackground({ lat: 43, lon: 143 }, odd.fetchImpl);
  assert.equal(found.problem, 'no-town');
  assert.equal(odd.calls.length, 1);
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
