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

/**
 * Optional host-permission pattern for a custom AI gateway base URL: the
 * gateway's host on its scheme, any port (Chrome match patterns without a
 * port match all ports), e.g. http://100.83.207.2:3456/v1 → http://100.83.207.2/*.
 * A subset of the manifest's optional `http://*\/*` / `https://*\/*`, so it can
 * be requested — and it grants that one host, not every site.
 * @param {string} baseUrl
 * @returns {string|null} null for unparsable or non-http(s) URLs
 */
export function hostPermissionPattern(baseUrl) {
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return null;
  }
}

// Hosted AI APIs: need an API key, and don't need an optional host grant.
const CLOUD_HOST_RE = /(^|\.)(openai\.com|anthropic\.com|openrouter\.ai|nvidia\.com)$/;

/**
 * Is this baseUrl one of the hosted AI APIs?
 * @param {string} url
 * @returns {boolean}
 */
export function isCloudHost(url) {
  try {
    return CLOUD_HOST_RE.test(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}
