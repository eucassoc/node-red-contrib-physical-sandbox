// Copied from app/src/fixed-flow.js of ps-com (commit 533b010).
// Copied 2026-12-12, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
// The steps of fixing a site on the PC video screen by its fixed points (基準点): four points on
// objects that do not move define the site's frame. Pure: no three.js, no DOM.
//
//   idle → confirming-anchors (a known site: its anchors are looked for in the picture)
//        → scale (the real room's corners 1–4) → edge (no floor: the lengths 1→2, then 2→3) → scale-ready
//          → picking-anchors (four fixed objects) → deciding → tracking | untracked
//   scale-ready ─(the solve fails)→ flat: the other ways are offered
//   scale-ready ─(a recording's floor clicked the other way round)→ scale, from corner 1 again
//   any step ─other-ways→ the same step with "line up by eye" offered ─by-eye→ by-eye
//
// The scale corners only give the camera its size and lens: they are `kind: 'scale'` in the site
// file and never count as anchors (fixed-points.js's pointProblems). **By eye is reachable only
// through "other ways"**, so it is never the way in. A loss (the tracked anchors not seen for
// several frames) stays until the fixed points are specified again: nothing clears it silently.
//
// **The first day has no residual.** The scale solve fits the very corners it was solved from
// (seven unknowns from eight numbers when the lens is guessed) and the anchors are then defined
// through that pose, so nothing independent is left to measure: the band says so
// (lineup.firstDay). A residual comes from a later match of the anchors, or from a recording's
// own floor seen through a calibrated lens.
import { rayThroughPixel, floorHit, projectPoint } from './camera-model.js';
import { refinePose, floorScaleFromEdge } from './pose-solve.js';
import { addFloorPoint, addRaisedPoint, moveFloorPoint, pointProblems, lineupWords, spreadFor, MIN_ANCHORS } from './fixed-points.js';

/** How long the band says the camera moved [ms]. */
export const MOVED_SHOW_MS = 3000;

/** A residual this many times the others' median, and above OUTLIER_MIN_PX, marks an anchor as moved. */
const OUTLIER_TIMES = 3;
const OUTLIER_MIN_PX = 2;

export const FIXED_IDLE = Object.freeze({
  step: 'idle',
  hasFloor: false,
  notes: [],
  corners: null,
  scale: [],
  edgeM: null,
  edge23M: null,
  /** Whether the depth (corner 2→3) had to be typed: the picture could not tell it (pose-solve.js's floorFromClicks). */
  depthAsked: false,
  siteCorners: null,
  points: [],
  found: [],
  siteId: null,
  otherWays: false,
  offFloor: false,
  lineup: null,
  movedAt: null,
  lost: false,
  noPatches: false,
  // Decided from the floor's corners alone: no fixed object was given, so nothing is followed
  cornersOnly: false,
  reversed: false,
  replacing: null,
});

const EYE = Object.freeze({ method: 'eye', residualPx: null, residualM: null });
// A camera taken as given (by eye, or a calibration) keeps its method until the points re-solve it
// A first day's (`firstDay`) residual is none: the pose was solved from what it is measured on
const solvedLineup = (e) => {
  const method = e.method ?? 'tracked';
  const none = method === 'eye' || Boolean(e.firstDay);
  return {
    method,
    residualPx: none ? null : (e.residualPx ?? null),
    residualM: none ? null : (e.residualM ?? null),
    ...(e.firstDay && method !== 'eye' ? { firstDay: true } : {}),
  };
};
const anchorCount = (points) => points.filter((p) => p.kind === 'floor' || p.kind === 'raised').length;

