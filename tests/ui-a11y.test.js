/**
 * FL-51: UI robustness and accessibility fixes.
 */
import { injectButtons, removeAllButtons } from '../src/ui/button-injector.js';
import { showPrompt, removePanel, getPanelRootForTests } from '../src/ui/ai-panel.js';

// jsdom can't produce trusted keyboard/click events (see trusted-ui.test.js
// for the real check).
jest.mock('../src/shared/trusted-event.js', () => ({ isUserGesture: () => true }));

afterEach(() => {
  removeAllButtons();
  removePanel();
  document.body.innerHTML = '';
});

describe('button injector', () => {
  test('a playbook id with a quote does not break injection for the others', () => {
    window.history.pushState({}, '', '/messaging/');
    const pbs = {
      'odd"id': { id: 'odd"id', name: 'Odd', buttonLabel: 'Odd', urlPattern: 'messaging' },
      'message-person': { id: 'message-person', name: 'Message', buttonLabel: 'Message Someone', urlPattern: 'messaging' }
    };
    expect(() => injectButtons(pbs, {}, () => {})).not.toThrow();
    expect([...document.querySelectorAll('button')].map(b => b.textContent)).toEqual(expect.arrayContaining(['Odd', 'Message Someone']));
  });

  test('injected buttons are labeled as FusenLink, not LinkedIn UI', () => {
    window.history.pushState({}, '', '/messaging/');
    injectButtons({ 'message-person': { id: 'message-person', name: 'M', buttonLabel: 'Message Someone', urlPattern: 'messaging' } }, {}, () => {});
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent === 'Message Someone');
    expect(btn.getAttribute('aria-label')).toBe('FusenLink: Message Someone');
    expect(btn.title).toBe('FusenLink: Message Someone');
  });
});

describe('dialog', () => {
  test('a prompt without options still renders (with OK) instead of crashing', async () => {
    const p = showPrompt({ title: 't', body: 'b' });
    const buttons = [...getPanelRootForTests().querySelectorAll('button')].map(b => b.textContent);
    expect(buttons).toEqual(['OK']);
    getPanelRootForTests().querySelector('button').click();
    await expect(p).resolves.toBe('OK');
  });

  test('Escape dismisses the dialog (resolves null, like closing it)', async () => {
    const p = showPrompt({ title: 't', body: 'b', options: ['Send', 'Cancel'], inputs: [{ name: 'm', value: 'x' }] });
    const host = document.querySelector('[data-fusenlink-ui="dialog"]');
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await expect(p).resolves.toEqual({ option: null, values: { m: 'x' } });
    expect(document.querySelector('[data-fusenlink-ui="dialog"]')).toBeNull();
  });
});

describe('popup tabs', () => {
  test('tabs are keyboard-operable and expose aria-selected', () => {
    document.body.innerHTML = `
      <div id="runningBanner"></div><span id="runningText"></span><button id="stopBtn"></button>
      <div id="aiBanner"></div><a id="settingsLink" href="#"></a><a id="setupAI" href="#"></a><span id="version"></span>
      <div class="tabs" role="tablist">
        <div class="tab active" data-tab="playbooks" role="tab" tabindex="0" aria-selected="true">P</div>
        <div class="tab" data-tab="history" role="tab" tabindex="0" aria-selected="false">H</div>
      </div>
      <div id="tab-playbooks" class="tab-content active"></div><div id="tab-history" class="tab-content"></div>
      <ul id="playbooks"></ul><div id="historyList"></div><div id="status"></div>`;
    chrome.runtime.getManifest = jest.fn(() => ({ version: 't' }));
    chrome.runtime.sendMessage.mockImplementation((m, cb) => cb && cb(null));
    chrome.tabs.query.mockImplementation((q, cb) => cb && cb([]));
    jest.isolateModules(() => { require('../src/ui/popup.js'); });
    const history = document.querySelector('[data-tab="history"]');
    history.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(history.getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('[data-tab="playbooks"]').getAttribute('aria-selected')).toBe('false');
    expect(document.getElementById('tab-history').classList.contains('active')).toBe(true);
    chrome.runtime.sendMessage.mockReset();
  });
});
