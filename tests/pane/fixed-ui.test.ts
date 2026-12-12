// The fixed points in the pane (src/pane/fixed-ui.ts, src/pane/floor-tools.ts): what is followed again, the words, the floor drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resumeOf, wordsOf } from '../../src/pane/fixed-ui.js';
import { floorDrawn } from '../../src/pane/floor-tools.js';
import { bandWords, depthOf, depthWords } from '../../src/pscom/fixed-flow.js';
import { setLang, WORDS } from '../../src/pane/words.js';

setLang('ja');

const site = (points: { id: string; kind: string }[], lineup: Record<string, unknown> = { method: 'tracked', residualPx: null, residualM: null, at: 1 }) => ({
  id: 's-1765500000000', floor: null, camera: { width: 1280, height: 720 }, lineups: [lineup],
  fixedPoints: points.map((p, i) => ({ ...p, site: { x: i, y: 0, z: 1 }, note: '' })),
});
const scale = [1, 2, 3, 4].map((n) => ({ id: `c${n}`, kind: 'scale' }));
const anchors = [1, 2, 3, 4].map((n) => ({ id: `k${n}`, kind: 'floor' }));
const entry = (id: string) => ({ pointId: id, patch: new Uint8Array(4), pixel: { u: 10, v: 20 } });

test('a decided site is followed again from the small pictures this browser kept, at their pixels', () => {
  const { state, items } = resumeOf(site([...scale, ...anchors]) as any, anchors.map((a) => entry(a.id)), true);
  assert.equal(state.step, 'tracking');
  assert.equal(items.length, 4);
  assert.deepEqual(items[0].world, { x: 4, y: 0, z: 1 });
  assert.deepEqual(items[0].pixel, { u: 10, v: 20 });
  // A first day's line-up has no residual yet (PS.com lineup.firstDay)
  assert.equal(wordsOf(bandWords(state, 0)), WORDS.lineupFirstDay.ja);
});

test('none of the pictures here: not followed, and the band says so; a still is never followed', () => {
  let { state, items } = resumeOf(site([...scale, ...anchors]) as any, [], true);
  assert.equal(state.step, 'untracked');
  assert.equal(items.length, 0);
  assert.equal(wordsOf(bandWords(state, 0)), WORDS.lineupNoPatches.ja);
  ({ state, items } = resumeOf(site([...scale, ...anchors]) as any, anchors.map((a) => entry(a.id)), false));
  assert.equal(state.step, 'untracked');
  assert.equal(items.length, 0);
  assert.equal(state.noPatches, false);
});

test('a floor decided on its corners alone says so; a residual measured says how far', () => {
  const { state } = resumeOf(site(scale) as any, [], true);
  assert.equal(wordsOf(bandWords(state, 0)), WORDS.lineupCorners.ja);
  const measured = resumeOf(site([...scale, ...anchors], { method: 'tracked', residualPx: 1, residualM: 0.012, at: 1 }) as any, anchors.map((a) => entry(a.id)), true);
  assert.equal(wordsOf(bandWords(measured.state, 0)), '基準点で合わせ。残差 ±1.2 cm');
});

test('PS.com\'s words are the pane\'s, and the depth band says there is none', () => {
  assert.equal(wordsOf(depthWords(depthOf())), WORDS.depthNo.ja);
  assert.equal(wordsOf({ key: 'lineup.lost' }), WORDS.lineupLost.ja);
  assert.equal(wordsOf({ key: 'anchor.pickN', params: { n: 2 } }), WORDS.anchorPickN.ja.replace('{n}', '2'));
  assert.equal(wordsOf({ key: 'no.such.key' }), '');
  assert.equal(wordsOf(null), '');
});

test('床を表示: over a picture the floor is drawn when asked, or while it is lined up; the squares only with no floor', () => {
  const base = { picture: true, camera: true, hasFloor: false, wanted: false, lining: false };
  assert.deepEqual(floorDrawn(base), { frame: false, patch: false });
  assert.deepEqual(floorDrawn({ ...base, wanted: true }), { frame: true, patch: true });
  assert.deepEqual(floorDrawn({ ...base, wanted: true, hasFloor: true }), { frame: true, patch: false });
  assert.deepEqual(floorDrawn({ ...base, lining: true }), { frame: true, patch: true });
  // No camera: nothing to draw it by
  assert.deepEqual(floorDrawn({ ...base, camera: false, wanted: true }), { frame: false, patch: false });
  // The empty stage, a town, a 3D file: the floor's frame always (stage.ts draws its own grid)
  assert.deepEqual(floorDrawn({ ...base, picture: false }), { frame: true, patch: false });
});