function begin(event) {
  const base = {
    ...FIXED_IDLE,
    hasFloor: Boolean(event.hasFloor),
    notes: Array.isArray(event.notes) ? event.notes : [],
    corners: Array.isArray(event.corners) ? event.corners : null,
    // A redo on a known site: what is decided next replaces that site, under the same id
    replacing: typeof event.replacing === 'string' ? event.replacing : null,
  };
  const known = event.knownSite;
  if (known?.siteId && Array.isArray(known.found)) {
    return { ...base, step: 'confirming-anchors', siteId: known.siteId, found: known.found.map((f) => ({ id: f.id, pixel: f.pixel ?? null })) };
  }
  // A camera whose lens and pose are known already (a calibration, or a line-up by eye): no scale
  if (event.given) return { ...base, step: 'picking-anchors', lineup: event.given.lineup ?? null };
  return { ...base, step: 'scale' };
}

/**
 * What a 'start' event carries of the recording's floor: whether there is one, its corners' notes
 * and the corners themselves. **Every start passes all three**, a known site's too: a redo from
 * it goes to the size, and the size of a recording with a floor stands on these corners.
 */
export function floorFields(floor) {
  return {
    hasFloor: Boolean(floor),
    notes: floor ? floor.corners.map((c) => c.note ?? '') : [],
    corners: floor ? floor.corners.map((c) => ({ x: c.x, y: c.y ?? 0, z: c.z })) : null,
  };
}

/** What stops the picked anchors from being decided, on this place's floor (a small floor asks for less room). */
export function anchorProblems(state) {
  return pointProblems(state.points, spreadFor(state.siteCorners));
}

/** Whether the step's 決定 can be pressed. */
export function canDecide(state) {
  if (state.step === 'confirming-anchors') return state.found.length > 0 && state.found.every((f) => f.pixel);
  // The corners and the lengths are enough (2026-11-17: fixed objects are no longer asked for).
  // Given some — an agent's proposal — there have to be four, spread out
  if (state.step === 'picking-anchors') return anchorCount(state.points) === 0 || anchorProblems(state).decidable;
  return false;
}

/**
 * @param {object} state
 * @param {{type: string}} event 'start' | 'scale-click' | 'edge' | 'scale-solved' | 'anchor' | 'raise'
 *   | 'found-click' | 'confirm' | 'decide' | 'decided' | 'moved' | 'lost' | 'redo' | 'other-ways'
 *   | 'by-eye' | 'camera-switched' | 'stop'
 * @returns the next state; the same object when the event does not apply
 */
