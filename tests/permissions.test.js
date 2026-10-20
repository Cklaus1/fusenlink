/**
 * AR-25: the AI gateway's host permission is requested for every remote
 * baseUrl, cloud APIs included — the service worker's fetch to an origin
 * without host permission depends on that vendor sending CORS headers.
 */
import { requestHostPermission } from '../src/shared/permissions.js';

beforeEach(() => {
  chrome.permissions.contains.mockReset().mockImplementation((p, cb) => cb(false));
  chrome.permissions.request = jest.fn((p, cb) => cb(true));
});

test.each([
  ['https://api.anthropic.com/v1', 'https://api.anthropic.com/*'],
  ['https://api.openai.com/v1', 'https://api.openai.com/*'],
  ['http://100.83.207.2:3456/v1', 'http://100.83.207.2/*']
])('%s requests %s', async (baseUrl, pattern) => {
  await new Promise(r => requestHostPermission(baseUrl, r));
  expect(chrome.permissions.request).toHaveBeenCalledWith({ origins: [pattern] }, expect.any(Function));
});

test('an existing grant is not requested again', async () => {
  chrome.permissions.contains.mockImplementation((p, cb) => cb(true));
  await new Promise(r => requestHostPermission('https://api.anthropic.com/v1', r));
  expect(chrome.permissions.request).not.toHaveBeenCalled();
});
