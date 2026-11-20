/**
 * Start a playbook run in a LinkedIn tab — the one dispatch path shared by
 * the router (popup, CLI/sidecar) and the scheduler.
 *
 *  1. Pick a tab (prefer one already on the playbook's page) or open one.
 *  2. Never navigate away from a tab whose content script reports a run in
 *     progress — that would kill it.
 *  3. Navigate to the playbook's page if needed (ensurePlaybookPage).
 *  4. Send RUN_PLAYBOOK, retrying while a freshly loaded page's content
 *     script is still starting. Tabs open across an extension reload get
 *     the new content script from reinject.js (SU-02); the content script
 *     exits if a copy is already running in the tab, so a second injection
 *     can't register duplicate listeners (double runs).
 *  5. A playbook with freshPage: true is reloaded first when the tab was
 *     already on its page (otherwise it would read a stale page).
 *  6. A playbook with repeatAfterReload whose run reports `repeat` (the page
 *     only shows more items after a reload — LinkedIn's invitation manager
 *     shows 10 at a time) gets more passes: reload the tab, run again.
 */

import { MSG } from '../shared/messages.js';
import { PLAYBOOK_URLS, STORAGE_KEYS, MAX_RELOAD_PASSES } from '../shared/constants.js';
import { getTargetLinkedInTab, ensurePlaybookPage, waitForTabComplete } from './tab-selector.js';
import { withLock } from '../shared/lock.js';
import { getPlaybook } from './playbook-store.js';

const RUN_RETRY_ATTEMPTS = 3;
const RUN_RETRY_DELAY_MS = 1000;
const NEW_TAB_SETTLE_MS = 1000;
// chrome.tabs.sendMessage's error when the tab has no content script.
const NO_PAGE_SCRIPT = 'Receiving end does not exist';

// Runs in progress, persisted (storage survives a service-worker restart):
// { [tabId]: { playbookId, source, startedAt } }. Stop/Status target these
// tabs, and RUN_COMPLETE uses them when the original waiter is gone.
const ACTIVE_RUNS_KEY = STORAGE_KEYS.ACTIVE_RUNS;
// Tabs whose run reply this worker instance is still waiting for.
const waiting = new Set();
// Tab → playbook id of its last allowed daily-run claim. A run's later
// passes skip the claim, so only a run that claimed may get them.
const claims = new Map();
// Tabs whose multi-pass run was stopped between passes.
const stopRepeat = new Set();

function updateActiveRuns(mutate) {
  return withLock(ACTIVE_RUNS_KEY, () => new Promise((resolve) => {
    chrome.storage.local.get(ACTIVE_RUNS_KEY, (r) => {
      const runs = { ...(r[ACTIVE_RUNS_KEY] || {}) };
      const out = mutate(runs);
      chrome.storage.local.set({ [ACTIVE_RUNS_KEY]: runs }, () => resolve(out));
    });
  }));
}

/**
 * Forget active runs whose tab closes — including tabs closed while the
 * worker was asleep and missed the run's reply — so Stop/Status don't keep
 * targeting a dead tab. Call once at service-worker start.
 */
export function initRunTracking() {
  chrome.tabs.onRemoved.addListener((tabId) => {
    updateActiveRuns((runs) => { delete runs[tabId]; });
  });
}

// A record this young is kept without asking the page: the run may not
// have reached the content script yet.
export const ACTIVE_RUN_GRACE_MS = 2 * 60 * 1000;

/**
 * Is a recorded run really still going? A record outlives its run when the
 * run's end was never reported (a page reload or worker restart mid-run);
 * one left from Nov 12 blocked `fusenlink upgrade` and pointed status/stop
 * at a tab with no run for 5 days (Nov 17).
 */
