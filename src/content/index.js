/**
 * ContentBridge — content script entry point.
 * Replaces the monolithic content.js with a thin orchestration layer
 * that loads playbooks from storage and delegates to the PlaybookEngine.
 */

import { PlaybookEngine } from './engine.js';
import { startWatching, stopWatching } from './url-watcher.js';
import { injectButtons, removeAllButtons } from '../ui/button-injector.js';
import * as Overlay from '../ui/overlay.js';
import { removePanel } from '../ui/ai-panel.js';
import { sendMessage, getSettings, storageGet } from '../shared/storage.js';
import { STORAGE_KEYS } from '../shared/constants.js';
import { MSG } from '../shared/messages.js';
import { DEFAULT_PLAYBOOKS } from '../defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../defaults/selectors.js';
import { DEFAULT_FRAGMENTS } from '../defaults/fragments.js';
import { AUTO_RUN_PARAM, consumeAutoRunToken } from '../shared/auto-run.js';
import { mergeRunSettings } from './run-settings.js';
import { advanceBulkQueue, abandonBulkQueue, resumeBulkQueueIfPending } from './bulk-queue.js';
import { listConversations, listParticipantNameElements, setConversationRegistry } from './conversations.js';
import { registryFor } from '../shared/registries.js';
import { installPageErrorReporting, reportError, reportWarning } from '../shared/error-reporter.js';

let currentEngine = null;
let loadedPlaybooks = null;
let loadedSelectors = null;
let loadedFragments = null;
let lastRunRequestedAt = 0;
const RUN_DEDUP_MS = 2000; // Ignore duplicate run requests within 2s

// One copy per page (SU-02). After an extension reload the background
// injects this script into open LinkedIn tabs; a tab that loaded after the
// reload already runs the manifest copy, and two live copies would both
// answer RUN_PLAYBOOK (double runs). The flag lives in this extension's
// isolated world, so the orphaned pre-reload copy doesn't count.
const isDuplicate = !!globalThis.__fusenlinkContent;
const ownerToken = Math.random().toString(36).slice(2);
if (!isDuplicate) globalThis.__fusenlinkContent = { startedAt: Date.now(), token: ownerToken };

// Errors on LinkedIn pages reach the sidecar through the background (ER-01).
if (!isDuplicate) installPageErrorReporting('content', window, { ownOnly: true });

// How often an orphaned copy checks whether the extension reloaded under it.
const ORPHAN_CHECK_MS = 5000;
let orphanTimer = null;

/**
 * True once this copy no longer owns the page: the extension reloaded or was
 * removed under it, or another copy took the page's slot.
 */
function isOrphaned() {
  return !chrome.runtime?.id || globalThis.__fusenlinkContent?.token !== ownerToken;
}

/**
 * The extension reloaded under this copy: stop watching the page and remove
 * this copy's buttons, so the newly injected copy owns the page. A run in
 * progress keeps its overlay — its Stop button is the only way to stop it.
 */
function teardownOrphan() {
  clearInterval(orphanTimer);
  stopWatching();
  removeAllButtons();
  if (!currentEngine) {
    try { Overlay.hideOverlay(); } catch {}
    try { removePanel(); } catch {}
  }
  console.log('[FusenLink] extension reloaded; this page script stopped (a new one took over)');
}

// Read before checkAutoRunParam scrubs it: a page opened by a bulk-queue
// hand-off must not also resume the queue (AR-10).
const landedWithAutoRun = new URLSearchParams(location.search).has(AUTO_RUN_PARAM);

