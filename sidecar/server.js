#!/usr/bin/env node
/**
 * FusenLink WebSocket Sidecar
 *
 * Bridges HTTP requests from the CLI to WebSocket messages consumed
 * by the Chrome extension's background service worker.
 *
 * HTTP :9333/api/*  →  WebSocket :9333/ws  →  Extension background.js
 */

const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_PORT = 9333;

// Allowed methods per route: reads are GET, changes are POST (a GET must
// never stop a run or clear the session). Prefix routes take both.
const ROUTE_METHODS = {
  '/api/run': ['POST'], '/api/stop': ['POST'], '/api/status': ['GET'], '/api/active-runs': ['GET'], '/api/screenshot': ['GET'],
  '/api/playbooks': ['GET'], '/api/settings': ['GET', 'POST'],
  '/api/schedules': ['GET'], '/api/schedule': ['POST'], '/api/sequences': ['GET'],
  '/api/sequence/create': ['POST'], '/api/sequence/enroll': ['POST'], '/api/sequence/delete': ['POST'],
  '/api/system/reload': ['POST'], '/api/ai/status': ['GET'], '/api/ai/configure': ['POST'],
  '/api/ai/chat': ['POST'], '/api/session': ['GET'], '/api/session/save': ['POST'],
  '/api/session/clear': ['POST'], '/api/logs': ['GET'], '/api/errors': ['GET'], '/api/diag': ['GET'], '/api/fragments': ['GET'], '/api/replies': ['GET'], '/api/reply-profile': ['GET', 'POST'], '/api/import/connections': ['POST'], '/api/queue': ['GET'], '/api/queue/open': ['POST'], '/api/queue/act': ['POST'],
  '/api/limits': ['GET', 'POST']
};
const PREFIX_ROUTE_METHODS = [
  ['/api/playbook/', ['GET', 'POST']], ['/api/selectors/', ['GET', 'POST']],
  ['/api/fragments/', ['GET', 'POST']], ['/api/data/', ['GET', 'POST']]
];

// How long a route waits for the extension. AI calls may take 120 s per
// attempt in the extension, plus retries; 30 s answered "504" while the
// model was still thinking (AR-23). /api/run uses RUN_TIMEOUT_MS.
const DEFAULT_TIMEOUT_MS = 30 * 1000;
const ROUTE_TIMEOUTS_MS = {
  '/api/ai/chat': 180 * 1000,
  '/api/ai/status': 60 * 1000,
  '/api/session/save': 60 * 1000
};

function allowedMethods(path) {
  if (ROUTE_METHODS[path]) return ROUTE_METHODS[path];
  const prefix = PREFIX_ROUTE_METHODS.find(([p]) => path.startsWith(p));
  return prefix ? prefix[1] : null;
}

/**
 * Write a credential file (token, li_at session) so it is always private:
 * directory 0700, file 0600 even if a looser file already existed, and
 * replaced atomically (temp file + rename) so a crash can't leave it half
 * written.
 * @param {string} file
 * @param {string} data
 */
function writePrivateFile(file, data) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } else {
    try { fs.chmodSync(dir, 0o700); } catch {} // may fail on Windows
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch {} // umask can't loosen it, but be explicit
  fs.renameSync(tmp, file);
}

/**
 * CORS: only exact localhost / 127.0.0.1 http origins (a prefix match let
 * http://localhost.evil.com through).
 */
function isLocalOrigin(origin) {
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

/** HTTP status for an `{ error }` the extension replied with. */
function statusForExtensionError(error) {
  const e = String(error);
  if (/^daily_limit$/.test(e)) return 429;
  if (/already_running|No LinkedIn tab/i.test(e)) return 409;
  if (/Unknown collection|not[ _]found|No playbook|No fragment/i.test(e)) return 404;
  return 400;
}

// Bug 23 fix: parse Host header and compare hostname only so that
// `Host: localhost` (no port) is accepted alongside `Host: localhost:9333`.
function isAllowedHost(hostHeader, expectedPort) {
  if (!hostHeader) return false;
  const lower = hostHeader.toLowerCase();
  // Determine hostname and optional port
  const isIPv6 = lower.startsWith('[');
  let hostname, port;
  if (isIPv6) {
    const closeBracket = lower.indexOf(']');
    hostname = lower.slice(0, closeBracket + 1);
    port = lower.slice(closeBracket + 2) || null;
  } else {
    const colonIdx = lower.lastIndexOf(':');
    if (colonIdx > 0) {
      hostname = lower.slice(0, colonIdx);
      port = lower.slice(colonIdx + 1);
    } else {
      hostname = lower;
      port = null;
    }
  }
  // Hostname must be one of the localhost forms
  const allowedHostnames = new Set(['localhost', '127.0.0.1', '[::1]']);
  if (!allowedHostnames.has(hostname)) return false;
  // Port must be absent or match expected port
  if (port && parseInt(port, 10) !== parseInt(expectedPort, 10)) return false;
  return true;
}

/**
 * WebSocket upgrade check: a browser extension origin on a localhost Host.
 * @param {string|undefined} origin - Origin header of the upgrade request
 * @param {string|undefined} hostHeader
 * @param {number} expectedPort
 * @param {string|null} [extensionId] - pin to this extension id when set
 * @returns {boolean}
 */
function isAllowedExtensionClient(origin, hostHeader, expectedPort, extensionId = null) {
  if (!isAllowedHost(hostHeader, expectedPort)) return false;
  const m = /^chrome-extension:\/\/([a-p]{32}|[a-z0-9]+)$/.exec(origin || '');
  if (!m) return false;
  return !extensionId || m[1] === extensionId;
}

function jsonResponse(res, data, status = 200) {
  if (res.writableEnded || res.destroyed) return; // client already gone
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data, null, 2));
}

