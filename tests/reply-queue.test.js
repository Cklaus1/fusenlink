/**
 * Review Queue (background): decisions, the undo window, and the worker that
 * sends approved replies one at a time by opening the saved thread and
 * running send-queued-reply there. Every decision is recorded for the coach.
 */
jest.mock('../src/background/run-dispatch.js', () => ({ dispatchRun: jest.fn() }));
jest.mock('../src/background/tab-selector.js', () => ({
  getTargetLinkedInTab: jest.fn(async () => ({ id: 5, url: 'https://www.linkedin.com/messaging/' })),
  waitForTabComplete: jest.fn(async () => {})
}));

import { act, processQueue, getQueue, initReplyQueue, notifyQueueReady, UNDO_MS } from '../src/background/reply-queue.js';
import { dispatchRun } from '../src/background/run-dispatch.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

const THREAD = 'https://www.linkedin.com/messaging/thread/2-abc/';
const item = (name, over = {}) => ({ name, threadUrl: THREAD, status: 'pending', summary: 's', category: 'networking', star: 0.2, options: [{ text: 'Sure, Tuesday?', confidence: 0.6 }], recent: [{ sender: name, text: 'Coffee?' }], ...over });
const queue = () => storageSnapshot()['data.replyQueue'].items;
const feedback = () => storageSnapshot()['data.replyFeedback']?.entries || [];
// Let the undo window pass; the queue's own timer starts the worker.
async function afterUndoWindow() {
  await jest.advanceTimersByTimeAsync(UNDO_MS);
  for (let i = 0; i < 150; i++) await jest.advanceTimersByTimeAsync(20); // past the thread settle time
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  chrome.tabs.update = jest.fn(async () => ({}));
  chrome.tabs.create = jest.fn(async () => ({ id: 9 }));
  dispatchRun.mockReset().mockResolvedValue({ type: 'playbookStatus', status: 'complete', data: { processedCount: 1 } });
  seedStorage({ 'data.replyQueue': { items: { 'Ann Lee': item('Ann Lee'), 'Bo Chen': item('Bo Chen', { category: 'pitch', star: 0 }), 'Cy Diaz': item('Cy Diaz', { starred: true, star: 0.9 }) } } });
});
afterEach(() => { jest.useRealTimers(); delete chrome.tabs.update; delete chrome.tabs.create; });

test('the queue: waiting items first, starred first, pitches last', async () => {
  const { items, undoMs } = await getQueue();
  expect(items.map(i => i.name)).toEqual(['Cy Diaz', 'Ann Lee', 'Bo Chen']);
  expect(undoMs).toBe(UNDO_MS);
});

test('no reply suggested sorts last, after pitches', async () => {
  seedStorage({ 'data.replyQueue': { items: { 'Ann Lee': item('Ann Lee', { noReply: true, options: [] }), 'Bo Chen': item('Bo Chen', { category: 'pitch' }) } } });
  expect((await getQueue()).items.map(i => i.name)).toEqual(['Bo Chen', 'Ann Lee']);
});

test('Approve & Send: nothing happens on LinkedIn during the undo window, then it is sent and recorded', async () => {
  expect(await act({ name: 'Ann Lee', op: 'send', text: 'Tuesday works.', choice: '0' })).toEqual({ success: true });
  expect(queue()['Ann Lee']).toMatchObject({ status: 'queued', mode: 'send', text: 'Tuesday works.', choice: '0' });
  expect(await processQueue()).toBe(0);
  expect(dispatchRun).not.toHaveBeenCalled();

  await afterUndoWindow();
  expect(chrome.tabs.update).toHaveBeenCalledWith(5, { url: THREAD });
  expect(dispatchRun).toHaveBeenCalledWith('send-queued-reply', { params: { name: 'Ann Lee', text: 'Tuesday works.', mode: 'send' }, source: 'queue', tabId: 5 });
  expect(queue()['Ann Lee'].status).toBe('sent');
  expect(feedback()).toEqual([expect.objectContaining({ name: 'Ann Lee', choice: '0', sent: 'Tuesday works.', via: 'queue', options: item('x').options })]);
});

test('without a choice (the CLI), a draft sent as-is counts as that pick; other text as own', async () => {
  await act({ name: 'Ann Lee', op: 'send', text: 'Sure, Tuesday?' });
  expect(queue()['Ann Lee'].choice).toBe('0');
  await act({ name: 'Bo Chen', op: 'send', text: 'Tuesday at 10?' });
  expect(queue()['Bo Chen'].choice).toBe('own');
});

test('Undo within the window puts it back, and nothing is sent', async () => {
  await act({ name: 'Ann Lee', op: 'send', text: 'Tuesday works.', choice: '0' });
  expect(await act({ name: 'Ann Lee', op: 'undo' })).toEqual({ success: true });
  await afterUndoWindow();
  expect(dispatchRun).not.toHaveBeenCalled();
  expect(queue()['Ann Lee'].status).toBe('pending');
});

