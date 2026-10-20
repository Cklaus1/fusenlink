/**
 * In-memory fake for chrome.storage.local, shared by all tests.
 *
 * Installed fresh before every test by tests/setup-after-env.js, so tests can
 * seed state with `seedStorage({...})` and read it with `storageSnapshot()`.
 * Supports the callback and promise forms of get/set/remove/clear, the
 * get(keys) shapes Chrome accepts (null, string, array, defaults object), and
 * fires chrome.storage.onChanged like the real API. Callbacks run on a
 * microtask, as in Chrome.
 *
 * Tests that need different behavior can still call
 * `chrome.storage.local.get.mockImplementation(...)` in their own beforeEach.
 */

let store = new Map();

const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function pick(keys) {
  const out = {};
  if (keys === null || keys === undefined) {
    for (const [k, v] of store) out[k] = clone(v);
  } else if (typeof keys === 'string') {
    if (store.has(keys)) out[keys] = clone(store.get(keys));
  } else if (Array.isArray(keys)) {
    for (const k of keys) if (store.has(k)) out[k] = clone(store.get(k));
  } else if (typeof keys === 'object') {
    for (const [k, def] of Object.entries(keys)) out[k] = store.has(k) ? clone(store.get(k)) : def;
  }
  return out;
}

function fireChanged(changes) {
  if (Object.keys(changes).length && chrome.storage.onChanged.hasListeners()) {
    chrome.storage.onChanged.callListeners(changes, 'local');
  }
}

function respond(callback, value) {
  const p = Promise.resolve(value);
  if (typeof callback === 'function') {
    p.then(v => callback(v));
    return undefined;
  }
  return p;
}

export function installStorageFake(initial = {}) {
  store = new Map(Object.entries(clone(initial)));
  const local = chrome.storage.local;

  local.get.mockReset().mockImplementation((keys, callback) => {
    if (typeof keys === 'function') return respond(keys, pick(null));
    return respond(callback, pick(keys));
  });

  local.set.mockReset().mockImplementation((items, callback) => {
    const changes = {};
    for (const [k, v] of Object.entries(items)) {
      changes[k] = { oldValue: clone(store.get(k)), newValue: clone(v) };
      store.set(k, clone(v));
    }
    const r = respond(callback);
    fireChanged(changes);
    return r;
  });

  local.remove.mockReset().mockImplementation((keys, callback) => {
    const changes = {};
    for (const k of Array.isArray(keys) ? keys : [keys]) {
      if (store.has(k)) changes[k] = { oldValue: clone(store.get(k)) };
      store.delete(k);
    }
    const r = respond(callback);
    fireChanged(changes);
    return r;
  });

  local.clear.mockReset().mockImplementation((callback) => {
    const changes = {};
    for (const [k, v] of store) changes[k] = { oldValue: clone(v) };
    store.clear();
    const r = respond(callback);
    fireChanged(changes);
    return r;
  });
}

/** Seed keys into the fake (merges with what's there). */
export function seedStorage(items) {
  for (const [k, v] of Object.entries(items)) store.set(k, clone(v));
}

/** Plain-object copy of everything in the fake. */
export function storageSnapshot() {
  return pick(null);
}

// ---------------------------------------------------------------- alarms

let alarms = new Map();

/**
 * In-memory chrome.alarms (create/get/getAll/clear), installed before each
 * test alongside the storage fake. create() with an existing name replaces
 * it, like Chrome.
 */
export function installAlarmsFake() {
  alarms = new Map();
  const a = chrome.alarms;
  a.create.mockReset().mockImplementation((name, info) => {
    alarms.set(name, { name, periodInMinutes: info?.periodInMinutes, scheduledTime: info?.when ?? Date.now() + (info?.delayInMinutes || info?.periodInMinutes || 0) * 60000 });
  });
  a.get.mockReset().mockImplementation((name, cb) => {
    const v = alarms.get(name);
    if (cb) Promise.resolve().then(() => cb(v));
    return cb ? undefined : Promise.resolve(v);
  });
  a.getAll.mockReset().mockImplementation((cb) => {
    const v = [...alarms.values()];
    if (cb) Promise.resolve().then(() => cb(v));
    return cb ? undefined : Promise.resolve(v);
  });
  a.clear.mockReset().mockImplementation((name, cb) => {
    const had = alarms.delete(name);
    if (cb) Promise.resolve().then(() => cb(had));
    return cb ? undefined : Promise.resolve(had);
  });
}
