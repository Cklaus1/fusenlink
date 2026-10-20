/**
 * @jest-environment node
 */

/**
 * AR-11: the sidecar started as a process (`node sidecar/server.js`, what
 * users and the smoke run) listens on loopback only, on both 127.0.0.1 and
 * ::1, writes its token after the bind, and leaves the token file alone when
 * the port is taken.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const SERVER = path.join(__dirname, '..', 'sidecar', 'server.js');
jest.setTimeout(20000);

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function start(port, home) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, HOME: home, FUSENLINK_PORT: String(port), FUSENLINK_TOKEN: '', FUSENLINK_HOST: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.out = '';
  child.stdout.on('data', d => (child.out += d));
  child.stderr.on('data', d => (child.out += d));
  child.exited = new Promise(r => child.once('exit', (code) => r(code)));
  return child;
}

async function waitForOutput(child, pattern, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pattern.test(child.out)) return;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${pattern}: ${child.out}`);
}

function canConnect(host, port) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(2000, () => { s.destroy(); resolve(false); });
  });
}

const externalIPv4 = Object.values(os.networkInterfaces()).flat()
  .find(a => a && !a.internal && a.family === 'IPv4')?.address;

let home;
let child;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'sidecar-proc-')); });
afterEach(async () => {
  if (child && child.exitCode === null) { child.kill(); await child.exited; }
  fs.rmSync(home, { recursive: true, force: true });
});

test('listens on 127.0.0.1 and ::1, not on other interfaces', async () => {
  const port = await freePort();
  child = start(port, home);
  await waitForOutput(child, /Waiting for extension/);
  // The addresses the process reports from server.address(). (Connecting to
  // this host's own external IP doesn't discriminate under WSL mirrored
  // networking, so the bind itself is what is asserted.)
  expect(child.out).toContain(`Listening on 127.0.0.1:${port}, [::1]:${port}`);
  expect(await canConnect('127.0.0.1', port)).toBe(true);
  expect(await canConnect('::1', port)).toBe(true);
  if (externalIPv4) expect(await canConnect(externalIPv4, port)).toBe(false);
});

test('writes the token file 0600 after binding, and leaves it alone when the port is taken', async () => {
  const port = await freePort();
  child = start(port, home);
  await waitForOutput(child, /Waiting for extension/);
  const tokenFile = path.join(home, '.fusenlink', 'sidecar.token');
  expect(fs.statSync(tokenFile).mode & 0o777).toBe(0o600);
  const token = fs.readFileSync(tokenFile, 'utf8');

  const second = start(port, home);
  expect(await second.exited).toBe(1);
  expect(second.out).toMatch(/already in use/);
  expect(fs.readFileSync(tokenFile, 'utf8')).toBe(token);
});
