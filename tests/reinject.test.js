/**
 * SU-02 (background): after a reload, the new content script goes into open
 * LinkedIn tabs; one tab refusing doesn't stop the others.
 */
import { reinjectContentScripts, initReinjection, markReloading } from '../src/background/reinject.js';

let session;
beforeEach(() => {
  session = {};
  chrome.scripting = { executeScript: jest.fn(async ({ target }) => { if (target.tabId === 2) throw new Error('Cannot access a discarded tab'); }) };
  chrome.storage.session = {
    get: jest.fn(async (k) => ({ [k]: session[k] })),
    set: jest.fn(async (o) => Object.assign(session, o)),
    remove: jest.fn(async (k) => { delete session[k]; })
  };
  chrome.tabs.query.mockReset().mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3 }]);
  chrome.runtime.onInstalled.clearListeners();
});
afterEach(() => { delete chrome.scripting; delete chrome.storage.session; });

test('injects into every LinkedIn tab and counts the ones that refuse', async () => {
  expect(await reinjectContentScripts()).toEqual({ injected: 2, failed: 1 });
  expect(chrome.tabs.query).toHaveBeenCalledWith({ url: '*://*.linkedin.com/*' });
  expect(chrome.scripting.executeScript).toHaveBeenCalledWith({ target: { tabId: 3 }, files: ['dist/content.bundle.js'] });
});

test('an extension update triggers re-injection; an install does not', async () => {
  initReinjection();
  await new Promise(r => setTimeout(r, 0));
  chrome.runtime.onInstalled.callListeners({ reason: 'install' });
  await new Promise(r => setTimeout(r, 0));
  expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  chrome.runtime.onInstalled.callListeners({ reason: 'update' });
  await new Promise(r => setTimeout(r, 0));
  expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(3);
});

test('a reload the extension asked for re-injects on the next start, once', async () => {
  await markReloading();
  initReinjection();
  await new Promise(r => setTimeout(r, 0));
  await new Promise(r => setTimeout(r, 0));
  expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(3);
  expect(session.reinjectAfterReload).toBeUndefined();
});

describe('stale run records after a reload (review F3)', () => {
  const { seedStorage, storageSnapshot } = require('./helpers/storage-fake.js');
  const flush = () => new Promise(r => setTimeout(r, 0));

  test('a reload clears activeRuns: no dispatch can be waiting across it', async () => {
    seedStorage({ activeRuns: { 7: { playbookId: 'accept-invites', startedAt: 1 } } });
    await markReloading();
    initReinjection();
    await flush(); await flush(); await flush();
    expect(storageSnapshot().activeRuns).toEqual({});
  });

  test('an update clears them too; a plain worker start does not', async () => {
    seedStorage({ activeRuns: { 7: { playbookId: 'accept-invites', startedAt: 1 } } });
    initReinjection();
    await flush(); await flush();
    expect(storageSnapshot().activeRuns).toEqual({ 7: { playbookId: 'accept-invites', startedAt: 1 } });
    chrome.runtime.onInstalled.callListeners({ reason: 'update' });
    await flush(); await flush();
    expect(storageSnapshot().activeRuns).toEqual({});
  });
});
