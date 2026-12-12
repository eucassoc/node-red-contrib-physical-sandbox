// 「床を決定」's steps (src/pane/floor-ui.ts floorStep, floorRequest, floorPrompt).
import test from 'node:test';
import assert from 'node:assert/strict';
import { floorPrompt, floorRequest, floorStep, idleFloor, lengthOf, type FloorAction, type FloorState } from '../../src/pane/floor-ui.js';
import { setLang, WORDS } from '../../src/pane/words.js';

/** A key's words in one language, filled in (as the pane's `say` does). */
const fill = (language: 'ja' | 'en') => (key: keyof typeof WORDS, params: Record<string, unknown> = {}): string =>
  WORDS[key][language].replace(/\{(\w+)\}/g, (all, name) => (Object.hasOwn(params, name) ? String(params[name]) : all));
const ja = fill('ja');


setLang('ja'); // these lines are checked in Japanese (the language tests are in words.test.ts)

const run = (state: FloorState, ...actions: FloorAction[]) => actions.reduce(floorStep, state);
const click = (u: number, v: number): FloorAction => ({ type: 'click', at: { u, v } });
const SIZE = { width: 1280, height: 720 };

test('corners are clicked 1 to 4, then the two lengths are asked for; a fifth click does nothing', () => {
  let s = run(idleFloor(), { type: 'start' });
  assert.equal(s.step, 'corners');
  assert.equal(floorPrompt(s), ja('cornerNext', { n: 1 }));
  s = run(s, click(100, 600), click(1100, 600), click(900, 300));
  assert.equal(s.step, 'corners');
  assert.equal(floorPrompt(s), ja('cornerNext', { n: 4 }));
  s = run(s, click(300, 300));
  assert.equal(s.step, 'lengths');
  assert.equal(floorPrompt(s), ja('lengthsHint'));
  const after = run(s, click(5, 5));
  assert.deepEqual(after, s);
  assert.deepEqual((s as { corners: unknown }).corners, [{ u: 100, v: 600 }, { u: 1100, v: 600 }, { u: 900, v: 300 }, { u: 300, v: 300 }]);
});

test('決定 needs both lengths as numbers above zero; then the request carries the corners, the lengths and the picture\'s size', () => {
  let s = run(idleFloor(), { type: 'start' }, click(1, 2), click(3, 4), click(5, 6), click(7, 8));
  s = run(s, { type: 'decide' });
  assert.equal(s.step, 'lengths');
  assert.equal(s.note, ja('badLength'));
  assert.equal(floorRequest(s, SIZE), null, 'nothing to send yet');
  s = run(s, { type: 'edge', index: 0, text: '4' }, { type: 'edge', index: 1, text: '-1' }, { type: 'decide' });
  assert.equal(s.step, 'lengths');
  s = run(s, { type: 'edge', index: 1, text: '2,5' }, { type: 'decide' });
  assert.equal(s.step, 'deciding');
  assert.equal(floorPrompt(s), ja('deciding'));
  assert.deepEqual(floorRequest(s, SIZE), {
    pixels: [{ u: 1, v: 2 }, { u: 3, v: 4 }, { u: 5, v: 6 }, { u: 7, v: 8 }],
    edgesM: [4, 2.5],
    width: 1280,
    height: 720,
  });
  assert.equal(run(s, click(9, 9)), s, 'no clicks while deciding');
});

test('the hub\'s answer ends it with the lengths it took; a refusal asks for the corners again and keeps the lengths', () => {
  const deciding = run(idleFloor(), { type: 'start' }, click(1, 2), click(3, 4), click(5, 6), click(7, 8),
    { type: 'edge', index: 0, text: '4' }, { type: 'edge', index: 1, text: '3' }, { type: 'decide' });
  const done = run(deciding, { type: 'answered', edgesM: [4, 3.125] });
  assert.equal(done.step, 'idle');
  assert.equal(done.note, ja('floorDecided', { a: '4', b: '3.125' }));

  const refused = run(deciding, { type: 'refused', note: '角の順番が逆です' });
  assert.equal(refused.step, 'corners');
  assert.deepEqual(refused.step === 'corners' && [refused.corners, refused.edges], [[], ['4', '3']]);
  assert.equal(refused.note, '角の順番が逆です');
  assert.equal(floorPrompt(run(refused, click(1, 1))), ja('cornerNext', { n: 2 }), 'the note goes with the next click');
});

