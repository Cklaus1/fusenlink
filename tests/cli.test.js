/**
 * @jest-environment node
 */

/**
 * FL-24: the CLI exits non-zero on errors, times out stalled requests, and
 * runs `health` without a token. Runs the real CLI against a stub sidecar.
 */
const http = require('http');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const CLI = path.resolve(__dirname, '../cli/bin/fusenlink.js');
let server;
let port;
let routes;

beforeEach(async () => {
  routes = {};
  server = http.createServer((req, res) => {
    const handler = routes[`${req.method} ${req.url.split('?')[0]}`];
    if (!handler) { res.writeHead(404); res.end('{"error":"Not found"}'); return; }
    handler(req, res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
afterEach(() => new Promise(r => { server.closeAllConnections?.(); server.close(r); }));

function cli(args, env = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], {
      env: { PATH: process.env.PATH, HOME: os.tmpdir(), FUSENLINK_URL: `http://127.0.0.1:${port}`, FUSENLINK_TOKEN: 't', ...env },
      timeout: 15000
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });
}
const json = (status, body) => (req, res) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

test('a 503 from the sidecar exits 1 with the error on stderr', async () => {
  routes['GET /api/status'] = json(503, { error: 'Extension not connected' });
  const r = await cli(['status']);
  expect(r.code).toBe(1);
  expect(r.stderr).toMatch(/Extension not connected/);
});

test('an {error} body with HTTP 200 also exits 1', async () => {
  routes['POST /api/run'] = json(200, { error: 'daily_limit' });
  expect((await cli(['run', 'accept-invites'])).code).toBe(1);
});

test('success exits 0', async () => {
  routes['GET /api/status'] = json(200, { status: 'idle' });
  const r = await cli(['status']);
  expect(r.code).toBe(0);
  expect(r.stdout).toMatch(/idle/);
});

test('a stalled request times out instead of hanging', async () => {
  routes['GET /api/status'] = () => { /* never respond */ };
  const r = await cli(['status'], { FUSENLINK_TIMEOUT_MS: '500' });
  expect(r.code).toBe(1);
  expect(r.stderr).toMatch(/timed out/i);
});

test('health works without a token', async () => {
  routes['GET /api/health'] = json(200, { status: 'ok', extensionConnected: true });
  const r = await cli(['health'], { FUSENLINK_TOKEN: '' });
  expect(r.code).toBe(0);
  expect(r.stdout).toMatch(/Extension: connected/);
});

test('a refused run (429 daily_limit) exits 1 and prints the reply on stdout (AR-15)', async () => {
  routes['POST /api/run'] = json(429, { error: 'daily_limit', used: 5, limit: 5 });
  const r = await cli(['run', 'accept-invites']);
  expect(r.code).toBe(1);
  expect(JSON.parse(r.stdout.slice(r.stdout.indexOf('{')))).toEqual({ error: 'daily_limit', used: 5, limit: 5 });
});

test('an older extension\'s refusal shape (200, status error) still exits 1', async () => {
  routes['POST /api/run'] = json(200, { type: 'playbookStatus', status: 'error', data: { error: 'daily_limit', used: 5, limit: 5 } });
  const r = await cli(['run', 'accept-invites']);
  expect(r.code).toBe(1);
  expect(r.stdout).toMatch(/daily_limit/);
});

describe('fusenlink errors (ER-02)', () => {
  const page = (entries, lastSeq) => ({ bootId: 'b1', lastSeq, entries });

  test('prints recent errors, newest last', async () => {
    routes['GET /api/errors'] = json(200, page([
      { _seq: 1, at: Date.now(), source: 'content', level: 'error', message: 'typeText: "messageInput" not found', count: 3, context: { action: 'run', playbookId: 'send-message' } }
    ], 1));
    const r = await cli(['errors']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/content\s+error\s+typeText: "messageInput" not found \(x3\)\s+run send-message/);
  });

  test('says so when there are none', async () => {
    routes['GET /api/errors'] = json(200, page([], 0));
    expect((await cli(['errors'])).stdout).toMatch(/No errors/);
  });

  test('--follow prints errors that arrive later', async () => {
    let calls = 0;
    routes['GET /api/errors'] = (req, res) => {
      calls++;
      const later = calls > 1 ? [{ _seq: 2, at: Date.now(), source: 'background', level: 'warn', message: 'arrived later', context: {} }] : [];
      json(200, page(later, later.length ? 2 : 0))(req, res);
    };
    const child = require('child_process').spawn(process.execPath, [CLI, 'errors', '--follow'], {
      env: { PATH: process.env.PATH, HOME: os.tmpdir(), FUSENLINK_URL: `http://127.0.0.1:${port}`, FUSENLINK_TOKEN: 't' }
    });
    let out = '';
    child.stdout.on('data', d => (out += d));
    const end = Date.now() + 8000;
    while (!/arrived later/.test(out) && Date.now() < end) await new Promise(r => setTimeout(r, 100));
    child.kill();
    expect(out).toMatch(/arrived later/);
  });
});

describe('health reports the running build (SU-04)', () => {
  const repoHash = JSON.parse(require('fs').readFileSync(path.resolve(__dirname, '../dist/build-info.json'), 'utf8')).hash;

  test('matching build: prints it, no warning', async () => {
    routes['GET /api/health'] = json(200, { status: 'ok', extensionConnected: true });
    routes['GET /api/diag'] = json(200, { extension: { connected: true, buildInfo: { hash: repoHash } } });
    const r = await cli(['health']);
    expect(r.stdout).toContain(`Extension build: ${repoHash}`);
    expect(r.stdout).not.toMatch(/older build|differs/);
  });

  test('shows the connected extension ID and whether it is pinned', async () => {
    const id = 'abcdefghijklmnopabcdefghijklmnop';
    routes['GET /api/health'] = json(200, { status: 'ok', extensionConnected: true });
    routes['GET /api/diag'] = json(200, { extension: { connected: true }, sidecar: { lastExtensionId: id, pinnedExtensionId: id } });
    expect((await cli(['health'])).stdout).toContain(`Extension ID: ${id} (pinned)`);
    routes['GET /api/diag'] = json(200, { extension: { connected: true }, sidecar: { lastExtensionId: id, pinnedExtensionId: null } });
    expect((await cli(['health'])).stdout).toContain(`not pinned: set FUSENLINK_EXTENSION_ID=${id}`);
  });

  test('different build: warns to upgrade', async () => {
    routes['GET /api/health'] = json(200, { status: 'ok', extensionConnected: true });
    routes['GET /api/diag'] = json(200, { extension: { connected: true, buildInfo: { hash: '000000000000' } } });
    const r = await cli(['health']);
    expect(r.stdout).toMatch(/differs from this repo's build .*fusenlink upgrade/);
  });
});

describe('health explains a missing connection (ER-03)', () => {
  const now = Date.now();
  const base = { startedAt: now - 600000, everConnected: false, lastConnectAt: null, lastDisconnectAt: null, lastDisconnectReason: null, upgradeAttempts: 0, upgradesSinceDisconnect: 0, rejections: [] };
  const setup = (sidecarView, ext = { connected: false, attempts: [] }) => {
    routes['GET /api/health'] = json(200, { status: 'ok', extensionConnected: false });
    routes['GET /api/diag'] = json(200, { now, extension: ext, sidecar: { ...base, ...sidecarView } });
  };

  test('never connected and no attempts: the extension is not dialing', async () => {
    setup({});
    expect((await cli(['health'])).stdout).toMatch(/has not tried to connect since the sidecar started 10m ago.*open the FusenLink popup/s);
  });

  test('a pinned ID that no longer matches: says which ID to pin now', async () => {
    setup({ pinnedExtensionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', rejections: [{ at: now - 5000, origin: 'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', reason: 'origin, host or extension id not allowed' }] });
    expect((await cli(['health'])).stdout).toMatch(/ID changed \(pinned a{32}, now b{32}.*FUSENLINK_EXTENSION_ID=b{32} in \/etc\/systemd/s);
  });

  test('connected but no disconnect recorded yet: no made-up time', async () => {
    setup({ everConnected: true, lastConnectAt: now - 1000 });
    const out = (await cli(['health'])).stdout;
    expect(out).toMatch(/no disconnect recorded yet/);
    expect(out).not.toMatch(/\d{4,}h ago/);
  });

  test('attempts rejected: says why', async () => {
    setup({ upgradeAttempts: 3, upgradesSinceDisconnect: 3, rejections: [{ at: now - 5000, origin: 'chrome-extension://abc', reason: 'another extension instance (Chrome profile) is connected' }] });
    expect((await cli(['health'])).stdout).toMatch(/rejected.*another extension instance/);
  });

  test('connected then dropped with no attempts since', async () => {
    setup({ everConnected: true, lastConnectAt: now - 300000, lastDisconnectAt: now - 240000, lastDisconnectReason: 'Extension disconnected', upgradesSinceDisconnect: 0 },
      { connected: false, attempts: [{ at: now - 240000, outcome: 'closed' }, { at: now - 60000, outcome: 'skipped-open', count: 4 }] });
    const out = (await cli(['health'])).stdout;
    expect(out).toMatch(/disconnected 4m ago \(Extension disconnected\); 0 connection attempts since/);
    expect(out).toMatch(/skipped-open x4/);
  });
});

describe('fusenlink upgrade (SU-01)', () => {
  const fs = require('fs');
  const repoHash = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../dist/build-info.json'), 'utf8')).hash;
  let deployDir;
  beforeEach(() => { deployDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-')), 'fusenlink'); });
  const env = () => ({ FUSENLINK_DEPLOY_DIR: deployDir });

  test('refuses while a playbook is running', async () => {
    routes['GET /api/active-runs'] = json(200, { runs: { 42: { playbookId: 'accept-invites', startedAt: Date.now() } } });
    const r = await cli(['upgrade', '--no-build'], env());
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/accept-invites is running.*--force/);
    expect(fs.existsSync(deployDir)).toBe(false);
  });

  test('deploys, reloads, and waits for the extension to report the new build', async () => {
    let reloaded = false;
    routes['GET /api/active-runs'] = json(200, { runs: {} });
    routes['POST /api/system/reload'] = (req, res) => { reloaded = true; json(200, { success: true })(req, res); };
    routes['GET /api/diag'] = (req, res) => json(200, { extension: reloaded
      ? { connected: true, buildInfo: { hash: repoHash }, helloAt: Date.now() }
      : { connected: true, buildInfo: { hash: 'oldbuild0000' }, helloAt: Date.now() - 60000 } })(req, res);
    const r = await cli(['upgrade', '--no-build'], env());
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`Upgraded oldbuild0000 → ${repoHash}`));
    expect(fs.existsSync(path.join(deployDir, 'dist', 'background.bundle.js'))).toBe(true);
    expect(reloaded).toBe(true);
  });

  test('an older extension without getActiveRuns: falls back to the status check', async () => {
    routes['GET /api/active-runs'] = json(400, { error: 'Unknown action: getActiveRuns' });
    routes['GET /api/status'] = json(200, { type: 'playbookStatus', status: 'running', playbookId: 'accept-invites' });
    const r = await cli(['upgrade', '--no-build'], env());
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/running.*--force/);
  });

  test('an older extension that is idle (or unreachable in the tab) is upgraded', async () => {
    let reloaded = false;
    routes['GET /api/active-runs'] = json(400, { error: 'Unknown action: getActiveRuns' });
    routes['GET /api/status'] = json(500, { error: 'Could not establish connection. Receiving end does not exist.' });
    routes['POST /api/system/reload'] = (req, res) => { reloaded = true; json(200, { success: true })(req, res); };
    routes['GET /api/diag'] = (req, res) => json(200, { extension: reloaded
      ? { connected: true, buildInfo: { hash: repoHash }, helloAt: Date.now() }
      : { connected: true, buildInfo: null } })(req, res);
    const r = await cli(['upgrade', '--no-build'], env());
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`Upgraded unknown → ${repoHash}`));
  });

  test('a stale hello from before the reload is not taken as success', async () => {
    routes['GET /api/active-runs'] = json(200, { runs: {} });
    routes['POST /api/system/reload'] = json(200, { success: true });
    // Same hash, but the hello predates the reload: the old connection.
    routes['GET /api/diag'] = json(200, { extension: { connected: true, buildInfo: { hash: 'oldbuild0000' }, helloAt: Date.now() - 60000 } });
    const r = await cli(['upgrade', '--no-build', '--wait', '2'], env());
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/did not reconnect with build/);
  });
});

describe('usage errors exit non-zero (AR-29)', () => {
  test.each([
    [['schedule', 'sett', 'accept-invites', '60']],
    [['seq', 'bogus']]
  ])('%j', async (args) => {
    const r = await cli(args);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/Usage/);
  });

  test('seq delete without an id sends nothing', async () => {
    let called = false;
    routes['POST /api/sequence/delete'] = (req, res) => { called = true; json(200, {})(req, res); };
    const r = await cli(['seq', 'delete']);
    expect(r.code).toBe(2);
    expect(called).toBe(false);
  });
});

describe('--follow survives a sidecar restart (AR-30)', () => {
  test('errors --follow keeps going through failed polls', async () => {
    let calls = 0;
    routes['GET /api/errors'] = (req, res) => {
      calls++;
      if (calls === 1) return json(200, { bootId: 'b1', lastSeq: 0, entries: [] })(req, res);
      if (calls <= 3) return json(503, { error: 'Extension not connected' })(req, res);
      json(200, { bootId: 'b1', lastSeq: 1, entries: [{ _seq: 1, at: Date.now(), source: 'content', level: 'error', message: 'after the restart', context: {} }] })(req, res);
    };
    const child = require('child_process').spawn(process.execPath, [CLI, 'errors', '--follow'], {
      env: { PATH: process.env.PATH, HOME: os.tmpdir(), FUSENLINK_URL: `http://127.0.0.1:${port}`, FUSENLINK_TOKEN: 't' }
    });
    let out = '';
    child.stdout.on('data', d => (out += d));
    const exited = new Promise(r => child.once('exit', r));
    const end = Date.now() + 25000; // four 1 s polls, each a node start; slow under a loaded host
    while (!/after the restart/.test(out) && child.exitCode === null && Date.now() < end) await new Promise(r => setTimeout(r, 100));
    child.kill();
    await exited;
    expect(out).toMatch(/after the restart/);
  }, 40000);

  test('gives up when the sidecar stays unreachable past the grace period', async () => {
    let calls = 0;
    routes['GET /api/errors'] = (req, res) => (++calls === 1
      ? json(200, { bootId: 'b1', lastSeq: 0, entries: [] })(req, res)
      : json(503, { error: 'down' })(req, res));
    const r = await cli(['errors', '--follow'], { FUSENLINK_FOLLOW_GRACE_MS: '1500' });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/down/);
  });
});

