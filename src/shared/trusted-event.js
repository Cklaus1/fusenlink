/**
 * Was this event produced by the user (mouse/keyboard), not by a script?
 *
 * FusenLink's buttons and dialogs live inside linkedin.com, where LinkedIn's
 * own JS, third-party tags or an XSS can call element.click() or
 * dispatchEvent(). Those synthetic events have isTrusted === false; actions
 * that run playbooks or approve writes must ignore them.
 *
 * Kept as its own module so unit tests (jsdom can't create trusted events)
 * can replace it with jest.mock.
 * @param {Event} event
 * @returns {boolean}
 */
export function isUserGesture(event) {
  return !!event && event.isTrusted === true;
}
