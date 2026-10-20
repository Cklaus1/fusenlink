/**
 * DevTools port for the Chromium launch-chrome.js starts (AR-32). Under WSL
 * mirrored networking the port space is shared with Windows, where Chrome
 * may already listen on 9222 (the cdp-shell docs suggest it); Chromium then
 * starts without DevTools and says nothing. FUSENLINK_CDP_PORT overrides
 * the default, and a taken port is reported before the launch.
 */

const net = require('net');

const DEFAULT_CDP_PORT = 9222;

/** @returns {number} */
function cdpPort(env = process.env) {
  const n = Number(env.FUSENLINK_CDP_PORT);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : DEFAULT_CDP_PORT;
}

/** Resolves true when nothing listens on 127.0.0.1:port. */
function isPortFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer()
      .once('error', () => resolve(false))
      .listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

module.exports = { cdpPort, isPortFree, DEFAULT_CDP_PORT };
