#!/usr/bin/env node
/**
 * Extension auto-reload during development.
 *
 * Watches the built bundles in dist/ and, when webpack rewrites any of them,
 * asks the extension to chrome.runtime.reload() through the sidecar
 * (POST /api/system/reload). The sidecar must be running and the extension
 * connected.
 *
 * Usage:
 *   npm run dev &          # webpack --watch
 *   node dev-reload.js     # or: npm run dev:reload
 *
 * Auth uses the same token as the CLI (FUSENLINK_TOKEN or
 * ~/.fusenlink/sidecar.token), via cli/lib/client.js.
 */

const fs = require('fs');
const path = require('path');

const DIST_DIR = path.join(__dirname, 'dist');
const POLL_INTERVAL_MS = 1000;
const SETTLE_MS = 500; // let webpack finish writing every bundle

/**
 * Newest modification time of the *.bundle.js files in `dir`. Webpack
 * rewrites bundles in place, which doesn't change the directory's own mtime,
 * so the files themselves must be checked.
 * @param {string} dir
 * @returns {number} ms since epoch, 0 if none
 */
function latestBundleMtime(dir) {
  try {
    return fs.readdirSync(dir)
      .filter(f => f.endsWith('.bundle.js'))
      .reduce((max, f) => Math.max(max, fs.statSync(path.join(dir, f)).mtimeMs), 0);
  } catch {
    return 0;
  }
}

async function reloadExtension(client) {
  try {
    await client.post('/api/system/reload', { reason: 'dev-rebuild' });
    console.log(`[${new Date().toISOString()}] ✓ Extension reloaded`);
  } catch (err) {
    console.error(`[${new Date().toISOString()}] ✗ Reload failed: ${err.message}`);
  }
}

function watch() {
  const client = require('./cli/lib/client');
  let lastSeen = latestBundleMtime(DIST_DIR);
  let pending = null;

  const timer = setInterval(() => {
    const current = latestBundleMtime(DIST_DIR);
    if (current <= lastSeen) return;
    lastSeen = current;
    clearTimeout(pending);
    pending = setTimeout(() => reloadExtension(client), SETTLE_MS);
  }, POLL_INTERVAL_MS);

  console.log(`Watching ${DIST_DIR}/*.bundle.js — Ctrl+C to stop`);
  process.on('SIGINT', () => {
    clearInterval(timer);
    clearTimeout(pending);
    process.exit(0);
  });
}

module.exports = { latestBundleMtime };

if (require.main === module) {
  watch();
}
