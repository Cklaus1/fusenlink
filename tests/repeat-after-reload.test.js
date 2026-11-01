/**
 * accept-invites keeps going after a reload. LinkedIn's invitation manager
 * shows about 10 invitations per page load and loads no more once those are
 * answered (2026-10-21: 149 pending, 10 on the page). The playbook reports
 * the pending count ("Focused (149)") and asks for another pass; the
 * background reloads the tab and runs it again, without another daily-limit
 * claim, until a pass accepts nobody, the count reaches 0, or maxPasses.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';
import { validatePlaybook } from '../src/shared/playbook-validator.js';
import { MAX_RELOAD_PASSES } from '../src/shared/constants.js';
import { dispatchRun } from '../src/background/run-dispatch.js';
import { handleMessage } from '../src/background/message-router.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

Element.prototype.scrollIntoView = jest.fn();
jest.setTimeout(30000);

const playbook = DEFAULT_PLAYBOOKS['accept-invites'];

describe.each(['accept-invites', 'deny-invites'])('%s (page side)', (id) => {
  const playbook = DEFAULT_PLAYBOOKS[id];
  function renderPage(pending, cards) {
    document.body.innerHTML = `<main>
      <div role="button" class="x1">Focused (${pending})</div><div role="button">Verified (3)</div>
      ${Array.from({ length: cards }, (_, i) => `<div data-view-name="pending-invitation">
        <button data-view-name="invitation-action">Ignore</button>
        <button data-view-name="invitation-action" id="a${i}">Accept</button></div>`).join('')}</main>`;
    // Accept or Ignore: either answers the invitation.
    document.querySelectorAll('button[data-view-name="invitation-action"]').forEach(b => b.addEventListener('click', () => b.closest('[data-view-name="pending-invitation"]').remove()));
  }
  const run = () => new PlaybookEngine(
    { ...playbook, settings: { ...playbook.settings, delayMs: 1, scrollRetries: 1, securityCheckEnabled: false } },
    registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.invitations'), { delayMs: 1 }
  ).run();

  test('ships valid', () => {
    expect(validatePlaybook(playbook, { registries: DEFAULT_SELECTOR_REGISTRIES }).errors).toEqual([]);
  });

  test('answered some and more are pending: reports the count and asks to repeat', async () => {
    renderPage('1,149', 2);
    const result = await run();
    expect(result.processedCount).toBe(2);
    expect(result.vars).toEqual({ pendingBefore: 1149, pendingAfter: 1149 });
    expect(result.repeat).toBe(true);
  });

  test('nothing left to answer on the page: no repeat, even with a count showing', async () => {
    renderPage(7, 0);
    const result = await run();
    expect(result.processedCount).toBe(0);
    expect(result.vars.pendingAfter).toBe(7);
    expect(result.repeat).toBeUndefined();
  });

  test('a pending count of 0: no repeat', async () => {
    renderPage(0, 1);
    document.querySelectorAll('button[data-view-name="invitation-action"]').forEach(b => b.addEventListener('click', () => { document.querySelector('.x1').textContent = 'Focused (0)'; }));
    const result = await run();
    expect(result.processedCount).toBe(1);
    expect(result.vars.pendingAfter).toBe(0);
    expect(result.repeat).toBeUndefined();
  });

  test('no count on the page: null, and the run still works', async () => {
    renderPage(0, 1);
    document.querySelector('.x1').remove();
    const result = await run();
    expect(result.vars).toEqual({ pendingBefore: null, pendingAfter: null });
    expect(result.repeat).toBe(true); // answered one; the cap and a 0-accept pass end it
  });
});

describe('validation', () => {
  const base = { id: 'x', version: 1, name: 'x', urlPattern: 'x', steps: [{ action: 'wait', ms: 1 }] };
  test.each([
    [{ repeatAfterReload: { while: '$a >', maxPasses: 3 } }, /repeatAfterReload.while: invalid expression/],
    [{ repeatAfterReload: { while: '$a', maxPasses: MAX_RELOAD_PASSES + 1 } }, /maxPasses must be a whole number/],
    [{ repeatAfterReload: { maxPasses: 3 } }, /"repeatAfterReload" must be/],
    [{ resultVars: 'pendingAfter' }, /"resultVars" must be an array/]
  ])('%j is rejected', (extra, message) => {
    expect(validatePlaybook({ ...base, ...extra }).errors.join('\n')).toMatch(message);
  });
});

describe('the passes (background side)', () => {
  const runTab = { id: 2, url: 'https://www.linkedin.com/mynetwork/invitation-manager/received/' };
  let runMessages;
  let reloads;

  beforeEach(() => {
    runMessages = [];
    reloads = 0;
    chrome.runtime.getURL.mockImplementation((p = '') => 'chrome-extension://id/' + p);
    chrome.tabs.query.mockReset().mockImplementation(async () => [runTab]);
    chrome.tabs.get = jest.fn(async () => runTab);
    chrome.tabs.onUpdated.clearListeners();
    chrome.tabs.reload = jest.fn(async (id) => {
      reloads++;
      setTimeout(() => chrome.tabs.onUpdated.callListeners(id, { status: 'complete' }, runTab), 5);
    });
    // freshPage (a reload before the first pass) has its own tests below.
    seedStorage({ playbooks: { 'accept-invites': { ...playbook, freshPage: false, repeatAfterReload: { ...playbook.repeatAfterReload, maxPasses: 4 } } } });
  });
  afterEach(() => { delete chrome.tabs.reload; });
  // A completed run comes back as {type, status, data}; a failed one bare.
  const dispatch = async () => { const r = await dispatchRun('accept-invites'); return r?.status === 'complete' ? r.data : r; };

  /** Each pass's reply, in order; the last one repeats for any later pass. */
  function passes(...results) {
    chrome.tabs.sendMessage.mockReset().mockImplementation((tabId, msg, cb) => {
      if (msg.type === 'getPlaybookStatus') return cb({ status: 'idle' });
      if (msg.type === 'runPlaybook') {
        runMessages.push(msg);
        const r = results[Math.min(runMessages.length - 1, results.length - 1)];
        return cb({ type: 'playbookStatus', status: 'complete', data: r });
      }
      if (msg.type === 'stopPlaybook') return cb({ status: 'stopped' });
    });
  }

  test('reloads and runs again until a pass accepts nobody; counts add up', async () => {
    passes(
      { processedCount: 10, skippedCount: 0, repeat: true, vars: { pendingBefore: 25, pendingAfter: 25 } },
      { processedCount: 10, skippedCount: 1, repeat: true, vars: { pendingBefore: 15, pendingAfter: 15 } },
      { processedCount: 0, skippedCount: 0, vars: { pendingBefore: 5, pendingAfter: 5 } }
    );
    const result = await dispatch();
    expect(reloads).toBe(2);
    expect(runMessages.map(m => !!m.continuation)).toEqual([false, true, true]);
    expect(result).toMatchObject({ processedCount: 20, skippedCount: 1, passes: 3, firstVars: { pendingBefore: 25 }, vars: { pendingAfter: 5 } });
    expect(result.repeat).toBeUndefined();
    expect(result.passesExhausted).toBeUndefined();
    expect(storageSnapshot().activeRuns || {}).toEqual({});
  });

  test('stops at the stored maxPasses and says so', async () => {
    passes({ processedCount: 10, skippedCount: 0, repeat: true });
    const result = await dispatch();
    expect(result).toMatchObject({ passes: 4, processedCount: 40, passesExhausted: true });
    expect(reloads).toBe(3);
  });

  test('a failed or stopped pass ends it', async () => {
    passes({ processedCount: 10, skippedCount: 0, repeat: true }, { processedCount: 2, skippedCount: 0, error: 'boom' });
    expect(await dispatch()).toMatchObject({ passes: 2, processedCount: 12, error: 'boom' });
    runMessages = [];
    passes({ processedCount: 10, skippedCount: 0, repeat: true }, { processedCount: 2, skippedCount: 0, stopped: true, repeat: true });
    expect(await dispatch()).toMatchObject({ passes: 2, stopped: true });
  });

  test('Stop during a pass also cancels the passes after it', async () => {
    let finishFirst;
    chrome.tabs.sendMessage.mockReset().mockImplementation((tabId, msg, cb) => {
      if (msg.type === 'getPlaybookStatus') return cb({ status: 'idle' });
      if (msg.type === 'runPlaybook') {
        runMessages.push(msg);
        // The content script finished its pass before the Stop reached it.
        if (runMessages.length === 1) { finishFirst = () => cb({ type: 'playbookStatus', status: 'complete', data: { processedCount: 10, skippedCount: 0, repeat: true } }); return; }
        return cb({ status: 'complete', data: { processedCount: 10, skippedCount: 0, repeat: true } });
      }
      if (msg.type === 'stopPlaybook') return cb({ status: 'idle' });
    });
    const run = dispatch();
    await new Promise(r => setTimeout(r, 10));
    await new Promise(r => handleMessage({ action: 'stopPlaybook' }, null, r));
    finishFirst();
    expect(await run).toMatchObject({ passes: 1, stopped: true });
    expect(reloads).toBe(0);
  });

  test('a playbook without repeatAfterReload never reloads', async () => {
    seedStorage({ playbooks: { 'accept-invites': { ...playbook, freshPage: false, repeatAfterReload: undefined } } });
    passes({ processedCount: 10, skippedCount: 0, repeat: true });
    const result = await dispatch();
    expect(reloads).toBe(0);
    expect(result.processedCount).toBe(10);
  });
});

