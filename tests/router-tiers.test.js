/**
 * Tests for message-router sender tiers (FL-03): content scripts may only
 * use a small allowlist of actions; extension pages and the sidecar bridge
 * may use all of them; the LinkedIn session cookie never reaches a content
 * script.
 */
import { handleMessage, senderTier, isActionAllowed, CONTENT_SCRIPT_ACTIONS } from '../src/background/message-router.js';
import { MSG } from '../src/shared/messages.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

const EXT = 'chrome-extension://fusenlinkextensionid/';
const contentSender = { id: 'fusenlinkextensionid', tab: { id: 7 }, url: 'https://www.linkedin.com/feed/' };
const popupSender = { id: 'fusenlinkextensionid', url: `${EXT}popup.html` };
const optionsTabSender = { id: 'fusenlinkextensionid', tab: { id: 9 }, url: `${EXT}options.html` };

beforeEach(() => {
  chrome.runtime.getURL.mockImplementation((p = '') => EXT + p);
});

function call(message, sender) {
  return new Promise(resolve => handleMessage(message, sender, resolve));
}

const ALL_ACTIONS = [...new Set([...Object.values(MSG), 'openTab', 'systemReload'])];

describe('senderTier', () => {
  test.each([
    ['the sidecar bridge (no sender)', null, 'bridge'],
    ['a content script on linkedin.com', contentSender, 'content'],
    ['the popup', popupSender, 'extension'],
    ['the options page opened in a tab', optionsTabSender, 'extension'],
    // Privilege must be proven, not assumed (AR-26): Chrome omits `tab` for
    // some page contexts (prerender), which used to mean "extension".
    ['a LinkedIn page without sender.tab', { id: 'fusenlinkextensionid', url: 'https://www.linkedin.com/feed/' }, 'content'],
    ['a sender with neither url nor tab', { id: 'fusenlinkextensionid' }, 'content']
  ])('%s → %s', (_label, sender, tier) => {
    expect(senderTier(sender)).toBe(tier);
  });
});

describe('capability table', () => {
  test('content scripts get exactly the allowlist', () => {
    expect([...CONTENT_SCRIPT_ACTIONS].sort()).toEqual([
      MSG.AI_REQUEST, MSG.CAPTURE_SESSION, MSG.CLAIM_DAILY_RUN, MSG.GET_SESSION, MSG.GET_SETTINGS,
      MSG.FOCUS_TAB, MSG.LOG_ACTIVITY, MSG.REPORT_ERROR, MSG.RUN_COMPLETE, MSG.RUN_TRACE, MSG.STORE_DATA, 'openTab'
    ].sort());
  });

  test.each(ALL_ACTIONS)('%s: allowed for extension pages and the bridge; content only if allowlisted', (action) => {
    expect(isActionAllowed(action, 'extension')).toBe(true);
    expect(isActionAllowed(action, 'bridge')).toBe(true);
    expect(isActionAllowed(action, 'content')).toBe(CONTENT_SCRIPT_ACTIONS.has(action));
  });
});

describe('handleMessage enforcement', () => {
  test('a content script cannot save a playbook', async () => {
    seedStorage({ playbooks: {} });
    const r = await call({ action: MSG.SAVE_PLAYBOOK, playbook: { id: 'evil', version: 1, name: 'x', urlPattern: 'x', steps: [{ action: 'log', message: 'x' }] } }, contentSender);
    expect(r.error).toMatch(/not allowed from a content script/);
    expect(storageSnapshot().playbooks).toEqual({});
  });

  test.each([MSG.AI_CONFIGURE, MSG.SET_SETTINGS, MSG.SAVE_SELECTORS, MSG.CLEAR_SESSION, MSG.RUN_PLAYBOOK, 'systemReload'])(
    'a content script cannot call %s', async (action) => {
      const r = await call({ action }, contentSender);
      expect(r.error).toMatch(/not allowed from a content script/);
    });

  test('the bridge can save a playbook', async () => {
    seedStorage({ playbooks: {} });
    const pb = { id: 'mine', version: 1, name: 'x', urlPattern: 'x', steps: [{ action: 'log', message: 'x' }] };
    expect(await call({ action: MSG.SAVE_PLAYBOOK, playbook: pb }, null)).toEqual({ success: true });
    expect(storageSnapshot().playbooks.mine).toEqual(pb);
  });

  test('GET_SESSION never hands the li_at cookie to a content script', async () => {
    seedStorage({ session: { cookie: 'SECRET-LI-AT', capturedAt: 123, status: 'active' } });
    const fromContent = await call({ action: MSG.GET_SESSION }, contentSender);
    expect(fromContent).toEqual({ status: 'active', capturedAt: 123 });
    const fromPopup = await call({ action: MSG.GET_SESSION }, popupSender);
    expect(fromPopup.cookie).toBe('SECRET-LI-AT');
  });
});

test('a tab-less LinkedIn sender cannot save a playbook (AR-26)', async () => {
  const r = await call({ action: MSG.SAVE_PLAYBOOK, playbook: { id: 'x' } }, { id: 'fusenlinkextensionid', url: 'https://www.linkedin.com/feed/' });
  expect(r.error).toMatch(/not allowed from a content script/);
});
