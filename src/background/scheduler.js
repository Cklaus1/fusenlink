/**
 * Scheduler — chrome.alarms based scheduling for recurring playbook execution.
 * Alarms survive service worker termination (Chrome wakes the worker on fire).
 */

import * as Data from './data-store.js';
import { dispatchRun } from './run-dispatch.js';
import { STORAGE_KEYS, PLAYBOOK_URLS } from '../shared/constants.js';
import { withLock } from '../shared/lock.js';
import { ensureAlarm } from './alarms.js';
import { reportError, reportWarning } from '../shared/error-reporter.js';
import { notifyQueueReady } from './reply-queue.js';

// Playbooks whose successful runs notify in their own words (and open their
// own page on click) instead of "N processed".
const RESULT_NOTIFIERS = { 'prepare-replies': notifyQueueReady };

const ALARM_PREFIX = 'playbook:';

const withSchedulesLock = (fn) => withLock(STORAGE_KEYS.SCHEDULES, fn);

/**
 * Initialize the scheduler — set up alarm listener and restore saved schedules.
 */
export function initScheduler() {
  // Listen for alarm events
  chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (!alarm.name.startsWith(ALARM_PREFIX)) return;

    const playbookId = alarm.name.slice(ALARM_PREFIX.length);
    // A daily-at schedule's alarm is one-shot: arm tomorrow's first, so a
    // failed or crashed run doesn't end the schedule.
    const config = (await getSchedules())[playbookId];
    if (config?.enabled && config.at) armDaily(playbookId, config.at);
    await triggerPlaybook(playbookId);
  });

  // Detect missed runs once per service-worker start. This also covers
  // Chrome cold boot (the worker starts then); a separate onStartup listener
  // used to fire a second, parallel catch-up run.
  detectAndCatchUpMissedRuns();

  // Restore alarms from saved schedules
  restoreSchedules();

  // A run deferred while the screen was locked runs when the user is back.
  if (chrome.idle?.onStateChanged) {
    chrome.idle.setDetectionInterval?.(60);
    chrome.idle.onStateChanged.addListener((state) => {
      if (state === 'active') runPendingSchedules().catch(err => reportWarning(err, { action: 'scheduled-resume' }));
    });
  }
}

// How long a deferred run stays pending: a later scheduled run, or the
// next day's, takes over after that.
const PENDING_MAX_MS = 12 * 60 * 60 * 1000;

// No keyboard or mouse input for this long counts as away.
const AWAY_AFTER_SECONDS = 15 * 60;

/**
 * Is the user away — screen locked, or no input for 15 minutes? Windows
 * doesn't draw Chrome while locked, and a display that turned off overnight
 * leaves it hidden too, so LinkedIn pages can't be worked (the 08:00 runs of
 * Oct 29–30 and the overnight runs of Oct 30–31 failed this way).
 * @returns {Promise<'locked'|'idle'|null>} why, or null when present
 */
function userAway() {
  return new Promise((resolve) => {
    if (!chrome.idle?.queryState) return resolve(null);
    chrome.idle.queryState(AWAY_AFTER_SECONDS, state => resolve(state === 'active' ? null : state));
  });
}

/** Mark a schedule's run as waiting for the user to be back. */
function markPending(playbookId, reason) {
  return withSchedulesLock(async () => {
    const schedules = await getSchedules();
    if (!schedules[playbookId] || schedules[playbookId].pendingSince) return;
    schedules[playbookId].pendingSince = new Date().toISOString();
    schedules[playbookId].pendingReason = reason;
    await saveSchedules(schedules);
  });
}

/**
 * Run the schedules whose last run was deferred (screen locked, or the tab
 * couldn't be brought to the front) — called when the user is active again.
 */
export async function runPendingSchedules() {
  const now = Date.now();
  const due = await withSchedulesLock(async () => {
    const schedules = await getSchedules();
    const ids = [];
    let changed = false;
    for (const [id, config] of Object.entries(schedules)) {
      if (!config.pendingSince) continue;
      if (config.enabled && now - Date.parse(config.pendingSince) < PENDING_MAX_MS) ids.push(id);
      delete config.pendingSince;
      delete config.pendingReason;
      changed = true;
    }
    if (changed) await saveSchedules(schedules);
    return ids;
  });
  for (const id of due) {
    try { await Data.logActivity({ playbookId: id, action: 'scheduled_resume', outcome: 'started' }); } catch { /* non-fatal */ }
    await triggerPlaybook(id);
  }
}

