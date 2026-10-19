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

describe('extension bridge', () => {
  test('forwards a request and correlates the reply by _requestId', async () => {
    const ext = await connectExtension((msg) => (msg.action === 'getAllPlaybooks' ? { 'accept-invites': { id: 'accept-invites' } } : undefined));
    const r = await request('GET', '/api/playbooks');
    expect(r.status).toBe(200);
    expect(r.body['accept-invites']).toEqual({ id: 'accept-invites' });
    expect(ext.received.find(m => m.action === 'getAllPlaybooks')._requestId).toMatch(/^req_\d+$/);
  });

  test('run passes playbookId and params through', async () => {
    const ext = await connectExtension((msg) => (msg.action === 'runPlaybook' ? { status: 'complete' } : undefined));
    await request('POST', '/api/run', { body: { playbookId: 'message-person', params: { person: 'Jane' } } });
    expect(ext.received.find(m => m.action === 'runPlaybook')).toMatchObject({ playbookId: 'message-person', params: { person: 'Jane' } });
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
