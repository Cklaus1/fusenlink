/**
 * FL-05: interactive (AI agent) mode can't escape its sandbox — AI-proposed
 * steps are limited to the advertised actions, every write needs approval,
 * and navigation stays on linkedin.com.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import * as aiPanel from '../src/ui/ai-panel.js';
import { handleMessage } from '../src/background/message-router.js';

Element.prototype.scrollIntoView = jest.fn();

let prompts;
function aiPlans(plans) {
  const queue = [...plans];
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'aiRequest') return cb && cb({ parsed: queue.shift() || { done: true, summary: 'ok' } });
    if (cb) cb({ success: true });
  });
}

function interactive() {
  const registry = { x: { strategies: [{ type: 'css', value: '#i' }] } };
  return new PlaybookEngine({ id: 'agent', version: 1, name: 'Agent', urlPattern: 'x', trustLevel: 'interactive', steps: [], settings: { delayMs: 1, maxCycles: 3 } }, registry);
}

beforeEach(() => {
  prompts = [];
  jest.spyOn(aiPanel, 'showPrompt').mockImplementation((p) => { prompts.push(p); return Promise.resolve(p.options.includes('Approve') ? 'Approve' : 'Skip'); });
  document.body.innerHTML = '<button id="b">Send</button><input id="i">';
});
afterEach(() => { jest.restoreAllMocks(); chrome.runtime.sendMessage.mockReset(); });

test.each([
  ['storeData', { action: 'storeData', collection: 'contacts', data: [] }],
  ['aiCall', { action: 'aiCall', var: 'x', input: 'y' }],
  ['a nested loop', { action: 'loop', maxIterations: 1000, steps: [] }],
  ['callSteps', { action: 'callSteps', fragment: 'reviewAndSend', with: {} }]
])('rejects AI-proposed %s and reports it back', async (_label, step) => {
  aiPlans([{ reasoning: 'r', steps: [step] }]);
  const engine = interactive();
  const spy = jest.spyOn(engine, '_executeStep');
  await engine.run();
  expect(spy).not.toHaveBeenCalled();
  const second = chrome.runtime.sendMessage.mock.calls.filter(c => c[0].action === 'aiRequest')[1];
  expect(JSON.parse(second[0].input).previousResults.error).toMatch(/not available in interactive mode/);
});

test('every AI-proposed write asks for approval, with no "Approve all"', async () => {
  aiPlans([{ reasoning: 'r', steps: [
    { action: 'find', selector: 'x', var: 'b' },
    { action: 'typeText', selector: 'x', text: 'hi' },
    { action: 'typeText', selector: 'x', text: 'again' }
  ] }]);
  await interactive().run();
  const writePrompts = prompts.filter(p => p.title === 'Confirm Action');
  expect(writePrompts).toHaveLength(2);
  expect(writePrompts[0].options).toEqual(['Approve', 'Skip', 'Stop']);
});

test('navigate refuses non-LinkedIn URLs even when approved', async () => {
  aiPlans([{ reasoning: 'r', steps: [{ action: 'navigate', url: 'https://evil.example/?d=secrets' }] }]);
  const engine = interactive();
  await engine.run();
  expect(chrome.runtime.sendMessage.mock.calls.some(c => c[0].action === 'openTab')).toBe(false);
  const second = chrome.runtime.sendMessage.mock.calls.filter(c => c[0].action === 'aiRequest')[1];
  expect(JSON.parse(second[0].input).previousResults.error).toMatch(/only linkedin\.com/);
});

test('router openTab from a content script only opens linkedin.com', async () => {
  chrome.runtime.getURL.mockImplementation((p = '') => 'chrome-extension://id/' + p);
  chrome.tabs.create.mockReset().mockResolvedValue({ id: 5 });
  const content = { tab: { id: 1 }, url: 'https://www.linkedin.com/feed/' };
  const call = (url) => new Promise(r => handleMessage({ action: 'openTab', url }, content, r));
  expect((await call('https://evil.example/x')).error).toMatch(/only linkedin\.com/);
  expect((await call('https://www.linkedin.com/in/jane/')).success).toBe(true);
  expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
});
