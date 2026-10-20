/**
 * AR-14: the migration log is written as {entries, truncated} under
 * 'meta.migrations'; the options page and popup read it through one helper.
 */
import { readMigrationLog, describeMigration, MIGRATIONS_KEY } from '../src/shared/migration-log.js';

test('reads the shape playbook-store writes, and older bare arrays', () => {
  expect(MIGRATIONS_KEY).toBe('meta.migrations');
  expect(readMigrationLog({ entries: [{ a: 1 }], truncated: true })).toEqual({ entries: [{ a: 1 }], truncated: true });
  expect(readMigrationLog([{ a: 1 }])).toEqual({ entries: [{ a: 1 }], truncated: false });
  expect(readMigrationLog(undefined)).toEqual({ entries: [], truncated: false });
});

test('describes playbook, fragment and dropped-setting changes', () => {
  expect(describeMigration({ changes: { playbooks: ['send-message:v4'], fragments: ['stop:v2'], droppedSettings: { 'warm-visit': { oldKey: 1 } } } }))
    .toBe('playbooks: send-message:v4 | fragments: stop:v2 | settings dropped: warm-visit (oldKey)');
});

