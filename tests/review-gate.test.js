/**
 * FL-07: review mode pauses before every LinkedIn write (including navigate
 * and verifyDropdown) and tells the user what is about to happen.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import * as aiPanel from '../src/ui/ai-panel.js';
import { WRITE_ACTIONS } from '../src/shared/messages.js';

Element.prototype.scrollIntoView = jest.fn();

function reviewPlaybook(steps) {
  return { id: 't', version: 1, name: 'T', urlPattern: 't', trustLevel: 'review', steps, settings: { delayMs: 1 } };
}

let prompts;
beforeEach(() => {
  prompts = [];
  jest.spyOn(aiPanel, 'showPrompt').mockImplementation((p) => { prompts.push(p); return Promise.resolve('Skip'); });
  document.body.innerHTML = '<button id="go">Accept</button><div class="box" contenteditable="true"></div>';
});
afterEach(() => jest.restoreAllMocks());

test('navigate and verifyDropdown are write actions', () => {
  expect(WRITE_ACTIONS).toEqual(expect.arrayContaining(['click', 'typeText', 'handleInviteModal', 'navigateNext', 'navigate', 'verifyDropdown']));
});

test('review mode pauses before navigate', async () => {
  const engine = new PlaybookEngine(reviewPlaybook([{ action: 'navigate', url: 'https://example.com/x' }]), {});
  await engine.run();
  expect(prompts).toHaveLength(1);
  expect(prompts[0].body).toMatch(/https:\/\/example\.com\/x/);
});

test('the prompt names the element being clicked', async () => {
  const registry = { goButton: { strategies: [{ type: 'css', value: '#go' }] } };
  const engine = new PlaybookEngine(reviewPlaybook([
    { action: 'find', selector: 'goButton', var: 'btn' },
    { action: 'click', element: '$btn' }
  ]), registry);
  await engine.run();
  expect(prompts[0].body).toMatch(/Click <button> "Accept"/);
});

test('the prompt shows the text about to be typed and where', async () => {
  const registry = { box: { strategies: [{ type: 'css', value: '.box' }] } };
  const engine = new PlaybookEngine(reviewPlaybook([{ action: 'typeText', selector: 'box', text: 'Hello there' }]), registry);
  await engine.run();
  expect(prompts[0].body).toMatch(/Type "Hello there" into box/);
});

test('an author-supplied _description is kept', async () => {
  const engine = new PlaybookEngine(reviewPlaybook([{ action: 'navigate', url: 'https://x.test/', _description: 'Open the profile' }]), {});
  await engine.run();
  expect(prompts[0].body).toMatch(/^Open the profile/);
});
