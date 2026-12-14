// The hand on the stage (src/pane/place-ui.ts), as on PS.com's video screen (video-view.js): 配置 in
// the bar, then a click on the floor puts the robot there; a click on a robot picks it (a ring and
// 置き直す / 削除 beside it); a click on the floor sends the picked one there; a drag carries it;
// ← → turn it, Delete takes it away, Esc and the right button let go. Nothing moves by hand while
// a record plays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountPlaceUi } from '../../src/pane/place-ui.js';
import { PaneError } from '../../src/pane/comms-client.js';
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

async function mounted(fn: (o: any) => Promise<void> | void, opts: { playing?: boolean; answer?: (path: string, body: any) => any; surfaceAt?: (x: number, y: number, r?: number | null) => any; machines?: any[]; productLook?: (id: string) => boolean | null } = {}) {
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
    const calls = { paths: [] as boolean[], picked: [] as (string | null)[], hovered: [] as (string | null)[], carried: [] as [string, [number, number] | null][], focused: [] as string[], aims: [] as [string | null, [number, number] | null][], cleared: 0 };
    /** Where the stage says a robot's body is on the page (PS.com's cylinder): a box of the page per id. */
    const bodies = new Map<string, [number, number, number, number]>();
    const stage = {
      whereIs: (id: string) => where.get(id) ?? null,
      headingOf: (id: string) => heading.get(id) ?? null,
      setPicked: (id: string | null) => calls.picked.push(id),
      setHovered: (id: string | null) => calls.hovered.push(id),
      carry: (id: string, xy: [number, number] | null, height?: number) => calls.carried.push(height === undefined ? [id, xy] : [id, xy, height] as any),
      focusOn: (id: string) => { calls.focused.push(id); return true; },
      setAim: (id: string | null, xy: [number, number] | null) => calls.aims.push([id, xy]),
      setPathsShown: (shown: boolean) => calls.paths.push(shown),
      // Whether a robot drives (its bundle's locomotion): the arm does not
      drives: (id: string) => id !== 'so101-1',
      robotAt: (x: number, y: number) => [...bodies].find(([, b]) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3])?.[0] ?? null,
      ...(opts.productLook ? { hasProductLook: opts.productLook } : {}),
      ...(opts.surfaceAt ? { surfaceAt: opts.surfaceAt, clearSurface: () => { calls.cleared += 1; }, footprintOf: (id: string) => (id === 'so101-1' ? 0.2 : null) } : {}),
    };
    const api = {
      get: async () => ({ machines: opts.machines ?? machines }),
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
    /** Press the picked robot's 「移動」. */
    const move = () => (menu().querySelector('[data-word="moveTo"]') as HTMLButtonElement).click();
    await fn({ move, bodies, devices: doc.getElementById('devices') as HTMLSelectElement, doc, posts, said, calls, select, place, ev, click, key, settle, menu, where, setPlaying: (v: boolean) => { playing = v; } });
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

const shownButtons = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLButtonElement>(':scope > button')].filter((b) => !b.hidden).map((b) => b.textContent);

// 2026-12-13 (PS.com video-rules.js clickPlan): a click on the floor used to send the picked robot there, so
// only Esc let go of it. Now a click away from the robots lets go, and a robot is sent in the move mode
test('a click on a robot picks it: the ring, and 置き直す, 移動, 色… and 削除 beside it; a click away from the robots lets go', async () => {
  await mounted(async ({ click, posts, said, calls, menu, settle }) => {
    click(205, 195);
    assert.equal(calls.picked.at(-1), 'scout-1');
    assert.equal(menu().hidden, false);
    assert.deepEqual(shownButtons(menu()), ['置き直す', '移動', '色…', '削除']);
    assert.equal(said.at(-1), WORDS.picked.ja);
    click(350, 50);
    await settle();
    assert.deepEqual(posts, [], 'a floor click sends nothing');
    assert.equal(calls.picked.at(-1), null);
    assert.equal(menu().hidden, true);
    assert.equal(said.at(-1), '');
    // the one picked, clicked again, is let go of too
    click(205, 195);
    assert.equal(calls.picked.at(-1), 'scout-1');
    click(205, 195);
    assert.equal(calls.picked.at(-1), null);
    assert.equal(menu().hidden, true);
  });
});

