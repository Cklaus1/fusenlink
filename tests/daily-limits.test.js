/**
 * FL-08: daily run limits (src/background/daily-limits.js).
 */
import { claimRun, getTodayRuns, localDay } from '../src/background/daily-limits.js';
import { seedStorage } from './helpers/storage-fake.js';

const NOON = new Date(2026, 9, 19, 12, 0, 0).getTime();
const NEXT_DAY = new Date(2026, 9, 20, 0, 5, 0).getTime();

test('allows runs up to the limit, then refuses', async () => {
  seedStorage({ dailyLimits: { 'accept-invites': 2 } });
  expect(await claimRun('accept-invites', NOON)).toEqual({ allowed: true, used: 1, limit: 2 });
  expect(await claimRun('accept-invites', NOON)).toEqual({ allowed: true, used: 2, limit: 2 });
  expect(await claimRun('accept-invites', NOON)).toEqual({ allowed: false, used: 2, limit: 2 });
  expect(await getTodayRuns(NOON)).toEqual({ 'accept-invites': 2 });
});

test('counts reset on a new local day', async () => {
  seedStorage({ dailyLimits: { 'accept-invites': 1 } });
  await claimRun('accept-invites', NOON);
  expect((await claimRun('accept-invites', NOON)).allowed).toBe(false);
  expect(await claimRun('accept-invites', NEXT_DAY)).toEqual({ allowed: true, used: 1, limit: 1 });
  expect(localDay(NEXT_DAY)).toBe('2026-10-20');
});

test('no limit (missing or 0) means unlimited, but runs are still counted', async () => {
  seedStorage({ dailyLimits: { 'deny-invites': 0 } });
  for (let i = 0; i < 3; i++) expect((await claimRun('message-person', NOON)).allowed).toBe(true);
  expect((await claimRun('deny-invites', NOON)).limit).toBeNull();
  expect((await getTodayRuns(NOON))['message-person']).toBe(3);
});

test('concurrent claims cannot exceed the limit', async () => {
  seedStorage({ dailyLimits: { 'bulk-connect': 3 } });
  const results = await Promise.all(Array.from({ length: 10 }, () => claimRun('bulk-connect', NOON)));
  expect(results.filter(r => r.allowed)).toHaveLength(3);
});

test('defaults apply when the user never set limits', async () => {
  expect((await claimRun('accept-invites', NOON)).limit).toBe(5);
});

describe('saving some limits keeps the others (AR-07)', () => {
  const setLimits = async (limits) => {
    const { handleMessage } = await import('../src/background/message-router.js');
    return new Promise(r => handleMessage({ action: 'setDailyLimits', limits }, null, r));
  };

  test('the options form (6 keys) does not make other playbooks unlimited', async () => {
    await setLimits({ 'accept-invites': 5, 'deny-invites': 5, 'bulk-connect': 3, 'extract-contacts': 10, 'inbox-analysis': 10, 'draft-reply': 30 });
    let last;
    for (let i = 0; i < 26; i++) last = await claimRun('send-message', NOON);
    expect(last).toEqual({ allowed: false, used: 25, limit: 25 });
  });

  test('a later save merges over an earlier one; 0 still means unlimited', async () => {
    await setLimits({ 'accept-invites': 50 });
    await setLimits({ 'deny-invites': 0 });
    expect((await claimRun('accept-invites', NOON)).limit).toBe(50);
    expect((await claimRun('deny-invites', NOON)).limit).toBeNull();
  });

  test('getLimits reports defaults for keys never saved', async () => {
    const { getLimits } = await import('../src/background/daily-limits.js');
    seedStorage({ dailyLimits: { 'accept-invites': 50 } });
    const limits = await getLimits();
    expect(limits['accept-invites']).toBe(50);
    expect(limits['send-message']).toBe(25);
  });
});