/**
 * Detect schedules that were missed while the laptop was asleep or the service
 * worker was killed. Logs each missed window to the activity log so the History
 * tab shows it. If the schedule has `catchUp: true`, fires ONE catch-up run.
 */
export async function detectAndCatchUpMissedRuns() {
  const schedules = await getSchedules();
  for (const [playbookId, config] of Object.entries(schedules)) {
    if (config.enabled && config.at && AT_RE.test(config.at)) {
      // Daily at a time: if today's run was missed (Chrome closed or asleep
      // at that time), run it now — on the same morning, within 12 h, and
      // only for an occurrence after the schedule was set up.
      const now = Date.now();
      const occurrence = nextDailyAt(config.at, now - DAY_MS); // most recent, <= now
      const last = Math.max(Date.parse(config.lastRun || 0) || 0, Date.parse(config.lastAttempt || 0) || 0);
      const created = Date.parse(config.updatedAt || 0) || 0;
      if (last < occurrence && created < occurrence && now - occurrence < CATCH_UP_WINDOW_MS && config.catchUp !== false) {
        try {
          await Data.logActivity({ playbookId, action: 'scheduled_missed', outcome: 'catch_up', details: { at: config.at } });
        } catch { /* non-fatal */ }
        triggerPlaybook(playbookId).catch(err => reportWarning(err, { action: 'scheduled-catch-up', playbookId }));
      }
      continue;
    }
    if (!config.enabled || !config.lastRun) continue;

    // Measure from the later of the last completed run and the last attempt,
    // so a run that keeps failing to start isn't retried on every wake.
    const last = Math.max(new Date(config.lastRun).getTime(), config.lastAttempt ? new Date(config.lastAttempt).getTime() : 0);
    const sinceMs = Date.now() - last;
    const intervalMs = config.intervalMinutes * 60 * 1000;

    if (sinceMs > intervalMs * 1.5) {
      // Log the missed window regardless of catchUp setting
      try {
        await Data.logActivity({
          playbookId,
          action: 'scheduled_missed',
          outcome: 'skipped',
          details: { sinceMs, intervalMs }
        });
      } catch { /* non-fatal */ }

      // Only fire a catch-up run if the user opted in
      if (config.catchUp) {
        triggerPlaybook(playbookId).catch(err =>
          console.warn(`[scheduler] Catch-up failed for "${playbookId}":`, err.message)
        );
      }
    }
  }
}

/**
 * Set or update a schedule for a playbook.
 * @param {string} playbookId
 * @param {Object} config - { enabled: boolean, intervalMinutes: number }
 * @returns {Promise<void>}
 */
const AT_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const CATCH_UP_WINDOW_MS = 12 * 60 * 60 * 1000;

/**
 * Next local time `at` ('HH:MM') strictly after `now`: later today, or
 * tomorrow. Recomputed every day, so DST changes don't drift it.
 * @returns {number} ms since epoch
 */
