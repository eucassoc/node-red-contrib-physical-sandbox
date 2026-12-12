import test from 'node:test';
import assert from 'node:assert/strict';
import { newSite, parseSiteFile, withLineup, replaceAnchors, pointsForStore, matchSite, SITE_ID_RE } from '../../src/pscom/site-registry.js';

const corners = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 0, z: 3 }, { x: 0, y: 0, z: 3 }];
const pts = () => [
  { id: 'k1', kind: 'floor', site: { x: 0, y: 0, z: 0 }, pixel: { u: 1, v: 2 }, patch: [1, 2], note: 'door' },
  { id: 'k2', kind: 'floor', site: { x: 4, y: 0, z: 0 }, pixel: { u: 3, v: 4 }, note: '' },
  { id: 'k3', kind: 'floor', site: { x: 4, y: 0, z: 3 }, pixel: { u: 5, v: 6 }, note: '' },
  { id: 'k4', kind: 'raised', baseId: 'k1', site: { x: 0, y: 1, z: 0 }, pixel: { u: 7, v: 8 }, note: '' },
];
const lu = { method: 'tracked', residualPx: 1.5, residualM: 0.02, at: 1700000000500 };
const make = (now = () => 1700000000000) => newSite({ floor: { source: 'corners', corners }, fixedPoints: pts(), lineup: lu, camera: { width: 640, height: 480 }, now });

test('a new site has an id, a floor, its fixed points without pixels, and one lineup', () => {
  const input = pts();
  const site = newSite({ floor: { source: 'corners', corners }, fixedPoints: input, lineup: lu, camera: { width: 640, height: 480 }, now: () => 1700000000000 });
  assert.match(site.id, SITE_ID_RE);
  assert.equal(site.id, 's-1700000000000');
  assert.equal(site.floor.corners.length, 4);
  assert.equal(site.fixedPoints.length, 4);
  assert.ok(!JSON.stringify(site).match(/pixel|patch|thumb/));
  assert.equal(site.fixedPoints[3].baseId, 'k1');
  assert.deepEqual(site.lineups, [{ at: 1700000000500, method: 'tracked', residualPx: 1.5, residualM: 0.02, device: null }]);
  assert.equal(input[0].pixel.u, 1, 'input untouched');
  assert.equal(newSite({ floor: { source: 'bad' }, fixedPoints: [], lineup: lu, camera: null }).floor, null);
  assert.deepEqual(parseSiteFile(site).problems, []);
  assert.deepEqual(pointsForStore(site), [{ id: 'k1' }, { id: 'k2' }, { id: 'k3' }, { id: 'k4' }]);
});

test('a site file with a pixel in a fixed point is refused (pictures stay on the device)', () => {
  const good = make();
  for (const key of ['pixel', 'patch', 'thumb']) {
    const bad = structuredClone(good);
    bad.fixedPoints[0][key] = { u: 1, v: 2 };
    const { site, problems } = parseSiteFile(bad);
    assert.equal(site, null);
    assert.match(problems[0], new RegExp(`^${good.id}: .*pictures stay on the device`));
  }
  const kind = structuredClone(good); kind.fixedPoints[0].kind = 'wall';
  assert.equal(parseSiteFile(kind).site, null);
  const nan = structuredClone(good); nan.fixedPoints[0].site.x = null;
  assert.equal(parseSiteFile(nan).site, null);
  const meth = structuredClone(good); meth.lineups[0].method = 'magic';
  assert.equal(parseSiteFile(meth).site, null);
  assert.equal(parseSiteFile({ ...good, id: 'x-1' }).site, null);
});

test('lineups are kept newest first and cut at max', () => {
  const site = make();
  const before = JSON.stringify(site);
  let s = site;
  for (let i = 1; i <= 4; i++) s = withLineup(s, { ...lu, at: 1700000001000 + i, device: 'ipad' }, 3);
  assert.equal(s.lineups.length, 3);
  assert.deepEqual(s.lineups.map((l) => l.at), [1700000001004, 1700000001003, 1700000001002]);
  assert.equal(s.lineups[0].device, 'ipad');
  assert.equal(JSON.stringify(site), before, 'input untouched');
  assert.ok(s.updatedAt >= site.updatedAt);
});

test('replaceAnchors keeps the id and replaces the points', () => {
  const site = withLineup(make(), { ...lu, at: 1700000000600 });
  const before = JSON.stringify(site);
  const points = [
    { id: 'k1', kind: 'floor', site: { x: 1, y: 0, z: 1 }, pixel: { u: 9, v: 9 }, note: 'column' },
    { id: 'k2', kind: 'floor', site: { x: 3, y: 0, z: 1 }, note: '' },
  ];
  const camera = { width: 1280, height: 720, intr: { fx: 1 }, extr: { R: [1], t: [0] } };
  const next = replaceAnchors(site, points, camera, { method: 'tracked', residualPx: null, residualM: null, at: 1700000000900 });
  assert.equal(next.id, site.id);
  assert.equal(next.createdAt, site.createdAt);
  assert.ok(next.updatedAt >= site.updatedAt);
  assert.deepEqual(next.fixedPoints.map((p) => p.id), ['k1', 'k2']);
  assert.equal(next.fixedPoints[0].note, 'column');
  assert.ok(!JSON.stringify(next).match(/pixel|patch|thumb/), 'no picture data');
  assert.deepEqual(next.camera, camera);
  assert.deepEqual(next.lineups.map((l) => l.at), [1700000000900, 1700000000600, 1700000000500]);
  assert.deepEqual(next.floor, site.floor);
  assert.equal(JSON.stringify(site), before, 'input untouched');
  assert.deepEqual(parseSiteFile(next).problems, []);
  // A floor given with it replaces the old one (a new floor made again)
  const floor = { source: 'corners', corners: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 5, y: 0, z: 2 }, { x: 0, y: 0, z: 2 }] };
  assert.equal(replaceAnchors(site, points, camera, lu, floor).floor.corners[1].x, 5);
});

test('one site whose points are mostly found is "one"; two such sites are "ambiguous"; none is "none"', () => {
  const mk = (id) => ({ ...make(), id, fixedPoints: make().fixedPoints.concat([{ id: 's1', kind: 'scale', site: { x: 1, y: 0, z: 1 }, note: '' }]) });
  const a = mk('s-1700000000001');
  const b = mk('s-1700000000002');
  const hit = (siteId, ids, score = 0.9) => ids.map((pointId) => ({ siteId, pointId, score }));
  assert.deepEqual(matchSite([a, b], hit(a.id, ['k1', 'k2'])), { kind: 'one', siteId: a.id });
  assert.deepEqual(matchSite([a, b], [...hit(b.id, ['k1', 'k2']), ...hit(a.id, ['k3', 'k4'])]), { kind: 'ambiguous', siteIds: [a.id, b.id] });
  assert.deepEqual(matchSite([a, b], hit(a.id, ['k1'])), { kind: 'none' });
  assert.deepEqual(matchSite([a, b], hit(a.id, ['k1', 'k2'], 0.5)), { kind: 'none' });
  assert.deepEqual(matchSite([], []), { kind: 'none' });
});

// The site-frame schema lives in the open build's repository (schema/); PS.com keeps none,
// so the site file is not validated against it here (parseSiteFile above is what the app reads with)
