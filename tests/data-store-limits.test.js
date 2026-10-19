/**
 * FL-29: storage write failures are reported, and collections are capped.
 */
import { storeData, getData } from '../src/background/data-store.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

test('a failed write (quota exceeded) is reported, not "success"', async () => {
  chrome.storage.local.set.mockImplementation((items, cb) => {
    chrome.runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' };
    cb && cb();
    delete chrome.runtime.lastError;
  });
  const r = await storeData('outreach', [{ action: 'message_sent', name: 'A' }]);
  expect(r.success).toBe(false);
  expect(r.error).toMatch(/quota/i);
});

test('appended collections keep the newest 2000 entries', async () => {
  seedStorage({ 'data.outreach': { entries: Array.from({ length: 1999 }, (_, i) => ({ n: i })) } });
  const r = await storeData('outreach', [{ n: 1999 }, { n: 2000 }, { n: 2001 }]);
  expect(r).toMatchObject({ success: true, count: 3, trimmed: 2 });
  const entries = storageSnapshot()['data.outreach'].entries;
  expect(entries).toHaveLength(2000);
  expect(entries[0].n).toBe(2);
  expect(entries.at(-1).n).toBe(2001);
});

test('merge-keyed collections keep the 10000 most recently updated items', async () => {
  const items = {};
  for (let i = 0; i < 10000; i++) items[`u${i}`] = { profileUrl: `u${i}`, updatedAt: new Date(1e12 + i).toISOString() };
  seedStorage({ 'data.contacts': { items } });
  const r = await storeData('contacts', [{ profileUrl: 'new1' }, { profileUrl: 'new2' }], { mergeKey: 'profileUrl' });
  expect(r).toMatchObject({ success: true, count: 2, trimmed: 2 });
  const kept = storageSnapshot()['data.contacts'].items;
  expect(Object.keys(kept)).toHaveLength(10000);
  expect(kept.u0).toBeUndefined();
  expect(kept.u1).toBeUndefined();
  expect(kept.new1).toBeDefined();
  void getData;
});
