// The hand on the stage (src/pane/place-ui.ts), as on PS.com's video screen (video-view.js): 配置 in
// the bar, then a click on the floor puts the robot there; a click on a robot picks it (a ring and
// 置き直す / 削除 beside it); a click on the floor sends the picked one there; a drag carries it;
// ← → turn it, Delete takes it away, Esc and the right button let go. Nothing moves by hand while
// a record plays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountPlaceUi } from '../../src/pane/place-ui.js';
import { setLang, forgetLangListeners, WORDS } from '../../src/pane/words.js';

// The page shows a metre as 100 px, the site's origin at (200, 200)
const pageOf = ([x, y]: [number, number]) => ({ x: 200 + x * 100, y: 200 - y * 100 });
const floorAt = (px: number, py: number): [number, number] => [(px - 200) / 100, (200 - py) / 100];

const machines = [
  { ref: 'physical-sandbox/scout:1', label: 'Scout', source: 'catalog', kind: 'machine' },
  { ref: 'physical-sandbox/so101:1', label: 'SO-101', source: 'catalog', kind: 'machine' },
  { ref: 'myarm', label: 'myarm', source: 'local', kind: 'machine' },
];

const scene = (devices: any[]) => ({ site: 'local', devices, names: Object.fromEntries(devices.map((d) => [d.id, d.id])) }) as any;
const scout = { id: 'scout-1', product: 'physical-sandbox/scout:1', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } };
const arm = { id: 'so101-1', product: 'physical-sandbox/so101:1', pose: { xyz: [1, 0, 0], rpy: [0, 0, Math.PI / 2] } };

async function mounted(fn: (o: any) => Promise<void> | void, opts: { playing?: boolean; answer?: (path: string, body: any) => any } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="stage"><canvas id="c"></canvas></div><select id="place"></select><select id="devices"></select></body>');
  const keep = { document: (globalThis as any).document, window: (globalThis as any).window };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  setLang('ja');
  try {
    const doc = dom.window.document;
    const posts: [string, any][] = [];
    const said: string[] = [];
    const where = new Map<string, [number, number]>([['scout-1', [0, 0]], ['so101-1', [1, 0]]]);
    const heading = new Map<string, number>([['scout-1', 0], ['so101-1', Math.PI / 2]]);
    const calls = { picked: [] as (string | null)[], hovered: [] as (string | null)[], carried: [] as [string, [number, number] | null][], focused: [] as string[] };
    const stage = {
      whereIs: (id: string) => where.get(id) ?? null,
      headingOf: (id: string) => heading.get(id) ?? null,
      setPicked: (id: string | null) => calls.picked.push(id),
      setHovered: (id: string | null) => calls.hovered.push(id),
      carry: (id: string, xy: [number, number] | null) => calls.carried.push([id, xy]),
      focusOn: (id: string) => { calls.focused.push(id); return true; },
    };
    const api = {
      get: async () => ({ machines }),
      post: async (path: string, body: any) => { posts.push([path, body]); return opts.answer?.(path, body) ?? {}; },
      upload: async () => ({}),
      url: (p: string) => p,
    } as any;
    const surface = doc.getElementById('c') as HTMLElement;
    const select = doc.getElementById('place') as HTMLSelectElement;
    let playing = opts.playing ?? false;
    const place = mountPlaceUi({
      select, devicesSelect: doc.getElementById('devices') as HTMLSelectElement, api, surface, stage, say: (t) => said.push(t),
      floorPointAt: floorAt, pagePointOf: pageOf, menuRoot: doc.getElementById('stage')!,
      playing: () => playing,
    });
    await place.refresh();
    place.setScene(scene([scout, arm]), []);
    const ev = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
      surface.dispatchEvent(new dom.window.MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, button: 0, ...extra }));
    const click = (x: number, y: number) => { ev('pointerdown', x, y); ev('pointerup', x, y); ev('click', x, y); };
    const key = (k: string) => doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const settle = () => new Promise((done) => setTimeout(done, 0));
    const menu = () => doc.querySelector('.ps-pick-menu') as HTMLElement;
    await fn({ devices: doc.getElementById('devices') as HTMLSelectElement, doc, posts, said, calls, select, place, ev, click, key, settle, menu, where, setPlaying: (v: boolean) => { playing = v; } });
  } finally {
    setLang(null);
    forgetLangListeners();
    dom.window.close();
    for (const [name, was] of Object.entries(keep)) { if (was === undefined) delete (globalThis as any)[name]; else (globalThis as any)[name] = was; }
  }
}

