/**
 * FL-41: a new sequence's send window uses the user's timezone (recorded
 * at creation), not UTC.
 */
import { createSequence } from '../src/background/sequence-manager.js';

afterEach(() => jest.restoreAllMocks());

test("a sequence created without a timezone records the host's timezone", async () => {
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  jest.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function () {
    return { ...real.call(this), timeZone: 'America/Los_Angeles' };
  });
  const seq = await createSequence({ name: 'Drip', steps: [{ template: 'Hi' }] });
  expect(seq.settings.timezone).toBe('America/Los_Angeles');
});

test('an explicit timezone is kept', async () => {
  const seq = await createSequence({ name: 'Drip', steps: [{ template: 'Hi' }], settings: { timezone: 'Europe/Berlin' } });
  expect(seq.settings.timezone).toBe('Europe/Berlin');
});
