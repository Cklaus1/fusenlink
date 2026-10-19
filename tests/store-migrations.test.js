/**
 * FL-31: playbook-store seeding and version-aware migrations.
 */
import { initializeDefaults, getAllPlaybooks, getFragments, saveFragment } from '../src/background/playbook-store.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { DEFAULT_FRAGMENTS } from '../src/defaults/fragments.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

beforeEach(() => {
  chrome.storage.sync.get.mockImplementation((k, cb) => cb({}));
});

test('first install seeds playbooks, selectors, fragments and settings', async () => {
  await initializeDefaults();
  const s = storageSnapshot();
  expect(Object.keys(s.playbooks)).toEqual(Object.keys(DEFAULT_PLAYBOOKS));
  expect(Object.keys(s.selectors)).toEqual(Object.keys(DEFAULT_SELECTOR_REGISTRIES));
  expect(Object.keys(s.fragments)).toEqual(Object.keys(DEFAULT_FRAGMENTS));
  expect(s.settings).toMatchObject({ maxInvites: 50, delayMs: 1500 });
});

test('a second start changes nothing and logs no migration', async () => {
  await initializeDefaults();
  const before = storageSnapshot();
  await initializeDefaults();
  expect(storageSnapshot().playbooks).toEqual(before.playbooks);
  expect(storageSnapshot()['meta.migrations']).toEqual(before['meta.migrations']);
});

test('a newer shipped playbook replaces steps but keeps the user settings tweak', async () => {
  const shipped = DEFAULT_PLAYBOOKS['accept-invites'];
  seedStorage({ playbooks: { 'accept-invites': { ...shipped, version: shipped.version - 1, steps: [{ action: 'log', message: 'old' }], settings: { ...shipped.settings, delayMs: 900 } } } });
  await initializeDefaults();
  const pb = (await getAllPlaybooks())['accept-invites'];
  expect(pb.version).toBe(shipped.version);
  expect(pb.steps).toEqual(shipped.steps);
  expect(pb.settings.delayMs).toBe(900);
  expect(storageSnapshot()['meta.migrations'].entries.at(-1).changes.playbooks).toContain(`accept-invites:v${shipped.version}`);
});

test('user-added fragments survive upgrades; an older shipped fragment is replaced', async () => {
  seedStorage({ fragments: { mine: { steps: [{ action: 'log', message: 'x' }] }, stop: { version: 0, steps: [{ action: 'log', message: 'old' }] } } });
  await initializeDefaults();
  const f = await getFragments();
  expect(f.mine).toBeDefined();
  expect(f.stop.version).toBe(DEFAULT_FRAGMENTS.stop.version);
});

test('saveFragment validates', async () => {
  await expect(saveFragment('bad', { steps: [] })).rejects.toThrow(/Invalid fragment/);
  await saveFragment('ok', { steps: [{ action: 'log', message: 'x' }] });
  expect((await getFragments()).ok).toBeDefined();
});
