/**
 * Shared DOM helpers used by both content-script modules.
 */

/**
 * Is this a DOM node — from this window or a same-origin frame? Frame nodes
 * fail `instanceof Node` (another window's classes); LinkedIn's Messaging
 * renders in such a frame (2026-11).
 * @param {*} value
 */
export function isDomNode(value) {
  return !!value && typeof value === 'object' && typeof value.nodeType === 'number' && typeof value.nodeName === 'string';
}

/** A DOM element (nodeType 1), from any same-origin window. */
export function isDomElement(value) {
  return isDomNode(value) && value.nodeType === 1;
}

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

/**
 * Documents of LinkedIn's own frames (same origin, on linkedin.com), one
 * level down. LinkedIn's 2026-11 Messaging renders inside such a frame
 * (/preload/?_bprMode=vanilla); the content script runs only in the top
 * frame, so selectors look into these too. A frame counts when its src is
 * on linkedin.com and its document is readable (same origin); blank ad
 * frames (no src) and other sites are skipped.
 * @returns {Document[]}
 */
export function frameDocuments(doc = document) {
  const docs = [];
  for (const frame of doc.querySelectorAll('iframe')) {
    // The frame's own address: ad frames are blank (no src) and are skipped.
    const attr = frame.getAttribute('src');
    if (!attr) continue;
    let src;
    try { src = new URL(attr, doc.baseURI); } catch { continue; }
    if (src.protocol !== 'https:' || !/(^|\.)linkedin\.com$/i.test(src.hostname)) continue;
    let inner = null;
    try {
      inner = frame.contentDocument; // null when cross-origin
    } catch { /* cross-origin */ }
    if (inner?.documentElement) docs.push(inner);
  }
  return docs;
}
