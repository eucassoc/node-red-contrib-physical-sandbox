// Copied from app/src/anchor-store.js of ps-com (commit 533b010).
// Copied 2026-12-12, Apache-2.0 by permission of the owner (2026-11-11).
// Do not edit here: tools/check-pscom-copy.mjs compares this file with its source.
/**
 * Where each fixed point's small picture (the patch used for tracking, and a thumbnail) is kept.
 *
 * **On this computer only.** These pictures are as private as video (the design of 2026-10-02
 * and 2026-10-24): they live in this browser's IndexedDB and are never sent to any server.
 * Keys are `${siteId}/${pointId}`. Values go in by structured clone, so a Uint8Array comes
 * back as a Uint8Array and a Blob as a Blob; nothing is serialised to JSON.
 *
 * **Storage failure never kills a screen.** Where IndexedDB is missing (Node), cannot be opened
 * (a private window, blocked, quota), or any call on the backing rejects, the store switches
 * to an in-memory backing and retries: tracking still works for this page, the pictures just
 * are not kept after it closes.
 *
 * `backing` is `{ get(key), set(key, value), delete(key), keys(prefix) }`, all Promises.
 */

const DB_NAME = 'ps-anchors';
const STORE = 'anchors';

function memoryBacking() {
  const m = new Map();
  return {
    async get(key) { return m.get(key); },
    async set(key, value) { m.set(key, value); },
    async delete(key) { m.delete(key); },
    async keys(prefix) { return [...m.keys()].filter((k) => k.startsWith(prefix)); },
  };
}

/** The IndexedDB backing (database `ps-anchors`, object store `anchors`). */
export function indexedDbBacking() {
  let dbPromise = null;
  const open = () => {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
  };
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  };
  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    set: (key, value) => run('readwrite', (s) => s.put(value, key)),
    delete: (key) => run('readwrite', (s) => s.delete(key)),
    keys: (prefix) => run('readonly', (s) => s.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`))),
  };
}

/** Wraps a backing: on its first rejection, swap to memory for good and retry the call. */
function withMemoryFallback(primary) {
  let current = primary;
  const call = async (name, ...args) => {
    const used = current;
    try {
      return await used[name](...args);
    } catch {
      if (used !== primary) throw new Error('anchor storage failed');
      if (current === primary) current = memoryBacking();
      return current[name](...args);
    }
  };
  return {
    get: (k) => call('get', k),
    set: (k, v) => call('set', k, v),
    delete: (k) => call('delete', k),
    keys: (p) => call('keys', p),
  };
}

export function createAnchorStore({ backing } = {}) {
  const b = withMemoryFallback(backing || (typeof indexedDB === 'undefined' ? memoryBacking() : indexedDbBacking()));
  const key = (siteId, pointId) => `${siteId}/${pointId}`;
  return {
    // `pixel` is where the point was in the picture when lined up: where to look for it first
    // next time. Device-only, like the patch
    async put(siteId, pointId, { patch, thumb = null, size, pixel = null }) {
      await b.set(key(siteId, pointId), { patch, thumb, size, pixel: pixel ? { u: pixel.u, v: pixel.v } : null });
    },
    async get(siteId, pointId) {
      const v = await b.get(key(siteId, pointId));
      return v ? { patch: v.patch, thumb: v.thumb ?? null, size: v.size, pixel: v.pixel ?? null } : null;
    },
    async list(siteId) {
      const prefix = `${siteId}/`;
      const keys = await b.keys(prefix);
      const out = [];
      for (const k of keys) {
        const v = await b.get(k);
        if (v) out.push({ pointId: k.slice(prefix.length), patch: v.patch, thumb: v.thumb ?? null, size: v.size, pixel: v.pixel ?? null });
      }
      return out;
    },
    async remove(siteId) {
      for (const k of await b.keys(`${siteId}/`)) await b.delete(k);
    },
  };
}
