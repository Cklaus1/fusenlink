/**
 * Scheduled runs and a locked screen. The 08:00 accept-invites runs of
 * Oct 29–30 failed because Windows doesn't draw Chrome while the screen is
 * locked. Now a run due while locked isn't started (no daily-limit claim, no
 * notification) but marked pending, as is a run that couldn't bring its tab
 * to the front; either runs when chrome.idle reports the user active again.
 * Notifications only for runs that processed something or failed.
 */
jest.mock('../src/background/run-dispatch.js', () => ({ dispatchRun: jest.fn() }));

import { initScheduler, setSchedule, getSchedules, handleRunResult, runPendingSchedules } from '../src/background/scheduler.js';
import { dispatchRun } from '../src/background/run-dispatch.js';
import * as Data from '../src/background/data-store.js';
import { seedStorage } from './helpers/storage-fake.js';

let log;
let idleState;
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0)); };
const fire = async () => { chrome.alarms.onAlarm.callListeners({ name: 'playbook:accept-invites' }); await settle(); };

beforeEach(async () => {
  idleState = 'active';
  chrome.idle.queryState.mockImplementation((secs, cb) => cb(idleState));
  chrome.idle.onStateChanged.clearListeners();
  chrome.alarms.onAlarm.clearListeners();
  chrome.notifications.create.mockReset().mockImplementation(() => {});
  dispatchRun.mockReset().mockResolvedValue({ status: 'complete', data: { processedCount: 0, skippedCount: 0 } });
  log = jest.spyOn(Data, 'logActivity').mockResolvedValue(undefined);
  await setSchedule('accept-invites', { enabled: true, intervalMinutes: 120 });
  initScheduler();
  await settle();
  dispatchRun.mockClear();
  log.mockClear();
});
afterEach(() => log.mockRestore());

test('screen locked: no run, marked pending, logged as deferred, no notification', async () => {
  idleState = 'locked';
  await fire();
  expect(dispatchRun).not.toHaveBeenCalled();
  expect((await getSchedules())['accept-invites']).toMatchObject({ pendingSince: expect.any(String), pendingReason: 'locked' });
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ action: 'scheduled_run', outcome: 'deferred' }));
  expect(chrome.notifications.create).not.toHaveBeenCalled();
});

test('no input for 15 minutes counts as away: deferred, not run', async () => {
  idleState = 'idle';
  await fire();
  expect(dispatchRun).not.toHaveBeenCalled();
  expect(chrome.idle.queryState).toHaveBeenCalledWith(15 * 60, expect.any(Function));
  expect((await getSchedules())['accept-invites']).toMatchObject({ pendingReason: 'idle' });
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'deferred', details: { reason: 'no input for 15 minutes' } }));
});

test('back at the computer: the pending run starts, once', async () => {
  idleState = 'locked';
  await fire();
  idleState = 'active';
  chrome.idle.onStateChanged.callListeners('active');
  await settle();
  expect(dispatchRun).toHaveBeenCalledTimes(1);
  expect(dispatchRun).toHaveBeenCalledWith('accept-invites', expect.objectContaining({ source: 'scheduler' }));
  expect((await getSchedules())['accept-invites'].pendingSince).toBeUndefined();
  chrome.idle.onStateChanged.callListeners('active');
  await settle();
  expect(dispatchRun).toHaveBeenCalledTimes(1);
});

test('a run whose tab could not be brought forward is pending too, without a notification', async () => {
  dispatchRun.mockResolvedValue({ error: 'The LinkedIn tab could not be brought to the front…', errorCode: 'not_visible', processedCount: 0 });
  await fire();
  await settle();
  expect((await getSchedules())['accept-invites']).toMatchObject({ pendingReason: 'not_visible' });
  expect(chrome.notifications.create).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ action: 'scheduled_run', outcome: 'deferred' }));
  chrome.idle.onStateChanged.callListeners('active');
  await settle();
  expect(dispatchRun).toHaveBeenCalledTimes(2);
});

test('the next scheduled run takes over a pending one', async () => {
  idleState = 'locked';
  await fire();
  idleState = 'active';
  await fire();
  expect(dispatchRun).toHaveBeenCalledTimes(1);
  expect((await getSchedules())['accept-invites'].pendingSince).toBeUndefined();
});

test('a pending run older than 12 hours is dropped', async () => {
  idleState = 'locked';
  await fire();
  const schedules = await getSchedules();
  schedules['accept-invites'].pendingSince = new Date(Date.now() - 13 * 3600e3).toISOString();
  await new Promise(r => chrome.storage.local.set({ schedules }, r));
  await runPendingSchedules();
  expect(dispatchRun).not.toHaveBeenCalled();
  expect((await getSchedules())['accept-invites'].pendingSince).toBeUndefined();
});

test('notifications: only when something was processed, or on a real error', () => {
  handleRunResult('accept-invites', { status: 'complete', data: { processedCount: 0 } });
  expect(chrome.notifications.create).not.toHaveBeenCalled();
  handleRunResult('accept-invites', { status: 'complete', data: { processedCount: 3 } });
  expect(chrome.notifications.create).toHaveBeenCalledTimes(1);
  handleRunResult('accept-invites', { error: 'boom' });
  expect(chrome.notifications.create).toHaveBeenCalledTimes(2);
});

test('a scheduled prepare-replies says how many replies are ready, not "N processed"', async () => {
  seedStorage({ 'data.replyQueue': { items: { A: { name: 'A', status: 'pending' }, B: { name: 'B', status: 'pending' }, C: { name: 'C', status: 'sent' } } } });
  handleRunResult('prepare-replies', { status: 'complete', data: { processedCount: 2 } });
  await settle();
  expect(chrome.notifications.create).toHaveBeenCalledTimes(1);
  expect(chrome.notifications.create.mock.calls[0][1].message).toMatch(/^2 replies ready to review/);
});

test('a prepare-replies that prepared nothing stays quiet', async () => {
  handleRunResult('prepare-replies', { status: 'complete', data: { processedCount: 0 } });
  await settle();
  expect(chrome.notifications.create).not.toHaveBeenCalled();
});
