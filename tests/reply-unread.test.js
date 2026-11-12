/**
 * reply-unread: for each unread conversation, the AI drafts up to five
 * replies; the user picks one (and may edit it), writes their own, skips, or
 * stops. The fixture follows the live page (probed 2026-10-31): an Unread
 * filter chip, conversation cards, the open thread's title, composer and Send
 * button, a sponsored InMail with no composer, and a pop-up chat window with
 * its own composer — which must never get the reply.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';
import { validatePlaybook } from '../src/shared/playbook-validator.js';
import { getPanelRootForTests } from '../src/ui/ai-panel.js';
import { DEFAULT_FRAGMENTS } from '../src/defaults/fragments.js';

jest.mock('../src/shared/trusted-event.js', () => ({ isUserGesture: () => true }));
Element.prototype.scrollIntoView = jest.fn();
jest.setTimeout(30000);

const playbook = DEFAULT_PLAYBOOKS['reply-unread'];
const BADGE = '<span class="msg-conversation-listitem__unread-count">1</span>';
const THREADS = {
  'Ann Lee': [['Ann Lee', 'Are you free for a call next week?']],
  'Promo Co': [['Promo Co', 'Download our guide!']],
  'Bo Chen': [['Bo Chen', 'Can you repost my launch?']],
  'Cy Diaz': [['Cy Diaz', 'Old news']]
};
const SPONSORED = 'Promo Co';

let sent;        // [{to, text}] from the thread composer
let overlaySent; // sends from the pop-up chat window (must stay empty)
let markedUnread;
let labeled;
let labelRemovesFromList = false;
let boJobConfidence = 0; // how sure the mocked AI is that Bo Chen wants a job
let starScores = {};      // the mocked AI's star rating per name
let starredThreads;       // threads already starred on "LinkedIn"
let starClicks;
let stored;
let aiRequests;
let titleOverride = null;

function renderInbox(unread = ['Ann Lee', 'Promo Co', 'Bo Chen']) {
  sent = []; overlaySent = []; markedUnread = []; labeled = [];
  const li = name => `
    <li class="msg-conversation-listitem" data-conv="${name}">
      <div class="msg-conversation-listitem__link" data-name="${name}">
        <h3 class="msg-conversation-listitem__participant-names">${name}</h3>
        <time class="msg-conversation-listitem__time-stamp">10:21 AM</time>
        <span class="badge">${unread.includes(name) ? BADGE : ''}</span>
      </div>
    </li>`;
  document.body.innerHTML = `
    <div class="msg-overlay-conversation-bubble">
      <div class="msg-form__contenteditable" contenteditable="true" role="textbox" id="overlay-box"></div>
      <button class="msg-form__send-button" id="overlay-send">Send</button>
    </div>
    <main>
      <button class="artdeco-pill artdeco-pill--choice" id="unread-chip">Unread</button>
      <ul id="list">${Object.keys(THREADS).map(li).join('')}</ul>
      <section id="pane"></section>
      <div class="artdeco-dropdown__content" id="menu" hidden><div role="button" class="msg-thread-actions__dropdown-option">Label as Jobs</div><div role="button" class="msg-thread-actions__dropdown-option" id="mark-unread">Mark as unread</div></div>
    </main>`;
  const chip = document.getElementById('unread-chip');
  const applyFilter = () => {
    for (const card of document.querySelectorAll('[data-conv]')) {
      card.hidden = false;
      if (chip.classList.contains('artdeco-pill--selected') && !card.querySelector('.msg-conversation-listitem__unread-count')) card.remove();
    }
  };
  chip.addEventListener('click', () => { chip.classList.toggle('artdeco-pill--selected'); applyFilter(); });
  document.getElementById('overlay-send').addEventListener('click', () => overlaySent.push(document.getElementById('overlay-box').textContent));
  const menu = document.getElementById('menu');
  let open = null;
  menu.querySelector('[role="button"]:not(#mark-unread)').addEventListener('click', () => {
    labeled.push(open);
    menu.hidden = true;
    if (labelRemovesFromList) document.querySelector(`[data-conv="${open}"]`)?.remove();
  });
  menu.querySelector('#mark-unread').addEventListener('click', () => {
    markedUnread.push(open);
    const card = document.querySelector(`[data-conv="${open}"] .badge`);
    if (card) card.innerHTML = BADGE;
    menu.hidden = true;
  });
  document.getElementById('list').addEventListener('click', (e) => {
    const link = e.target.closest('.msg-conversation-listitem__link');
    if (!link) return;
    open = link.dataset.name;
    link.querySelector('.badge').innerHTML = ''; // opening marks it read
    setTimeout(() => {
      const composer = open === SPONSORED ? '' : `
        <div class="msg-form"><div class="msg-form__contenteditable" contenteditable="true" role="textbox" id="box"></div>
        <button class="msg-form__send-button" id="send">Send</button></div>`;
      document.getElementById('pane').innerHTML = `
        <h2 class="msg-entity-lockup__entity-title">${titleOverride || open}</h2>
        <button class="artdeco-button" id="star" aria-label="${starredThreads.has(open) ? 'Unstar' : 'Star'} conversation">★</button>
        <div class="msg-thread-actions"><button class="msg-thread-actions__control artdeco-dropdown__trigger" id="thread-menu">…</button></div>
        <ul>${THREADS[open].map(([s, t]) => `<li class="msg-s-message-list__event"><span class="msg-s-message-group__name">${s}</span><p class="msg-s-event-listitem__body">${t}</p></li>`).join('')}</ul>
        ${composer}`;
      document.getElementById('thread-menu').addEventListener('click', () => { menu.hidden = false; });
      document.getElementById('star').addEventListener('click', (e) => {
        starClicks.push(open);
        if (starredThreads.has(open)) starredThreads.delete(open); else starredThreads.add(open);
        e.currentTarget.setAttribute('aria-label', `${starredThreads.has(open) ? 'Unstar' : 'Star'} conversation`);
      });
      document.getElementById('send')?.addEventListener('click', () => {
        sent.push({ to: open, text: document.getElementById('box').textContent });
        document.getElementById('box').textContent = '';
        applyFilter(); // an answered thread leaves the Unread list
      });
    }, 50);
  });
}

const OPTIONS = [
  { intent: 'Propose a time', text: 'Happy to — how about Tuesday at 10?', confidence: 0.6, rawConfidence: 0.6, why: 'They asked for a call' },
  { intent: 'Ask what about', text: 'Sure, what would you like to cover?', confidence: 0.3, rawConfidence: 0.3, why: '' },
  { intent: 'Decline', text: 'Thanks, but my calendar is full.', confidence: 0.1, rawConfidence: 0.1, why: '' }
];

/** Answer each reply dialog: {pick?: '0'..|'own', text?: string, option: 'Send'|'Skip'|'Stop'}. */
function answerDialogs(answers) {
  const queue = [...answers];
  const shown = [];
  const observer = new MutationObserver(() => {
    const root = getPanelRootForTests();
    const panel = root && root.getElementById('li-bulk-ai-panel');
    if (!panel || panel.dataset.answered) return;
    panel.dataset.answered = '1';
    shown.push(panel.querySelector('h3').textContent);
    const a = queue.shift();
    if (!a) throw new Error(`Unexpected dialog: ${shown.at(-1)}`);
    if (a.pick) panel.querySelector(`input[name="fl-reply-choice"][value="${a.pick}"]`).click();
    if (a.text !== undefined) panel.querySelector('[name="replyText"]').value = a.text;
    const btn = [...panel.querySelectorAll('button')].find(b => b.textContent === a.option);
    setTimeout(() => btn.click(), 0);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return { observer, shown };
}

beforeEach(() => {
  stored = []; aiRequests = []; titleOverride = null; labelRemovesFromList = false; boJobConfidence = 0;
  starScores = {}; starredThreads = new Set(); starClicks = [];
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'aiRequest') {
      aiRequests.push(msg);
      cb && cb({ parsed: { summary: 'They want a call', category: msg.input.name === 'Bo Chen' ? 'job_seeker' : 'networking', categoryConfidence: msg.input.name === 'Bo Chen' ? boJobConfidence : 0.9, star: starScores[msg.input.name] ?? 0, options: OPTIONS, recent: msg.input.messages } });
    } else {
      if (msg.action === 'storeData') stored.push(msg);
      cb && cb({ success: true });
    }
  });
  renderInbox();
});
afterEach(() => chrome.runtime.sendMessage.mockReset());

