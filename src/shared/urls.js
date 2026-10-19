/**
 * URL helpers shared by the content script and the background.
 */

/**
 * True for https URLs on linkedin.com or a subdomain of it.
 * @param {string} url
 * @returns {boolean}
 */
export function isLinkedInUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname === 'linkedin.com' || u.hostname.endsWith('.linkedin.com'));
  } catch {
    return false;
  }
}
