#!/usr/bin/env node
/**
 * Extension auto-reload during development.
 *
 * Watches dist/ for changes and sends a chrome.runtime.reload() message
 * through the sidecar to reload the extension. The sidecar must be running.
 *
 * Usage:
 *   npm run dev &
 *   node dev-reload.js
 *
 * Then in Chrome:
 *   1. Open chrome://extensions/
 *   2. Load FusenLink unpacked
 *   3. Start the sidecar: cd sidecar && npm start
 *   4. Run: node dev-reload.js
 *   5. Edit src/ — extension auto-reloads when webpack finishes
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const DIST_DIR = path.join(__dirname, 'dist');
const SIDECAR_URL = 'http://localhost:9333/api';
const SIDECAR_TOKEN = process.env.FUSENLINK_TOKEN || 'dev-token';
const POLL_INTERVAL = 1000; // Check dist/ every 1s for changes

let lastBuildTime = 0;
let reloadScheduled = false;

function getDistMtime() {
  try {
    const stats = fs.statSync(DIST_DIR);
    return stats.mtimeMs;
  } catch {
    return 0;
  }
}

async function reloadExtension() {
  console.log(`[${new Date().toISOString()}] Sending reload signal...`);
  
  return new Promise((resolve) => {
    const postData = JSON.stringify({
      action: 'systemReload',
      reason: 'dev-rebuild'
    });

    const options = {
      hostname: 'localhost',
      port: 9333,
      path: '/api',
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${SIDECAR_TOKEN}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      }
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode === 200) {
          console.log(`✓ Extension reloaded`);
        } else {
          console.log(`⚠ Reload response: ${res.statusCode} ${data.slice(0, 100)}`);
        }
        resolve();
      });
    });

    req.on('error', (e) => {
      console.error(`✗ Sidecar error: ${e.message}`);
      console.error(`  (Is the sidecar running? Start it: cd sidecar && npm start)`);
      resolve();
    });

    req.write(postData);
    req.end();
  });
}

function watch() {
  const timer = setInterval(async () => {
    const currentMtime = getDistMtime();
    
    if (currentMtime > lastBuildTime) {
      lastBuildTime = currentMtime;
      
      // Debounce: wait 500ms to ensure webpack has finished writing all files
      if (!reloadScheduled) {
        reloadScheduled = true;
        setTimeout(async () => {
          await reloadExtension();
          reloadScheduled = false;
        }, 500);
      }
    }
  }, POLL_INTERVAL);

  console.log('Watching dist/ for changes...');
  console.log(`Sidecar endpoint: ${SIDECAR_URL}`);
  console.log('Ctrl+C to stop\n');
  
  process.on('SIGINT', () => {
    clearInterval(timer);
    console.log('\nStopped watching');
    process.exit(0);
  });
}

watch();
