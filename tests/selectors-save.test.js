/**
 * FL-27: saving a selector registry validates its shape (an empty or
 * malformed registry must not replace a working one).
 */
import { handleMessage } from '../src/background/message-router.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

const call = (message) => new Promise(r => handleMessage(message, null, r));
const good = { version: 2, acceptButton: { strategies: [{ type: 'css', value: 'button' }] } };

test.each([
  ['an entry without strategies', { version: 3, acceptButton: {} }],
  ['an unknown strategy type', { version: 3, acceptButton: { strategies: [{ type: 'xpath', value: '//b' }] } }],
  ['a non-object', 'nope']
])('rejects %s and keeps the stored registry', async (_l, registry) => {
  seedStorage({ selectors: { 'linkedin.invitations': good } });
  const r = await call({ action: 'saveSelectors', registryKey: 'linkedin.invitations', registry });
  expect(r.error || (r.success === false && r.error)).toBeTruthy();
  expect(storageSnapshot().selectors['linkedin.invitations']).toEqual(good);
});

test('an empty registry is rejected', async () => {
  seedStorage({ selectors: { 'linkedin.invitations': good } });
  const r = await call({ action: 'saveSelectors', registryKey: 'linkedin.invitations', registry: {} });
  expect(r.error).toMatch(/no selector entries/);
});

test('a valid registry saves', async () => {
  seedStorage({ selectors: {} });
  expect(await call({ action: 'saveSelectors', registryKey: 'linkedin.invitations', registry: good })).toEqual({ success: true });
});