test('schedule set --at posts a daily schedule; a bad time is a usage error', async () => {
  let body;
  routes['POST /api/schedule'] = (req, res) => { let d = ''; req.on('data', c => (d += c)); req.on('end', () => { body = JSON.parse(d); json(200, { success: true })(req, res); }); };
  const r = await cli(['schedule', 'set', 'accept-invites', '--at', '08:00']);
  expect(r.code).toBe(0);
  expect(body).toEqual({ playbookId: 'accept-invites', config: { enabled: true, at: '08:00' } });
  expect((await cli(['schedule', 'set', 'accept-invites', '--at', '8am'])).code).toBe(2);
});

describe('fusenlink unread', () => {
  const data = { items: {
    'Ann Lee': { name: 'Ann Lee', time: '10:21 AM', updatedAt: '2026-10-20T15:00:00Z', messages: [
      { sender: 'Chris Klaus', text: 'Want to meet?' },
      { sender: 'Ann Lee', text: 'Hi Chris, are you free next week?' },
      { sender: null, text: 'I could do Tuesday or Wednesday.' }
    ] }
  } };

  test('shows the latest messages from each person (senders filled down)', async () => {
    routes['GET /api/data/unread'] = json(200, data);
    const r = await cli(['unread']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/Ann Lee .*10:21 AM/);
    expect(r.stdout).toMatch(/Ann Lee: Hi Chris, are you free next week\?/);
    expect(r.stdout).toMatch(/Ann Lee: I could do Tuesday or Wednesday\./);
    expect(r.stdout).not.toMatch(/Want to meet\?/);
    expect((await cli(['unread', '--all'])).stdout).toMatch(/Chris Klaus: Want to meet\?/);
  });

  test('says how to pull when there is nothing yet', async () => {
    routes['GET /api/data/unread'] = json(200, {});
    expect((await cli(['unread'])).stdout).toMatch(/fusenlink run pull-unread/);
  });
});

test('errors shows a run\'s screenshot path', async () => {
  routes['GET /api/errors'] = json(200, { bootId: 'b', lastSeq: 1, entries: [{ _seq: 1, at: Date.now(), source: 'content', level: 'error', message: 'boom', context: { runId: 'r' }, screenshot: '/root/.fusenlink/screenshots/linkedin-fail-r.png' }] });
  expect((await cli(['errors'])).stdout).toMatch(/screenshot: \/root\/\.fusenlink\/screenshots\/linkedin-fail-r\.png/);
});
