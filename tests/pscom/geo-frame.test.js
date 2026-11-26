import test from 'node:test';
import assert from 'node:assert/strict';
import { ecefOf, frameFromEcef, parseAnchor, parseLatLon, siteOfTile, tileOf, tileSizeM } from '../../src/pscom/geo-frame.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
// The crossing in Sarabetsu the trial stood on (2026-11-26)
const HERE = { lat: 42.65132, lon: 143.18545 };

function apply(m, [x, y, z]) {
  // m is column-major, as three's Matrix4.fromArray takes it
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
}

test('a pasted pair of numbers is read as latitude and longitude', () => {
  assert.deepEqual(parseLatLon('42.65132, 143.18545'), { lat: 42.65132, lon: 143.18545 });
  assert.deepEqual(parseLatLon('  42.65132　143.18545 '), { lat: 42.65132, lon: 143.18545 }, 'a full-width space');
  assert.deepEqual(parseLatLon('-33.9, 18.4'), { lat: -33.9, lon: 18.4 });
  assert.equal(parseLatLon('143.18545'), null, 'one number');
  assert.equal(parseLatLon('95, 10'), null, 'no such latitude');
  assert.equal(parseLatLon('10, 181'), null, 'no such longitude');
  assert.equal(parseLatLon('here'), null);
  assert.equal(parseLatLon(''), null);
});

test('a record\'s anchor is read strictly, and the bearing has a default', () => {
  assert.deepEqual(parseAnchor({ lat: 42.6, lon: 143.1, bearingDeg: 90 }), { lat: 42.6, lon: 143.1, bearingDeg: 90 });
  assert.deepEqual(parseAnchor({ lat: 42.6, lon: 143.1 }), { lat: 42.6, lon: 143.1, bearingDeg: 0 }, '+X to the north, as sites.js has it');
  assert.deepEqual(parseAnchor({ lat: 42.6, lon: 143.1, bearingDeg: 450, extra: 1 }), { lat: 42.6, lon: 143.1, bearingDeg: 90 }, 'turned into 0..360, nothing else kept');
  for (const bad of [null, undefined, 'x', [], { lat: '42', lon: 143 }, { lat: 91, lon: 0 }, { lat: 0, lon: 200 }, { lat: 0 }, { lat: NaN, lon: 0 }, { lat: 0, lon: 0, bearingDeg: 'n' }]) {
    assert.equal(parseAnchor(bad), null, JSON.stringify(bad));
  }
});

test('a point on the equator at longitude 0 is one earth radius along +X of the earth', () => {
  const [x, y, z] = ecefOf(0, 0, 0);
  assert.ok(near(x, 6378137) && near(y, 0) && near(z, 0));
  const pole = ecefOf(90, 0, 0);
  assert.ok(near(pole[2], 6356752.314245, 1e-3), String(pole[2]));
});

test('the anchor itself lands on the origin of the record\'s frame', () => {
  const m = frameFromEcef({ ...HERE, bearingDeg: 90 }, 215);
  const at = apply(m, ecefOf(HERE.lat, HERE.lon, 215));
  assert.ok(at.every((v) => near(v, 0, 1e-6)), String(at));
});

test('with +X to the east: up is +Y, north is -Z, a metre is a metre', () => {
  const m = frameFromEcef({ ...HERE, bearingDeg: 90 }, 215);
  const up = apply(m, ecefOf(HERE.lat, HERE.lon, 225));
  assert.ok(near(up[0], 0, 1e-6) && near(up[1], 10, 1e-6) && near(up[2], 0, 1e-6), String(up));
  // 0.001 degree of latitude to the north: about 111 m
  const north = apply(m, ecefOf(HERE.lat + 0.001, HERE.lon, 215));
  assert.ok(Math.abs(north[0]) < 0.01 && north[2] < -110 && north[2] > -112, String(north));
  const east = apply(m, ecefOf(HERE.lat, HERE.lon + 0.001, 215));
  assert.ok(east[0] > 81 && east[0] < 83 && Math.abs(east[2]) < 0.01, String(east));
});

test('with +X to the north (bearing 0), east is +Z', () => {
  const m = frameFromEcef({ ...HERE, bearingDeg: 0 }, 0);
  const north = apply(m, ecefOf(HERE.lat + 0.001, HERE.lon, 0));
  assert.ok(north[0] > 110 && Math.abs(north[2]) < 0.01, String(north));
  const east = apply(m, ecefOf(HERE.lat, HERE.lon + 0.001, 0));
  assert.ok(Math.abs(east[0]) < 0.01 && east[2] > 81, String(east));
});

test('the map tile of a place, and the size of a tile there', () => {
  // The crossing was read off the photo at zoom 18 as tile 235335 + 375/256, 96669 + 465/256
  const t = tileOf(HERE.lat, HERE.lon, 18);
  assert.ok(Math.abs(t.x - (235335 + 375 / 256)) < 0.01, String(t.x));
  assert.ok(Math.abs(t.y - (96669 + 465 / 256)) < 0.01, String(t.y));
  assert.ok(near(tileSizeM(HERE.lat, 18), 112.4, 0.1), String(tileSizeM(HERE.lat, 18)));
  assert.ok(near(tileSizeM(HERE.lat, 16), tileSizeM(HERE.lat, 18) * 4, 1e-9));
});

test('a place on a tile, in the record\'s frame, agrees with going by the earth', () => {
  const anchor = { ...HERE, bearingDeg: 90 };
  const t = tileOf(HERE.lat, HERE.lon, 18);
  const own = siteOfTile(anchor, 18, t.x, t.y);
  assert.ok(near(own[0], 0, 1e-6) && near(own[1], 0, 1e-6), String(own));
  // one tile to the east and one to the south
  const far = siteOfTile(anchor, 18, t.x + 1, t.y + 1);
  assert.ok(near(far[0], tileSizeM(HERE.lat, 18)) && near(far[1], tileSizeM(HERE.lat, 18)), String(far));
  // the same corner by latitude and longitude: within half a metre over 160 m
  const n = 2 ** 18;
  const lon = (t.x + 1) / n * 360 - 180;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (t.y + 1) / n))) * 180 / Math.PI;
  const byEarth = apply(frameFromEcef(anchor, 0), ecefOf(lat, lon, 0));
  assert.ok(Math.abs(byEarth[0] - far[0]) < 0.5 && Math.abs(byEarth[2] - far[1]) < 0.5, `${byEarth} vs ${far}`);
  // turned to face north: east is +Z, south is -X
  const turned = siteOfTile({ ...HERE, bearingDeg: 0 }, 18, t.x + 1, t.y + 1);
  assert.ok(near(turned[0], -tileSizeM(HERE.lat, 18)) && near(turned[1], tileSizeM(HERE.lat, 18)), String(turned));
});
