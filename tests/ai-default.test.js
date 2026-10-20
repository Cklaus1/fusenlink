/**
 * Default AI: OpenRouter, DeepSeek V4.1 Flash, preferring the InferenceNet
 * fp8 endpoint (verified on openrouter.ai/api/v1/models/…/endpoints,
 * 2026-10-20). Saved configs still win; the routing is configurable and only
 * sent to OpenRouter.
 */
import { chat, saveConfig, getStatus } from '../src/background/ai-client.js';
import { DEFAULT_AI_CONFIG } from '../src/shared/constants.js';

const ok = () => ({ ok: true, headers: { get: () => null }, json: async () => ({ choices: [{ message: { content: '{"a":1}' } }] }) });
afterEach(() => { delete global.fetch; });

test('the default is OpenRouter with deepseek-v4.1-flash-1017 via inference-net/fp8', () => {
  expect(DEFAULT_AI_CONFIG).toMatchObject({
    provider: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'deepseek/deepseek-v4.1-flash-1017',
    providerOrder: 'inference-net/fp8',
    providerFallbacks: true
  });
});

test('with nothing saved, a chat goes to OpenRouter with the provider preference', async () => {
  await saveConfig({ apiKey: 'sk-or-test' });
  global.fetch = jest.fn().mockResolvedValue(ok());
  await chat({ userMessage: 'hi' });
  const [url, opts] = global.fetch.mock.calls[0];
  expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
  const body = JSON.parse(opts.body);
  expect(body.model).toBe('deepseek/deepseek-v4.1-flash-1017');
  expect(body.provider).toEqual({ order: ['inference-net/fp8'], allow_fallbacks: true });
});

test('the routing is configurable: several providers, fallbacks off', async () => {
  await saveConfig({ apiKey: 'sk-or-test', providerOrder: 'inference-net/fp8, deepinfra/fp8', providerFallbacks: 'false' });
  global.fetch = jest.fn().mockResolvedValue(ok());
  await chat({ userMessage: 'hi' });
  expect(JSON.parse(global.fetch.mock.calls[0][1].body).provider).toEqual({ order: ['inference-net/fp8', 'deepinfra/fp8'], allow_fallbacks: false });
});

test('an empty order lets OpenRouter choose; other providers never get the field', async () => {
  await saveConfig({ apiKey: 'sk-or-test', providerOrder: '' });
  global.fetch = jest.fn().mockResolvedValue(ok());
  await chat({ userMessage: 'hi' });
  expect(JSON.parse(global.fetch.mock.calls[0][1].body).provider).toBeUndefined();

  await saveConfig({ provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama3.1:8b', providerOrder: 'inference-net/fp8' });
  global.fetch = jest.fn().mockResolvedValue(ok());
  await chat({ userMessage: 'hi' });
  expect(JSON.parse(global.fetch.mock.calls[0][1].body).provider).toBeUndefined();
});

test('a malformed provider order is rejected at save', async () => {
  const r = await saveConfig({ apiKey: 'sk-or-test', providerOrder: 'inference net; drop' });
  expect(r).toMatchObject({ success: false, error: expect.stringMatching(/providerOrder/) });
});

test('the default needs an OpenRouter key before it counts as configured', async () => {
  chrome.permissions.contains.mockImplementation((p, cb) => cb(true));
  global.fetch = jest.fn().mockResolvedValue({ ok: true });
  // The full default (the module caches the last saved config between tests).
  expect(await saveConfig({ ...DEFAULT_AI_CONFIG })).toMatchObject({ success: false, error: expect.stringMatching(/apiKey is required/) });
});
