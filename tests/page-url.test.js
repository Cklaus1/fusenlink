/**
 * @jest-environment-options {"url": "https://www.linkedin.com/messaging/thread/abc123/"}
 */

/**
 * FL-52: playbooks can read the current page URL as $pageUrl (draft-reply
 * stored threadUrl from a nonexistent $location.href, always empty).
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';

test('$pageUrl holds the page URL at run start', async () => {
  const engine = new PlaybookEngine({ id: 't', version: 1, name: 'T', urlPattern: 'x',
    steps: [{ action: 'setVar', var: 'u', value: '$pageUrl' }], settings: {} }, {});
  await engine.run();
  expect(engine.vars.u).toBe('https://www.linkedin.com/messaging/thread/abc123/');
});

test('no shipped playbook references the nonexistent $location', () => {
  expect(JSON.stringify(DEFAULT_PLAYBOOKS)).not.toMatch(/\$location\b/);
});
