/**
 * Review Queue — replies prepared ahead of time (the prepare-replies
 * playbook) wait here for the user's decision in the queue page
 * (src/ui/queue.js): Approve & Send, Skip or Archive.
 *
 * Items live in the `replyQueue` collection, merged by conversation name:
 *   { name, threadUrl, time, summary, category, star, starred, options,
 *     recent, messages, error,
 *     status: 'pending' | 'queued' | 'sending' | 'sent' | 'archived' | 'skipped' | 'failed',
 *     mode: 'send' | 'archive', text, choice, queuedAt, doneAt, failure }
 *
 * Discard removes an item and records nothing: for an entry whose drafts
 * can't be trusted (e.g. read from the wrong thread), so the coach learns
 * no lesson from it.
 *
 * Send and Archive wait UNDO_MS before anything happens on LinkedIn; Undo
 * returns the item to pending. A worker then handles queued items one at a
 * time: it opens the saved thread link in the LinkedIn tab and runs the
 * send-queued-reply playbook there, which checks the thread's title is the
 * person's name before it types, sends or archives. Every decision is
 * recorded in replyFeedback, as reply-unread does, so the coach learns.
 */

import { getData, storeData, removeItems } from './data-store.js';
import { dispatchRun } from './run-dispatch.js';
import { getTargetLinkedInTab, waitForTabComplete } from './tab-selector.js';
import { reportError } from '../shared/error-reporter.js';
import { isLinkedInUrl } from '../shared/urls.js';

export const QUEUE_COLLECTION = 'replyQueue';
export const UNDO_MS = 5000;
const THREAD_SETTLE_MS = 1500;
// Kinds of message that sort to the bottom: the user rarely answers them.
const LOW_PRIORITY = new Set(['pitch', 'other']);

let working = false;
let wakeTimer = null;

async function items() {
  const res = await getData(QUEUE_COLLECTION);
  return res?.items || {};
}

function update(name, patch) {
  return storeData(QUEUE_COLLECTION, [{ name, ...patch }], { mergeKey: 'name' });
}

function feedback(item, extra) {
  return storeData('replyFeedback', [{
    name: item.name,
    options: item.options,
    messages: item.recent,
    summary: item.summary,
    category: item.category,
    via: 'queue',
    ...extra
  }]);
}

/**
 * The queue for the page: items waiting for a decision first (starred, then
 * by star rating, pitches last), then those being sent or done.
 * @returns {Promise<{items: Object[], undoMs: number}>}
 */
