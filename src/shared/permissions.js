/**
 * Optional host permission for a self-hosted AI gateway.
 *
 * MV3: the service worker can only fetch origins it holds host permission
 * for — without it the request is CORS-gated and fails with an opaque
 * "Failed to fetch" (local servers like Ollama send no CORS headers). The
 * manifest ships with linkedin.com only, so the gateway's host is requested
 * when the user saves or tests an AI config (a user gesture). Hosted cloud
 * APIs get it too: without it the fetch depends on each vendor sending CORS
 * headers, which Anthropic does only on an opt-in header (AR-25).
 *
 * Shared by the options page and cdp-shell's permission e2e test, so the
 * test exercises the shipped code.
 */

import { hostPermissionPattern } from './urls.js';

/**
 * Request the host permission for `baseUrl` if needed, then call `next`.
 * Never blocks: unparsable URLs, an existing grant, a denial
 * or a missing permissions API all just continue.
 * @param {string} baseUrl
 * @param {Function} next
 */
export function requestHostPermission(baseUrl, next) {
  // Just the gateway's host (any port) — not every site on that scheme.
  const originPattern = hostPermissionPattern(baseUrl);
  if (!originPattern || !chrome.permissions || !chrome.permissions.request) {
    next();
    return;
  }
  chrome.permissions.contains({ origins: [originPattern] }, (has) => {
    if (chrome.runtime.lastError || has) {
      next();
      return;
    }
    chrome.permissions.request({ origins: [originPattern] }, () => {
      // Ignore lastError / denial — save anyway so config persists.
      next();
    });
  });
}