test('移動 starts the move mode: each click on the floor sends the robot there, until Esc, the right button or a click on it again', async () => {
  await mounted(async ({ click, move, key, ev, posts, said, calls, menu, settle }) => {
    click(205, 195);
    move();
    assert.equal(menu().hidden, true);
    assert.equal(said.at(-1), WORDS.moving.ja);
    click(350, 50);
    await settle();
    assert.deepEqual(posts, [['scene/goto', { id: 'scout-1', to: [1.5, 1.5] }]]);
    assert.equal(calls.picked.at(-1), 'scout-1', 'still picked: the mode stays');
    click(500, 100);
    await settle();
    assert.deepEqual(posts.at(-1), ['scene/goto', { id: 'scout-1', to: [3, 1] }]);
    key('Escape');
    assert.equal(calls.picked.at(-1), null);
    click(350, 50);
    await settle();
    assert.equal(posts.length, 2, 'out of the mode: a floor click sends nothing');
    // the right button
    click(205, 195);
    move();
    ev('contextmenu', 300, 300);
    click(350, 50);
    await settle();
    assert.equal(posts.length, 2);
    // a click on the robot again
    click(205, 195);
    move();
    click(205, 195);
    assert.equal(calls.picked.at(-1), null);
    click(350, 50);
    await settle();
    assert.equal(posts.length, 2);
  });
});

test('in the move mode a click on another robot picks that one, and the mode ends', async () => {
  await mounted(async ({ click, move, posts, calls, menu, bodies, settle }) => {
    bodies.set('so101-1', [290, 190, 310, 210]);
    click(205, 195);
    move();
    click(300, 200);
    assert.equal(calls.picked.at(-1), 'so101-1');
    assert.equal(menu().hidden, false);
    click(350, 50);
    await settle();
    assert.deepEqual(posts, []);
  });
});

test('a robot that does not drive (an arm) and a thing have no 移動, and are told of none', async () => {
  await mounted(async ({ click, menu, said, bodies, place, where }) => {
    bodies.set('so101-1', [290, 190, 310, 210]);
    click(300, 200);
    assert.deepEqual(shownButtons(menu()), ['置き直す', '色…', '削除']);
    assert.equal(said.at(-1), WORDS.pickedStill.ja);
    where.set('crate', [2, 2]);
    place.setScene(scene([scout, { id: 'crate', type: 'item', pose: { xyz: [2, 2, 0], rpy: [0, 0, 0] } }]), []);
    click(400, 0);
    assert.deepEqual(shownButtons(menu()), ['置き直す', '削除'], 'a thing: no 色… either');
  });
});

test('a robot sent on assumed figures says so, as PS.com\'s band does', async () => {
  await mounted(async ({ click, move, said, settle }) => {
    click(205, 195);
    move();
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
    assert.deepEqual(posts, [['scene/place', { id: 'so101-1', product: 'physical-sandbox/so101:1', xyz: [2, -1], yaw: Math.PI / 2 }]]);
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
    assert.deepEqual(posts, [['scene/place', { id: 'scout-1', product: 'physical-sandbox/scout:1', xyz: [0.5, 0.5], yaw: 0 }]]);
  });
});

test('← → turn the picked robot 15° where it is drawn now; Delete takes it away; the right button lets go', async () => {
  await mounted(async ({ click, key, ev, posts, calls, where, settle }) => {
    where.set('scout-1', [0.3, 0.4]);
    click(230, 160);
    key('ArrowLeft');
    await settle();
    assert.deepEqual(posts.at(-1), ['scene/place', { id: 'scout-1', product: 'physical-sandbox/scout:1', xyz: [0.3, 0.4], yaw: Math.PI / 12 }]);
    key('Delete');
    await settle();
    assert.deepEqual(posts.at(-1), ['scene/remove', { id: 'scout-1' }]);
    click(300, 200);
    ev('contextmenu', 300, 200);
    assert.equal(calls.picked.at(-1), null);
  });
});