const run = (settings = {}) => new PlaybookEngine(
  { ...playbook, settings: { ...playbook.settings, delayMs: 1, ...settings } },
  registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging'), { delayMs: 1 }, { fragments: DEFAULT_FRAGMENTS }
).run();
const feedback = () => stored.filter(m => m.collection === 'replyFeedback').flatMap(m => m.data);

test('ships valid', () => {
  expect(validatePlaybook(playbook, { registries: DEFAULT_SELECTOR_REGISTRIES })).toMatchObject({ errors: [], warnings: [] });
});

test('send an edited draft, skip one, pass over a sponsored message; the pop-up chat is never used', async () => {
  const { observer, shown } = answerDialogs([
    { pick: '1', text: 'Sure! What would you like to cover?', option: 'Send' }, // Ann: option 2, edited
    { option: 'Skip' } // Bo
  ]);
  const result = await run();
  observer.disconnect();

  expect(shown.map(t => t.split(' (')[0])).toEqual(['Ann Lee', 'Bo Chen']);
  expect(shown[0]).toBe('Ann Lee (1/10) · They want a call'); // one line: name, count, summary
  expect(sent).toEqual([{ to: 'Ann Lee', text: 'Sure! What would you like to cover?' }]);
  expect(overlaySent).toEqual([]);
  expect(document.getElementById('overlay-box').textContent).toBe('');
  // Sponsored: no AI call, left unread. Bo: skipped, unread again.
  expect(aiRequests.map(r => r.input.name)).toEqual(['Ann Lee', 'Bo Chen']);
  expect(markedUnread).toEqual(['Promo Co', 'Bo Chen']);
  expect(result).toMatchObject({ processedCount: 1, skippedCount: 2 });
  expect(feedback()).toEqual([
    expect.objectContaining({ name: 'Ann Lee', choice: '1', sent: 'Sure! What would you like to cover?', options: OPTIONS }),
    expect.objectContaining({ name: 'Bo Chen', choice: 'skip' })
  ]);
  // The Unread filter was on only for the run.
  expect(document.getElementById('unread-chip').classList.contains('artdeco-pill--selected')).toBe(false);
});

