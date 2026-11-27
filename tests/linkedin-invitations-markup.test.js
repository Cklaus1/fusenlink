/**
 * The invitation manager's markup as of Nov 27, 2026: Accept is a link
 * (<a aria-label="Accept Name’s invitation" href="https://www.linkedin.com/">)
 * handled by LinkedIn's script, Ignore is labelled "Ignore an invitation to
 * connect from Name", and the count reads "Focused 2" (no parentheses).
 * The old button selectors found none of it, so hourly runs accepted nobody.
 */
import { SelectorResolver } from '../src/content/selector-resolver.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';

const card = name => `<div class="ekfa"><div><p class="ekfb"><a href="/in/x/">${name}</a> wants to connect</p></div>
  <div><button aria-label="Ignore an invitation to connect from ${name}"><span class="ekfayq ekfkdr">Ignore</span></button>
  <a aria-label="Accept ${name}’s invitation" href="https://www.linkedin.com/"><span class="ekfayq ekfkdr">Accept</span></a></div></div>`;

let r;
beforeEach(() => {
  document.body.innerHTML = `<main>
    <div role="button" class="chip">Focused 2</div><div role="button" class="chip">Mutual Connections 1</div>
    ${card('Ann Lee')}${card('Bo Chen')}
    <section><h2>Suggestions for you</h2><div><p>Cy Diaz</p><button aria-label="Invite Cy Diaz to connect">Connect</button></div>
    <a aria-label="Accept the terms" href="/legal">Accept</a></section></main>`;
  r = new SelectorResolver(registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.invitations'));
});
afterEach(() => r.dispose());

test('Accept links are found, one per invitation, and nothing else labelled Accept', () => {
  expect(r.findAll('acceptButton').map(e => e.getAttribute('aria-label'))).toEqual(['Accept Ann Lee’s invitation', 'Accept Bo Chen’s invitation']);
});

test('Ignore controls are found, one per invitation', () => {
  expect(r.findAll('ignoreButton')).toHaveLength(2);
});

test('the invitations are counted (2), not the suggestions', () => {
  expect(r.count('invitationCard', 'invitationCardByButtons')).toBe(2);
});

test('the pending count is read from "Focused 2"', () => {
  const el = r.findOne('pendingCount');
  expect(el?.textContent).toBe('Focused 2');
});


describe('the "Take care when connecting" confirmation (Nov 27)', () => {
  // After Accept, LinkedIn opens a <dialog> asking to confirm; the invitation
  // is accepted only on its "Accept invite". Unanswered, the dialog covered
  // the page and every later click landed behind it.
  const { PlaybookEngine } = require('../src/content/engine.js');
  const { DEFAULT_PLAYBOOKS } = require('../src/defaults/playbooks.js');
  const { DEFAULT_FRAGMENTS } = require('../src/defaults/fragments.js');
  let accepted;

  function wire() {
    accepted = [];
    for (const a of document.querySelectorAll('a[aria-label^="Accept "]')) {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const cardEl = a.closest('.ekfa');
        const name = a.getAttribute('aria-label').replace(/^Accept (.*)’s invitation$/, '$1');
        if (document.querySelector('dialog')) return; // covered: nothing happens
        document.body.insertAdjacentHTML('beforeend', `<dialog open aria-labelledby="dialog-header"><h2 id="dialog-header">Take care when connecting</h2>
          <button class="v">View profile</button><button class="ok">Accept invite</button><button aria-label="Dismiss">x</button></dialog>`);
        document.querySelector('dialog .ok').addEventListener('click', () => {
          accepted.push(name); cardEl.remove(); document.querySelector('dialog').remove();
          const chip = document.querySelector('.chip'); chip.textContent = `Focused ${document.querySelectorAll('.ekfa').length}`;
        });
      });
    }
  }

  test('the selector finds "Accept invite" only when the dialog is open', () => {
    expect(r.findOne('acceptInviteConfirm')).toBeNull();
    document.body.insertAdjacentHTML('beforeend', '<dialog open><button>View profile</button><button>Accept invite</button></dialog>');
    expect(r.findOne('acceptInviteConfirm')?.textContent).toBe('Accept invite');
  });

  test('accept-invites confirms each one and accepts both', async () => {
    Element.prototype.scrollIntoView = jest.fn();
    wire();
    chrome.runtime.sendMessage.mockImplementation((msg, cb) => cb && cb({ success: true }));
    const pb = DEFAULT_PLAYBOOKS['accept-invites'];
    const engine = new PlaybookEngine({ ...pb, settings: { ...pb.settings, delayMs: 1, scrollRetries: 1 } },
      registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.invitations'), { delayMs: 1 }, { fragments: DEFAULT_FRAGMENTS });
    const result = await engine.run();
    expect(accepted).toEqual(['Ann Lee', 'Bo Chen']);
    expect(result.processedCount).toBe(2);
    expect(document.querySelector('dialog')).toBeNull();
    chrome.runtime.sendMessage.mockReset();
  }, 60000);
});