async function stillRunning(tabId, rec) {
  if (waiting.has(Number(tabId))) return true;   // this worker is driving it (e.g. between reload passes)
  if (Date.now() - (Number(rec?.startedAt) || 0) < ACTIVE_RUN_GRACE_MS) return true;
  const tab = await new Promise(resolve => chrome.tabs.get(Number(tabId), t => resolve(chrome.runtime.lastError ? null : t)));
  if (!tab) return false;
  const reply = await sendToTab(Number(tabId), { type: MSG.GET_STATUS });
  return reply?.status === 'running';
}

/** Drop records of runs that are no longer going; returns the live ones. */
async function pruneActiveRuns() {
  const r = await new Promise(resolve => chrome.storage.local.get(ACTIVE_RUNS_KEY, resolve));
  const entries = Object.entries(r[ACTIVE_RUNS_KEY] || {});
  const dead = [];
  for (const [tabId, rec] of entries) if (!(await stillRunning(tabId, rec))) dead.push(tabId);
  if (dead.length) {
    await updateActiveRuns((runs) => {
      for (const id of dead) {
        // Only the record we checked: a run started on that tab meanwhile stays.
        const checked = entries.find(([t]) => t === id)?.[1];
        if (runs[id] && runs[id].startedAt === checked?.startedAt) delete runs[id];
      }
    });
  }
  return getStoredRuns();
}

async function getStoredRuns() {
  const r = await new Promise(resolve => chrome.storage.local.get(ACTIVE_RUNS_KEY, resolve));
  return { ...(r[ACTIVE_RUNS_KEY] || {}) };
}

/**
 * Runs in progress, by tab: { [tabId]: { playbookId, source, startedAt } }.
 * `fusenlink upgrade` refuses to reload the extension while any exist.
 * Records whose run is over are dropped first.
 */
export async function getActiveRuns() {
  return pruneActiveRuns();
}

/** Tab id of the most recently started run still in progress, or null. */
export async function getActiveRunTab() {
  const entries = Object.entries(await pruneActiveRuns());
  if (!entries.length) return null;
  entries.sort((a, b) => (b[1].startedAt || 0) - (a[1].startedAt || 0));
  return Number(entries[0][0]);
}

/**
 * A content script reported that its run finished. Returns the run record
 * when nobody in this worker is waiting for it (the worker restarted
 * mid-run), so the caller can record the outcome; otherwise null.
 * @param {number} tabId
 */
export async function completeRun(tabId) {
  // A dispatch waiting on this tab removes the record itself when it is
  // done — after its last pass, not this one.
  if (waiting.has(tabId)) return null;
  const record = await updateActiveRuns((runs) => {
    const rec = runs[tabId] || null;
    delete runs[tabId];
    return rec;
  });
  return record;
}

/** A tab's run claimed against the daily limit (the router calls this). */
export function noteClaim(tabId, playbookId) {
  claims.set(tabId, playbookId);
}

/** Stop a multi-pass run between passes (STOP_PLAYBOOK). */
export function stopRepeating(tabId) {
  stopRepeat.add(tabId);
}

/**
 * A run the content script refused or that failed comes back as
 * {status:'error', data:{error, ...}}; every caller (popup, CLI via the
 * sidecar, scheduler) gets it as one shape instead: {error, ...data}
 * (AR-15). Completed runs keep their shape.
 */
function normalizeRunReply(result) {
  if (result?.status === 'error' && result.data?.error) return { ...result.data, error: result.data.error };
  return result;
}

function sendToTab(tabId, message) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (result) => {
      const err = chrome.runtime.lastError?.message;
      resolve(err ? { __sendError: err } : result);
    });
  });
}

/**
 * @param {string} playbookId
 * @param {Object} [opts]
 * @param {Object} [opts.params] - $params for the run
 * @param {boolean} [opts.openTabIfNone=false] - open a background tab when no LinkedIn tab exists (scheduler)
 * @param {string} [opts.openUrl] - URL for that tab (default: PLAYBOOK_URLS[id] or the feed)
 * @param {string} [opts.source='request'] - who started it ('scheduler' results are
 *   recorded from RUN_COMPLETE if this worker restarts mid-run)
 * @param {number} [opts.tabId] - run in this tab, which the caller just loaded
 * @returns {Promise<Object>} the content script's run result, or `{ error }`
 */
