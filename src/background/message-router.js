/**
 * MessageRouter — central message handler for the background service worker.
 * Replaces the old bare onMessage listener in background.js.
 */

import { MSG } from '../shared/messages.js';
import * as Store from './playbook-store.js';
import { DEFAULT_PLAYBOOKS } from '../defaults/playbooks.js';
import { getSchedules, setSchedule, deleteSchedule, handleRunResult } from './scheduler.js';
import * as AI from './ai-client.js';
import * as Data from './data-store.js';
import * as Seq from './sequence-manager.js';
import { checkForReplies } from './reply-detector.js';
import * as Cohort from './cohort-manager.js';
import * as Session from './session-manager.js';
import { getTargetLinkedInTab } from './tab-selector.js';
import { dispatchRun, getActiveRunTab, getActiveRuns, completeRun, noteClaim, stopRepeating, continueAfterReload } from './run-dispatch.js';
import { pushEvent, sendExtError } from './ws-bridge.js';
import { reportError, sanitizeContext } from '../shared/error-reporter.js';
import { markReloading } from './reinject.js';
import * as DailyLimits from './daily-limits.js';
import * as ReplyCoach from './reply-coach.js';
import * as ReplyQueue from './reply-queue.js';
import { isLinkedInUrl } from '../shared/urls.js';

/**
 * Initialize the message router.
 */
export function initMessageRouter() {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    handleMessage(message, sender, sendResponse);
    return true; // Keep channel open for async responses
  });
}

// Actions a content script (running inside linkedin.com, next to page
// content written by other people) may ask for. Everything else — saving
// playbooks/selectors/settings, AI config, sessions, running playbooks —
// is limited to extension pages (popup/options) and the sidecar bridge.
export const CONTENT_SCRIPT_ACTIONS = new Set([
  MSG.GET_SETTINGS,
  MSG.AI_REQUEST,
  MSG.STORE_DATA,
  MSG.LOG_ACTIVITY,
  MSG.RUN_TRACE,
  MSG.GET_SESSION,   // status only — the cookie is stripped below
  MSG.CAPTURE_SESSION,
  MSG.CLAIM_DAILY_RUN,  // every run claims against the daily limit first
  MSG.RUN_COMPLETE,     // a run finished in this tab
  MSG.REPORT_ERROR,     // rebuilt, size-capped and rate limited (acceptErrorReport)
  MSG.FOCUS_TAB,        // only ever focuses the sender's own tab
  'openTab'
]);

/**
 * Classify who sent a message.
 *  - 'bridge':    the sidecar WebSocket bridge (handleMessage called with no sender)
 *  - 'extension': an extension page — popup, or options (even when opened in a tab)
 *  - 'content':   a content script in a web page
 * @param {chrome.runtime.MessageSender|null} sender
 * @returns {'bridge'|'extension'|'content'}
 */
export function senderTier(sender) {
  if (!sender) return 'bridge';
  // The privileged tier is granted only on proof — a sender URL on this
  // extension's origin. Anything else is treated as a content script:
  // Chrome omits `tab` for some page contexts, and "no tab" used to mean
  // "extension page" (AR-26).
  const extensionOrigin = chrome.runtime.getURL('');
  const ownExtension = !sender.id || !chrome.runtime.id || sender.id === chrome.runtime.id;
  if (ownExtension && sender.url && extensionOrigin && sender.url.startsWith(extensionOrigin)) return 'extension';
  return 'content';
}

/**
 * @param {string} action
 * @param {'bridge'|'extension'|'content'} tier
 * @returns {boolean}
 */
export function isActionAllowed(action, tier) {
  return tier !== 'content' || CONTENT_SCRIPT_ACTIONS.has(action);
}

/**
 * Route a message to the appropriate handler.
 * @param {Object} message
 * @param {chrome.runtime.MessageSender|null} sender - null for the sidecar bridge
 * @param {Function} sendResponse
 */
