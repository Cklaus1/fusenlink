/**
 * AI & data extraction engine actions.
 */
import * as DomOps from '../dom-ops.js';
import { sendMessage } from '../../shared/storage.js';
import { MSG } from '../../shared/messages.js';
import { showPrompt } from '../../ui/ai-panel.js';
import { isLinkedInUrl } from '../../shared/urls.js';
import { lookupOptions } from './dom.js';

export function extract(step, engine) {
  const data = {};
  const selectors = step.selectors || {};
  // A scope that resolves to nothing (e.g. the post re-rendered away) reads
  // nothing. Widening to the whole page extracted the first post on it, and
  // ai-comment drafted a comment for the wrong post (AR-19).
  const scoped = lookupOptions({ scopeElement: step.scopeElement }, engine);

  for (const [fieldName, fieldDef] of Object.entries(selectors)) {
    if (!scoped) {
      data[fieldName] = fieldDef.multiple ? [] : null;
      continue;
    }
    const opts = scoped.scopeElement ? { scopeElement: scoped.scopeElement } : {};
    if (fieldDef.multiple) {
      const elements = engine.resolver.findAll(fieldDef.selector, opts);
      data[fieldName] = elements.map(el => engine._extractAttribute(el, fieldDef.attribute));
    } else {
      const el = engine.resolver.findOne(fieldDef.selector, opts);
      data[fieldName] = el ? engine._extractAttribute(el, fieldDef.attribute) : null;
    }
  }

  if (step.var) engine.vars[step.var] = data;
}

export function extractAll(step, engine) {
  const containers = engine.resolver.findAll(step.containerSelector);
  // Optional cap: if step.limit is set, only extract the first N containers.
  // Used by inbox-analysis to keep the AI prompt small (top-N most recent
  // conversations) rather than classifying the entire 100+ inbox.
  const limit = engine._resolve(step.limit);
  const cap = (typeof limit === 'number' && limit > 0) ? Math.min(containers.length, limit) : containers.length;
  const items = [];

  for (let i = 0; i < cap; i++) {
    const container = containers[i];
    const item = {};
    for (const [fieldName, fieldDef] of Object.entries(step.fields || {})) {
      // Bug 10: support multi-value fields. Without this, multi-valued
      // LinkedIn data (e.g., a list of skills/positions per card) collapses
      // to the first match per field.
      if (fieldDef.multiple) {
        const els = engine.resolver.findAll(fieldDef.childSelector, { scopeElement: container });
        if (fieldDef.attribute === 'exists') {
          item[fieldName] = els.map(() => true);
        } else {
          item[fieldName] = els.map(el => engine._extractAttribute(el, fieldDef.attribute));
        }
      } else {
        const el = engine.resolver.findOne(fieldDef.childSelector, { scopeElement: container });
        if (fieldDef.attribute === 'exists') {
          item[fieldName] = el !== null;
        } else {
          item[fieldName] = el ? engine._extractAttribute(el, fieldDef.attribute) : null;
        }
      }
    }
    items.push(item);
  }

  if (step.var) engine.vars[step.var] = items;
}

export async function aiCall(step, engine, Overlay) {
  Overlay.updateStatus('Thinking...');
  const input = engine._resolve(step.input);
  const response = await sendMessage({
    action: MSG.AI_REQUEST,
    aiType: step.aiType,
    input,
    systemPrompt: step.systemPrompt,
    userContext: engine._resolve(step.userContext)
  });

  if (response?.error) {
    const isConnectionError = response.error.includes('ECONNREFUSED') ||
                              response.error.includes('abort') ||
                              response.error.includes('fetch');
    const hint = isConnectionError
      ? 'AI provider unreachable. Check Settings > AI Configuration.'
      : `AI error: ${response.error}`;
    Overlay.updateStatus(hint);
    console.error('aiCall error:', response.error);
    if (step.var) engine.vars[step.var] = { error: response.error };
    // Bug 1: a single AI hiccup in a forEach used to abort the entire bulk run.
    // Default behavior is now: throw OUTSIDE loops, swallow INSIDE loops so
    // bulk runs continue past transient errors. Authors can override:
    //   breakOnError: true  -> always throw
    //   breakOnError: false -> never throw
    const insideLoop = (engine._loopDepth || 0) > 0;
    const shouldThrow = step.breakOnError === true ||
                        (step.breakOnError !== false && !insideLoop);
    if (shouldThrow) {
      throw new Error(`aiCall failed: ${response.error}`);
    }
  } else if (step.var) {
    engine.vars[step.var] = response?.parsed || response?.content || response;
  }
}

