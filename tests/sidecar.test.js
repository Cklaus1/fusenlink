/**
 * @jest-environment node
 */

/**
 * Tests for the sidecar (sidecar/server.js) via createSidecar(): HTTP auth and
 * Host checks, request/response correlation with a fake extension socket,
 * and the run-trace buffer. Each test gets an isolated instance on an
 * ephemeral port with a temp home dir.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const WebSocket = require('../sidecar/node_modules/ws');
const { createSidecar } = require('../sidecar/server.js');

const TOKEN = 'a'.repeat(32);

let sidecar;
let port;
let home;
let sockets;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-test-'));
  sidecar = createSidecar({ port: 0, token: TOKEN, homeDir: home });
  port = await sidecar.listen();
  sockets = [];
});

afterEach(async () => {
  for (const ws of sockets) ws.terminate();
  await sidecar.close();
  fs.rmSync(home, { recursive: true, force: true });
});

function request(method, urlPath, { body, token = TOKEN, host = `localhost:${port}`, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: urlPath, method,
      headers: {
        Host: host,
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers
      }
    }, (res) => {
      let data = '';
      res.on('data', c => (data += c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, body: json, raw: data });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

/**
 * Connect a fake extension. `handler(msg)` returns the reply payload (or
 * undefined for no reply); replies are tagged with the request's _requestId.
 */
async function connectExtension(handler = () => ({ ok: true }), headers = { Origin: 'chrome-extension://abcdefghijklmnop' }) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Host: `localhost:${port}`, ...headers } });
  sockets.push(ws);
  ws.received = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    ws.received.push(msg);
    const reply = handler(msg);
    if (reply !== undefined) ws.send(JSON.stringify({ ...reply, _requestId: msg._requestId }));
  });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  await waitFor(() => sidecar.isExtensionConnected());
  return ws;
}

async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('waitFor timed out');
}

describe('HTTP auth and host checks', () => {
  test('health needs no token and reports extension state', async () => {
    const r = await request('GET', '/api/health', { token: null });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'ok', extensionConnected: false });
  });

  test('other routes require the bearer token', async () => {
    expect((await request('GET', '/api/status', { token: null })).status).toBe(401);
    expect((await request('GET', '/api/status', { token: 'b'.repeat(32) })).status).toBe(401);
  });

  test('non-localhost Host header is rejected (DNS rebinding)', async () => {
    const r = await request('GET', '/api/health', { host: `evil.example:${port}` });
    expect(r.status).toBe(421);
  });

  test('routes needing the extension return 503 when it is not connected', async () => {
    const r = await request('GET', '/api/status');
    expect(r.status).toBe(503);
  });
});

