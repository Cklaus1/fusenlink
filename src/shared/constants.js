/**
 * Shared constants — single source of truth for defaults, storage keys, and config.
 */

export const DEFAULT_SETTINGS = {
  maxInvites: 50,
  delayMs: 1500,
  // Auto-capture the LinkedIn session (li_at cookie) on login so headless /
  // unattended runs (launch-chrome.js --headless) can authenticate. Only the
  // li_at cookie is stored — never a password. See src/background/session-manager.js.
  sessionAutoSave: true
};

export const STORAGE_KEYS = {
  PLAYBOOKS: 'playbooks',
  SELECTORS: 'selectors',
  FRAGMENTS: 'fragments',
  SCHEDULES: 'schedules',
  SETTINGS: 'settings',
  META: 'meta',
  META_MIGRATIONS: 'meta.migrations',   // {entries, truncated}: see shared/migration-log.js
  AI_CONFIG: 'ai',
  DATA_CONTACTS: 'data.contacts',
  DATA_CONNECTIONS: 'data.connections',       // 1st-degree connections imported from LinkedIn's data export (never a lead list)
  DATA_INBOX: 'data.inbox',
  DATA_OUTREACH: 'data.outreach',
  DATA_PROFILE_REVIEWS: 'data.profileReviews',
  DATA_ACTIVITY_LOG: 'data.activityLog',
  DATA_SEQUENCES: 'data.sequences',
  DATA_UNREAD: 'data.unread',
  DATA_REPLY_QUEUE: 'data.replyQueue',         // prepared replies waiting in the Review Queue (reply-queue.js)
  DATA_REPLY_HISTORY: 'data.replyHistory',     // past threads saved by harvest-replies, for reply templates
  REPLY_PROFILE: 'replyProfile',              // how the user replies (src/defaults/reply-profile.js); reply-coach.js
  DATA_REPLY_FEEDBACK: 'data.replyFeedback',   // reply-unread decisions; reply-coach.js learns from them
  COHORT: 'cohort',
  SIDECAR: 'sidecar',
  SESSION: 'session',
  // Every chrome.storage key lives here (AR-36; tests/storage-keys.test.js).
  META_QUOTA: 'meta.quota',
  META_WARNED_SAFETY_CAPS: 'meta.warnedSafetyCaps',
  DAILY_LIMITS: 'dailyLimits',
  DAILY_RUNS: 'dailyRuns',
  ACTIVE_RUNS: 'activeRuns',
  PENDING_BULK: 'pendingBulk',
  AUTO_RUN_TOKENS: 'autoRunTokens',
  SIDECAR_CLIENT_ID: 'sidecarClientId',
  WS_ATTEMPTS: 'wsBridge.lastAttempts',
  ERRORS_PENDING: 'errors.pending'
};

export const DEFAULT_AI_CONFIG = {
  // Default: DeepSeek V4.1 Flash on OpenRouter, preferring InferenceNet's fp8
  // endpoint (cheap, 1M context). Needs an OpenRouter key; a saved config
  // always wins.
  provider: 'openrouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  apiKey: '',
  model: 'deepseek/deepseek-v4.1-flash-1017',
  // OpenRouter provider routing (sent only to OpenRouter): endpoint slugs to
  // try first, comma-separated ('' lets OpenRouter choose); with fallbacks
  // off, only those endpoints are used.
  providerOrder: 'inference-net/fp8',
  providerFallbacks: true,
  maxTokens: 1024,
  // Auth header style for the Anthropic-native path (provider 'anthropic' or
  // 'anthropic-proxy'): 'x-api-key' (native Anthropic) or 'bearer' (most
  // Anthropic-compatible bridges/gateways, e.g. a TrainLoop proxy). When apiKey
  // is empty the auth header is omitted entirely (keyless bridges).
  authStyle: 'x-api-key',
  // Optional system-prompt prefix. Injected before the first system message.
  prependSystem: '',
  // Optional user-message prefix. Injected before the first user message.
  // Qwen3.x honors '/no_think' as a user-side directive (it is ignored when
  // placed in the system prompt), so this is the right slot for chain-of-
  // thought suppression on substitute proxies that route to Qwen.
  prependUser: ''
};

