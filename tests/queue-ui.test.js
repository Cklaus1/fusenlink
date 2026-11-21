/**
 * @jest-environment jsdom
 */

/**
 * The Review Queue page: keyboard-first review of prepared replies.
 * A/Enter approves and sends (the editor's text), S skips, X archives,
 * 1-5 pick a draft, E edits and Ctrl+Enter sends from the editor, U undoes.
 * Each decision goes to the background as a replyQueueAction; the page then
 * moves to the next waiting conversation.
 */
import fs from 'fs';
import path from 'path';

Element.prototype.scrollIntoView = jest.fn();
const html = fs.readFileSync(path.resolve(__dirname, '../queue.html'), 'utf8');
const ITEMS = [
  { name: 'Cy Diaz', status: 'pending', starred: true, category: 'networking', summary: 'Heard your talk', time: '9:10 AM',
    options: [{ intent: 'Ask what', text: 'Appreciate you listening, what are you building in the accelerator?', confidence: 0.7 }, { intent: 'Thanks', text: 'Thanks, Cy', confidence: 0.2 }],
    messages: [{ sender: 'Cy Diaz', text: '<img src=x onerror="window.__pwned=1">Loved the talk' }] },
  { name: 'Ann Lee', status: 'pending', category: 'pitch', summary: 'Pitch', noReply: true, options: [], messages: [] },
  { name: 'Cold Co', status: 'archived', autoArchived: true, category: 'pitch', summary: 'Cold pitch', options: [], messages: [] }
];

let actions;
let items;
let page;
async function openPage() {
  document.documentElement.innerHTML = html.replace(/<script[^>]*><\/script>/, '');
  actions = [];
  items = JSON.parse(JSON.stringify(ITEMS));
  chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
    if (msg.action === 'getReplyQueue') return cb({ items, undoMs: 5000 });
    if (msg.action === 'replyQueueAction') {
      actions.push(msg);
      const it = items.find(i => i.name === msg.name);
      if (msg.op === 'undo') it.status = 'pending'; else if (msg.op === 'discard') items.splice(items.indexOf(it), 1); else it.status = msg.op === 'skip' ? 'skipped' : 'queued';
      return cb({ success: true });
    }
    cb && cb({});
  });
  let mod;
  jest.isolateModules(() => { mod = require('../src/ui/queue.js'); });
  await mod.init();
  page = mod;
  return mod;
}
const key = async (k, opts = {}, target = document.body) => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...opts }));
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise(r => setTimeout(r, 0));
};
const selected = () => document.querySelector('.row.sel')?.dataset.name;

afterEach(() => { page?.teardown(); chrome.runtime.sendMessage.mockReset(); });

test('lists the waiting conversations and opens the first with its top draft in the editor', async () => {
  await openPage();
  expect([...document.querySelectorAll('.row')].map(r => r.dataset.name)).toEqual(['Cy Diaz', 'Ann Lee', 'Cold Co']);
  expect(document.getElementById('count').textContent).toBe('2 waiting');
  expect(selected()).toBe('Cy Diaz');
  expect(document.getElementById('editor').value).toMatch(/what are you building in the accelerator/);
  expect(document.querySelector('.row .star')).not.toBeNull();
});

test('A approves and sends the editor text, then moves to the next', async () => {
  await openPage();
  await key('a');
  expect(actions).toEqual([expect.objectContaining({ action: 'replyQueueAction', name: 'Cy Diaz', op: 'send', text: 'Appreciate you listening, what are you building in the accelerator?', choice: '0' })]);
  expect(selected()).toBe('Ann Lee');
  expect(document.getElementById('toast').style.display).toBe('flex');
});

test('2 picks the second draft; an edit is what gets sent; Ctrl+Enter sends from the editor', async () => {
  await openPage();
  await key('2');
  const editor = document.getElementById('editor');
  expect(editor.value).toBe('Thanks, Cy');
  editor.value = 'Thanks, Cy! What are you building?';
  editor.dispatchEvent(new Event('input'));
  await key('Enter', { ctrlKey: true }, editor);
  expect(actions[0]).toMatchObject({ op: 'send', text: 'Thanks, Cy! What are you building?', choice: '1' });
});

test('typing in the editor never triggers the shortcut keys', async () => {
  await openPage();
  await key('s', {}, document.getElementById('editor'));
  await key('x', {}, document.getElementById('editor'));
  expect(actions).toEqual([]);
});

test('D discards', async () => {
  await openPage();
  await key('d');
  expect(actions[0]).toMatchObject({ name: 'Cy Diaz', op: 'discard' });
});

test('S skips, X archives', async () => {
  await openPage();
  await key('s');
  expect(actions[0]).toMatchObject({ name: 'Cy Diaz', op: 'skip' });
  await key('x');
  expect(actions[1]).toMatchObject({ name: 'Ann Lee', op: 'archive' });
});

test('U undoes the last send within the window and goes back to it', async () => {
  await openPage();
  await key('a');
  await key('u');
  expect(actions[1]).toMatchObject({ name: 'Cy Diaz', op: 'undo' });
  expect(selected()).toBe('Cy Diaz');
});

test('J/K move through the list', async () => {
  await openPage();
  await key('j');
  expect(selected()).toBe('Ann Lee');
  await key('k');
  expect(selected()).toBe('Cy Diaz');
});

test('message text is shown as text, never run as HTML', async () => {
  await openPage();
  expect(document.querySelector('#detail img')).toBeNull();
  expect(document.getElementById('detail').textContent).toContain('<img src=x');
  expect(window.__pwned).toBeUndefined();
});

test('a conversation with no reply suggested says so; A sends nothing', async () => {
  await openPage();
  await key('j');
  expect(selected()).toBe('Ann Lee');
  expect(document.querySelector('[data-name="Ann Lee"] .draft').textContent).toBe('No reply suggested');
  expect(document.querySelector('#detail [data-hint="no-reply"]')).not.toBeNull();
  await key('a');
  expect(actions).toEqual([]);
});

test('auto-archived conversations are listed as such, with how to undo it', async () => {
  await openPage();
  expect(document.querySelector('[data-name="Cold Co"] .badge.status').textContent).toBe('Auto-archived');
  document.querySelector('[data-name="Cold Co"]').click();
  expect(document.querySelector('#detail [data-hint="auto-archived"]').textContent).toMatch(/Archived filter/);
});
