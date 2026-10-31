/**
 * The 08:00 accept-invites runs of Oct 23–28 did nothing: four ran in a
 * hidden tab (Chrome throttled them to 30 minutes; nobody accepted, reported
 * "complete") and two hit a tab without FusenLink's page script ("Receiving
 * end does not exist"). Now: such a tab is reloaded and the run retried; the
 * playbook brings its tab forward (restoring a minimized window) or fails
 * saying why; a run that accepted nobody with no count on the page warns.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';
import { dispatchRun } from '../src/background/run-dispatch.js';
import { handleMessage } from '../src/background/message-router.js';
import { seedStorage } from './helpers/storage-fake.js';
import { setErrorSink } from '../src/shared/error-reporter.js';

Element.prototype.scrollIntoView = jest.fn();
jest.setTimeout(30000);

const playbook = DEFAULT_PLAYBOOKS['accept-invites'];

describe('a tab without the page script', () => {
  const tab = { id: 3, windowId: 1, url: 'https://www.linkedin.com/mynetwork/invitation-manager/received/' };
  let scriptLoaded;
  let reloads;

  beforeEach(() => {
    scriptLoaded = false;
    reloads = 0;
    seedStorage({ playbooks: { 'accept-invites': playbook } });
    chrome.tabs.query.mockReset().mockImplementation(async () => [tab]);
    chrome.tabs.get = jest.fn(async () => tab);
    chrome.tabs.onUpdated.clearListeners();
    chrome.tabs.reload = jest.fn(async (id) => {
      reloads++;
      setTimeout(() => { scriptLoaded = true; chrome.tabs.onUpdated.callListeners(id, { status: 'complete' }, tab); }, 5);
    });
    chrome.tabs.sendMessage.mockReset().mockImplementation((tabId, msg, cb) => {
      if (!scriptLoaded) {
        chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
        cb(undefined);
        delete chrome.runtime.lastError;
        return;
      }
      if (msg.type === 'runPlaybook') cb({ type: 'playbookStatus', status: 'complete', data: { processedCount: 4, skippedCount: 0 } });
    });
  });
  afterEach(() => { delete chrome.tabs.reload; });

  test('is reloaded once and the run goes ahead', async () => {
    const r = await dispatchRun('accept-invites', { source: 'scheduler' });
    expect(reloads).toBe(1);
    expect(r).toMatchObject({ status: 'complete', data: { processedCount: 4 } });
  });

  test('a tab that still has no script after the reload fails, without a reload loop', async () => {
    chrome.tabs.reload.mockImplementation(async (id) => {
      reloads++;
      setTimeout(() => chrome.tabs.onUpdated.callListeners(id, { status: 'complete' }, tab), 5);
    });
    const r = await dispatchRun('accept-invites', { source: 'scheduler' });
    expect(reloads).toBe(1);
    expect(r.error).toMatch(/Receiving end does not exist/);
  });
});

describe('the playbook in a hidden tab', () => {
  let sent;
  let reports;
  beforeEach(() => {
    sent = [];
    reports = [];
    setErrorSink({ source: 'content', send: e => reports.push(e) });
    chrome.runtime.sendMessage.mockImplementation((msg, cb) => { sent.push(msg); cb && cb({ success: true }); });
    document.body.innerHTML = '<main></main>';
  });
  afterEach(() => {
    chrome.runtime.sendMessage.mockReset();
    delete document.visibilityState;
  });
  const run = () => new PlaybookEngine(
    { ...playbook, settings: { ...playbook.settings, delayMs: 1, scrollRetries: 1, securityCheckEnabled: false } },
    registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.invitations'), { delayMs: 1 }
  ).run();

  test('asks to be brought forward; if that fails the run fails and says why', async () => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    const result = await run();
    expect(sent.some(m => m.action === 'focusTab')).toBe(true);
    expect(result.error).toMatch(/could not be brought to the front/);
    expect(result.errorCode).toBe('not_visible'); // the scheduler retries when the user is back
    expect(result.quiet).toBe(true);
    expect(reports).toEqual([]); // not an error: nothing in `fusenlink errors`
    expect(result.processedCount).toBe(0);
  });

  test('visible, nothing accepted and no pending count: a warning is reported', async () => {
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(reports).toEqual([expect.objectContaining({ level: 'warn', message: expect.stringMatching(/accepted nobody and found no pending count/), context: expect.objectContaining({ action: 'report', playbookId: 'accept-invites' }) })]);
  });

  test('visible with a count of 0: no warning', async () => {
    document.body.innerHTML = '<main><div role="button">Focused (0)</div></main>';
    await run();
    expect(reports).toEqual([]);
  });
});

test('FOCUS_TAB restores a minimized window', async () => {
  chrome.tabs.update = jest.fn((id, props, cb) => cb && cb());
  chrome.windows.get = jest.fn((id, cb) => cb({ id, state: 'minimized' }));
  chrome.windows.update = jest.fn((id, props, cb) => cb && cb());
  const sender = { tab: { id: 9, windowId: 4, url: 'https://www.linkedin.com/feed/' }, url: 'https://www.linkedin.com/feed/' };
  const r = await new Promise(res => handleMessage({ action: 'focusTab' }, sender, res));
  expect(r).toEqual({ success: true });
  expect(chrome.tabs.update).toHaveBeenCalledWith(9, { active: true }, expect.any(Function));
  expect(chrome.windows.update).toHaveBeenCalledWith(4, { focused: true, state: 'normal' }, expect.any(Function));
});
