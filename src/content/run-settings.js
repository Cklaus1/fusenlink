/**
 * Settings a playbook runs with: its own `settings`, merged with the user's.
 *
 * The user's maxInvites / delayMs (Options → General) are for the invitation
 * playbooks, and override them. Every other playbook keeps its own tuning —
 * several are deliberately slower or smaller (ai-comment, cohort-engage,
 * warm-outreach) to protect the account — and the user's delay only acts as
 * a minimum.
 */

const INVITATION_PLAYBOOKS = new Set(['accept-invites', 'deny-invites', 'bulk-connect']);
const DEFAULT_MAX_ITEMS = 50;
const DEFAULT_DELAY_MS = 1500;

/**
 * @param {{id: string, settings?: Object}} playbook
 * @param {{maxInvites?: number, delayMs?: number, traceValues?: boolean}} userSettings
 * @returns {Object} merged settings
 */
export function mergeRunSettings(playbook, userSettings = {}) {
  const merged = mergeLimits(playbook, userSettings);
  // Trace values are off if either the user or the playbook says so.
  if (userSettings.traceValues === false || merged.traceValues === false) merged.traceValues = false;
  return merged;
}

function mergeLimits(playbook, userSettings) {
  const own = playbook.settings || {};
  if (INVITATION_PLAYBOOKS.has(playbook.id)) {
    return {
      ...own,
      maxItems: userSettings.maxInvites ?? own.maxItems ?? DEFAULT_MAX_ITEMS,
      delayMs: userSettings.delayMs ?? own.delayMs ?? DEFAULT_DELAY_MS
    };
  }
  return {
    ...own,
    maxItems: own.maxItems ?? userSettings.maxInvites ?? DEFAULT_MAX_ITEMS,
    delayMs: Math.max(userSettings.delayMs ?? 0, own.delayMs ?? userSettings.delayMs ?? DEFAULT_DELAY_MS)
  };
}