export async function storeData(step, engine) {
  const data = engine._resolve(step.data);
  // Bug 23: tag each persisted item with the current engine runId so rows
  // can be correlated back to the engine run that created them. Both array
  // and object shapes are supported.
  const runId = engine && engine._runId ? engine._runId : null;
  let tagged = data;
  if (runId != null) {
    if (Array.isArray(data)) {
      tagged = data.map(item =>
        (item && typeof item === 'object' && !Array.isArray(item))
          ? { ...item, runId }
          : item
      );
    } else if (data && typeof data === 'object') {
      tagged = { ...data, runId };
    }
  }
  await sendMessage({
    action: MSG.STORE_DATA,
    collection: step.collection,
    data: tagged,
    options: { mergeKey: step.mergeKey }
  });
}

export async function navigate(step, engine) {
  const url = engine._resolve(step.url);
  if (!url) return;

  const targetUrl = new URL(url, window.location.origin);
  if (!isLinkedInUrl(targetUrl.href)) {
    throw new Error(`navigate: only linkedin.com URLs are allowed (got ${targetUrl.origin})`);
  }
  const isSameOrigin = targetUrl.origin === window.location.origin;
  const newPath = targetUrl.pathname + targetUrl.search + targetUrl.hash;

  if (!isSameOrigin) {
    await sendMessage({ action: 'openTab', url: targetUrl.href });
    return;
  }

  // Default: hard navigation (correct, may flash). Opt in to softNavigate
  // for a SPA-style transition; falls back to hard nav if the page doesn't
  // actually move.
  if (step.softNavigate) {
    const beforeHref = window.location.href;
    try {
      history.pushState({}, '', newPath);
      window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
    } catch {
      window.location.assign(newPath);
      return;
    }
    if (step.waitFor) {
      await DomOps.delay(2000);
      const found = await DomOps.waitForElement(engine.resolver, step.waitFor, {
        maxAttempts: 20,
        intervalMs: 500
      });
      if (!found && window.location.href === beforeHref) {
        window.location.assign(newPath);
      }
    }
  } else {
    window.location.assign(newPath);
    if (step.waitFor) {
      // Hard nav reloads the page; the engine context dies. waitFor is moot
      // unless softNavigate is set. Document this with a warning if both
      // are present without softNavigate.
      console.warn('navigate: waitFor was set but softNavigate is false; the page will reload before waitFor can run');
    }
  }
}

export function getPageContent(step, engine) {
  const el = step.selector
    ? engine.resolver.findOne(step.selector)
    : document.body;
  if (step.var) {
    // innerText is preferred (layout-aware) but textContent as fallback (jsdom compat)
    engine.vars[step.var] = el ? (el.innerText || el.textContent || '').trim() : '';
  }
}