const MAX_BODY_SIZE = 1024 * 1024; // 1MB limit

/**
 * Read and parse a JSON request body. Rejects with err.status 413 above
 * MAX_BODY_SIZE and 400 for malformed JSON — a body that fails to parse must
 * not become {} (a broken `selectors push` used to wipe the registry).
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    let tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        tooLarge = true;
        reject(Object.assign(new Error(`Request body too large (max ${MAX_BODY_SIZE} bytes)`), { status: 413 }));
        return;
      }
      data += chunk;
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        resolve(JSON.parse(data || '{}'));
      } catch (err) {
        reject(Object.assign(new Error(`Malformed JSON body: ${err.message}`), { status: 400 }));
      }
    });
    req.on('error', (err) => reject(Object.assign(err, { status: 400 })));
  });
}

/**
 * Constant-time string comparison to prevent timing attacks.
 */
function timingSafeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) {
    // Compare against self to keep constant time, then return false
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

// Bug 14 fix: detect both --rotate-token and --rotate-token=<value> forms.
const ROTATE = process.argv.some(a => a === '--rotate-token' || a.startsWith('--rotate-token='));

/**
 * Load or generate the auth token.
 * Returns { token, isNew } but does NOT write the token file — the write
 * is deferred until after server.listen() succeeds (Bug 12 fix).
 */
function loadOrGenerateToken(TOKEN_FILE) {
  if (process.env.FUSENLINK_TOKEN) {
    console.log('  Auth token: provided via FUSENLINK_TOKEN env var.');
    return { token: process.env.FUSENLINK_TOKEN, isNew: false };
  }

  // Bug 14 fix: only skip file read if --rotate-token is absent.
  if (!ROTATE && fs.existsSync(TOKEN_FILE)) {
    try {
      const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
      if (/^[a-f0-9]{32,}$/i.test(t)) {
        console.log(`  Auth token: reusing from ${TOKEN_FILE}`);
        return { token: t, isNew: false };
      }
    } catch {}
  }

  // Generate a new token — do NOT write to file yet (Bug 12: write only after bind).
  const t = crypto.randomBytes(16).toString('hex');
  return { token: t, isNew: true };
}

/**
 * Create a sidecar instance (HTTP API + extension WebSocket) without
 * starting it. `node server.js` uses this with the real port, token and
 * home dir; tests create isolated instances on an ephemeral port.
 * @param {Object} opts
 * @param {number} [opts.port=9333]
 * @param {string} opts.token - Bearer token required by the HTTP API
 * @param {string} [opts.homeDir=os.homedir()] - where .fusenlink/ lives
 * @param {string} [opts.extensionId] - if set, only this extension may connect to /ws
 * @returns {{server: http.Server, wss: WebSocketServer, listen: Function, close: Function, isExtensionConnected: Function, readonly port: number}}
 */
function createSidecar({ port = DEFAULT_PORT, token, homeDir = os.homedir(), extensionId = null, restore = null, timeouts = {} } = {}) {
  const routeTimeouts = { ...ROUTE_TIMEOUTS_MS, ...timeouts };
  if (!token) throw new Error('createSidecar: token is required');
  let PORT = port;
  const AUTH_TOKEN = token;

  // Where the LinkedIn session (li_at) is mirrored for the headless launcher.
  // SECURITY: bearer credential — written 0600, never logged. Only li_at is stored.
  const SESSION_FILE = path.join(homeDir, '.fusenlink', 'session.json');

  /**
   * Read the mirrored session record from disk, or null.
   * @returns {{cookie:string, capturedAt:number, status:string}|null}
   */
  function readSessionFile() {
    try {
      const raw = fs.readFileSync(SESSION_FILE, 'utf8');
      const rec = JSON.parse(raw);
      if (rec && typeof rec.cookie === 'string') return rec;
    } catch { /* missing or unreadable */ }
    return null;
  }

  /**
   * Write (or clear) the session record on disk at 0600. Reuses the token-file
   * dir/mode hardening pattern below.
   * @param {{cookie:string, capturedAt:number, status:string}|null} record
   */
  function writeSessionFile(record) {
    try {
      if (record === null) {
        if (fs.existsSync(SESSION_FILE)) fs.unlinkSync(SESSION_FILE);
      } else {
        writePrivateFile(SESSION_FILE, JSON.stringify(record, null, 2));
      }
      return true;
    } catch (err) {
      console.warn(`[sidecar] failed to write session file: ${err.message}`);
      return false;
    }
  }

  /**
   * Reconcile the disk session file with the extension's stored session.
   * Called when the extension connects.
   *  - extension cookie newer than disk (or disk missing) → write disk from ext.
   *  - disk expired AND same cookie AND ext not expired → push expired to ext.
   *  - a different cookie value always wins as active (fresh login).
   */
  async function reconcileSession() {
    let ext;
    try {
      ext = await sendToExtension({ action: 'getSession' }, 10000);
    } catch {
      return; // extension not ready — skip; will retry on next connect
    }
    const disk = readSessionFile();
    const extHasCookie = ext && typeof ext.cookie === 'string' && ext.cookie;

    if (!extHasCookie) {
      // Nothing in the extension. Leave disk as-is (headless launcher may still
      // use a previously-mirrored cookie).
      return;
    }

    const sameCookie = disk && disk.cookie === ext.cookie;

    // Headless run marked the disk copy expired; propagate to the extension so
    // the UI can prompt a refresh on next login.
    if (sameCookie && disk.status === 'expired' && ext.status !== 'expired') {
      try { await sendToExtension({ action: 'setSessionStatus', status: 'expired' }, 10000); } catch {}
      return;
    }

    // Extension has a newer/active cookie (fresh login or different value) → mirror to disk.
    if (!disk || !sameCookie || (disk.capturedAt || 0) < (ext.capturedAt || 0)) {
      writeSessionFile({ cookie: ext.cookie, capturedAt: ext.capturedAt || Date.now(), status: ext.status || 'active' });
    }
  }

  // Track the connected extension client
  let extensionSocket = null;
  let pendingRequests = new Map(); // requestId → { resolve, reject, timer }
  let requestCounter = 0;

  // Live run traces pushed by the extension (engine step events). Kept in a
  // ring buffer so `fusenlink logs` can page through them with ?since=<seq>.
  const TRACE_BUFFER_MAX = 5000;
  // Changes on every sidecar start, so `logs --follow` can tell that
  // sequence numbers restarted.
  // A supervised restart (SU-03) restores the buffers *and* the boot id, so
  // `logs --follow` and `errors --follow` keep their place instead of
  // reprinting everything.
  const bootId = restore?.bootId || crypto.randomBytes(6).toString('hex');
  const traceBuffer = Array.isArray(restore?.traces) ? restore.traces.slice(-TRACE_BUFFER_MAX) : [];
  let traceSeq = restore?.traceSeq || 0;

  // Errors the extension reports (ER-01/ER-02): a ring buffer for
  // `fusenlink errors`, with its own sequence numbers (separate from traces),
  // plus an append-only log on disk that survives restarts.
  const ERROR_BUFFER_MAX = 500;
  const ERROR_LOG_MAX_BYTES = 5 * 1024 * 1024;
  const ERROR_LOG_FILE = path.join(homeDir, '.fusenlink', 'errors.log');
  let screenshotSeq = 0;
  // Built out here: inside handleHttp, `path` is the request path.
  const SCREENSHOT_DIR = path.join(homeDir, '.fusenlink', 'screenshots');
  const screenshotFile = (name) => path.join(SCREENSHOT_DIR, name);
  // runId → screenshot of that run's tab when it failed (newest 50).
  const runScreenshots = new Map();

  /** Save a base64 PNG data URL privately; returns its path or null. */
  function savePng(dataUrl, name) {
    const m = /^data:image\/png;base64,(.+)$/.exec(dataUrl || '');
    if (!m) return null;
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true, mode: 0o700 });
    fs.chmodSync(SCREENSHOT_DIR, 0o700);
    const file = screenshotFile(name);
    fs.writeFileSync(file, Buffer.from(m[1], 'base64'), { mode: 0o600 });
    const all = fs.readdirSync(SCREENSHOT_DIR).filter(f => f.endsWith('.png')).sort();
    for (const f of all.slice(0, Math.max(0, all.length - 40))) fs.rmSync(screenshotFile(f), { force: true });
    return file;
  }
  const errorBuffer = Array.isArray(restore?.errors) ? restore.errors.slice(-ERROR_BUFFER_MAX) : [];
  let errorSeq = restore?.errorSeq || 0;

  // Playbook runs answer only when they finish, which can take many minutes.
  const RUN_TIMEOUT_MS = 30 * 60 * 1000;

  // Create HTTP + WS server
  const server = http.createServer(handleHttp);
  let server6 = null; // the ::1 listener, see listen()
  // Only the FusenLink extension may connect. Web pages can open
  // cross-origin WebSockets to localhost but cannot forge Origin, and the
  // Host check stops DNS rebinding. (A same-user local process could read
  // the token file anyway, so it is outside this check's threat model.)
  // The sidecar's own view of the extension connection, for `fusenlink
  // health` (ER-03). On 2026-10-20 the missing fact was "how many times did
  // the extension even try to connect since it dropped?".
  const conn = {
    startedAt: Date.now(),
    everConnected: false,
    lastConnectAt: null,
    lastDisconnectAt: null,
    lastDisconnectReason: null,
    lastInboundAt: null,
    upgradeAttempts: 0,
    upgradesSinceDisconnect: 0,
    rejections: [],
    lastHello: null,
    lastExtensionId: null
  };
  const noteRejection = (origin, host, reason) => {
    conn.rejections.push({ at: Date.now(), origin: origin || null, host: host || null, reason });
    if (conn.rejections.length > 10) conn.rejections.shift();
  };
  // Passive: counts upgrade requests before ws handles (or rejects) them.
  server.on('upgrade', () => { conn.upgradeAttempts++; conn.upgradesSinceDisconnect++; });

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    verifyClient: ({ origin, req }, done) => {
      if (isAllowedExtensionClient(origin, req.headers.host, PORT, extensionId)) return done(true);
      console.warn(`[sidecar] Rejected WebSocket client (origin: ${origin || 'none'}, host: ${req.headers.host || 'none'})`);
      noteRejection(origin, req.headers.host, extensionId ? 'origin, host or extension id not allowed' : 'origin or host not allowed');
      done(false, 403, 'Forbidden');
    }
  });
  const timers = new Set();

  // Protocol-level heartbeat: a socket that misses a pong is half-open (the
  // service worker died without closing it) and is dropped so requests
  // fail fast instead of being sent into the void.
  const HEARTBEAT_MS = 30 * 1000;
  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (client._alive === false) { client.terminate(); continue; }
      client._alive = false;
      try { client.ping(); } catch {}
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  // --- WebSocket handling ---

  wss.on('connection', (ws, req) => {
    const origin = req.headers.origin;
    // Per-install id (ws-bridge stores a random one): two Chrome profiles
    // loading the same unpacked extension share an Origin, so the Origin
    // alone can't tell a second profile from a reconnect.
    const client = new URL(req.url, 'http://localhost').searchParams.get('client');
    const live = extensionSocket && extensionSocket.readyState === WebSocket.OPEN ? extensionSocket : null;
    const otherInstance = live && (live._origin !== origin || (live._client && client && live._client !== client));
    if (otherInstance) {
      // Another extension or profile must not take over: CLI commands would
      // silently run on another LinkedIn account.
      console.warn(`[sidecar] Rejected a second extension instance (${origin}, client ${client || 'none'}); another is connected. Set FUSENLINK_EXTENSION_ID or close the other profile.`);
      noteRejection(origin, req.headers.host, 'another extension instance (Chrome profile) is connected');
      ws.close(4009, 'another extension instance is connected');
      return;
    }
    if (live) {
      // Same extension reconnecting (service-worker restart): the old socket
      // is stale. Fail its requests now rather than at their timeout.
      console.log('[sidecar] Extension reconnected; replacing the previous connection');
      failPending(live, 'Extension reconnected before replying');
      live.terminate();
    } else {
      console.log('[sidecar] Extension connected');
    }
    conn.everConnected = true;
    conn.lastConnectAt = conn.lastInboundAt = Date.now();
    conn.upgradesSinceDisconnect = 0;
    ws._origin = origin;
    ws._client = client;
    conn.lastExtensionId = /^chrome-extension:\/\/(.+)$/.exec(origin || '')?.[1] || null;
    ws._alive = true;
    ws.on('pong', () => { ws._alive = true; });
    extensionSocket = ws;

    // Mirror the LinkedIn session between the extension and ~/.fusenlink/session.json
    // so the headless launcher can authenticate. Delay briefly so the extension's
    // message handler is ready to answer.
    const t = setTimeout(() => { timers.delete(t); reconcileSession().catch(() => {}); }, 1000);
    timers.add(t);

    ws.on('message', (raw) => {
      if (extensionSocket === ws) conn.lastInboundAt = Date.now();
      try {
        const msg = JSON.parse(raw);

        // Liveness: the extension drops a socket that stops answering its
        // pings (AR-03), so answer each one.
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
          return;
        }
        // Route response back to pending HTTP request
        if (msg._requestId && pendingRequests.has(msg._requestId)) {
          const { resolve, timer } = pendingRequests.get(msg._requestId);
          clearTimeout(timer);
          pendingRequests.delete(msg._requestId);
          resolve(msg);
        } else if (msg._requestId) {
          // A reply nobody waits for: timed out, or meant for a previous
          // sidecar (ids carry the boot id — AR-01).
          console.debug(`[sidecar] ignoring a reply to unknown request ${msg._requestId}`);
        } else if (msg.type === 'hello') {
          // Kept on the socket: a replacement connection brings its own.
          ws._hello = { buildInfo: msg.buildInfo || null, manifestVersion: msg.manifestVersion, clientId: msg.clientId, attempts: Array.isArray(msg.attempts) ? msg.attempts.slice(-10) : [], at: Date.now() };
          conn.lastHello = ws._hello;
        } else if (msg.type === 'runScreenshot' && typeof msg.runId === 'string') {
          const safeRun = msg.runId.replace(/[^\w-]/g, '').slice(0, 60);
          const file = savePng(msg.dataUrl, `linkedin-fail-${new Date().toISOString().replace(/[:.]/g, '-')}-${safeRun}.png`);
          if (file) {
            runScreenshots.set(msg.runId, file);
            if (runScreenshots.size > 50) runScreenshots.delete(runScreenshots.keys().next().value);
          }
        } else if (msg.type === 'extError' && msg.entry && typeof msg.entry === 'object') {
          recordExtError(msg.entry);
        } else if (msg.type === 'runTrace') {
          // Batched entries (msg.entries) or a single legacy msg.entry.
          for (const entry of msg.entries || (msg.entry ? [msg.entry] : [])) {
            traceBuffer.push({ ...entry, _seq: ++traceSeq });
          }
          if (traceBuffer.length > TRACE_BUFFER_MAX) traceBuffer.splice(0, traceBuffer.length - TRACE_BUFFER_MAX);
        }
      } catch (err) {
        console.error('[sidecar] Bad message from extension:', err.message);
      }
    });

    const dropped = (why) => {
      failPending(ws, why);
      // Only the current connection's close clears it — a stale socket
      // closing after a reconnect must not disconnect the new one.
      if (extensionSocket === ws) {
        console.log('[sidecar] Extension disconnected');
        extensionSocket = null;
        conn.lastDisconnectAt = Date.now();
        conn.lastDisconnectReason = why;
        conn.upgradesSinceDisconnect = 0;
      }
    };
    ws.on('close', () => dropped('Extension disconnected'));
    ws.on('error', (err) => {
      console.error('[sidecar] WebSocket error:', err.message);
      dropped(`Extension connection error: ${err.message}`);
    });
  });

  /** Reject every request still waiting on `socket` (503). */
  function failPending(socket, why) {
    for (const [id, entry] of pendingRequests) {
      if (entry.socket !== socket) continue;
      clearTimeout(entry.timer);
      pendingRequests.delete(id);
      entry.reject(Object.assign(new Error(why), { status: 503 }));
    }
  }

  // --- HTTP API handling ---

  async function handleHttp(req, res) {
    // DNS-rebinding protection — only accept connections with a localhost Host header
    const host = req.headers.host || '';
    if (!isAllowedHost(host, PORT)) {
      return jsonResponse(res, { error: 'Invalid Host header. Sidecar accepts only localhost connections.' }, 421);
    }

    // CORS — localhost only, not wildcard
    const origin = req.headers.origin || '';
    if (isLocalOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url, `http://localhost:${PORT}`);
    const path = url.pathname;

    // Health check — no auth required
    if (path === '/api/health') {
      return jsonResponse(res, {
        status: 'ok',
        extensionConnected: extensionSocket !== null && extensionSocket.readyState === WebSocket.OPEN
      });
    }

    // Auth check — require Bearer token on all other endpoints
    const authHeader = req.headers.authorization || '';
    const token = authHeader.replace('Bearer ', '');
    if (!timingSafeEqual(token, AUTH_TOKEN)) {
      return jsonResponse(res, { error: 'Unauthorized. Pass --token or set FUSENLINK_TOKEN.' }, 401);
    }

    const allowed = allowedMethods(path);
    if (allowed && !allowed.includes(req.method)) {
      res.setHeader('Allow', allowed.join(', '));
      return jsonResponse(res, { error: `${req.method} not allowed on ${path}; use ${allowed.join(' or ')}` }, 405);
    }

    // Run traces are buffered here, so they're readable even if the
    // extension has since disconnected.
    if (path === '/api/logs') {
      return jsonResponse(res, queryTraces(url.searchParams));
    }
    if (path === '/api/errors') {
      return jsonResponse(res, queryErrors(url.searchParams));
    }
    if (path === '/api/diag') {
      return jsonResponse(res, diagnose());
    }

    // All other routes require extension connection
    if (!extensionSocket || extensionSocket.readyState !== WebSocket.OPEN) {
      return jsonResponse(res, { error: 'Extension not connected' }, 503);
    }

    try {
      let body = {};
      if (req.method === 'POST') {
        body = await readBody(req);
      }

      let message;

      switch (path) {
        case '/api/run':
          message = { action: 'runPlaybook', type: 'runPlaybook', playbookId: body.playbookId, params: body.params };
          break;
        case '/api/stop':
          message = { action: 'stopPlaybook', type: 'stopPlaybook' };
          break;
        case '/api/status':
          message = { action: 'getPlaybookStatus', type: 'getPlaybookStatus' };
          break;
        case '/api/active-runs':
          message = { action: 'getActiveRuns' };
          break;
        case '/api/playbooks':
          message = { action: 'getAllPlaybooks' };
          break;
        case '/api/settings':
          if (req.method === 'POST') {
            message = { action: 'setSettings', settings: body };
          } else {
            message = { action: 'getSettings' };
          }
          break;
        case '/api/schedules':
          message = { action: 'getSchedules' };
          break;
        case '/api/schedule':
          message = { action: 'setSchedule', playbookId: body.playbookId, config: body.config };
          break;
        case '/api/sequences':
          message = { action: 'getSequences' };
          break;
        case '/api/replies':
          message = { action: 'getReplyStats' };
          break;
        case '/api/import/connections':
          message = { action: 'importConnections', rows: body.rows };
          break;
        case '/api/reply-profile':
          message = req.method === 'POST' ? { action: 'setReplyProfile', profile: body.profile } : { action: 'getReplyProfile' };
          break;
        case '/api/queue':
          message = { action: 'getReplyQueue' };
          break;
        case '/api/queue/open':
          message = { action: 'openReplyQueue' };
          break;
        case '/api/queue/act':
          message = { action: 'replyQueueAction', name: body.name, op: body.op, text: body.text, choice: body.choice };
          break;
        case '/api/sequence/create':
          // action last: a body field must not pick the router action (FL-04)
          message = { ...body, action: 'createSequence' };
          break;
        case '/api/sequence/enroll':
          message = { action: 'enrollContacts', sequenceId: body.sequenceId, contacts: body.contacts };
          break;
        case '/api/sequence/delete':
          message = { action: 'deleteSequence', sequenceId: body.sequenceId };
          break;
        case '/api/system/reload':
        // dev-reload.js: chrome.runtime.reload() after a rebuild
        message = { action: 'systemReload', reason: body.reason || 'cli' };
        break;
      case '/api/ai/status':
          message = { action: 'aiStatus' };
          break;
        case '/api/ai/configure':
          message = { action: 'aiConfigure', config: body };
          break;
        case '/api/ai/chat':
          message = { ...body, action: 'aiRequest' };
          break;

        case '/api/limits': {
          // Daily run limits per playbook, plus today's run counts on GET.
          if (req.method === 'POST') {
            message = { action: 'setDailyLimits', limits: body.limits };
            break;
          }
          const { _requestId: _l, ...limits } = await sendToExtension({ action: 'getDailyLimits' }) || {};
          if (limits.error) return jsonResponse(res, limits, statusForExtensionError(limits.error));
          const { _requestId: _t, ...today } = await sendToExtension({ action: 'getDailyRuns' }) || {};
          if (today.error) return jsonResponse(res, today, statusForExtensionError(today.error));
          return jsonResponse(res, { limits, today });
        }

        case '/api/screenshot': {
          // The extension captures the visible LinkedIn tab; the PNG is
          // saved here (it can show private messages: 0700 dir, 0600 file,
          // newest 40 kept, with failure screenshots) and only its path is returned.
          const shot = await sendToExtension({ action: 'captureTab', focus: url.searchParams.has('focus') });
          if (shot?.error) return jsonResponse(res, { error: shot.error }, statusForExtensionError(shot.error));
          const file = savePng(shot?.dataUrl, `linkedin-${new Date().toISOString().replace(/[:.]/g, '-')}-${String(++screenshotSeq).padStart(4, '0')}.png`);
          if (!file) return jsonResponse(res, { error: 'The extension returned no PNG' }, 502);
          return jsonResponse(res, { path: file, tabId: shot.tabId, url: shot.url });
        }

        // --- LinkedIn session (li_at) ---
        case '/api/session': {
          // Report the extension's session, falling back to the disk mirror.
          const ext = await sendToExtension({ action: 'getSession' });
          // An extension error isn't "no session" (AR-22).
          if (ext?.error) return jsonResponse(res, { error: ext.error }, statusForExtensionError(ext.error));
          const disk = readSessionFile();
          const has = ext && ext.cookie;
          return jsonResponse(res, {
            status: has ? ext.status : (disk ? disk.status : 'none'),
            capturedAt: has ? ext.capturedAt : (disk ? disk.capturedAt : null),
            source: has ? 'extension' : (disk ? 'disk' : 'none'),
            diskMirror: !!disk
          });
        }
        case '/api/session/save': {
          // Force a fresh capture in the extension, then mirror to disk.
          const captured = await sendToExtension({ action: 'captureSession' }, routeTimeouts['/api/session/save']);
          if (captured && captured.loggedIn) {
            const ext = await sendToExtension({ action: 'getSession' });
            if (ext && ext.cookie) {
              writeSessionFile({ cookie: ext.cookie, capturedAt: ext.capturedAt || Date.now(), status: ext.status || 'active' });
            }
          }
          return jsonResponse(res, captured);
        }
        case '/api/session/clear': {
          const cleared = await sendToExtension({ action: 'clearSession' });
          writeSessionFile(null);
          return jsonResponse(res, cleared);
        }

        default:
          // Live-editable playbooks: GET/POST /api/playbook/:id, POST /api/playbook/:id/delete
          if (path.startsWith('/api/playbook/') && path.endsWith('/delete')) {
            if (req.method !== 'POST') return jsonResponse(res, { error: 'Method not allowed' }, 405);
            message = { action: 'deletePlaybook', playbookId: decodeURIComponent(path.slice('/api/playbook/'.length, -'/delete'.length)) };
            break;
          }
          if (path.startsWith('/api/playbook/')) {
            const playbookId = decodeURIComponent(path.slice('/api/playbook/'.length));
            if (req.method === 'POST') {
              if (body.id && body.id !== playbookId) {
                return jsonResponse(res, { error: `Playbook id "${body.id}" does not match URL "${playbookId}"` }, 400);
              }
              message = { action: 'savePlaybook', playbook: { ...body, id: playbookId } };
            } else {
              message = { action: 'getPlaybook', playbookId };
            }
            break;
          }
          // Live-editable step fragments: GET /api/fragments, GET/POST /api/fragments/:name
          if (path === '/api/fragments' || path.startsWith('/api/fragments/')) {
            const name = decodeURIComponent(path.slice('/api/fragments/'.length));
            if (req.method === 'POST' && name) {
              message = { action: 'saveFragment', name, fragment: body };
            } else if (name) {
              const all = await sendToExtension({ action: 'getFragments' });
              delete all._requestId;
              if (all.error) return jsonResponse(res, { error: all.error }, statusForExtensionError(all.error));
              return all[name]
                ? jsonResponse(res, all[name])
                : jsonResponse(res, { error: `No fragment "${name}"` }, 404);
            } else {
              message = { action: 'getFragments' };
            }
            break;
          }
          // Live-editable selector registries: GET/POST /api/selectors/:key
          if (path.startsWith('/api/selectors/')) {
            const registryKey = decodeURIComponent(path.slice('/api/selectors/'.length));
            if (req.method === 'POST') {
              message = { action: 'saveSelectors', registryKey, registry: body };
            } else {
              message = { action: 'getSelectors', registryKey };
            }
            break;
          }
          // Data endpoints: /api/data/:collection
          if (path.startsWith('/api/data/')) {
            const collection = decodeURIComponent(path.slice('/api/data/'.length));
            const format = url.searchParams.get('format') || 'json';
            const limit = parseInt(url.searchParams.get('limit') || '0', 10);
            if (req.method === 'POST') {
              message = { action: 'storeData', collection, data: body.data, options: body.options };
            } else {
              message = { action: 'getData', collection, options: { format, limit: limit || undefined } };
            }
            break;
          }
          return jsonResponse(res, { error: 'Not found' }, 404);
      }

      // Send to extension and wait for response
      const response = await sendToExtension(message, path === '/api/run' ? RUN_TIMEOUT_MS : (routeTimeouts[path] ?? DEFAULT_TIMEOUT_MS), res);
      // The correlation id is internal; don't leak it into API responses.
      const { _requestId, ...payload } = response && typeof response === 'object' ? response : {};
      if (path.startsWith('/api/playbook/') && req.method === 'GET' && !payload.id) {
        return jsonResponse(res, { error: `No playbook "${message.playbookId}"` }, 404);
      }
      if (payload.error) return jsonResponse(res, payload, statusForExtensionError(payload.error));
      jsonResponse(res, payload);
    } catch (err) {
      jsonResponse(res, { error: err.message }, err.status || 500);
    }
  }

  /**
   * Filter the trace buffer for GET /api/logs.
   *   since=<seq>   only entries after this sequence number
   *   runId=<id>    only this run; runId=last for the most recent run
   *   playbook=<id> only runs of this playbook
   * @param {URLSearchParams} params
   */
  function queryTraces(params) {
    const since = parseInt(params.get('since') || '0', 10);
    const playbook = params.get('playbook');
    let runId = params.get('runId');
    let entries = traceBuffer;
    if (playbook) entries = entries.filter(e => e.playbookId === playbook);
    if (runId === 'last') {
      const lastStart = [...entries].reverse().find(e => e.kind === 'start');
      runId = lastStart ? lastStart.runId : null;
      if (!runId) entries = [];
    }
    if (runId) entries = entries.filter(e => e.runId === runId);
    entries = entries.filter(e => e._seq > since);
    return { entries, lastSeq: traceSeq, bootId };
  }

  /**
   * Connection diagnosis for `fusenlink health` (SU-04; ER-03 adds the
   * sidecar's own view). Authenticated, unlike /api/health.
   */
  function diagnose() {
    const live = extensionSocket && extensionSocket.readyState === WebSocket.OPEN ? extensionSocket : null;
    // When disconnected, the last hello still says which build was running
    // and how its connection attempts went.
    const hello = live?._hello || conn.lastHello || {};
    const { lastHello, ...sidecarView } = conn;
    return {
      bootId,
      now: Date.now(),
      extension: {
        connected: !!live,
        buildInfo: hello.buildInfo || null,
        manifestVersion: hello.manifestVersion,
        helloAt: hello.at,
        attempts: hello.attempts || []
      },
      sidecar: { ...sidecarView, pid: process.pid, rejections: conn.rejections.slice(), pinnedExtensionId: extensionId }
    };
  }

  /**
   * Keep one reported extension error: in the ring buffer, and as a JSON
   * line in ~/.fusenlink/errors.log (0600; rotated to errors.log.1 at 5 MB).
   * @param {Object} entry
   */
  function recordExtError(entry) {
    const stored = { ...entry, receivedAt: Date.now(), _seq: ++errorSeq };
    errorBuffer.push(stored);
    if (errorBuffer.length > ERROR_BUFFER_MAX) errorBuffer.splice(0, errorBuffer.length - ERROR_BUFFER_MAX);
    try {
      fs.mkdirSync(path.dirname(ERROR_LOG_FILE), { recursive: true, mode: 0o700 });
      try {
        if (fs.statSync(ERROR_LOG_FILE).size > ERROR_LOG_MAX_BYTES) fs.renameSync(ERROR_LOG_FILE, `${ERROR_LOG_FILE}.1`);
      } catch { /* no log yet */ }
      const { _seq, ...line } = stored;
      fs.appendFileSync(ERROR_LOG_FILE, JSON.stringify(line) + '\n', { mode: 0o600 });
      fs.chmodSync(ERROR_LOG_FILE, 0o600);
    } catch (err) {
      console.warn(`[sidecar] could not write ${ERROR_LOG_FILE}: ${err.message}`);
    }
  }

  /**
   * Filter the error buffer for GET /api/errors
   * (?since=<seq>&level=error|warn&source=<source>&limit=<n>, default 100).
   */
  function queryErrors(params) {
    const since = parseInt(params.get('since') || '0', 10);
    const level = params.get('level');
    const source = params.get('source');
    const limit = Math.max(1, parseInt(params.get('limit') || '100', 10) || 100);
    let entries = errorBuffer.filter(e => e._seq > since);
    if (level) entries = entries.filter(e => e.level === level);
    if (source) entries = entries.filter(e => e.source === source);
    // A failed run's screenshot is attached to that run's errors.
    entries = entries.slice(-limit).map(e => {
      const shot = e.context?.runId && runScreenshots.get(e.context.runId);
      return shot ? { ...e, screenshot: shot } : e;
    });
    return { entries, lastSeq: errorSeq, bootId };
  }

  /**
   * Send a message to the extension via WebSocket and wait for response.
   * @param {Object} message
   * @param {number} [timeoutMs=30000]
   * @returns {Promise<Object>}
   */
  function sendToExtension(message, timeoutMs = 30000, res = null) {
    return new Promise((resolve, reject) => {
      // Guard: the extension may not be connected (Chrome closed, FusenLink not
      // loaded, or the bridge hasn't dialed in yet). Without this, the .send()
      // below throws a cryptic "Cannot read properties of null" TypeError.
      if (!extensionSocket || extensionSocket.readyState !== WebSocket.OPEN) {
        const err = new Error('Extension not connected — open Chrome with FusenLink loaded and a LinkedIn tab');
        err.status = 503;
        reject(err);
        return;
      }

      // Prefixed with the boot id: after a restart, a late reply to the
      // previous sidecar's request must not answer one of ours (AR-01).
      const requestId = `${bootId}_${++requestCounter}`;
      message._requestId = requestId;

      const timer = setTimeout(() => {
        pendingRequests.delete(requestId);
        const err = new Error('Extension response timeout');
        err.status = 504;
        reject(err);
      }, timeoutMs);

      pendingRequests.set(requestId, { resolve, reject, timer, socket: extensionSocket, action: message.action });
      // CLI gave up (Ctrl-C, client timeout): stop tracking the request.
      if (res) {
        res.on('close', () => {
          if (res.writableEnded || !pendingRequests.has(requestId)) return;
          clearTimeout(timer);
          pendingRequests.delete(requestId);
          reject(Object.assign(new Error('Client disconnected'), { status: 499 }));
        });
      }
      try {
        extensionSocket.send(JSON.stringify(message));
      } catch (sendErr) {
        // Socket dropped between the readyState check and send (race).
        clearTimeout(timer);
        pendingRequests.delete(requestId);
        const err = new Error('Extension not connected — open Chrome with FusenLink loaded and a LinkedIn tab');
        err.status = 503;
        reject(err);
      }
    });
  }

  return {
    server,
    wss,
    get port() { return PORT; },
    isExtensionConnected: () => extensionSocket !== null && extensionSocket.readyState === WebSocket.OPEN,
    pendingCount: () => pendingRequests.size,
    /** CLI runs waiting on the extension (a restart would cut them off). */
    pendingRunCount: () => [...pendingRequests.values()].filter(e => e.action === 'runPlaybook').length,
    /** Buffers to carry across a supervised restart (createSidecar({restore})). */
    snapshot: () => ({ bootId, traces: traceBuffer.slice(), traceSeq, errors: errorBuffer.slice(), errorSeq }),
    /**
     * Start listening on loopback only — 127.0.0.1 and, when available, ::1
     * (Windows may resolve `localhost` to ::1 first). Never every interface:
     * under WSL mirrored networking that is reachable from the LAN (AR-11).
     * Resolves with the bound port (pass port 0 for an ephemeral one).
     * @param {string} [host] - bind only this address instead
     */
    async listen(host) {
      const bind = (srv, addr) => new Promise((resolve, reject) => {
        srv.once('error', reject);
        srv.listen(PORT, addr, () => { srv.off('error', reject); resolve(); });
      });
      await bind(server, host || '127.0.0.1');
      PORT = server.address().port;
      if (!host) {
        // A second listener that hands its traffic to `server`, so HTTP and
        // the /ws upgrade behave identically on both addresses.
        server6 = http.createServer();
        server6.on('request', (req, res) => server.emit('request', req, res));
        server6.on('upgrade', (req, socket, head) => server.emit('upgrade', req, socket, head));
        try {
          await bind(server6, '::1');
        } catch (err) {
          console.warn(`[sidecar] not listening on [::1]:${PORT} (${err.code || err.message}); IPv4 loopback only`);
          server6 = null;
        }
      }
      return PORT;
    },
    /** Addresses actually bound, e.g. ['127.0.0.1:9333', '[::1]:9333']. */
    addresses() {
      return [server, server6].filter(srv => srv && srv.listening).map((srv) => {
        const a = srv.address();
        return a.family === 'IPv6' ? `[${a.address}]:${a.port}` : `${a.address}:${a.port}`;
      });
    },
    close() {
      clearInterval(heartbeat);
      for (const t of timers) clearTimeout(t);
      for (const { timer, reject } of pendingRequests.values()) {
        clearTimeout(timer);
        reject(Object.assign(new Error('Sidecar shutting down'), { status: 503 }));
      }
      pendingRequests.clear();
      for (const client of wss.clients) client.terminate();
      if (server6) server6.close();
      return new Promise(resolve => wss.close(() => server.close(() => resolve())));
    }
  };
}

