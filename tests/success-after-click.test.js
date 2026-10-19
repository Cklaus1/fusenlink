/**
 * FL-11 (review): a playbook must not report success for a click that hit
 * nothing. Any click followed in the same step list by counting
 * (processedCount) or recording (storeData) must be `required: true` or
 * record whether it landed (`var`).
 */
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_FRAGMENTS } from '../src/defaults/fragments.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';
import { PlaybookEngine } from '../src/content/engine.js';
import * as aiPanel from '../src/ui/ai-panel.js';

const countsSuccess = (s) =>
  (s.action === 'setVar' && s.var === 'processedCount') ||
  (s.action === 'incrementVar' && s.var === 'processedCount') ||
  s.action === 'storeData';

function unguardedClicks(steps, where, out) {
  (steps || []).forEach((s, i) => {
    if (s.action === 'click' && !s.required && !s.var && steps.slice(i + 1).some(countsSuccess)) {
      out.push(`${where}[${i}] click ${s.element}`);
    }
    for (const k of ['steps', 'onTrue', 'onFalse']) unguardedClicks(s[k], `${where}[${i}].${k}`, out);
  });
  return out;
}

test('no shipped playbook or fragment counts a click it never checked', () => {
  const found = [];
  for (const [id, pb] of Object.entries(DEFAULT_PLAYBOOKS)) unguardedClicks(pb.steps, id, found);
  for (const [n, f] of Object.entries(DEFAULT_FRAGMENTS)) unguardedClicks(f.steps, `fragment:${n}`, found);
  expect(found).toEqual([]);
});

test('draft-reply on a thread with no Send button ends in an error, records nothing', async () => {
  document.body.innerHTML = '<main><div class="msg-s-message-list"><p class="msg-s-event-listitem__body">Hey, are you free Tuesday?</p></div>' +
    '<div class="msg-form__contenteditable" contenteditable="true" role="textbox"></div></main>';
  const stored = [];
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'aiRequest') return cb && cb({ parsed: { options: [{ tone: 'friendly', text: 'Yes!' }, { tone: 'pro', text: 'Yes.' }] } });
    if (msg.action === 'storeData') stored.push(msg);
    if (cb) cb({ success: true });
  });
  jest.spyOn(aiPanel, 'showPrompt').mockImplementation(async (p) => (p.title === 'Confirm Action' ? 'Approve all' : (p.options || [])[0]));
  const pb = DEFAULT_PLAYBOOKS['draft-reply'];
  const result = await new PlaybookEngine(pb, registryFor(DEFAULT_SELECTOR_REGISTRIES, pb.selectors), { delayMs: 1 }).run();
  jest.restoreAllMocks();
  chrome.runtime.sendMessage.mockReset();
  expect(stored).toEqual([]);
  expect(result.processedCount).toBe(0);
});
