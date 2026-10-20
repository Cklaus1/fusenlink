/**
 * Error reporting (ER-01): every extension context — background worker,
 * content script, popup, options — reports errors here, and they reach the
 * sidecar (`fusenlink errors`) instead of only a console nobody has open.
 *
 * Each context installs a sink: the background sends over the sidecar
 * WebSocket (buffering while disconnected); pages send MSG.REPORT_ERROR to
 * the background. Entries carry no page content: context is reduced to an
 * allowlist and URLs to their path.
 */

const MAX_STACK = 2048;
const MAX_MESSAGE = 500;
const DEDUPE_MS = 60 * 1000;
// `detail` is for developer strings (a collection or fragment name, an
// error code) — never page text or message bodies.
const CONTEXT_KEYS = ['action', 'playbookId', 'runId', 'step', 'path', 'detail'];

let sink = null;
let reportSource = 'unknown';
const recent = new Map(); // dedupe key → { entry, at }

/**
 * @param {Object} opts
 * @param {string} opts.source - 'background' | 'content' | 'popup' | 'options'
 * @param {(entry: Object) => void} opts.send - delivers one entry
 */
export function setErrorSink({ source, send }) {
  reportSource = source;
  sink = send;
}

/**
 * Sink for pages and content scripts: hand each entry to the background as
 * MSG.REPORT_ERROR ('reportError'). Uses the raw sendMessage — a failed
 * report must not report itself.
 * @param {string} source - 'content' | 'popup' | 'options'
 */
export function installPageErrorReporting(source, target = globalThis, { ownOnly = false } = {}) {
  setErrorSink({
    source,
    send: (entry) => {
      try {
        chrome.runtime.sendMessage({ action: 'reportError', entry: { ...entry, source } }, () => void chrome.runtime.lastError);
      } catch { /* orphaned or no runtime: nothing to report to */ }
    }
  });
  installGlobalErrorHandlers(target, { ownOnly });
}

/** Path only: LinkedIn query strings and fragments can carry names. */
function pathOnly(url) {
  try { return new URL(url).pathname; } catch { return undefined; }
}

/**
 * Reduce a context object to the allowlisted keys, with string values
 * trimmed. Anything else (page text, message bodies, cookies) is dropped.
 * @param {Object} context
 */
export function sanitizeContext(context = {}) {
  const out = {};
  for (const key of CONTEXT_KEYS) {
    let v = context[key];
    if (v === undefined || v === null) continue;
    if (key === 'path') v = pathOnly(v) ?? String(v).split(/[?#]/)[0];
    if (typeof v === 'number' || typeof v === 'boolean') out[key] = v;
    else out[key] = String(v).slice(0, 200);
  }
  return out;
}

/**
 * Build a report entry (no sending).
 * @param {string} source
 * @param {*} err - Error, string, or anything thrown
 * @param {Object} [context]
 * @param {'error'|'warn'} [level]
 */
export function buildEntry(source, err, context = {}, level = 'error') {
  const message = String(err && err.message ? err.message : err).slice(0, MAX_MESSAGE);
  const entry = { at: Date.now(), source, level, message, context: sanitizeContext(context), count: 1 };
  if (err && err.stack) entry.stack = String(err.stack).slice(0, MAX_STACK);
  return entry;
}

/**
 * Report an error. Repeats of the same message from the same source and
 * action within a minute are counted, not sent again.
 * @param {*} err
 * @param {Object} [context] - action, playbookId, runId, step, path, detail
 * @param {'error'|'warn'} [level]
 */
export function reportError(err, context = {}, level = 'error') {
  const entry = buildEntry(reportSource, err, context, level);
  const key = `${entry.source}|${entry.level}|${entry.message}|${entry.context.action || ''}`;
  const now = Date.now();
  for (const [k, v] of recent) if (now - v.at > DEDUPE_MS && !v.timer) recent.delete(k);
  const prev = recent.get(key);
  if (prev) {
    // The first entry was already serialised and sent, so the repeats go in
    // one follow-up entry when the minute ends (review F4).
    prev.repeats++;
    if (!prev.timer) prev.timer = setTimeout(() => flushRepeats(key), DEDUPE_MS - (now - prev.at));
    return;
  }
  recent.set(key, { entry, at: now, repeats: 0, timer: null });
  send(entry);
}

function send(entry) {
  if (!sink) return;
  try { sink(entry); } catch { /* reporting must never throw */ }
}

function flushRepeats(key) {
  const rec = recent.get(key);
  if (!rec || !rec.repeats) return;
  send({ ...rec.entry, at: Date.now(), count: rec.repeats, repeated: true });
  recent.delete(key);
}

/** Report a warning (something failed but the run or page carried on). */
export function reportWarning(err, context = {}) {
  reportError(err, context, 'warn');
}

/**
 * Report uncaught errors and unhandled promise rejections of this context.
 * @param {Object} [target] - the global (self/window)
 */
export function installGlobalErrorHandlers(target = globalThis, { ownOnly = false } = {}) {
  if (!target || typeof target.addEventListener !== 'function') return;
  // A content script's window also sees the page's own errors (LinkedIn's
  // scripts). With ownOnly, report only errors from extension code
  // (review F6).
  const ours = (...sources) => !ownOnly || sources.some(x => typeof x === 'string' && x.includes('chrome-extension://'));
  target.addEventListener('error', (e) => {
    if (ours(e.filename, e.error?.stack)) reportError(e.error || e.message || 'Uncaught error', { detail: 'uncaught' });
  });
  target.addEventListener('unhandledrejection', (e) => {
    if (ours(e.reason?.stack)) reportError(e.reason || 'Unhandled rejection', { detail: 'unhandledrejection' });
  });
}

/** Test hook: forget dedupe state. */
export function _resetErrorReporterForTests() {
  for (const v of recent.values()) clearTimeout(v.timer);
  recent.clear();
  sink = null;
  reportSource = 'unknown';
}