export async function handleMessage(message, sender, sendResponse) {
  const tier = senderTier(sender);
  if (!isActionAllowed(message.action, tier)) {
    console.warn(`MessageRouter: blocked "${message.action}" from a content script (${sender?.url || 'unknown'})`);
    sendResponse({ error: `Action "${message.action}" is not allowed from a content script` });
    return;
  }
  try {
    switch (message.action) {
      // Settings (backwards compatible with old message format)
      case MSG.GET_SETTINGS: {
        const settings = await Store.getSettings();
        sendResponse(settings);
        break;
      }

      case MSG.SET_SETTINGS: {
        if (message.settings) {
          await Store.saveSettings(message.settings);
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, error: 'No settings provided' });
        }
        break;
      }

      // Playbook CRUD
      case MSG.GET_PLAYBOOK: {
        const playbook = await Store.getPlaybook(message.playbookId);
        sendResponse(playbook);
        break;
      }

      case MSG.GET_ALL_PLAYBOOKS: {
        const playbooks = await Store.getAllPlaybooks();
        sendResponse(playbooks);
        break;
      }

      case MSG.SAVE_PLAYBOOK: {
        if (message.playbook) {
          const { warnings } = await Store.savePlaybook(message.playbook);
          sendResponse(warnings.length ? { success: true, warnings } : { success: true });
        } else {
          sendResponse({ success: false, error: 'No playbook provided' });
        }
        break;
      }

      case MSG.DELETE_PLAYBOOK: {
        const id = message.playbookId;
        if (!id) {
          sendResponse({ success: false, error: 'No playbookId provided' });
        } else if (DEFAULT_PLAYBOOKS[id]) {
          // Its launcher entry, schedule and limits would outlive it.
          sendResponse({ success: false, error: `"${id}" is a built-in playbook and can't be deleted` });
        } else if (!(await Store.getPlaybook(id))) {
          sendResponse({ success: false, error: `No playbook "${id}"` });
        } else {
          await Store.deletePlaybook(id);
          sendResponse({ success: true });
        }
        break;
      }

      // Selector registries
      case MSG.GET_SELECTORS: {
        const selectors = await Store.getSelectors(message.registryKey);
        sendResponse(selectors);
        break;
      }

      case MSG.GET_FRAGMENTS: {
        sendResponse(await Store.getFragments());
        break;
      }

      case MSG.SAVE_FRAGMENT: {
        if (message.name && message.fragment) {
          await Store.saveFragment(message.name, message.fragment);
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, error: 'Missing name or fragment' });
        }
        break;
      }

      case MSG.SAVE_SELECTORS: {
        if (message.registryKey && message.registry) {
          await Store.saveSelectors(message.registryKey, message.registry);
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, error: 'Missing registryKey or registry' });
        }
        break;
      }

      // Scheduling
      case MSG.GET_SCHEDULES: {
        const schedules = await getSchedules();
        sendResponse(schedules);
        break;
      }

      case MSG.SET_SCHEDULE: {
        if (message.playbookId && message.config) {
          await setSchedule(message.playbookId, message.config);
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, error: 'Missing playbookId or config' });
        }
        break;
      }

      case MSG.DELETE_SCHEDULE: {
        if (message.playbookId) {
          await deleteSchedule(message.playbookId);
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, error: 'Missing playbookId' });
        }
        break;
      }

      // Playbook execution — forward to content script on active LinkedIn tab
      case MSG.RUN_PLAYBOOK: {
        sendResponse(await dispatchRun(message.playbookId, { params: message.params }));
        break;
      }

      case MSG.STOP_PLAYBOOK: {
        // The tab actually running a playbook, if any; else the usual pick.
        const activeTabId = await getActiveRunTab();
        const tab = activeTabId ? { id: activeTabId } : await getTargetLinkedInTab();
        if (!tab) {
          sendResponse({ status: 'no_tab' });
          break;
        }
        stopRepeating(tab.id); // no further passes, even if the tab is reloading
        chrome.tabs.sendMessage(tab.id, { type: MSG.STOP_PLAYBOOK }, (result) => {
          if (chrome.runtime.lastError) {
            sendResponse({ error: chrome.runtime.lastError.message });
          } else {
            sendResponse(result || { status: 'stop_sent' });
          }
        });
        break;
      }

      case MSG.GET_STATUS: {
        // The tab actually running a playbook, if any; else the usual pick.
        const activeTabId = await getActiveRunTab();
        const tab = activeTabId ? { id: activeTabId } : await getTargetLinkedInTab();
        if (!tab) {
          sendResponse({ status: 'no_tab' });
          break;
        }
        chrome.tabs.sendMessage(tab.id, { type: MSG.GET_STATUS }, (result) => {
          if (chrome.runtime.lastError) {
            sendResponse({ error: chrome.runtime.lastError.message });
          } else {
            sendResponse(result || { status: 'unknown' });
          }
        });
        break;
      }

      case MSG.RUN_COMPLETE: {
        // If this worker restarted mid-run, the dispatch waiting for the
        // result is gone — record a scheduled run's outcome from here.
        // An already_running refusal means the tab's run is still going:
        // keep its record (AR-34; older content scripts still send these).
        if (message.result?.error === 'already_running') { sendResponse({ success: true }); break; }
        const record = sender?.tab ? await completeRun(sender.tab.id) : null;
        sendResponse({ success: true });
        if (message.result?.error && !message.result.quiet && sender?.tab) screenshotFailedRun(sender.tab, message.playbookId, message.result.runId);
        // A run nobody waits for may get more passes after a reload; a
        // scheduled run's outcome is recorded once, after the last pass.
        if (message.result?.repeat && sender?.tab) {
          continueAfterReload(sender.tab.id, message.playbookId, message.result, record?.source || 'button').then((combined) => {
            if (record?.source === 'scheduler') handleRunResult(message.playbookId, combined || message.result);
          }).catch(err => reportError(err, { action: 'repeat-after-reload', playbookId: message.playbookId }));
        } else if (record?.source === 'scheduler') {
          handleRunResult(message.playbookId, message.result);
        }
        break;
      }

      // AI
      case MSG.AI_REQUEST: {
        if (message.aiType === 'reply_options' && !message.systemPrompt) {
          // Reply options learn from the user's past decisions (reply-coach.js).
          // Five options with reasons outgrow the default 1024 tokens; a
          // cut-off answer isn't JSON (seen Oct 31), so ask once more.
          const profile = await ReplyCoach.getReplyProfile();
          const request = {
            systemPrompt: ReplyCoach.replyOptionsPrompt(profile),
            userMessage: await ReplyCoach.buildReplyRequest(message.input, undefined, profile),
            jsonMode: true,
            maxTokens: ReplyCoach.REPLY_MAX_TOKENS
          };
          let result = await AI.chat(request);
          // The retry asks for less: long threads (17 messages, Nov 12)
          // came back unreadable twice at full length.
          if (!result?.error && !Array.isArray(result?.parsed?.options)) {
            result = await AI.chat({ ...request, userMessage: `${request.userMessage}\n\n${ReplyCoach.shortRetry(profile)}` });
          }
          if (!result?.error && !Array.isArray(result?.parsed?.options)) {
            sendResponse({ error: "the AI's answer couldn't be read (twice)" });
            break;
          }
          if (result?.parsed) result.parsed = await ReplyCoach.shapeReplyOptions(result.parsed, message.input, undefined, profile);
          sendResponse(result);
          break;
        }
        const result = await AI.chat({
          systemPrompt: message.systemPrompt || getDefaultPrompt(message.aiType),
          userMessage: typeof message.input === 'string'
            ? message.input
            : JSON.stringify(message.input, null, 2),
          jsonMode: message.jsonMode !== false  // default true; explicit false respected
        });
        // Text that goes out under the user's name never has an em dash
        // (their rule; models write them anyway).
        if (WRITES_AS_USER.has(message.aiType) && result?.parsed) cleanDrafts(result.parsed, await ReplyCoach.getReplyProfile());
        sendResponse(result);
        break;
      }

      case MSG.AI_CONFIGURE: {
        if (message.config) {
          sendResponse(await AI.saveConfig(message.config));
        } else {
          sendResponse({ success: false, error: 'No config provided' });
        }
        break;
      }

      case MSG.AI_STATUS: {
        // message.config: test a candidate config without saving it.
        const status = await AI.getStatus(message.config);
        sendResponse(status);
        break;
      }

      // Data store
      case MSG.STORE_DATA: {
        const result = await Data.storeData(
          message.collection,
          message.data,
          message.options || {}
        );
        sendResponse(result);
        break;
      }

      // Bug 14: expose dailyLimits via message-router so CLI can manage them
      case MSG.GET_DAILY_LIMITS: {
        sendResponse(await DailyLimits.getLimits());
        break;
      }

      case MSG.CLAIM_DAILY_RUN: {
        const claim = await DailyLimits.claimRun(message.playbookId);
        if (claim?.allowed && sender?.tab) noteClaim(sender.tab.id, message.playbookId);
        sendResponse(claim);
        break;
      }

      case MSG.GET_REPLY_QUEUE: {
        sendResponse(await ReplyQueue.getQueue());
        break;
      }

      case MSG.REPLY_QUEUE_ACTION: {
        sendResponse(await ReplyQueue.act({ name: message.name, op: message.op, text: message.text, choice: message.choice }));
        break;
      }

      case MSG.OPEN_REPLY_QUEUE: {
        const url = chrome.runtime.getURL('queue.html');
        const [open] = await chrome.tabs.query({ url });
        if (open) await chrome.tabs.update(open.id, { active: true });
        else await chrome.tabs.create({ url });
        sendResponse({ success: true, pending: await ReplyQueue.pendingCount() });
        break;
      }

      case MSG.GET_REPLY_STATS: {
        sendResponse(await ReplyCoach.replyStats());
        break;
      }

      case MSG.GET_REPLY_PROFILE: {
        sendResponse({ profile: await ReplyCoach.getReplyProfile() });
        break;
      }

      case MSG.SET_REPLY_PROFILE: {
        const res = await ReplyCoach.saveReplyProfile(message.profile);
        sendResponse(res.success ? res : { error: `Not saved: ${res.errors.join('; ')}`, errors: res.errors });
        break;
      }

      case MSG.GET_DAILY_RUNS: {
        sendResponse(await DailyLimits.getTodayRuns());
        break;
      }

      case MSG.SET_DAILY_LIMITS: {
        // Bug 31: validate input shape — coerce strings, drop invalid keys,
        // reject anything that isn't an object.
        if (!message.limits || typeof message.limits !== 'object') {
          sendResponse({ success: false, error: 'limits must be an object' });
          break;
        }
        const cleaned = {};
        for (const [k, v] of Object.entries(message.limits)) {
          const n = parseInt(v, 10);
          if (Number.isFinite(n) && n >= 0 && n <= 10000) {
            cleaned[k] = n;
          }
        }
        // Merge: a form that sends only some playbooks must not make the
        // rest unlimited (AR-07).
        await DailyLimits.saveLimits(cleaned);
        sendResponse({ success: true, applied: cleaned });
        break;
      }

      case MSG.LOG_ACTIVITY: {
        const result = await Data.logActivity(message.entry || {});
        sendResponse(result || { success: true });
        break;
      }

      // Live step-by-step trace from the engine — forwarded to the sidecar
      // so `fusenlink logs` / `run --follow` can show what a run is doing.
      case MSG.FOCUS_TAB: {
        // Only the sender's own tab (playbooks need a visible tab for menus).
        const t = sender?.tab;
        if (!t) { sendResponse({ error: 'focusTab: no sender tab' }); break; }
        await bringTabForward(t);
        sendResponse({ success: true });
        break;
      }

      case MSG.CAPTURE_TAB: {
        sendResponse(await captureLinkedInTab({ focus: !!message.focus }));
        break;
      }

      case MSG.GET_ACTIVE_RUNS: {
        sendResponse({ runs: await getActiveRuns() });
        break;
      }

      case MSG.REPORT_ERROR: {
        const entry = acceptErrorReport(message.entry, sender, tier);
        if (entry) sendExtError(entry);
        sendResponse(entry ? { success: true } : { success: false, error: 'error report rejected' });
        break;
      }

      case MSG.RUN_TRACE: {
        // Batched (`entries`) from the engine; single `entry` still accepted.
        pushEvent({ type: MSG.RUN_TRACE, entries: message.entries || (message.entry ? [message.entry] : []) });
        sendResponse({ success: true });
        break;
      }

      case MSG.GET_DATA: {
        const data = await Data.getData(message.collection, message.options || {});
        sendResponse(data);
        break;
      }

      case MSG.DELETE_DATA: {
        const result = await Data.deleteData(message.collection);
        sendResponse(result);
        break;
      }

      // Sequences
      case MSG.CREATE_SEQUENCE: {
        const seq = await Seq.createSequence(message);
        sendResponse(seq);
        break;
      }
      case MSG.GET_SEQUENCES: {
        const seqs = await Seq.getSequences();
        sendResponse(seqs);
        break;
      }
      case MSG.GET_SEQUENCE: {
        const seq = await Seq.getSequence(message.sequenceId);
        sendResponse(seq);
        break;
      }
      case MSG.DELETE_SEQUENCE: {
        await Seq.deleteSequence(message.sequenceId);
        sendResponse({ success: true });
        break;
      }
      case MSG.ENROLL_CONTACTS: {
        const result = await Seq.enrollContacts(message.sequenceId, message.contacts);
        sendResponse(result);
        break;
      }
      case MSG.MARK_REPLIED: {
        await Seq.markReplied(message.sequenceId, message.profileUrl);
        sendResponse({ success: true });
        break;
      }
      case MSG.PROCESS_SEQUENCES: {
        const ready = await Seq.processSequences();
        sendResponse(ready);
        break;
      }
      case MSG.RECORD_MESSAGE_SENT: {
        await Seq.recordMessageSent(message.sequenceId, message.profileUrl, message.messageText);
        sendResponse({ success: true });
        break;
      }
      case MSG.SET_SEQUENCE_STATUS: {
        await Seq.setSequenceStatus(message.sequenceId, message.status);
        sendResponse({ success: true });
        break;
      }
      case MSG.RESTAGGER_SEQUENCE: {
        const result = await Seq.restagger(message.sequenceId);
        sendResponse(result || { error: 'Sequence not found' });
        break;
      }

      case MSG.CHECK_REPLIES: {
        const result = await checkForReplies();
        sendResponse(result);
        break;
      }

      // Cohort
      case MSG.GET_COHORT: {
        const config = await Cohort.getCohortConfig();
        sendResponse(config);
        break;
      }
      case MSG.SAVE_COHORT: {
        // `edits` (options form) are applied under the cohort lock;
        // `config` replaces the whole record (CLI/back-compat).
        if (message.edits) await Cohort.applyLocalEdits(message.edits);
        else await Cohort.saveCohortConfig(message.config);
        sendResponse({ success: true });
        break;
      }
      case MSG.SYNC_COHORT: {
        await Cohort.syncCohortData();
        sendResponse({ success: true });
        break;
      }
      case MSG.GET_LEADERBOARD: {
        const lb = await Cohort.getLeaderboard();
        sendResponse(lb);
        break;
      }
      case MSG.GET_CONTENT_CALENDAR: {
        const cal = await Cohort.getContentCalendar();
        sendResponse(cal);
        break;
      }
      case MSG.GET_SHARED_TEMPLATES: {
        const templates = await Cohort.getSharedTemplates();
        sendResponse(templates);
        break;
      }
      case MSG.DETECT_WARM_INTROS: {
        const intros = await Cohort.detectWarmIntros(message.targetProfileUrl);
        sendResponse(intros);
        break;
      }
      case MSG.UPLOAD_MY_CONNECTIONS: {
        const result = await Cohort.uploadMyConnections();
        sendResponse({ success: result });
        break;
      }

      // LinkedIn session (li_at) capture for headless/unattended runs
      case MSG.CAPTURE_SESSION: {
        const result = await Session.captureSession();
        sendResponse(result);
        break;
      }
      case MSG.GET_SESSION: {
        const session = await Session.getSession();
        if (!session) {
          sendResponse({ status: 'none' });
        } else if (tier === 'content') {
          // The li_at cookie never leaves the background for a web page context.
          sendResponse({ status: session.status, capturedAt: session.capturedAt });
        } else {
          sendResponse(session);
        }
        break;
      }
      case MSG.CLEAR_SESSION: {
        const result = await Session.clearSession();
        sendResponse(result);
        break;
      }
      case MSG.SET_SESSION_STATUS: {
        const result = await Session.setSessionStatus(message.status);
        sendResponse(result);
        break;
      }

      // Tab management
      case 'openTab': {
        if (message.url && tier === 'content' && !isLinkedInUrl(message.url)) {
          sendResponse({ success: false, error: 'openTab from a page: only linkedin.com URLs are allowed' });
        } else if (message.url) {
          const tab = await chrome.tabs.create({ url: message.url, active: false });
          sendResponse({ success: true, tabId: tab.id });
        } else {
          sendResponse({ success: false, error: 'No URL provided' });
        }
        break;
      }

      // Development: reload the extension
      case 'systemReload':
        console.log('Dev reload requested:', message.reason);
        // The next worker re-injects the content script into open LinkedIn
        // tabs (SU-02), whether or not Chrome reports this as an update.
        await markReloading();
        sendResponse({ success: true });
        // Give sendResponse time to reach the sender, then reload
        setTimeout(() => chrome.runtime.reload(), 100);
        break;

      default:
        sendResponse({ error: `Unknown action: ${message.action}` });
    }
  } catch (err) {
    console.error('MessageRouter error:', err);
    reportError(err, { action: message?.action });
    sendResponse({ error: err.message });
  }
}

