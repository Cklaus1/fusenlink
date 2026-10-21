/**
 * ER-01: extension errors reach the sidecar — reporter, router intake, the
 * background's WS/offline path, and the storage failure that produced
 * "Daily limit reached (undefined/undefined)" (AR-24).
 */
import {
  reportError, setErrorSink, sanitizeContext, _resetErrorReporterForTests
} from '../src/shared/error-reporter.js';
import { acceptErrorReport, handleMessage } from '../src/background/message-router.js';
import { claimRun } from '../src/background/daily-limits.js';
import { storageSnapshot } from './helpers/storage-fake.js';

beforeEach(() => _resetErrorReporterForTests());

describe('reporter', () => {
  test('repeats within a minute are sent once, then summed when the minute ends (review F4)', () => {
    jest.useFakeTimers();
    const sent = [];
    // Real sinks serialise at once (sendMessage / WebSocket), so count later
    // changes to the object never reach the sidecar.
    setErrorSink({ source: 'background', send: e => sent.push(JSON.parse(JSON.stringify(e))) });
    reportError(new Error('boom'), { action: 'x' });
    reportError(new Error('boom'), { action: 'x' });
    reportError(new Error('boom'), { action: 'x' });
    reportError(new Error('boom'), { action: 'y' });
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ message: 'boom', count: 1, context: { action: 'x' } });
    jest.advanceTimersByTime(60_000);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toMatchObject({ message: 'boom', count: 2, repeated: true, context: { action: 'x' } });
    jest.useRealTimers();
  });

  test('context keeps only allowlisted keys and URL paths', () => {
    expect(sanitizeContext({
      action: 'run', playbookId: 'p', body: 'secret message text', cookie: 'li_at=abc',
      path: 'https://www.linkedin.com/in/jane-doe/?trk=x#y'
    })).toEqual({ action: 'run', playbookId: 'p', path: '/in/jane-doe/' });
  });
});

describe('router intake (MSG.REPORT_ERROR)', () => {
  const tab = (id) => ({ tab: { id }, url: 'https://www.linkedin.com/messaging/thread/123/?name=Jane' });

  test('a content report is rebuilt: source forced, extra fields dropped, page path added', () => {
    const e = acceptErrorReport(
      { source: 'background', level: 'error', message: 'x', context: { action: 'run', text: 'page text' }, evil: 1 },
      tab(1), 'content'
    );
    expect(e).toMatchObject({ source: 'content', message: 'x', context: { action: 'run', path: '/messaging/thread/123/' } });
    expect(e.evil).toBeUndefined();
    expect(e.context.text).toBeUndefined();
  });

  test('the path is the tab\'s page, not the sending frame\'s URL', () => {
    const e = acceptErrorReport({ message: 'x' }, { tab: { id: 11, url: 'https://www.linkedin.com/feed/' }, url: 'https://www.linkedin.com/in/ACoAAxyz' }, 'content');
    expect(e.context.path).toBe('/feed/');
  });

  test('a repeat summary keeps its flag (review F4)', () => {
    expect(acceptErrorReport({ message: 'x', count: 4, repeated: true }, tab(9), 'content')).toMatchObject({ count: 4, repeated: true });
  });

  test('oversized and rate-exceeding reports are rejected', () => {
    expect(acceptErrorReport({ message: 'x'.repeat(9000) }, tab(2), 'content')).toBeNull();
    const now = Date.now();
    for (let i = 0; i < 20; i++) expect(acceptErrorReport({ message: `m${i}` }, tab(3), 'content', now)).not.toBeNull();
    expect(acceptErrorReport({ message: 'm21' }, tab(3), 'content', now)).toBeNull();
    expect(acceptErrorReport({ message: 'later' }, tab(3), 'content', now + 61000)).not.toBeNull();
  });
});

describe('claimRun when storage fails (AR-24)', () => {
  test('rejects with the storage error, is reported by the router, and the next call works', async () => {
    const sent = [];
    setErrorSink({ source: 'background', send: e => sent.push(e) });
    const get = chrome.storage.local.get.getMockImplementation();
    chrome.storage.local.get.mockImplementationOnce((keys, cb) => {
      chrome.runtime.lastError = { message: 'IO error: disk full' };
      cb(undefined);
      delete chrome.runtime.lastError;
    });
    const reply = await new Promise(r => handleMessage({ action: 'claimDailyRun', playbookId: 'accept-invites' }, { tab: { id: 1 }, url: 'https://www.linkedin.com/feed/' }, r));
    expect(reply.error).toMatch(/IO error: disk full/);
    expect(sent.map(e => e.context.action)).toContain('claimDailyRun');
    chrome.storage.local.get.mockImplementation(get);
    expect((await claimRun('accept-invites')).allowed).toBe(true);
  });
});

describe('background delivery (ws-bridge)', () => {
  class FakeWebSocket {
    static OPEN = 1; static CONNECTING = 0; static instances = [];
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.listeners = {}; FakeWebSocket.instances.push(this); }
    addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
    send(d) { this.sent.push(JSON.parse(d)); }
    close() { this.readyState = 3; (this.listeners.close || []).forEach(f => f()); }
    open() { this.readyState = 1; (this.listeners.open || []).forEach(f => f()); }
  }

  test('errors while disconnected are buffered (capped at 200) and sent on connect', async () => {
    global.WebSocket = FakeWebSocket;
    chrome.alarms.onAlarm.clearListeners();
    chrome.storage.onChanged.clearListeners();
    jest.resetModules();
    const bridge = await import('../src/background/ws-bridge.js');
    for (let i = 0; i < 205; i++) bridge.sendExtError({ message: `e${i}` });
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
    expect(storageSnapshot()['errors.pending']).toHaveLength(200);
    expect(storageSnapshot()['errors.pending'][0].message).toBe('e5');

    await bridge.initWsBridge(() => {});
    const ws = FakeWebSocket.instances.at(-1);
    ws.open();
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
    const errs = ws.sent.filter(m => m.type === 'extError');
    expect(errs).toHaveLength(200);
    expect(storageSnapshot()['errors.pending']).toBeUndefined();
    bridge.sendExtError({ message: 'live' });
    expect(ws.sent.at(-1)).toEqual({ type: 'extError', entry: { message: 'live' } });
    delete global.WebSocket;
  });
});

describe('page-script errors are not ours (review F6)', () => {
  const { installGlobalErrorHandlers } = require('../src/shared/error-reporter.js');
  test('in a content script, only errors from extension code are reported', () => {
    const sent = [];
    setErrorSink({ source: 'content', send: e => sent.push(e) });
    const target = new EventTarget();
    installGlobalErrorHandlers(target, { ownOnly: true });
    const err = (filename, stack) => Object.assign(new Event('error'), { filename, message: 'x', error: { message: `boom ${filename}`, stack } });
    target.dispatchEvent(err('https://static.licdn.com/sc/h/app.js', 'Error\n at https://static.licdn.com/sc/h/app.js:1:2'));
    target.dispatchEvent(err('chrome-extension://abc/dist/content.bundle.js', 'Error\n at chrome-extension://abc/dist/content.bundle.js:1:2'));
    const rej = (stack) => Object.assign(new Event('unhandledrejection'), { reason: { message: 'r', stack } });
    target.dispatchEvent(rej('Error\n at https://www.linkedin.com/x.js:3:4'));
    target.dispatchEvent(rej('Error\n at chrome-extension://abc/dist/content.bundle.js:9:9'));
    expect(sent.map(e => e.context.detail)).toEqual(['uncaught', 'unhandledrejection']);
    expect(sent[0].message).toMatch(/chrome-extension/);
  });
});
