/**
 * The Review Queue's two playbooks against a fake LinkedIn inbox:
 * prepare-replies drafts unread conversations into the queue (thread link,
 * drafts, category, star) and marks each unread again, never sending;
 * send-queued-reply types and sends (or archives) in the open thread only
 * after checking its title is the person's name.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { DEFAULT_FRAGMENTS } from '../src/defaults/fragments.js';
import { registryFor } from '../src/shared/registries.js';
import { validatePlaybook } from '../src/shared/playbook-validator.js';

Element.prototype.scrollIntoView = jest.fn();
jest.setTimeout(60000);

const registry = registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging');
const BADGE = '<span class="msg-conversation-listitem__unread-count">1</span>';
const THREADS = { 'Ann Lee': 'Loved your accelerator talk!', 'Promo Co': 'Download our guide', 'Bo Chen': 'Any startups hiring?', 'Cold Co': 'We sell leads' };
const SPONSORED = 'Promo Co';

let stored, sent, markedUnread, labeled, starClicks, archived;
let ai = {};

function threadHtml(name, title = name) {
  return `<h2 class="msg-entity-lockup__entity-title">${title}</h2>
    <button class="artdeco-button" id="star" aria-label="Star conversation">★</button>
    <div class="msg-thread-actions"><button class="msg-thread-actions__control artdeco-dropdown__trigger" id="thread-menu">…</button></div>
    <ul><li class="msg-s-message-list__event"><span class="msg-s-message-group__name">${name}</span><p class="msg-s-event-listitem__body">${THREADS[name] || 'Hi'}</p></li></ul>
    ${name === SPONSORED ? '' : '<div class="msg-form"><div class="msg-form__contenteditable" contenteditable="true" role="textbox" id="box"></div><button class="msg-form__send-button" id="send">Send</button></div>'}`;
}

function wireThread(name) {
  document.getElementById('send')?.addEventListener('click', () => sent.push({ to: name, text: document.getElementById('box').textContent }));
  document.getElementById('star')?.addEventListener('click', () => starClicks.push(name));
  document.getElementById('thread-menu')?.addEventListener('click', () => { document.getElementById('menu').hidden = false; window.__menuFor = name; });
}

function renderInbox() {
  stored = []; sent = []; markedUnread = []; labeled = []; starClicks = []; archived = [];
  const li = name => `<li class="msg-conversation-listitem" data-conv="${name}"><div class="msg-conversation-listitem__link" data-name="${name}"><h3 class="msg-conversation-listitem__participant-names">${name}</h3><span class="badge">${BADGE}</span></div></li>`;
  document.body.innerHTML = `<main>
    <button class="artdeco-pill artdeco-pill--choice" id="chip">Unread</button>
    <ul id="list">${Object.keys(THREADS).map(li).join('')}</ul><section id="pane"></section>
    <div class="artdeco-dropdown__content" id="menu" hidden>
      <div role="button" class="msg-thread-actions__dropdown-option" id="m-jobs">Label as Jobs</div>
      <div role="button" class="msg-thread-actions__dropdown-option" id="m-unread">Mark as unread</div>
      <div role="button" class="msg-thread-actions__dropdown-option" id="m-archive">Archive</div>
    </div></main>`;
  const chip = document.getElementById('chip');
  chip.addEventListener('click', () => chip.classList.toggle('artdeco-pill--selected'));
  const menu = document.getElementById('menu');
  const hide = () => { menu.hidden = true; };
  document.getElementById('m-jobs').addEventListener('click', () => { labeled.push(window.__menuFor); hide(); });
  document.getElementById('m-archive').addEventListener('click', () => { archived.push(window.__menuFor); hide(); });
  document.getElementById('m-unread').addEventListener('click', () => {
    markedUnread.push(window.__menuFor);
    const b = document.querySelector(`[data-conv="${window.__menuFor}"] .badge`);
    if (b) b.innerHTML = BADGE;
    hide();
  });
  document.getElementById('list').addEventListener('click', (e) => {
    const link = e.target.closest('.msg-conversation-listitem__link');
    if (!link) return;
    const name = link.dataset.name;
    link.querySelector('.badge').innerHTML = '';
    history.replaceState({}, '', `/messaging/thread/${encodeURIComponent(name)}/`);
    setTimeout(() => { document.getElementById('pane').innerHTML = threadHtml(name); wireThread(name); }, 30);
  });
}

beforeEach(() => {
  ai = {
    'Ann Lee': { summary: 'Heard your talk', category: 'networking', star: 0.9, categoryConfidence: 0.8 },
    'Bo Chen': { summary: 'Wants a job', category: 'job_seeker', categoryConfidence: 0.95, star: 0 },
    'Cold Co': { summary: 'Cold pitch', category: 'pitch', categoryConfidence: 0.95, star: 0, noReply: true, autoArchive: true }
  };
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'aiRequest') {
      const a = ai[msg.input.name] || { summary: 'x', category: 'other' };
      if (a.noReply) return cb && cb({ parsed: { ...a, options: [], recent: msg.input.messages } });
      return cb && cb({ parsed: { ...a, options: [{ text: 'Appreciate you listening, what are you building in the accelerator?', confidence: 0.7 }], recent: msg.input.messages } });
    }
    if (msg.action === 'storeData') stored.push(msg);
    if (msg.action === 'focusTab') return cb && cb({ success: true });
    cb && cb({ success: true });
  });
  history.replaceState({}, '', '/messaging/');
});
afterEach(() => chrome.runtime.sendMessage.mockReset());

const engine = (id, settings = {}, params = {}) => new PlaybookEngine(
  { ...DEFAULT_PLAYBOOKS[id], settings: { ...DEFAULT_PLAYBOOKS[id].settings, delayMs: 1, ...settings } },
  registry, { delayMs: 1 }, { params, fragments: DEFAULT_FRAGMENTS });

test.each(['prepare-replies', 'send-queued-reply'])('%s ships valid', (id) => {
  expect(validatePlaybook(DEFAULT_PLAYBOOKS[id], { registries: DEFAULT_SELECTOR_REGISTRIES })).toMatchObject({ errors: [], warnings: [] });
  expect(DEFAULT_PLAYBOOKS['send-queued-reply'].hidden).toBe(true);
});

describe('prepare-replies', () => {
  test('queues a draft per unread conversation with its thread link, keeps each unread, sends nothing', async () => {
    renderInbox();
    const result = await engine('prepare-replies').run();
    const queued = stored.filter(m => m.collection === 'replyQueue').flatMap(m => m.data).filter(d => d.status === 'pending');
    expect(queued).toEqual([expect.objectContaining({
      name: 'Ann Lee', status: 'pending', summary: 'Heard your talk', category: 'networking', starred: true,
      threadUrl: expect.stringContaining('/messaging/thread/Ann%20Lee/'),
      options: [expect.objectContaining({ text: expect.stringMatching(/the accelerator/) })],
      messages: [{ sender: 'Ann Lee', text: 'Loved your accelerator talk!' }]
    })]);
    expect(stored.every(m => m.collection !== 'replyQueue' || m.options.mergeKey === 'name')).toBe(true);
    expect(sent).toEqual([]);
    expect(starClicks).toEqual(['Ann Lee']);   // auto-star
    expect(labeled).toEqual(['Bo Chen']);       // confident job request: Jobs, not queued
    expect(markedUnread).toEqual(expect.arrayContaining(['Ann Lee', 'Promo Co', 'Bo Chen']));
    expect(result).toMatchObject({ processedCount: 1, skippedCount: 1 }); // Promo Co: sponsored, no reply box
    // Cold Co: archived without asking, listed as auto-archived, not left unread.
    expect(archived).toEqual(['Cold Co']);
    const cold = stored.filter(m => m.collection === 'replyQueue').flatMap(m => m.data).find(d => d.name === 'Cold Co');
    expect(cold).toMatchObject({ status: 'archived', autoArchived: true });
    expect(markedUnread).not.toContain('Cold Co');
  });
});

test('an open chat bubble (LinkedIn\'s overlay) never mixes its messages into the thread being read (Nov 12: another person\'s thread ended up in two queue entries)', async () => {
  renderInbox();
  document.body.insertAdjacentHTML('beforeend', `<aside id="msg-overlay"><div class="msg-overlay-conversation-bubble"><ul>
    <li class="msg-s-message-list__event"><span class="msg-s-message-group__name">Other Person</span><p class="msg-s-event-listitem__body">Booked!</p></li></ul></div></aside>`);
  await engine('prepare-replies').run();
  const queued = stored.filter(m => m.collection === 'replyQueue').flatMap(m => m.data);
  expect(queued[0].messages).toEqual([{ sender: 'Ann Lee', text: 'Loved your accelerator talk!' }]);
});

describe('send-queued-reply', () => {
  const openThread = (name, title) => {
    renderInbox();
    history.replaceState({}, '', '/messaging/thread/x/');
    document.getElementById('pane').innerHTML = threadHtml(name, title);
    wireThread(name);
  };

  test('sends the approved text in the open thread', async () => {
    openThread('Ann Lee');
    const result = await engine('send-queued-reply', {}, { name: 'Ann Lee', text: 'Tuesday works.', mode: 'send' }).run();
    expect(result).toMatchObject({ processedCount: 1 });
    expect(result.error).toBeUndefined();
    expect(sent).toEqual([{ to: 'Ann Lee', text: 'Tuesday works.' }]);
  });

  test('a thread whose title isn\'t the person: nothing typed, nothing sent, a clear error', async () => {
    openThread('Ann Lee', 'Someone Else');
    const result = await engine('send-queued-reply', {}, { name: 'Ann Lee', text: 'Tuesday works.', mode: 'send' }).run();
    expect(result).toMatchObject({ errorCode: 'wrong_thread', processedCount: 0 });
    expect(sent).toEqual([]);
    expect(document.getElementById('box').textContent).toBe('');
  });

  test('archive mode archives through the thread menu and types nothing', async () => {
    openThread('Ann Lee');
    const result = await engine('send-queued-reply', {}, { name: 'Ann Lee', mode: 'archive' }).run();
    expect(result).toMatchObject({ processedCount: 1 });
    expect(archived).toEqual(['Ann Lee']);
    expect(sent).toEqual([]);
  });
});