/**
 * Screenshot of the LinkedIn tab (the running one, else the usual target).
 * Chrome can only capture the tab showing in its window; unless `focus`,
 * a background tab is reported rather than brought forward, so nothing
 * changes on the user's screen.
 * @returns {Promise<{dataUrl: string, tabId: number, url: string}|{error: string}>}
 */
async function captureLinkedInTab({ focus = false } = {}) {
  const runTabId = await getActiveRunTab();
  let tab = runTabId ? await chrome.tabs.get(runTabId).catch(() => null) : null;
  if (!tab) tab = await getTargetLinkedInTab();
  if (!tab) return { error: 'No LinkedIn tab open' };
  if (!tab.active) {
    if (!focus) return { error: 'The LinkedIn tab is not the visible tab in its window (Chrome can only capture that one). Use --focus to bring it to the front.' };
    await bringTabForward(tab);
    await new Promise(r => setTimeout(r, 300)); // let it paint
  }
  const dataUrl = await new Promise((resolve) => {
    chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }, (url) => {
      const err = chrome.runtime.lastError?.message;
      if (!err) return resolve(url);
      // Chrome requires <all_urls> (or a toolbar click) to capture a tab.
      resolve({ error: /all_urls|activeTab/.test(err)
        ? 'Screenshots need a one-time permission: FusenLink Options → Allow screenshots.'
        : /readback/.test(err)
          ? `${err} — the Chrome window isn't being drawn (minimized or the screen is locked). --focus restores a minimized window.`
          : err });
    });
  });
  if (dataUrl?.error) return dataUrl;
  return { dataUrl, tabId: tab.id, url: tab.url };
}