test('配置 lists the robots by where they come from; one chosen is put where the floor is clicked next', async () => {
  await mounted(async ({ select, click, posts, said, settle }) => {
    assert.equal(select.options[0].textContent, '配置…');
    const groups = [...select.querySelectorAll('optgroup')].map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent)]);
    assert.deepEqual(groups, [[WORDS.sourceCatalog.ja, ['Scout', 'SO-101']], [WORDS.sourceLocal.ja, ['myarm']]]);
    select.value = 'myarm';
    select.dispatchEvent(new (globalThis as any).window.Event('change'));
    assert.equal(said.at(-1), WORDS.clickFloor.ja);
    click(400, 100);
    await settle();
    assert.deepEqual(posts, [['scene/place', { product: 'myarm', xyz: [2, 1, 0], yaw: 0 }]]);
    assert.equal(select.value, '', 'back to 配置…');
  });
});

test('a click on a robot picks it: the ring, and 置き直す and 削除 beside it; a click on the floor sends it there', async () => {
  await mounted(async ({ click, posts, said, calls, menu, settle }) => {
    click(205, 195);
    assert.equal(calls.picked.at(-1), 'scout-1');
    assert.equal(menu().hidden, false);
    assert.deepEqual([...menu().querySelectorAll('button')].map((b) => b.textContent), ['置き直す', '削除']);
    assert.equal(said.at(-1), WORDS.picked.ja);
    click(350, 50);
    await settle();
    assert.deepEqual(posts, [['scene/goto', { id: 'scout-1', to: [1.5, 1.5] }]]);
    assert.equal(calls.picked.at(-1), null, 'let go once sent, as on PS.com');
    assert.equal(menu().hidden, true);
  });
});

test('a robot sent on assumed figures says so, as PS.com\'s band does', async () => {
  await mounted(async ({ click, said, settle }) => {
    click(205, 195);
    click(350, 50);
    await settle();
    assert.equal(said.at(-1), WORDS.defaultMotion.ja);
  }, { answer: (path) => (path === 'scene/goto' ? { kind: 'drive', defaults: true, durationS: 2 } : {}) });
});

test('a drag on a robot carries it see-through under the pointer and puts it down where it is let go, facing as it did', async () => {
  await mounted(async ({ ev, posts, said, calls, place, settle }) => {
    ev('pointerdown', 300, 200);
    assert.equal(place.holding(), true, 'the camera does not turn under a robot being carried');
    ev('pointermove', 310, 210);
    ev('pointermove', 400, 300);
    assert.deepEqual(calls.carried.at(-1), ['so101-1', [2, -1]]);
    ev('pointerup', 400, 300);
    ev('click', 400, 300);
    await settle();
    assert.deepEqual(posts, [['scene/place', { id: 'so101-1', product: 'physical-sandbox/so101:1', xyz: [2, -1, 0], yaw: Math.PI / 2 }]]);
    assert.deepEqual(calls.carried.at(-1), ['so101-1', null]);
    assert.equal(said.at(-1), WORDS.replaced.ja.replace('{name}', 'so101-1'));
    assert.equal(place.holding(), false);
  });
});

test('Esc while carrying puts it back where it was and sends nothing', async () => {
  await mounted(async ({ ev, key, posts, calls, settle }) => {
    ev('pointerdown', 300, 200);
    ev('pointermove', 350, 250);
    key('Escape');
    ev('pointerup', 350, 250);
    ev('click', 350, 250);
    await settle();
    assert.deepEqual(posts, []);
    assert.deepEqual(calls.carried.at(-1), ['so101-1', null]);
  });
});

