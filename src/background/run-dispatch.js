/**
 * Start a playbook run in a LinkedIn tab — the one dispatch path shared by
 * the router (popup, CLI/sidecar) and the scheduler.
 *
 *  1. Pick a tab (prefer one already on the playbook's page) or open one.
 *  2. Never navigate away from a tab whose content script reports a run in
 *     progress — that would kill it.
 *  3. Navigate to the playbook's page if needed (ensurePlaybookPage).
 *  4. Send RUN_PLAYBOOK, retrying while a freshly loaded page's content
 *     script is still starting. No executeScript re-injection: the manifest
 *     content script is always present on linkedin.com, and injecting a
 *     second copy registered duplicate listeners (double runs).
 */

import { MSG } from '../shared/messages.js';
import { PLAYBOOK_URLS } from '../shared/constants.js';
import { getTargetLinkedInTab, ensurePlaybookPage, waitForTabComplete } from './tab-selector.js';

const RUN_RETRY_ATTEMPTS = 3;
const RUN_RETRY_DELAY_MS = 1000;
const NEW_TAB_SETTLE_MS = 1000;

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
 * @returns {Promise<Object>} the content script's run result, or `{ error }`
 */
export async function dispatchRun(playbookId, { params, openTabIfNone = false, openUrl } = {}) {
  let tab = await getTargetLinkedInTab(playbookId);
  let fresh = false;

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

  for (let attempt = 0; ; attempt++) {
    const result = await sendToTab(target.id, { type: MSG.RUN_PLAYBOOK, playbookId, params });
    const err = result?.__sendError;
    if (!err) return result || { status: 'started' };
    const retryable = (navigated || fresh) && attempt < RUN_RETRY_ATTEMPTS && err.includes('Receiving end does not exist');
    if (!retryable) return { error: err };
    await new Promise(r => setTimeout(r, RUN_RETRY_DELAY_MS));
  }
}
