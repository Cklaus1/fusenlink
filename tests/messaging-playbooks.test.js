/**
 * Tests for the compose-based messaging playbooks (message-person, intro-two)
 * against a fake LinkedIn messaging page: "New message" button, a To field
 * with a connections typeahead, a message box and a Send button.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';
import { DEFAULT_FRAGMENTS } from '../src/defaults/fragments.js';
import { getPanelRootForTests } from '../src/ui/ai-panel.js';

// jsdom can't produce trusted clicks; real-click enforcement is covered by
// tests/trusted-ui.test.js and the e2e smoke.
jest.mock('../src/shared/trusted-event.js', () => ({ isUserGesture: () => true }));

Element.prototype.scrollIntoView = jest.fn();
jest.setTimeout(20000);

const CONNECTIONS = ['Jane Doe', 'Sam Lee', 'Priya Patel'];
const registry = registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging');

let sent;      // [{ to: [...names], text }]
let prompts;   // titles of every prompt shown, in order

function renderMessagingPage() {
  sent = [];
  document.body.innerHTML = `
    <main>
      <a href="/messaging/compose/" aria-label="Compose a new message">New message</a>
      <section id="compose"></section>
    </main>`;
  document.querySelector('a[href="/messaging/compose/"]').addEventListener('click', (e) => {
    e.preventDefault();
    openCompose();
  });
}

function openCompose() {
  const compose = document.getElementById('compose');
  compose.innerHTML = `
    <div id="pills"></div>
    <input class="msg-connections-typeahead__search-field" placeholder="Type a name or multiple names">
    <ul id="results"></ul>
    <div class="msg-form__contenteditable" contenteditable="true" role="textbox"></div>
    <button class="msg-form__send-button" type="submit">Send</button>`;
  const recipients = [];
  const input = compose.querySelector('input');
  const results = compose.querySelector('#results');
  input.addEventListener('input', () => {
    const q = input.value.toLowerCase();
    // LinkedIn's typeahead answers asynchronously.
    setTimeout(() => {
      results.innerHTML = '';
      for (const name of CONNECTIONS.filter(n => q && n.toLowerCase().includes(q))) {
        const li = document.createElement('li');
        li.className = 'msg-connections-typeahead__search-result';
        li.textContent = name;
        li.addEventListener('click', () => {
          recipients.push(name);
          compose.querySelector('#pills').textContent = recipients.join(', ');
          input.value = '';
          results.innerHTML = '';
        });
        results.appendChild(li);
      }
    }, 50);
  });
  compose.querySelector('.msg-form__send-button').addEventListener('click', () => {
    const box = compose.querySelector('.msg-form__contenteditable');
    sent.push({ to: [...recipients], text: box.value ?? box.textContent });
  });
}

/**
 * Answer prompts as they appear. Each answer is {option, values?, expect?}:
 * fills the named inputs, optionally asserts prefilled values, clicks option.
 */
function answerPrompts(answers) {
  prompts = [];
  const queue = [...answers];
  const observer = new MutationObserver(() => {
    const host = document.querySelector('[data-fusenlink-ui="dialog"]');
    const root = getPanelRootForTests();
    const panel = host && root && root.getElementById('li-bulk-ai-panel');
    if (!panel || panel.dataset.answered) return;
    panel.dataset.answered = '1';
    prompts.push(panel.querySelector('h3').textContent);
    const answer = queue.shift();
    if (!answer) throw new Error(`Unexpected prompt: ${prompts[prompts.length - 1]}`);
    for (const [name, value] of Object.entries(answer.expect || {})) {
      expect(panel.querySelector(`[name="${name}"]`).value).toBe(value);
    }
    for (const [name, value] of Object.entries(answer.values || {})) {
      panel.querySelector(`[name="${name}"]`).value = value;
    }
    const btn = [...panel.querySelectorAll('button')].find(b => b.textContent === answer.option);
    setTimeout(() => btn.click(), 0);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return observer;
}

let aiRequests;
beforeEach(() => {
  aiRequests = [];
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'aiRequest') {
      aiRequests.push(msg);
      cb && cb({ parsed: { text: `AI draft for ${JSON.stringify(msg.input)}` } });
    } else if (cb) {
      cb({ success: true });
    }
  });
  renderMessagingPage();
});

afterEach(() => {
  chrome.runtime.sendMessage.mockReset();
});

async function run(playbookId, params = {}) {
  const engine = new PlaybookEngine(DEFAULT_PLAYBOOKS[playbookId], registry, {}, { params, fragments: DEFAULT_FRAGMENTS });
  const result = await engine.run();
  return { engine, result };
}