test('置き直す carries the picked robot under the pointer; the next click puts it down', async () => {
  await mounted(async ({ click, ev, menu, posts, said, calls, settle }) => {
    click(205, 195);
    (menu().querySelector('button') as HTMLButtonElement).click();
    assert.equal(said.at(-1), WORDS.replaceHint.ja);
    ev('pointermove', 250, 150);
    assert.deepEqual(calls.carried.at(-1), ['scout-1', [0.5, 0.5]]);
    click(250, 150);
    await settle();
    assert.deepEqual(posts, [['scene/place', { id: 'scout-1', product: 'physical-sandbox/scout:1', xyz: [0.5, 0.5, 0], yaw: 0 }]]);
  });
});

test('← → turn the picked robot 15° where it is drawn now; Delete takes it away; the right button lets go', async () => {
  await mounted(async ({ click, key, ev, posts, calls, where, settle }) => {
    where.set('scout-1', [0.3, 0.4]);
    click(230, 160);
    key('ArrowLeft');
    await settle();
    assert.deepEqual(posts.at(-1), ['scene/place', { id: 'scout-1', product: 'physical-sandbox/scout:1', xyz: [0.3, 0.4, 0], yaw: Math.PI / 12 }]);
    key('Delete');
    await settle();
    assert.deepEqual(posts.at(-1), ['scene/remove', { id: 'scout-1' }]);
    click(300, 200);
    ev('contextmenu', 300, 200);
    assert.equal(calls.picked.at(-1), null);
  });
});

test('while a record plays nothing is moved by hand: no menu, a floor click says why, no drag, no keys', async () => {
  await mounted(async ({ click, ev, key, menu, posts, said, calls, settle }) => {
    click(205, 195);
    assert.equal(menu().hidden, true);
    click(350, 50);
    await settle();
    assert.equal(said.at(-1), WORDS.gotoPlaying.ja);
    click(205, 195);
    key('ArrowLeft');
    key('Delete');
    ev('pointerdown', 300, 200);
    ev('pointermove', 400, 300);
    ev('pointerup', 400, 300);
    await settle();
    assert.deepEqual(posts, []);
    assert.equal(calls.carried.length, 0);
  }, { playing: true });
});

test('the pointer over a robot rings it, dashed', async () => {
  await mounted(async ({ ev, calls }) => {
    ev('pointermove', 300, 200);
    assert.equal(calls.hovered.at(-1), 'so101-1');
    ev('pointermove', 500, 500);
    assert.equal(calls.hovered.at(-1), null);
  });
});

test('ロボット lists the robots placed; one chosen is picked (the ring) and looked at', async () => {
  await mounted(async ({ devices, calls, doc, place }) => {
    // 2026-12-08: on a town's background a robot is a few pixels, and had to be looked for
    assert.equal(devices.getAttribute('aria-label'), 'ロボット');
    assert.deepEqual([...devices.options].map((o) => [o.value, o.textContent]), [
      ['', 'ロボット…'], ['scout-1', 'Scout（scout-1）'], ['so101-1', 'SO-101（so101-1）'],
    ]);
    devices.value = 'so101-1';
    devices.dispatchEvent(new (doc.defaultView as any).Event('change', { bubbles: true }));
    assert.equal(calls.picked.at(-1), 'so101-1');
    assert.deepEqual(calls.focused, ['so101-1']);
    // A product placed without its version is still named
    place.setScene({ site: 'local', devices: [{ id: 's', product: 'physical-sandbox/scout', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } }], names: {} } as any, []);
    assert.equal(devices.options[1].textContent, 'Scout（s）');
    // It is a menu, not a state: back on its prompt, and no 置き直す menu came up beside the pointer
    assert.equal(devices.value, '');
    // Nothing placed says so
    place.setScene({ site: 'local', devices: [], names: {} } as any, []);
    assert.deepEqual([...devices.options].map((o) => [o.textContent, o.disabled]), [['ロボット…', false], ['置かれているロボットはありません', true]]);
  });
});
