/**
 * FL-10 (audit finding): a loop that only ever skips (bulk-connect stuck on
 * an email-required invite modal, re-collecting the same Connect buttons
 * each pass) must stop — skippedCount growing is not progress.
 */
import { PlaybookEngine } from '../src/content/engine.js';

test('a loop whose only change is skippedCount stops at the no-progress guard', async () => {
  const engine = new PlaybookEngine({ id: 'bc', version: 1, name: 'BC', urlPattern: 'x', settings: { delayMs: 1 }, steps: [
    { action: 'setVar', var: 'buttons', value: [1, 2, 3] },
    { action: 'loop', breakIf: '$stopRequested || $processedCount >= 50', steps: [
      { action: 'forEach', items: '$buttons', itemVar: 'b', steps: [
        { action: 'setVar', var: 'sent', value: false },
        { action: 'conditional', condition: '$sent', onTrue: [{ action: 'incrementVar', var: 'processedCount' }],
          onFalse: [{ action: 'incrementVar', var: 'skippedCount' }] }
      ] }
    ] }
  ] }, {});
  const result = await engine.run();
  expect(result.skippedCount).toBeLessThanOrEqual(3 * 21);
  expect(result.processedCount).toBe(0);
});
