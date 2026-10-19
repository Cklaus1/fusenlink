/**
 * Shared helper for resolving the best LinkedIn tab to send a playbook
 * message to. Used by both the message router (RUN_PLAYBOOK / STOP /
 * STATUS handlers) and the scheduler (alarm-fired runs).
 */

import * as Store from './playbook-store.js';
import { PLAYBOOK_URLS } from '../shared/constants.js';

// Time to let the manifest-loaded content script wire up its onMessage
// listener after a navigation completes.
const CONTENT_SCRIPT_SETTLE_MS = 1000;

/**
 * Resolve the best LinkedIn tab to send a playbook message to.
 * Priority:
 *   1. Active tab in the current window if it's on LinkedIn and (when
 *      playbookId is provided) already matches the playbook's urlPattern.
 *   2. Any LinkedIn tab matching the playbook's urlPattern.
 *   3. The active LinkedIn tab, then any LinkedIn tab.
 * Preferring an already-matching tab means ensurePlaybookPage only has to
 * navigate when no tab is on the right page.
 * @param {string} [playbookId]
 * @returns {Promise<chrome.tabs.Tab|null>}
 */
export async function getTargetLinkedInTab(playbookId) {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeLi = active?.url && /^https?:\/\/[^/]*linkedin\.com\//.test(active.url) ? active : null;

  let pattern = null;
  if (playbookId) {
    const playbook = await Store.getPlaybook(playbookId);
    try {
      pattern = playbook?.urlPattern ? new RegExp(playbook.urlPattern) : null;
    } catch { /* invalid regex, ignore */ }
  }
  if (!pattern) {
    if (activeLi) return activeLi;
    const allLi = await chrome.tabs.query({ url: '*://*.linkedin.com/*' });
    return allLi[0] || null;
  }

  if (activeLi && pattern.test(activeLi.url)) return activeLi;
  const allLi = await chrome.tabs.query({ url: '*://*.linkedin.com/*' });
  const match = allLi.find(t => t.url && pattern.test(t.url));
  return match || activeLi || allLi[0] || null;
}

/**
 * Make sure a tab is on the page a playbook needs before running it.
 * If the tab doesn't match the playbook's urlPattern and PLAYBOOK_URLS has a
 * canonical page for it, navigate the tab there and wait for it to load.
 * Playbooks with a null PLAYBOOK_URLS entry (any profile/thread/post) are
 * left alone — there's no single right page to send them to.
 * @param {chrome.tabs.Tab} tab
 * @param {string} playbookId
 * @returns {Promise<{tab: chrome.tabs.Tab, navigated: boolean}>}
 */
export async function ensurePlaybookPage(tab, playbookId) {
  const targetUrl = PLAYBOOK_URLS[playbookId];
  if (!targetUrl) return { tab, navigated: false };

  const playbook = await Store.getPlaybook(playbookId);
  let pattern;
  try {
    pattern = playbook?.urlPattern ? new RegExp(playbook.urlPattern) : null;
  } catch {
    pattern = null;
  }
  if (!pattern || (tab.url && pattern.test(tab.url))) {
    return { tab, navigated: false };
  }

  // Register the listener before navigating so a fast load isn't missed;
  // the URL check ignores a 'complete' from the page we're leaving.
  const loaded = waitForTabComplete(tab.id, url => pattern.test(url));
  await chrome.tabs.update(tab.id, { url: targetUrl });
  await loaded;
  await new Promise(r => setTimeout(r, CONTENT_SCRIPT_SETTLE_MS));

  const updated = await chrome.tabs.get(tab.id);
  return { tab: updated, navigated: true };
}

/**
 * Wait for a tab to finish loading.
 * @param {number} tabId
 * @param {(url: string) => boolean} [urlMatches] - only resolve on a load whose URL passes
 * @returns {Promise<void>}
 */
export function waitForTabComplete(tabId, urlMatches) {
  return new Promise((resolve) => {
    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(updateListener);
      chrome.tabs.onRemoved.removeListener(removeListener);
      clearTimeout(timer);
    };

    const updateListener = (id, changeInfo, tab) => {
      if (id !== tabId || changeInfo.status !== 'complete') return;
      if (urlMatches && tab?.url && !urlMatches(tab.url)) return;
      cleanup();
      resolve();
    };
    const removeListener = (id) => {
      if (id === tabId) {
        cleanup();
        resolve();
      }
    };

    chrome.tabs.onUpdated.addListener(updateListener);
    chrome.tabs.onRemoved.addListener(removeListener);

    // Timeout after 30 seconds
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, 30000);
  });
}
