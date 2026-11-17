/**
 * The reply-options dialog view: up to five drafts with confidence bars and
 * "Let me write my own reply"; picking one copies it into the editor and
 * records the pick; keys 1..6 pick; message text is shown, never run as HTML.
 */
import { showPrompt, removePanel, getPanelRootForTests } from '../src/ui/ai-panel.js';

jest.mock('../src/shared/trusted-event.js', () => ({ isUserGesture: () => true }));

const options = Array.from({ length: 6 }, (_, i) => ({ intent: `Intent ${i + 1}`, text: `Draft ${i + 1}`, confidence: [0.55, 0.2, 0.1, 0.1, 0.05, 0.01][i], why: `why ${i + 1}` }));
const open = (body) => showPrompt({
  title: 'Ann Lee',
  body: { __type: 'reply-options', name: 'Ann Lee', summary: 'Wants a call', messages: [{ sender: 'Ann Lee', text: '<img src=x onerror="window.__pwned=1">Hi' }], options, ...body },
  inputs: [{ name: 'replyText', value: options[0].text, multiline: true }, { name: 'replyChoice', hidden: true, value: '0' }],
  options: ['Send', 'Skip', 'Stop']
});
const panel = () => getPanelRootForTests().getElementById('li-bulk-ai-panel');

afterEach(() => removePanel());

test('shows at most five drafts with their confidence, plus "write my own"; the first starts picked', () => {
  open();
  const rows = [...panel().querySelectorAll('label[data-choice]')];
  expect(rows.map(r => r.dataset.choice)).toEqual(['0', '1', '2', '3', '4', 'own']);
  expect(rows[0].textContent).toMatch(/1\. Intent 1.*55%.*Draft 1/s);
  expect(panel().textContent).not.toContain('why 1'); // no reason line (Oct 31)
  expect(rows[5].textContent).toMatch(/6\. Let me write my own reply/);
  expect(panel().querySelector('[name="replyText"]').value).toBe('Draft 1');
  expect(panel().querySelector('[name="replyChoice"]').value).toBe('0');
});

test('picking a draft copies it into the editor; "own" empties it; the pick is returned', async () => {
  const result = open();
  panel().querySelector('input[value="2"]').click();
  expect(panel().querySelector('[name="replyText"]').value).toBe('Draft 3');
  panel().querySelector('input[value="own"]').click();
  expect(panel().querySelector('[name="replyText"]').value).toBe('');
  panel().querySelector('[name="replyText"]').value = 'My words';
  [...panel().querySelectorAll('button')].find(b => b.textContent === 'Send').click();
  expect(await result).toEqual({ option: 'Send', values: { replyText: 'My words', replyChoice: 'own' } });
});

test('number keys pick a draft', () => {
  open();
  const list = panel().querySelector('label[data-choice]').parentElement;
  list.dispatchEvent(new KeyboardEvent('keydown', { key: '4', bubbles: true }));
  expect(panel().querySelector('[name="replyChoice"]').value).toBe('3');
  expect(panel().querySelector('[name="replyText"]').value).toBe('Draft 4');
});

test('no drafts (AI failed): says why and starts on "write my own"', () => {
  open({ options: undefined, error: 'HTTP 401' });
  expect(panel().textContent).toMatch(/couldn't draft replies \(HTTP 401\)/);
  expect(panel().querySelector('[name="replyChoice"]').value).toBe('own');
  expect(panel().querySelector('[name="replyText"]').value).toBe('');
});

test('message text is shown as text, never run as HTML', () => {
  open();
  expect(panel().querySelector('img')).toBeNull();
  expect(panel().textContent).toContain('<img src=x');
  expect(window.__pwned).toBeUndefined();
});

test('no reply suggested: says so and starts on "write my own"', () => {
  open({ options: [], noReply: true });
  expect(panel().querySelector('[data-hint="no-reply"]').textContent).toMatch(/No reply suggested/);
  expect(panel().querySelector('[name="replyChoice"]').value).toBe('own');
});
