// The address search of the pane (src/pane/address-search.ts): an address → a place, as fine as
// the open data allows (house number, block, land lot number, town, municipality), with the level said.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ABR_BASE, addressKey, findFineAddress, foundLineKey, kanjiNumbersToArabic, parseNumbers, type FineAddress } from '../../src/pane/address-search.js';
import { WORDS } from '../../src/pane/words.js';

const GSI = 'https://msearch.gsi.go.jp/address-search/AddressSearch';

/** One CSV file of the data, and the byte range of each town in it. */
function csvFile(parts: { name: string; header: string; rows: string[] }[], kind: string): { text: Buffer; ranges: Record<string, { start: number; length: number }> } {
  const chunks: Buffer[] = [];
  const ranges: Record<string, { start: number; length: number }> = {};
  let at = 0;
  for (const p of parts) {
    const chunk = Buffer.from(`${kind},${p.name}\n${p.header}\n${p.rows.join('\n')}\n`, 'utf8');
    ranges[p.name] = { start: at, length: chunk.length };
    chunks.push(chunk);
    at += chunk.length;
  }
  return { text: Buffer.concat(chunks), ranges };
}

const sarabetsuChiban = csvFile([
  { name: '字更別基線', header: 'prc_num1,prc_num2,prc_num3,lng,lat', rows: ['1,,,143.1,42.6'] },
  { name: '字更別南一線', header: 'prc_num1,prc_num2,prc_num3,lng,lat', rows: ['92,,,143.20,42.65', '93,,,143.21,42.66', '93,2,,143.22,42.67'] },
], '地番');

const kasumigasekiRsdt = csvFile([
  { name: '霞が関三丁目', header: 'blk_num,rsdt_num,rsdt_num2,lng,lat', rows: ['5,1,,139.7451,35.6714', '6,1,,139.7461,35.6720', '6,2,,139.7459,35.6719'] },
], '住居表示');
const kasumigasekiChiban = csvFile([
  { name: '霞が関一丁目', header: 'prc_num1,prc_num2,prc_num3,lng,lat', rows: ['1,1,,,', '3,,,,'] },
], '地番');

const FILES: Record<string, unknown> = {
  [`${ABR_BASE}.json`]: {
    data: [
      { pref: '北海道', cities: [{ county: '河西郡', city: '更別村', point: [143.18, 42.65] }, { city: '札幌市', ward: '中央区', point: [141.35, 43.06] }] },
      { pref: '東京都', cities: [{ city: '千代田区', point: [139.75, 35.69] }] },
    ],
  },
  [`${ABR_BASE}/${encodeURIComponent('北海道')}/${encodeURIComponent('河西郡更別村')}.json`]: {
    data: [
      { koaza: '字更別基線', csv_ranges: { 地番: sarabetsuChiban.ranges['字更別基線'] } },
      { koaza: '字更別南一線', point: [143.19, 42.64], csv_ranges: { 地番: sarabetsuChiban.ranges['字更別南一線'] } },
      { koaza: '字更別', point: [143.197, 42.658] },
    ],
  },
  [`${ABR_BASE}/${encodeURIComponent('東京都')}/${encodeURIComponent('千代田区')}.json`]: {
    data: [
      { oaza_cho: '霞が関', chome: '一丁目', chome_n: 1, rsdt: true, point: [139.7525, 35.6739], csv_ranges: { 地番: kasumigasekiChiban.ranges['霞が関一丁目'] } },
      { oaza_cho: '霞が関', chome: '三丁目', chome_n: 3, rsdt: true, point: [139.7469, 35.6718], csv_ranges: { 住居表示: kasumigasekiRsdt.ranges['霞が関三丁目'] } },
    ],
  },
};
const CSV: Record<string, Buffer> = {
  [`${ABR_BASE}/${encodeURIComponent('北海道')}/${encodeURIComponent('河西郡更別村-地番.txt')}`]: sarabetsuChiban.text,
  [`${ABR_BASE}/${encodeURIComponent('東京都')}/${encodeURIComponent('千代田区-住居表示.txt')}`]: kasumigasekiRsdt.text,
  [`${ABR_BASE}/${encodeURIComponent('東京都')}/${encodeURIComponent('千代田区-地番.txt')}`]: kasumigasekiChiban.text,
};

