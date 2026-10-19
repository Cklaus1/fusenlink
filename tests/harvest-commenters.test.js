/**
 * FL-12: harvest-commenters extracts commenters from a post page using its
 * own registry (linkedin.posts).
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';

Element.prototype.scrollIntoView = jest.fn();

function comment(i) {
  return `<article class="comments-comments-list__comment-item">
    <a class="comments-post-meta__actor-link" href="https://www.linkedin.com/in/person-${i}/">
      <span class="comments-post-meta__name-text">Person ${i}</span></a>
    <span class="comments-post-meta__headline">Role ${i}</span>
    <p>comment text</p></article>`;
}

test('extracts every commenter, clicking "Load more comments" until it is gone', async () => {
  document.body.innerHTML = `<main><section class="comments-comments-list">${[1, 2, 3].map(comment).join('')}</section>
    <button class="comments-comments-list__load-more-comments-button">Load more comments</button></main>`;
  document.querySelector('button').addEventListener('click', (e) => {
    document.querySelector('section').insertAdjacentHTML('beforeend', [4, 5].map(comment).join(''));
    e.target.remove();
  });
  const stored = [];
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'storeData') stored.push(...msg.data);
    if (cb) cb({ success: true });
  });

  const pb = DEFAULT_PLAYBOOKS['harvest-commenters'];
  const engine = new PlaybookEngine(pb, registryFor(DEFAULT_SELECTOR_REGISTRIES, pb.selectors), { delayMs: 1 });
  const result = await engine.run();
  chrome.runtime.sendMessage.mockReset();

  expect(result.error).toBeUndefined();
  expect(result.processedCount).toBe(5);
  expect(stored.map(c => c.name)).toEqual(['Person 1', 'Person 2', 'Person 3', 'Person 4', 'Person 5']);
  expect(stored[0]).toMatchObject({ profileUrl: 'https://www.linkedin.com/in/person-1/', headline: 'Role 1' });
});