export const DEFAULT_DAILY_LIMITS = {
  'accept-invites': 5,
  'deny-invites': 5,
  'bulk-connect': 3,
  'extract-contacts': 10,
  'inbox-analysis': 10,
  'draft-reply': 30,
  'star-thread': 50,
  'mark-as-other': 50,
  'ai-profile-review': 10,
  'send-message': 25,
  'search-extract': 10,
  'smart-outreach': 3,
  'warm-outreach': 3,
  'warm-visit': 15,
  'harvest-commenters': 10,
  'ai-draft-post': 5,
  'ai-comment': 10,
  'track-posts': 10,
  'cohort-engage': 3,
  'cohort-repost': 5,
  'pull-unread': 20,
  'reply-unread': 20,
  'harvest-replies': 5,
  'prepare-replies': 30,
  'send-queued-reply': 500
};

// Map playbook IDs to the LinkedIn page they need
/**
 * Most passes a repeatAfterReload playbook may ask for: each pass reloads
 * the tab, so this bounds how often one run can reload a page.
 */
export const MAX_RELOAD_PASSES = 30;

export const PLAYBOOK_URLS = {
  'accept-invites': 'https://www.linkedin.com/mynetwork/invitation-manager/',
  'deny-invites': 'https://www.linkedin.com/mynetwork/invitation-manager/',
  'bulk-connect': 'https://www.linkedin.com/search/results/people/',
  'ai-profile-review': null, // works on any /in/ page
  'extract-contacts': 'https://www.linkedin.com/mynetwork/invite-connect/connections/',
  'inbox-analysis': 'https://www.linkedin.com/messaging/',
  'draft-reply': null, // user opens the thread; button appears on /messaging/thread/...
  'star-thread': null, // works on any open thread
  'mark-as-other': null, // works on any open thread
  'send-message': null, // works on any /in/ page
  'search-extract': 'https://www.linkedin.com/search/results/people/',
  'smart-outreach': null, // meta-playbook, creates a sequence
  'warm-outreach': null,
  'warm-visit': null,
  'harvest-commenters': null, // works on any post
  'ai-draft-post': 'https://www.linkedin.com/feed/',
  'ai-comment': 'https://www.linkedin.com/feed/',
  'track-posts': null, // works on own profile
  'cohort-engage': null,
  'cohort-repost': 'https://www.linkedin.com/feed/',
  'message-person': 'https://www.linkedin.com/messaging/',
  'intro-two': 'https://www.linkedin.com/messaging/',
  'pull-unread': 'https://www.linkedin.com/messaging/',
  'reply-unread': 'https://www.linkedin.com/messaging/',
  'harvest-replies': 'https://www.linkedin.com/messaging/',
  'prepare-replies': 'https://www.linkedin.com/messaging/'
};

export const EXTENSION_UI_CLASSES = {
  ACTION_BUTTONS: 'li-bulk-action-buttons',
  CONNECT_BUTTON: 'li-bulk-connect-button',
  OVERLAY_ID: 'li-bulk-overlay',
  CONNECT_WRAPPER_ID: 'li-bulk-connect-wrapper'
};

// Known LinkedIn shadow DOM hosts that may contain modals/overlays
export const SHADOW_HOSTS = [
  '#artdeco-modal-outlet'
];

// LinkedIn containers that may hold security challenge messages
export const SECURITY_CONTAINERS = [
  '[role="dialog"]',
  '[role="alert"]',
  '.artdeco-modal',
  '.challenge-page',
  '.security-challenge',
  '.error-message',
  '.captcha-container'
];

/**
 * Format an ISO timestamp as a human-readable "time ago" string.
 * @param {string} iso
 * @returns {string}
 */
export function timeAgo(iso) {
  if (!iso) return '';
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export const SECURITY_MESSAGES = [
  'security check',
  'please verify you are not a robot',
  'confirm you are not a robot',
  'unusual amount of activity',
  'too many requests',
  'rate limit exceeded',
  'try again later'
];
