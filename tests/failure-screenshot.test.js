/**
 * A run that fails gets a screenshot of its tab, sent to the sidecar with
 * the run id — only when the tab is already showing (no focus stealing).
 */
jest.mock('../src/background/ws-bridge.js', () => ({ pushEvent: jest.fn(), sendExtError: jest.fn() }));
import { handleMessage } from '../src/background/message-router.js';
import { pushEvent } from '../src/background/ws-bridge.js';

const call = (message, sender) => new Promise(r => handleMessage(message, sender, r));
const sender = (active) => ({ id: 'x', tab: { id: 7, windowId: 3, active, url: 'https://www.linkedin.com/messaging/' }, url: 'https://www.linkedin.com/messaging/' });

beforeEach(() => {
  pushEvent.mockClear();
  chrome.tabs.captureVisibleTab = jest.fn((w, o, cb) => cb('data:image/png;base64,iVBORw0KGgo='));
  chrome.tabs.update = jest.fn();
});

test('a failed run in the visible tab sends a screenshot tagged with its run id', async () => {
  await call({ action: 'runComplete', playbookId: 'pull-unread', result: { error: 'click: required element not found', runId: 'run_1' } }, sender(true));
  await new Promise(r => setTimeout(r, 0));
  expect(pushEvent).toHaveBeenCalledWith({ type: 'runScreenshot', runId: 'run_1', playbookId: 'pull-unread', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' });
});

test('a successful run takes no screenshot', async () => {
  await call({ action: 'runComplete', playbookId: 'pull-unread', result: { processedCount: 2, runId: 'run_2' } }, sender(true));
  await new Promise(r => setTimeout(r, 0));
  expect(chrome.tabs.captureVisibleTab).not.toHaveBeenCalled();
});

test('a quiet failure (tab not visible, handled by the scheduler) takes no screenshot', async () => {
  await call({ action: 'runComplete', playbookId: 'accept-invites', result: { error: 'not visible', errorCode: 'not_visible', quiet: true, runId: 'run_4' } }, sender(true));
  await new Promise(r => setTimeout(r, 0));
  expect(chrome.tabs.captureVisibleTab).not.toHaveBeenCalled();
});

test('a background tab is not brought forward for it', async () => {
  await call({ action: 'runComplete', playbookId: 'pull-unread', result: { error: 'x', runId: 'run_3' } }, sender(false));
  await new Promise(r => setTimeout(r, 0));
  expect(chrome.tabs.captureVisibleTab).not.toHaveBeenCalled();
  expect(chrome.tabs.update).not.toHaveBeenCalled();
});

test('the engine result carries its run id', async () => {
  const { PlaybookEngine } = await import('../src/content/engine.js');
  const e = new PlaybookEngine({ id: 't', version: 1, name: 'T', urlPattern: 't', steps: [{ action: 'log', message: 'x' }] }, {});
  expect((await e.run()).runId).toMatch(/^run_/);
});
