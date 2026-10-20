/**
 * pull-unread: open each unread conversation and store its full loaded
 * thread, then mark it unread again — only in a visible tab (LinkedIn's
 * menus don't render in a background tab). The fixture follows the live
 * page (2026-10-20): a "..." on every conversation card and one on the open
 * thread, one page-level dropdown, an Unread filter chip.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';
import { validatePlaybook } from '../src/shared/playbook-validator.js';

Element.prototype.scrollIntoView = jest.fn();
jest.setTimeout(30000);

const THREADS = {
  'Ann Lee': [['Ann Lee', 'Hi Chris, are you free next week?'], [null, 'I could do Tuesday or Wednesday.']],
  'Bo Chen': [['Chris Klaus', 'Thanks for the intro!'], ['Bo Chen', 'Of course. Here is the deck: https://x.test/deck']],
  'Cy Diaz': [['Cy Diaz', 'Old message']]
};
const BADGE = '<span class="msg-conversation-listitem__unread-count">1</span>';

function renderInbox({ filterOn = false } = {}) {
  const li = (name, unread) => `
    <li class="msg-conversation-listitem" data-conv="${name}">
      <div class="msg-conversation-listitem__link" data-name="${name}">
        <h3 class="msg-conversation-listitem__participant-names">${name}</h3>
        <time class="msg-conversation-listitem__time-stamp">10:2${unread ? 1 : 0} AM</time>
        <span class="badge">${unread ? BADGE : ''}</span>
      </div>
      <div class="msg-thread-actions"><button class="msg-thread-actions__control artdeco-dropdown__trigger" data-card="${name}">…</button></div>
    </li>`;
  document.body.innerHTML = `<main>
    <button class="artdeco-pill artdeco-pill--choice${filterOn ? ' artdeco-pill--selected' : ''}" id="unread-chip">Unread</button>
    <ul>${li('Ann Lee', true)}${li('Cy Diaz', false)}${li('Bo Chen', true)}</ul><ul id="thread"></ul>
    <div class="artdeco-dropdown__content" id="menu" hidden><div role="button" class="msg-thread-actions__dropdown-option">Mark as unread</div></div></main>`;
  window.__opened = [];
  window.__markedUnread = [];
  window.__chipClicks = 0;
  const chip = document.getElementById('unread-chip');
  chip.addEventListener('click', () => { window.__chipClicks++; chip.classList.toggle('artdeco-pill--selected'); });
  const menu = document.getElementById('menu');
  let menuFor = null;
  document.querySelectorAll('button[data-card]').forEach(b => b.addEventListener('click', () => { menuFor = `card:${b.dataset.card}`; menu.hidden = false; }));
  menu.querySelector('[role="button"]').addEventListener('click', () => {
    window.__markedUnread.push(menuFor);
    // Marking unread through the thread menu brings the card's badge back.
    const badge = document.querySelector(`[data-conv="${menuFor}"] .badge`);
    if (badge) badge.innerHTML = BADGE;
    menu.hidden = true;
  });
  document.querySelectorAll('.msg-conversation-listitem__link').forEach((link) => {
    link.addEventListener('click', () => {
      const name = link.dataset.name;
      window.__opened.push(name);
      document.querySelector(`[data-conv="${name}"] .badge`).innerHTML = ''; // opening marks it read
      setTimeout(() => {
        document.getElementById('thread').innerHTML = `
          <div class="msg-thread-actions"><button class="msg-thread-actions__control artdeco-dropdown__trigger" aria-haspopup="true">…</button></div>` + THREADS[name].map(([sender, text]) => `
          <li class="msg-s-message-list__event">
            ${sender ? `<span class="msg-s-message-group__name">${sender}</span>` : ''}
            <p class="msg-s-event-listitem__body">${text}</p>
          </li>`).join('');
        document.querySelector('#thread .msg-thread-actions__control').addEventListener('click', () => { menuFor = name; menu.hidden = false; });
      }, 50);
    });
  });
}

let stored;
let focusRequests;
beforeEach(() => {
  stored = [];
  focusRequests = 0;
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'storeData') stored.push(msg);
    if (msg.action === 'focusTab') focusRequests++;
    cb && cb({ success: true });
  });
  renderInbox();
});
afterEach(() => {
  chrome.runtime.sendMessage.mockReset();
  delete document.visibilityState;
});

const playbook = (settings = {}) => ({ ...DEFAULT_PLAYBOOKS['pull-unread'], settings: { ...DEFAULT_PLAYBOOKS['pull-unread'].settings, delayMs: 1, ...settings } });
const run = async (params = {}, settings = {}) => {
  const engine = new PlaybookEngine(playbook(settings), registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging'), { delayMs: 1 }, { params });
  const result = await engine.run();
  return { engine, result };
};
const hidden = () => Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });

test('ships valid', () => {
  expect(validatePlaybook(DEFAULT_PLAYBOOKS['pull-unread'], { registries: DEFAULT_SELECTOR_REGISTRIES }).errors).toEqual([]);
});

test('opens only the unread conversations and stores each full thread', async () => {
  const { result } = await run();
  expect(window.__opened).toEqual(['Ann Lee', 'Bo Chen']);
  expect(result.processedCount).toBe(2);
  const records = stored.flatMap(m => m.data);
  expect(stored.every(m => m.collection === 'unread' && m.options.mergeKey === 'name')).toBe(true);
  const ann = records.find(r => r.name === 'Ann Lee');
  expect(ann.messages.map(m => m.text)).toEqual(['Hi Chris, are you free next week?', 'I could do Tuesday or Wednesday.']);
  expect(records.find(r => r.name === 'Bo Chen').messages.at(-1).text).toMatch(/deck/);
});

test('marks each one unread again through the open thread\'s menu, and checks it worked', async () => {
  const { engine } = await run();
  expect(window.__markedUnread).toEqual(['Ann Lee', 'Bo Chen']); // the thread menu, never a card's
  expect(engine.vars.restoredUnread).toBe(2);
  expect(engine.vars.notRestored).toBe(0);
  expect(document.querySelectorAll('.msg-conversation-listitem__unread-count')).toHaveLength(2);
});

test('a background tab that cannot be brought forward: nothing is opened', async () => {
  hidden();
  const { engine, result } = await run();
  expect(focusRequests).toBe(1);
  expect(window.__opened).toEqual([]);
  expect(stored).toEqual([]);
  expect(result.processedCount).toBe(0);
  expect(engine.vars.visible).toBe(false);
});

test('the Unread filter is turned on for the run and off again afterwards', async () => {
  await run();
  expect(window.__chipClicks).toBe(2);
  expect(document.getElementById('unread-chip').classList.contains('artdeco-pill--selected')).toBe(false);
});

test('a filter the user already had on is left on', async () => {
  renderInbox({ filterOn: true });
  await run();
  expect(window.__chipClicks).toBe(0);
  expect(document.getElementById('unread-chip').classList.contains('artdeco-pill--selected')).toBe(true);
});

test('dryRun lists unread conversations without opening any (and works in a background tab)', async () => {
  hidden();
  const { engine, result } = await run({ dryRun: 'true' });
  expect(window.__opened).toEqual([]);
  expect(stored).toEqual([]);
  expect(engine.vars.unreadNames).toEqual(['Ann Lee', 'Bo Chen']);
  expect(result.processedCount).toBe(0);
});

test('keepUnread can be turned off', async () => {
  await run({}, { keepUnread: false });
  expect(window.__markedUnread).toEqual([]);
});

test('only the first maxConversations in the list are looked at', async () => {
  await run({}, { maxConversations: 2, useUnreadFilter: false });
  expect(window.__opened).toEqual(['Ann Lee']); // Bo Chen is 3rd
});

test('the open thread\'s menu is found even with a menu on every conversation card (mark-as-other)', async () => {
  const { SelectorResolver } = await import('../src/content/selector-resolver.js');
  document.getElementById('thread').innerHTML = '<div class="msg-thread-actions"><button class="msg-thread-actions__control artdeco-dropdown__trigger" id="thread-menu">…</button></div>';
  const r = new SelectorResolver(registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging'));
  expect(r.findOne('threadOverflowButton').id).toBe('thread-menu');
  r.dispose();
});