export async function getQueue() {
  const all = Object.values(await items());
  const open = all.filter(i => i.status === 'pending');
  // No reply suggested goes last: archive or skip those in one pass.
  open.sort((a, b) => ((a.noReply === true) - (b.noReply === true))
    || (LOW_PRIORITY.has(a.category) - LOW_PRIORITY.has(b.category))
    || ((b.starred === true) - (a.starred === true))
    || ((Number(b.star) || 0) - (Number(a.star) || 0))
    || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const rest = all.filter(i => i.status !== 'pending')
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { items: [...open, ...rest], undoMs: UNDO_MS };
}

/**
 * The user decided on an item.
 * @param {{name: string, op: 'send'|'archive'|'skip'|'undo', text?: string, choice?: string}} action
 * @returns {Promise<{success: boolean, error?: string}>}
 */
export async function act({ name, op, text, choice } = {}) {
  const item = (await items())[name];
  if (!item) return { success: false, error: `No queued conversation "${name}"` };
  const now = Date.now();
  switch (op) {
    case 'send': {
      const body = String(text || '').trim();
      if (!body) return { success: false, error: 'Nothing to send' };
      if (item.status !== 'pending' && item.status !== 'failed') return { success: false, error: `Already ${item.status}` };
      // No choice given (the CLI): a draft sent as-is counts as that pick.
      const asIs = (item.options || []).findIndex(o => String(o?.text || '').trim() === body);
      const picked = choice ?? (asIs >= 0 ? String(asIs) : 'own');
      await update(name, { status: 'queued', mode: 'send', text: body, choice: String(picked), queuedAt: now, failure: null });
      break;
    }
    case 'archive':
      if (item.status !== 'pending' && item.status !== 'failed') return { success: false, error: `Already ${item.status}` };
      await update(name, { status: 'queued', mode: 'archive', queuedAt: now, failure: null });
      break;
    case 'skip':
      if (item.status !== 'pending') return { success: false, error: `Already ${item.status}` };
      await update(name, { status: 'skipped', doneAt: now });
      await feedback(item, { choice: 'skip' });
      return { success: true };
    case 'discard':
      if (item.status === 'queued' || item.status === 'sending') return { success: false, error: 'Being sent or archived; undo first' };
      await removeItems(QUEUE_COLLECTION, [name]);
      return { success: true };
    case 'undo':
      if (item.status !== 'queued') return { success: false, error: item.status === 'sending' ? 'Already being sent' : `Nothing to undo (${item.status})` };
      await update(name, { status: 'pending', mode: null, queuedAt: null });
      return { success: true };
    default:
      return { success: false, error: `Unknown action "${op}"` };
  }
  wakeAfter(UNDO_MS);
  return { success: true };
}

function wakeAfter(ms) {
  clearTimeout(wakeTimer);
  wakeTimer = setTimeout(() => { processQueue().catch(err => reportError(err, { action: 'reply-queue' })); }, ms);
}

/**
 * Handle queued items whose undo window has passed, one at a time.
 * @returns {Promise<number>} how many were handled
 */
export async function processQueue() {
  if (working) return 0;
  working = true;
  let handled = 0;
  try {
    for (;;) {
      const all = Object.values(await items());
      const now = Date.now();
      const due = all.filter(i => i.status === 'queued' && now - (i.queuedAt || 0) >= UNDO_MS)
        .sort((a, b) => (a.queuedAt || 0) - (b.queuedAt || 0));
      if (!due.length) {
        const next = all.filter(i => i.status === 'queued').map(i => (i.queuedAt || 0) + UNDO_MS - now);
        if (next.length) wakeAfter(Math.max(100, Math.min(...next)));
        return handled;
      }
      const item = due[0];
      await update(item.name, { status: 'sending' });
      const outcome = await runItem(item);
      if (outcome.ok) {
        await update(item.name, { status: item.mode === 'archive' ? 'archived' : 'sent', doneAt: Date.now(), failure: null });
        await feedback(item, item.mode === 'archive' ? { choice: 'archive' } : { choice: item.choice, sent: item.text });
      } else {
        await update(item.name, { status: 'failed', failure: outcome.error });
      }
      handled++;
    }
  } finally {
    working = false;
  }
}

/**
 * Open the item's thread in the LinkedIn tab and run send-queued-reply.
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function runItem(item) {
  const url = String(item.threadUrl || '');
  if (!isLinkedInUrl(url) || !/\/messaging\/thread\//.test(url)) return { ok: false, error: 'No link to this conversation was saved' };
  let tab = await getTargetLinkedInTab();
  const loaded = (id) => waitForTabComplete(id, u => u.includes('/messaging/thread/'));
  try {
    if (tab) {
      const done = loaded(tab.id);
      await chrome.tabs.update(tab.id, { url });
      await done;
    } else {
      tab = await chrome.tabs.create({ url, active: false });
      await loaded(tab.id);
    }
  } catch (err) {
    return { ok: false, error: `Could not open the conversation (${err.message})` };
  }
  await new Promise(r => setTimeout(r, THREAD_SETTLE_MS));
  const reply = await dispatchRun('send-queued-reply', {
    params: { name: item.name, text: item.text || '', mode: item.mode },
    source: 'queue',
    tabId: tab.id
  });
  const result = reply?.status === 'complete' && reply.data ? reply.data : reply;
  if (result?.error) return { ok: false, error: result.error };
  if (!result?.processedCount) return { ok: false, error: 'Nothing was sent' };
  return { ok: true };
}

/**
 * On service-worker start: an item left 'sending' by a stopped worker is
 * marked failed (it may or may not have gone out: check before resending),
 * and queued items are picked up again.
 */
export async function initReplyQueue() {
  chrome.notifications?.onClicked?.addListener((id) => {
    if (String(id).startsWith(QUEUE_NOTIFICATION_PREFIX)) {
      openQueuePage().catch(err => reportError(err, { action: 'reply-queue-open' }));
      chrome.notifications.clear?.(id);
    }
  });
  for (const item of Object.values(await items())) {
    if (item.status === 'sending') await update(item.name, { status: 'failed', failure: 'Interrupted while sending; check the conversation before sending again' });
  }
  wakeAfter(1000);
}

// Notifications whose click opens the queue page.
export const QUEUE_NOTIFICATION_PREFIX = 'reply-queue-';

/** Show the Review Queue page: focus it if open, else open it. */
export async function openQueuePage() {
  const url = chrome.runtime.getURL('queue.html');
  const [open] = await chrome.tabs.query({ url });
  if (open) {
    await chrome.tabs.update(open.id, { active: true });
    if (open.windowId !== undefined) await chrome.windows?.update?.(open.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}

/**
 * After replies were prepared (a scheduled prepare-replies): tell the user
 * how many wait, and open the queue on click. Nothing when none wait.
 */
export async function notifyQueueReady() {
  const n = await pendingCount();
  if (!n) return;
  chrome.notifications.create(`${QUEUE_NOTIFICATION_PREFIX}${Date.now()}`, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: 'FusenLink',
    message: `${n} ${n === 1 ? 'reply' : 'replies'} ready to review. Click to open the Review Queue.`
  });
}

/** Pending items (the popup's "Review replies (N)"). */
export async function pendingCount() {
  return Object.values(await items()).filter(i => i.status === 'pending').length;
}
