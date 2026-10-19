/**
 * FL-28: user settings tune the invitation playbooks; other playbooks keep
 * their own rate limits, with the user's delay as a floor.
 */
import { mergeRunSettings } from '../src/content/run-settings.js';

const user = { maxInvites: 50, delayMs: 1500 };

test('invitation playbooks take the user values (what the settings page is for)', () => {
  const s = mergeRunSettings({ id: 'accept-invites', settings: { delayMs: 500, scrollRetries: 30 } }, user);
  expect(s).toMatchObject({ maxItems: 50, delayMs: 1500, scrollRetries: 30 });
  expect(mergeRunSettings({ id: 'bulk-connect', settings: { maxItems: 50, delayMs: 2000 } }, { maxInvites: 20, delayMs: 800 }))
    .toMatchObject({ maxItems: 20, delayMs: 800 });
});

test('other playbooks keep their own maxItems and a slower delay', () => {
  const s = mergeRunSettings({ id: 'warm-outreach', settings: { maxItems: 10, delayMs: 3000 } }, user);
  expect(s).toMatchObject({ maxItems: 10, delayMs: 3000 });
});

test("the user's delay is a floor for other playbooks", () => {
  expect(mergeRunSettings({ id: 'ai-comment', settings: { delayMs: 500 } }, { delayMs: 2500 }).delayMs).toBe(2500);
});

test('fallbacks when neither side sets a value', () => {
  expect(mergeRunSettings({ id: 'search-extract', settings: {} }, {})).toMatchObject({ maxItems: 50, delayMs: 1500 });
});

test('traceValues: false from the user (or the playbook) reaches the engine', () => {
  expect(mergeRunSettings({ id: 'ai-comment', settings: {} }, { traceValues: false }).traceValues).toBe(false);
  expect(mergeRunSettings({ id: 'accept-invites', settings: { traceValues: false } }, { traceValues: true }).traceValues).toBe(false);
  expect(mergeRunSettings({ id: 'ai-comment', settings: {} }, {}).traceValues).toBeUndefined();
});