export function nextFixedStep(state, event) {
  switch (event?.type) {
    case 'start':
      return begin(event);

    case 'scale-click': {
      if (state.step !== 'scale') return state;
      const scale = [...state.scale, { u: event.pixel.u, v: event.pixel.v }];
      if (scale.length < 4) return { ...state, scale, reversed: false };
      if (!state.hasFloor) return { ...state, scale, reversed: false, step: 'edge' };
      return { ...state, scale, reversed: false, step: 'scale-ready', siteCorners: state.corners };
    }

    // A new floor's length, corner 1→2. The depth (2→3) is the picture's (the view works it out
    // from the four corners); only a floor seen straight on has it typed (`depth-needed`)
    case 'edge': {
      if (state.step !== 'edge' || state.edgeM != null || !(Number.isFinite(event.edgeM) && event.edgeM > 0)) return state;
      return { ...state, edgeM: event.edgeM };
    }

    case 'depth-needed':
      if (state.step !== 'edge' || state.edgeM == null) return state;
      return { ...state, depthAsked: true };

    // The corners fix no lens even with the depth: the same way out as a solve that found the floor flat
    case 'edge-flat':
      if (state.step !== 'edge') return state;
      return { ...state, step: 'flat', otherWays: true };

    case 'edge23': {
      if (state.step !== 'edge' || state.edgeM == null || !(Number.isFinite(event.edge23M) && event.edge23M > 0)) return state;
      return {
        ...state, step: 'scale-ready', edge23M: event.edge23M,
        siteCorners: floorScaleFromEdge(state.scale, state.edgeM, event.edge23M),
      };
    }

    // `siteCorners`: the corners the solve stood on (a new floor clicked the other way round is
    // mirrored back). `lensKnown`: the lens came calibrated. Only a recording's floor seen through
    // a known lens leaves the corners anything to be measured by.
    case 'scale-solved':
      if (state.step !== 'scale-ready') return state;
      if (event.ok) {
        const firstDay = !(state.hasFloor && event.lensKnown);
        return {
          ...state, step: 'picking-anchors', siteCorners: event.siteCorners ?? state.siteCorners,
          lineup: solvedLineup({ ...event, firstDay }),
        };
      }
      if (event.reason === 'mirrored') {
        return { ...state, step: 'scale', scale: [], siteCorners: null, reversed: true };
      }
      return { ...state, step: 'flat', otherWays: true };

    case 'anchor': {
      if (state.step !== 'picking-anchors') return state;
      if (!event.site) return { ...state, offFloor: true };
      return { ...state, offFloor: false, points: addFloorPoint(state.points, { site: event.site, pixel: event.pixel, note: event.note }) };
    }

    // A floor corner dragged while picking: the camera was solved again from the four corners,
    // and every fixed point placed again from where it is in the picture (the view did both).
    // A new floor's depth and corners follow the clicks (`edge23M`, `siteCorners`)
    case 'corners-moved': {
      if (state.step !== 'picking-anchors' || !Array.isArray(event.scale) || event.scale.length !== 4) return state;
      return {
        ...state, scale: event.scale.map((p) => ({ u: p.u, v: p.v })), points: event.points, offFloor: false,
        edge23M: event.edge23M ?? state.edge23M, siteCorners: event.siteCorners ?? state.siteCorners,
      };
    }

    // A floor point dragged to where it belongs; one dropped off the floor stays where it was
    case 'move-anchor': {
      if (state.step !== 'picking-anchors') return state;
      if (!event.site) return { ...state, offFloor: true };
      const points = moveFloorPoint(state.points, event.id, { site: event.site, pixel: event.pixel }, event.raisedPixels);
      return points ? { ...state, offFloor: false, points } : state;
    }

    case 'raise': {
      if (state.step !== 'picking-anchors') return state;
      const points = addRaisedPoint(state.points, event.baseId, event.heightM, event.pixel);
      return points ? { ...state, offFloor: false, points } : state;
    }

    case 'found-click': {
      if (state.step !== 'confirming-anchors') return state;
      const at = event.id ? state.found.findIndex((f) => f.id === event.id) : state.found.findIndex((f) => !f.pixel);
      if (at < 0) return state;
      const found = state.found.map((f, i) => (i === at ? { ...f, pixel: { u: event.pixel.u, v: event.pixel.v } } : f));
      return { ...state, found };
    }

    case 'confirm':
      return state.step === 'confirming-anchors' && canDecide(state) ? { ...state, step: 'deciding' } : state;

    case 'decide':
      return state.step === 'picking-anchors' && canDecide(state) ? { ...state, step: 'deciding' } : state;

    case 'decided': {
      if (state.step !== 'deciding') return state;
      const tracked = event.patches > 0;
      const cornersOnly = anchorCount(state.points) === 0 && state.found.length === 0;
      return {
        ...state,
        step: tracked ? 'tracking' : 'untracked',
        siteId: event.siteId ?? state.replacing ?? state.siteId,
        lineup: solvedLineup(event),
        // A picture that could not be read is not "no patches on this PC": the band keeps the residual
        noPatches: !tracked && !event.grabFailed && !cornersOnly,
        cornersOnly,
        lost: false,
      };
    }

    case 'moved':
      if (state.step !== 'tracking') return state;
      // The pose is solved again; a loss already said stays said
      return { ...state, lineup: solvedLineup(event), movedAt: event.at ?? null };

    case 'lost':
      return state.step === 'tracking' ? { ...state, lost: true } : state;

    case 'redo': {
      // Points on the floor (an agent's proposal) come off first. With none, what there is to
      // specify again is the floor itself: back to its corners
      if (state.step === 'picking-anchors' && state.points.length) return { ...state, points: [], offFloor: false };
      // From deciding too: a known site whose anchors gave no camera is taken as a new place.
      // Asked for by the person on a known site, it is that site specified again (same id)
      if (['flat', 'confirming-anchors', 'deciding', 'scale', 'edge', 'scale-ready', 'picking-anchors'].includes(state.step)) {
        let replacing = state.replacing;
        if (state.step === 'confirming-anchors') replacing = state.siteId;
        else if (state.step === 'deciding' && state.found.length) replacing = null;
        return {
          ...state, step: 'scale', scale: [], edgeM: null, edge23M: null, depthAsked: false, siteCorners: null, found: [], siteId: null,
          lineup: null, reversed: false, replacing,
        };
      }
      return state;
    }

    case 'other-ways':
      return state.step === 'idle' ? state : { ...state, otherWays: true };

    case 'by-eye':
      return state.otherWays ? { ...state, step: 'by-eye', lineup: EYE, siteId: null, lost: false, noPatches: false } : state;

    case 'camera-switched':
      return { ...FIXED_IDLE, step: 'stopped', lineup: EYE };

    case 'stop':
      return FIXED_IDLE;

    default:
      return state;
  }
}