test('Archive runs the same way in archive mode and is learned as "archive"', async () => {
  await act({ name: 'Bo Chen', op: 'archive' });
  await afterUndoWindow();
  expect(dispatchRun.mock.calls[0][1].params).toMatchObject({ name: 'Bo Chen', mode: 'archive' });
  expect(queue()['Bo Chen'].status).toBe('archived');
  expect(feedback()[0]).toMatchObject({ choice: 'archive' });
});

test('Skip: no LinkedIn action at all, learned as a skip', async () => {
  await act({ name: 'Bo Chen', op: 'skip' });
  await afterUndoWindow();
  expect(dispatchRun).not.toHaveBeenCalled();
  expect(queue()['Bo Chen'].status).toBe('skipped');
  expect(feedback()[0]).toMatchObject({ name: 'Bo Chen', choice: 'skip' });
});

test('a failed send says why, can be sent again, and isn\'t learned as sent', async () => {
  dispatchRun.mockResolvedValueOnce({ error: 'The thread link opened a different conversation (or none), so nothing was done.', errorCode: 'wrong_thread' });
  await act({ name: 'Ann Lee', op: 'send', text: 'Hi', choice: 'own' });
  await afterUndoWindow();
  expect(queue()['Ann Lee']).toMatchObject({ status: 'failed', failure: expect.stringMatching(/different conversation/) });
  expect(feedback()).toEqual([]);
  // Retry works (the recovery path).
  expect(await act({ name: 'Ann Lee', op: 'send', text: 'Hi', choice: 'own' })).toEqual({ success: true });
  await afterUndoWindow();
  expect(queue()['Ann Lee'].status).toBe('sent');
});

test('without a saved thread link nothing is opened', async () => {
  seedStorage({ 'data.replyQueue': { items: { 'Ann Lee': item('Ann Lee', { threadUrl: 'https://evil.example/messaging/thread/1/' }) } } });
  await act({ name: 'Ann Lee', op: 'send', text: 'Hi', choice: '0' });
  await afterUndoWindow();
  expect(chrome.tabs.update).not.toHaveBeenCalled();
  expect(queue()['Ann Lee']).toMatchObject({ status: 'failed', failure: expect.stringMatching(/No link/) });
});

test('decisions are refused when they make no sense', async () => {
  expect(await act({ name: 'Nobody', op: 'send', text: 'x' })).toMatchObject({ success: false });
  expect(await act({ name: 'Ann Lee', op: 'send', text: '   ' })).toMatchObject({ success: false, error: 'Nothing to send' });
  await act({ name: 'Ann Lee', op: 'skip' });
  expect(await act({ name: 'Ann Lee', op: 'send', text: 'x' })).toMatchObject({ success: false, error: 'Already skipped' });
  expect(await act({ name: 'Bo Chen', op: 'undo' })).toMatchObject({ success: false });
});

test('a worker stopped mid-send leaves the item failed with a warning, not sent again blindly', async () => {
  seedStorage({ 'data.replyQueue': { items: { 'Ann Lee': item('Ann Lee', { status: 'sending', mode: 'send', text: 'Hi' }) } } });
  await initReplyQueue();
  expect(queue()['Ann Lee']).toMatchObject({ status: 'failed', failure: expect.stringMatching(/check the conversation/) });
});

test('Discard removes the entry: nothing on LinkedIn, nothing learned; a later prepare can add it fresh', async () => {
  expect(await act({ name: 'Ann Lee', op: 'discard' })).toEqual({ success: true });
  await afterUndoWindow();
  expect(queue()['Ann Lee']).toBeUndefined();
  expect(dispatchRun).not.toHaveBeenCalled();
  expect(feedback()).toEqual([]);
  // Not while it is being sent.
  await act({ name: 'Bo Chen', op: 'send', text: 'Hi' });
  expect(await act({ name: 'Bo Chen', op: 'discard' })).toMatchObject({ success: false });
});

describe('the "ready to review" notification', () => {
  beforeEach(() => { chrome.notifications.create.mockReset(); });
  test('says how many wait; nothing when none do', async () => {
    await notifyQueueReady();
    expect(chrome.notifications.create).toHaveBeenCalledWith(expect.stringMatching(/^reply-queue-/), expect.objectContaining({ message: expect.stringMatching(/^3 replies ready to review/) }));
    chrome.notifications.create.mockReset();
    seedStorage({ 'data.replyQueue': { items: { 'Ann Lee': item('Ann Lee', { status: 'sent' }) } } });
    await notifyQueueReady();
    expect(chrome.notifications.create).not.toHaveBeenCalled();
  });

  test('clicking it opens the Review Queue page', async () => {
    chrome.notifications.onClicked.clearListeners();
    chrome.runtime.getURL.mockImplementation(p => `chrome-extension://id/${p}`);
    chrome.tabs.query.mockResolvedValue([]);
    await initReplyQueue();
    chrome.notifications.onClicked.callListeners('reply-queue-123');
    await jest.advanceTimersByTimeAsync(0);
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'chrome-extension://id/queue.html' });
  });
});
