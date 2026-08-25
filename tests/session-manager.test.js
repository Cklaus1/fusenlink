/**
 * Tests for session-manager: capture/get/clear/setStatus, the auto-save cookie
 * listener, and the sessionAutoSave setting gate.
 */

import {
  captureSession,
  getSession,
  clearSession,
  setSessionStatus,
  initSessionManager
} from '../src/background/session-manager.js';
import { STORAGE_KEYS, DEFAULT_SETTINGS } from '../src/shared/constants.js';

let _localStore;
let _cookie;            // current li_at cookie value (null = logged out)
let _onChangedCb;       // registered cookies.onChanged listener

function installMocks() {
  _localStore = new Map();
  _cookie = null;
  _onChangedCb = null;

  chrome.storage.local.get.mockImplementation((keys, callback) => {
    const out = {};
    if (typeof keys === 'string') {
      if (_localStore.has(keys)) out[keys] = _localStore.get(keys);
    } else if (Array.isArray(keys)) {
      for (const k of keys) if (_localStore.has(k)) out[k] = _localStore.get(k);
    } else if (keys && typeof keys === 'object') {
      for (const [k, dflt] of Object.entries(keys)) {
        out[k] = _localStore.has(k) ? _localStore.get(k) : dflt;
      }
    }
    Promise.resolve().then(() => callback(out));
  });

  chrome.storage.local.set.mockImplementation((items, callback) => {
    for (const [k, v] of Object.entries(items)) _localStore.set(k, v);
    Promise.resolve().then(() => callback && callback());
  });

  chrome.storage.local.remove.mockImplementation((keys, callback) => {
    const arr = Array.isArray(keys) ? keys : [keys];
    for (const k of arr) _localStore.delete(k);
    Promise.resolve().then(() => callback && callback());
  });

  // chrome.cookies mock
  chrome.cookies = {
    get: jest.fn((details, callback) => {
      if (_cookie) callback({ name: 'li_at', value: _cookie, domain: '.www.linkedin.com' });
      else callback(null);
    }),
    onChanged: {
      addListener: jest.fn((cb) => { _onChangedCb = cb; })
    }
  };
  // jest-chrome's lastError is a getter; ensure it's falsy
  Object.defineProperty(chrome.runtime, 'lastError', { value: undefined, configurable: true });
}

function setSetting(key, value) {
  const prev = _localStore.get(STORAGE_KEYS.SETTINGS) || {};
  _localStore.set(STORAGE_KEYS.SETTINGS, { ...prev, [key]: value });
}

beforeEach(() => {
  installMocks();
});

describe('captureSession', () => {
  test('no-op when not logged in', async () => {
    _cookie = null;
    const result = await captureSession();
    expect(result).toEqual({ loggedIn: false });
    expect(_localStore.has(STORAGE_KEYS.SESSION)).toBe(false);
  });

  test('writes an active record when logged in', async () => {
    _cookie = 'AQED-token-abc';
    const result = await captureSession();
    expect(result.loggedIn).toBe(true);
    expect(result.status).toBe('active');
    expect(result.refreshed).toBe(true); // no prior record

    const stored = _localStore.get(STORAGE_KEYS.SESSION);
    expect(stored.cookie).toBe('AQED-token-abc');
    expect(stored.status).toBe('active');
    expect(typeof stored.capturedAt).toBe('number');
  });

  test('a new cookie value resets an expired record to active', async () => {
    _localStore.set(STORAGE_KEYS.SESSION, { cookie: 'old', capturedAt: 1, status: 'expired' });
    _cookie = 'new-token';
    const result = await captureSession();
    expect(result.status).toBe('active');
    expect(result.refreshed).toBe(true);
    expect(_localStore.get(STORAGE_KEYS.SESSION).cookie).toBe('new-token');
  });

  test('same cookie while already active is not flagged as refreshed', async () => {
    _localStore.set(STORAGE_KEYS.SESSION, { cookie: 'same', capturedAt: 1, status: 'active' });
    _cookie = 'same';
    const result = await captureSession();
    expect(result.refreshed).toBe(false);
    expect(result.status).toBe('active');
  });
});

describe('getSession / clearSession', () => {
  test('getSession returns null when nothing stored', async () => {
    expect(await getSession()).toBeNull();
  });

  test('clearSession removes the record', async () => {
    _localStore.set(STORAGE_KEYS.SESSION, { cookie: 'x', capturedAt: 1, status: 'active' });
    const r = await clearSession();
    expect(r.success).toBe(true);
    expect(_localStore.has(STORAGE_KEYS.SESSION)).toBe(false);
  });
});

describe('setSessionStatus', () => {
  test('marks an existing record expired', async () => {
    _localStore.set(STORAGE_KEYS.SESSION, { cookie: 'x', capturedAt: 1, status: 'active' });
    const r = await setSessionStatus('expired');
    expect(r).toEqual({ success: true, status: 'expired' });
    expect(_localStore.get(STORAGE_KEYS.SESSION).status).toBe('expired');
  });

  test('no-op with no record', async () => {
    const r = await setSessionStatus('expired');
    expect(r.success).toBe(false);
  });

  test('rejects an invalid status', async () => {
    _localStore.set(STORAGE_KEYS.SESSION, { cookie: 'x', capturedAt: 1, status: 'active' });
    const r = await setSessionStatus('bogus');
    expect(r.success).toBe(false);
    expect(_localStore.get(STORAGE_KEYS.SESSION).status).toBe('active');
  });
});

describe('initSessionManager cookie listener', () => {
  test('auto-captures on li_at change when sessionAutoSave is on (default)', async () => {
    initSessionManager();
    expect(typeof _onChangedCb).toBe('function');

    _cookie = 'listener-token';
    await _onChangedCb({ removed: false, cookie: { name: 'li_at', domain: '.www.linkedin.com' } });
    // allow the async chain to settle
    await new Promise((r) => setTimeout(r, 0));

    expect(DEFAULT_SETTINGS.sessionAutoSave).toBe(true);
    expect(_localStore.get(STORAGE_KEYS.SESSION)?.cookie).toBe('listener-token');
  });

  test('does not capture when sessionAutoSave is off', async () => {
    setSetting('sessionAutoSave', false);
    initSessionManager();

    _cookie = 'should-not-save';
    await _onChangedCb({ removed: false, cookie: { name: 'li_at', domain: '.www.linkedin.com' } });
    await new Promise((r) => setTimeout(r, 0));

    expect(_localStore.has(STORAGE_KEYS.SESSION)).toBe(false);
  });

  test('ignores non-li_at cookies and removals', async () => {
    initSessionManager();

    _cookie = 'irrelevant';
    await _onChangedCb({ removed: false, cookie: { name: 'JSESSIONID', domain: '.www.linkedin.com' } });
    await _onChangedCb({ removed: true, cookie: { name: 'li_at', domain: '.www.linkedin.com' } });
    await new Promise((r) => setTimeout(r, 0));

    expect(_localStore.has(STORAGE_KEYS.SESSION)).toBe(false);
  });

  test('ignores li_at from non-linkedin domains', async () => {
    initSessionManager();
    _cookie = 'evil';
    await _onChangedCb({ removed: false, cookie: { name: 'li_at', domain: '.evil.com' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(_localStore.has(STORAGE_KEYS.SESSION)).toBe(false);
  });
});
