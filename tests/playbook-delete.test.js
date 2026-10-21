/**
 * `fusenlink playbook delete <id>` (router side): a playbook you added is
 * deleted; a built-in one is refused (its launcher entry, schedule and
 * limits would outlive it); an unknown id says so.
 */
import { handleMessage } from '../src/background/message-router.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';

const call = message => new Promise(r => handleMessage(message, null, r));

beforeEach(() => {
  seedStorage({ playbooks: { ...DEFAULT_PLAYBOOKS, 'probe-x': { id: 'probe-x', version: 1, name: 'x', urlPattern: 'x', steps: [] } } });
});

test('a playbook you added is deleted', async () => {
  expect(await call({ action: 'deletePlaybook', playbookId: 'probe-x' })).toEqual({ success: true });
  expect(storageSnapshot().playbooks['probe-x']).toBeUndefined();
  expect(storageSnapshot().playbooks['accept-invites']).toBeDefined();
});

test('a built-in playbook is refused and kept', async () => {
  expect(await call({ action: 'deletePlaybook', playbookId: 'accept-invites' })).toMatchObject({ success: false, error: expect.stringMatching(/built-in/) });
  expect(storageSnapshot().playbooks['accept-invites']).toBeDefined();
});

test('an unknown id says so', async () => {
  expect(await call({ action: 'deletePlaybook', playbookId: 'nope' })).toMatchObject({ success: false, error: 'No playbook "nope"' });
});
