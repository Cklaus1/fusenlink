/**
 * @jest-environment node
 */

/**
 * SU-03: the supervisor restarts the sidecar when watched code changes
 * (keeping the trace buffer and boot id), not while a CLI run is waiting,
 * after a crash, and leaves nothing holding the port on SIGTERM.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const SUPERVISOR = path.join(__dirname, '..', 'sidecar', 'supervisor.js');
const TOKEN = 'b'.repeat(32);
jest.setTimeout(60000);

let home;
let port;
let sup;
let watchFile;

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function api(method, p, body) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { Host: `localhost:${port}`, Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' } }, (res) => {
      let d = '';
      res.on('data', c => (d += c));
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function until(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`timed out: ${what}`);
}

const pid = async () => (await api('GET', '/api/diag'))?.sidecar?.pid;

function fakeExtension() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?client=testclient`, { headers: { Host: `localhost:${port}`, Origin: 'chrome-extension://abcdefghijklmnop' } });
  ws.received = [];
  ws.on('message', raw => ws.received.push(JSON.parse(raw)));
  ws.on('error', () => {});
  return new Promise(r => ws.once('open', () => r(ws)));
}

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'supervisor-'));
  watchFile = path.join(home, 'watched.js');
  fs.writeFileSync(watchFile, '// v1\n');
  port = await freePort();
  sup = spawn(process.execPath, [SUPERVISOR], {
    env: { ...process.env, HOME: home, FUSENLINK_PORT: String(port), FUSENLINK_TOKEN: TOKEN, FUSENLINK_WATCH: watchFile, FUSENLINK_SUPERVISOR_POLL_MS: '200' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  sup.out = '';
  sup.stdout.on('data', d => (sup.out += d));
  sup.stderr.on('data', d => (sup.out += d));
  sup.exited = new Promise(r => sup.once('exit', r));
  await until(pid, 10000, 'sidecar under the supervisor');
});

afterEach(async () => {
  if (sup.exitCode === null) { sup.kill('SIGTERM'); await sup.exited; }
  fs.rmSync(home, { recursive: true, force: true });
});

test('a watched code change restarts the sidecar and keeps its traces and boot id', async () => {
  const ext = await fakeExtension();
  ext.send(JSON.stringify({ type: 'runTrace', entries: [{ runId: 'r1', playbookId: 'p', kind: 'start', seq: 0 }] }));
  await new Promise(r => setTimeout(r, 200));
  const before = await api('GET', '/api/logs?runId=r1');
  const pid1 = await pid();
  fs.appendFileSync(watchFile, '// v2\n');
  await until(async () => { const p = await pid(); return p && p !== pid1; }, 15000, 'restart after the change');
  const after = await api('GET', '/api/logs?runId=r1');
  expect(after.bootId).toBe(before.bootId);
  expect(after.entries.map(e => e.kind)).toEqual(['start']);
  ext.close();
});

test('waits for a CLI run in progress before restarting', async () => {
  const ext = await fakeExtension();
  api('POST', '/api/run', { playbookId: 'accept-invites' }); // the fake extension holds the reply
  await until(() => ext.received.find(m => m.action === 'runPlaybook'), 5000, 'run forwarded');
  const pid1 = await pid();
  fs.appendFileSync(watchFile, '// v2\n');
  await new Promise(r => setTimeout(r, 3000));
  expect(await pid()).toBe(pid1);
  const run = ext.received.find(m => m.action === 'runPlaybook');
  ext.send(JSON.stringify({ status: 'complete', _requestId: run._requestId }));
  await until(async () => { const p = await pid(); return p && p !== pid1; }, 15000, 'restart after the run finished');
});

test('a crashed sidecar is restarted', async () => {
  const pid1 = await pid();
  process.kill(pid1, 'SIGKILL');
  await until(async () => { const p = await pid(); return p && p !== pid1; }, 15000, 'restart after a crash');
});

test('SIGTERM stops the sidecar too: the port is free afterwards', async () => {
  sup.kill('SIGTERM');
  await sup.exited;
  const free = await new Promise((resolve) => {
    const s = net.createServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
  expect(free).toBe(true);
});
