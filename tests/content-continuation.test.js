/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://www.linkedin.com/mynetwork/invitation-manager/received/"}
 */

/**
 * A later pass of a repeatAfterReload run (RUN_PLAYBOOK with continuation,
 * sent by the background after it reloaded the tab) does not claim against
 * the daily limit again; a first pass does.
 */
Element.prototype.scrollIntoView = jest.fn();
import { seedStorage } from './helpers/storage-fake.js';

let sent;
beforeEach(() => {
  jest.useFakeTimers();
  delete globalThis.__fusenlinkContent;
  chrome.runtime.id = 'testextensionid';
  chrome.runtime.onMessage.clearListeners();
  chrome.storage.onChanged.clearListeners();
  sent = [];
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    sent.push(msg.action);
    if (msg.action === 'claimDailyRun') cb && cb({ allowed: true, used: 1, limit: 50 });
    else if (msg.action === 'getSettings') cb && cb({});
    else cb && cb(null);
  });
  document.body.innerHTML = '<main></main>';
  jest.isolateModules(() => { require('../src/content/index.js'); });
});
afterEach(() => { jest.useRealTimers(); delete chrome.runtime.id; });

async function runViaMessage(extra) {
  await jest.advanceTimersByTimeAsync(3000); // past the content script's start-up
  let reply;
  chrome.runtime.onMessage.callListeners({ type: 'runPlaybook', playbookId: 'accept-invites', ...extra }, {}, (r) => { reply = r; });
  for (let i = 0; i < 400 && !reply; i++) await jest.advanceTimersByTimeAsync(100);
  return reply;
}

test('a first pass claims a daily run', async () => {
  const reply = await runViaMessage({});
  expect(reply).toMatchObject({ status: 'complete' });
  expect(sent).toContain('claimDailyRun');
});

test('a continuation pass does not claim again', async () => {
  const reply = await runViaMessage({ continuation: true });
  expect(reply).toMatchObject({ status: 'complete' });
  expect(sent).not.toContain('claimDailyRun');
});

test('a run uses the playbook in storage now, not the copy the page loaded at start (missed update, Oct 31)', async () => {
  const version = (n) => ({ id: 'accept-invites', version: n, name: 'A', urlPattern: 'invitation-manager', steps: [{ action: 'setVar', var: 'processedCount', value: n }] });
  // The page has started and read v1 (beforeEach); the update is written
  // without a change event reaching the page — the window the page missed.
  seedStorage({ playbooks: { 'accept-invites': version(1) } });
  await jest.advanceTimersByTimeAsync(3000);
  seedStorage({ playbooks: { 'accept-invites': version(2) } });
  const reply = await runViaMessage({});
  expect(reply).toMatchObject({ status: 'complete', data: { processedCount: 2 } });
});