describe('freshPage: a tab already on the page is reloaded first (Nov 1)', () => {
  const runTab = { id: 4, url: 'https://www.linkedin.com/mynetwork/invitation-manager/received/' };
  let events;
  beforeEach(() => {
    events = [];
    chrome.tabs.query.mockReset().mockImplementation(async () => [runTab]);
    chrome.tabs.get = jest.fn(async () => runTab);
    chrome.tabs.onUpdated.clearListeners();
    chrome.tabs.reload = jest.fn(async (id) => {
      events.push('reload');
      setTimeout(() => chrome.tabs.onUpdated.callListeners(id, { status: 'complete' }, runTab), 5);
    });
    chrome.tabs.sendMessage.mockReset().mockImplementation((tabId, msg, cb) => {
      if (msg.type === 'getPlaybookStatus') return cb({ status: 'idle' });
      if (msg.type === 'runPlaybook') { events.push('run'); return cb({ type: 'playbookStatus', status: 'complete', data: { processedCount: 3, skippedCount: 0 } }); }
    });
  });
  afterEach(() => { delete chrome.tabs.reload; });

  test('the stale page is reloaded before the first pass', async () => {
    seedStorage({ playbooks: { 'accept-invites': playbook } });
    expect(playbook.freshPage).toBe(true);
    const r = await dispatchRun('accept-invites', { source: 'scheduler' });
    expect(events).toEqual(['reload', 'run']);
    expect(r.data.processedCount).toBe(3);
  });

  test('deny-invites too', () => {
    expect(DEFAULT_PLAYBOOKS['deny-invites'].freshPage).toBe(true);
  });

  test('a playbook without freshPage runs on the page as it is', async () => {
    seedStorage({ playbooks: { 'accept-invites': { ...playbook, freshPage: undefined } } });
    await dispatchRun('accept-invites', { source: 'scheduler' });
    expect(events).toEqual(['run']);
  });

  test('a tab that had to navigate there is not reloaded again', async () => {
    const feed = { id: 4, url: 'https://www.linkedin.com/feed/' };
    chrome.tabs.query.mockReset().mockImplementation(async () => [feed]);
    chrome.tabs.update = jest.fn(async (id, props) => {
      setTimeout(() => chrome.tabs.onUpdated.callListeners(id, { status: 'complete' }, { id, url: props.url }), 5);
      return { ...feed, url: props.url };
    });
    chrome.tabs.get = jest.fn(async () => runTab);
    seedStorage({ playbooks: { 'accept-invites': playbook } });
    await dispatchRun('accept-invites', { source: 'scheduler' });
    expect(events).toEqual(['run']);
  });
});

