/**
 * Tests for the shared chrome.storage.local fake (tests/helpers/storage-fake.js).
 */
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

const get = (keys) => new Promise(r => chrome.storage.local.get(keys, r));

test('get supports null, string, array and defaults-object keys', async () => {
  seedStorage({ a: 1, b: { x: 2 } });
  expect(await get(null)).toEqual({ a: 1, b: { x: 2 } });
  expect(await get('a')).toEqual({ a: 1 });
  expect(await get(['a', 'missing'])).toEqual({ a: 1 });
  expect(await get({ a: 0, c: 'dflt' })).toEqual({ a: 1, c: 'dflt' });
});

test('values are copied, not shared', async () => {
  seedStorage({ b: { x: 2 } });
  (await get('b')).b.x = 99;
  expect(storageSnapshot().b.x).toBe(2);
});

test('set/remove/clear fire onChanged and support the promise form', async () => {
  const changes = [];
  chrome.storage.onChanged.addListener((c, area) => changes.push([c, area]));
  await chrome.storage.local.set({ k: 1 });
  await chrome.storage.local.remove('k');
  await chrome.storage.local.set({ z: 2 });
  await chrome.storage.local.clear();
  expect(changes).toEqual([
    [{ k: { oldValue: undefined, newValue: 1 } }, 'local'],
    [{ k: { oldValue: 1 } }, 'local'],
    [{ z: { oldValue: undefined, newValue: 2 } }, 'local'],
    [{ z: { oldValue: 2 } }, 'local']
  ]);
  expect(await chrome.storage.local.get(null)).toEqual({});
  chrome.storage.onChanged.clearListeners();
});

test('each test starts empty', async () => {
  expect(await get(null)).toEqual({});
});
