/**
 * WebSocket Bridge — connects the background service worker to the sidecar.
 *
 * The extension is the WebSocket CLIENT, connecting to the sidecar's WS server.
 * This works in MV3 because outbound WebSocket connections are allowed.
 *
 * Auto-reconnects when the service worker wakes up or the connection drops.
 */

import { STORAGE_KEYS } from '../shared/constants.js';
import { ensureAlarm } from './alarms.js';
import { withLock } from '../shared/lock.js';

const RECONNECT_ALARM = 'ws-reconnect';
const RECONNECT_MIN_MINUTES = 0.5;  // Chrome clamps alarm delays to >= 30 s
const RECONNECT_MAX_MINUTES = 2;    // 2 minutes
const MAX_RECONNECT_ATTEMPTS = 50;  // Switch to backstop retry after ~50 attempts
const BACKSTOP_BASE_MIN = 30;       // First backstop delay: 30 minutes
const BACKSTOP_MAX_MIN = 24 * 60;   // Maximum backstop delay: 24 hours

// MV3 kills an idle service worker after ~30 s, and the socket dies with
// it. Since Chrome 116, WebSocket traffic extends the worker's lifetime, so
// an app-level ping every 20 s keeps the bridge (and the worker) up while
// the sidecar runs. The periodic alarm re-dials if the worker died anyway.
const PING_INTERVAL_MS = 20 * 1000;
const KEEPALIVE_ALARM = 'ws-keepalive';
const KEEPALIVE_PERIOD_MINUTES = 1;
let pingTimer = null;

// Liveness (AR-03): the sidecar answers each ping with a pong. A socket that
// has ponged and then goes quiet this long is dead (e.g. the sidecar died
// but a network relay kept the TCP connection), and is replaced.
const INBOUND_TIMEOUT_MS = 45 * 1000;
const CONNECT_TIMEOUT_MS = 10 * 1000;
const FAST_RETRY_DELAYS_MS = [1000, 2000, 4000];
let lastInboundAt = 0;
let lastTickAt = 0;
let pongSeen = false;
let fastRetries = 0;

const PENDING_ERRORS_KEY = STORAGE_KEYS.ERRORS_PENDING;
const MAX_PENDING_ERRORS = 200;
const ATTEMPTS_KEY = STORAGE_KEYS.WS_ATTEMPTS;
const MAX_ATTEMPTS = 10;
const attempts = [];

let configuredHost = 'localhost';
let configuredPort = 9333;

let socket = null;
let messageHandler = null;
let reconnectDelay = RECONNECT_MIN_MINUTES; // Exponential backoff
let reconnectAttempts = 0;
let consecutiveBackstops = 0;
// Bug 19 fix: don't reset consecutiveBackstops immediately on open — wait for
// the connection to be stable for 30 seconds first so rapid open/close cycles
// (sidecar boots, accepts, then crashes within 100ms) don't prevent escalation.
let stableTimer = null;

// Random per-install id, created once (FL-21): lets the sidecar tell a
// second Chrome profile running this same unpacked extension (same Origin)
// from this install reconnecting.
let clientId = null;
// Resolves once the sidecar config and client id are loaded (AR-04).
let ready = Promise.resolve();
const CLIENT_ID_KEY = STORAGE_KEYS.SIDECAR_CLIENT_ID;

function getWsUrl() {
  return `ws://${configuredHost}:${configuredPort}/ws${clientId ? `?client=${clientId}` : ''}`;
}

async function loadClientId() {
  const r = await new Promise(resolve => chrome.storage.local.get(CLIENT_ID_KEY, resolve));
  clientId = r[CLIENT_ID_KEY];
  if (!clientId) {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    clientId = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    await new Promise(resolve => chrome.storage.local.set({ [CLIENT_ID_KEY]: clientId }, resolve));
  }
}

async function loadSidecarConfig() {
  return new Promise(resolve => {
    chrome.storage.local.get(STORAGE_KEYS.SIDECAR, (result) => {
      const cfg = result[STORAGE_KEYS.SIDECAR] || {};
      configuredHost = cfg.host || 'localhost';
      configuredPort = cfg.port || 9333;
      resolve();
    });
  });
}

