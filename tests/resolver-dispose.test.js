/**
 * FL-34: each run's selector resolver is disposed when the run ends, so its
 * MutationObserver doesn't leak across runs.
 */
import { PlaybookEngine } from '../src/content/engine.js';

function makeEngine(trustLevel) {
  return new PlaybookEngine({ id: 't', version: 1, name: 'T', urlPattern: 'x', trustLevel, steps: [{ action: 'log', message: 'x' }], settings: { maxCycles: 1 } }, {});
}

test('a static run disposes its resolver', async () => {
  const engine = makeEngine();
  const dispose = jest.spyOn(engine.resolver, 'dispose');
  await engine.run();
  expect(dispose).toHaveBeenCalledTimes(1);
});

test('a run that errors still disposes', async () => {
  const engine = new PlaybookEngine({ id: 't', version: 1, name: 'T', urlPattern: 'x', steps: [{ action: 'loop', breakIf: '$x >', steps: [] }], settings: {} }, {});
  const dispose = jest.spyOn(engine.resolver, 'dispose');
  const r = await engine.run();
  expect(r.error).toBeDefined();
  expect(dispose).toHaveBeenCalledTimes(1);
});

test('an interactive run disposes too', async () => {
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => cb && cb(msg.action === 'aiRequest' ? { parsed: { done: true, summary: 'ok' } } : {}));
  const engine = makeEngine('interactive');
  const dispose = jest.spyOn(engine.resolver, 'dispose');
  await engine.run();
  chrome.runtime.sendMessage.mockReset();
  expect(dispose).toHaveBeenCalledTimes(1);
});
