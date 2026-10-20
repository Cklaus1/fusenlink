/**
 * ER-01 / AR-28: one module's init throwing must not stop the rest of the
 * background — above all the sidecar bridge — and the failure is reported.
 */
jest.mock('../src/background/ws-bridge.js', () => ({
  initWsBridge: jest.fn(() => Promise.resolve()),
  sendExtError: jest.fn(),
  pushEvent: jest.fn()
}));
jest.mock('../src/background/cohort-manager.js', () => ({
  initCohortManager: () => { throw new Error('cohort init exploded'); }
}));
jest.mock('../src/background/scheduler.js', () => ({
  initScheduler: jest.fn(), getSchedules: jest.fn(), setSchedule: jest.fn(), deleteSchedule: jest.fn(), handleRunResult: jest.fn()
}));
jest.mock('../src/background/sequence-manager.js', () => ({ initSequenceManager: jest.fn() }));
jest.mock('../src/background/reply-detector.js', () => ({ initReplyDetector: jest.fn(), checkForReplies: jest.fn() }));
jest.mock('../src/background/session-manager.js', () => ({ initSessionManager: jest.fn() }));

test('an init exception is reported and later inits still run', async () => {
  await import('../src/background/index.js');
  const bridge = await import('../src/background/ws-bridge.js');
  const { initSessionManager } = await import('../src/background/session-manager.js');
  expect(bridge.initWsBridge).toHaveBeenCalled();
  expect(initSessionManager).toHaveBeenCalled();
  expect(bridge.sendExtError).toHaveBeenCalledWith(expect.objectContaining({
    source: 'background', message: 'cohort init exploded', context: { action: 'init:cohort-manager' }
  }));
});
