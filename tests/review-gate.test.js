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

describe('Skip at a write gate (AR-09)', () => {
  const registry = { goButton: { strategies: [{ type: 'css', value: '#go' }] } };

  test('skipping a required write ends the run and records nothing after it', async () => {
    const engine = new PlaybookEngine(reviewPlaybook([
      { action: 'find', selector: 'goButton', var: 'sendBtn' },
      { action: 'click', element: '$sendBtn', required: true },
      { action: 'setVar', var: 'processedCount', value: 1 },
      { action: 'log', message: 'Message sent!' }
    ]), registry);
    const result = await engine.run();
    expect(result.stopped).toBe(true);
    expect(result.processedCount).toBe(0);
  });

  test('a skipped write sets its var to false, so a later check sees it did not happen', async () => {
    document.body.innerHTML = '<button class="b">Connect</button><button class="b">Connect</button>';
    const reg = { btn: { strategies: [{ type: 'css', value: '.b' }] } };
    let n = 0;
    aiPanel.showPrompt.mockImplementation((p) => Promise.resolve(n++ === 0 ? p.options[0] : 'Skip'));
    const pb = reviewPlaybook([
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'findAll', selector: 'btn', var: 'buttons' },
      { action: 'forEach', items: '$buttons', itemVar: 'b', steps: [
        { action: 'click', element: '$b', var: 'sent' },
        { action: 'conditional', condition: '$sent', onTrue: [{ action: 'incrementVar', var: 'processedCount' }] }
      ] }
    ]);
    pb.settings.reviewBatchSize = 1; // approve one, then ask again
    const engine = new PlaybookEngine(pb, reg);
    const result = await engine.run();
    expect(result.processedCount).toBe(1);
    expect(result.skippedCount).toBe(1);
  });

  test('interactive mode: a non-approved required write also ends the run', async () => {
    aiPanel.showPrompt.mockImplementation(() => Promise.resolve('Skip'));
    const pb = { ...reviewPlaybook([{ action: 'log', message: 'x' }]), trustLevel: 'interactive' };
    const engine = new PlaybookEngine(pb, registry);
    engine.vars.sendBtn = document.getElementById('go');
    await engine._executeStep({ action: 'click', element: '$sendBtn', required: true });
    expect(engine.stopRequested).toBe(true);
  });
});
