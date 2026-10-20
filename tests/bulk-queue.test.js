/**
 * AR-10: the inbox bulk queue (Star All / Move all to Other) doesn't re-run
 * the conversation a hand-off just opened, and a refused or abandoned queue
 * stops hijacking navigation.
 */
import { advanceBulkQueue, abandonBulkQueue, resumeBulkQueueIfPending, nav, BULK_QUEUE_MAX_AGE_MS } from '../src/content/bulk-queue.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

const queue = (over = {}) => ({
  playbookId: 'star-thread', names: ['Ann Lee', 'Bo Chen', 'Cy Diaz'], index: 1,
  startedAt: new Date().toISOString(), ...over
});

let navigations;
beforeEach(() => {
  jest.useFakeTimers();
  navigations = [];
  jest.spyOn(nav, 'navigateTo').mockImplementation((url) => navigations.push(url));
  document.body.innerHTML = '';
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

test('a page opened by a queue hand-off does not resume the queue (no second run on the same thread)', async () => {
  seedStorage({ pendingBulk: queue({ index: 2 }) });
  await resumeBulkQueueIfPending({ landedWithAutoRun: true });
  await jest.advanceTimersByTimeAsync(5000);
  expect(navigations).toEqual([]);
});

test('a plain visit to /messaging/ resumes a fresh queue', async () => {
  seedStorage({ pendingBulk: queue() });
  await resumeBulkQueueIfPending({ landedWithAutoRun: false });
  await jest.advanceTimersByTimeAsync(3000);
  expect(navigations).toEqual(['https://www.linkedin.com/messaging/']);
});

test('a queue older than 10 minutes is dropped, not resumed', async () => {
  seedStorage({ pendingBulk: queue({ startedAt: new Date(Date.now() - BULK_QUEUE_MAX_AGE_MS - 60000).toISOString() }) });
  await resumeBulkQueueIfPending({ landedWithAutoRun: false });
  await jest.advanceTimersByTimeAsync(3000);
  expect(navigations).toEqual([]);
  expect(storageSnapshot().pendingBulk).toBeUndefined();
});

test('the resume does nothing if the queue moved on while it waited', async () => {
  seedStorage({ pendingBulk: queue() });
  await resumeBulkQueueIfPending({ landedWithAutoRun: false });
  seedStorage({ pendingBulk: queue({ index: 2 }) });
  await jest.advanceTimersByTimeAsync(3000);
  expect(navigations).toEqual([]);
});

test('a refused run drops its queue; another playbook\'s queue is left alone', async () => {
  seedStorage({ pendingBulk: queue() });
  await abandonBulkQueue('mark-as-other');
  expect(storageSnapshot().pendingBulk).toBeDefined();
  await abandonBulkQueue('star-thread');
  expect(storageSnapshot().pendingBulk).toBeUndefined();
});

test('advancing past the last item clears the queue', async () => {
  seedStorage({ pendingBulk: queue({ index: 2 }) });
  await advanceBulkQueue('star-thread');
  expect(storageSnapshot().pendingBulk).toBeUndefined();
  expect(navigations).toEqual([]);
});
