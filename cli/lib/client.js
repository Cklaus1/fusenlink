/**
 * HTTP client for communicating with the FusenLink sidecar.
 */

const http = require('http');

const BASE_URL = process.env.FUSENLINK_URL || 'http://localhost:9333';
const tokenFromFile = (() => {
  try {
    const f = require('path').join(require('os').homedir(), '.fusenlink', 'sidecar.token');
    return require('fs').readFileSync(f, 'utf8').trim();
  } catch { return null; }
})();
const AUTH_TOKEN = process.env.FUSENLINK_TOKEN || tokenFromFile || '';

// Default per-request timeout; FUSENLINK_TIMEOUT_MS overrides, 0 disables.
const DEFAULT_TIMEOUT_MS = process.env.FUSENLINK_TIMEOUT_MS !== undefined
  ? Number(process.env.FUSENLINK_TIMEOUT_MS)
  : 60000;

/**
 * Make an HTTP request to the sidecar. Rejects on HTTP >= 400, on a JSON body
 * with an `error` field, and on timeout, so commands exit non-zero.
 * @param {string} method - GET or POST
 * @param {string} path - API path (e.g., '/api/run')
 * @param {Object} [body] - Request body for POST
 * @param {Object} [opts]
 * @param {number} [opts.timeoutMs] - 0 for no timeout (long playbook runs)
 * @returns {Promise<Object>}
 */
function request(method, path, body, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    // /api/health is the one unauthenticated route.
    if (!AUTH_TOKEN && path !== '/api/health') {
      reject(new Error('No sidecar auth token found. Start the sidecar (cd sidecar && npm start) or set FUSENLINK_TOKEN.'));
      return;
    }
    const url = new URL(path, BASE_URL);
    const headers = { 'Content-Type': 'application/json' };
    if (AUTH_TOKEN) headers['Authorization'] = `Bearer ${AUTH_TOKEN}`;

    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers,
      // A fresh connection per request. Node pools connections by default,
      // and after the event loop was blocked (upgrade's synchronous build)
      // a pooled one the sidecar had closed was reused: "socket hang up".
      agent: false
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let parsed;
        try {
          parsed = JSON.parse(data);
        } catch {
          parsed = { raw: data };
        }
        const failed = res.statusCode >= 400 || (parsed && typeof parsed === 'object' && parsed.error);
        if (failed) {
          const err = new Error(parsed?.error || `HTTP ${res.statusCode}`);
          err.status = res.statusCode;
          err.body = parsed;
          reject(err);
        } else {
          resolve(parsed);
        }
      });
    });

    if (timeoutMs > 0) {
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`Request to ${path} timed out after ${timeoutMs} ms`));
      });
    }

    req.on('error', (err) => {
      if (err.code === 'ECONNREFUSED') {
        reject(new Error('Sidecar not running. Start it with: cd sidecar && npm start'));
      } else {
        reject(err);
      }
    });

    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

exports.get = (path, opts) => request('GET', path, undefined, opts);
exports.post = (path, body, opts) => request('POST', path, body, opts);