module.exports = { ROUTE_TIMEOUTS_MS, createSidecar, isAllowedHost, isAllowedExtensionClient, timingSafeEqual, loadOrGenerateToken, writePrivateFile };

if (require.main === module) {
  main();
}

function main() {
  const PORT = process.env.FUSENLINK_PORT || DEFAULT_PORT;
  const TOKEN_FILE = path.join(os.homedir(), '.fusenlink', 'sidecar.token');
  const tokenInfo = loadOrGenerateToken(TOKEN_FILE);
  const AUTH_TOKEN = tokenInfo.token;
  // Buffers saved by the previous process on a supervised restart (SU-03).
  const BUFFERS_FILE = path.join(os.homedir(), '.fusenlink', 'buffers.json');
  let restore = null;
  try {
    const saved = JSON.parse(fs.readFileSync(BUFFERS_FILE, 'utf8'));
    if (Date.now() - saved.savedAt < 5 * 60 * 1000) restore = saved;
    fs.rmSync(BUFFERS_FILE, { force: true });
  } catch { /* none */ }
  const sidecar = createSidecar({
    port: Number(PORT),
    token: AUTH_TOKEN,
    extensionId: process.env.FUSENLINK_EXTENSION_ID || null,
    restore
  });

  // Under sidecar/supervisor.js: report whether CLI runs are waiting, and on
  // a requested restart save the buffers and exit cleanly.
  if (process.send) {
    process.on('message', (msg) => {
      if (msg?.type === 'status') {
        process.send({ type: 'status', pendingRuns: sidecar.pendingRunCount() });
      } else if (msg?.type === 'shutdown') {
        try {
          writePrivateFile(BUFFERS_FILE, JSON.stringify({ ...sidecar.snapshot(), savedAt: Date.now() }));
        } catch (err) {
          console.warn(`[sidecar] could not save buffers: ${err.message}`);
        }
        sidecar.close().finally(() => process.exit(0));
      }
    });
  }

  // Start server — Bug 12 fix: bind FIRST, persist token AFTER successful bind
  // so that a --rotate-token race with another running sidecar never corrupts
  // the token file with an unserviceable token.
  sidecar.listen(process.env.FUSENLINK_HOST || undefined).then(() => {
    console.log(`[fusenlink-sidecar] HTTP + WS server on port ${PORT}`);
    console.log(`  Listening on ${sidecar.addresses().join(', ')}`);
    console.log(`  HTTP API: http://localhost:${PORT}/api/`);
    console.log(`  WS endpoint: ws://localhost:${PORT}/ws`);

    // Persist a newly-generated token now that we know the bind succeeded.
    if (tokenInfo.isNew && !process.env.FUSENLINK_TOKEN) {
      let persisted = false;
      try {
        writePrivateFile(TOKEN_FILE, AUTH_TOKEN);
        console.log(`  Auth token: generated, saved to ${TOKEN_FILE}`);
        persisted = true;
      } catch (err) {
        console.warn(`  Auth token: failed to persist (${err.message})`);
      }

      // Bug 11 fix: when persistence fails, print the token so the user can
      // set FUSENLINK_TOKEN in their CLI shell and still authenticate.
      if (!persisted) {
        console.log(`  Auth token (memory-only): ${AUTH_TOKEN}`);
        console.log(`  Set FUSENLINK_TOKEN=${AUTH_TOKEN} in your CLI shell before running fusenlink commands.`);
      }
    }

    console.log(`  Waiting for extension to connect...`);
  }, (err) => {
    // Bug 12 fix: if port is already in use (another sidecar running), exit
    // cleanly WITHOUT having written a new token — token file is unchanged.
    if (err.code === 'EADDRINUSE') {
      console.error(`[fusenlink-sidecar] Port ${PORT} already in use. Another sidecar may be running.`);
      console.error(`  Did NOT rotate the token — token file is unchanged.`);
      process.exit(1);
    }
    throw err;
  });
}
