/**
 * Tests for src/shared/urls.js (FL-05 LinkedIn-only navigation, FL-09 host permission).
 */
import { isLinkedInUrl, hostPermissionPattern } from '../src/shared/urls.js';

test.each([
  ['https://www.linkedin.com/in/jane/', true],
  ['https://linkedin.com/', true],
  ['https://lnkd.linkedin.com/x', true],
  ['http://www.linkedin.com/', false],
  ['https://linkedin.com.evil.example/', false],
  ['https://evillinkedin.com/', false],
  ['javascript:alert(1)', false],
  ['not a url', false]
])('isLinkedInUrl(%s) = %s', (url, expected) => {
  expect(isLinkedInUrl(url)).toBe(expected);
});

test.each([
  ['http://100.83.207.2:3456/v1', 'http://100.83.207.2/*'],
  ['https://gateway.example.com/v1', 'https://gateway.example.com/*'],
  ['http://localhost:11434/v1', 'http://localhost/*'],
  ['ftp://x/', null],
  ['garbage', null]
])('hostPermissionPattern(%s) = %s — one host, never a wildcard host', (url, expected) => {
  expect(hostPermissionPattern(url)).toBe(expected);
});
