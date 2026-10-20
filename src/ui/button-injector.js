/**
 * ButtonInjector — dynamically injects action buttons based on active playbooks.
 * Replaces the hardcoded addButtons() and addSearchButton() from content.js.
 */

import { EXTENSION_UI_CLASSES } from '../shared/constants.js';
import { isUserGesture } from '../shared/trusted-event.js';

// Which content-script copy made a button. After an extension reload the
// page can hold buttons from the old, orphaned copy (they can't reach the
// extension any more): a copy replaces buttons it didn't make and removes
// only its own (SU-02).
const INSTANCE = Math.random().toString(36).slice(2, 10);
const INSTANCE_ATTR = 'data-fl-instance';
const own = `[${INSTANCE_ATTR}="${INSTANCE}"]`;

/** Remove injected containers made by another (orphaned) content script copy. */
function removeForeign(selector) {
  document.querySelectorAll(selector).forEach((el) => {
    const container = el.closest('[data-playbook-injected]') || el;
    if (container.getAttribute(INSTANCE_ATTR) !== INSTANCE) container.remove();
  });
}

/**
 * Inject buttons for matching playbooks on the current page.
 * @param {Object} playbooks - All loaded playbooks
 * @param {Object} settings - User settings (for maxInvites display)
 * @param {Function} onRunPlaybook - Callback: (playbookId) => void
 */
export function injectButtons(playbooks, settings, onRunPlaybook) {
  const url = window.location.href;

  // Group matching playbooks by selector registry for invitation-style grouping
  const invitationPlaybooks = [];

  for (const [id, playbook] of Object.entries(playbooks)) {
    let pattern;
    try {
      pattern = new RegExp(playbook.urlPattern);
    } catch {
      console.warn(`ButtonInjector: invalid urlPattern for "${id}":`, playbook.urlPattern);
      continue;
    }
    if (!pattern.test(url)) continue;
    // Escape the id: a quote in one playbook's id made querySelector throw
    // and stopped injection for every playbook.
    const byId = `[data-playbook-id="${cssEscape(id)}"]`;
    removeForeign(byId);
    if (document.querySelector(`${byId}${own}, ${own} ${byId}`)) continue;

    if (playbook.selectors === 'linkedin.invitations') {
      invitationPlaybooks.push(playbook);
    } else if (playbook.buttonLabel) {
      // Generic single-button injection for any playbook with a buttonLabel
      injectGenericButton(playbook, settings, onRunPlaybook);
    }
  }

  // Invitation playbooks get grouped into a single container
  if (invitationPlaybooks.length > 0) {
    injectInvitationButtons(invitationPlaybooks, onRunPlaybook);
  }
}

/**
 * Remove all injected buttons and the stack container if empty.
 */
export function removeAllButtons() {
  // Only this copy's buttons: another copy's are its own to manage.
  const containers = document.querySelectorAll(`[data-playbook-injected]${own}`);
  containers.forEach(el => el.remove());
  const stack = document.getElementById('li-bulk-button-stack');
  const menu = stack?.querySelector('[data-fl-menu]');
  if (stack && (!menu || menu.children.length === 0)) stack.remove();
}

/**
 * Inject grouped buttons for invitation manager playbooks.
 * @param {Object[]} playbooks - Array of invitation playbooks
 * @param {Function} onRunPlaybook
 */
function injectInvitationButtons(playbooks, onRunPlaybook) {
  removeForeign(`.${EXTENSION_UI_CLASSES.ACTION_BUTTONS}`);
  if (document.querySelector(`.${EXTENSION_UI_CLASSES.ACTION_BUTTONS}${own}`)) return;

  const container = document.createElement('div');
  container.className = EXTENSION_UI_CLASSES.ACTION_BUTTONS;
  container.setAttribute('data-playbook-injected', 'true');
  container.setAttribute(INSTANCE_ATTR, INSTANCE);
  container.setAttribute('data-playbook-id', playbooks[0].id);
  Object.assign(container.style, {
    display: 'flex',
    gap: '12px',
    padding: '12px',
    backgroundColor: 'white',
    borderRadius: '8px',
    boxShadow: '0 2px 10px rgba(0, 0, 0, 0.15)',
    border: '1px solid #e0e0e0'
  });

  for (const playbook of playbooks) {
    const label = playbook.buttonLabel || playbook.name;
    const btn = createStyledButton(label);
    btn.setAttribute('data-playbook-id', playbook.id);
    btn.addEventListener('click', (e) => {
      // Ignore script-generated clicks (page JS calling .click()).
      if (isUserGesture(e)) onRunPlaybook(playbook.id);
    });
    container.appendChild(btn);
  }

  getOrCreateStack().appendChild(container);
}

/**
 * The FusenLink launcher: one small button in the page margin that opens a
 * menu holding this page's actions. A stack of always-visible buttons
 * covered LinkedIn's inbox list and filters (seen in a screenshot,
 * 2026-10-20). Returns the menu element buttons go into.
 * @returns {HTMLDivElement}
 */
