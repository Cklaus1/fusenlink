/**
 * FL-35: run traces are batched, skip noise steps at the source, and can
 * leave out values.
 */
import { PlaybookEngine } from '../src/content/engine.js';

let batches;
beforeEach(() => {
  batches = [];
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'runTrace') batches.push(msg.entries || [msg.entry]);
    if (cb) cb({});
  });
});
afterEach(() => chrome.runtime.sendMessage.mockReset());

function run(settings = {}) {
  const steps = [
    { action: 'setVar', var: 'secret', value: 'draft text for Jane' },
    { action: 'wait', ms: 1 },
    { action: 'updateProgress', processed: 1, total: 2 },
    { action: 'log', message: 'hello' },
    ...Array.from({ length: 20 }, () => ({ action: 'incrementVar', var: 'processedCount' }))
  ];
  return new PlaybookEngine({ id: 't', version: 1, name: 'T', urlPattern: 'x', steps, settings }, {}).run();
}

test('events are sent in batches, ending with the end event', async () => {
  await run();
  const all = batches.flat();
  expect(batches.length).toBeLessThan(all.length / 5);
  expect(all[0].kind).toBe('start');
  expect(all.at(-1).kind).toBe('end');
  expect(all.map(e => e.seq)).toEqual(all.map((_, i) => i));
});

test('wait and updateProgress steps are not traced', async () => {
  await run();
  const actions = batches.flat().filter(e => e.kind === 'step').map(e => e.action);
  expect(actions).not.toContain('wait');
  expect(actions).not.toContain('updateProgress');
  expect(actions).toContain('log');
});

test('settings.traceValues: false leaves values and messages out', async () => {
  await run({ traceValues: false });
  const text = JSON.stringify(batches.flat());
  expect(text).not.toMatch(/draft text for Jane/);
  expect(text).not.toMatch(/"hello"/);
});
