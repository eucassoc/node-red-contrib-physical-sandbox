// Copied from app/src/site-registry.js of ps-com (commit 533b010).
// Copied 2026-12-12, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
// The site registry's rules: one registered coordinate frame per real place (sites/<id>.json),
// and the judgement of whether what a camera sees is a place already registered.
// **Pictures stay on the device**: a site file never holds a pixel, a patch or a thumbnail.
// Same rule as sites.js: a file that does not hold up is dropped, not repaired.
// Pure: no DOM, no three.js.
import { parseFloor } from './floor-frame.js';
import { MATCH_MIN } from './patch-track.js';

export const SITE_ID_RE = /^s-[0-9]{10,16}$/;

const KINDS = ['floor', 'raised', 'scale'];
const METHODS = ['eye', 'tracked', 'cameraInfo'];
const PICTURE_KEYS = ['pixel', 'patch', 'thumb'];
const MAX_LINEUPS = 50;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const numOrNull = (v) => (isNum(v) ? v : null);

function lineupEntry(l) {
  return {
    at: l.at,
    method: l.method,
    residualPx: numOrNull(l.residualPx),
    residualM: numOrNull(l.residualM),
    device: typeof l.device === 'string' ? l.device : null,
  };
}

// Whitelist copy: nothing but the named keys can get through, so no picture data by any path.
function pointEntry(p) {
  return {
    id: p.id,
    kind: p.kind,
    site: { x: p.site.x, y: p.site.y, z: p.site.z },
    note: typeof p.note === 'string' ? p.note : '',
    ...(typeof p.baseId === 'string' && p.baseId ? { baseId: p.baseId } : {}),
  };
}

function cameraEntry(c) {
  if (!c || !isNum(c.width) || !isNum(c.height)) return null;
  return {
    width: c.width,
    height: c.height,
    ...(c.intr ? { intr: structuredClone(c.intr) } : {}),
    ...(c.extr ? { extr: structuredClone(c.extr) } : {}),
  };
}

/** A new site file from a finished line-up. Pixels are stripped; a floor that fails is stored as null. */
export function newSite({ floor, fixedPoints, lineup, camera, now = Date.now }) {
  const at = now();
  return {
    id: `s-${at}`,
    createdAt: at,
    updatedAt: at,
    floor: parseFloor(floor).floor,
    fixedPoints: (fixedPoints ?? []).map(pointEntry),
    lineups: lineup ? [lineupEntry(lineup)] : [],
    camera: cameraEntry(camera),
  };
}

/** @returns {{ site: object|null, problems: string[] }} */
export function parseSiteFile(raw) {
  const id = raw?.id;
  if (typeof id !== 'string' || !SITE_ID_RE.test(id)) return { site: null, problems: ['a site file has a bad id'] };

  const problems = [];
  if (!isNum(raw.createdAt) || !isNum(raw.updatedAt)) problems.push(`${id}: createdAt and updatedAt have to be numbers`);

  const floor = parseFloor(raw.floor);
  if (floor.problem) problems.push(`${id}: floor is malformed (${floor.problem})`);

  if (!Array.isArray(raw.fixedPoints)) problems.push(`${id}: fixedPoints has to be a list`);
  for (const p of Array.isArray(raw.fixedPoints) ? raw.fixedPoints : []) {
    const pid = p?.id;
    if (typeof pid !== 'string' || !pid) { problems.push(`${id}: a fixed point has no id`); continue; }
    const pic = PICTURE_KEYS.find((k) => p[k] !== undefined);
    if (pic) problems.push(`${id}: fixed point ${pid} carries ${pic} (pictures stay on the device)`);
    if (!KINDS.includes(p.kind)) problems.push(`${id}: fixed point ${pid} has an unknown kind`);
    if (!p.site || !isNum(p.site.x) || !isNum(p.site.y) || !isNum(p.site.z)) {
      problems.push(`${id}: fixed point ${pid} needs finite site coordinates`);
    }
  }

  if (!Array.isArray(raw.lineups)) problems.push(`${id}: lineups has to be a list`);
  for (const l of Array.isArray(raw.lineups) ? raw.lineups : []) {
    if (!METHODS.includes(l?.method)) problems.push(`${id}: a lineup has an unknown method`);
    else if (!isNum(l.at)) problems.push(`${id}: a lineup needs a time`);
  }

  if (raw.camera !== null && raw.camera !== undefined && !cameraEntry(raw.camera)) {
    problems.push(`${id}: camera needs a width and a height`);
  }

  if (problems.length > 0) return { site: null, problems };
  return {
    site: {
      id,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      floor: floor.floor,
      fixedPoints: raw.fixedPoints.map(pointEntry),
      lineups: raw.lineups.map(lineupEntry),
      camera: cameraEntry(raw.camera),
    },
    problems: [],
  };
}

/** A copy of the site with the line-up first (newest first), cut at max. */
export function withLineup(site, lineup, max = MAX_LINEUPS) {
  return {
    ...site,
    updatedAt: Date.now(),
    lineups: [lineupEntry(lineup), ...site.lineups].slice(0, max),
  };
}

/**
 * The same place specified again (a redo on a known site): a new copy under the same id and
 * createdAt, with these fixed points and this camera, the line-up first, `updatedAt` now. The
 * floor is kept unless one is given (a new floor made again). Pixels are stripped, as in newSite.
 */
export function replaceAnchors(site, fixedPoints, camera, lineup, floor = undefined, now = Date.now) {
  return {
    id: site.id,
    createdAt: site.createdAt,
    updatedAt: now(),
    floor: floor === undefined ? structuredClone(site.floor ?? null) : parseFloor(floor).floor,
    fixedPoints: (fixedPoints ?? []).map(pointEntry),
    lineups: [lineupEntry(lineup), ...(site.lineups ?? [])].slice(0, MAX_LINEUPS),
    camera: cameraEntry(camera),
  };
}

/** The fixed points the device store needs keys (pixel + patch) for. */
export function pointsForStore(site) {
  return site.fixedPoints.map((p) => ({ id: p.id }));
}

/** Whether what was found in the picture is one known site, several, or none. */
export function matchSite(sites, found) {
  const matching = [];
  for (const site of sites) {
    const anchors = site.fixedPoints.filter((p) => p.kind === 'floor' || p.kind === 'raised');
    if (anchors.length === 0) continue;
    const hit = anchors.filter((a) => found.some((f) => f.siteId === site.id && f.pointId === a.id && f.score >= MATCH_MIN));
    if (hit.length * 2 >= anchors.length) matching.push(site.id);
  }
  if (matching.length === 0) return { kind: 'none' };
  if (matching.length === 1) return { kind: 'one', siteId: matching[0] };
  return { kind: 'ambiguous', siteIds: matching.sort() };
}