export async function dispatchRun(playbookId, { params, openTabIfNone = false, openUrl, source = 'request', tabId } = {}) {
  let tab;
  let fresh = false;
  if (tabId !== undefined) {
    // The caller chose and loaded the tab (the reply queue opens a thread).
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      return { error: 'Tab closed before the playbook could start' };
    }
    fresh = true;
  } else {
    tab = await getTargetLinkedInTab(playbookId);
  }

  if (!tab) {
    if (!openTabIfNone) return { error: 'No LinkedIn tab open' };
    tab = await chrome.tabs.create({ url: openUrl || PLAYBOOK_URLS[playbookId] || 'https://www.linkedin.com/feed/', active: false });
    await waitForTabComplete(tab.id);
    try {
      tab = await chrome.tabs.get(tab.id);
    } catch {
      return { error: 'Tab closed before the playbook could start' };
    }
    await new Promise(r => setTimeout(r, NEW_TAB_SETTLE_MS));
    fresh = true;
  } else {
    const status = await sendToTab(tab.id, { type: MSG.GET_STATUS });
    if (status?.status === 'running') {
      return { error: 'already_running', tabId: tab.id };
    }
  }

  const { tab: target, navigated } = await ensurePlaybookPage(tab, playbookId);
  if (navigated) {
    console.log(`[dispatch] Navigated tab ${target.id} to ${target.url} for "${playbookId}"`);
  }

  await updateActiveRuns((runs) => { runs[target.id] = { playbookId, source, startedAt: Date.now() }; });
  waiting.add(target.id);
  stopRepeat.delete(target.id);
  try {
    const message = { type: MSG.RUN_PLAYBOOK, playbookId, params, source };
    let reloaded = false;
    if (!navigated && !fresh && (await getPlaybook(playbookId))?.freshPage) {
      // The tab was already on the page, maybe for hours: LinkedIn doesn't
      // show what arrived since until a reload (the invitations page read
      // "0 pending" with new invitations waiting, Nov 1).
      if (!(await reloadTab(target.id))) return { error: 'Tab closed before the playbook could start' };
      reloaded = true;
    }
    let first = await sendRun(target.id, message, navigated || fresh || reloaded);
    if (!navigated && !fresh && !reloaded && first?.error?.includes(NO_PAGE_SCRIPT)) {
      // The tab has no FusenLink page script: Chrome restored or discarded
      // it, or it predates an update. Nothing can be running in it, so
      // reload it once and try again (the 08:00 runs failed on this).
      console.log(`[dispatch] Tab ${target.id} has no page script; reloading it for "${playbookId}"`);
      if (!(await reloadTab(target.id))) return { error: 'Tab closed before the playbook could start' };
      first = await sendRun(target.id, message, true);
    }
    return await repeatAfterReload(target.id, playbookId, { params, source }, first);
  } finally {
    waiting.delete(target.id);
    await updateActiveRuns((runs) => { delete runs[target.id]; });
  }
}

/**
 * Reload a tab and wait for it to load and settle.
 * @param {number} tabId
 * @returns {Promise<boolean>} false if the tab is gone
 */
async function reloadTab(tabId) {
  const loaded = waitForTabComplete(tabId);
  try {
    await chrome.tabs.reload(tabId);
  } catch {
    return false;
  }
  await loaded;
  await new Promise(r => setTimeout(r, NEW_TAB_SETTLE_MS));
  return true;
}

/**
 * Send RUN_PLAYBOOK, retrying while a freshly loaded page's content script
 * is still starting.
 * @param {number} tabId
 * @param {Object} message
 * @param {boolean} pageIsNew - the tab just loaded (navigated, opened, reloaded)
 */