describe('WebSocket client checks (FL-02)', () => {
  function tryConnect(headers) {
    return new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
      sockets.push(ws);
      ws.on('error', () => {});
      ws.once('open', () => resolve('open'));
      ws.once('unexpected-response', (req, res) => resolve(res.statusCode));
      ws.once('error', () => resolve('error'));
    });
  }

  test.each([
    ['a web page origin', { Host: 'localhost', Origin: 'https://evil.example' }],
    ['a localhost web origin', { Host: 'localhost', Origin: 'http://localhost:3000' }],
    ['no origin (non-browser client)', { Host: 'localhost' }],
    ['a rebinding Host', { Host: 'evil.example', Origin: 'chrome-extension://abcdefghijklmnop' }]
  ])('rejects %s and never treats it as the extension', async (_label, headers) => {
    expect(await tryConnect(headers)).toBe(403);
    expect(sidecar.isExtensionConnected()).toBe(false);
  });

  test('accepts a chrome-extension origin on localhost', async () => {
    expect(await tryConnect({ Host: `localhost:${port}`, Origin: 'chrome-extension://abcdefghijklmnop' })).toBe('open');
  });

  test('FUSENLINK_EXTENSION_ID pins the allowed extension', async () => {
    const pinned = createSidecar({ port: 0, token: TOKEN, homeDir: home, extensionId: 'abcdefghijklmnop' });
    const pinnedPort = await pinned.listen();
    const connect = (origin) => new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${pinnedPort}/ws`, { headers: { Host: 'localhost', Origin: origin } });
      sockets.push(ws);
      ws.on('error', () => {}); // terminate() during CONNECTING emits an error
      ws.once('open', () => resolve('open'));
      ws.once('unexpected-response', (req, res) => resolve(res.statusCode));
    });
    expect(await connect('chrome-extension://otherextensionid')).toBe(403);
    expect(await connect('chrome-extension://abcdefghijklmnop')).toBe('open');
    for (const ws of sockets) ws.terminate();
    await pinned.close();
  });
});

describe('extension bridge', () => {
  test('forwards a request and correlates the reply by _requestId', async () => {
    const ext = await connectExtension((msg) => (msg.action === 'getAllPlaybooks' ? { 'accept-invites': { id: 'accept-invites' } } : undefined));
    const r = await request('GET', '/api/playbooks');
    expect(r.status).toBe(200);
    expect(r.body['accept-invites']).toEqual({ id: 'accept-invites' });
    expect(ext.received.find(m => m.action === 'getAllPlaybooks')._requestId).toMatch(/^[0-9a-f]+_\d+$/);
  });

  test('run passes playbookId and params through', async () => {
    const ext = await connectExtension((msg) => (msg.action === 'runPlaybook' ? { status: 'complete' } : undefined));
    await request('POST', '/api/run', { body: { playbookId: 'message-person', params: { person: 'Jane' } } });
    expect(ext.received.find(m => m.action === 'runPlaybook')).toMatchObject({ playbookId: 'message-person', params: { person: 'Jane' } });
  });

  test.each([
    ['/api/ai/chat', 'aiRequest'],
    ['/api/sequence/create', 'createSequence']
  ])('a body "action" cannot override the route action (%s, FL-04)', async (route, expected) => {
    const ext = await connectExtension(() => ({ ok: true }));
    await request('POST', route, { body: { action: 'getSession', input: 'hi' } });
    const sent = ext.received.find(m => m.input === 'hi');
    expect(sent.action).toBe(expected);
    expect(sent.input).toBe('hi');
  });

  test('/api/limits returns limits with todays counts, and POST forwards new limits', async () => {
    const ext = await connectExtension((msg) => ({
      getDailyLimits: { 'accept-invites': 5 },
      getDailyRuns: { 'accept-invites': 5 },
      setDailyLimits: { success: true, applied: msg.limits }
    })[msg.action]);
    const r = await request('GET', '/api/limits');
    expect(r.body).toEqual({ limits: { 'accept-invites': 5 }, today: { 'accept-invites': 5 } });
    const set = await request('POST', '/api/limits', { body: { limits: { 'accept-invites': 50 } } });
    expect(set.body).toEqual({ success: true, applied: { 'accept-invites': 50 } });
    expect(ext.received.find(m => m.action === 'setDailyLimits').limits).toEqual({ 'accept-invites': 50 });
  });

  test('the extension can connect over ::1 as well as 127.0.0.1 (AR-11)', async () => {
    const ws = new WebSocket(`ws://[::1]:${port}/ws`, { headers: { Host: `localhost:${port}`, Origin: 'chrome-extension://abcdefghijklmnop' } });
    sockets.push(ws);
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    await waitFor(() => sidecar.isExtensionConnected());
    const r = await request('GET', '/api/health');
    expect(r.body.extensionConnected).toBe(true);
  });

  test('answers the extension ping with a pong (AR-03 liveness)', async () => {
    const ext = await connectExtension(() => undefined);
    const pong = new Promise(r => ext.on('message', (raw) => { if (JSON.parse(raw).type === 'pong') r(true); }));
    ext.send(JSON.stringify({ type: 'ping' }));
    expect(await pong).toBe(true);
  });

  test('run traces pushed by the extension are served by /api/logs', async () => {
    const ext = await connectExtension(() => undefined);
    ext.send(JSON.stringify({ type: 'runTrace', entry: { runId: 'r1', playbookId: 'p', kind: 'start', seq: 0 } }));
    ext.send(JSON.stringify({ type: 'runTrace', entry: { runId: 'r1', playbookId: 'p', kind: 'end', seq: 1 } }));
    await new Promise(r => setTimeout(r, 50));
    const r = await request('GET', '/api/logs?runId=last');
    expect(r.body.entries.map(e => e.kind)).toEqual(['start', 'end']);
    const after = await request('GET', `/api/logs?since=${r.body.entries[0]._seq}`);
    expect(after.body.entries.map(e => e.kind)).toEqual(['end']);
  });
});