test('write my own: the editor starts empty and the choice is recorded as own', async () => {
  const { observer } = answerDialogs([
    { pick: 'own', text: 'Call me Monday.', option: 'Send' },
    { option: 'Stop' }
  ]);
  await run();
  observer.disconnect();
  expect(sent).toEqual([{ to: 'Ann Lee', text: 'Call me Monday.' }]);
  expect(feedback()[0]).toMatchObject({ choice: 'own', sent: 'Call me Monday.' });
});

test('Stop ends the run: the open conversation is left unread, nothing more is drafted, no skip is learned', async () => {
  const { observer, shown } = answerDialogs([{ option: 'Stop' }]);
  const result = await run();
  observer.disconnect();
  expect(shown).toHaveLength(1);
  expect(sent).toEqual([]);
  expect(markedUnread).toEqual(['Ann Lee']);
  expect(aiRequests).toHaveLength(1);
  expect(feedback()).toEqual([]);
  expect(result.processedCount).toBe(0);
});

test('a thread whose title is not the conversation opened is never drafted or sent', async () => {
  titleOverride = 'Someone Else';
  const { observer, shown } = answerDialogs([]);
  const result = await run();
  observer.disconnect();
  expect(shown).toEqual([]);
  expect(aiRequests).toEqual([]);
  expect(sent).toEqual([]);
  expect(result.skippedCount).toBe(3);
});

test('an AI failure still lets the user write their own reply', async () => {
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'aiRequest') return cb && cb({ error: 'HTTP 401' });
    if (msg.action === 'storeData') stored.push(msg);
    cb && cb({ success: true });
  });
  const { observer } = answerDialogs([
    { text: 'Yes, Tuesday works.', option: 'Send' },
    { option: 'Stop' }
  ]);
  await run();
  observer.disconnect();
  expect(sent).toEqual([{ to: 'Ann Lee', text: 'Yes, Tuesday works.' }]);
  expect(feedback()[0]).toMatchObject({ choice: 'own' });
});