/** The first two anchors too close to each other, as the numbers shown on their dots (1-based). */
function closePair(points, tooClose, minSpreadM) {
  const [i] = tooClose;
  const a = points[i];
  const j = tooClose.find((k) => k !== i && points[k].baseId !== a.id && a.baseId !== points[k].id
    && Math.hypot(a.site.x - points[k].site.x, a.site.y - points[k].site.y, a.site.z - points[k].site.z) < minSpreadM) ?? tooClose[1];
  return { a: i + 1, b: j + 1, cm: Math.round(minSpreadM * 100) };
}

/** The lengths of a floor's edges 1→2 and 2→3 in metres, to the millimetre, as words; null without four corners. */
function floorSize(corners) {
  if (!Array.isArray(corners) || corners.length !== 4) return null;
  const edge = (a, b) => String(Math.round(Math.hypot(a.x - b.x, (a.y ?? 0) - (b.y ?? 0), a.z - b.z) * 1000) / 1000);
  return { a: edge(corners[0], corners[1]), b: edge(corners[1], corners[2]) };
}

/** The line of guidance for the step (a message key and its params), or null when there is none. */
export function fixedGuidance(state) {
  switch (state.step) {
    case 'scale': {
      const n = state.scale.length + 1;
      if (state.reversed && state.scale.length === 0) return { key: 'corner.reversed' };
      if (!state.hasFloor) return state.scale.length === 0 ? { key: 'corner.newFloor' } : { key: 'corner.clickN', params: { n } };
      const note = String(state.notes[n - 1] ?? '').trim();
      // The first corner says how large the recorded floor is: it may be a sheet of paper as well as
      // a room, and the corners of a rectangle of another size would draw everything at the wrong size
      const size = n === 1 ? floorSize(state.corners) : null;
      if (size) return note ? { key: 'corner.clickNNoteSized', params: { n, note, ...size } } : { key: 'corner.clickNSized', params: { n, ...size } };
      return note ? { key: 'corner.clickNNote', params: { n, note } } : { key: 'corner.clickN', params: { n } };
    }
    case 'edge':
      if (state.edgeM == null) return { key: 'corner.edgeM' };
      return state.depthAsked ? { key: 'corner.edge23M' } : null;
    case 'flat':
      return { key: 'corner.flat' };
    case 'picking-anchors': {
      if (state.offFloor) return { key: 'fixed.offFloor' };
      const count = anchorCount(state.points);
      if (count === 0) return { key: 'fixed.checkFloor' };
      if (count < MIN_ANCHORS) return { key: 'anchor.pickN', params: { n: count + 1 } };
      const problems = anchorProblems(state);
      if (problems.collinear) return { key: 'fixed.collinear' };
      if (problems.tooClose.length) return { key: 'fixed.tooClose', params: closePair(state.points, problems.tooClose, spreadFor(state.siteCorners)) };
      // Enough to decide: what the person judges is the floor
      return { key: 'fixed.checkFloor' };
    }
    case 'confirming-anchors': {
      const missing = state.found.findIndex((f) => !f.pixel);
      if (missing >= 0) return { key: 'anchor.notFound', params: { n: missing + 1 } };
      return { key: 'fixed.checkFloor' };
    }
    default:
      return null;
  }
}