test('最初から指定する clears the corners, やめる leaves, and a known floor\'s lengths are offered', () => {
  const s = run(idleFloor(), { type: 'start', edges: [4, 2.5] }, click(1, 2), click(3, 4));
  assert.deepEqual(s.step === 'corners' && s.edges, ['4', '2.5']);
  const over = run(s, { type: 'startOver' });
  assert.deepEqual(over.step === 'corners' && [over.corners, over.edges], [[], ['4', '2.5']]);
  assert.deepEqual(run(s, { type: 'cancel' }), idleFloor());
  assert.deepEqual(run(idleFloor(), { type: 'startOver' }), idleFloor());
});

test('a length is read with a comma or a point, and only above zero', () => {
  assert.equal(lengthOf('2.5'), 2.5);
  assert.equal(lengthOf(' 2,5 '), 2.5);
  assert.equal(lengthOf('0'), null);
  assert.equal(lengthOf('abc'), null);
  assert.equal(lengthOf(''), null);
});

// ---- on a 3D background (a 3DGS or a USD; 2026-12-10): the same steps, the corners as points of the file ----

const click3 = (u: number, v: number, point: { x: number; y: number; z: number } | null): FloorAction => ({ type: 'click', at: { u, v }, point });

test('a click with a 3D point keeps it; one without is not counted and says so', () => {
  let s = run(idleFloor(), { type: 'start' }, click3(10, 20, { x: 0, y: 0, z: 0 }));
  assert.equal(s.step, 'corners');
  assert.deepEqual((s as any).corners, [{ u: 10, v: 20, point: { x: 0, y: 0, z: 0 } }]);
  s = run(s, click3(30, 40, null));
  assert.equal((s as any).corners.length, 1, 'a click that meets no background is not a corner');
  assert.equal(s.note, ja('missedBackground'));
  assert.equal(ja('missedBackground'), 'そこには背景がありません。床の上をクリックしてください');
  assert.equal(WORDS.missedBackground.en, 'There is no background there. Click on the floor');
  // the next good click clears the note and is corner 2
  s = run(s, click3(50, 60, { x: 1, y: 0, z: 0 }));
  assert.equal((s as any).corners.length, 2);
  assert.equal(s.note, null);
  assert.equal(floorPrompt(s), ja('cornerNext', { n: 3 }));
});

test('the request carries points and the eye for a 3D background, pixels for a picture', () => {
  const points = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 0, z: 1.5 }, { x: 0, y: 0, z: 1.5 }];
  let s = run(idleFloor(), { type: 'start' }, ...points.map((p, i) => click3(i, i, p)));
  s = run(s, { type: 'edge', index: 0, text: '2' }, { type: 'edge', index: 1, text: '3' }, { type: 'decide' });
  const eye = { x: 0.5, y: 0.8, z: 2.5 };
  assert.deepEqual(floorRequest(s, SIZE, eye), { points, edgesM: [2, 3], eye });
  assert.equal(floorRequest(s, SIZE, null), null, 'no eye: nothing to send');
  // A picture's corners are sent as before, eye or none
  let p = run(idleFloor(), { type: 'start' }, click(1, 2), click(3, 4), click(5, 6), click(7, 8));
  p = run(p, { type: 'edge', index: 0, text: '2' }, { type: 'edge', index: 1, text: '3' }, { type: 'decide' });
  assert.deepEqual(floorRequest(p, SIZE, eye), { pixels: [{ u: 1, v: 2 }, { u: 3, v: 4 }, { u: 5, v: 6 }, { u: 7, v: 8 }], edgesM: [2, 3], width: 1280, height: 720 });
});

test('the prompt, the buttons and their words are the same for a 3D background', () => {
  const points = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 0, z: 1.5 }, { x: 0, y: 0, z: 1.5 }];
  const three = [run(idleFloor(), { type: 'start' })];
  const flat = [run(idleFloor(), { type: 'start' })];
  points.forEach((point, i) => {
    three.push(run(three.at(-1)!, click3(i, i, point)));
    flat.push(run(flat.at(-1)!, click(i, i)));
  });
  assert.deepEqual(three.map(floorPrompt), flat.map(floorPrompt));
  const answered = run(three.at(-1)!, { type: 'answered', edgesM: [2, 3] });
  assert.equal(answered.note, ja('floorDecided', { a: '2', b: '3' }));
});

// ---- the panel on the pane (mountFloorUi): no panel over the picture while the corners are clicked (2026-12-12) ----

