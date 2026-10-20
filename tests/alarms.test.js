/**
 * FL-15: recurring alarms are created once, not reset on every
 * service-worker wake.
 */
import { ensureAlarm } from '../src/background/alarms.js';
import { initSequenceManager } from '../src/background/sequence-manager.js';
import { initCohortManager } from '../src/background/cohort-manager.js';
import { initReplyDetector } from '../src/background/reply-detector.js';

const flush = () => new Promise(r => setTimeout(r, 0));

test('ensureAlarm creates a missing alarm, leaves an identical one, recreates on a new period', async () => {
  expect(await ensureAlarm('x', 60)).toBe(true);
  expect(await ensureAlarm('x', 60)).toBe(false);
  expect(await ensureAlarm('x', 30)).toBe(true);
  expect(chrome.alarms.create).toHaveBeenCalledTimes(2);
});

test.each([
  ['sequence manager', initSequenceManager],
  ['cohort manager', initCohortManager],
  ['reply detector (AR-06)', initReplyDetector]
])('%s: initializing twice (two SW wakes) creates its alarm once', async (_label, init) => {
  init(); await flush();
  init(); await flush();
  const periodic = chrome.alarms.create.mock.calls.filter(([, info]) => info?.periodInMinutes);
  expect(periodic).toHaveLength(1);
});
