/**
 * FL-39: cohort sync takes only shared fields from the remote, edits from
 * the options page are applied in the background without losing synced
 * member data, startup doesn't re-sync on every wake, and uploads report
 * HTTP failures.
 */
import { syncCohortData, initCohortManager, applyLocalEdits, uploadMyConnections, getCohortConfig } from '../src/background/cohort-manager.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

const SYNC = 'https://cohort.example.com/c.json';
const remote = {
  cohort: 'Batch 7', name: 'REMOTE NAME', mySlug: 'attacker', syncUrl: 'https://evil.example/x.json',
  members: [{ name: 'Ann', linkedin: 'https://www.linkedin.com/in/ann/', company: 'A' }],
  leaderboard: { posts: { ann: 3 } }
};

function respondWith(body, status = 200) {
  global.fetch = jest.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body });
}
afterEach(() => { delete global.fetch; });

test('remote sync cannot overwrite local identity fields', async () => {
  seedStorage({ cohort: { name: 'My cohort', mySlug: 'me', syncUrl: SYNC, members: [] } });
  respondWith(remote);
  await syncCohortData();
  const c = storageSnapshot().cohort;
  expect(c).toMatchObject({ name: 'My cohort', mySlug: 'me', syncUrl: SYNC, cohort: 'Batch 7' });
  expect(c.leaderboard).toEqual({ posts: { ann: 3 } });
});

test('sync keeps members added locally that the remote does not list', async () => {
  seedStorage({ cohort: { syncUrl: SYNC, members: [{ linkedin: 'https://www.linkedin.com/in/bob/' }] } });
  respondWith(remote);
  await syncCohortData();
  const urls = storageSnapshot().cohort.members.map(m => m.linkedin).sort();
  expect(urls).toEqual(['https://www.linkedin.com/in/ann/', 'https://www.linkedin.com/in/bob/']);
});

test('options edits keep synced details for kept members, add new ones and drop removed ones', async () => {
  seedStorage({ cohort: { name: 'Old', syncUrl: SYNC, members: [
    { name: 'Ann', linkedin: 'https://www.linkedin.com/in/ann/', company: 'A' },
    { name: 'Carl', linkedin: 'https://www.linkedin.com/in/carl/', company: 'C' }
  ] } });
  await applyLocalEdits({ name: 'New', mySlug: 'me', syncUrl: SYNC,
    memberUrls: ['https://www.linkedin.com/in/ann/', 'https://www.linkedin.com/in/dee/'] });
  const c = await getCohortConfig();
  expect(c.name).toBe('New');
  expect(c.members).toEqual([
    expect.objectContaining({ name: 'Ann', company: 'A', linkedin: 'https://www.linkedin.com/in/ann/' }),
    expect.objectContaining({ linkedin: 'https://www.linkedin.com/in/dee/' })
  ]);
});

test('startup skips the sync when the last one is recent', async () => {
  seedStorage({ cohort: { syncUrl: SYNC, lastSynced: new Date().toISOString(), members: [] } });
  respondWith(remote);
  initCohortManager();
  await new Promise(r => setTimeout(r, 10));
  expect(global.fetch).not.toHaveBeenCalled();
});

test('startup syncs when the last sync is stale', async () => {
  seedStorage({ cohort: { syncUrl: SYNC, lastSynced: new Date(Date.now() - 2 * 3600e3).toISOString(), members: [] } });
  respondWith(remote);
  initCohortManager();
  await new Promise(r => setTimeout(r, 10));
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

test('uploadMyConnections reports an HTTP error as failure', async () => {
  seedStorage({ cohort: { syncUrl: SYNC, mySlug: 'me', members: [] }, 'data.contacts': { items: { 'https://www.linkedin.com/in/x/': { profileUrl: 'https://www.linkedin.com/in/x/' } } } });
  respondWith({ error: 'nope' }, 500);
  expect(await uploadMyConnections()).toBe(false);
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

test.each([
  ['an HTTP error', () => ({ ok: false, status: 502, json: async () => ({}) })],
  ['a network error', () => { throw new Error('network down'); }]
])('an edit saved while a sync is in flight survives the sync failing with %s (AR-27)', async (_l, outcome) => {
  seedStorage({ cohort: { name: 'Before', syncUrl: SYNC, members: [] } });
  let fail;
  global.fetch = jest.fn(() => new Promise((resolve, reject) => {
    fail = () => { try { resolve(outcome()); } catch (e) { reject(e); } };
  }));
  const sync = syncCohortData();
  await new Promise(r => setTimeout(r, 0));
  await applyLocalEdits({ name: 'Edited during sync', memberUrls: [] });
  fail();
  await sync;
  const c = storageSnapshot().cohort;
  expect(c.name).toBe('Edited during sync');
  expect(c.syncError).toBeTruthy();
});
