/**
 * FL-58: settings writes accept only known keys with valid values.
 */
import { handleMessage } from '../src/background/message-router.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

const call = (settings) => new Promise(r => handleMessage({ action: 'setSettings', settings }, null, r));
const original = { maxInvites: 50, delayMs: 1500, sessionAutoSave: true };

beforeEach(() => seedStorage({ settings: original }));

test('known keys with valid values are saved', async () => {
  expect(await call({ maxInvites: 25, delayMs: 2000, sessionAutoSave: false })).toEqual({ success: true });
  expect(storageSnapshot().settings).toEqual({ maxInvites: 25, delayMs: 2000, sessionAutoSave: false });
});

test.each([
  ['an unknown key', { injected: '<script>' }, /unknown setting "injected"/],
  ['a non-number maxInvites', { maxInvites: 'lots' }, /maxInvites/],
  ['an out-of-range delayMs', { delayMs: -5 }, /delayMs/],
  ['a non-boolean sessionAutoSave', { sessionAutoSave: 'yes' }, /sessionAutoSave/]
])('rejects %s and leaves settings unchanged', async (_l, settings, msg) => {
  const r = await call(settings);
  expect(r.error).toMatch(msg);
  expect(storageSnapshot().settings).toEqual(original);
});

test('numeric strings are coerced (CLI /api/settings sends JSON)', async () => {
  await call({ maxInvites: '30' });
  expect(storageSnapshot().settings.maxInvites).toBe(30);
});

test('traceValues is a user setting (boolean)', async () => {
  expect(await call({ traceValues: false })).toEqual({ success: true });
  expect(storageSnapshot().settings.traceValues).toBe(false);
  expect((await call({ traceValues: 'no' })).error).toMatch(/traceValues/);
});