export async function prompt(step, engine) {
  const title = engine._resolve(step.title) || step.title || 'Confirm';
  const body = engine._resolve(step.body) || step.body || '';
  const options = step.options || ['OK', 'Cancel'];
  if (!step.inputs) {
    const result = await showPrompt({ title, body, options });
    if (step.var) engine.vars[step.var] = result;
    return;
  }
  // Text inputs: each field's value lands in its own var; step.var still gets
  // the clicked button. Field defaults may reference vars (e.g. '$params.person').
  const inputs = step.inputs.map(input => ({
    name: input.var,
    label: input.label,
    placeholder: input.placeholder,
    multiline: input.multiline,
    hidden: input.hidden,
    value: input.value === undefined ? '' : String(engine._resolve(input.value) ?? '')
  }));
  const result = await showPrompt({ title, body, options, inputs });
  if (step.var) engine.vars[step.var] = result ? result.option : null;
  for (const input of step.inputs) {
    engine.vars[input.var] = result ? (result.values[input.var] || '').trim() : '';
  }
}

/**
 * Insert text into a contentEditable element using the modern InputEvent API.
 * Falls back gracefully from execCommand → InputEvent + DOM mutation so that
 * React/Vue synthetic onChange handlers fire correctly.
 *
 * @param {HTMLElement} el - A focused contenteditable element
 * @param {string} text - Single character or string to insert at the caret
 * @returns {boolean}
 */
function insertTextIntoContentEditable(el, text) {
  el.focus();
  // The element's own document and window: LinkedIn's Messaging composer
  // can live in a same-origin frame (selector-resolver frameDocuments).
  const doc = el.ownerDocument || document;
  const win = doc.defaultView || window;
  // Ensure the caret is inside the element (at the end). A selection left
  // elsewhere — e.g. in a just-removed typeahead list — would receive the text.
  const sel = win.getSelection();
  if (!sel.rangeCount || !el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
    const range = doc.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  // Try execCommand first — still works on most Chromium versions and correctly
  // triggers React's synthetic event system.
  try {
    if (doc.execCommand && doc.execCommand('insertText', false, text)) {
      return true;
    }
  } catch { /* fall through to InputEvent approach */ }
  // Fallback: dispatch beforeinput + InputEvent + direct DOM mutation so that
  // frameworks listening to input events still receive the change.
  let dataTransfer;
  if (typeof DataTransfer !== 'undefined') {
    dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', text);
  }
  el.dispatchEvent(new InputEvent('beforeinput', {
    inputType: 'insertText',
    data: text,
    dataTransfer,
    bubbles: true,
    cancelable: true
  }));
  // Direct DOM mutation at the current caret position
  const textNode = doc.createTextNode(text);
  if (sel.rangeCount > 0) {
    const range = sel.getRangeAt(0);
    range.deleteContents();
    range.insertNode(textNode);
    range.setStartAfter(textNode);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  } else {
    el.appendChild(textNode);
  }
  el.dispatchEvent(new InputEvent('input', {
    inputType: 'insertText',
    data: text,
    dataTransfer,
    bubbles: true
  }));
  return true;
}

export async function typeText(step, engine) {
  const text = engine._resolve(step.text) || '';
  const opts = lookupOptions(step, engine);
  const el = step.selector
    ? (opts ? engine.resolver.findOne(step.selector, opts) : null)
    : engine._resolve(step.element);

  if (!el) {
    // Typing into nothing and carrying on is how playbooks "sent" messages
    // that were never written. Fail unless the author marked it optional.
    if (step.optional) return;
    throw new Error(`typeText: ${step.selector ? `"${step.selector}"` : 'target element'} not found`);
  }

  el.focus();
  await DomOps.delay(100);

  // isContentEditable / the attribute also cover contenteditable="" and
  // environments (jsdom) where the contentEditable property isn't reflected.
  if (el.contentEditable === 'true' || el.isContentEditable || el.getAttribute('contenteditable') === 'true') {
    el.textContent = '';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    // Type character-by-character with human-like delays to avoid bot detection.
    // insertTextIntoContentEditable fires proper InputEvents that React picks up.
    for (const char of text) {
      insertTextIntoContentEditable(el, char);
      await DomOps.delay(20 + Math.random() * 30);
    }
  } else {
    const nativeSetter = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(el), 'value'
    )?.set || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (nativeSetter) {
      nativeSetter.call(el, text);
    } else {
      el.value = text;
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
}
