/**
 * Bulk-action queue: when the inbox-analysis result panel kicks off a
 * "Star All" or "Move all to Other" over multiple conversations, it stores
 * { playbookId, names, index, startedAt } in chrome.storage.local under
 * 'pendingBulk'. After each playbook completion, advanceBulkQueue navigates
 * to the next conversation by clicking its inbox-sidebar card, then re-runs
 * the playbook with ?__fl-run=. When the queue is empty, it clears the entry.
 */

import { openConversationAndRun } from './conversations.js';
import { STORAGE_KEYS } from '../shared/constants.js';

const KEY = STORAGE_KEYS.PENDING_BULK;
// A queue this old was abandoned (closed tab, refused run); never resume it.
export const BULK_QUEUE_MAX_AGE_MS = 10 * 60 * 1000;

// Indirection so tests can observe navigation (jsdom can't navigate).
export const nav = {
  navigateTo(url) { window.location.href = url; }
};

function readQueue() {
  return new Promise((resolve) => chrome.storage.local.get([KEY], (r) => resolve(r?.[KEY] || null)));
}

function removeQueue() {
  return new Promise((resolve) => chrome.storage.local.remove([KEY], resolve));
}

function isStale(queue, now = Date.now()) {
  const started = Date.parse(queue.startedAt || '');
  return !Number.isFinite(started) || now - started > BULK_QUEUE_MAX_AGE_MS;
}

/**
 * A run of `playbookId` finished: move the queue on to the next conversation.
 * @param {string} justRanPlaybookId
 */
export async function advanceBulkQueue(justRanPlaybookId) {
  const pendingBulk = await readQueue();
  if (!pendingBulk || pendingBulk.playbookId !== justRanPlaybookId) return;
  // The just-completed run was at pendingBulk.index. Bump to next.
  const nextIndex = (pendingBulk.index || 0) + 1;
  if (nextIndex >= (pendingBulk.names || []).length) {
    // Done — clean up.
    await removeQueue();
    console.log(`[bulk] complete: ${pendingBulk.names.length} conversations`);
    return;
  }
  const updated = { ...pendingBulk, index: nextIndex };
  await new Promise((resolve) => chrome.storage.local.set({ [KEY]: updated }, resolve));

  const targetName = pendingBulk.names[nextIndex];
  console.log(`[bulk] ${nextIndex + 1}/${pendingBulk.names.length} → ${targetName}`);
  await navigateToInboxAndRunNext(targetName, pendingBulk.playbookId);
}

/**
 * A run of `playbookId` was refused or failed: drop its queue, so later
 * visits to /messaging/ don't keep hijacking navigation (AR-10).
 * @param {string} playbookId
 */
export async function abandonBulkQueue(playbookId) {
  const pendingBulk = await readQueue();
  if (!pendingBulk || pendingBulk.playbookId !== playbookId) return;
  console.warn(`[bulk] stopped at ${pendingBulk.index + 1}/${pendingBulk.names.length}: the ${playbookId} run did not complete`);
  await removeQueue();
}

async function navigateToInboxAndRunNext(targetName, playbookId) {
  // The card is found through the selector registry (AR-35). Not on this
  // page: go to the inbox root; the page-load resume picks it up from there.
  const opened = await openConversationAndRun(targetName, playbookId, url => nav.navigateTo(url));
  if (!opened) nav.navigateTo('https://www.linkedin.com/messaging/');
}

/**
 * On page boot, continue a pending queue — but only on a page that wasn't
 * itself opened by a queue hand-off. `landedWithAutoRun` must be read at
 * boot, before checkAutoRunParam scrubs ?__fl-run from the URL; checking
 * the URL here (as before) always missed it, so the hand-off page re-clicked
 * the current conversation and re-ran its playbook (AR-10).
 * @param {{landedWithAutoRun: boolean}} opts
 */
export async function resumeBulkQueueIfPending({ landedWithAutoRun }) {
  if (landedWithAutoRun) return;
  const pendingBulk = await readQueue();
  if (!pendingBulk || !pendingBulk.names || pendingBulk.index >= pendingBulk.names.length) return;
  if (isStale(pendingBulk)) {
    await removeQueue();
    return;
  }
  // Give the sidebar a moment, then click — unless the queue moved on or was
  // dropped meanwhile.
  setTimeout(async () => {
    const now = await readQueue();
    if (!now || now.index !== pendingBulk.index || now.playbookId !== pendingBulk.playbookId) return;
    navigateToInboxAndRunNext(now.names[now.index], now.playbookId)
      .catch(err => console.warn('bulk resume failed:', err));
  }, 2500);
}