/**
 * A run failed: send the sidecar a screenshot of its tab, tagged with the
 * run id, so `fusenlink errors` can show what the page looked like. Only
 * when the tab is already showing — a failure never steals focus — and
 * silently skipped without the screenshot permission.
 */
/**
 * Make a tab the visible one: active in its window, the window focused and,
 * if minimized, restored (a minimized window isn't painted, and Chrome
 * throttles its pages' timers — a scheduled run there crawled for 30 min).
 * @param {{id: number, windowId: number}} tab
 */
async function bringTabForward(tab) {
  await new Promise(r => chrome.tabs.update(tab.id, { active: true }, r));
  const win = await new Promise(r => (chrome.windows.get ? chrome.windows.get(tab.windowId, r) : r(null)));
  await new Promise(r => chrome.windows.update(tab.windowId, win?.state === 'minimized' ? { focused: true, state: 'normal' } : { focused: true }, r));
}

function screenshotFailedRun(tab, playbookId, runId) {
  if (!tab.active || !runId || !chrome.tabs.captureVisibleTab) return;
  chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }, (dataUrl) => {
    if (chrome.runtime.lastError || !dataUrl) return;
    pushEvent({ type: 'runScreenshot', runId, playbookId, dataUrl });
  });
}

// Error reports from pages and content scripts (ER-01). Their fields are
// rebuilt here — a content script is page-adjacent and untrusted — and each
// sender is rate limited.
const ERROR_REPORT_MAX_BYTES = 8 * 1024;
const ERROR_REPORTS_PER_MINUTE = 20;
const errorReportRates = new Map(); // sender key → { windowStart, n }