describe('Label as Jobs', () => {
  test.each([
    ['the conversation stays in the list', false],
    ['the label takes it out of the list', true]
  ])('files it under Jobs, keeps it unread, records it, and goes on to the next (%s)', async (_, removes) => {
    labelRemovesFromList = removes;
    const { observer, shown } = answerDialogs([
      { option: 'Label as Jobs' }, // Ann
      { option: 'Label as Jobs' }, // Bo
      { option: 'Stop' }
    ].slice(0, 2));
    const result = await run();
    observer.disconnect();
    expect(shown.map(t => t.split(' (')[0])).toEqual(['Ann Lee', 'Bo Chen']);
    expect(labeled).toEqual(['Ann Lee', 'Bo Chen']);
    expect(markedUnread).toEqual(expect.arrayContaining(['Ann Lee', 'Bo Chen']));
    expect(sent).toEqual([]);
    expect(feedback()).toEqual([
      expect.objectContaining({ name: 'Ann Lee', choice: 'jobs', category: 'networking' }),
      expect.objectContaining({ name: 'Bo Chen', choice: 'jobs', category: 'job_seeker' })
    ]);
    expect(result.processedCount).toBe(0);
  });

  test('the dialog suggests it for a job request', async () => {
    let hint = null;
    const { observer } = answerDialogs([{ option: 'Skip' }, { option: 'Stop' }]);
    const watch = new MutationObserver(() => {
      const root = getPanelRootForTests();
      const h = root && root.querySelector('[data-hint="jobs"]');
      if (h) hint = h.textContent;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    await run();
    observer.disconnect(); watch.disconnect();
    expect(hint).toMatch(/Looks like a job request/); // Bo is classified job_seeker
  });
});

describe('automatic Label as Jobs', () => {
  test('a confident job request is labeled without a dialog, kept unread and recorded as automatic', async () => {
    boJobConfidence = 0.95;
    const { observer, shown } = answerDialogs([{ option: 'Skip' }]); // Ann only
    const result = await run();
    observer.disconnect();
    expect(shown.map(t => t.split(' (')[0])).toEqual(['Ann Lee']);
    expect(labeled).toEqual(['Bo Chen']);
    expect(markedUnread).toContain('Bo Chen');
    expect(feedback().find(f => f.name === 'Bo Chen')).toMatchObject({ choice: 'jobs', auto: true, categoryConfidence: 0.95 });
    expect(result).toMatchObject({ processedCount: 0 });
  });

  test('below the threshold it asks, as before', async () => {
    boJobConfidence = 0.7;
    const { observer, shown } = answerDialogs([{ option: 'Skip' }, { option: 'Skip' }]);
    await run();
    observer.disconnect();
    expect(shown.map(t => t.split(' (')[0])).toEqual(['Ann Lee', 'Bo Chen']);
    expect(labeled).toEqual([]);
  });

  test('only job requests: a confident other category still asks', async () => {
    // Ann is 'networking' at 0.9.
    const { observer, shown } = answerDialogs([{ option: 'Stop' }]);
    await run();
    observer.disconnect();
    expect(shown.map(t => t.split(' (')[0])).toEqual(['Ann Lee']);
    expect(labeled).toEqual([]);
  });

  test('autoLabelJobsAt: 0 turns it off', async () => {
    boJobConfidence = 0.99;
    const { observer, shown } = answerDialogs([{ option: 'Skip' }, { option: 'Skip' }]);
    await run({ autoLabelJobsAt: 0 });
    observer.disconnect();
    expect(shown).toHaveLength(2);
    expect(labeled).toEqual([]);
  });
});

describe('auto-star', () => {
  test('a conversation rated likely to be starred is starred, then the dialog shows it and asks as usual', async () => {
    starScores = { 'Ann Lee': 0.9 };
    let hint = null;
    const watch = new MutationObserver(() => {
      const h = getPanelRootForTests()?.querySelector('[data-hint="starred"]');
      if (h) hint = h.textContent;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    const { observer, shown } = answerDialogs([{ option: 'Skip' }, { option: 'Stop' }]);
    const result = await run();
    observer.disconnect(); watch.disconnect();
    expect(starClicks).toEqual(['Ann Lee']);
    expect(starredThreads.has('Ann Lee')).toBe(true);
    expect(shown[0]).toMatch(/^Ann Lee/);
    expect(hint).toMatch(/Starred/);
    expect(result).toMatchObject({ processedCount: 0 });
  });

  test('an already-starred thread is never clicked (the star is a toggle)', async () => {
    starScores = { 'Ann Lee': 0.95 };
    starredThreads.add('Ann Lee');
    const { observer } = answerDialogs([{ option: 'Stop' }]);
    await run();
    observer.disconnect();
    expect(starClicks).toEqual([]);
    expect(starredThreads.has('Ann Lee')).toBe(true);
  });

  test('below the threshold, or with autoStarAt 0, nothing is starred', async () => {
    starScores = { 'Ann Lee': 0.6 };
    let a = answerDialogs([{ option: 'Stop' }]);
    await run();
    a.observer.disconnect();
    expect(starClicks).toEqual([]);
    renderInbox();
    starScores = { 'Ann Lee': 0.99 };
    a = answerDialogs([{ option: 'Stop' }]);
    await run({ autoStarAt: 0 });
    a.observer.disconnect();
    expect(starClicks).toEqual([]);
  });
});