test('while a record plays nothing is moved by hand: no menu, a floor click only lets go, no drag, no keys', async () => {
  await mounted(async ({ click, ev, key, menu, posts, said, calls, settle }) => {
    click(205, 195);
    assert.equal(menu().hidden, true);
    click(350, 50);
    await settle();
    assert.equal(calls.picked.at(-1), null);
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

test('配置済み lists the robots placed; one chosen is picked (the ring) and looked at', async () => {
  await mounted(async ({ devices, calls, doc, place }) => {
    // 2026-12-08: on a town's background a robot is a few pixels, and had to be looked for
    assert.equal(devices.getAttribute('aria-label'), '配置済み');
    assert.deepEqual([...devices.options].map((o) => [o.value, o.textContent]), [
      ['', '配置済み…'], ['scout-1', 'Scout（scout-1）'], ['so101-1', 'SO-101（so101-1）'],
    ]);
    devices.value = 'so101-1';
    devices.dispatchEvent(new (doc.defaultView as any).Event('change', { bubbles: true }));
    assert.equal(calls.picked.at(-1), 'so101-1');
    assert.deepEqual(calls.focused, ['so101-1']);
    // 2026-12-13: its menu comes up too (where it is drawn), or one chosen here could not be sent or re-placed
    const menu = doc.querySelector('.ps-pick-menu') as HTMLElement;
    assert.equal(menu.hidden, false);
    devices.value = 'scout-1';
    devices.dispatchEvent(new (doc.defaultView as any).Event('change', { bubbles: true }));
    assert.deepEqual(shownButtons(menu), ['置き直す', '移動', '色…', '削除']);
    // A product placed without its version is still named
    place.setScene({ site: 'local', devices: [{ id: 's', product: 'physical-sandbox/scout', pose: { xyz: [0, 0, 0], rpy: [0, 0, 0] } }], names: {} } as any, []);
    assert.equal(devices.options[1].textContent, 'Scout（s）');
    // It is a menu, not a state: back on its prompt
    assert.equal(devices.value, '');
    // Nothing placed says so
    place.setScene({ site: 'local', devices: [], names: {} } as any, []);
    assert.deepEqual([...devices.options].map((o) => [o.textContent, o.disabled]), [['配置済み…', false], ['配置済みの物はありません', true]]);
  });
});

test('a click on the body of a robot picks it, far from its feet on the page (PS.com picks by the body)', async () => {
  await mounted(async ({ bodies, click, calls, posts, ev, settle }) => {
    // Seen from close: the scout's feet are at (200, 200), its body reaches 250 px up the page
    bodies.set('scout-1', [150, -50, 250, 210]);
    ev('pointermove', 200, 0);
    assert.equal(calls.hovered.at(-1), 'scout-1', 'the ring under the pointer says it can be picked');
    click(200, 0);
    assert.equal(calls.picked.at(-1), 'scout-1');
    await settle();
    assert.deepEqual(posts, [], 'picked, not sent anywhere');
  });
});

test('in the move mode, the place under the pointer is shown as where it would go: a ring and the way; not over a robot, not while a record plays', async () => {
  await mounted(async ({ click, move, calls, ev, key, posts, said, settle, setPlaying }) => {
    ev('pointermove', 500, 100);
    assert.equal(calls.aims.length, 0, 'nothing picked: nothing aimed');
    click(205, 195);
    assert.equal(calls.picked.at(-1), 'scout-1');
    ev('pointermove', 500, 100);
    assert.ok(calls.aims.every((a: [string | null, unknown]) => a[0] === null), 'picked alone aims nowhere: it is not being sent');
    move();
    ev('pointermove', 500, 100);
    assert.deepEqual(calls.aims.at(-1), ['scout-1', [3, 1]]);
    // Over another robot: a click there would pick it
    ev('pointermove', 300, 200);
    assert.deepEqual(calls.aims.at(-1), [null, null]);
    ev('pointermove', 500, 100);
    setPlaying(true);
    ev('pointermove', 510, 100);
    assert.deepEqual(calls.aims.at(-1), [null, null]);
    // a record began to play while it was being sent: a floor click says why it does not go
    click(510, 100);
    await settle();
    assert.equal(said.at(-1), WORDS.gotoPlaying.ja);
    assert.equal(posts.length, 0);
    setPlaying(false);
    ev('pointermove', 500, 100);
    assert.deepEqual(calls.aims.at(-1), ['scout-1', [3, 1]]);
    // Sent: the aim is gone until the pointer moves again (the drive's own marks take over)
    click(500, 100);
    await settle();
    assert.deepEqual(posts.at(-1), ['scene/goto', { id: 'scout-1', to: [3, 1] }]);
    assert.deepEqual(calls.aims.at(-1), [null, null]);
    ev('pointermove', 400, 100);
    assert.deepEqual(calls.aims.at(-1), ['scout-1', [2, 1]], 'the mode stays: the next place is aimed');
    // Esc lets go of the aim too
    key('Escape');
    assert.deepEqual(calls.aims.at(-1), [null, null]);
  });
});

test('a picked thing that is not sent anywhere (a box) is not aimed', async () => {
  await mounted(async ({ place, click, calls, ev, where }) => {
    where.set('crate', [2, 2]);
    place.setScene(scene([scout, { id: 'crate', type: 'item', pose: { xyz: [2, 2, 0], rpy: [0, 0, 0] } }]), []);
    click(400, 0);
    assert.equal(calls.picked.at(-1), 'crate');
    ev('pointermove', 100, 300);
    assert.ok(calls.aims.every((a: [string | null, unknown]) => a[0] === null));
  });
});

// A drawn USD (stage.surfaceAt): a table top 0.74 m high left of x = 300 on the page, the floor right
// of it, and a slope (not level) above y = 50
const tableAndFloor = (x: number, y: number) => {
  if (y < 50) return { level: false };
  const [fx, fy] = floorAt(x, y);
  return { level: true, xyz: [fx, fy, x < 300 ? 0.74 : 0], fits: true };
};

test('on a USD, a robot is placed on the level surface under the pointer, at its height', async () => {
  await mounted(async ({ select, click, posts, settle }) => {
    select.value = 'myarm';
    select.dispatchEvent(new (globalThis as any).window.Event('change'));
    click(250, 100);
    await settle();
    assert.deepEqual(posts, [['scene/place', { product: 'myarm', xyz: [0.5, 1, 0.74], yaw: 0 }]]);
  }, { surfaceAt: tableAndFloor });
});

test('on a USD, a click on no level surface places nothing and says so', async () => {
  await mounted(async ({ select, click, posts, said, settle }) => {
    select.value = 'myarm';
    select.dispatchEvent(new (globalThis as any).window.Event('change'));
    click(250, 20);
    await settle();
    assert.deepEqual(posts, []);
    assert.equal(said.at(-1), WORDS.notLevel.ja);
    assert.equal(select.value, 'myarm', 'still waiting for its place');
  }, { surfaceAt: tableAndFloor });
});

test('the surface is shown while a robot waits for its place, and cleared when it is placed or the pointer leaves', async () => {
  const asked: [number, number][] = [];
  await mounted(async ({ select, ev, click, calls, settle }) => {
    ev('pointermove', 250, 100);
    assert.deepEqual(asked, [], 'not asked while nothing waits for a place');
    select.value = 'myarm';
    select.dispatchEvent(new (globalThis as any).window.Event('change'));
    ev('pointermove', 250, 100);
    assert.deepEqual(asked, [[250, 100]]);
    const before = calls.cleared;
    ev('pointerleave', 250, 100);
    assert.ok(calls.cleared > before);
    click(250, 100);
    await settle();
    assert.ok(calls.cleared > before + 1);
  }, { surfaceAt: (x, y, r) => { asked.push([x, y]); return tableAndFloor(x, y); } });
});

test('on a USD, a robot carried onto a table top is drawn and put down at the table\'s height', async () => {
  await mounted(async ({ ev, posts, calls, settle }) => {
    ev('pointerdown', 300, 200);
    ev('pointermove', 290, 190);
    ev('pointermove', 250, 100);
    assert.deepEqual(calls.carried.at(-1), ['so101-1', [0.5, 1], 0.74]);
    ev('pointerup', 250, 100);
    ev('click', 250, 100);
    await settle();
    assert.deepEqual(posts, [['scene/place', { id: 'so101-1', product: 'physical-sandbox/so101:1', xyz: [0.5, 1, 0.74], yaw: Math.PI / 2 }]]);
  }, { surfaceAt: tableAndFloor });
});

test('a background with no surfaces (a picture, a 3DGS) places on the floor as before', async () => {
  await mounted(async ({ select, click, posts, settle }) => {
    select.value = 'myarm';
    select.dispatchEvent(new (globalThis as any).window.Event('change'));
    click(250, 100);
    await settle();
    assert.deepEqual(posts, [['scene/place', { product: 'myarm', xyz: [0.5, 1, 0], yaw: 0 }]]);
  }, { surfaceAt: () => null });
});

test('a robot carried is asked to fit its surface by its own footprint', async () => {
  const radii: (number | null | undefined)[] = [];
  await mounted(async ({ ev }) => {
    ev('pointerdown', 300, 200);
    ev('pointermove', 290, 190);
    ev('pointermove', 250, 100);
    assert.equal(radii.at(-1), 0.2);
  }, { surfaceAt: (x, y, r) => { radii.push(r); return tableAndFloor(x, y); } });
});

// ---- 配置's filter and categories, a corner a robot cannot take, the paths shown or hidden (PS.com video screen, 2026-12-12) ----

/** A long list, as the catalog gives it: more than PS.com's SEARCH_ABOVE (20), with categories. */
const longList = [
  ...Array.from({ length: 19 }, (_, i) => ({ ref: `physical-sandbox/bot${i}:1`, label: `Bot ${i}`, source: 'catalog', kind: 'machine', category: 'mobile' })),
  { ref: 'physical-sandbox/so101:1', label: 'SO-101', source: 'catalog', kind: 'machine', category: 'arm', maker: 'TheRobotStudio' },
  { ref: 'physical-sandbox/g1:1', label: 'G1', source: 'catalog', kind: 'machine', category: 'humanoid', names: ['G1', 'Unitree G1 ヒト型'] },
  { ref: 'myarm', label: 'myarm', source: 'local', kind: 'machine' },
];

test('配置 has no filter box while the list is short', async () => {
  await mounted(async ({ place }) => {
    assert.equal(place.filter.hidden, true);
    assert.equal(place.filter.placeholder, '名前やカテゴリで絞り込む');
  });
});

test('a long 配置 shows a filter box that narrows every group by name or category, keeping the groups', async () => {
  await mounted(async ({ place, select }) => {
    const filter = place.filter as HTMLInputElement;
    assert.equal(filter.hidden, false, 'more than 20: a filter box');
    assert.equal(filter.getAttribute('aria-label'), '名前やカテゴリで絞り込む');
    const shown = () => [...select.querySelectorAll('optgroup')].map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent)]);
    const type = (text: string) => { filter.value = text; filter.dispatchEvent(new (globalThis as any).window.Event('input')); };
    // by the category's words (PS.com catalog.category.arm) and the catalog's own
    type('アーム');
    assert.deepEqual(shown(), [[WORDS.sourceCatalog.ja, ['SO-101']]]);
    type('humanoid');
    assert.deepEqual(shown(), [[WORDS.sourceCatalog.ja, ['G1']]]);
    // by a display name, the name in the ref, the maker; every word must be found, any case
    type('ヒト型');
    assert.deepEqual(shown(), [[WORDS.sourceCatalog.ja, ['G1']]]);
    type('MYARM');
    assert.deepEqual(shown(), [[WORDS.sourceLocal.ja, ['myarm']]]);
    type('robotstudio アーム');
    assert.deepEqual(shown(), [[WORDS.sourceCatalog.ja, ['SO-101']]]);
    type('移動ロボット 13');
    assert.deepEqual(shown(), [[WORDS.sourceCatalog.ja, ['Bot 13']]]);
    type('nothing-like-this');
    assert.deepEqual(shown(), []);
    assert.equal(select.options[0].textContent, '配置…', 'the prompt stays');
    type('');
    assert.equal(select.querySelectorAll('option').length, 23);
    // The category beside the ref on the pointer
    const so101 = [...select.options].find((o) => o.value === 'physical-sandbox/so101:1')!;
    assert.equal(so101.title, 'physical-sandbox/so101:1 · アーム');
    assert.equal([...select.options].find((o) => o.value === 'myarm')!.title, 'myarm');
    // A robot chosen stays chosen while the filter still shows it
    type('so101');
    select.value = 'physical-sandbox/so101:1';
    type('so');
    assert.equal(select.value, 'physical-sandbox/so101:1');
  }, { machines: longList });
});

test('the categories are PS.com\'s words; one it has no words for is shown as the catalog names it', async () => {
  const { categoryLabel, matchesQuery } = await import('../../src/pane/place-ui.js');
  setLang('ja');
  try {
    assert.deepEqual(['arm', 'mobile', 'humanoid', 'quadruped', 'drone', 'end-effector', 'vehicle', 'fixture', 'figure', 'boat'].map(categoryLabel),
      ['アーム', '移動ロボット', 'ヒューマノイド', '四足ロボット', 'ドローン', 'エンドエフェクタ', '車両', '固定物', '人形', 'boat']);
    setLang('en');
    assert.deepEqual(['arm', 'mobile', 'fixture', 'figure'].map(categoryLabel), ['Arm', 'Mobile robot', 'Fixed thing', 'Figure']);
    assert.equal(matchesQuery({ ref: 'a/b:1', label: 'B', source: 'catalog', kind: 'machine', category: 'quadruped' }, 'Quadruped'), true);
    assert.equal(matchesQuery({ ref: 'a/b:1', label: 'B', source: 'catalog', kind: 'machine' }, 'a'), false, 'the handle is not the name');
  } finally {
    setLang(null);
  }
});

test('a robot sent where it cannot take a corner says so, as PS.com\'s path.cannotTurn, after the default figures', async () => {
  await mounted(async ({ click, move, said, settle }) => {
    click(205, 195);
    move();
    click(350, 50);
    await settle();
    assert.equal(said.at(-1), 'この角は曲がれません（1 か所）');
  }, { answer: (path) => (path === 'scene/goto' ? { kind: 'drive', defaults: false, durationS: 2, cannot: 1 } : {}) });
  await mounted(async ({ click, move, said, settle }) => {
    click(205, 195);
    move();
    click(350, 50);
    await settle();
    assert.equal(said.at(-1), '既定の走り方（未登録）で動かしています。この角は曲がれません（2 か所）');
  }, { answer: (path) => (path === 'scene/goto' ? { kind: 'drive', defaults: true, durationS: 2, cannot: 2 } : {}) });
  const { driveWords } = await import('../../src/pane/place-ui.js');
  setLang('en');
  try {
    assert.equal(driveWords({ defaults: true, cannot: 1 }), 'Driving on the default motion (not registered). It cannot take this corner (1 places)');
    assert.equal(driveWords({ kind: 'drive', defaults: false, cannot: 0 }), '');
    assert.equal(driveWords(null), '');
  } finally {
    setLang(null);
  }
});

test('ロボットの経路を隠す hides the paths on the stage, and ロボットの経路を表示する shows them again', async () => {
  await mounted(async ({ place, calls }) => {
    const button = place.pathToggle as HTMLButtonElement;
    assert.equal(button.textContent, 'ロボットの経路を隠す');
    button.click();
    assert.deepEqual(calls.paths, [false]);
    assert.equal(button.textContent, 'ロボットの経路を表示する');
    setLang('en');
    assert.equal(button.textContent, 'Show the machine’s path');
    button.click();
    assert.deepEqual(calls.paths, [false, true]);
    assert.equal(button.textContent, 'Hide the machine’s path');
  });
});

// ---- 色… (2e, 2026-12-14): the picked robot in one colour, kept in its render.colorHex ----

test('色… in the picked robot\'s menu offers 色なし, 色あり, the eight swatches and any colour; a choice is sent as scene/render', async () => {
  await mounted(async ({ click, menu, posts, settle, place, doc }) => {
    click(300, 200);
    const open = menu().querySelector('[data-word="colourMenu"]') as HTMLButtonElement;
    assert.equal(open.textContent, '色…');
    const palette = menu().querySelector('.ps-pick-palette') as HTMLElement;
    assert.equal(palette.hidden, true, 'closed until 色… is pressed');
    open.click();
    assert.equal(palette.hidden, false);
    const none = palette.querySelector('[data-word="colourNone"]') as HTMLButtonElement;
    const product = palette.querySelector('[data-word="colourProduct"]') as HTMLButtonElement;
    assert.equal(none.textContent, '色なし');
    assert.equal(product.textContent, '色あり');
    const swatches = [...palette.querySelectorAll('button[data-colour]')] as HTMLButtonElement[];
    assert.deepEqual(swatches.map((b) => b.dataset.colour), ['#ff8a3d', '#3d8bff', '#2fbf71', '#e5484d', '#a25ddc', '#f2c037', '#17b8be', '#8a8f98']);
    const buttons = [...palette.querySelectorAll('button')];
    assert.deepEqual(buttons.indexOf(none) < buttons.indexOf(product) && buttons.indexOf(product) < buttons.indexOf(swatches[0]), true, '色なし, 色あり, then the swatches');
    assert.equal(product.getAttribute('aria-pressed'), 'true', 'no render: 色あり is pressed');
    assert.equal(none.getAttribute('aria-pressed'), 'false');
    assert.equal(product.disabled, false);
    const free = palette.querySelector('input[type="color"]') as HTMLInputElement;
    assert.equal(free.getAttribute('aria-label'), '好きな色');

    swatches[2].click();
    await settle();
    assert.deepEqual(posts.at(-1), ['scene/render', { id: 'so101-1', colorHex: '#2fbf71' }]);
    // as on PS.com: the menu and the colours stay, so another can be tried, and the one chosen shows pressed
    assert.equal(menu().hidden, false, 'chosen: the menu stays');
    assert.equal(palette.hidden, false, 'chosen: the colours stay');
    assert.equal(swatches[2].getAttribute('aria-pressed'), 'true');
    assert.equal(none.getAttribute('aria-pressed'), 'false');
    assert.equal(product.getAttribute('aria-pressed'), 'false');

    // the scene comes back with it: the swatch is pressed when the menu opens again
    place.setScene(scene([scout, { ...arm, render: { colorHex: '#2fbf71' } }]), []);
    click(205, 195);
    click(300, 200);
    (menu().querySelector('[data-word="colourMenu"]') as HTMLButtonElement).click();
    assert.deepEqual(swatches.map((b) => b.getAttribute('aria-pressed')), ['false', 'false', 'true', 'false', 'false', 'false', 'false', 'false']);
    assert.equal(none.getAttribute('aria-pressed'), 'false');
    assert.equal(free.value, '#2fbf71');

    free.value = '#123456';
    free.dispatchEvent(new (doc.defaultView as any).Event('change'));
    await settle();
    assert.deepEqual(posts.at(-1), ['scene/render', { id: 'so101-1', colorHex: '#123456' }]);

    none.click();
    await settle();
    assert.deepEqual(posts.at(-1), ['scene/render', { id: 'so101-1', kind: 'plain' }]);
    assert.equal(none.getAttribute('aria-pressed'), 'true');
    assert.equal(palette.hidden, false, 'the colours stay');
    place.setScene(scene([scout, { ...arm, render: { kind: 'plain' } }]), []);
    click(205, 195);
    click(300, 200);
    (menu().querySelector('[data-word="colourMenu"]') as HTMLButtonElement).click();
    assert.equal(none.getAttribute('aria-pressed'), 'true', 'kind plain: 色なし is pressed');
    assert.ok(swatches.every((b) => b.getAttribute('aria-pressed') === 'false'));

    product.click();
    await settle();
    assert.deepEqual(posts.at(-1), ['scene/render', { id: 'so101-1', kind: 'product' }]);
    assert.equal(product.getAttribute('aria-pressed'), 'true');
    assert.equal(none.getAttribute('aria-pressed'), 'false');
  });
});

test('色あり cannot be pressed for a robot with no colours in its bundle, and says why', async () => {
  await mounted(async ({ click, menu, posts, settle }) => {
    click(300, 200);
    (menu().querySelector('[data-word="colourMenu"]') as HTMLButtonElement).click();
    const palette = menu().querySelector('.ps-pick-palette') as HTMLElement;
    const product = palette.querySelector('[data-word="colourProduct"]') as HTMLButtonElement;
    const none = palette.querySelector('[data-word="colourNone"]') as HTMLButtonElement;
    assert.equal(product.disabled, true);
    assert.equal(product.title, 'この製品には配色のデータがありません');
    assert.equal(product.getAttribute('aria-label'), '色あり（この製品には配色のデータがありません）', 'as on PS.com');
    const note = palette.querySelector('.ps-pick-note') as HTMLElement;
    assert.equal(note.hidden, false);
    assert.equal(note.textContent, 'この製品には配色のデータがありません');
    // drawn as 色なし is: that one shows pressed
    assert.equal(none.getAttribute('aria-pressed'), 'true');
    assert.equal(product.getAttribute('aria-pressed'), 'false');
    product.click();
    await settle();
    assert.equal(posts.filter(([path]: [string, any]) => path === 'scene/render').length, 0, 'nothing sent');
    setLang('en');
    assert.equal(note.textContent, 'This product has no colour data');
    setLang('ja');

    // another robot, with colours: 色あり can be pressed, and no note
    click(300, 200);
    click(205, 195);
    (menu().querySelector('[data-word="colourMenu"]') as HTMLButtonElement).click();
    assert.equal(product.disabled, false);
    assert.equal(note.hidden, true);
    assert.equal(product.title, '');
    assert.equal(product.hasAttribute('aria-label'), false);
  }, { productLook: (id) => id !== 'so101-1' });
});

test('色… is offered for a robot only, never while a record plays, and its refusal is said', async () => {
  await mounted(async ({ click, menu, posts, said, settle, place, setPlaying }) => {
    place.setScene(scene([scout, arm, { id: 'crate-1', product: 'crate', type: 'item', pose: { xyz: [-1, 0, 0.1], rpy: [0, 0, 0] } }]), []);
    click(100, 200);
    assert.equal((menu().querySelector('[data-word="colourMenu"]') as HTMLElement).hidden, true, 'a thing has no 色…');
    click(205, 195);
    assert.equal((menu().querySelector('[data-word="colourMenu"]') as HTMLElement).hidden, false);
    (menu().querySelector('[data-word="colourMenu"]') as HTMLButtonElement).click();
    setPlaying(true);
    (menu().querySelector('.ps-pick-palette button[data-colour]') as HTMLButtonElement).click();
    await settle();
    assert.equal(posts.filter(([path]: [string, any]) => path === 'scene/render').length, 0, 'not while a record plays');
  }, { answer: () => ({}) });
  await mounted(async ({ click, menu, said, settle }) => {
    click(300, 200);
    (menu().querySelector('[data-word="colourMenu"]') as HTMLButtonElement).click();
    (menu().querySelector('.ps-pick-palette button[data-colour]') as HTMLButtonElement).click();
    await settle();
    assert.equal(said.at(-1), 'no');
  }, { answer: (path) => { if (path === 'scene/render') throw new PaneError('no', 'bad-render', 400); return {}; } });
});
