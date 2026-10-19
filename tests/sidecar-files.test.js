/**
 * @jest-environment node
 */

/**
 * FL-44: credential files are always private (0600, atomic replace), and
 * CORS only answers exact localhost origins.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { writePrivateFile, createSidecar } = require('../sidecar/server.js');

const mode = (p) => fs.statSync(p).mode & 0o777;

test('an existing world-readable file becomes 0600 when rewritten', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'priv-'));
  const file = path.join(dir, '.fusenlink', 'session.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"old":true}', { mode: 0o644 });
  fs.chmodSync(file, 0o644);

  writePrivateFile(file, '{"cookie":"x"}');

  expect(mode(file)).toBe(0o600);
  expect(mode(path.dirname(file))).toBe(0o700);
  expect(fs.readFileSync(file, 'utf8')).toBe('{"cookie":"x"}');
  expect(fs.readdirSync(path.dirname(file))).toEqual(['session.json']); // no temp file left
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a new file is created 0600', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'priv-'));
  const file = path.join(dir, 'token');
  writePrivateFile(file, 'abc');
  expect(mode(file)).toBe(0o600);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('CORS', () => {
  let sidecar;
  let port;
  beforeAll(async () => {
    sidecar = createSidecar({ port: 0, token: 'a'.repeat(32), homeDir: os.tmpdir() });
    port = await sidecar.listen();
  });
  afterAll(() => sidecar.close());

  const acao = (origin) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { Host: `localhost:${port}`, Origin: origin } }, (res) => {
      res.resume();
      resolve(res.headers['access-control-allow-origin']);
    }).on('error', reject);
  });

  test.each([
    ['http://localhost.evil.com', undefined],
    ['http://127.0.0.1.evil.com', undefined],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['http://127.0.0.1', 'http://127.0.0.1']
  ])('%s -> %s', async (origin, expected) => {
    expect(await acao(origin)).toBe(expected);
  });
});