describe('connection lifecycle (FL-21)', () => {
  const ORIGIN_A = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const ORIGIN_B = 'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

  test('a request in flight fails fast with 503 when the extension disconnects', async () => {
    const ext = await connectExtension(() => undefined, { Origin: ORIGIN_A }); // never replies
    const pending = request('POST', '/api/run', { body: { playbookId: 'accept-invites' } });
    await waitFor(() => ext.received.some(m => m.action === 'runPlaybook'));
    const t0 = Date.now();
    ext.terminate();
    const r = await pending;
    expect(r.status).toBe(503);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  test('a stale socket closing does not disconnect the newer one', async () => {
    const first = await connectExtension(() => ({ ok: true }), { Origin: ORIGIN_A });
    const second = await connectExtension(() => ({ ok: true }), { Origin: ORIGIN_A }); // SW restart
    await waitFor(() => first.readyState === WebSocket.CLOSED || first.readyState === WebSocket.CLOSING);
    await new Promise(r => setTimeout(r, 50));
    expect(sidecar.isExtensionConnected()).toBe(true);
    expect((await request('GET', '/api/playbooks')).status).toBe(200);
    expect(second.received.some(m => m.action === 'getAllPlaybooks')).toBe(true);
  });

  test('a different extension cannot take over a live connection', async () => {
    const a = await connectExtension(() => ({ ok: 'a' }), { Origin: ORIGIN_A });
    const b = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Host: `localhost:${port}`, Origin: ORIGIN_B } });
    sockets.push(b);
    b.on('error', () => {});
    const closeCode = await new Promise(r => b.on('close', (code) => r(code)));
    expect(closeCode).toBe(4009);
    const r = await request('GET', '/api/playbooks');
    expect(r.body.ok).toBe('a');
    expect(a.readyState).toBe(WebSocket.OPEN);
  });

  test('a CLI request that is abandoned is removed from the pending set', async () => {
    const ext = await connectExtension(() => undefined, { Origin: ORIGIN_A });
    const req = http.request({ host: '127.0.0.1', port, path: '/api/run', method: 'POST',
      headers: { Host: `localhost:${port}`, Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' } });
    req.on('error', () => {});
    req.end(JSON.stringify({ playbookId: 'x' }));
    await waitFor(() => ext.received.some(m => m.action === 'runPlaybook'));
    expect(sidecar.pendingCount()).toBe(1);
    req.destroy();
    await waitFor(() => sidecar.pendingCount() === 0);
  });
});

test('POST /api/system/reload asks the extension to reload (dev-reload.js, FL-25)', async () => {
  const ext = await connectExtension((msg) => (msg.action === 'systemReload' ? { success: true } : undefined));
  const r = await request('POST', '/api/system/reload', { body: { reason: 'dev-rebuild' } });
  expect(r.status).toBe(200);
  expect(ext.received.find(m => m.action === 'systemReload')).toMatchObject({ reason: 'dev-rebuild' });
});

describe('request bodies (FL-27)', () => {
  test('malformed JSON is a 400 and never reaches the extension', async () => {
    const ext = await connectExtension(() => ({ success: true }));
    const r = await request('POST', '/api/selectors/linkedin.invitations', { body: '{"version": 3,' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/JSON/);
    expect(ext.received.some(m => m.action === 'saveSelectors')).toBe(false);
  });

  test('a body over 1 MB is a 413', async () => {
    await connectExtension(() => ({ success: true }));
    const r = await request('POST', '/api/settings', { body: JSON.stringify({ x: 'a'.repeat(1024 * 1024 + 10) }) });
    expect(r.status).toBe(413);
  });
});

describe('API consistency (FL-43)', () => {
  test('state-changing routes reject GET with 405', async () => {
    await connectExtension(() => ({ success: true }));
    for (const route of ['/api/stop', '/api/session/clear', '/api/run', '/api/system/reload']) {
      const r = await request('GET', route);
      expect([route, r.status]).toEqual([route, 405]);
    }
  });

  test('read-only routes reject POST with 405', async () => {
    await connectExtension(() => ({}));
    expect((await request('POST', '/api/status', { body: {} })).status).toBe(405);
    expect((await request('POST', '/api/logs', { body: {} })).status).toBe(405);
  });

  test('responses never carry the internal _requestId', async () => {
    await connectExtension(() => ({ status: 'idle' }));
    const r = await request('GET', '/api/status');
    expect(r.body).toEqual({ status: 'idle' });
  });

  test('an extension error maps to an HTTP error status', async () => {
    await connectExtension((m) => (m.action === 'getData' ? { error: 'Unknown collection' } : { error: 'already_running' }));
    expect((await request('GET', '/api/data/nope')).status).toBe(404);
    expect((await request('POST', '/api/run', { body: { playbookId: 'x' } })).status).toBe(409);
  });

  test('a missing playbook is a 404', async () => {
    await connectExtension(() => null);
    const r = await request('GET', '/api/playbook/nope');
    expect(r.status).toBe(404);
  });

  test('POST /api/playbook/:id/delete asks the extension to delete it; GET is refused', async () => {
    const ext = await connectExtension(() => ({ success: true }));
    expect((await request('POST', '/api/playbook/probe%20one/delete', { body: {} })).body).toEqual({ success: true });
    expect(ext.received.find(m => m.action === 'deletePlaybook').playbookId).toBe('probe one');
    expect((await request('GET', '/api/playbook/probe/delete')).status).toBe(405);
  });

  test('the data collection name is URL-decoded', async () => {
    const ext = await connectExtension(() => ({ entries: [] }));
    await request('GET', '/api/data/profile%20Reviews');
    expect(ext.received.find(m => m.action === 'getData').collection).toBe('profile Reviews');
  });

  test('/api/logs reports a boot id so followers notice a sidecar restart', async () => {
    const r = await request('GET', '/api/logs');
    expect(r.body.bootId).toMatch(/^[0-9a-f]{8,}$/);
  });

  test('request ids carry the boot id, so a reply meant for a previous sidecar cannot answer a new request (AR-01)', async () => {
    const { body: { bootId } } = await request('GET', '/api/logs');
    // Never answers the real id; instead replies to `req_1`, the id the
    // previous sidecar's first request had before ids carried the boot id.
    const ext = await connectExtension(() => undefined);
    ext.on('message', () => ext.send(JSON.stringify({ stale: true, _requestId: 'req_1' })));
    const r = await new Promise((resolve) => {
      request('GET', '/api/playbooks').then(resolve);
      setTimeout(() => resolve('pending'), 300);
    });
    expect(r).toBe('pending');
    expect(ext.received[0]._requestId.startsWith(`${bootId}_`)).toBe(true);
  });
});

describe('per-install client id (FL-21 review)', () => {
  const ORIGIN = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  function connectAs(client) {
    return new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?client=${client}`, { headers: { Host: `localhost:${port}`, Origin: ORIGIN } });
      sockets.push(ws);
      ws.on('error', () => {});
      ws.once('open', () => resolve({ ws, outcome: 'open' }));
      ws.once('close', (code) => resolve({ ws, outcome: code }));
    });
  }

  test('a second Chrome profile with the same extension id cannot take over', async () => {
    const a = await connectAs('profile-a');
    expect(a.outcome).toBe('open');
    await waitFor(() => sidecar.isExtensionConnected());
    const b = await connectAs('profile-b');
    if (b.outcome === 'open') await new Promise(r => b.ws.once('close', (code) => { b.outcome = code; r(); }));
    expect(b.outcome).toBe(4009);
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
  });

  test('the same install reconnecting replaces its old socket', async () => {
    const first = await connectAs('profile-a');
    await waitFor(() => sidecar.isExtensionConnected());
    const second = await connectAs('profile-a');
    expect(second.outcome).toBe('open');
    await waitFor(() => first.ws.readyState === WebSocket.CLOSED);
    expect(sidecar.isExtensionConnected()).toBe(true);
  });
});

describe('extension errors (ER-02)', () => {
  const fs = require('fs');
  const path = require('path');
  const push = (ext, entry) => ext.send(JSON.stringify({ type: 'extError', entry }));
  const settle = () => new Promise(r => setTimeout(r, 50));

  test('errors from the extension are served by /api/errors in order, with since paging', async () => {
    const ext = await connectExtension(() => undefined);
    push(ext, { at: 1, source: 'content', level: 'error', message: 'first', context: { action: 'run' } });
    push(ext, { at: 2, source: 'background', level: 'warn', message: 'second', context: {} });
    await settle();
    const all = await request('GET', '/api/errors');
    expect(all.body.entries.map(e => e.message)).toEqual(['first', 'second']);
    expect(all.body.bootId).toMatch(/^[0-9a-f]+$/);
    const after = await request('GET', `/api/errors?since=${all.body.entries[0]._seq}`);
    expect(after.body.entries.map(e => e.message)).toEqual(['second']);
    const warns = await request('GET', '/api/errors?level=warn');
    expect(warns.body.entries.map(e => e.message)).toEqual(['second']);
    const content = await request('GET', '/api/errors?source=content');
    expect(content.body.entries.map(e => e.message)).toEqual(['first']);
  });

  test('/api/errors needs the token but not a connected extension', async () => {
    expect((await request('GET', '/api/errors', { token: null })).status).toBe(401);
    expect((await request('GET', '/api/errors')).status).toBe(200);
  });

  test('the buffer keeps the newest 500', async () => {
    const ext = await connectExtension(() => undefined);
    for (let i = 0; i < 510; i++) push(ext, { message: `e${i}` });
    await new Promise(r => setTimeout(r, 300));
    const r = await request('GET', '/api/errors?limit=1000');
    expect(r.body.entries).toHaveLength(500);
    expect(r.body.entries[0].message).toBe('e10');
  });

  test('errors are appended to ~/.fusenlink/errors.log (0600, one JSON line each)', async () => {
    const ext = await connectExtension(() => undefined);
    push(ext, { message: 'to disk', context: {} });
    await settle();
    const file = path.join(home, '.fusenlink', 'errors.log');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const last = fs.readFileSync(file, 'utf8').trim().split('\n').pop();
    expect(JSON.parse(last)).toMatchObject({ message: 'to disk' });
  });
});

describe('version handshake and diagnosis (SU-04)', () => {
  test('a hello from the extension is reported by /api/diag, which needs the token', async () => {
    const ext = await connectExtension(() => undefined);
    ext.send(JSON.stringify({ type: 'hello', buildInfo: { hash: 'abc123def456' }, manifestVersion: '2.0.0', clientId: 'c1', attempts: [] }));
    await new Promise(r => setTimeout(r, 50));
    const r = await request('GET', '/api/diag');
    expect(r.status).toBe(200);
    expect(r.body.extension).toMatchObject({ connected: true, buildInfo: { hash: 'abc123def456' }, manifestVersion: '2.0.0' });
    expect(r.body.sidecar).toMatchObject({ lastExtensionId: 'abcdefghijklmnop', pinnedExtensionId: null });
    expect((await request('GET', '/api/diag', { token: null })).status).toBe(401);
    const health = await request('GET', '/api/health', { token: null });
    expect(health.body.buildInfo).toBeUndefined();
  });
});

describe('connection diagnosis (ER-03)', () => {
  const diag = async () => (await request('GET', '/api/diag')).body.sidecar;

  test('never connected: no attempts recorded', async () => {
    expect(await diag()).toMatchObject({ everConnected: false, upgradeAttempts: 0, upgradesSinceDisconnect: 0, rejections: [] });
  });

  test('rejected: the attempt and the reason are recorded', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Host: `localhost:${port}`, Origin: 'https://evil.example' } });
    await new Promise(r => ws.once('error', r));
    const d = await diag();
    expect(d.upgradeAttempts).toBe(1);
    expect(d.rejections[0]).toMatchObject({ origin: 'https://evil.example', reason: expect.stringMatching(/origin or host/) });
  });

  test('connected then dropped: disconnect time and reason, attempts since reset', async () => {
    const ext = await connectExtension(() => undefined);
    ext.close();
    // Wait for the disconnect to be *recorded* (the close event), not just
    // for the socket to leave OPEN — they're separate steps, and under load
    // the record could be read in between.
    let d;
    for (let i = 0; i < 100 && !(d = await diag()).lastDisconnectAt; i++) await new Promise(r => setTimeout(r, 20));
    expect(d).toMatchObject({ everConnected: true, upgradesSinceDisconnect: 0, lastDisconnectReason: 'Extension disconnected' });
    expect(d.lastDisconnectAt).toBeGreaterThanOrEqual(d.lastConnectAt);
  });
});

test('a daily-limit refusal maps to 429 (AR-15)', async () => {
  await connectExtension((m) => (m.action === 'runPlaybook' ? { error: 'daily_limit', used: 5, limit: 5 } : undefined));
  const r = await request('POST', '/api/run', { body: { playbookId: 'accept-invites' } });
  expect(r.status).toBe(429);
  expect(r.body).toEqual({ error: 'daily_limit', used: 5, limit: 5 });
});

describe('routes that build their own reply pass extension errors through (AR-22)', () => {
  const failing = (m) => ({ error: `Unknown action: ${m.action}` });

  test('/api/limits', async () => {
    await connectExtension(failing);
    const r = await request('GET', '/api/limits');
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('Unknown action: getDailyLimits');
  });

  test('/api/session', async () => {
    await connectExtension(failing);
    const r = await request('GET', '/api/session');
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('Unknown action: getSession');
  });

  test('/api/fragments/:name says why when the extension failed', async () => {
    await connectExtension(failing);
    const r = await request('GET', '/api/fragments/stop');
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('Unknown action: getFragments');
  });
});

describe('route timeouts (AR-23)', () => {
  test('AI chat gets its own (longer) timeout, overridable for tests', async () => {
    const quick = createSidecar({ port: 0, token: TOKEN, homeDir: home, timeouts: { '/api/ai/chat': 50 } });
    const qport = await quick.listen();
    const ws = new WebSocket(`ws://127.0.0.1:${qport}/ws`, { headers: { Host: `localhost:${qport}`, Origin: 'chrome-extension://abcdefghijklmnop' } });
    ws.on('message', (raw) => { const m = JSON.parse(raw); if (m._requestId) setTimeout(() => ws.send(JSON.stringify({ content: 'hi', _requestId: m._requestId })), 150); });
    await new Promise(r => ws.once('open', r));
    await new Promise(r => setTimeout(r, 50));
    const post = (p) => new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: qport, path: p, method: 'POST', headers: { Host: `localhost:${qport}`, Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.end('{"input":"x"}');
    });
    expect(await post('/api/ai/chat')).toBe(504);
    ws.close();
    await quick.close();
  });

  test('the default AI chat timeout is longer than the 30 s default', () => {
    const { ROUTE_TIMEOUTS_MS } = require('../sidecar/server.js');
    expect(ROUTE_TIMEOUTS_MS['/api/ai/chat']).toBeGreaterThanOrEqual(180000);
    expect(ROUTE_TIMEOUTS_MS['/api/ai/status']).toBeGreaterThan(30000);
  });
});

test('a not_found refusal maps to 404 (review F7)', async () => {
  await connectExtension((m) => (m.action === 'runPlaybook' ? { error: 'not_found' } : undefined));
  expect((await request('POST', '/api/run', { body: { playbookId: 'nope' } })).status).toBe(404);
});

describe('screenshots', () => {
  const fs = require('fs');
  const path = require('path');
  const PNG = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');

  test('GET /api/screenshot saves the PNG privately and returns its path', async () => {
    const ext = await connectExtension((m) => (m.action === 'captureTab' ? { dataUrl: PNG, tabId: 7, url: 'https://www.linkedin.com/messaging/' } : undefined));
    const r = await request('GET', '/api/screenshot?focus=1');
    expect(r.status).toBe(200);
    expect(ext.received.find(m => m.action === 'captureTab').focus).toBe(true);
    expect(r.body.path.startsWith(path.join(home, '.fusenlink', 'screenshots'))).toBe(true);
    expect([...fs.readFileSync(r.body.path).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(fs.statSync(r.body.path).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(r.body.path)).mode & 0o777).toBe(0o700);
    expect(r.body.dataUrl).toBeUndefined();
  });

  test('a capture error is passed through', async () => {
    await connectExtension(() => ({ error: 'The LinkedIn tab is not the visible tab in its window' }));
    const r = await request('GET', '/api/screenshot');
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/not the visible tab/);
  });

  test('keeps only the newest 40 (manual and failure screenshots together)', async () => {
    await connectExtension((m) => (m.action === 'captureTab' ? { dataUrl: PNG } : undefined));
    for (let i = 0; i < 42; i++) await request('GET', '/api/screenshot');
    expect(fs.readdirSync(path.join(home, '.fusenlink', 'screenshots'))).toHaveLength(40);
  });
});

test('a run screenshot is saved and attached to that run\'s errors', async () => {
  const fs = require('fs');
  const ext = await connectExtension(() => undefined);
  ext.send(JSON.stringify({ type: 'extError', entry: { message: 'click failed', context: { runId: 'run_9', playbookId: 'p' } } }));
  ext.send(JSON.stringify({ type: 'runScreenshot', runId: 'run_9', playbookId: 'p', dataUrl: 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') }));
  await new Promise(r => setTimeout(r, 100));
  const e = (await request('GET', '/api/errors')).body.entries.find(x => x.context?.runId === 'run_9');
  expect(e.screenshot).toMatch(/screenshots\/linkedin-fail-.*\.png$/);
  expect(fs.statSync(e.screenshot).mode & 0o777).toBe(0o600);
});
