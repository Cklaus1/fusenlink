/**
 * harvest-replies: read recent conversations to learn how the user replies.
 * Read-only — it opens only conversations that are already read (opening an
 * unread one marks it read), loads more as the list scrolls, switches the
 * Unread filter off for the run and back on, and never types or sends.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';
import { validatePlaybook } from '../src/shared/playbook-validator.js';

Element.prototype.scrollIntoView = jest.fn(function () { window.__scrolledTo?.(this); });
jest.setTimeout(60000);

const playbook = DEFAULT_PLAYBOOKS['harvest-replies'];
const BADGE = '<span class="msg-conversation-listitem__unread-count">1</span>';
const NAMES = Array.from({ length: 26 }, (_, i) => `Person ${i}`);
const UNREAD = new Set(['Person 3', 'Person 21']);

let opened;
let stored;
function render({ filterOn = true } = {}) {
  opened = [];
  document.body.innerHTML = `<main>
    <button class="artdeco-pill artdeco-pill--choice${filterOn ? ' artdeco-pill--selected' : ''}" id="chip">Unread</button>
    <ul id="list"></ul><section id="pane"></section></main>`;
  const chip = document.getElementById('chip');
  chip.addEventListener('click', () => chip.classList.toggle('artdeco-pill--selected'));
  const list = document.getElementById('list');
  let shown = 0;
  const addCards = (n) => {
    for (const name of NAMES.slice(shown, shown + n)) {
      const li = document.createElement('li');
      li.className = 'msg-conversation-listitem';
      li.innerHTML = `<div class="msg-conversation-listitem__link" data-name="${name}"><h3 class="msg-conversation-listitem__participant-names">${name}</h3><span>${UNREAD.has(name) ? BADGE : ''}</span></div>`;
      list.appendChild(li);
    }
    shown += n;
  };
  addCards(20);
  // Scrolling the last card into view loads the next page.
  window.__scrolledTo = (el) => { if (el === list.lastElementChild && shown < NAMES.length) setTimeout(() => addCards(6), 100); };
  list.addEventListener('click', (e) => {
    const link = e.target.closest('.msg-conversation-listitem__link');
    if (!link) return;
    opened.push(link.dataset.name);
    setTimeout(() => {
      document.getElementById('pane').innerHTML = `<ul>
        <li class="msg-s-message-list__event"><span class="msg-s-message-group__name">${link.dataset.name}</span><p class="msg-s-event-listitem__body">Hi Chris, quick question</p></li>
        <li class="msg-s-message-list__event"><span class="msg-s-message-group__name">Chris Klaus</span><p class="msg-s-event-listitem__body">Sure, send it over.</p></li></ul>`;
    }, 30);
  });
}

beforeEach(() => {
  stored = [];
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'storeData') stored.push(msg);
    cb && cb({ success: true });
  });
});
afterEach(() => { chrome.runtime.sendMessage.mockReset(); delete window.__scrolledTo; });

const run = (settings = {}) => new PlaybookEngine(
  { ...playbook, settings: { ...playbook.settings, delayMs: 1, ...settings } },
  registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging'), { delayMs: 1 }
).run();

test('ships valid', () => {
  expect(validatePlaybook(playbook, { registries: DEFAULT_SELECTOR_REGISTRIES })).toMatchObject({ errors: [], warnings: [] });
});

test('saves every read conversation, loads more as it scrolls, never opens an unread one', async () => {
  render();
  const result = await run();
  expect(opened).toHaveLength(24);
  expect(opened.some(n => UNREAD.has(n))).toBe(false);
  expect(opened).toContain('Person 25'); // loaded by scrolling
  const saved = stored.filter(m => m.collection === 'replyHistory');
  expect(saved.every(m => m.options.mergeKey === 'name')).toBe(true);
  expect(saved[0].data[0]).toMatchObject({ name: 'Person 0', messages: [{ sender: 'Person 0', text: 'Hi Chris, quick question' }, { sender: 'Chris Klaus', text: 'Sure, send it over.' }] });
  expect(result.processedCount).toBe(24);
  // The Unread filter was on: off for the run, back on after.
  expect(document.getElementById('chip').classList.contains('artdeco-pill--selected')).toBe(true);
});

test('stops at maxConversations', async () => {
  render({ filterOn: false });
  await run({ maxConversations: 5 });
  expect(opened).toEqual(['Person 0', 'Person 1', 'Person 2', 'Person 4']); // Person 3 is unread
  expect(document.getElementById('chip').classList.contains('artdeco-pill--selected')).toBe(false);
});