function getOrCreateStack() {
  let stack = document.getElementById('li-bulk-button-stack');
  // A launcher left by another (orphaned) content-script copy is replaced.
  if (stack && stack.getAttribute(INSTANCE_ATTR) !== INSTANCE) { stack.remove(); stack = null; }
  if (stack) return stack.querySelector('[data-fl-menu]');

  stack = document.createElement('div');
  stack.id = 'li-bulk-button-stack';
  stack.setAttribute(INSTANCE_ATTR, INSTANCE);
  Object.assign(stack.style, {
    position: 'fixed',
    top: '72px',
    left: '8px',
    zIndex: '1000',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: '6px'
  });

  const launcher = document.createElement('button');
  launcher.setAttribute('data-fl-launcher', '');
  launcher.textContent = 'FL';
  launcher.title = 'FusenLink actions';
  launcher.setAttribute('aria-label', 'FusenLink actions');
  launcher.setAttribute('aria-haspopup', 'menu');
  launcher.setAttribute('aria-expanded', 'false');
  Object.assign(launcher.style, {
    width: '36px', height: '36px', borderRadius: '50%', border: 'none',
    backgroundColor: '#0a66c2', color: 'white', fontWeight: 'bold', fontSize: '13px',
    cursor: 'pointer', boxShadow: '0 2px 5px rgba(0,0,0,0.25)'
  });

  const menu = document.createElement('div');
  menu.setAttribute('data-fl-menu', '');
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  Object.assign(menu.style, { display: 'flex', flexDirection: 'column', gap: '8px' });

  const setOpen = (open) => {
    menu.hidden = !open;
    menu.style.display = open ? 'flex' : 'none';
    launcher.setAttribute('aria-expanded', String(open));
  };
  setOpen(false);
  launcher.addEventListener('click', (e) => {
    // Ignore script-generated clicks (page JS calling .click()).
    if (isUserGesture(e)) setOpen(menu.hidden);
  });
  // Choosing an action closes the menu.
  menu.addEventListener('click', (e) => { if (e.target.closest('button')) setOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setOpen(false); });

  stack.appendChild(launcher);
  stack.appendChild(menu);
  document.body.appendChild(stack);
  return menu;
}

/**
 * Inject a single button for any playbook that has a buttonLabel.
 * Generic — works for search, profile, messaging, connections, or any future page.
 * @param {Object} playbook
 * @param {Object} settings
 * @param {Function} onRunPlaybook
 */
function injectGenericButton(playbook, settings, onRunPlaybook) {
  const wrapper = document.createElement('div');
  wrapper.setAttribute('data-playbook-injected', 'true');
  wrapper.setAttribute(INSTANCE_ATTR, INSTANCE);
  wrapper.setAttribute('data-playbook-id', playbook.id);
  Object.assign(wrapper.style, {
    padding: '8px',
    backgroundColor: 'white',
    boxShadow: '0 2px 5px rgba(0,0,0,0.2)',
    borderRadius: '8px',
    border: '1px solid #e0e0e0'
  });

  // Build label — substitute maxInvites if the label contains a placeholder
  let label = playbook.buttonLabel;
  if (label && label.includes('\u2264')) {
    const max = settings.maxInvites ?? playbook.settings?.maxItems ?? 50;
    label = label.replace(/\u2264\s*\d*/, `\u2264 ${max}`);
  }

  const btn = createStyledButton(label || playbook.name);
  btn.style.whiteSpace = 'nowrap';
  btn.addEventListener('click', (e) => {
    // Ignore script-generated clicks (page JS calling .click()).
    if (isUserGesture(e)) onRunPlaybook(playbook.id);
  });

  wrapper.appendChild(btn);
  getOrCreateStack().appendChild(wrapper);
}

/**
 * Create a LinkedIn-styled button.
 * @param {string} text
 * @returns {HTMLButtonElement}
 */
function createStyledButton(text) {
  const btn = document.createElement('button');
  btn.textContent = text;
  // Say whose button this is: it sits inside LinkedIn's UI and copies its style.
  btn.title = `FusenLink: ${text}`;
  btn.setAttribute('aria-label', `FusenLink: ${text}`);
  Object.assign(btn.style, {
    backgroundColor: '#0a66c2',
    color: 'white',
    border: 'none',
    borderRadius: '24px',
    padding: '8px 16px',
    fontWeight: 'bold',
    fontSize: '14px',
    cursor: 'pointer',
    transition: 'background-color 0.2s'
  });

  btn.addEventListener('mouseover', () => { btn.style.backgroundColor = '#084d93'; });
  btn.addEventListener('mouseout', () => { btn.style.backgroundColor = '#0a66c2'; });

  return btn;
}

function cssEscape(value) {
  if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(value);
  return String(value).replace(/["\\]/g, '\\$&');
}
