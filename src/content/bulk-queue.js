/**
 * Bulk-action queue: when the inbox-analysis result panel kicks off a
 * "Star All" or "Move all to Other" over multiple conversations, it stores
 * { playbookId, names, index, startedAt } in chrome.storage.local under
 * 'pendingBulk'. After each playbook completion, advanceBulkQueue navigates
 * to the next conversation by clicking its inbox-sidebar card, then re-runs
 * the playbook with ?__fl-run=. When the queue is empty, it clears the entry.
 */

import { withAutoRun } from '../shared/auto-run.js';

const KEY = 'pendingBulk';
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
  // If we're already on a thread page, the sidebar should still be present.
  // Just look for the card by name and click it.
  const items = Array.from(document.querySelectorAll('li.msg-conversation-listitem'));
  const target = String(targetName || '').trim().toLowerCase();
  const card = items.find((it) => {
    const n = it.querySelector('.msg-conversation-listitem__participant-names')?.textContent || '';
    return n.trim().toLowerCase() === target;
  });
  // If not found on this page, navigate to inbox root and try again after load.
  if (!card) {
    nav.navigateTo('https://www.linkedin.com/messaging/');
    return; // page-load handler will retry once the sidebar is up
  }
  const link = card.querySelector('.msg-conversation-listitem__link') || card;
  const before = location.href;
  link.click();
  // Poll for URL change.
  const started = Date.now();
  while (Date.now() - started < 3000) {
    if (location.href !== before && /\/messaging\/thread\//.test(location.href)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  nav.navigateTo(await withAutoRun(location.href, playbookId));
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
