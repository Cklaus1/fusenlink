/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://www.linkedin.com/mynetwork/invitation-manager/"}
 */

/**
 * SU-02 (page side): a second copy of the content script in the same page
 * does not start; an orphaned copy (extension reloaded under it) removes
 * its own buttons and stops watching; buttons left by another copy are
 * replaced, not kept.
 */
Element.prototype.scrollIntoView = jest.fn();

async function loadContentScript({ expectButtons = true } = {}) {
  // require, not import(): import() resolves after isolateModules returns
  // and would hand back the cached copy instead of loading a new one.
  jest.isolateModules(() => { require('../src/content/index.js'); });
  // Injection waits on storage reads; give it the time it needs.
  for (let i = 0; i < 50 && expectButtons && !document.querySelector('[data-playbook-injected]:not([data-fl-instance="oldcopy1"])'); i++) {
    await jest.advanceTimersByTimeAsync(20);
  }
}

const ownButtons = () => document.querySelectorAll('[data-playbook-injected]');

beforeEach(() => {
  jest.useFakeTimers();
  delete globalThis.__fusenlinkContent;
  chrome.runtime.id = 'testextensionid';
  chrome.runtime.onMessage.clearListeners();
  chrome.storage.onChanged.clearListeners();
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'getSettings') cb && cb({});
    else cb && cb(null);
  });
  document.body.innerHTML = '<main></main>';
});
afterEach(() => { jest.useRealTimers(); delete chrome.runtime.id; });

test('the first copy starts and injects its buttons', async () => {
  await loadContentScript();
  expect(chrome.runtime.onMessage.hasListeners()).toBe(true);
  expect(ownButtons().length).toBeGreaterThan(0);
});

test('a second copy in the same page registers nothing', async () => {
  await loadContentScript();
  chrome.runtime.onMessage.clearListeners();
  await loadContentScript({ expectButtons: false });
  await jest.advanceTimersByTimeAsync(3000); // past every async init step
  expect(chrome.runtime.onMessage.hasListeners()).toBe(false);
});

test('an orphaned copy removes its buttons and stops watching', async () => {
  await loadContentScript();
  expect(ownButtons().length).toBeGreaterThan(0);
  delete chrome.runtime.id; // the extension reloaded
  await jest.advanceTimersByTimeAsync(5000);
  expect(ownButtons().length).toBe(0);
});

test('buttons left by another copy are replaced by this copy\'s', async () => {
  const stale = document.createElement('div');
  stale.className = 'li-bulk-action-buttons';
  stale.setAttribute('data-playbook-injected', 'true');
  stale.setAttribute('data-playbook-id', 'accept-invites');
  stale.setAttribute('data-fl-instance', 'oldcopy1');
  document.body.appendChild(stale);
  await loadContentScript();
  expect(document.querySelector('[data-fl-instance="oldcopy1"]')).toBeNull();
  expect(ownButtons().length).toBeGreaterThan(0);
});

test('a run left going by an orphaned copy counts as running for the new copy (review F2)', async () => {
  // The orphan's overlay, still mid-run (shared DOM, another copy's module).
  const orphanOverlay = document.createElement('div');
  orphanOverlay.id = 'li-bulk-overlay';
  orphanOverlay.setAttribute('data-fl-owner', 'orphancopy');
  orphanOverlay.setAttribute('data-fl-state', 'running');
  document.body.appendChild(orphanOverlay);
  await loadContentScript();
  const status = await new Promise(r => chrome.runtime.onMessage.callListeners({ type: 'getPlaybookStatus' }, {}, r));
  expect(status.status).toBe('running');
  const run = await new Promise(r => chrome.runtime.onMessage.callListeners({ type: 'runPlaybook', playbookId: 'accept-invites' }, {}, r));
  expect(run.data?.error ?? run.error).toBe('already_running');
});
