/**
 * Tests for single-use auto-run tokens (src/shared/auto-run.js, FL-01).
 */
import {
  issueAutoRunToken, consumeAutoRunToken, withAutoRun, AUTO_RUN_ALLOWLIST
} from '../src/shared/auto-run.js';
import { storageSnapshot } from './helpers/storage-fake.js';

describe('auto-run tokens', () => {
  test('a token maps to its playbook exactly once', async () => {
    const token = await issueAutoRunToken('star-thread');
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(await consumeAutoRunToken(token)).toBe('star-thread');
    expect(await consumeAutoRunToken(token)).toBeNull();
  });

  test('a bare playbook id or unknown token does nothing', async () => {
    expect(await consumeAutoRunToken('accept-invites')).toBeNull();
    expect(await consumeAutoRunToken('star-thread')).toBeNull();
    expect(await consumeAutoRunToken('')).toBeNull();
    expect(await consumeAutoRunToken(undefined)).toBeNull();
  });

  test('only hand-off playbooks can be issued', async () => {
    expect(AUTO_RUN_ALLOWLIST).toEqual(['star-thread', 'mark-as-other', 'draft-reply']);
    for (const id of ['accept-invites', 'deny-invites', 'bulk-connect', 'message-person']) {
      await expect(issueAutoRunToken(id)).rejects.toThrow(/not allowed/);
    }
  });

  test('tokens expire after 60 s and expired ones are pruned', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const old = await issueAutoRunToken('draft-reply');
    now.mockReturnValue(1_000_000 + 60_001);
    expect(await consumeAutoRunToken(old)).toBeNull();
    const fresh = await issueAutoRunToken('mark-as-other');
    expect(Object.keys(storageSnapshot().autoRunTokens)).toEqual([fresh]);
    now.mockRestore();
  });

  test('withAutoRun puts a token, not the playbook id, in the URL', async () => {
    const url = new URL(await withAutoRun('https://www.linkedin.com/messaging/thread/abc/?x=1', 'star-thread'));
    const token = url.searchParams.get('__fl-run');
    expect(token).not.toBe('star-thread');
    expect(url.searchParams.get('x')).toBe('1');
    expect(await consumeAutoRunToken(token)).toBe('star-thread');
  });
});
