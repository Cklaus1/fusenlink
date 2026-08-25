/**
 * SessionManager — captures the LinkedIn session (li_at cookie) so headless /
 * unattended runs can authenticate without a human-logged-in Chrome.
 *
 * Why this lives in the background: `li_at` is an httpOnly cookie, so a content
 * script cannot read it. The background service worker can, via chrome.cookies.
 *
 * Storage model (chrome.storage.local[STORAGE_KEYS.SESSION]):
 *   { cookie: "<li_at value>", capturedAt: <epoch ms>, status: "active" | "expired" }
 *
 * SECURITY: only the li_at cookie is ever stored — never a password. The record
 * is a bearer credential. Per the user's explicit choice (single-user own
 * workstation) it is stored in plaintext, not encrypted. The sidecar mirrors it
 * to ~/.fusenlink/session.json (mode 0600) for the headless launcher.
 */

import { STORAGE_KEYS } from '../shared/constants.js';
import { getSettings } from './playbook-store.js';

const LINKEDIN_COOKIE_URL = 'https://www.linkedin.com';
const LI_AT = 'li_at';

/**
 * Read the current li_at cookie value from the browser, if any.
 * @returns {Promise<string|null>}
 */
function readLiAtCookie() {
  return new Promise((resolve) => {
    try {
      chrome.cookies.get({ url: LINKEDIN_COOKIE_URL, name: LI_AT }, (cookie) => {
        if (chrome.runtime.lastError || !cookie || !cookie.value) {
          resolve(null);
          return;
        }
        resolve(cookie.value);
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * Get the stored session record (or null if none).
 * @returns {Promise<{cookie:string, capturedAt:number, status:string}|null>}
 */
export function getSession() {
  return new Promise((resolve) => {
    chrome.storage.local.get(STORAGE_KEYS.SESSION, (result) => {
      resolve(result[STORAGE_KEYS.SESSION] || null);
    });
  });
}

/**
 * Persist a session record to storage.
 * @param {{cookie:string, capturedAt:number, status:string}|null} record
 * @returns {Promise<void>}
 */
function writeSession(record) {
  return new Promise((resolve) => {
    if (record === null) {
      chrome.storage.local.remove(STORAGE_KEYS.SESSION, () => resolve());
    } else {
      chrome.storage.local.set({ [STORAGE_KEYS.SESSION]: record }, () => resolve());
    }
  });
}

/**
 * Capture the current LinkedIn session from the live li_at cookie.
 * No-op (returns {loggedIn:false}) when the user isn't logged in.
 *
 * A cookie value that differs from what's stored always resets status to
 * "active" — a fresh login supersedes any prior expiry.
 * @returns {Promise<{loggedIn:boolean, status?:string, capturedAt?:number, refreshed?:boolean}>}
 */
export async function captureSession() {
  const value = await readLiAtCookie();
  if (!value) {
    return { loggedIn: false };
  }

  const prev = await getSession();
  // A new/different cookie means a fresh login → status active, even if the
  // prior record was marked expired by a failed headless run.
  const refreshed = !prev || prev.cookie !== value || prev.status === 'expired';
  const record = {
    cookie: value,
    capturedAt: Date.now(),
    status: 'active'
  };
  await writeSession(record);
  return { loggedIn: true, status: 'active', capturedAt: record.capturedAt, refreshed };
}

/**
 * Clear the stored session.
 * @returns {Promise<{success:boolean}>}
 */
export async function clearSession() {
  await writeSession(null);
  return { success: true };
}

/**
 * Mark the stored session with a status (typically 'expired', pushed from the
 * sidecar when a headless run's auth failed). No-op if there's no record.
 * @param {string} status - 'active' | 'expired'
 * @returns {Promise<{success:boolean, status?:string}>}
 */
export async function setSessionStatus(status) {
  const prev = await getSession();
  if (!prev) return { success: false };
  if (status !== 'active' && status !== 'expired') {
    return { success: false, error: 'invalid status' };
  }
  await writeSession({ ...prev, status });
  return { success: true, status };
}

/**
 * Initialize the session manager: watch for li_at cookie changes and
 * auto-capture on login when settings.sessionAutoSave is enabled.
 *
 * chrome.cookies.onChanged is browser-wide and fires without any LinkedIn tab
 * being focused, so this is the "auto-save silently" driver.
 */
export function initSessionManager() {
  if (!chrome.cookies || !chrome.cookies.onChanged) {
    // Permission missing or unavailable (e.g. some test stubs) — skip wiring.
    return;
  }

  chrome.cookies.onChanged.addListener(async (changeInfo) => {
    const { cookie, removed } = changeInfo || {};
    if (!cookie || cookie.name !== LI_AT) return;
    if (!/(^|\.)linkedin\.com$/i.test(cookie.domain || '')) return;

    // On login/refresh (cookie set, not removed), auto-capture if enabled.
    if (removed) return;

    const settings = await getSettings();
    if (!settings.sessionAutoSave) return;

    await captureSession();
  });
}