describe('message-person', () => {
  test('write it myself: finds the connection and sends the typed message', async () => {
    const obs = answerPrompts([
      { option: 'Write it myself', values: { person: 'jane' } },
      { option: 'Send', values: { message: 'Hi Jane, coffee next week?' } }
    ]);
    const { result } = await run('message-person');
    obs.disconnect();

    expect(sent).toEqual([{ to: ['Jane Doe'], text: 'Hi Jane, coffee next week?' }]);
    expect(result.processedCount).toBe(1);
    expect(aiRequests).toHaveLength(0);
  });

  test('draft with AI: sends the context to the AI and pre-fills the draft for editing', async () => {
    const obs = answerPrompts([
      { option: 'Draft with AI', values: { person: 'Priya' } },
      { option: 'Draft', values: { context: 'ask about her Series A' } },
      { option: 'Send', expect: { message: 'AI draft for {"recipient":"Priya Patel","context":"ask about her Series A"}' } }
    ]);
    await run('message-person');
    obs.disconnect();

    expect(aiRequests[0]).toMatchObject({ aiType: 'draft_message', input: { recipient: 'Priya Patel' } });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(['Priya Patel']);
  });

  test('--param person pre-fills the name field', async () => {
    const obs = answerPrompts([
      { option: 'Write it myself', expect: { person: 'Sam Lee' } },
      { option: 'Cancel' }
    ]);
    await run('message-person', { person: 'Sam Lee' });
    obs.disconnect();
    expect(sent).toHaveLength(0);
  });

  test('stops without sending when no connection matches', async () => {
    const obs = answerPrompts([
      { option: 'Write it myself', values: { person: 'Nobody Here' } },
      { option: 'OK' }
    ]);
    const { result } = await run('message-person');
    obs.disconnect();

    expect(prompts[1]).toBe("Couldn't continue");
    expect(sent).toHaveLength(0);
    expect(result.processedCount).toBe(0);
  });

  test('cancel at review sends nothing', async () => {
    const obs = answerPrompts([
      { option: 'Write it myself', values: { person: 'Jane' } },
      { option: 'Cancel', values: { message: 'not this' } }
    ]);
    await run('message-person');
    obs.disconnect();
    expect(sent).toHaveLength(0);
  });
});

describe('intro-two', () => {
  test('adds both people to one message and sends the intro', async () => {
    const obs = answerPrompts([
      { option: 'Write it myself', values: { person1: 'Jane', person2: 'Sam' } },
      { option: 'Send', values: { message: 'Jane, meet Sam. Sam, meet Jane.' } }
    ]);
    const { result } = await run('intro-two');
    obs.disconnect();

    expect(sent).toEqual([{ to: ['Jane Doe', 'Sam Lee'], text: 'Jane, meet Sam. Sam, meet Jane.' }]);
    expect(result.processedCount).toBe(1);
  });

  test('draft with AI uses the intro prompt with both people and the context', async () => {
    const obs = answerPrompts([
      { option: 'Draft with AI', values: { person1: 'Jane', person2: 'Priya' } },
      { option: 'Draft', values: { context: 'both building dev tools' } },
      { option: 'Send' }
    ]);
    await run('intro-two');
    obs.disconnect();

    expect(aiRequests[0]).toMatchObject({
      aiType: 'draft_intro',
      input: { person1: 'Jane Doe', person2: 'Priya Patel', context: 'both building dev tools' }
    });
    expect(sent[0].to).toEqual(['Jane Doe', 'Priya Patel']);
    expect(sent[0].text).toContain('AI draft for');
  });

  test('stops before sending if the second person is not a connection', async () => {
    const obs = answerPrompts([
      { option: 'Write it myself', values: { person1: 'Jane', person2: 'Stranger' } },
      { option: 'OK' }
    ]);
    await run('intro-two');
    obs.disconnect();
    expect(sent).toHaveLength(0);
  });
});

describe('ai-draft-post topic input', () => {
  test('the typed topic (not the button label) reaches the AI', async () => {
    const obs = answerPrompts([
      { option: 'Draft It', values: { topic: 'lessons from our first 100 customers' } },
      { option: 'Cancel' }
    ]);
    const engine = new PlaybookEngine(DEFAULT_PLAYBOOKS['ai-draft-post'], registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.feed'), {});
    await engine.run();
    obs.disconnect();
    expect(aiRequests[0]).toMatchObject({ aiType: 'draft_post', input: 'lessons from our first 100 customers' });
  });
});
