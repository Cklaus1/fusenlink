/**
 * Shared DOM helpers used by both content-script modules.
 */

/**
 * Determine if an element is visually rendered.
 *
 * Tries computed style first (catches display:none, visibility:hidden, opacity:0
 * regardless of position), then layout rect (correctly handles position:fixed
 * elements whose offsetParent is null). Falls back to offsetParent for jsdom
 * and other layout-less environments.
 *
 * @param {Element|null} el
 * @returns {boolean}
 */
export function isVisible(el) {
  if (!el) return false;

  const cs = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
  if (cs && cs.display) {
    if (cs.display === 'none') return false;
    if (cs.visibility === 'hidden') return false;
    if (cs.opacity === '0') return false;
  }

  const rect = el.getBoundingClientRect();
  if (rect.width !== 0 || rect.height !== 0) return true;

  // Layout unavailable (jsdom) — coarse fallback.
  return el.offsetParent !== null;
}

// Everything FusenLink renders into a page: injected button containers, the
// approval dialog host, the progress overlay and any li-bulk-* element.
const EXTENSION_UI_SELECTOR = '[data-playbook-injected], [data-fusenlink-ui], [id^="li-bulk-"], [class*="li-bulk-"]';

/**
 * Is `el` part of FusenLink's own UI? Such elements must never be a
 * playbook target (e.g. "FusenLink: Accept All" matching acceptButton's
 * aria-label strategy made accept-invites click its own button forever).
 * @param {Element} el
 * @returns {boolean}
 */
export function isExtensionUI(el) {
  return !!(el && typeof el.closest === 'function' && el.closest(EXTENSION_UI_SELECTOR));
}