/** Whether "the camera moved" is to be said: not while the points are lost (the band is red then). */
export function saysMoved(state) {
  return state.step === 'tracking' && !state.lost;
}

/** What the line-up band says (a message key, its params, and whether it is red), or null for no band. */
export function bandWords(state, now) {
  if (state.noPatches) return { key: 'lineup.noPatches', lost: false };
  if (state.lost) return { key: 'lineup.lost', lost: true };
  if (state.cornersOnly) return { key: 'lineup.corners', lost: false };
  if (!state.lineup) return null;
  if (state.movedAt != null && now - state.movedAt < MOVED_SHOW_MS) return { key: 'lineup.moved', lost: false };
  // A first day with no fixed point on it is lined up on the floor's corners, and says so
  if (state.lineup.firstDay) {
    const none = anchorCount(state.points) === 0 && state.found.length === 0;
    return { key: none ? 'lineup.corners' : 'lineup.firstDay', lost: false };
  }
  return { ...lineupWords(state.lineup), lost: false };
}

/** Where depth comes from. In this plan there is none (PS.com takes no point cloud). */
export function depthOf() {
  return { has: false, source: null };
}

/** What the depth band says. */
export function depthWords(depth) {
  return depth?.has ? { key: 'depth.yes', params: { source: depth.source } } : { key: 'depth.no' };
}

const median = (values) => {
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
};

/**
 * The id of the one anchor whose residual stands out — over OUTLIER_TIMES the median and over
 * OUTLIER_MIN_PX — or null. Only with four or more, so that three are left to solve from.
 */
export function dropOutlier(perPoint) {
  if (!Array.isArray(perPoint) || perPoint.length < 4) return null;
  const middle = median(perPoint.map((p) => p.errPx));
  const worst = perPoint.reduce((a, b) => (b.errPx > a.errPx ? b : a));
  return worst.errPx > OUTLIER_TIMES * middle && worst.errPx > OUTLIER_MIN_PX ? worst.id : null;
}

/**
 * The pose from the anchors found, with one that has moved left out: refinePose's result and
 * `dropped` (its id, or null). Null when it cannot be solved.
 *
 * A candidate is found two ways: by the errors at the start pose (the pose the site was fixed
 * with — with four points and six unknowns a joint solve spreads one moved point's error over
 * all four), and failing that by the joint solve's own errors. **A candidate is only dropped when
 * it still misses its pixel under the pose of the other three** (over OUTLIER_MIN_PX and over
 * OUTLIER_TIMES the joint solve's median): a camera that moved shifts a near point much more than
 * far ones, but that point lands on its pixel again once the camera is solved, so it is kept.
 * Three points are six numbers for six unknowns, so they fit exactly whatever the truth: **a pose
 * from three has no residual to report** (`residualPx`, `residualM` null; `droppedErrPx` is how
 * far the left-out point misses).
 */
