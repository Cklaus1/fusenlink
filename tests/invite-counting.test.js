/**
 * FL-45: accept/deny count invitations actually acted on, not clicks.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';

Element.prototype.scrollIntoView = jest.fn();
window.scrollTo = jest.fn();
jest.setTimeout(30000);

// Four invitations. Acting on one also re-renders the next card away (as
// LinkedIn sometimes does), so the button the playbook already collected
// for it is detached by the time it's clicked.
function render(label, counter) {
  document.body.innerHTML = '<main><ul id="list"></ul></main>';
  const list = document.getElementById('list');
  for (let i = 0; i < 4; i++) {
    const li = document.createElement('li');
    li.setAttribute('data-view-name', 'pending-invitation');
    const b = document.createElement('button');
    b.setAttribute('data-view-name', 'invitation-action');
    b.textContent = label;
    b.addEventListener('click', () => {
      counter.n++;
      const next = li.nextElementSibling;
      li.remove();
      if (next) next.remove();
    });
    li.appendChild(b);
    list.appendChild(li);
  }
}

test.each([['accept-invites', 'Accept'], ['deny-invites', 'Ignore']])(
  '%s: processedCount matches real %s clicks; detached buttons are skipped',
  async (id, label) => {
    const counter = { n: 0 };
    render(label, counter);
    const engine = new PlaybookEngine(DEFAULT_PLAYBOOKS[id], registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.invitations'),
      { delayMs: 1, scrollRetries: 2, securityCheckEnabled: false });
    const result = await engine.run();
    expect(counter.n).toBe(2);
    expect(result.processedCount).toBe(2);
    expect(result.skippedCount).toBe(2);
  });
