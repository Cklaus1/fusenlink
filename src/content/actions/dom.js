/**
 * DOM engine actions: find, click, scroll, wait, navigation, security.
 */
import * as DomOps from '../dom-ops.js';
import { isExtensionUI } from '../../shared/dom.js';
import { sendMessage } from '../../shared/storage.js';
import { MSG } from '../../shared/messages.js';

/**
 * Resolver options from a step's scope / text / scopeElement fields.
 * Returns null when scopeElement is given but resolves to nothing — a
 * scoped lookup must never silently widen to the whole page (that is how
 * a comment drafted for one post got typed into another).
 */
export function lookupOptions(step, engine) {
  const opts = {};
  if (step.scope) opts.scope = step.scope;
  if (step.text) opts.text = engine._resolve(step.text);
  if (step.scopeElement) {
    const el = engine._resolve(step.scopeElement);
    if (!el || typeof el.querySelectorAll !== 'function') return null;
    opts.scopeElement = el;
  }
  return opts;
}

/**
 * A step's `selector` is a registry key; a string that isn't one is
 * treated as a CSS selector (interactive mode's AI can't know the registry
 * keys, and its prompt offers "registry key or CSS"). Invalid CSS → none.
 */
function queryCss(selector, opts) {
  const root = opts.scopeElement || document;
  try {
    return Array.from(root.querySelectorAll(selector)).filter(el => !isExtensionUI(el));
  } catch {
    return [];
  }
}

function isRegistryKey(engine, key) {
  return !!(engine.resolver.registry && Object.prototype.hasOwnProperty.call(engine.resolver.registry, key));
}

export function find(step, engine) {
  const opts = lookupOptions(step, engine);
  if (!opts) { engine.vars[step.var] = null; return; }
  engine.vars[step.var] = isRegistryKey(engine, step.selector)
    ? engine.resolver.findOne(step.selector, opts)
    : (queryCss(step.selector, opts)[0] || null);
}

export function findAll(step, engine) {
  const opts = lookupOptions(step, engine);
  if (!opts) { engine.vars[step.var] = []; return; }
  engine.vars[step.var] = isRegistryKey(engine, step.selector)
    ? engine.resolver.findAll(step.selector, opts)
    : queryCss(step.selector, opts);
}

export function click(step, engine) {
  let el = engine._resolve(step.element);
  // A literal string (not a $var) is a CSS selector.
  if (typeof el === 'string') el = queryCss(el, {})[0] || null;
  const clicked = el ? DomOps.click(el) : false;
  // `var` records whether the click landed (e.g. to count real results).
  if (step.var) engine.vars[step.var] = clicked;
  // A required click (e.g. Send/Post) that hits nothing must fail the run,
  // not let the playbook log success. Optional clicks stay best-effort
  // (LinkedIn re-renders can detach a button mid-loop). In interactive mode
  // every click is required, so the AI hears that it missed.
  if (!clicked && (step.required || engine.playbook.trustLevel === 'interactive')) {
    throw new Error(`click: required element ${typeof step.element === 'string' ? step.element : ''} not found or no longer on the page`);
  }
}

export async function wait(step, engine) {
  const raw = engine._resolve(step.ms);
  let ms = Number(raw);
  if (!Number.isFinite(ms)) {
    // A typo'd or string delay used to mean "no wait" — between bulk clicks
    // on LinkedIn. Fall back to the playbook's delay instead (AR-18).
    const fallback = Number(engine.settings?.delayMs);
    ms = Number.isFinite(fallback) ? fallback : 0;
    engine._trace?.('warn', { action: 'wait', message: `ms ${JSON.stringify(raw)} is not a number; waiting ${ms} ms (settings.delayMs)` });
  }
  if (ms <= 0) return;
  // Poll in 250ms chunks so engine.stopRequested can interrupt long waits
  const chunkMs = 250;
  let waited = 0;
  while (waited < ms && !engine.stopRequested) {
    const remaining = ms - waited;
    await DomOps.delay(Math.min(chunkMs, remaining));
    waited += chunkMs;
  }
}

export function scroll(step) {
  DomOps.scroll(step.direction || 'bottom');
}

export function scrollIntoView(step, engine) {
  const el = engine._resolve(step.element);
  if (el) DomOps.scrollIntoView(el);
}

export function countElements(step, engine) {
  engine.vars[step.var] = engine.resolver.count(step.selector, step.fallbackKey);
}

export async function checkSecurity(step, engine, Overlay) {
  await DomOps.checkSecurity(engine.resolver, {
    updateStatus: (msg) => Overlay.updateStatus(msg),
    updateProgress: () => Overlay.updateProgress(
      engine.vars.processedCount || 0,
      engine.vars.totalCount || 0,
      engine.getElapsedSeconds()
    ),
    isStopRequested: () => engine.stopRequested,
    requestStop: () => engine.stop(),
    processedCount: engine.vars.processedCount || 0,
    totalCount: engine.vars.totalCount || 0,
    startTime: engine.startTime
  });
}

export async function dismissModal(step, engine) {
  await DomOps.dismissModal(engine.resolver);
}

export async function handleInviteModal(step, engine) {
  const sent = await DomOps.handleInviteModal(engine.resolver);
  if (step.var) engine.vars[step.var] = sent;
}

export function dismissDropdown() {
  DomOps.dismissDropdown();
}

export async function navigateNext(step, engine) {
  const result = await DomOps.navigateNext(engine.resolver);
  if (step.var) engine.vars[step.var] = result;
}

export async function waitForNew(step, engine) {
  const found = await DomOps.waitForNew(engine.resolver, step.selector, {
    maxAttempts: engine._resolve(step.maxAttempts) || 8,
    intervalMs: engine._resolve(step.intervalMs) || 300,
    fallbackKey: step.fallbackKey,
    isStopRequested: () => engine.stopRequested
  });
  if (step.var) engine.vars[step.var] = found;
}

export async function waitForElement(step, engine) {
  const found = await DomOps.waitForElement(engine.resolver, step.selector, {
    maxAttempts: engine._resolve(step.maxAttempts) || 15,
    intervalMs: engine._resolve(step.intervalMs) || 500,
    isStopRequested: () => engine.stopRequested
  });
  if (step.var) engine.vars[step.var] = found;
}

export async function verifyDropdown(step, engine) {
  const btn = engine._resolve(step.element);
  const key = step.verificationKey || step.selector;
  const result = await DomOps.verifyDropdownContains(btn, engine.resolver, key);
  if (step.var) engine.vars[step.var] = result;
}

/**
 * Make sure this page is the visible tab — LinkedIn renders menus and
 * dropdowns only in a visible tab; in a background tab they "open" empty
 * (seen live on 2026-10-20: pull-unread left 18 conversations read). With
 * `focus`, asks the background to bring this tab and its window to the
 * front first. `var` gets true when the page is visible.
 */
export async function ensureVisible(step, engine) {
  const isVisible = () => document.visibilityState === 'visible';
  let visible = isVisible();
  if (!visible && engine._resolve(step.focus)) {
    await sendMessage({ action: MSG.FOCUS_TAB });
    for (let i = 0; i < 10 && !(visible = isVisible()); i++) await DomOps.delay(200);
  }
  if (step.var) engine.vars[step.var] = visible;
}
