/**
 * Tests for the shipped accept/deny invitation playbooks against a fake
 * invitation manager that paginates with a "Load more" button.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';

Element.prototype.scrollIntoView = jest.fn();
window.scrollTo = jest.fn();

const FAST_SETTINGS = { delayMs: 1, scrollRetries: 3, securityCheckEnabled: false };

// Render `pages` batches of invitations. Each Accept/Ignore click removes its
// card; the "Load more" button appends the next batch and disappears after
// the last one.
function renderInvitationManager(pages) {
  document.body.innerHTML = '<main><ul id="list"></ul></main>';
  const list = document.getElementById('list');
  let next = 0;

  const addBatch = () => {
    for (let i = 0; i < pages[next]; i++) {
      const li = document.createElement('li');
      li.setAttribute('data-view-name', 'pending-invitation');
      for (const label of ['Ignore', 'Accept']) {
        const btn = document.createElement('button');
        btn.setAttribute('data-view-name', 'invitation-action');
        btn.textContent = label;
        btn.addEventListener('click', () => li.remove());
        li.appendChild(btn);
      }
      list.appendChild(li);
    }
    next++;
    document.getElementById('load-more')?.remove();
    if (next < pages.length) {
      const more = document.createElement('button');
      more.id = 'load-more';
      more.textContent = 'Load more';
      more.addEventListener('click', () => setTimeout(addBatch, 20));
      document.querySelector('main').appendChild(more);
    }
  };
  addBatch();
}

beforeEach(() => {
  const store = new Map();
  chrome.storage.local.get.mockImplementation((keys, callback) => {
    const out = {};
    const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || {});
    for (const k of list) if (store.has(k)) out[k] = store.get(k);
    callback(out);
  });
  chrome.storage.local.set.mockImplementation((items, callback) => {
    for (const [k, v] of Object.entries(items)) store.set(k, v);
    if (callback) callback();
  });
});

jest.setTimeout(30000);

describe.each([
  ['accept-invites'],
  ['deny-invites']
])('%s', (playbookId) => {
  test('clicks "Load more" until every page of invitations is processed', async () => {
    renderInvitationManager([3, 2, 2]);
    const engine = new PlaybookEngine(
      DEFAULT_PLAYBOOKS[playbookId],
      DEFAULT_SELECTOR_REGISTRIES['linkedin.invitations'],
      FAST_SETTINGS
    );
    await engine.run();

    expect(engine.vars.processedCount).toBe(7);
    expect(document.querySelectorAll('[data-view-name="pending-invitation"]').length).toBe(0);
    expect(document.getElementById('load-more')).toBeNull();
  });

  test('stops when there is nothing left and no "Load more" button', async () => {
    renderInvitationManager([2]);
    const engine = new PlaybookEngine(
      DEFAULT_PLAYBOOKS[playbookId],
      DEFAULT_SELECTOR_REGISTRIES['linkedin.invitations'],
      FAST_SETTINGS
    );
    await engine.run();

    expect(engine.vars.processedCount).toBe(2);
  });
});

describe('run trace', () => {
  test('emits start, step, cond and end events tagged with the run id', async () => {
    const traces = [];
    chrome.runtime.sendMessage.mockImplementation((msg) => {
      if (msg.action === 'runTrace') traces.push(msg.entry);
    });
    renderInvitationManager([1]);
    const engine = new PlaybookEngine(
      DEFAULT_PLAYBOOKS['accept-invites'],
      DEFAULT_SELECTOR_REGISTRIES['linkedin.invitations'],
      FAST_SETTINGS
    );
    await engine.run();

    const kinds = traces.map(e => e.kind);
    expect(kinds[0]).toBe('start');
    expect(kinds[kinds.length - 1]).toBe('end');
    expect(kinds).toContain('cond');
    expect(new Set(traces.map(e => e.runId)).size).toBe(1);
    expect(traces.map(e => e.seq)).toEqual(traces.map((_, i) => i));

    const findAll = traces.find(e => e.kind === 'step' && e.action === 'findAll');
    expect(findAll).toMatchObject({ selector: 'acceptButton', var: 'buttons', value: '[1 items]' });
    expect(traces[traces.length - 1].result).toMatchObject({ processedCount: 1 });
    chrome.runtime.sendMessage.mockReset();
  });
});