/**
 * @returns {Object|null} a clean entry, or null when rejected
 */
export function acceptErrorReport(entry, sender, tier, now = Date.now()) {
  if (!entry || typeof entry !== 'object') return null;
  let size;
  try { size = JSON.stringify(entry).length; } catch { return null; }
  if (size > ERROR_REPORT_MAX_BYTES) return null;

  const key = sender?.tab?.id ?? sender?.url ?? tier;
  const rate = errorReportRates.get(key);
  if (!rate || now - rate.windowStart >= 60000) {
    errorReportRates.set(key, { windowStart: now, n: 1 });
  } else if (++rate.n > ERROR_REPORTS_PER_MINUTE) {
    return null;
  }

  const source = tier === 'content' ? 'content'
    : (['popup', 'options', 'queue'].includes(entry.source) ? entry.source : 'extension');
  const context = sanitizeContext(entry.context || {});
  // The page the user sees: the tab's URL. sender.url is the sending frame's
  // and showed a profile path for a run on the feed (2026-10-21).
  const pageUrl = sender?.tab?.url || sender?.url;
  if (tier === 'content' && pageUrl && !context.path) context.path = sanitizeContext({ path: pageUrl }).path;
  return {
    at: now,
    source,
    level: entry.level === 'warn' ? 'warn' : 'error',
    message: String(entry.message ?? '').slice(0, 500),
    ...(entry.stack ? { stack: String(entry.stack).slice(0, 2048) } : {}),
    context,
    count: Number.isInteger(entry.count) && entry.count > 0 ? Math.min(entry.count, 10000) : 1,
    ...(entry.repeated === true ? { repeated: true } : {})
  };
}

