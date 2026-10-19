/**
 * FL-38: reading playbooks from empty storage must not hand out (and then
 * mutate) the shipped DEFAULT_PLAYBOOKS object.
 */
import { getAllPlaybooks, savePlaybook } from '../src/background/playbook-store.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';

test('saving a playbook with empty storage leaves the shipped defaults untouched', async () => {
  const before = Object.keys(DEFAULT_PLAYBOOKS).length;
  await savePlaybook({ id: 'mine', version: 1, name: 'Mine', urlPattern: 'x', steps: [{ action: 'log', message: 'x' }] });
  expect(DEFAULT_PLAYBOOKS.mine).toBeUndefined();
  expect(Object.keys(DEFAULT_PLAYBOOKS)).toHaveLength(before);
});

test('mutating what getAllPlaybooks returned does not change the defaults', async () => {
  const all = await getAllPlaybooks();
  all['accept-invites'].name = 'changed';
  expect(DEFAULT_PLAYBOOKS['accept-invites'].name).not.toBe('changed');
});
