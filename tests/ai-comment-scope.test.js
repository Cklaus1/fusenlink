/**
 * FL-13: ai-comment types and submits inside the post it drafted for.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import * as aiPanel from '../src/ui/ai-panel.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';

Element.prototype.scrollIntoView = jest.fn();

function post(i) {
  return `<div role="listitem" data-post="${i}"><p dir="ltr">Post body ${i}</p>
    <button aria-label="Comment">Comment</button><div class="box"></div></div>`;
}

test('a comment approved for post 2 is typed and posted on post 2', async () => {
  document.body.innerHTML = `<main>${post(1)}${post(2)}</main>`;
  const posted = [];
  for (const p of document.querySelectorAll('[role="listitem"]')) {
    p.querySelector('button').addEventListener('click', () => {
      p.querySelector('.box').innerHTML = '<div contenteditable="true" role="textbox"></div><button class="artdeco-button--primary">Post</button>';
      p.querySelector('.box button').addEventListener('click', () =>
        posted.push({ post: p.dataset.post, text: p.querySelector('[role="textbox"]').textContent }));
    });
  }
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'aiRequest') return cb && cb({ parsed: { text: `Reply to ${msg.input.text}` } });
    if (cb) cb({ success: true });
  });
  let draftPrompts = 0;
  jest.spyOn(aiPanel, 'showPrompt').mockImplementation(async (p) => {
    if (p.title === 'Confirm Action') return 'Approve all';
    draftPrompts++;
    return draftPrompts === 1 ? 'Skip' : 'Comment';   // skip post 1, comment on post 2
  });

  const pb = DEFAULT_PLAYBOOKS['ai-comment'];
  const engine = new PlaybookEngine(pb, registryFor(DEFAULT_SELECTOR_REGISTRIES, pb.selectors), { delayMs: 1 });
  const result = await engine.run();
  jest.restoreAllMocks();
  chrome.runtime.sendMessage.mockReset();

  expect(result.error).toBeUndefined();
  expect(posted).toEqual([{ post: '2', text: 'Reply to Post body 2' }]);
});
