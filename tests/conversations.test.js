/**
 * AR-35: inbox conversations are found through the selector registry, so a
 * LinkedIn class rename is fixed with `fusenlink selectors push`.
 */
import { listConversations, findConversation, setConversationRegistry } from '../src/content/conversations.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';

const shipped = registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging');

const inbox = (cls = 'msg-conversation-listitem', nameCls = 'msg-conversation-listitem__participant-names') => `
  <ul>
    <li class="${cls}"><div class="msg-conversation-listitem__link"><span class="${nameCls}">Ann Lee</span></div></li>
    <li class="${cls}"><div class="msg-conversation-listitem__link"><span class="${nameCls}">Bo Chen</span></div></li>
  </ul>`;

beforeEach(() => setConversationRegistry(shipped));

test('lists conversations and finds one by name, case-insensitively', () => {
  document.body.innerHTML = inbox();
  expect(listConversations().map(c => c.name)).toEqual(['Ann Lee', 'Bo Chen']);
  const found = findConversation('bo chen');
  expect(found.link.className).toBe('msg-conversation-listitem__link');
});

test('the reply detector\'s former selectors are in the registry', () => {
  document.body.innerHTML = inbox('msg-conversation-card', 'x');
  document.querySelectorAll('.x').forEach(e => e.setAttribute('data-anonymize', 'person-name'));
  expect(listConversations().map(c => c.name)).toEqual(['Ann Lee', 'Bo Chen']);
});

test('a pushed registry is used: a renamed class is a selector fix, not a code change', () => {
  document.body.innerHTML = inbox('convo-v2', 'who-v2');
  expect(findConversation('Ann Lee')).toBeNull();
  setConversationRegistry({
    ...shipped,
    conversationItem: { strategies: [{ type: 'css', value: '.convo-v2' }] },
    conversationName: { strategies: [{ type: 'css', value: '.who-v2' }] }
  });
  expect(findConversation('Ann Lee')).not.toBeNull();
});