/**
 * Initialize the WebSocket bridge.
 * @param {Function} onMessage - Handler for messages from the sidecar.
 *   Called with (message: Object, respond: (data: Object) => void)
 */
export async function initWsBridge(onMessage) {
  messageHandler = onMessage;
  // Every dial waits for the saved host/port and client id: an alarm that
  // wakes the worker fires before these storage reads resolve, and dialing
  // early used the default port and skipped ?client= (AR-04).
  ready = (async () => {
    await loadSidecarConfig();
    await loadClientId();
    const r = await new Promise(resolve => chrome.storage.local.get(ATTEMPTS_KEY, resolve));
    if (Array.isArray(r[ATTEMPTS_KEY])) attempts.unshift(...r[ATTEMPTS_KEY].slice(-MAX_ATTEMPTS));
  })();

  // Listen for sidecar config changes — moved here so messageHandler is set
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[STORAGE_KEYS.SIDECAR]) {
      loadSidecarConfig().then(() => {
        if (socket) { try { socket.close(); } catch {} socket = null; }
        reconnectAttempts = 0;
        reconnectDelay = RECONNECT_MIN_MINUTES;
        connect();
      });
    }
  });

  // Listen for reconnect / keepalive alarms (survive service worker death).
  // connect() is a no-op while the socket is open or connecting.
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === RECONNECT_ALARM || alarm.name === KEEPALIVE_ALARM) {
      ready.then(connect);
    }
  });
  ensureAlarm(KEEPALIVE_ALARM, KEEPALIVE_PERIOD_MINUTES);

  await ready;
  connect();
}

/**
 * Get the current WebSocket status.
 * @returns {{connected: boolean}}
 */
export function getWsStatus() {
  return {
    connected: socket !== null && socket.readyState === WebSocket.OPEN
  };
}

/**
 * Connect to the sidecar WebSocket server.
 */
function connect() {
  if (socket && socket.readyState === WebSocket.OPEN) { recordAttempt('skipped-open'); return; }
  if (socket && socket.readyState === WebSocket.CONNECTING) { recordAttempt('skipped-connecting'); return; }

  try {
    // Handlers act only while `ws` is still the current socket: close events
    // arrive asynchronously, so a replaced socket's late close must not tear
    // down its replacement (AR-02).
    const ws = new WebSocket(getWsUrl());
    socket = ws;
    recordAttempt('dialed');

    // A dial that neither opens nor fails (half-open relay) would block every
    // later connect(), which returns early while CONNECTING (AR-03).
    const connectTimer = setTimeout(() => {
      if (socket === ws && ws.readyState === WebSocket.CONNECTING) forceClose('timeout');
    }, CONNECT_TIMEOUT_MS);

    ws.addEventListener('open', () => {
      clearTimeout(connectTimer);
      if (socket !== ws) return;
      console.log('[ws-bridge] Connected to sidecar');
      recordAttempt('opened');
      reconnectDelay = RECONNECT_MIN_MINUTES; // Reset backoff on success
      reconnectAttempts = 0;
      pongSeen = false;
      lastInboundAt = lastTickAt = Date.now();
      // Don't reset consecutiveBackstops yet — wait for stability (30s uptime).
      // This prevents a rapid open/close crash loop from resetting the counter
      // before it can escalate to longer backstop delays.
      if (stableTimer) clearTimeout(stableTimer);
      stableTimer = setTimeout(() => {
        consecutiveBackstops = 0;
        // Fresh fast retries only for a connection that held: resetting on
        // every open re-dialed an accept-then-close sidecar (e.g. its
        // second-instance rejection) every second, forever.
        fastRetries = 0;
        stableTimer = null;
      }, 30000);
      clearReconnect();

      if (pingTimer) clearInterval(pingTimer);
      pingTimer = setInterval(pingTick, PING_INTERVAL_MS);
      sendHello(ws);
      flushPendingErrors();
    });

    ws.addEventListener('message', (event) => {
      if (socket !== ws) return;
      lastInboundAt = Date.now();
      let parsedRequestId;
      try {
        const msg = JSON.parse(event.data);
        parsedRequestId = msg?._requestId;

        // Validate message structure
        if (!msg || typeof msg !== 'object') {
          console.warn('[ws-bridge] Ignoring non-object message');
          return;
        }
        if (msg.type === 'pong') { pongSeen = true; return; }
        if (!msg.action && !msg.type && !msg._requestId) {
          console.warn('[ws-bridge] Ignoring message without action, type, or _requestId');
          return;
        }

        if (messageHandler) {
          const respond = (data) => {
            send({ ...data, _requestId: parsedRequestId });
          };

          messageHandler(msg, respond);
        }
      } catch (err) {
        console.error('[ws-bridge] Message parse error:', err);
        // Use the requestId extracted before the error, if available
        send({ error: 'Message parse error', _requestId: parsedRequestId });
      }
    });

    ws.addEventListener('close', () => {
      clearTimeout(connectTimer);
      if (socket !== ws) return;
      console.log('[ws-bridge] Disconnected from sidecar');
      socket = null;
      recordAttempt('closed');
      onDisconnected();
    });

    ws.addEventListener('error', () => {
      // Error will be followed by close event — let close handler clean up
    });
  } catch (err) {
    console.warn('[ws-bridge] Connection failed:', err.message);
    recordAttempt('failed');
    onDisconnected();
  }
}

