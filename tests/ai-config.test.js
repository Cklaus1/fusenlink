/**
 * FL-20: AI config saves report real failures; status checks don't fire
 * requests the extension has no permission for (user-reported CORS error).
 */
import { saveConfig, getStatus } from '../src/background/ai-client.js';
import { handleMessage } from '../src/background/message-router.js';

const call = (message) => new Promise(r => handleMessage(message, null, r));

afterEach(() => { delete global.fetch; chrome.permissions.contains.mockReset(); });

describe('saveConfig', () => {
  test.each([
    ['vLLM on a private IP, no key', { provider: 'openai', baseUrl: 'http://192.168.1.20:8000/v1', apiKey: '' }],
    ['tailnet gateway by IP, no key', { provider: 'openai', baseUrl: 'http://100.83.207.2:3456/v1', apiKey: '' }],
    ['bare tailnet hostname, no key', { provider: 'ollama', baseUrl: 'http://gpumaster:11434/v1', apiKey: '' }]
  ])('accepts %s', async (_l, cfg) => {
    expect(await saveConfig({ model: 'm', maxTokens: 100, ...cfg })).toEqual({ success: true });
  });

  test('rejects an invalid baseUrl (plain http to a public host)', async () => {
    const r = await saveConfig({ provider: 'openai', baseUrl: 'http://example.com/v1', apiKey: 'k', model: 'm' });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/HTTPS/);
  });

  test('still requires a key for cloud providers', async () => {
    const r = await saveConfig({ provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: '', model: 'm' });
    expect(r).toMatchObject({ success: false, error: expect.stringMatching(/apiKey is required/) });
  });
});

test('the router forwards a failed save instead of reporting success', async () => {
  const r = await call({ action: 'aiConfigure', config: { provider: 'openai', baseUrl: 'http://example.com/v1', apiKey: 'k' } });
  expect(r.success).toBe(false);
  expect(r.error).toBeTruthy();
});

describe('getStatus', () => {
  test('does not fetch a host the extension has no permission for', async () => {
    await saveConfig({ provider: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKey: '', model: 'm' });
    chrome.permissions.contains.mockImplementation((p, cb) => cb(false));
    global.fetch = jest.fn();
    const s = await getStatus();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(s).toMatchObject({ configured: true, reachable: false, error: expect.stringMatching(/permission/i) });
  });

  test('Anthropic-style providers count as reachable without a probe (AR-08)', async () => {
    await saveConfig({ provider: 'anthropic-proxy', baseUrl: 'http://100.83.207.2:3456/v1', apiKey: 'dummy', model: 'm' });
    chrome.permissions.contains.mockImplementation((p, cb) => cb(true));
    global.fetch = jest.fn();
    const s = await getStatus();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(s).toMatchObject({ configured: true, reachable: true, probed: false });
  });

  test('Anthropic-style providers without host permission are not reachable (AR-08)', async () => {
    await saveConfig({ provider: 'anthropic-proxy', baseUrl: 'http://100.83.207.2:3456/v1', apiKey: 'dummy', model: 'm' });
    chrome.permissions.contains.mockImplementation((p, cb) => cb(false));
    expect(await getStatus()).toMatchObject({ reachable: false, error: expect.stringMatching(/permission/i) });
  });

  test('probes when permission is granted', async () => {
    await saveConfig({ provider: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKey: '', model: 'm' });
    chrome.permissions.contains.mockImplementation((p, cb) => cb(true));
    global.fetch = jest.fn().mockResolvedValue({ ok: true });
    expect((await getStatus()).reachable).toBe(true);
    expect(chrome.permissions.contains).toHaveBeenCalledWith({ origins: ['http://localhost/*'] }, expect.any(Function));
  });

  test('can check a candidate config without saving it (Test Connection)', async () => {
    await saveConfig({ provider: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKey: '', model: 'm' });
    chrome.permissions.contains.mockImplementation((p, cb) => cb(true));
    global.fetch = jest.fn().mockResolvedValue({ ok: true });
    const r = await call({ action: 'aiStatus', config: { provider: 'openai', baseUrl: 'http://192.168.1.20:8000/v1', apiKey: '' } });
    expect(global.fetch).toHaveBeenCalledWith('http://192.168.1.20:8000/v1/models', expect.anything());
    expect(r.reachable).toBe(true);
    const stored = await call({ action: 'aiStatus' });
    expect(global.fetch).toHaveBeenLastCalledWith('http://localhost:11434/v1/models', expect.anything());
    void stored;
  });
});

describe('partial config updates merge over the saved config (AR-12)', () => {
  const gateway = { provider: 'anthropic-proxy', baseUrl: 'http://100.83.207.2:3456/v1', apiKey: 'dummy', model: 'claude-haiku-4-5-20251001', prependUser: '/no_think', authStyle: 'bearer' };

  test('saving only the model keeps the gateway, key and /no_think prepend', async () => {
    await saveConfig(gateway);
    expect(await saveConfig({ model: 'qwen3' })).toEqual({ success: true });
    const stored = await new Promise(r => chrome.storage.local.get('ai', r));
    expect(stored.ai).toMatchObject({ ...gateway, model: 'qwen3' });
  });

  test('an explicit empty value still clears a field', async () => {
    await saveConfig(gateway);
    await saveConfig({ prependUser: '' });
    const stored = await new Promise(r => chrome.storage.local.get('ai', r));
    expect(stored.ai.prependUser).toBe('');
    expect(stored.ai.baseUrl).toBe(gateway.baseUrl);
  });

  test('Test Connection with a partial candidate checks it against the saved config', async () => {
    await saveConfig(gateway);
    chrome.permissions.contains.mockImplementation((p, cb) => cb(true));
    const s = await getStatus({ model: 'other-model' });
    expect(s).toMatchObject({ provider: 'anthropic-proxy', model: 'other-model', configured: true });
  });
});
