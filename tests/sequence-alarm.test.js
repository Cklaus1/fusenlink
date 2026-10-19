/**
 * FL-19: the hourly sequence alarm only does housekeeping — no AI calls,
 * since nothing sends the drafted messages yet.
 */
jest.mock('../src/background/ai-client.js', () => ({
  chat: jest.fn().mockResolvedValue({ parsed: { message: 'AI text' } })
}));

import * as AI from '../src/background/ai-client.js';
import { initSequenceManager, processSequences } from '../src/background/sequence-manager.js';
import { seedStorage, storageSnapshot } from './helpers/storage-fake.js';

const past = new Date(Date.now() - 3600e3).toISOString();

function seed() {
  seedStorage({
    'data.sequences': { items: { s1: {
      id: 's1', status: 'active', goal: 'g',
      steps: [{ template: 'Hi {name}', aiType: 'personalize' }, { template: 'Bye', aiType: 'personalize' }],
      stats: { enrolled: 2, sent: 0, replied: 0, completed: 0 },
      contacts: {
        'https://www.linkedin.com/in/due/': { name: 'Due Person', status: 'active', currentStep: 0, nextMessageAt: past, messages: [] },
        'https://www.linkedin.com/in/done/': { name: 'Done Person', status: 'active', currentStep: 2, nextMessageAt: past, messages: [] }
      }
    } } }
  });
}

beforeEach(() => AI.chat.mockClear());

test('the hourly alarm reaps finished contacts and makes no AI calls', async () => {
  seed();
  chrome.alarms.onAlarm.clearListeners();
  initSequenceManager();
  await chrome.alarms.onAlarm.callListeners({ name: 'sequence-check' });
  for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0));
  expect(AI.chat).not.toHaveBeenCalled();
  const contacts = storageSnapshot()['data.sequences'].items.s1.contacts;
  expect(contacts['https://www.linkedin.com/in/done/'].status).toBe('completed');
});

test('an explicit processSequences() still personalizes due messages', async () => {
  seed();
  const ready = await processSequences();
  expect(AI.chat).toHaveBeenCalledTimes(1);
  expect(ready[0].messageText).toBe('AI text');
});