export function solveDroppingOutlier(intr, points, initExtr) {
  const all = refinePose(intr, points, initExtr);
  if (!all) return null;
  const jointMedian = median(all.perPoint.map((p) => p.errPx));

  const tryDropping = (id, start) => {
    if (!id) return null;
    const rest = refinePose(intr, points.filter((p) => p.id !== id), start, { minPoints: 3 });
    if (!rest) return null;
    const left = points.find((p) => p.id === id);
    const at = projectPoint(intr, rest.extr, left.world);
    const errPx = at ? Math.hypot(at.u - left.pixel.u, at.v - left.pixel.v) : Infinity;
    if (!(errPx > OUTLIER_MIN_PX && errPx > OUTLIER_TIMES * jointMedian)) return null;
    return { ...rest, residualPx: null, residualM: null, dropped: id, droppedErrPx: errPx };
  };

  const atStart = points.map(({ id, world, pixel }) => {
    const p = projectPoint(intr, initExtr, world);
    return { id, errPx: p ? Math.hypot(p.u - pixel.u, p.v - pixel.v) : Infinity };
  });
  const startCandidate = atStart.every((p) => Number.isFinite(p.errPx)) ? dropOutlier(atStart) : null;
  return tryDropping(startCandidate, initExtr)
    ?? tryDropping(dropOutlier(all.perPoint), all.extr)
    ?? { ...all, dropped: null };
}

/** The floor point (site = world, y = 0) under a pixel through the solved camera, or null off the floor. */
export function anchorAt(intr, extr, pixel) {
  return floorHit(rayThroughPixel(intr, extr, pixel.u, pixel.v), 0);
}

/**
 * The pose of a camera that moved, from the anchors tracked in this frame: refinePose's result
 * and `lost: false`. **Three points still follow** (one anchor was left out as moved): six numbers
 * for six unknowns, solved from the pose of the last frame, with no residual to report. Fewer
 * than three cannot place a camera: `lost: true`, and the band turns red.
 */
export function followSolve(intr, points, extr) {
  if (!Array.isArray(points) || points.length < 3) return { lost: true, extr: null, residualPx: null, residualM: null };
  if (points.length === 3) {
    const solved = refinePose(intr, points, extr, { minPoints: 3 });
    return solved ? { ...solved, residualPx: null, residualM: null, lost: false } : { lost: false, extr: null, residualPx: null, residualM: null };
  }
  const solved = refinePose(intr, points, extr);
  return solved ? { ...solved, lost: false } : { lost: false, extr: null, residualPx: null, residualM: null };
}

/**
 * Where an anchor's stored pixel is looked for in a grey frame: the pixel was kept in the
 * pixels of the picture the site was fixed on (`siteCamera`, its width and height), and the
 * picture on show (`media`) may be another resolution of the same camera. Scaled to the
 * picture's pixels, then by the frame's `scale` (grey pixels per picture pixel).
 */
export function storedPixelOnFrame(pixel, siteCamera, media, scale) {
  const sx = siteCamera?.width > 0 ? media.width / siteCamera.width : 1;
  const sy = siteCamera?.height > 0 ? media.height / siteCamera.height : 1;
  return { u: pixel.u * sx * scale, v: pixel.v * sy * scale };
}

/**
 * The site a recording refers to (`siteFrameId`) among those listed, when it has a camera to
 * start the solve from; else null. On another computer its anchors' pictures are not here, so
 * each anchor is clicked by the person instead of found.
 */
export function recordedSite(sites, siteFrameId) {
  if (typeof siteFrameId !== 'string' || !siteFrameId) return null;
  const site = (sites ?? []).find((x) => x?.id === siteFrameId);
  return site?.camera?.intr && site.camera.extr ? site : null;
}

/** Whether anything of the fixed points has been specified yet: a click, a length, or a decision. */
export function hasStarted(state) {
  if (state.scale.length || state.points.length || state.edgeM != null) return true;
  if (state.step === 'confirming-anchors') return state.found.some((f) => f.pixel);
  return ['scale-ready', 'flat', 'deciding', 'tracking', 'untracked', 'by-eye'].includes(state.step);
}