export function nextDailyAt(at, now = Date.now()) {
  const [, h, m] = AT_RE.exec(at);
  const d = new Date(now);
  d.setHours(Number(h), Number(m), 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

function armDaily(playbookId, at) {
  chrome.alarms.create(ALARM_PREFIX + playbookId, { when: nextDailyAt(at) });
}

export async function setSchedule(playbookId, config) {
  // A daily run at a time of day ({at: 'HH:MM'}, local time) instead of an
  // interval: a one-shot alarm re-armed for the next day each time it fires.
  if (config?.at !== undefined && config.at !== null) {
    if (!AT_RE.test(String(config.at))) throw new Error(`at must be a local time HH:MM (24h). Got: ${config.at}`);
    await withSchedulesLock(async () => {
      const schedules = await getSchedules();
      const { intervalMinutes, ...rest } = config;
      schedules[playbookId] = { ...rest, updatedAt: new Date().toISOString() };
      await saveSchedules(schedules);
    });
    if (config.enabled) armDaily(playbookId, config.at);
    else chrome.alarms.clear(ALARM_PREFIX + playbookId);
    return;
  }

  // Bug 21: chrome.alarms silently rounds sub-minute intervals; reject early.
  // intervalMinutes === 0 is treated as "clear alarm / effectively disabled",
  // consistent with the existing guard `if (config.enabled && intervalMinutes > 0)`.
  // Only reject values that are positive-but-below-1 (e.g. 0.5) or non-finite.
  const interval = parseFloat(config?.intervalMinutes);
  if (config?.enabled && interval !== 0 && (!Number.isFinite(interval) || interval < 1)) {
    throw new Error(`intervalMinutes must be >= 1 (chrome.alarms minimum). Got: ${config?.intervalMinutes}`);
  }

  await withSchedulesLock(async () => {
    const schedules = await getSchedules();
    schedules[playbookId] = {
      ...config,
      updatedAt: new Date().toISOString()
    };

    await saveSchedules(schedules);
  });

  const alarmName = ALARM_PREFIX + playbookId;

  if (config.enabled && config.intervalMinutes > 0) {
    chrome.alarms.create(alarmName, {
      periodInMinutes: config.intervalMinutes
    });
  } else {
    chrome.alarms.clear(alarmName);
  }
}

/**
 * Remove a schedule.
 * @param {string} playbookId
 * @returns {Promise<void>}
 */
export async function deleteSchedule(playbookId) {
  await withSchedulesLock(async () => {
    const schedules = await getSchedules();
    delete schedules[playbookId];
    await saveSchedules(schedules);
  });
  chrome.alarms.clear(ALARM_PREFIX + playbookId);
}

/**
 * Get all schedules.
 * @returns {Promise<Object>}
 */
export function getSchedules() {
  return new Promise((resolve) => {
    chrome.storage.local.get(STORAGE_KEYS.SCHEDULES, (result) => {
      resolve(result[STORAGE_KEYS.SCHEDULES] || {});
    });
  });
}

/**
 * Restore alarms from saved schedule data (for service worker restart).
 * Always recreates alarms so that changes to intervalMinutes take effect.
 */
async function restoreSchedules() {
  const schedules = await getSchedules();

  for (const [playbookId, config] of Object.entries(schedules)) {
    if (config?.at) {
      // Re-arm only if missing: recreating on every worker wake would be
      // harmless for a fixed time, but keep the alarm Chrome already has.
      if (config.enabled && AT_RE.test(config.at)) {
        chrome.alarms.get(ALARM_PREFIX + playbookId, (a) => { if (!a) armDaily(playbookId, config.at); });
      }
      continue;
    }
    // Bug 21: skip schedules with bad intervals (< 1) rather than letting
    // chrome.alarms silently round them to 1 minute.
    const interval = parseFloat(config?.intervalMinutes);
    if (!Number.isFinite(interval) || interval < 1) {
      console.warn(`[scheduler] Skipping schedule "${playbookId}": intervalMinutes=${config?.intervalMinutes} is invalid (must be >= 1)`);
      continue;
    }
    if (config.enabled) {
      const alarmName = ALARM_PREFIX + playbookId;
      // Recreate only if missing or the interval changed — recreating resets
      // the period, and this runs on every service-worker wake.
      ensureAlarm(alarmName, interval);
    }
  }
}

/**
 * Trigger a scheduled run through the shared dispatch (same tab selection,
 * navigation and mid-run guard as CLI/popup runs). lastAttempt is recorded
 * before dispatch so a schedule whose runs keep failing to start isn't
 * re-fired by catch-up on every service-worker wake.
 * @param {string} playbookId
 */
async function triggerPlaybook(playbookId) {
  await withSchedulesLock(async () => {
    const schedules = await getSchedules();
    if (schedules[playbookId]) {
      schedules[playbookId].lastAttempt = new Date().toISOString();
      delete schedules[playbookId].pendingSince; // this run takes over a deferred one
      delete schedules[playbookId].pendingReason;
      await saveSchedules(schedules);
    }
  });
  const away = await userAway();
  if (away) {
    // Don't start a run that can't work: no daily-limit claim, no error,
    // no notification. It runs when the user is back (runPendingSchedules).
    await markPending(playbookId, away);
    Data.logActivity({ playbookId, action: 'scheduled_run', outcome: 'deferred', details: { reason: away === 'locked' ? 'screen locked' : 'no input for 15 minutes' } })
      .catch((err) => reportWarning(err, { action: 'scheduler-log', playbookId }));
    return;
  }
  try {
    const openUrl = PLAYBOOK_URLS[playbookId] || await getPlaybookUrl(playbookId);
    const result = await dispatchRun(playbookId, { openTabIfNone: true, openUrl, source: 'scheduler' });
    handleRunResult(playbookId, result);
  } catch (err) {
    console.error(`Scheduler: failed to trigger playbook "${playbookId}"`, err);
    reportError(err, { action: 'scheduled-run', playbookId });
    handleRunResult(playbookId, { error: err.message });
  }
}

/**
 * Handle the result of a playbook run: fire a notification and write to activity log.
 * @param {string} playbookId
 * @param {Object|undefined} result
 */
export function handleRunResult(playbookId, result) {
  const playbookName = playbookId.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  const processed = result?.data?.processedCount ?? result?.processedCount ?? 0;
  const skipped = result?.data?.skippedCount ?? result?.skippedCount ?? 0;
  const stopped = result?.data?.stopped || result?.stopped;
  const error = result?.data?.error || result?.error;
  const errorCode = result?.data?.errorCode || result?.errorCode;
  // The tab couldn't be made visible: not an error — try again when the
  // user is back.
  const deferred = errorCode === 'not_visible';
  const outcome = deferred ? 'deferred' : error ? 'error' : (stopped ? 'stopped' : 'complete');
  if (deferred) markPending(playbookId, 'not_visible').catch((err) => reportWarning(err, { action: 'scheduler-pending', playbookId }));

  // Only runs that did something, or failed, are worth a notification: a
  // schedule every 2 hours that usually finds nothing would be noise.
  const custom = RESULT_NOTIFIERS[playbookId];
  if (custom && processed > 0 && !error) {
    custom().catch(err => reportWarning(err, { action: 'scheduler-notify', playbookId }));
  } else if (processed > 0 || (error && !deferred)) {
    chrome.notifications.create(`playbook-done-${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: 'FusenLink',
      message: `${playbookName} ${outcome}: ${processed} processed`
    });
  }

  // Write to activity log so the History tab sees scheduled runs
  Data.logActivity({
    playbookId,
    action: 'scheduled_run',
    outcome,
    processedCount: processed,
    skippedCount: skipped,
    ...(error ? { error: String(error).slice(0, 200) } : {})
  }).catch((err) => reportWarning(err, { action: 'scheduler-log', playbookId }));

  // Update lastRun / lastOutcome on actual completion (not at dispatch time).
  withSchedulesLock(async () => {
    const schedules = await getSchedules();
    if (schedules[playbookId]) {
      schedules[playbookId].lastRun = new Date().toISOString();
      schedules[playbookId].lastOutcome = outcome;
      await saveSchedules(schedules);
    }
  }).catch((err) => reportWarning(err, { action: 'scheduler-lastRun', playbookId }));
}

/**
 * Get the appropriate LinkedIn URL for a playbook.
 * Derives URL from the playbook's urlPattern instead of a hardcoded map.
 * @param {string} playbookId
 * @returns {Promise<string>}
 */
async function getPlaybookUrl(playbookId) {
  // Try to load the playbook and use its scheduleUrl or derive from urlPattern
  try {
    const playbooks = await new Promise(resolve => {
      chrome.storage.local.get(STORAGE_KEYS.PLAYBOOKS, (r) => resolve(r[STORAGE_KEYS.PLAYBOOKS] || {}));
    });
    const playbook = playbooks[playbookId];
    if (!playbook) return 'https://www.linkedin.com/mynetwork/invitation-manager/';

    // Prefer explicit scheduleUrl if defined on the playbook
    if (playbook.scheduleUrl) return playbook.scheduleUrl;

    // Derive from urlPattern by unescaping regex to a literal path
    if (playbook.urlPattern) {
      // Unescape regex: replace \\. with . and strip remaining regex metacharacters
      // but preserve dots that are already literal (after unescaping)
      const unescaped = playbook.urlPattern.replace(/\\\./g, '\x00');  // protect escaped dots
      const stripped = unescaped.replace(/[\\^$*+?|[\]{}()]/g, '');    // strip metacharacters (not dot)
      const path = stripped.replace(/\x00/g, '.');                      // restore dots

      if (path.includes('linkedin.com/')) {
        return `https://www.${path}`;
      }
      if (path.startsWith('/')) {
        return `https://www.linkedin.com${path}`;
      }
      return `https://www.linkedin.com/${path}`;
    }
  } catch (err) {
    console.warn('Scheduler: could not load playbook URL', err);
  }

  return 'https://www.linkedin.com/mynetwork/invitation-manager/';
}

/**
 * Save schedules to storage.
 * @param {Object} schedules
 * @returns {Promise<void>}
 */
function saveSchedules(schedules) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [STORAGE_KEYS.SCHEDULES]: schedules }, resolve);
  });
}
