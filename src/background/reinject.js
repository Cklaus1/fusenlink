/**
 * After the extension reloads (`fusenlink upgrade`, dev-reload, or Chrome
 * updating it), open LinkedIn tabs keep the previous content script, which
 * can no longer reach the extension: runs fail with "Receiving end does not
 * exist" until the user refreshes the tab. Inject the new content script
 * into those tabs instead (SU-02). The content script exits when a copy is
 * already running in the tab, and the orphaned copy removes its own UI.
 */

import { STORAGE_KEYS } from '../shared/constants.js';

const SESSION_FLAG = 'reinjectAfterReload';

/** Inject the current content script into every open LinkedIn tab. */
export async function reinjectContentScripts() {
  if (!chrome.scripting?.executeScript) return { injected: 0, failed: 0 };
  const tabs = await chrome.tabs.query({ url: '*://*.linkedin.com/*' });
  let injected = 0;
  let failed = 0;
  for (const tab of tabs) {
    try {
      // Discarded tabs, error pages and tabs still loading can refuse.
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['dist/content.bundle.js'] });
      injected++;
    } catch (err) {
      failed++;
      console.warn(`[reinject] tab ${tab.id}: ${err.message}`);
    }
  }
  return { injected, failed };
}

/**
 * Mark that the extension is about to reload itself, so the next worker
 * re-injects even if Chrome doesn't report the reload as an update.
 */
export async function markReloading() {
  try { await chrome.storage.session?.set({ [SESSION_FLAG]: true }); } catch { /* best effort */ }
}

/**
 * Run records written by the previous worker. A dispatch deletes its record
 * when the run ends, but a reload kills it first, and the orphaned page's
 * RUN_COMPLETE can't arrive — so the record stayed until the tab closed,
 * and `fusenlink upgrade` kept refusing (review F3). After a reload nothing
 * can be waiting on them; a run the orphan is still doing is seen through
 * its overlay (content/index.js).
 */
function clearActiveRuns() {
  return new Promise(resolve => chrome.storage.local.set({ [STORAGE_KEYS.ACTIVE_RUNS]: {} }, resolve));
}

/** Register the update hook and honour a pending reload flag. Call at start. */
export function initReinjection() {
  chrome.runtime.onInstalled.addListener((details) => {
    if (details?.reason === 'update') clearActiveRuns().then(reinjectContentScripts);
  });
  (async () => {
    let flagged = false;
    try {
      const r = await chrome.storage.session?.get(SESSION_FLAG);
      flagged = !!r?.[SESSION_FLAG];
      if (flagged) await chrome.storage.session.remove(SESSION_FLAG);
    } catch { /* no session storage */ }
    if (flagged) {
      await clearActiveRuns();
      await reinjectContentScripts();
    }
  })();
}
