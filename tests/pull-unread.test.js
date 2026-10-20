/**
 * pull-unread: open each unread conversation and store its full loaded
 * thread; read ones are left alone; dryRun only lists.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';
import { validatePlaybook } from '../src/shared/playbook-validator.js';

Element.prototype.scrollIntoView = jest.fn();
jest.setTimeout(20000);

const THREADS = {
  'Ann Lee': [['Ann Lee', 'Hi Chris, are you free next week?'], [null, 'I could do Tuesday or Wednesday.']],
  'Bo Chen': [['Chris Klaus', 'Thanks for the intro!'], ['Bo Chen', 'Of course. Here is the deck: https://x.test/deck']],
  'Cy Diaz': [['Cy Diaz', 'Old message']]
};

function renderInbox() {
  const li = (name, unread) => `
    <li class="msg-conversation-listitem">
      <div class="msg-conversation-listitem__link" data-name="${name}">
        <h3 class="msg-conversation-listitem__participant-names">${name}</h3>
        <time class="msg-conversation-listitem__time-stamp">10:2${unread ? 1 : 0} AM</time>
        ${unread ? '<span class="msg-conversation-listitem__unread-count">1</span>' : ''}
      </div>
      <div class="msg-thread-actions"><button class="msg-thread-actions__control artdeco-dropdown__trigger" data-card="${name}">…</button></div>
    </li>`;
  // One page-level dropdown, as LinkedIn renders it; it acts on whichever
  // menu opened it. The live page has a "..." per conversation card plus
  // one for the open thread (20 matched on 2026-10-20).
  document.body.innerHTML = `<main><ul>${li('Ann Lee', true)}${li('Cy Diaz', false)}${li('Bo Chen', true)}</ul><ul id="thread"></ul>
    <div class="artdeco-dropdown__content" id="menu" hidden><div role="button" class="msg-thread-actions__dropdown-option">Mark as unread</div></div></main>`;
  const menu = document.getElementById('menu');
  let menuFor = null;
  document.querySelectorAll('button[data-card]').forEach(b => b.addEventListener('click', () => { menuFor = b.dataset.card; menu.hidden = false; }));
  menu.querySelector('[role="button"]').addEventListener('click', () => { window.__markedUnread.push(menuFor); menu.hidden = true; });
  window.__opened = [];
  window.__markedUnread = [];
  document.querySelectorAll('.msg-conversation-listitem__link').forEach((link) => {
    link.addEventListener('click', () => {
      const name = link.dataset.name;
      window.__opened.push(name);
      setTimeout(() => {
        document.getElementById('thread').innerHTML = `
          <div class="msg-thread-actions"><button class="msg-thread-actions__control artdeco-dropdown__trigger" aria-haspopup="true">…</button></div>` + THREADS[name].map(([sender, text]) => `
          <li class="msg-s-message-list__event">
            ${sender ? `<span class="msg-s-message-group__name">${sender}</span>` : ''}
            <p class="msg-s-event-listitem__body">${text}</p>
          </li>`).join('');
        document.querySelector('#thread .msg-thread-actions__control').addEventListener('click', () => { menuFor = `thread:${name}`; menu.hidden = false; });
      }, 50);
    });
  });
}

let stored;
beforeEach(() => {
  stored = [];
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'storeData') stored.push(msg);
    cb && cb({ success: true });
  });
  renderInbox();
});
afterEach(() => chrome.runtime.sendMessage.mockReset());

const run = (params = {}) => {
  const engine = new PlaybookEngine(
    DEFAULT_PLAYBOOKS['pull-unread'],
    registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging'),
    { delayMs: 1 },
    { params }
  );
  return engine.run().then(result => ({ engine, result }));
};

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
  expect(ann.messages[0].sender).toBe('Ann Lee');
  expect(records.find(r => r.name === 'Bo Chen').messages.at(-1).text).toMatch(/deck/);
});

test('dryRun lists unread conversations without opening any', async () => {
  const { engine, result } = await run({ dryRun: 'true' });
  expect(window.__opened).toEqual([]);
  expect(stored).toEqual([]);
  expect(engine.vars.unreadNames).toEqual(['Ann Lee', 'Bo Chen']);
  expect(result.processedCount).toBe(0);
});

test('each opened conversation is marked unread again (keepUnread, default)', async () => {
  await run();
  expect(window.__markedUnread).toEqual(['Ann Lee', 'Bo Chen']);
});

test('keepUnread can be turned off', async () => {
  const pb = { ...DEFAULT_PLAYBOOKS['pull-unread'], settings: { ...DEFAULT_PLAYBOOKS['pull-unread'].settings, keepUnread: false } };
  const engine = new PlaybookEngine(pb, registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging'), { delayMs: 1 });
  await engine.run();
  expect(window.__markedUnread).toEqual([]);
});

test('only the first maxConversations in the list are looked at', async () => {
  const pb = { ...DEFAULT_PLAYBOOKS['pull-unread'], settings: { ...DEFAULT_PLAYBOOKS['pull-unread'].settings, maxConversations: 2 } };
  const engine = new PlaybookEngine(pb, registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging'), { delayMs: 1 });
  await engine.run();
  expect(window.__opened).toEqual(['Ann Lee']); // Bo Chen is 3rd
});

test('the open thread\'s menu is found even with a menu on every conversation card (mark-as-other)', async () => {
  const { SelectorResolver } = await import('../src/content/selector-resolver.js');
  document.getElementById('thread').innerHTML = '<div class="msg-thread-actions"><button class="msg-thread-actions__control artdeco-dropdown__trigger" id="thread-menu">…</button></div>';
  const r = new SelectorResolver(registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging'));
  expect(r.findOne('threadOverflowButton').id).toBe('thread-menu');
  r.dispose();
});
