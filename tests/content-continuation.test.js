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