/** A fetch over the files above (Range honoured), GSI answering `gsi`; every address asked is noted. */
function fakeFetch(gsi: unknown[] = []) {
  const asked: string[] = [];
  const impl = async (url: string, init: { headers?: Record<string, string> } = {}) => {
    asked.push(url);
    if (url.startsWith(GSI)) return new Response(JSON.stringify(gsi), { status: 200 });
    if (Object.hasOwn(FILES, url)) return new Response(JSON.stringify(FILES[url]), { status: 200 });
    if (Object.hasOwn(CSV, url)) {
      const range = /bytes=(\d+)-(\d+)/.exec(init.headers?.Range ?? '');
      const body = range ? CSV[url].subarray(Number(range[1]), Number(range[2]) + 1) : CSV[url];
      return new Response(new Uint8Array(body), { status: range ? 206 : 200 });
    }
    return new Response('not here', { status: 404 });
  };
  return { impl: impl as unknown as typeof fetch, asked };
}

test('kanji numbers become digits, and the key of a name drops 大字/字 and evens ヶ/が', () => {
  assert.equal(kanjiNumbersToArabic('更別南一線'), '更別南1線');
  assert.equal(kanjiNumbersToArabic('二十三番地'), '23番地');
  assert.equal(kanjiNumbersToArabic('百五'), '105');
  assert.equal(addressKey('大字更別字更別南一線'), '更別更別南1線');
  assert.equal(addressKey('霞ヶ関'), addressKey('霞が関'));
});

test('the numbers after the town: 番地, 番-号, 1-2, の', () => {
  assert.deepEqual(parseNumbers('93番地'), [93, null]);
  assert.deepEqual(parseNumbers('3番1号'), [3, 1]);
  assert.deepEqual(parseNumbers('-3-1'), [3, 1]);
  assert.deepEqual(parseNumbers('93ノ2'), [93, 2]);
  assert.deepEqual(parseNumbers(''), [null, null]);
});

test('a rural address with a land lot number is found to the lot (地番), from the data alone', async () => {
  const { impl, asked } = fakeFetch();
  const { place, problem } = await findFineAddress('北海道河西郡更別村字更別南1線93番地', impl);
  assert.equal(problem, null);
  assert.deepEqual([place!.lat, place!.lon, place!.level, place!.source], [42.66, 143.21, 'chiban', 'abr']);
  assert.equal(place!.title, '北海道河西郡更別村字更別南一線93番地');
  assert.ok(!asked.some((u) => u.startsWith(GSI)), 'GSI is not asked when the data found the lot');
});

test('a lot with a branch number is found to the branch; the county may be left out', async () => {
  const { impl } = fakeFetch();
  const { place } = await findFineAddress('北海道更別村字更別南一線93-2', impl);
  assert.deepEqual([place!.lat, place!.lon, place!.level], [42.67, 143.22, 'chiban']);
});

test('a lot the data does not have: the town (字), and the level says so', async () => {
  const { impl } = fakeFetch();
  const { place } = await findFineAddress('北海道河西郡更別村字更別南1線999番地', impl);
  assert.deepEqual([place!.lat, place!.lon, place!.level, place!.numbersTyped], [42.64, 143.19, 'town', true]);
});

test('a 住居表示 address is found to the 号, and to the 番 when the 号 is not there', async () => {
  const { impl } = fakeFetch();
  const go = (await findFineAddress('東京都千代田区霞が関3丁目6番2号', impl)).place!;
  assert.deepEqual([go.lat, go.lon, go.level, go.title], [35.6719, 139.7459, 'go', '東京都千代田区霞が関三丁目6番2号']);
  const ban = (await findFineAddress('東京都千代田区霞ヶ関三丁目6-9', impl)).place!;
  assert.deepEqual([ban.lat, ban.lon, ban.level, ban.title], [35.672, 139.7461, 'ban', '東京都千代田区霞が関三丁目6番']);
});

test('the prefecture may be left out when the municipality says it', async () => {
  const { impl } = fakeFetch();
  const { place } = await findFineAddress('千代田区霞が関3-5-1', impl);
  assert.deepEqual([place!.lat, place!.lon, place!.level], [35.6714, 139.7451, 'go']);
});

