/**
 * After the extension reloads (`fusenlink upgrade`, dev-reload, or Chrome
 * updating it), open LinkedIn tabs keep the previous content script, which
 * can no longer reach the extension: runs fail with "Receiving end does not
 * exist" until the user refreshes the tab. Inject the new content script
 * into those tabs instead (SU-02). The content script exits when a copy is
 * already running in the tab, and the orphaned copy removes its own UI.
 */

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

/** Register the update hook and honour a pending reload flag. Call at start. */
export function initReinjection() {
  chrome.runtime.onInstalled.addListener((details) => {
    if (details?.reason === 'update') reinjectContentScripts();
  });
  (async () => {
    let flagged = false;
    try {
      const r = await chrome.storage.session?.get(SESSION_FLAG);
      flagged = !!r?.[SESSION_FLAG];
      if (flagged) await chrome.storage.session.remove(SESSION_FLAG);
    } catch { /* no session storage */ }
    if (flagged) await reinjectContentScripts();
  })();
}
