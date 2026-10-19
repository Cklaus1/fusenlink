/**
 * @jest-environment node
 */
/**
 * FL-56: the extension doesn't expose its bundles to LinkedIn pages.
 */
const manifest = require('../manifest.json');

test('no web_accessible_resources: page scripts cannot fetch extension bundles', () => {
  expect(manifest.web_accessible_resources).toBeUndefined();
});
