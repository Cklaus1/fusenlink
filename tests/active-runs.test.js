/**
 * FL-23: Stop/Status reach the tab that is actually running, and a
 * scheduled run's result is recorded even if the service worker restarted
 * while it ran.
 */
import { handleMessage } from '../src/background/message-router.js';
import { dispatchRun } from '../src/background/run-dispatch.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';
import * as Data from '../src/background/data-store.js';

const call = (message, sender = null) => new Promise(r => handleMessage(message, sender, r));
const feedTab = { id: 1, url: 'https://www.linkedin.com/feed/' };
const runTab = { id: 2, url: 'https://www.linkedin.com/mynetwork/invitation-manager/' };

beforeEach(() => {
  chrome.runtime.getURL.mockImplementation((p = '') => 'chrome-extension://id/' + p);
  chrome.tabs.query.mockReset().mockImplementation(async (q) => (q.active ? [feedTab] : [feedTab, runTab]));
  chrome.tabs.sendMessage.mockReset();
  chrome.notifications.create.mockReset().mockImplementation(() => {});
  seedStorage({ playbooks: { 'accept-invites': { id: 'accept-invites', urlPattern: 'linkedin\\.com/mynetwork/invitation-manager/' } } });
});

test('dispatch records the active run; Stop goes to that tab, not the active one', async () => {
  let finish;
  chrome.tabs.sendMessage.mockImplementation((tabId, msg, cb) => {
    if (msg.type === 'getPlaybookStatus') return cb({ status: 'idle' });
    if (msg.type === 'runPlaybook') { finish = () => cb({ status: 'complete', data: { processedCount: 1 } }); return; }
    if (msg.type === 'stopPlaybook') return cb({ status: 'stopped', tabId });
  });
  const run = dispatchRun('accept-invites');
  await new Promise(r => setTimeout(r, 10));
  expect(storageSnapshot().activeRuns).toMatchObject({ 2: { playbookId: 'accept-invites' } });

  const stop = await call({ action: 'stopPlaybook' });
  expect(stop).toMatchObject({ status: 'stopped', tabId: 2 });

  finish();
  await run;
  expect(storageSnapshot().activeRuns || {}).toEqual({});
});

test('RUN_COMPLETE after a service-worker restart still records a scheduled run', async () => {
  const log = jest.spyOn(Data, 'logActivity').mockResolvedValue(undefined);
  seedStorage({ activeRuns: { 2: { playbookId: 'accept-invites', source: 'scheduler', startedAt: Date.now() } },
    schedules: { 'accept-invites': { enabled: true, intervalMinutes: 60 } } });
  const r = await call({ action: 'runComplete', playbookId: 'accept-invites', result: { processedCount: 4 } },
    { tab: { id: 2 }, url: runTab.url });
  expect(r.success).toBe(true);
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ action: 'scheduled_run', outcome: 'complete', processedCount: 4 }));
  expect(storageSnapshot().activeRuns).toEqual({});
  log.mockRestore();
});

test('closing a tab drops its active-run entry, so Stop/Status stop targeting it', async () => {
  const { initRunTracking } = await import('../src/background/run-dispatch.js');
  seedStorage({ activeRuns: { 5: { playbookId: 'accept-invites', startedAt: 1 }, 6: { playbookId: 'x', startedAt: 2 } } });
  chrome.tabs.onRemoved.clearListeners();
  initRunTracking();
  chrome.tabs.onRemoved.callListeners(5, {});
  await new Promise(r => setTimeout(r, 10));
  expect(Object.keys(storageSnapshot().activeRuns)).toEqual(['6']);
});

test('a run the content script refuses comes back with a top-level error (AR-15)', async () => {
  chrome.tabs.sendMessage.mockImplementation((tabId, msg, cb) => {
    if (msg.type === 'getPlaybookStatus') return cb({ status: 'idle' });
    if (msg.type === 'runPlaybook') return cb({ type: 'playbookStatus', status: 'error', data: { error: 'daily_limit', used: 5, limit: 5 } });
  });
  expect(await dispatchRun('accept-invites')).toEqual({ error: 'daily_limit', used: 5, limit: 5 });
});

test('a completed run keeps its shape', async () => {
  chrome.tabs.sendMessage.mockImplementation((tabId, msg, cb) => {
    if (msg.type === 'getPlaybookStatus') return cb({ status: 'idle' });
    if (msg.type === 'runPlaybook') return cb({ type: 'playbookStatus', status: 'complete', data: { processedCount: 3 } });
  });
  expect(await dispatchRun('accept-invites')).toEqual({ type: 'playbookStatus', status: 'complete', data: { processedCount: 3 } });
});

test('a refused duplicate request does not end the live run\'s record (AR-34)', async () => {
  seedStorage({ activeRuns: { 7: { playbookId: 'accept-invites', source: 'request', startedAt: Date.now() } } });
  await call({ action: 'runComplete', playbookId: 'accept-invites', result: { error: 'already_running' } }, { tab: { id: 7 }, url: 'https://www.linkedin.com/feed/' });
  expect(storageSnapshot().activeRuns).toMatchObject({ 7: { playbookId: 'accept-invites' } });
  await call({ action: 'runComplete', playbookId: 'accept-invites', result: { processedCount: 3 } }, { tab: { id: 7 }, url: 'https://www.linkedin.com/feed/' });
  expect(storageSnapshot().activeRuns).toEqual({});
});

describe('a record whose run is over does not count as running (stale record, Nov 17)', () => {
  const OLD = Date.now() - 5 * 24 * 3600 * 1000;
  afterEach(() => { delete chrome.tabs.get; });
  const tabsGet = (exists) => { chrome.tabs.get = jest.fn((id, cb) => cb(exists(id) ? { id } : undefined)); };

  test('an old record on an idle page or a closed tab is dropped; upgrade and status are no longer blocked', async () => {
    seedStorage({ activeRuns: { 7: { playbookId: 'accept-invites', startedAt: OLD }, 8: { playbookId: 'pull-unread', startedAt: OLD } } });
    tabsGet(id => id === 7);
    chrome.tabs.sendMessage.mockImplementation((tabId, msg, cb) => cb({ status: 'idle' }));
    expect(await call({ action: 'getActiveRuns' })).toEqual({ runs: {} });
    expect(storageSnapshot().activeRuns).toEqual({});
  });

  test('an old record whose page has no FusenLink script is dropped', async () => {
    seedStorage({ activeRuns: { 7: { playbookId: 'accept-invites', startedAt: OLD } } });
    tabsGet(() => true);
    chrome.tabs.sendMessage.mockImplementation((tabId, msg, cb) => {
      chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
      cb(undefined);
      delete chrome.runtime.lastError;
    });
    expect((await call({ action: 'getActiveRuns' })).runs).toEqual({});
  });

  test('a long run that is still going is kept', async () => {
    seedStorage({ activeRuns: { 7: { playbookId: 'accept-invites', startedAt: OLD } } });
    tabsGet(() => true);
    chrome.tabs.sendMessage.mockImplementation((tabId, msg, cb) => cb({ status: 'running' }));
    expect((await call({ action: 'getActiveRuns' })).runs).toMatchObject({ 7: { playbookId: 'accept-invites' } });
  });

  test('a run that just started is kept without asking the page', async () => {
    seedStorage({ activeRuns: { 7: { playbookId: 'accept-invites', startedAt: Date.now() } } });
    tabsGet(() => false);
    expect((await call({ action: 'getActiveRuns' })).runs).toMatchObject({ 7: {} });
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  });
});