describe('a run started from the page launcher', () => {
  const tab = { id: 7, url: 'https://www.linkedin.com/mynetwork/invitation-manager/received/' };
  const sender = { tab, url: tab.url };
  const call = (message) => new Promise(r => handleMessage(message, sender, r));
  let runMessages;

  beforeEach(() => {
    runMessages = [];
    seedStorage({ playbooks: { 'accept-invites': playbook } });
    chrome.tabs.onUpdated.clearListeners();
    chrome.tabs.reload = jest.fn(async (id) => {
      setTimeout(() => chrome.tabs.onUpdated.callListeners(id, { status: 'complete' }, tab), 5);
    });
    chrome.tabs.sendMessage.mockReset().mockImplementation((tabId, msg, cb) => {
      if (msg.type === 'runPlaybook') {
        runMessages.push(msg);
        return cb({ status: 'complete', data: { processedCount: 0, skippedCount: 0 } });
      }
    });
  });
  afterEach(() => { delete chrome.tabs.reload; });

  test('after its claim, a repeat request reloads that tab and continues', async () => {
    expect((await call({ action: 'claimDailyRun', playbookId: 'accept-invites' })).allowed).toBe(true);
    await call({ action: 'runComplete', playbookId: 'accept-invites', result: { processedCount: 10, skippedCount: 0, repeat: true } });
    for (let i = 0; i < 300 && !runMessages.length; i++) await new Promise(r => setTimeout(r, 10));
    expect(chrome.tabs.reload).toHaveBeenCalledWith(7);
    expect(runMessages).toEqual([expect.objectContaining({ playbookId: 'accept-invites', continuation: true })]);
  });

  test('without a claim from that tab, a repeat request does nothing', async () => {
    await call({ action: 'runComplete', playbookId: 'accept-invites', result: { processedCount: 10, skippedCount: 0, repeat: true } });
    await new Promise(r => setTimeout(r, 50));
    expect(chrome.tabs.reload).not.toHaveBeenCalled();
    expect(runMessages).toEqual([]);
  });
});