async function mountedFloor(fn: (o: any) => void) {
  const { JSDOM } = await import('jsdom');
  const { mountFloorUi } = await import('../../src/pane/floor-ui.js');
  const dom = new JSDOM('<!doctype html><body><div id="bar"></div><section id="panel"></section></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  try {
    const doc = dom.window.document;
    const said: string[] = [];
    const shown: boolean[] = [];
    const overlay = doc.createElementNS('http://www.w3.org/2000/svg', 'svg') as unknown as SVGSVGElement;
    const floor = mountFloorUi({
      root: doc.getElementById('panel')!, startRoot: doc.getElementById('bar')!, overlay,
      api: { post: async () => ({}) } as any, pixelAt: (x, y) => ({ u: x, v: y }), pictureSize: () => ({ width: 100, height: 100 }),
      onShown: (on) => shown.push(on), say: (text) => said.push(text), onByEye: () => true,
    });
    const start = doc.querySelector('#bar [data-word="decideFloor"]') as HTMLButtonElement;
    const key = (k: string) => doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true }));
    fn({ floor, said, shown, start, key, doc });
  } finally {
    dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  }
}

test('while the corners are clicked no panel covers the picture: what to do is said on the message line; the lengths come after the fourth', async () => {
  await mountedFloor(({ floor, said, shown, start, doc }) => {
    start.click();
    assert.equal(shown.at(-1), false, 'no panel yet');
    assert.equal(said.at(-1), ja('cornerNext', { n: 1 }));
    for (const [i, at] of [[1, 1], [9, 1], [9, 9]].entries()) {
      floor.click(at[0], at[1]);
      assert.equal(said.at(-1), ja('cornerNext', { n: i + 2 }));
      assert.equal(shown.at(-1), false);
    }
    floor.click(1, 9);
    assert.equal(shown.at(-1), true, 'the panel, for the lengths');
    assert.equal(said.at(-1), '', 'the message line says no corner any more');
    assert.equal(doc.querySelector('#panel .ps-prompt')!.textContent, ja('lengthsHint'));
  });
});

test('a floor too flat to solve goes back to the corners from the first, with the other ways (the panel shows them until a corner is clicked)', () => {
  const flat = run(idleFloor(), { type: 'start' }, click(1, 1), click(2, 1), click(2, 2), click(1, 2), { type: 'edge', index: 0, text: '4' }, { type: 'edge', index: 1, text: '3' }, { type: 'decide' }, { type: 'refused', note: 'flat', flat: true });
  assert.equal(flat.step, 'corners');
  assert.deepEqual((flat as any).corners, [], 'the corners are clicked again from the first');
  assert.equal((flat as any).otherWays, true);
});

test('the corners being clicked are let go by 「床を決定」 again or by Esc', async () => {
  await mountedFloor(({ floor, said, shown, start, key }) => {
    start.click();
    floor.click(1, 1);
    assert.equal(start.disabled, false, 'pressed again, it stops');
    start.click();
    assert.equal(floor.picking(), false);
    assert.equal(shown.at(-1), false);
    start.click();
    assert.equal(floor.picking(), true);
    key('Escape');
    assert.equal(floor.picking(), false);
    assert.equal(said.at(-1), '', 'what to do is not left on the message line');
  });
});

test('a floor too flat to solve offers the other ways; 「ほかの方法」 offers them too, and a new start does not', () => {
  const corners = run(idleFloor(), { type: 'start' }, click(1, 1), click(2, 1), click(2, 2), click(1, 2), { type: 'edge', index: 0, text: '4' }, { type: 'edge', index: 1, text: '3' }, { type: 'decide' });
  const flat = run(corners, { type: 'refused', note: 'flat', flat: true });
  assert.equal(flat.step, 'corners');
  assert.equal(flat.otherWays, true);
  // Kept through the next refusal (a wrong order), as PS.com's otherWays is
  const again = run(flat, click(1, 1), click(2, 1), click(2, 2), click(1, 2), { type: 'decide' }, { type: 'refused', note: 'reversed' });
  assert.equal(again.otherWays, true);
  const reversed = run(corners, { type: 'refused', note: 'reversed' });
  assert.equal(reversed.otherWays, undefined);
  assert.equal(run(reversed, { type: 'otherWays' }).otherWays, true);
  assert.equal(run(idleFloor(), { type: 'otherWays' }).step, 'idle', 'nothing to offer them on before 床を決定');
  assert.equal(run(flat, { type: 'start' }).otherWays, undefined);
});
