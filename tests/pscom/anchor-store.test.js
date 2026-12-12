import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnchorStore } from '../../src/pscom/anchor-store.js';

/** In-memory stand-in for the IndexedDB backing, same Promise shape. */
function memoryBacking() {
  const m = new Map();
  return {
    async get(key) { return m.get(key); },
    async set(key, value) { m.set(key, value); },
    async delete(key) { m.delete(key); },
    async keys(prefix) { return [...m.keys()].filter((k) => k.startsWith(prefix)); },
  };
}

test('what is put for a site comes back by site and point, and remove clears the site', async () => {
  const store = createAnchorStore({ backing: memoryBacking() });
  await store.put('siteA', 'p1', { patch: new Uint8Array([1, 2]), thumb: null, size: 2 });
  await store.put('siteA', 'p2', { patch: new Uint8Array([3, 4]), thumb: null, size: 2 });
  await store.put('siteB', 'p1', { patch: new Uint8Array([9, 9]), thumb: null, size: 2 });

  assert.deepEqual([...(await store.get('siteA', 'p2')).patch], [3, 4]);
  assert.equal(await store.get('siteA', 'nope'), null);
  const listed = await store.list('siteA');
  assert.deepEqual(listed.map((e) => e.pointId).sort(), ['p1', 'p2']);
  assert.equal(listed[0].size, 2);

  await store.remove('siteA');
  assert.deepEqual(await store.list('siteA'), []);
  assert.equal((await store.list('siteB')).length, 1);
});

test('a patch is stored as the typed array it was, not as JSON', async () => {
  const store = createAnchorStore({ backing: memoryBacking() });
  await store.put('s', 'p', { patch: new Uint8Array([5, 6, 7]), thumb: null, size: 3 });
  const got = await store.get('s', 'p');
  assert.ok(got.patch instanceof Uint8Array);
  assert.deepEqual([...got.patch], [5, 6, 7]);
});

test('the pixel a point was at when lined up is kept with its patch, on this computer, and listed', async () => {
  const store = createAnchorStore({ backing: memoryBacking() });
  await store.put('s', 'k1', { patch: new Uint8Array([1]), thumb: null, size: 1, pixel: { u: 12.5, v: 40 } });
  await store.put('s', 'k2', { patch: new Uint8Array([2]), thumb: null, size: 1 });
  assert.deepEqual((await store.get('s', 'k1')).pixel, { u: 12.5, v: 40 });
  assert.equal((await store.get('s', 'k2')).pixel, null);
  assert.deepEqual((await store.list('s')).map((e) => e.pixel), [{ u: 12.5, v: 40 }, null]);
});

test('without IndexedDB (Node, private window) the store falls back to memory without throwing', async () => {
  assert.equal(typeof indexedDB, 'undefined');
  const store = createAnchorStore();
  await store.put('s', 'p', { patch: new Uint8Array([1]), thumb: null, size: 1 });
  assert.equal((await store.get('s', 'p')).size, 1);
});

test("remove(siteId) leaves another site's entries alone", async () => {
  const store = createAnchorStore({ backing: memoryBacking() });
  await store.put('a', 'p', { patch: new Uint8Array([1]), thumb: null, size: 1 });
  await store.put('ab', 'p', { patch: new Uint8Array([2]), thumb: null, size: 1 });
  await store.remove('a');
  assert.equal(await store.get('a', 'p'), null);
  assert.equal((await store.get('ab', 'p')).patch[0], 2);
});

test('when the backing rejects, the store answers from memory instead of throwing', async () => {
  const failing = {
    get: async () => { throw new Error('blocked'); },
    set: async () => { throw new Error('blocked'); },
    delete: async () => { throw new Error('blocked'); },
    keys: async () => { throw new Error('blocked'); },
  };
  const store = createAnchorStore({ backing: failing });
  await store.put('s', 'p', { patch: new Uint8Array([4]), thumb: null, size: 1 });
  assert.equal((await store.get('s', 'p')).patch[0], 4);
  assert.equal((await store.list('s')).length, 1);
  await store.remove('s');
  assert.deepEqual(await store.list('s'), []);
});

test('calls in flight when the backing fails all retry on memory', async () => {
  const boom = async () => { throw new Error('blocked'); };
  const store = createAnchorStore({ backing: { get: boom, set: boom, delete: boom, keys: boom } });
  await Promise.all([
    store.put('s', 'a', { patch: new Uint8Array([1]), thumb: null, size: 1 }),
    store.put('s', 'b', { patch: new Uint8Array([2]), thumb: null, size: 1 }),
    store.list('s'),
  ]);
  assert.deepEqual((await store.list('s')).map((e) => e.pointId).sort(), ['a', 'b']);
});
