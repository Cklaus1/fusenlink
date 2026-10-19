/**
 * The selector resolver never returns FusenLink's own UI as a target.
 * Regression: FL-51 gave the injected "Accept All" button the aria-label
 * "FusenLink: Accept All"; acceptButton's ariaLabel strategy ('accept')
 * then matched it once the real invitations were gone, and accept-invites
 * clicked its own (inert) button forever.
 */
import { SelectorResolver } from '../src/content/selector-resolver.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor } from '../src/shared/registries.js';
import { injectButtons, removeAllButtons } from '../src/ui/button-injector.js';
import { PlaybookEngine } from '../src/content/engine.js';

afterEach(() => { removeAllButtons(); document.body.innerHTML = ''; });

test('acceptButton does not match the injected "Accept All" button', () => {
  window.history.pushState({}, '', '/mynetwork/invitation-manager/');
  document.body.innerHTML = '<main><ul></ul></main>';
  injectButtons({ 'accept-invites': { id: 'accept-invites', name: 'A', buttonLabel: 'Accept All', urlPattern: 'invitation-manager' } }, {}, () => {});
  const resolver = new SelectorResolver(registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.invitations'));
  expect(resolver.findAll('acceptButton')).toEqual([]);
});

test('CSS lookups (interactive mode) skip FusenLink UI too', async () => {
  document.body.innerHTML = '<div data-playbook-injected="true"><button class="go">Ours</button></div><button class="go">Theirs</button>';
  const engine = new PlaybookEngine({ id: 't', version: 1, name: 'T', urlPattern: 'x',
    steps: [{ action: 'findAll', selector: 'button.go', var: 'b' }], settings: {} }, {});
  await engine.run();
  expect(engine.vars.b.map(el => el.textContent)).toEqual(['Theirs']);
});
