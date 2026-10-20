/**
 * Daily run limits — the single choke point for "how many times may this
 * playbook run today".
 *
 * Every run path (popup, injected buttons, CLI/sidecar, scheduler, auto-run
 * hand-offs) ends in the content script's runPlaybook(), which asks the
 * background to claim a run here before starting. The unit is runs per
 * playbook per local day, as the options page documents; limits live in
 * chrome.storage.local['dailyLimits'] (missing or 0 → unlimited).
 */

import { DEFAULT_DAILY_LIMITS, STORAGE_KEYS } from '../shared/constants.js';
import { withLock } from '../shared/lock.js';

const LIMITS_KEY = STORAGE_KEYS.DAILY_LIMITS;
const RUNS_KEY = STORAGE_KEYS.DAILY_RUNS;

/** Local calendar day as YYYY-MM-DD. */
export function localDay(now = Date.now()) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Rejects on a storage failure. Ignoring chrome.runtime.lastError turned a
// failed read into "Cannot read properties of undefined", and the claim's
// {error} reply into "Daily limit reached (undefined/undefined)" (AR-24).
function read(keys) {
  return new Promise((resolve, reject) => chrome.storage.local.get(keys, (r) => {
    const err = chrome.runtime.lastError;
    if (err || !r) reject(new Error(`storage unavailable: ${err?.message || 'no result'}`));
    else resolve(r);
  }));
}

/**
 * Effective limits: the defaults with the user's saved values on top, so a
 * playbook the user never set keeps its default (AR-07).
 */
export async function getLimits() {
  const r = await read(LIMITS_KEY);
  return mergeLimits(r[LIMITS_KEY]);
}

function mergeLimits(stored) {
  return { ...DEFAULT_DAILY_LIMITS, ...(stored || {}) };
}

/**
 * Save limits for the given playbooks, keeping every other playbook's limit.
 * @param {Object<string, number>} limits - already validated
 * @returns {Promise<Object<string, number>>} the full stored map
 */
export function saveLimits(limits) {
  return withLock(LIMITS_KEY, async () => {
    const r = await read(LIMITS_KEY);
    const merged = { ...mergeLimits(r[LIMITS_KEY]), ...limits };
    await new Promise(resolve => chrome.storage.local.set({ [LIMITS_KEY]: merged }, resolve));
    return merged;
  });
}

/**
 * Today's run counts per playbook.
 * @returns {Promise<Object<string, number>>}
 */
export async function getTodayRuns(now = Date.now()) {
  const r = await read(RUNS_KEY);
  const rec = r[RUNS_KEY];
  return rec && rec.day === localDay(now) ? { ...rec.counts } : {};
}

/**
 * Claim one run of `playbookId` for today. Counts it if allowed.
 * @param {string} playbookId
 * @returns {Promise<{allowed: boolean, used: number, limit: number|null}>}
 *   `used` includes this run when allowed.
 */
export function claimRun(playbookId, now = Date.now()) {
  return withLock(RUNS_KEY, async () => {
    const r = await read([RUNS_KEY, LIMITS_KEY]);
    const limits = mergeLimits(r[LIMITS_KEY]);
    const limit = limits[playbookId] > 0 ? limits[playbookId] : null;
    const day = localDay(now);
    const rec = r[RUNS_KEY] && r[RUNS_KEY].day === day ? r[RUNS_KEY] : { day, counts: {} };
    const used = rec.counts[playbookId] || 0;
    if (limit !== null && used >= limit) {
      return { allowed: false, used, limit };
    }
    rec.counts = { ...rec.counts, [playbookId]: used + 1 };
    await new Promise(resolve => chrome.storage.local.set({ [RUNS_KEY]: rec }, resolve));
    return { allowed: true, used: used + 1, limit };
  });
}