async function initialize() {
  // Load playbooks and selectors from storage (with defaults fallback)
  await loadData();

  // Inject buttons for the current page
  injectForCurrentPage();

  // Auto-run the playbook a ?__fl-run=<token> hand-off was issued for (the
  // inbox-analysis panel and bulk queue use it to run per-thread playbooks).
  setTimeout(() => { checkAutoRunParam().catch(err => reportError(err, { action: 'auto-run', path: location.href })); }, 1500);

  // Resume any in-flight bulk queue (e.g. user clicked "Star All" earlier
  // and we landed on /messaging/ between thread visits).
  setTimeout(() => resumeBulkQueueIfPending({ landedWithAutoRun }).catch(err => reportError(err, { action: 'bulk-resume' })), 2000);

  // Check/refresh the saved LinkedIn session for headless runs (li_at capture).
  setTimeout(checkSessionCapture, 2500);

  orphanTimer = setInterval(() => { if (isOrphaned()) teardownOrphan(); }, ORPHAN_CHECK_MS);

  // Watch for URL changes (LinkedIn SPA navigation)
  startWatching((newUrl) => {
    if (isOrphaned()) { teardownOrphan(); return; }
    // Small delay to let LinkedIn render
    setTimeout(() => {
      removeAllButtons();
      injectForCurrentPage();
      checkAutoRunParam().catch(err => reportError(err, { action: 'auto-run', path: location.href }));
    }, 1000);
  });

  // Reload playbooks/selectors when storage changes (e.g., options page, remote update).
  // Use newValue from the change event directly for consistency across tabs.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    // Fragments only affect runs, not buttons — just swap them in.
    const fragChange = changes[STORAGE_KEYS.FRAGMENTS];
    if (fragChange) loadedFragments = fragChange.newValue || DEFAULT_FRAGMENTS;
    const pbChange = changes[STORAGE_KEYS.PLAYBOOKS];
    const selChange = changes[STORAGE_KEYS.SELECTORS];
    if (!pbChange && !selChange) return;

    if (pbChange?.newValue) loadedPlaybooks = pbChange.newValue;
    if (selChange?.newValue) loadedSelectors = selChange.newValue;
    setConversationRegistry(registryFor(loadedSelectors, 'linkedin.messaging'));
    // Fall back to full reload if newValue is missing (deletion)
    if ((pbChange && !pbChange.newValue) || (selChange && !selChange.newValue)) {
      loadData().then(() => { removeAllButtons(); injectForCurrentPage(); });
    } else {
      removeAllButtons();
      injectForCurrentPage();
    }
  });

  // Listen for messages from background (e.g., scheduled runs)
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === MSG.RUN_PLAYBOOK && message.playbookId) {
      runPlaybook(message.playbookId, message.params, message.source || 'request', { continuation: !!message.continuation }).then((result) => {
        // Refusals (already_running, not_found, daily_limit) are errors, not completions.
        sendResponse({ type: MSG.PLAYBOOK_STATUS, status: result?.error ? 'error' : 'complete', data: result });
        // Also tell the background directly, in case the worker that sent
        // the run restarted while it ran (its reply channel is gone). Not
        // for an already_running refusal: the run in this tab is still live,
        // and RUN_COMPLETE would drop its record (AR-34).
        if (result?.error !== 'already_running') {
          sendMessage({ action: MSG.RUN_COMPLETE, playbookId: message.playbookId, result });
        }
      });
      return true; // async response
    }

    if (message.type === MSG.STOP_PLAYBOOK) {
      if (currentEngine) {
        currentEngine.stop();
        sendResponse({ type: MSG.PLAYBOOK_STATUS, status: 'stopped' });
      } else {
        sendResponse({ type: MSG.PLAYBOOK_STATUS, status: 'idle' });
      }
      return true;
    }

    if (message.type === MSG.GET_STATUS) {
      sendResponse({
        type: MSG.PLAYBOOK_STATUS,
        // A run an orphaned copy left going in this page counts (review F2).
        status: currentEngine || Overlay.isForeignRunInProgress() ? 'running' : 'idle'
      });
      return true;
    }

    // Live inbox name extraction (for reply detection)
    if (message.type === 'extractInboxNames') {
      const names = [];
      const profileUrls = [];
      // Per conversation: did we send the last message? LinkedIn's preview
      // reads "You: ..." in that case (reply detection must ignore those).
      const lastFromMe = [];
      const sentByMe = (card) => {
        const snippet = card.querySelector('[class*="message-snippet"], [class*="snippet"]');
        const text = (snippet ? snippet.textContent : card.textContent) || '';
        return snippet ? /^\s*You:/.test(text) : /(^|\s)You:\s/.test(text);
      };

      // Walk up from each name node to its conversation card and try to extract
      // a /in/<slug> profile URL for that participant. Cards typically wrap an
      // anchor to /messaging/thread/... but the participant's profile URL may
      // appear on a sibling/inner anchor or in an avatar's href.
      // Cards and names come from the linkedin.messaging registry (AR-35).
      listConversations().forEach(({ card, name }) => {
        names.push(name);
        lastFromMe.push(sentByMe(card));

        let slug = '';
        const profileAnchor = card.querySelector('a[href*="/in/"]');
        if (profileAnchor) {
          const m = profileAnchor.getAttribute('href').match(/\/in\/([^\/?#]+)/);
          if (m) slug = m[1];
        }
        profileUrls.push(slug || null);
      });

      // Fallback for layouts where there's no obvious card wrapper.
      if (names.length === 0) {
        listParticipantNameElements().forEach(el => {
          const name = el.textContent.trim();
          if (!name) return;
          names.push(name);
          const card = el.closest('li, div');
          lastFromMe.push(card ? sentByMe(card) : null);
          let slug = '';
          const anchor = el.closest('a[href*="/in/"]') ||
            el.closest('li, div')?.querySelector('a[href*="/in/"]');
          if (anchor) {
            const m = anchor.getAttribute('href').match(/\/in\/([^\/?#]+)/);
            if (m) slug = m[1];
          }
          profileUrls.push(slug || null);
        });
      }

      sendResponse({ names, profileUrls, lastFromMe });
      return true;
    }
  });
}

/**
 * Load playbooks and selector registries from storage.
 */
async function loadData() {
  try {
    const data = await storageGet([STORAGE_KEYS.PLAYBOOKS, STORAGE_KEYS.SELECTORS, STORAGE_KEYS.FRAGMENTS]);
    loadedPlaybooks = data[STORAGE_KEYS.PLAYBOOKS] || DEFAULT_PLAYBOOKS;
    loadedSelectors = data[STORAGE_KEYS.SELECTORS] || DEFAULT_SELECTOR_REGISTRIES;
    setConversationRegistry(registryFor(loadedSelectors, 'linkedin.messaging'));
    loadedFragments = data[STORAGE_KEYS.FRAGMENTS] || DEFAULT_FRAGMENTS;
  } catch (err) {
    console.warn('ContentBridge: failed to load from storage, using defaults', err);
    reportWarning(err, { action: 'load-playbooks', detail: 'using built-in defaults' });
    loadedPlaybooks = DEFAULT_PLAYBOOKS;
    loadedSelectors = DEFAULT_SELECTOR_REGISTRIES;
    setConversationRegistry(registryFor(loadedSelectors, 'linkedin.messaging'));
    loadedFragments = DEFAULT_FRAGMENTS;
  }
}

/**
 * Inject buttons for playbooks that match the current page URL.
 */
async function injectForCurrentPage() {
  if (!loadedPlaybooks) await loadData();

  const settings = await getSettings();
  injectButtons(loadedPlaybooks, settings, (playbookId) => {
    runPlaybook(playbookId, {}, 'button').then((result) => {
      // The background takes it from here: a failure screenshot, or another
      // pass after a reload (repeatAfterReload).
      if (result?.error !== 'already_running') sendMessage({ action: MSG.RUN_COMPLETE, playbookId, result, source: 'button' });
    });
  });
}

/**
 * Run a playbook by ID.
 * @param {string} playbookId
 * @returns {Promise<Object>} Run results
 */
async function runPlaybook(playbookId, params = {}, source = null, { continuation = false } = {}) {
  if (isOrphaned()) {
    showToast('FusenLink was updated. Refresh this tab to use it.');
    return { error: 'orphaned' };
  }
  // Prevent multiple concurrent runs and rapid double-clicks
  const now = Date.now();
  if (Overlay.isForeignRunInProgress()) {
    // The copy from before an extension update is still running here: two
    // engines would click the same page (review F2).
    showToast('A FusenLink run from before the update is still going in this tab. Let it finish or stop it first.');
    return { error: 'already_running' };
  }
  if (currentEngine || (now - lastRunRequestedAt) < RUN_DEDUP_MS) {
    console.warn('ContentBridge: playbook already running or duplicate request');
    return { error: 'already_running' };
  }
  lastRunRequestedAt = now;

  // Read the current playbooks, not the ones this page loaded at start: a
  // copy injected while the extension was updating read storage before the
  // new versions were written and missed the change (Oct 31: reply-unread
  // ran v2 although storage had v3).
  await loadData();
  const playbook = loadedPlaybooks[playbookId];
  if (!playbook) {
    console.error(`ContentBridge: playbook "${playbookId}" not found`);
    reportWarning(`playbook not found`, { action: 'run', playbookId });
    abandonBulkQueue(playbookId).catch(() => {});
    return { error: 'not_found' };
  }

  // Daily run limit — every run path ends here, so this is the one place it's
  // enforced. Fail closed: no answer from the background means no run. A
  // later pass of a repeatAfterReload run (sent only by the background,
  // after this page reloaded) is part of the run that already claimed.
  const claim = continuation ? { allowed: true } : await sendMessage({ action: MSG.CLAIM_DAILY_RUN, playbookId });
  if (!claim || !claim.allowed) {
    // A reply without `allowed` is the background failing, not a limit.
    const limited = claim && claim.allowed === false;
    const why = limited
      ? `Daily limit reached for ${playbook.name} (${claim.used}/${claim.limit} runs today). Change it in Options → Daily Limits.`
      : `Could not check the daily run limit${claim?.error ? ` (${claim.error})` : ''}, so the playbook was not started.`;
    console.warn(`ContentBridge: ${why}`);
    if (!limited) reportError(why, { action: 'claim-daily-run', playbookId, detail: claim?.error });
    showToast(why);
    abandonBulkQueue(playbookId).catch(() => {});
    return limited
      ? { error: 'daily_limit', used: claim.used, limit: claim.limit }
      : { error: 'daily_limit_unavailable', detail: claim?.error };
  }

  // The playbook's page registry, with the shared base entries underneath.
  const selectorRegistry = registryFor(loadedSelectors, playbook.selectors);

  // User settings tune the invitation playbooks; others keep their own
  // rate limits (see run-settings.js).
  const mergedSettings = mergeRunSettings(playbook, await getSettings());

  // Create and run the engine
  currentEngine = new PlaybookEngine(playbook, selectorRegistry, mergedSettings, {
    params,
    source,
    fragments: loadedFragments || DEFAULT_FRAGMENTS
  });

  try {
    const result = await currentEngine.run();
    // After completion, if there's a pending bulk queue and this run was the
    // current bulk item, advance to the next one.
    advanceBulkQueue(playbookId).catch(err => reportError(err, { action: 'bulk-advance', playbookId }));
    return result;
  } catch (err) {
    console.error('ContentBridge: playbook error', err);
    reportError(err, { action: 'run', playbookId, path: location.href });
    abandonBulkQueue(playbookId).catch(() => {});
    return { error: err.message };
  } finally {
    currentEngine = null;
  }
}

/**
 * If the URL carries ?__fl-run=<token>, redeem the token (single-use, issued
 * by an extension context — see shared/auto-run.js) and fire the playbook it
 * maps to, then scrub the param so a manual reload doesn't re-trigger it.
 * Used by the AI panel's per-item action buttons and the bulk queue to hand
 * off from inbox-analysis to star-thread / mark-as-other / draft-reply.
 * A bare playbook id or any unknown token does nothing.
 */
async function checkAutoRunParam() {
  let token;
  try {
    const params = new URLSearchParams(location.search);
    token = params.get(AUTO_RUN_PARAM);
    if (!token) return;
    // Scrub the param immediately so retries / reloads don't re-fire.
    params.delete(AUTO_RUN_PARAM);
    const qs = params.toString();
    const newUrl = location.pathname + (qs ? `?${qs}` : '') + location.hash;
    history.replaceState(history.state, '', newUrl);
  } catch {
    return;
  }
  const id = await consumeAutoRunToken(token);
  if (!id) {
    console.warn('ContentBridge: ignoring ?__fl-run with an invalid or expired token');
    return;
  }
  if (!loadedPlaybooks || !loadedPlaybooks[id]) return;
  // Defer one tick so the user sees the navigation land before the panel pops.
  setTimeout(() => { runPlaybook(id, {}, 'auto-run'); }, 200);
}

/**
 * On boot, ask the background to (re)capture the LinkedIn session so headless /
 * unattended runs stay authenticated. The background does the actual capture
 * (li_at is httpOnly — only the background can read it via chrome.cookies) and
 * honors the sessionAutoSave setting. If a previously-expired session was just
 * refreshed by this login, show a brief toast so the user knows headless runs
 * work again.
 */
async function checkSessionCapture() {
  try {
    const prior = await sendMessage({ action: MSG.GET_SESSION });
    const wasExpired = prior && prior.status === 'expired';

    const result = await sendMessage({ action: MSG.CAPTURE_SESSION });
    if (result && result.loggedIn && wasExpired && result.refreshed) {
      showToast('FusenLink session refreshed — headless runs re-enabled.');
    }
  } catch {
    // Background not ready or messaging failed — non-critical, ignore.
  }
}

/**
 * Lightweight, self-dismissing toast independent of the progress overlay.
 * @param {string} text
 */
function showToast(text) {
  try {
    const el = document.createElement('div');
    el.textContent = text;
    el.setAttribute('data-fusenlink-ui', 'session-toast');
    Object.assign(el.style, {
      position: 'fixed',
      bottom: '20px',
      right: '20px',
      zIndex: '2147483647',
      background: '#137333',
      color: '#fff',
      padding: '10px 16px',
      borderRadius: '6px',
      font: '13px/1.4 -apple-system, system-ui, sans-serif',
      boxShadow: '0 2px 8px rgba(0,0,0,0.25)',
      maxWidth: '320px',
      opacity: '0',
      transition: 'opacity 0.2s ease'
    });
    document.body.appendChild(el);
    requestAnimationFrame(() => { el.style.opacity = '1'; });
    setTimeout(() => {
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 300);
    }, 4000);
  } catch {
    // DOM not available — ignore.
  }
}

// Initialize on various load events to handle LinkedIn's SPA behavior
function boot() {
  initialize().catch((err) => {
    console.error('ContentBridge init error:', err);
    reportError(err, { action: 'content-init', path: location.href });
  });
}

if (isDuplicate) {
  console.log('[FusenLink] a page script is already running in this tab; not starting a second copy');
} else {
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    boot();
  } else {
    document.addEventListener('DOMContentLoaded', boot);
  }

  // Also handle window load as a fallback
  window.addEventListener('load', () => {
    // Re-inject buttons if they were removed (LinkedIn sometimes clears DOM)
    if (loadedPlaybooks && !isOrphaned()) {
      setTimeout(() => injectForCurrentPage(), 1000);
    }
  });
}
