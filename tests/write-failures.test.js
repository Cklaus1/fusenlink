/**
 * FL-11: write steps fail loudly instead of letting a playbook report
 * success for something that never happened.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import * as aiPanel from '../src/ui/ai-panel.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';
import { validatePlaybook } from '../src/shared/playbook-validator.js';

Element.prototype.scrollIntoView = jest.fn();

function run(steps, registry = {}) {
  const engine = new PlaybookEngine({ id: 'w', version: 1, name: 'W', urlPattern: 'x', steps, settings: { delayMs: 1 } }, registry);
  return engine.run();
}

afterEach(() => { jest.restoreAllMocks(); chrome.runtime.sendMessage.mockReset(); document.body.innerHTML = ''; });

test('typeText into a missing element fails the run', async () => {
  const r = await run([{ action: 'typeText', selector: 'box', text: 'hi' }], { box: { strategies: [{ type: 'css', value: '.nope' }] } });
  expect(r.error).toMatch(/typeText: "box" not found/);
});

test('typeText with optional: true skips a missing element', async () => {
  const r = await run([{ action: 'typeText', selector: 'box', text: 'hi', optional: true }], { box: { strategies: [{ type: 'css', value: '.nope' }] } });
  expect(r.error).toBeUndefined();
});

test('a required click on nothing fails; an optional one does not', async () => {
  expect((await run([{ action: 'click', element: '$missing', required: true }])).error).toMatch(/required element/);
  expect((await run([{ action: 'click', element: '$missing' }])).error).toBeUndefined();
});

test('a required click on a detached element fails', async () => {
  const detached = document.createElement('button'); // never attached to the page
  const engine = new PlaybookEngine({ id: 'w', version: 1, name: 'W', urlPattern: 'x', steps: [{ action: 'click', element: '$b', required: true }], settings: {} }, {});
  jest.spyOn(engine, '_resolve').mockImplementation(v => (v === '$b' ? detached : v));
  expect((await engine.run()).error).toMatch(/required element/);
});

describe('send-message', () => {
  test('a profile without a message box ends in an error, not "Message sent!"', async () => {
    document.body.innerHTML = '<main><h1 class="text-heading-xlarge">Jane Doe</h1><button aria-label="Message Jane Doe">Message</button></main>';
    chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
      if (msg.action === 'aiRequest') return cb && cb({ parsed: { text: 'Hi Jane' } });
      if (cb) cb({ success: true });
    });
    // Review-mode gate prompts get "Approve all"; the edit prompt gets Send.
    jest.spyOn(aiPanel, 'showPrompt').mockImplementation(async (p) =>
      (p.title === 'Confirm Action' ? 'Approve all' : { option: 'Send', values: { messageText: 'Hi Jane, edited' } }));
    const engine = new PlaybookEngine(DEFAULT_PLAYBOOKS['send-message'], registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.profile'), {});
    const r = await engine.run();
    expect(r.error).toMatch(/typeText: "messageInput" not found/);
    expect(r.processedCount).toBe(0);
    expect(chrome.runtime.sendMessage.mock.calls.some(c => c[0].action === 'storeData')).toBe(false);
  });

  test('uses selectors that exist in its own registry, and is valid', () => {
    const reg = registryFor(DEFAULT_SELECTOR_REGISTRIES, DEFAULT_PLAYBOOKS['send-message'].selectors);
    for (const key of ['messageButton', 'messageInput', 'sendMessageButton']) expect(reg[key]).toBeDefined();
    expect(validatePlaybook(DEFAULT_PLAYBOOKS['send-message']).valid).toBe(true);
  });
});