async function sendRun(tabId, message, pageIsNew) {
  for (let attempt = 0; ; attempt++) {
    const result = await sendToTab(tabId, message);
    const err = result?.__sendError;
    if (!err) return normalizeRunReply(result) || { status: 'started' };
    const retryable = pageIsNew && attempt < RUN_RETRY_ATTEMPTS && err.includes(NO_PAGE_SCRIPT);
    if (!retryable) {
      return err.includes(NO_PAGE_SCRIPT)
        ? { error: `${err} — refresh the LinkedIn tab (FusenLink was probably updated while it was open)` }
        : { error: err };
    }
    await new Promise(r => setTimeout(r, RUN_RETRY_DELAY_MS));
  }
}

/**
 * Passes 2..n of a repeatAfterReload playbook: reload the tab and run it
 * again while the last pass asks to (`repeat`), didn't fail and wasn't
 * stopped, up to the stored playbook's maxPasses (never more than
 * MAX_RELOAD_PASSES). Counts add up over the passes; `vars` are the last
 * pass's, `firstVars` the first's. `passesExhausted` says it stopped at the
 * cap with the page still asking for more.
 * @param {number} tabId
 * @param {string} playbookId
 * @param {{params?: Object, source?: string}} run
 * @param {Object} first - the first pass's result
 */
async function repeatAfterReload(tabId, playbookId, { params, source }, firstReply) {
  claims.delete(tabId);
  // A completed run's reply is {type, status: 'complete', data: result};
  // a refusal or failure is the bare result (normalizeRunReply).
  const unwrap = reply => (reply?.status === 'complete' && reply.data ? reply.data : reply);
  const first = unwrap(firstReply);
  if (!first?.repeat) return firstReply;
  const playbook = await getPlaybook(playbookId);
  const maxPasses = Math.min(playbook?.repeatAfterReload?.maxPasses || 1, MAX_RELOAD_PASSES);
  let total = { ...first, passes: 1, firstVars: first.vars };
  let last = first;
  while (last.repeat && !last.error && !last.stopped && total.passes < maxPasses) {
    if (stopRepeat.delete(tabId)) {
      const stopped = { ...total, repeat: undefined, stopped: true };
      return firstReply !== first ? { ...firstReply, data: stopped } : stopped;
    }
    if (!(await reloadTab(tabId))) return { ...total, repeat: undefined, error: 'The tab closed between passes' };
    last = unwrap(await sendRun(tabId, { type: MSG.RUN_PLAYBOOK, playbookId, params, source, continuation: true }, true)) || {};
    total = {
      ...last,
      processedCount: total.processedCount + (last.processedCount || 0),
      skippedCount: total.skippedCount + (last.skippedCount || 0),
      passes: total.passes + 1,
      firstVars: total.firstVars
    };
  }
  const passesExhausted = !!(last.repeat && !last.error && !last.stopped);
  const combined = { ...total, repeat: undefined, ...(passesExhausted ? { passesExhausted } : {}) };
  return firstReply !== first && !combined.error ? { ...firstReply, data: combined } : combined;
}

/**
 * A run nobody is waiting for (started from the page's FusenLink launcher,
 * or a dispatch whose worker restarted) asked to repeat after a reload. Only
 * a run that claimed against the daily limit in this tab gets more passes.
 * @param {number} tabId
 * @param {string} playbookId
 * @param {Object} result - the finished pass's result
 * @param {string} source
 * @returns {Promise<Object|null>} the combined result, or null when not continued
 */
export async function continueAfterReload(tabId, playbookId, result, source) {
  if (!result?.repeat || waiting.has(tabId) || claims.get(tabId) !== playbookId) return null;
  await updateActiveRuns((runs) => { runs[tabId] = { playbookId, source, startedAt: Date.now() }; });
  waiting.add(tabId);
  stopRepeat.delete(tabId);
  try {
    return await repeatAfterReload(tabId, playbookId, { params: {}, source }, result);
  } finally {
    waiting.delete(tabId);
    await updateActiveRuns((runs) => { delete runs[tabId]; });
  }
}
