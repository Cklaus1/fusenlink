/**
 * FL-36: interactive mode's actions behave as its system prompt describes —
 * find accepts CSS as well as registry keys, click accepts a CSS selector,
 * and a click that hits nothing is reported back to the AI.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import * as aiPanel from '../src/ui/ai-panel.js';

Element.prototype.scrollIntoView = jest.fn();

let clicks;
beforeEach(() => {
  clicks = 0;
  document.body.innerHTML = '<button id="go" class="primary">Go</button>';
  document.getElementById('go').addEventListener('click', () => clicks++);
  jest.spyOn(aiPanel, 'showPrompt').mockResolvedValue('Approve');
});
afterEach(() => { jest.restoreAllMocks(); chrome.runtime.sendMessage.mockReset(); });

function agent(plans) {
  const queue = [...plans];
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'aiRequest') return cb && cb({ parsed: queue.shift() || { done: true, summary: 'ok' } });
    if (cb) cb({});
  });
  return new PlaybookEngine({ id: 'a', version: 1, name: 'A', urlPattern: 'x', trustLevel: 'interactive', steps: [], settings: { maxCycles: 3 } }, {});
}
const secondInput = () => JSON.parse(chrome.runtime.sendMessage.mock.calls.filter(c => c[0].action === 'aiRequest')[1][0].input);

test('find with a CSS selector, then click the found element', async () => {
  await agent([{ steps: [{ action: 'find', selector: 'button.primary', var: 'b' }, { action: 'click', element: '$b' }] }]).run();
  expect(clicks).toBe(1);
});

test('click with a CSS selector string', async () => {
  await agent([{ steps: [{ action: 'click', element: '#go' }] }]).run();
  expect(clicks).toBe(1);
});

test('a click that matches nothing is reported back to the AI', async () => {
  await agent([{ steps: [{ action: 'click', element: '#missing' }] }]).run();
  expect(secondInput().previousResults.error).toMatch(/click/);
});

test('an invalid CSS selector finds nothing instead of throwing', async () => {
  const engine = agent([{ steps: [{ action: 'find', selector: '###', var: 'b' }] }]);
  await engine.run();
  expect(secondInput().previousResults.error).toBeUndefined();
  expect(engine.vars.b).toBeNull();
});
