import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseDatasets, lookupBackground, GSI_PHOTO, GSI_TILES_PAGE } from '../../src/pscom/geo-lookup.js';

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

test('the finest textured buildings, the finest street furniture, the finest road polygons', () => {
  assert.deepEqual(chooseDatasets(WARD), {
    buildings: 'https://x/bldg_lod2/tileset.json',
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
  assert.equal(found.buildings, 'https://x/bldg_lod2/tileset.json');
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
