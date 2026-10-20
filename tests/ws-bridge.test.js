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
  receive(msg) { (this.listeners.message || []).forEach(f => f({ data: JSON.stringify(msg) })); }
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

describe('liveness (AR-03)', () => {
  const reconnectAlarm = () => new Promise(r => chrome.alarms.get('ws-reconnect', r));

  test('a socket that stops answering after pongs were seen is closed and re-dialed', async () => {
    const ws = await connected();
    ws.receive({ type: 'pong' });
    await jest.advanceTimersByTimeAsync(61_000);
    expect(ws.readyState).toBe(3);
    expect(FakeWebSocket.instances.length).toBeGreaterThan(1);
  });

  test('pongs keep the socket open', async () => {
    const ws = await connected();
    for (let i = 0; i < 6; i++) {
      await jest.advanceTimersByTimeAsync(20_000);
      ws.receive({ type: 'pong' });
    }
    expect(ws.readyState).toBe(FakeWebSocket.OPEN);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test('a sidecar that never pongs (older build) is not treated as dead', async () => {
    const ws = await connected();
    await jest.advanceTimersByTimeAsync(180_000);
    expect(ws.readyState).toBe(FakeWebSocket.OPEN);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test('pongs are not passed to the message handler', async () => {
    const handler = jest.fn();
    await bridge.initWsBridge(handler);
    const ws = FakeWebSocket.instances.at(-1);
    ws.open();
    ws.receive({ type: 'pong' });
    expect(handler).not.toHaveBeenCalled();
  });

  test('a ping tick that runs late (worker suspended) does not close the socket', async () => {
    const ws = await connected();
    ws.receive({ type: 'pong' });
    jest.setSystemTime(Date.now() + 120_000); // suspended: the clock jumped, timers did not run
    await jest.advanceTimersByTimeAsync(20_000);
    expect(ws.readyState).toBe(FakeWebSocket.OPEN);
  });

  test('a socket stuck CONNECTING for 10 s is closed and replaced', async () => {
    await bridge.initWsBridge(() => {});
    const first = FakeWebSocket.instances.at(-1);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(first.readyState).toBe(3);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(FakeWebSocket.instances.length).toBe(2);
  });

  test('after a close it retries at 1, 2 and 4 s before falling back to the alarm', async () => {
    const ws = await connected();
    ws.close();
    expect(await reconnectAlarm()).toBeUndefined();
    for (const wait of [1_000, 2_000, 4_000]) {
      const n = FakeWebSocket.instances.length;
      await jest.advanceTimersByTimeAsync(wait);
      expect(FakeWebSocket.instances.length).toBe(n + 1);
      FakeWebSocket.instances.at(-1).close(); // refused
    }
    expect(await reconnectAlarm()).toBeDefined();
  });

  test('a connection that held 30 s gets fresh fast retries', async () => {
    const ws = await connected();
    ws.close();
    await jest.advanceTimersByTimeAsync(1_000);
    const second = FakeWebSocket.instances.at(-1);
    second.open();
    await jest.advanceTimersByTimeAsync(31_000);
    second.close();
    const n = FakeWebSocket.instances.length;
    await jest.advanceTimersByTimeAsync(1_000);
    expect(FakeWebSocket.instances.length).toBe(n + 1);
  });

  test('a sidecar that accepts and immediately closes is not re-dialed every second (review F1)', async () => {
    await connected();
    // Each new dial opens, then is closed at once (e.g. the sidecar's
    // second-instance rejection, close code 4009).
    let dials = 0;
    const end = Date.now() + 60_000;
    while (Date.now() < end) {
      const ws = FakeWebSocket.instances.at(-1);
      if (ws.readyState !== 3) { ws.open(); ws.close(); dials++; }
      await jest.advanceTimersByTimeAsync(5_000); // longer than the longest fast retry
      if (FakeWebSocket.instances.at(-1) === ws) break; // no in-worker re-dial pending
    }
    expect(dials).toBeLessThanOrEqual(4);
    expect(await reconnectAlarm()).toBeDefined();
  });

  test('records connection attempts, capped at 10', async () => {
    await connected();
    for (let i = 0; i < 15; i++) chrome.alarms.onAlarm.callListeners({ name: 'ws-keepalive' });
    await jest.advanceTimersByTimeAsync(0);
    const attempts = bridge.getConnectionAttempts();
    expect(attempts.length).toBeLessThanOrEqual(10);
    expect(attempts.map(a => a.outcome)).toEqual(expect.arrayContaining(['dialed', 'opened', 'skipped-open']));
    const stored = await new Promise(r => chrome.storage.local.get('wsBridge.lastAttempts', r));
    expect(stored['wsBridge.lastAttempts'].length).toBeLessThanOrEqual(10);
  });
});

test('the attempt history survives a worker restart (AR-03)', async () => {
  await connected();
  jest.resetModules();
  const again = await import('../src/background/ws-bridge.js');
  await again.initWsBridge(() => {});
  expect(again.getConnectionAttempts().map(a => a.outcome)).toEqual(expect.arrayContaining(['opened', 'dialed']));
});

test('on connect, the extension says hello with its build, client id and recent attempts (SU-04)', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ hash: 'abc123def456' }) });
  chrome.runtime.getURL = jest.fn(p => `chrome-extension://id/${p}`);
  const ws = await connected();
  await jest.advanceTimersByTimeAsync(0);
  const hello = ws.sent.find(m => m.type === 'hello');
  expect(hello).toMatchObject({ type: 'hello', buildInfo: { hash: 'abc123def456' } });
  expect(hello.clientId).toMatch(/^[0-9a-f]{24}$/);
  expect(hello.attempts.map(a => a.outcome)).toContain('opened');
  expect(global.fetch).toHaveBeenCalledWith('chrome-extension://id/dist/build-info.json');
  delete global.fetch;
});
