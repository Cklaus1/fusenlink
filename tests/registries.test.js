/**
 * FL-42: shared selector entries live in one base registry merged under each
 * page registry; loadMoreButton only matches the list's "Load more" button.
 */
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';
import { registryFor, BASE_REGISTRY_KEY } from '../src/shared/registries.js';
import { SelectorResolver } from '../src/content/selector-resolver.js';

test('page registries get the base entries, page-specific entries win', () => {
  const regs = { [BASE_REGISTRY_KEY]: { version: 1, a: { strategies: [{ type: 'css', value: '.base' }] }, b: { strategies: [{ type: 'css', value: '.base-b' }] } },
    'linkedin.x': { version: 4, b: { strategies: [{ type: 'css', value: '.page-b' }] } } };
  const r = registryFor(regs, 'linkedin.x');
  expect(r.a.strategies[0].value).toBe('.base');
  expect(r.b.strategies[0].value).toBe('.page-b');
  expect(r.version).toBe(4);
});

test('shared entries are defined once (no identical copies across page registries)', () => {
  const shared = ['dismissButton', 'securityChallenge', 'securityMessage', 'messageInput', 'sendMessageButton'];
  for (const key of shared) {
    expect(DEFAULT_SELECTOR_REGISTRIES[BASE_REGISTRY_KEY][key]).toBeDefined();
    const copies = Object.entries(DEFAULT_SELECTOR_REGISTRIES).filter(([k, reg]) => k !== BASE_REGISTRY_KEY && reg[key]);
    expect(copies.map(([k]) => k)).toEqual([]);
  }
});

describe('loadMoreButton', () => {
  const resolver = () => new SelectorResolver(registryFor(DEFAULT_SELECTOR_REGISTRIES, 'linkedin.invitations'));

  test('ignores a "…show more" link inside an invitation message', () => {
    document.body.innerHTML = `<ul><li data-view-name="pending-invitation">Hi, I saw your post about X… <button>show more</button>
      <button data-view-name="invitation-action">Accept</button></li></ul>`;
    expect(resolver().findOne('loadMoreButton')).toBeNull();
  });

  test('finds the list Load more button', () => {
    document.body.innerHTML = '<ul></ul><button>Load more</button>';
    expect(resolver().findOne('loadMoreButton')?.textContent).toBe('Load more');
  });
});
