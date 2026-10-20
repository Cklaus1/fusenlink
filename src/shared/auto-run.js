/**
 * Single-use tokens for handing a playbook run across a page navigation.
 *
 * The inbox-analysis panel and the bulk queue navigate to a thread with
 * `?__fl-run=<token>` so the thread page's content script can start a
 * playbook. The URL carries a random token, never a playbook id: anyone can
 * put a query param in a link, but only extension contexts can write the
 * token → playbook mapping in chrome.storage.local (page scripts can't read
 * or write extension storage). Tokens are single-use, expire after 60 s, and
 * only map to the hand-off playbooks below.
 */
import { STORAGE_KEYS } from './constants.js';

export const AUTO_RUN_PARAM = '__fl-run';

// Playbooks that may be started across a navigation. Each acts on the one
// thread the user picked in the inbox-analysis panel.
export const AUTO_RUN_ALLOWLIST = ['star-thread', 'mark-as-other', 'draft-reply'];

const STORAGE_KEY = STORAGE_KEYS.AUTO_RUN_TOKENS;
const TOKEN_TTL_MS = 60 * 1000;

function readTokens() {
  return new Promise(resolve =>
    chrome.storage.local.get(STORAGE_KEY, r => resolve((r && r[STORAGE_KEY]) || {})));
}

function writeTokens(tokens) {
  return new Promise(resolve => chrome.storage.local.set({ [STORAGE_KEY]: tokens }, resolve));
}

function prune(tokens, now) {
  for (const [t, rec] of Object.entries(tokens)) {
    if (!rec || rec.expires <= now) delete tokens[t];
  }
  return tokens;
}

/**
 * Create a token that lets the next page start `playbookId` once.
 * @param {string} playbookId
 * @returns {Promise<string>} the token to put in ?__fl-run=
 */
export async function issueAutoRunToken(playbookId) {
  if (!AUTO_RUN_ALLOWLIST.includes(playbookId)) {
    throw new Error(`auto-run not allowed for playbook "${playbookId}"`);
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const token = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  const now = Date.now();
  const tokens = prune(await readTokens(), now);
  tokens[token] = { playbookId, expires: now + TOKEN_TTL_MS };
  await writeTokens(tokens);
  return token;
}

/**
 * Redeem a token from the URL. Returns the playbook id it was issued for, or
 * null if the token is unknown, expired, already used, or not allowlisted.
 * @param {string} token
 * @returns {Promise<string|null>}
 */
export async function consumeAutoRunToken(token) {
  if (typeof token !== 'string' || !token) return null;
  const now = Date.now();
  const tokens = prune(await readTokens(), now);
  const rec = tokens[token];
  delete tokens[token];
  await writeTokens(tokens);
  if (!rec || !AUTO_RUN_ALLOWLIST.includes(rec.playbookId)) return null;
  return rec.playbookId;
}

/**
 * URL for `href` that will start `playbookId` once the page loads.
 * @param {string} href
 * @param {string} playbookId
 * @returns {Promise<string>}
 */
export async function withAutoRun(href, playbookId) {
  const u = new URL(href);
  u.searchParams.set(AUTO_RUN_PARAM, await issueAutoRunToken(playbookId));
  return u.toString();
}