test('when the data stops at the town, GSI answering to the 番 is taken', async () => {
  const { impl, asked } = fakeFetch([{ geometry: { coordinates: [139.750717, 35.672325] }, properties: { title: '東京都千代田区霞が関一丁目３番' } }]);
  const { place } = await findFineAddress('東京都千代田区霞が関1-3-1', impl);
  assert.deepEqual([place!.lat, place!.lon, place!.level, place!.source], [35.672325, 139.750717, 'ban', 'gsi']);
  assert.ok(asked.some((u) => u.startsWith(GSI)));
});

test('when GSI is no finer than the town, the data\'s town is kept', async () => {
  const { impl } = fakeFetch([{ geometry: { coordinates: [139.75, 35.67] }, properties: { title: '東京都千代田区霞が関一丁目' } }]);
  const { place } = await findFineAddress('東京都千代田区霞が関1-3-1', impl);
  assert.deepEqual([place!.lat, place!.lon, place!.level, place!.source], [35.6739, 139.7525, 'town', 'abr']);
});

test('a place the data does not know goes to GSI as before; nothing anywhere is not-found', async () => {
  const hit = fakeFetch([{ geometry: { coordinates: [135.5, 34.7] }, properties: { title: '大阪府大阪市北区梅田' } }]);
  const { place } = await findFineAddress('大阪府大阪市北区梅田3-1-1', hit.impl);
  assert.deepEqual([place!.lat, place!.lon, place!.level, place!.source, place!.title], [34.7, 135.5, 'gsi', 'gsi', '大阪府大阪市北区梅田']);
  const none = fakeFetch([]);
  assert.deepEqual(await findFineAddress('どこにもない場所', none.impl), { place: null, problem: 'not-found' });
});

test('the data being down still lets GSI answer; both down is search-failed', async () => {
  const gsiOnly = (async (url: string) => (url.startsWith(GSI)
    ? new Response(JSON.stringify([{ geometry: { coordinates: [143.197174, 42.658699] }, properties: { title: '北海道更別村更別' } }]), { status: 200 })
    : new Response('down', { status: 503 }))) as unknown as typeof fetch;
  const { place } = await findFineAddress('北海道河西郡更別村字更別南1線93番地', gsiOnly);
  assert.deepEqual([place!.level, place!.source], ['gsi', 'gsi']);
  const down = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
  assert.deepEqual(await findFineAddress('北海道河西郡更別村', down), { place: null, problem: 'search-failed' });
});

test('only the place goes out: the data is asked for files by prefecture and municipality, never the typed numbers', async () => {
  const { impl, asked } = fakeFetch();
  await findFineAddress('北海道河西郡更別村字更別南1線93番地', impl);
  for (const url of asked) assert.doesNotMatch(decodeURIComponent(url), /93|南1線|更別南一線/);
});

test('the line under the address says how fine the place found is', () => {
  const at = (level: FineAddress['level'], numbersTyped = true): FineAddress => ({ lat: 0, lon: 0, title: 'x', level, source: 'abr', numbersTyped });
  assert.equal(foundLineKey(at('go')), 'geoFoundGo');
  assert.equal(foundLineKey(at('ban')), 'geoFoundBan');
  assert.equal(foundLineKey(at('chiban')), 'geoFoundChiban');
  assert.equal(foundLineKey(at('town')), 'geoFoundTownNoNumber');
  assert.equal(foundLineKey(at('town', false)), 'geoFoundTown');
  assert.equal(foundLineKey(at('city')), 'geoFoundCity');
  assert.equal(foundLineKey(at('gsi')), 'geoFoundGsi');
  assert.match(WORDS.geoFoundChiban.ja, /地番まで/);
  assert.match(WORDS.geoFoundTownNoNumber.ja, /町・字まで/);
});

test('the credit of the address data names the Address Base Registry, Geolonia, CC BY 4.0 and the processing', () => {
  assert.match(WORDS.addressCredit.ja, /アドレス・ベース・レジストリ.*デジタル庁.*Geolonia.*CC BY 4\.0.*加工/);
  for (const part of [/Address Base Registry/, /Digital Agency/, /Geolonia/, /CC BY 4\.0/, /processed/]) assert.match(WORDS.addressCredit.en, part);
  assert.match(WORDS.addressCreditChiban.ja, /登記所備付地図データ/);
  assert.match(WORDS.geoHint.ja, /Geolonia/);
  assert.match(WORDS.geoHint.ja, /国土地理院の住所検索/);
});