/**
 * Ping the sidecar, and drop a socket that has gone quiet. The check is
 * armed only once this socket has seen a pong (an older sidecar never
 * pongs), and a tick that runs late — the worker was suspended — restarts
 * the window instead of counting the gap as silence (AR-03).
 */
function pingTick() {
  const now = Date.now();
  if (now - lastTickAt > INBOUND_TIMEOUT_MS) lastInboundAt = now;
  lastTickAt = now;
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  if (pongSeen && now - lastInboundAt >= INBOUND_TIMEOUT_MS) {
    forceClose('no-inbound');
    return;
  }
  socket.send(JSON.stringify({ type: 'ping' }));
}

/**
 * Drop the current socket and re-dial. `socket` is cleared first, so the
 * socket's own late close event is ignored (AR-02) and exactly one
 * reconnect is scheduled.
 * @param {string} reason
 */
function forceClose(reason) {
  const ws = socket;
  socket = null;
  console.warn(`[ws-bridge] Dropping sidecar socket (${reason})`);
  recordAttempt(reason);
  try { ws.close(); } catch {}
  onDisconnected();
}

/**
 * After a disconnect: retry quickly while the worker is alive (a restarted
 * sidecar is back within seconds), then fall back to the alarm backoff.
 * Fast retries don't count toward the alarm backoff or backstop.
 */
function onDisconnected() {
  if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
  // Cancel stability timer — connection didn't hold long enough.
  if (stableTimer) {
    clearTimeout(stableTimer);
    stableTimer = null;
  }
  if (fastRetries < FAST_RETRY_DELAYS_MS.length) {
    setTimeout(() => ready.then(connect), FAST_RETRY_DELAYS_MS[fastRetries++]);
    return;
  }
  fastRetries = 0;
  scheduleReconnect();
}

/**
 * Recent connection attempts, newest last: what ER-03's diagnosis reports
 * when the extension isn't connected. Kept in storage so they survive a
 * worker restart; a repeat of the latest outcome bumps its count.
 * @param {string} outcome
 */
function recordAttempt(outcome) {
  const last = attempts[attempts.length - 1];
  if (last && last.outcome === outcome) {
    last.count = (last.count || 1) + 1;
    last.at = Date.now();
  } else {
    attempts.push({ at: Date.now(), outcome });
    if (attempts.length > MAX_ATTEMPTS) attempts.splice(0, attempts.length - MAX_ATTEMPTS);
  }
  chrome.storage.local.set({ [ATTEMPTS_KEY]: attempts });
}

/** @returns {Array<{at: number, outcome: string, count?: number}>} */
export function getConnectionAttempts() {
  return attempts.slice();
}

/**
 * Send a response to the sidecar. Dropped when the socket isn't open: the
 * sidecar fails a request as soon as the connection it came in on closes
 * (FL-21), so a late reply has nobody to go to — and replaying buffered
 * replies (which may hold a session) to the next connection is a leak.
 * @param {Object} data
 */
