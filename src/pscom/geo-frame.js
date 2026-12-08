// Copied from app/src/geo-frame.js of ps-com (commit 99e9a78).
// Copied 2026-12-08, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * Where a record's frame sits on the earth, in numbers. **Touches neither three nor the DOM.**
 *
 * A record may carry an `anchor`: the latitude and longitude of its origin (marker 1) and the
 * bearing of its +X, clockwise from true north (the same shape `sites.js` has had for a site
 * declaration). With it a public background (PLATEAU's 3D tiles on a GSI aerial photo) can be
 * laid under the record, in the record's own frame: +Y up, a metre a metre. The height is not
 * carried; the ground is found from what is loaded.
 *
 * The design: docs/superpowers/specs/2026-11-26-geo-background-design.md (robo).
 */

const A = 6378137;                 // WGS84: the equatorial radius [m]
const E2 = 6.69437999014e-3;       // and the first eccentricity squared
const RAD = Math.PI / 180;

const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/** "42.65132, 143.18545" (a comma or any space between) → { lat, lon }, or null. */
export function parseLatLon(text) {
  const parts = String(text ?? '').trim().split(/[\s,、，]+/u).filter(Boolean);
  if (parts.length !== 2 || !parts.every((p) => /^[-+]?\d+(\.\d+)?$/.test(p))) return null;
  const [lat, lon] = parts.map(Number);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

/** A record's `anchor`, read strictly: { lat, lon, bearingDeg } with the bearing in 0..360, or null. */
export function parseAnchor(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { lat, lon, bearingDeg = 0 } = raw;
  if (!isNumber(lat) || !isNumber(lon) || !isNumber(bearingDeg)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon, bearingDeg: ((bearingDeg % 360) + 360) % 360 };
}

/** Latitude, longitude [deg] and height above the ellipsoid [m] → earth-centred [x, y, z] in metres. */
export function ecefOf(latDeg, lonDeg, h) {
  const p = latDeg * RAD, l = lonDeg * RAD;
  const sp = Math.sin(p), cp = Math.cos(p);
  const n = A / Math.sqrt(1 - E2 * sp * sp);
  return [(n + h) * cp * Math.cos(l), (n + h) * cp * Math.sin(l), (n * (1 - E2) + h) * sp];
}

/**
 * The matrix that takes earth-centred metres into the record's frame, with the anchor at height
 * `h` on the origin: +X along the bearing, +Y up, +Z = X × Y (south when +X is east).
 * Sixteen numbers, column-major, as three's `Matrix4.fromArray` takes them.
 */
export function frameFromEcef(anchor, h = 0) {
  const p = anchor.lat * RAD, l = anchor.lon * RAD, b = (anchor.bearingDeg ?? 0) * RAD;
  const sp = Math.sin(p), cp = Math.cos(p), sl = Math.sin(l), cl = Math.cos(l);
  const east = [-sl, cl, 0], north = [-sp * cl, -sp * sl, cp], up = [cp * cl, cp * sl, sp];
  const mix = (u, ku, v, kv) => [u[0] * ku + v[0] * kv, u[1] * ku + v[1] * kv, u[2] * ku + v[2] * kv];
  const x = mix(north, Math.cos(b), east, Math.sin(b));
  const z = mix(east, Math.cos(b), north, -Math.sin(b));
  const o = ecefOf(anchor.lat, anchor.lon, h);
  const off = (v) => -(v[0] * o[0] + v[1] * o[1] + v[2] * o[2]);
  return [
    x[0], up[0], z[0], 0,
    x[1], up[1], z[1], 0,
    x[2], up[2], z[2], 0,
    off(x), off(up), off(z), 1,
  ];
}

/** The map tile (web mercator) a place is on at a zoom, with its fraction: { x, y }. */
export function tileOf(latDeg, lonDeg, zoom) {
  const n = 2 ** zoom;
  return {
    x: (lonDeg + 180) / 360 * n,
    y: (1 - Math.asinh(Math.tan(latDeg * RAD)) / Math.PI) / 2 * n,
  };
}

/** How many metres a tile is across at a latitude and zoom. */
export function tileSizeM(latDeg, zoom) {
  return 156543.03392804097 * Math.cos(latDeg * RAD) * 256 / 2 ** zoom;
}

/**
 * A place given as a tile position at a zoom → [x, z] in the record's frame, on the ground.
 * Web mercator keeps angles, so over the few hundred metres a background covers this is the
 * same as going by the earth to well under a metre.
 */
export function siteOfTile(anchor, zoom, tx, ty) {
  const own = tileOf(anchor.lat, anchor.lon, zoom);
  const size = tileSizeM(anchor.lat, zoom);
  const east = (tx - own.x) * size, north = -(ty - own.y) * size;
  const b = (anchor.bearingDeg ?? 0) * RAD;
  return [east * Math.sin(b) + north * Math.cos(b), east * Math.cos(b) - north * Math.sin(b)];
}

/**
 * When a public background is drawn enough to stop saying it is loading: every ground photo in (or
 * failed), and — where buildings are to come — the first of their models, or `modelWaitMs` after
 * they were asked for, so buildings that never come do not keep the sign up. `end()` settles it at
 * once (taken down, or the lookup failed). Pure: geo-background.js feeds it.
 *
 * @param {number} photos  how many ground photos are asked for
 * @returns {{ drawn: Promise<void>, photo(): void, models(expected: boolean): void, model(): void, end(): void }}
 */
export function drawnGate(photos, { wait = (fn, ms) => setTimeout(fn, ms), modelWaitMs = 15000 } = {}) {
  let left = photos;
  let models = null; // not known yet / none to come / waited for
  let settle;
  const drawn = new Promise((done) => { settle = done; });
  const check = () => { if (left <= 0 && models === false) settle(); };
  return {
    drawn,
    photo() { left -= 1; check(); },
    models(expected) {
      if (models !== null) return;
      models = Boolean(expected);
      if (models) wait(() => { models = false; check(); }, modelWaitMs);
      check();
    },
    model() { if (models !== null) { models = false; check(); } },
    end() { settle(); },
  };
}
