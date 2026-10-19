/**
 * Tests for ensurePlaybookPage: navigating the target tab to the playbook's
 * canonical page before a run.
 */

import { ensurePlaybookPage, getTargetLinkedInTab } from '../src/background/tab-selector.js';

const INVITES_URL = 'https://www.linkedin.com/mynetwork/invitation-manager/';

let _localStore;

function installStorageMock(initial = {}) {
  _localStore = new Map(Object.entries(initial));
  chrome.storage.local.get.mockImplementation((keys, callback) => {
    const out = {};
    const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || {});
    for (const k of list) if (_localStore.has(k)) out[k] = _localStore.get(k);
    Promise.resolve().then(() => callback(out));
  });
  chrome.storage.local.set.mockImplementation((items, callback) => {
    for (const [k, v] of Object.entries(items)) _localStore.set(k, v);
    Promise.resolve().then(() => callback && callback());
  });
}

beforeEach(() => {
  installStorageMock({
    playbooks: {
      'accept-invites': {
        id: 'accept-invites',
        urlPattern: 'linkedin\\.com/mynetwork/invitation-manager/'
      },
      'send-message': {
        id: 'send-message',
        urlPattern: 'linkedin\\.com/in/'
      }
    }
  });
  chrome.tabs.update.mockReset();
  chrome.tabs.query.mockReset();
  chrome.tabs.get.mockReset();
  chrome.tabs.onUpdated.clearListeners();
  chrome.tabs.onRemoved.clearListeners();
});

describe('ensurePlaybookPage', () => {
  test('leaves a tab already on the right page alone', async () => {
    const tab = { id: 1, url: INVITES_URL + '?filter=all' };
    const result = await ensurePlaybookPage(tab, 'accept-invites');
    expect(result).toEqual({ tab, navigated: false });
    expect(chrome.tabs.update).not.toHaveBeenCalled();
  });

  test('does not navigate playbooks with no canonical URL', async () => {
    const tab = { id: 1, url: 'https://www.linkedin.com/feed/' };
    const result = await ensurePlaybookPage(tab, 'send-message');
    expect(result.navigated).toBe(false);
    expect(chrome.tabs.update).not.toHaveBeenCalled();
  });

  test('navigates to the canonical URL and waits for that page to load', async () => {
    const tab = { id: 7, url: 'https://www.linkedin.com/feed/' };
    chrome.tabs.update.mockImplementation(async (id, props) => {
      // A stale 'complete' for the page being left must not end the wait.
      chrome.tabs.onUpdated.callListeners(id, { status: 'complete' }, { id, url: tab.url });
      setTimeout(() => {
        chrome.tabs.onUpdated.callListeners(id, { status: 'complete' }, { id, url: props.url });
      }, 50);
      return { id, url: tab.url };
    });
    chrome.tabs.get.mockImplementation(async (id) => ({ id, url: INVITES_URL }));

    const start = Date.now();
    const result = await ensurePlaybookPage(tab, 'accept-invites');

    expect(chrome.tabs.update).toHaveBeenCalledWith(7, { url: INVITES_URL });
    expect(result).toEqual({ tab: { id: 7, url: INVITES_URL }, navigated: true });
    // Waited for the new page's load, then the settle delay.
    expect(Date.now() - start).toBeGreaterThanOrEqual(1000);
  });
});

describe('getTargetLinkedInTab', () => {
  const feedTab = { id: 1, url: 'https://www.linkedin.com/feed/' };
  const invitesTab = { id: 2, url: INVITES_URL };

  function mockTabs(active, all) {
    chrome.tabs.query.mockImplementation(async (q) => (q.active ? (active ? [active] : []) : all));
  }

  test('prefers a background tab already on the playbook page over the active tab', async () => {
    mockTabs(feedTab, [feedTab, invitesTab]);
    expect((await getTargetLinkedInTab('accept-invites')).id).toBe(2);
  });

  test('uses the active LinkedIn tab when no tab matches (it will be navigated)', async () => {
    mockTabs(feedTab, [feedTab]);
    expect((await getTargetLinkedInTab('accept-invites')).id).toBe(1);
  });

  test('without a playbook id, returns the active LinkedIn tab', async () => {
    mockTabs(feedTab, [invitesTab, feedTab]);
    expect((await getTargetLinkedInTab()).id).toBe(1);
  });
});
