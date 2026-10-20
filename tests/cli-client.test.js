/**
 * @jest-environment node
 */

/**
 * SU-01 (live finding): `fusenlink upgrade` builds with a blocking call
 * between two requests. Node 22 pools HTTP connections by default; while the
 * event loop was blocked the sidecar closed the idle connection, and the
 * next request reused it — "socket hang up". The CLI client must not reuse
 * connections.
 */
const { spawn } = require('child_process');

// The server counts TCP connections. (The reuse race itself — a pooled
// connection the server closed while this process was blocked — didn't
// reproduce reliably inside jest; it did every time from a plain node
// script against the sidecar. What the fix guarantees is no reuse.)
const SERVER = `
  const http = require('http');
  let conns = 0;
  const s = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ conns })); });
  s.on('connection', () => conns++);
  s.keepAliveTimeout = 5000; // as the sidecar's
  s.listen(0, '127.0.0.1', () => console.log(s.address().port));
`;
let child;
beforeAll(async () => {
  child = spawn(process.execPath, ['-e', SERVER], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise(r => child.stdout.once('data', d => r(String(d).trim())));
  process.env.FUSENLINK_URL = `http://127.0.0.1:${port}`;
  process.env.FUSENLINK_TOKEN = 't';
});
afterAll(() => child.kill());

test('every request uses a new connection (none can be a stale pooled one)', async () => {
  const client = require('../cli/lib/client.js');
  expect((await client.get('/api/health')).conns).toBe(1);
  expect((await client.get('/api/health')).conns).toBe(2);
});
