/**
 * `fusenlink screenshot`: the extension captures the visible LinkedIn tab.
 */
import { handleMessage } from '../src/background/message-router.js';

const call = (message, sender = null) => new Promise(r => handleMessage(message, sender, r));
const tab = (over = {}) => ({ id: 7, windowId: 3, active: true, url: 'https://www.linkedin.com/messaging/', ...over });

beforeEach(() => {
  chrome.tabs.captureVisibleTab = jest.fn((windowId, opts, cb) => cb('data:image/png;base64,iVBORw0KGgo='));
  chrome.tabs.update = jest.fn((id, props, cb) => cb && cb({ ...tab(), ...props }));
  chrome.windows = { update: jest.fn((id, props, cb) => cb && cb({})) };
});

test('captures the LinkedIn tab when it is the visible tab in its window', async () => {
  chrome.tabs.query.mockReset().mockResolvedValue([tab()]);
  const r = await call({ action: 'captureTab' });
  expect(chrome.tabs.captureVisibleTab).toHaveBeenCalledWith(3, { format: 'png' }, expect.any(Function));
  expect(r).toMatchObject({ dataUrl: expect.stringMatching(/^data:image\/png;base64,/), tabId: 7, url: 'https://www.linkedin.com/messaging/' });
});

test('a background tab is reported, not captured (no change on screen)', async () => {
  chrome.tabs.query.mockReset().mockResolvedValue([tab({ active: false })]);
  const r = await call({ action: 'captureTab' });
  expect(r.error).toMatch(/not the visible tab/);
  expect(chrome.tabs.captureVisibleTab).not.toHaveBeenCalled();
  expect(chrome.tabs.update).not.toHaveBeenCalled();
});

test('focus brings the tab to the front first', async () => {
  chrome.tabs.query.mockReset().mockResolvedValue([tab({ active: false })]);
  const r = await call({ action: 'captureTab', focus: true });
  expect(chrome.tabs.update).toHaveBeenCalledWith(7, { active: true }, expect.any(Function));
  expect(chrome.windows.update).toHaveBeenCalledWith(3, { focused: true }, expect.any(Function));
  expect(r.dataUrl).toBeDefined();
});

test('content scripts cannot take screenshots', async () => {
  const r = await call({ action: 'captureTab' }, { id: 'x', tab: { id: 1 }, url: 'https://www.linkedin.com/feed/' });
  expect(r.error).toMatch(/not allowed from a content script/);
});

test('without the permission, the error says where to grant it', async () => {
  chrome.tabs.query.mockReset().mockResolvedValue([tab()]);
  chrome.tabs.captureVisibleTab = jest.fn((w, o, cb) => {
    chrome.runtime.lastError = { message: "Either the '<all_urls>' or 'activeTab' permission is required." };
    cb(undefined);
    delete chrome.runtime.lastError;
  });
  expect((await call({ action: 'captureTab' })).error).toMatch(/Options → Allow screenshots/);
});

test('focus also restores a minimized window', async () => {
  chrome.tabs.query.mockReset().mockResolvedValue([tab({ active: false })]);
  chrome.windows.get = jest.fn((id, cb) => cb({ id, state: 'minimized' }));
  await call({ action: 'captureTab', focus: true });
  expect(chrome.windows.update).toHaveBeenCalledWith(3, { focused: true, state: 'normal' }, expect.any(Function));
});

test('an unpainted window gets a plain explanation', async () => {
  chrome.tabs.query.mockReset().mockResolvedValue([tab()]);
  chrome.tabs.captureVisibleTab = jest.fn((w, o, cb) => {
    chrome.runtime.lastError = { message: 'Failed to capture tab: image readback failed' };
    cb(undefined);
    delete chrome.runtime.lastError;
  });
  expect((await call({ action: 'captureTab' })).error).toMatch(/minimized or the screen is locked/);
});
