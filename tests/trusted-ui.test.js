/**
 * FL-06: FusenLink's injected buttons and dialog ignore script-generated
 * clicks, and the dialog is unreachable from page scripts (closed shadow root).
 * Uses the real isUserGesture (no mock): jsdom events are untrusted, exactly
 * like element.click() from LinkedIn's page JS.
 */
import { injectButtons, removeAllButtons } from '../src/ui/button-injector.js';
import { showPrompt, removePanel, getPanelRootForTests } from '../src/ui/ai-panel.js';
import { isUserGesture } from '../src/shared/trusted-event.js';

afterEach(() => {
  removeAllButtons();
  removePanel();
  document.body.innerHTML = '';
});

test('isUserGesture accepts only trusted events', () => {
  expect(isUserGesture(new MouseEvent('click'))).toBe(false);
  expect(isUserGesture({ isTrusted: true })).toBe(true);
  expect(isUserGesture(null)).toBe(false);
});

test('a script .click() on an injected playbook button does not run it', () => {
  window.history.pushState({}, '', '/mynetwork/invitation-manager/');
  const onRun = jest.fn();
  injectButtons({
    'accept-invites': { id: 'accept-invites', name: 'Accept', buttonLabel: 'Accept All', urlPattern: 'invitation-manager' }
  }, {}, onRun);
  const btn = [...document.querySelectorAll('button')].find(b => b.textContent === 'Accept All');
  expect(btn).toBeTruthy();
  btn.click();
  btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  expect(onRun).not.toHaveBeenCalled();
});

test('the dialog is a closed shadow root and ignores script clicks', async () => {
  let settled = false;
  const p = showPrompt({ title: 'Review before sending', body: 'x', options: ['Send', 'Cancel'] }).then(v => { settled = v; });
  const host = document.querySelector('[data-fusenlink-ui="dialog"]');
  expect(host.getAttribute('role')).toBe('dialog');
  expect(host.getAttribute('aria-label')).toBe('Review before sending');
  expect(host.shadowRoot).toBeNull(); // closed: page scripts get null
  expect(document.querySelectorAll('button')).toHaveLength(0);

  const send = [...getPanelRootForTests().querySelectorAll('button')].find(b => b.textContent === 'Send');
  send.click();
  await new Promise(r => setTimeout(r, 0));
  expect(settled).toBe(false);
  expect(document.querySelector('[data-fusenlink-ui="dialog"]')).not.toBeNull();
  removePanel();
  void p;
});

test('focus starts on the first field, or the primary button', () => {
  showPrompt({ title: 't', body: '', options: ['OK', 'Cancel'], inputs: [{ name: 'a' }] });
  expect(getPanelRootForTests().activeElement?.name).toBe('a');
  removePanel();
  showPrompt({ title: 't', body: '', options: ['OK', 'Cancel'] });
  expect(getPanelRootForTests().activeElement?.textContent).toBe('OK');
});
