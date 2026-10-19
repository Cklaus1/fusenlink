/**
 * FL-33: a request that times out fails once with a clear error; only an
 * abort caused by a config change is retried.
 */

function hangingFetch() {
  return jest.fn((url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })));
  }));
}

let AI;
beforeEach(async () => {
  jest.resetModules();
  process.env.FUSENLINK_FETCH_TIMEOUT_MS = '50';
  AI = await import('../src/background/ai-client.js');
  await AI.saveConfig({ provider: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'm' });
});
afterEach(() => { delete process.env.FUSENLINK_FETCH_TIMEOUT_MS; delete global.fetch; });

test.each(['ollama', 'anthropic-proxy'])('%s: a timed-out request fails once, without the abort retry', async (provider) => {
  await AI.saveConfig({ provider, baseUrl: 'http://localhost:11434/v1', model: 'm' });
  global.fetch = hangingFetch();
  const r = await AI.chat({ systemPrompt: 's', userMessage: 'u' });
  expect(r.error).toMatch(/timed out after 0\.05 s/);
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

test('an abort caused by saving a different config is still retried once', async () => {
  let calls = 0;
  global.fetch = jest.fn((url, { signal }) => {
    calls++;
    if (calls === 1) {
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        setTimeout(() => AI.saveConfig({ provider: 'openai', baseUrl: 'http://192.168.1.2:8000/v1', model: 'm' }), 5);
      });
    }
    return Promise.resolve({ ok: true, headers: { get: () => null }, json: async () => ({ choices: [{ message: { content: '{"a":1}' } }], usage: {} }) });
  });
  const r = await AI.chat({ systemPrompt: 's', userMessage: 'u' });
  expect(r.error).toBeUndefined();
  expect(global.fetch).toHaveBeenCalledTimes(2);
  expect(global.fetch.mock.calls[1][0]).toMatch(/192\.168\.1\.2/);
});
