/**
 * FL-22: the extension keeps its sidecar connection alive (MV3 service
 * workers are killed after ~30 s idle) and has a backstop re-dial alarm.
 */

class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.sent = [];
    this.listeners = {};
    FakeWebSocket.instances.push(this);
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  send(data) { this.sent.push(JSON.parse(data)); }
  // Real close events are dispatched asynchronously; deferClose lets a test
  // deliver one later with fireClose().
  close() { this.readyState = 3; if (!FakeWebSocket.deferClose) this.fireClose(); }
  fireClose() { (this.listeners.close || []).forEach(f => f()); }
  open() { this.readyState = FakeWebSocket.OPEN; (this.listeners.open || []).forEach(f => f()); }
}

let bridge;
beforeEach(async () => {
  jest.useFakeTimers();
  FakeWebSocket.instances = [];
  FakeWebSocket.deferClose = false;
  global.WebSocket = FakeWebSocket;
  // Each test loads a fresh module copy; drop listeners earlier copies left
  // on the shared chrome mock.
  chrome.alarms.onAlarm.clearListeners();
  chrome.storage.onChanged.clearListeners();
  jest.resetModules();
  bridge = await import('../src/background/ws-bridge.js');
});
afterEach(() => { jest.useRealTimers(); delete global.WebSocket; });

async function connected() {
  await bridge.initWsBridge(() => {});
  const ws = FakeWebSocket.instances.at(-1);
  ws.open();
  return ws;
}

test('sends an app-level ping every 20 s while connected', async () => {
  const ws = await connected();
  jest.advanceTimersByTime(60_000);
  expect(ws.sent.filter(m => m.type === 'ping')).toHaveLength(3);
});

test('stops pinging once the socket closes', async () => {
  const ws = await connected();
  ws.close();
  jest.advanceTimersByTime(60_000);
  expect(ws.sent.filter(m => m.type === 'ping')).toHaveLength(0);
});

test('a periodic backstop alarm re-dials if the socket died with the worker', async () => {
  await connected();
  const alarm = await new Promise(r => chrome.alarms.get('ws-keepalive', r));
  expect(alarm).toMatchObject({ periodInMinutes: 1 });
  const before = FakeWebSocket.instances.length;
  FakeWebSocket.instances.at(-1).readyState = 3; // died without a close event
  chrome.alarms.onAlarm.callListeners({ name: 'ws-keepalive' });
  await jest.advanceTimersByTimeAsync(0); // dials once the config is loaded (AR-04)
  expect(FakeWebSocket.instances.length).toBe(before + 1);
});

test('manifest requires Chrome 116+ (WebSocket activity keeps the worker alive)', () => {
  const manifest = require('../manifest.json');
  expect(Number(manifest.minimum_chrome_version)).toBeGreaterThanOrEqual(116);
});

test('connects with a per-install client id that persists across restarts', async () => {
  await bridge.initWsBridge(() => {});
  const first = new URL(FakeWebSocket.instances.at(-1).url).searchParams.get('client');
  expect(first).toMatch(/^[0-9a-f]{24}$/);
  jest.resetModules();
  const again = await import('../src/background/ws-bridge.js');
  await again.initWsBridge(() => {});
  expect(new URL(FakeWebSocket.instances.at(-1).url).searchParams.get('client')).toBe(first);
});

test('a late close event from a replaced socket does not tear down its replacement (AR-02)', async () => {
  const old = await connected();
  FakeWebSocket.deferClose = true;
  chrome.storage.onChanged.callListeners({ sidecar: { newValue: { port: 9333 } } }, 'local');
  await jest.advanceTimersByTimeAsync(0);
  const replacement = FakeWebSocket.instances.at(-1);
  expect(replacement).not.toBe(old);
  replacement.open();
  old.fireClose();
  expect(bridge.getWsStatus().connected).toBe(true);
  jest.advanceTimersByTime(20_000);
  expect(replacement.sent.filter(m => m.type === 'ping')).toHaveLength(1);
  expect(await new Promise(r => chrome.alarms.get('ws-reconnect', r))).toBeUndefined();
});

test('an alarm that wakes the worker dials with the saved port and client id (AR-04)', async () => {
  chrome.storage.local.set({ sidecar: { port: 9444 }, sidecarClientId: 'abcabcabcabcabcabcabcabc' });
  const init = bridge.initWsBridge(() => {});
  // Chrome delivers the waking alarm right after top-level evaluation,
  // before the storage reads in init have resolved.
  chrome.alarms.onAlarm.callListeners({ name: 'ws-keepalive' });
  await init;
  await jest.advanceTimersByTimeAsync(0);
  expect(FakeWebSocket.instances).toHaveLength(1);
  const url = new URL(FakeWebSocket.instances[0].url);
  expect(url.port).toBe('9444');
  expect(url.searchParams.get('client')).toBe('abcabcabcabcabcabcabcabc');
});
