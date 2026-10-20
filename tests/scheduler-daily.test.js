/**
 * Daily schedules at a local time of day ({at: 'HH:MM'}), e.g. accept
 * invitations every morning at 08:00.
 */
import { setSchedule, initScheduler, nextDailyAt } from '../src/background/scheduler.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

describe('daily at a time of day', () => {
  const alarm = (name) => new Promise(r => chrome.alarms.get(name, r));

  test('next occurrence is later today, or tomorrow once passed', () => {
    const at7 = new Date(2026, 9, 20, 7, 0).getTime();
    const at9 = new Date(2026, 9, 20, 9, 0).getTime();
    expect(nextDailyAt('08:00', at7)).toBe(new Date(2026, 9, 20, 8, 0).getTime());
    expect(nextDailyAt('08:00', at9)).toBe(new Date(2026, 9, 21, 8, 0).getTime());
  });

  test('setSchedule with `at` arms a one-shot alarm for the next 08:00', async () => {
    await setSchedule('accept-invites', { enabled: true, at: '08:00' });
    const a = await alarm('playbook:accept-invites');
    expect(new Date(a.scheduledTime).getHours()).toBe(8);
    expect(a.periodInMinutes).toBeUndefined();
    expect(storageSnapshot().schedules['accept-invites']).toMatchObject({ enabled: true, at: '08:00' });
  });

  test('a bad time is rejected', async () => {
    await expect(setSchedule('accept-invites', { enabled: true, at: '25:00' })).rejects.toThrow(/HH:MM/);
  });

  test('when it fires, it runs and re-arms for the next day', async () => {
    seedStorage({ schedules: { 'accept-invites': { enabled: true, at: '08:00' } } });
    initScheduler();
    chrome.tabs.query.mockResolvedValue([]);
    chrome.tabs.create.mockImplementation(async () => { throw new Error('no browser in tests'); });
    chrome.alarms.onAlarm.callListeners({ name: 'playbook:accept-invites' });
    await new Promise(r => setTimeout(r, 20));
    const a = await alarm('playbook:accept-invites');
    expect(a).toBeDefined();
    expect(a.scheduledTime).toBeGreaterThan(Date.now());
    expect(new Date(a.scheduledTime).getHours()).toBe(8);
  });

  test('a worker restart keeps the armed alarm (does not push it back)', async () => {
    seedStorage({ schedules: { 'accept-invites': { enabled: true, at: '08:00' } } });
    chrome.alarms.create('playbook:accept-invites', { when: Date.now() + 1000 });
    initScheduler();
    await new Promise(r => setTimeout(r, 10));
    expect((await alarm('playbook:accept-invites')).scheduledTime).toBeLessThan(Date.now() + 5000);
  });
});

describe('missed morning runs (Chrome closed at 08:00)', () => {
  const { detectAndCatchUpMissedRuns } = require('../src/background/scheduler.js');
  const at = (h, m, dayOffset = 0) => { const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d.toISOString(); };

  beforeEach(() => {
    jest.useFakeTimers();
    const nineThirty = new Date(); nineThirty.setHours(9, 30, 0, 0);
    jest.setSystemTime(nineThirty);
    chrome.tabs.query.mockResolvedValue([]);
    chrome.tabs.create.mockImplementation(async () => { throw new Error('no browser in tests'); });
  });
  afterEach(() => jest.useRealTimers());

  test('today\'s 08:00 was missed: it runs now', async () => {
    seedStorage({ schedules: { 'accept-invites': { enabled: true, at: '08:00', updatedAt: at(10, 0, -3), lastRun: at(8, 1, -1), lastAttempt: at(8, 0, -1) } } });
    await detectAndCatchUpMissedRuns();
    await jest.advanceTimersByTimeAsync(10);
    expect(new Date(storageSnapshot().schedules['accept-invites'].lastAttempt).getDate()).toBe(new Date().getDate());
  });

  test('already ran today: nothing to catch up', async () => {
    seedStorage({ schedules: { 'accept-invites': { enabled: true, at: '08:00', updatedAt: at(10, 0, -3), lastAttempt: at(8, 0) } } });
    await detectAndCatchUpMissedRuns();
    expect(storageSnapshot().schedules['accept-invites'].lastAttempt).toBe(at(8, 0));
  });

  test('a schedule created after today\'s 08:00 waits for tomorrow', async () => {
    seedStorage({ schedules: { 'accept-invites': { enabled: true, at: '08:00', updatedAt: at(9, 0) } } });
    await detectAndCatchUpMissedRuns();
    expect(storageSnapshot().schedules['accept-invites'].lastAttempt).toBeUndefined();
  });
});
