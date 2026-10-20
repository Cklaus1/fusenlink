/**
 * Finding inbox conversations by participant name, through the
 * `linkedin.messaging` selector registry (AR-35). The inbox panel's
 * Star/Reply/Move buttons, the bulk queue and the reply detector each had
 * their own hard-coded LinkedIn class names; a class rename broke all three
 * with no `fusenlink selectors push` fix.
 */

import { SelectorResolver } from './selector-resolver.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../defaults/selectors.js';
import { registryFor } from '../shared/registries.js';
import { withAutoRun } from '../shared/auto-run.js';

let registry = registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.messaging');

/** The content script passes the stored (live-editable) registry here. */
export function setConversationRegistry(reg) {
  if (reg) registry = reg;
}

function withResolver(fn) {
  const resolver = new SelectorResolver(registry);
  try { return fn(resolver); } finally { resolver.dispose(); }
}

/** Display name of a conversation card ('' when none). */
function nameOf(resolver, card) {
  return (resolver.findOne('conversationName', { scopeElement: card })?.textContent || '').trim();
}

/**
 * Conversation cards in the inbox sidebar with their participant names.
 * @returns {Array<{card: Element, name: string}>}
 */
export function listConversations() {
  return withResolver((r) => r.findAll('conversationItem')
    .map(card => ({ card, name: nameOf(r, card) }))
    .filter(c => c.name));
}

/**
 * Participant name elements, for layouts with no card wrapper.
 * @returns {Element[]}
 */
export function listParticipantNameElements() {
  return withResolver(r => r.findAll('conversationName'));
}

/**
 * @param {string} name - participant name, case-insensitive
 * @returns {{card: Element, link: Element}|null}
 */
export function findConversation(name) {
  const target = String(name || '').trim().toLowerCase();
  return withResolver((r) => {
    const card = r.findAll('conversationItem').find(c => nameOf(r, c).toLowerCase() === target);
    if (!card) return null;
    return { card, link: r.findOne('conversationLink', { scopeElement: card }) || card };
  });
}

/**
 * Open a conversation by name and hand off to `playbookId` on its thread
 * page. Returns false when the name isn't in the sidebar.
 * @param {string} name
 * @param {string} playbookId
 * @param {(url: string) => void} navigateTo
 */
export async function openConversationAndRun(name, playbookId, navigateTo) {
  const found = findConversation(name);
  if (!found) return false;
  const before = location.href;
  found.link.click();
  // Poll for the SPA's URL change (up to 3 s), then reload with the hand-off.
  const started = Date.now();
  while (Date.now() - started < 3000) {
    if (location.href !== before && /\/messaging\/thread\//.test(location.href)) break;
    await new Promise(r => setTimeout(r, 100));
  }
  navigateTo(await withAutoRun(location.href, playbookId));
  return true;
}