/**
 * Get a default system prompt for an AI request type.
 * @param {string} aiType
 * @returns {string}
 */
// AI request types whose text is sent or published as the user.
const WRITES_AS_USER = new Set(['draft_reply', 'draft_message', 'draft_intro', 'connection_note', 'draft_comment', 'draft_post']);

/** Clean the drafted text fields of a parsed AI reply in place (cleanReply). */
function cleanDrafts(parsed, profile) {
  if (typeof parsed.text === 'string') parsed.text = ReplyCoach.cleanReply(parsed.text, profile);
  if (typeof parsed.hook === 'string') parsed.hook = ReplyCoach.cleanReply(parsed.hook, profile);
  for (const o of Array.isArray(parsed.options) ? parsed.options : []) {
    if (o && typeof o.text === 'string') o.text = ReplyCoach.cleanReply(o.text, profile);
  }
}

function getDefaultPrompt(aiType) {
  const prompts = {
    profile_review: `You are a LinkedIn profile optimization expert. Analyze the provided profile data and return a JSON object with:
- "score": overall score 1-100
- "summary": 2-3 sentence overview
- "strengths": array of strengths
- "improvements": array of specific, actionable improvement suggestions
- "headline_suggestions": array of 3 alternative headlines`,

    classify_inbox: `You are an inbox analyst. Classify each conversation by priority and intent. Return a JSON object with:
- "digest": 2-3 sentence summary of the inbox state
- "highPriority": array of conversations needing attention (with name, reason, suggestedAction)
- "lowPriority": array of conversations that can wait
- "spam": array of spam/sales messages`,

    draft_reply: `You are a professional LinkedIn communicator. Draft 2 reply options for the given message. Return a JSON object with:
- "options": array of 2 objects, each with "tone" (friendly/professional) and "text" (the reply, 1-3 sentences)`,

    connection_note: `You are a networking expert. Write a short, personalized connection request note (max 300 chars) based on the person's profile info. Return JSON with:
- "text": the connection note
- "reasoning": why this note should work`,

    extract_summary: `Summarize the provided LinkedIn page content. Return JSON with:
- "summary": concise summary of the page
- "keyInfo": object with extracted key data points`,

    interactive_step: `You are an AI agent controlling a LinkedIn browser automation extension.
Analyze the current page state and decide what actions to take. Respond with JSON:
{ "reasoning": "...", "steps": [action objects], "done": false }
Or to finish: { "reasoning": "...", "summary": "...", "done": true }
Available actions: extract, click, find, findAll, navigate, scroll, wait, typeText, getPageContent, log, prompt, done.`,

    draft_post: `You are a LinkedIn content strategist for startup founders. Write a compelling LinkedIn post based on the given topic.

Rules:
- First line must be a hook (bold insight, surprising stat, or contrarian take)
- 150-300 words, short paragraphs (1-2 sentences each)
- Use line breaks between paragraphs for readability
- End with a question or call-to-action to drive comments
- No hashtags in the body (add 3-5 at the very end)
- Authentic founder voice, not corporate
- Include a personal anecdote or specific example when possible

Return JSON: { "text": "the full post text", "hook": "the opening line" }`,

    draft_comment: `You are helping a startup founder engage meaningfully with LinkedIn content. Write a substantive comment on the given post.

Rules:
- 2-3 sentences, not more
- Add genuine value: a related insight, respectful counterpoint, or specific experience
- Never write "Great post!" or generic praise
- Reference something specific from the post content
- Sound like a thoughtful human, not a bot
- Match the tone of the original post

Return JSON: { "text": "the comment text" }`,

    draft_message: `You are helping someone write a direct LinkedIn message to one of their connections. You are given the recipient (name and headline as shown on LinkedIn) and what the sender wants to say.

Rules:
- 2-5 short sentences, conversational and warm, first person
- Address the recipient by first name
- Get to the point; one clear ask or purpose
- No subject line, no sign-off name, no emojis or hashtags

Return JSON: { "text": "the message" }`,

    draft_intro: `You are helping someone write a LinkedIn group message that introduces two of their connections to each other. You are given both people (name and headline as shown on LinkedIn) and the sender's context on why they should meet.

Rules:
- 3-6 short sentences, warm and specific
- Open by greeting both by first name
- One line on each person: who they are and why they're relevant to the other
- Say why they should talk, then hand off ("I'll let you two take it from here")
- No subject line, no sign-off name, no emojis or hashtags

Return JSON: { "text": "the intro message" }`
  };

  return prompts[aiType] || 'You are a helpful assistant. Respond in JSON format.';
}
