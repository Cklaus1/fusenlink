/**
 * @jest-environment node
 */

/** AR-32: launch-chrome's DevTools port is configurable and checked. */
const net = require('net');
const { cdpPort, isPortFree } = require('../scripts/cdp-port.js');

test('FUSENLINK_CDP_PORT overrides 9222; nonsense falls back', () => {
  expect(cdpPort({})).toBe(9222);
  expect(cdpPort({ FUSENLINK_CDP_PORT: '9333' })).toBe(9333);
  expect(cdpPort({ FUSENLINK_CDP_PORT: 'abc' })).toBe(9222);
});

test('a taken port is detected', async () => {
  const s = net.createServer();
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  expect(await isPortFree(port)).toBe(false);
  await new Promise(r => s.close(r));
  expect(await isPortFree(port)).toBe(true);
});