function send(data) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(data));
  } else {
    console.warn('[ws-bridge] Dropping response; sidecar connection is closed');
  }
}

let buildInfo; // cached dist/build-info.json, null when unavailable

/**
 * Tell the sidecar which build this is and how recent connection attempts
 * went (SU-04, ER-03): `fusenlink health` reports it, and `fusenlink
 * upgrade` waits for a hello carrying the new build's hash.
 * @param {WebSocket} ws
 */
async function sendHello(ws) {
  if (buildInfo === undefined) {
    try {
      const r = await fetch(chrome.runtime.getURL('dist/build-info.json'));
      buildInfo = r.ok ? await r.json() : null;
    } catch {
      buildInfo = null;
    }
  }
  if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({
    type: 'hello',
    buildInfo,
    manifestVersion: chrome.runtime.getManifest?.()?.version,
    clientId,
    attempts: getConnectionAttempts()
  }));
}

/**
 * Send an error report (ER-01) to the sidecar, or keep it until the next
 * connection: errors from while the sidecar was down are the ones that
 * explain why it was down.
 * @param {Object} entry - from shared/error-reporter.js
 */
export function sendExtError(entry) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'extError', entry }));
    return;
  }
  withLock(PENDING_ERRORS_KEY, () => new Promise((resolve) => {
    chrome.storage.local.get(PENDING_ERRORS_KEY, (r) => {
      const pending = Array.isArray(r?.[PENDING_ERRORS_KEY]) ? r[PENDING_ERRORS_KEY] : [];
      pending.push(entry);
      if (pending.length > MAX_PENDING_ERRORS) pending.splice(0, pending.length - MAX_PENDING_ERRORS);
      chrome.storage.local.set({ [PENDING_ERRORS_KEY]: pending }, resolve);
    });
  })).catch(() => {});
}

/** Send the errors buffered while disconnected, oldest first. */
function flushPendingErrors() {
  withLock(PENDING_ERRORS_KEY, () => new Promise((resolve) => {
    chrome.storage.local.get(PENDING_ERRORS_KEY, (r) => {
      const pending = Array.isArray(r?.[PENDING_ERRORS_KEY]) ? r[PENDING_ERRORS_KEY] : [];
      if (!pending.length || !socket || socket.readyState !== WebSocket.OPEN) return resolve();
      for (const entry of pending) socket.send(JSON.stringify({ type: 'extError', entry }));
      chrome.storage.local.remove(PENDING_ERRORS_KEY, resolve);
    });
  })).catch(() => {});
}

/**
 * Push an unsolicited event (e.g. a run trace line) to the sidecar.
 * Unlike responses, events are dropped rather than queued when the socket
 * is closed — they're only useful live.
 * @param {Object} data
 */
export function pushEvent(data) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(data));
  }
}

/**
 * Schedule a reconnection attempt using chrome.alarms (survives worker death).
 * Uses exponential backoff: 6s → 12s → 24s → ... → 2min max.
 */
function scheduleReconnect() {
  if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    // Don't give up entirely — back off to a long-period retry so the bridge
    // recovers when the sidecar starts later.
    // Multiply backstop delay exponentially up to a daily cap to avoid burning
    // battery on a permanently-offline sidecar.
    consecutiveBackstops++;
    const delay = Math.min(
      BACKSTOP_BASE_MIN * Math.pow(2, consecutiveBackstops - 1),
      BACKSTOP_MAX_MIN
    );
    console.warn(`[ws-bridge] Backstop #${consecutiveBackstops}, retry in ${delay} min`);
    chrome.alarms.create(RECONNECT_ALARM, { delayInMinutes: delay });
    // Reset fast-retry counters so the next alarm starts fresh fast retries.
    reconnectAttempts = 0;
    reconnectDelay = RECONNECT_MIN_MINUTES;
    return;
  }
  reconnectAttempts++;
  chrome.alarms.create(RECONNECT_ALARM, { delayInMinutes: reconnectDelay });
  // Exponential backoff, capped at max
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MINUTES);
}

/**
 * Cancel any pending reconnection.
 */
function clearReconnect() {
  chrome.alarms.clear(RECONNECT_ALARM);
}
