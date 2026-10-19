/**
 * FL-31: every router action answers (no "Unknown action", no hang, no
 * crash) when called through the sidecar bridge with a minimal payload.
 * Network-backed handlers see an offline fetch.
 */
import { handleMessage } from '../src/background/message-router.js';
import { MSG } from '../src/shared/messages.js';
import { seedStorage } from './helpers/storage-fake.js';

const PAYLOADS = {
  [MSG.SET_SETTINGS]: { settings: { delayMs: 1200 } },
  [MSG.GET_PLAYBOOK]: { playbookId: 'accept-invites' },
  [MSG.SAVE_PLAYBOOK]: { playbook: { id: 'p', version: 1, name: 'P', urlPattern: 'x', steps: [{ action: 'log', message: 'x' }] } },
  [MSG.DELETE_PLAYBOOK]: { playbookId: 'p' },
  [MSG.GET_SELECTORS]: { registryKey: 'linkedin.invitations' },
  [MSG.SAVE_SELECTORS]: { registryKey: 'k', registry: { version: 1, a: { strategies: [{ type: 'css', value: 'a' }] } } },
  [MSG.SAVE_FRAGMENT]: { name: 'f', fragment: { steps: [{ action: 'log', message: 'x' }] } },
  [MSG.SET_SCHEDULE]: { playbookId: 'accept-invites', config: { enabled: false, intervalMinutes: 0 } },
  [MSG.DELETE_SCHEDULE]: { playbookId: 'accept-invites' },
  [MSG.RUN_PLAYBOOK]: { playbookId: 'accept-invites' },
  [MSG.AI_REQUEST]: { aiType: 'draft_post', input: 'x' },
  [MSG.AI_CONFIGURE]: { config: { provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'm' } },
  [MSG.STORE_DATA]: { collection: 'outreach', data: [{ a: 1 }] },
  [MSG.GET_DATA]: { collection: 'outreach' },
  [MSG.DELETE_DATA]: { collection: 'outreach' },
  [MSG.EXPORT_DATA]: { collection: 'outreach' },
  [MSG.LOG_ACTIVITY]: { entry: { playbookId: 'p', action: 'x' } },
  [MSG.SET_DAILY_LIMITS]: { limits: { 'accept-invites': 3 } },
  [MSG.CLAIM_DAILY_RUN]: { playbookId: 'p' },
  [MSG.RUN_TRACE]: { entry: { kind: 'start' } },
  [MSG.CREATE_SEQUENCE]: { name: 's', steps: [{ template: 'hi' }] },
  [MSG.GET_SEQUENCE]: { sequenceId: 'nope' },
  [MSG.DELETE_SEQUENCE]: { sequenceId: 'nope' },
  [MSG.ENROLL_CONTACTS]: { sequenceId: 'nope', contacts: [] },
  [MSG.MARK_REPLIED]: { sequenceId: 'nope', profileUrl: 'u' },
  [MSG.RECORD_MESSAGE_SENT]: { sequenceId: 'nope', profileUrl: 'u', text: 't' },
  [MSG.SET_SEQUENCE_STATUS]: { sequenceId: 'nope', status: 'paused' },
  [MSG.RESTAGGER_SEQUENCE]: { sequenceId: 'nope' },
  [MSG.SAVE_COHORT]: { cohort: { name: 'c', members: [] } },
  [MSG.DETECT_WARM_INTROS]: { targetProfileUrl: 'https://www.linkedin.com/in/x/' },
  [MSG.SET_SESSION_STATUS]: { status: 'expired' },
  [MSG.RUN_COMPLETE]: { playbookId: 'p', result: {} },
  openTab: { url: 'https://www.linkedin.com/feed/' }
};

// Not router actions, so "Unknown action" is correct: replies/status types,
// and constants nothing sends (checked with grep across src/, cli/,
// sidecar/; removal logged in tasks/opportunities.md).
const NOT_ROUTER_ACTIONS = new Set([
  MSG.PLAYBOOK_STATUS, MSG.AI_INTERACTIVE_STEP,
  MSG.CHECK_UPDATES, MSG.EXPORT_DATA, MSG.WS_STATUS, MSG.WS_COMMAND, MSG.WS_RESPONSE
]);

beforeEach(() => {
  seedStorage({ playbooks: { 'accept-invites': { id: 'accept-invites', version: 1, name: 'A', urlPattern: 'invitation-manager', steps: [{ action: 'log', message: 'x' }] } } });
  global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
  chrome.tabs.query.mockReset().mockImplementation(async () => []);
  chrome.tabs.create.mockReset().mockResolvedValue({ id: 9 });
  chrome.notifications.create.mockReset().mockImplementation(() => {});
  chrome.cookies.get.mockReset().mockImplementation((d, cb) => (cb ? cb(null) : Promise.resolve(null)));
  chrome.runtime.reload = jest.fn();
  chrome.permissions.contains.mockReset().mockImplementation((p, cb) => cb(false));
});
afterEach(() => { delete global.fetch; });

const ALL = [...new Set([...Object.values(MSG), 'openTab', 'systemReload'])].filter(a => !NOT_ROUTER_ACTIONS.has(a));

test.each(ALL)('%s answers through the bridge', async (action) => {
  const reply = await Promise.race([
    new Promise(r => handleMessage({ action, ...(PAYLOADS[action] || {}) }, null, r)),
    new Promise((_, rej) => setTimeout(() => rej(new Error('no reply within 3 s')), 3000))
  ]);
  expect(reply === null || reply === undefined || typeof reply === 'object').toBe(true);
  expect(String(reply?.error || '')).not.toMatch(/Unknown action/);
});
