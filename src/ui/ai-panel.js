/**
 * AIPanel — rich overlay for AI results, approval dialogs, and multi-option prompts.
 * Used by the 'prompt' engine action for trust-level review workflows.
 */

import { openConversationAndRun } from '../content/conversations.js';
import { reportWarning } from '../shared/error-reporter.js';
import { isUserGesture } from '../shared/trusted-event.js';
import { STORAGE_KEYS } from '../shared/constants.js';

// The dialog renders inside a closed shadow root on `hostElement`, so page
// scripts on linkedin.com can neither read nor edit it (e.g. rewrite a
// message in the review box) nor reach its buttons; buttons also ignore
// script-generated clicks. The host carries role=dialog + aria-label=title.
let hostElement = null;
let panelRoot = null;   // the closed ShadowRoot
let panelElement = null;
let pendingResolve = null; // Track pending promise to prevent orphan on double-call

/**
 * Show a prompt dialog and wait for user selection.
 * @param {Object} options
 * @param {string} options.title - Dialog title
 * @param {string|Object} options.body - Content body. Plain string/object renders as
 *   pre-formatted text. An object with `__type: 'inbox-analysis-result'` renders
 *   a structured result with per-item action buttons (Star / Move / Draft Reply).
 * @param {string[]} options.options - Array of button labels
 * @param {Array<{name: string, label?: string, value?: string, placeholder?: string, multiline?: boolean, hidden?: boolean}>} [options.inputs]
 *   Optional text fields rendered above the buttons; `hidden` ones are set by
 *   a body view (`reply-options` sets the picked option).
 * @returns {Promise<string|{option: string, values: Object}>} The selected option label,
 *   or `{option, values}` (values keyed by input name) when `inputs` were given.
 */
export function showPrompt({ title, body, options, inputs }) {
  return new Promise((resolve) => {
    if (pendingResolve) {
      pendingResolve(null);
      pendingResolve = null;
    }
    removePanel();
    pendingResolve = resolve;
    let replyOptionsEl = null;

    const buttonLabels = options && options.length ? options : ['OK'];
    hostElement = document.createElement('div');
    hostElement.setAttribute('data-fusenlink-ui', 'dialog');
    hostElement.setAttribute('role', 'dialog');
    hostElement.setAttribute('aria-modal', 'true');
    hostElement.setAttribute('aria-label', title || 'AI Result');
    panelRoot = hostElement.attachShadow({ mode: 'closed' });

    panelElement = document.createElement('div');
    panelElement.id = 'li-bulk-ai-panel';
    Object.assign(panelElement.style, {
      position: 'fixed',
      top: '50%',
      left: '50%',
      transform: 'translate(-50%, -50%)',
      backgroundColor: 'white',
      borderRadius: '12px',
      boxShadow: '0 8px 32px rgba(0, 0, 0, 0.2)',
      padding: '24px',
      zIndex: '10000',
      fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      maxWidth: '640px',
      width: '92%',
      maxHeight: '82vh',
      overflow: 'auto',
      border: '1px solid #e0e0e0'
    });

    const backdrop = document.createElement('div');
    backdrop.id = 'li-bulk-ai-backdrop';
    Object.assign(backdrop.style, {
      position: 'fixed',
      top: '0', left: '0', right: '0', bottom: '0',
      backgroundColor: 'rgba(0, 0, 0, 0.5)',
      zIndex: '9999'
    });

    const titleEl = document.createElement('h3');
    titleEl.textContent = title || 'AI Result';
    Object.assign(titleEl.style, {
      margin: '0 0 12px 0',
      color: '#0a66c2',
      fontSize: '18px',
      fontWeight: 'bold'
    });
    panelElement.appendChild(titleEl);

    // Rich rendering for known structured result shapes; fall back to text.
    if (body && typeof body === 'object' && body.__type === 'inbox-analysis-result') {
      panelElement.appendChild(renderInboxResult(body));
    } else if (body && typeof body === 'object' && body.__type === 'draft-reply-result') {
      panelElement.appendChild(renderDraftReply(body));
    } else if (body && typeof body === 'object' && body.__type === 'reply-options') {
      replyOptionsEl = renderReplyOptions(body);
      panelElement.appendChild(replyOptionsEl);
    } else {
      panelElement.appendChild(renderTextBody(body));
    }

    const fields = (inputs || []).map(input => {
      if (input.hidden) {
        // A value a body view sets (e.g. which reply option is picked).
        const field = document.createElement('input');
        field.type = 'hidden';
        field.name = input.name;
        field.value = input.value ?? '';
        panelElement.appendChild(field);
        return field;
      }
      const wrap = document.createElement('label');
      Object.assign(wrap.style, { display: 'block', marginTop: '12px', fontSize: '13px', color: '#333' });
      if (input.label) {
        const labelText = document.createElement('div');
        labelText.textContent = input.label;
        labelText.style.marginBottom = '4px';
        wrap.appendChild(labelText);
      }
      const field = document.createElement(input.multiline ? 'textarea' : 'input');
      if (input.multiline) field.rows = 6;
      field.name = input.name;
      field.value = input.value ?? '';
      if (input.placeholder) field.placeholder = input.placeholder;
      Object.assign(field.style, {
        width: '100%', boxSizing: 'border-box', padding: '8px', fontSize: '14px',
        fontFamily: 'inherit', border: '1px solid #c0c0c0', borderRadius: '6px'
      });
      wrap.appendChild(field);
      panelElement.appendChild(wrap);
      return field;
    });

    if (replyOptionsEl) wireReplyOptions(replyOptionsEl, body, fields);

    const buttonsEl = document.createElement('div');
    Object.assign(buttonsEl.style, {
      display: 'flex',
      gap: '8px',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      marginTop: '16px'
    });

    for (const option of buttonLabels) {
      const btn = document.createElement('button');
      btn.textContent = option;
      Object.assign(btn.style, {
        padding: '8px 16px',
        borderRadius: '20px',
        border: '1px solid #0a66c2',
        cursor: 'pointer',
        fontSize: '14px',
        fontWeight: '600',
        backgroundColor: option === buttonLabels[0] ? '#0a66c2' : 'white',
        color: option === buttonLabels[0] ? 'white' : '#0a66c2',
        transition: 'background-color 0.2s'
      });
      btn.addEventListener('click', (e) => {
        if (!isUserGesture(e)) return; // page JS can't approve or send
        // Read before removePanel() detaches the fields.
        const values = Object.fromEntries(fields.map(f => [f.name, f.value]));
        pendingResolve = null;
        removePanel();
        resolve(inputs ? { option, values } : option);
      });
      buttonsEl.appendChild(btn);
    }

    panelElement.appendChild(buttonsEl);
    panelRoot.appendChild(backdrop);
    panelRoot.appendChild(panelElement);
    // Escape dismisses, like closing the dialog: callers get null as the
    // choice (playbooks treat it as cancel; the review gate as skip).
    hostElement.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !isUserGesture(e)) return;
      const values = Object.fromEntries(fields.map(f => [f.name, f.value]));
      pendingResolve = null;
      removePanel();
      resolve(inputs ? { option: null, values } : null);
    });
    document.body.appendChild(hostElement);
    // Keyboard-first: focus the first field, or the primary button.
    (fields[0] || buttonsEl.querySelector('button'))?.focus();
  });
}

function renderTextBody(body) {
  const bodyEl = document.createElement('div');
  Object.assign(bodyEl.style, {
    whiteSpace: 'pre-wrap',
    fontSize: '14px',
    lineHeight: '1.5',
    color: '#333'
  });
  const MAX_BODY_LENGTH = 10000;
  let display;
  if (typeof body === 'object') {
    try { display = JSON.stringify(body, null, 2); } catch { display = '[Unable to serialize]'; }
  } else {
    display = String(body || '');
  }
  if (display.length > MAX_BODY_LENGTH) display = display.slice(0, MAX_BODY_LENGTH) + '\n... (truncated)';
  bodyEl.textContent = display;
  return bodyEl;
}

/**
 * Render the inbox-analysis result with per-item action buttons.
 * The body shape is { __type, classification: {digest, highPriority, lowPriority, spam}, conversations }.
 * Each highPriority/lowPriority/spam item is matched to a conversation by name to recover threadUrl,
 * then rendered as a row with action buttons that navigate to the thread with a query param the
 * thread-page bundle uses to auto-fire the corresponding playbook.
 */
function renderInboxResult(body) {
  const { classification = {}, conversations = [] } = body;
  const wrap = document.createElement('div');
  wrap.style.fontSize = '14px';
  wrap.style.color = '#333';

  // name -> conversation lookup, case-insensitive trim
  const byName = {};
  for (const c of conversations) {
    if (c && c.name) byName[String(c.name).trim().toLowerCase()] = c;
  }
  const lookup = (name) => byName[String(name || '').trim().toLowerCase()] || null;

  if (classification.digest) {
    const digest = document.createElement('p');
    digest.textContent = classification.digest;
    Object.assign(digest.style, {
      margin: '0 0 16px 0',
      padding: '10px 12px',
      background: '#f3f6f8',
      borderLeft: '3px solid #0a66c2',
      borderRadius: '4px',
      lineHeight: '1.5'
    });
    wrap.appendChild(digest);
  }

  // Action order in each section is intentional — the FIRST action is the
  // recommended one for that bucket and renders as a filled-blue primary
  // button; subsequent actions render as outlined ghost buttons. The eye
  // lands on the action the user is most likely to take.
  const sections = [
    { key: 'highPriority', label: 'High Priority', actions: ['reply', 'star'] },
    { key: 'lowPriority', label: 'Low Priority', actions: ['reply', 'star'] },
    { key: 'spam', label: 'Spam', actions: ['move'] }
  ];

  // Bulk actions per section. The first action in `bulk` (if any) renders as
  // a small button next to the section heading and runs that playbook for
  // every item in the section sequentially via a chrome.storage queue.
  const sectionsWithBulk = sections.map((s) => {
    if (s.key === 'highPriority') return { ...s, bulk: { action: 'star', label: '⭐ Star All' } };
    if (s.key === 'lowPriority') return { ...s, bulk: { action: 'move', label: '📦 Move all to Other' } };
    if (s.key === 'spam') return { ...s, bulk: { action: 'move', label: '📦 Move all to Other' } };
    return s;
  });

  for (const sec of sectionsWithBulk) {
    const items = classification[sec.key] || [];
    if (!Array.isArray(items) || items.length === 0) continue;

    // Heading row: label + bulk button (right-aligned)
    const headerRow = document.createElement('div');
    Object.assign(headerRow.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      margin: '14px 0 6px 0'
    });
    const h = document.createElement('h4');
    h.textContent = `${sec.label} (${items.length})`;
    Object.assign(h.style, {
      margin: '0',
      fontSize: '13px',
      color: '#666',
      textTransform: 'uppercase',
      letterSpacing: '0.5px'
    });
    headerRow.appendChild(h);

    if (sec.bulk) {
      const playbookId = sec.bulk.action === 'star' ? 'star-thread'
        : sec.bulk.action === 'move' ? 'mark-as-other'
        : null;
      if (playbookId) {
        const bulkBtn = document.createElement('button');
        bulkBtn.textContent = sec.bulk.label;
        Object.assign(bulkBtn.style, {
          padding: '4px 10px',
          borderRadius: '14px',
          border: '1px solid #d0d0d0',
          background: 'white',
          color: '#0a66c2',
          fontSize: '11px',
          fontWeight: '600',
          cursor: 'pointer',
          whiteSpace: 'nowrap'
        });
        bulkBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!isUserGesture(e)) return;
          startBulk(items.map((it) => it.name), playbookId, sec.label);
        });
        headerRow.appendChild(bulkBtn);
      }
    }
    wrap.appendChild(headerRow);

    for (const item of items) {
      wrap.appendChild(renderItemRow(item, lookup(item.name), sec.actions));
    }
  }

  return wrap;
}

function renderItemRow(item, conv, actions) {
  const row = document.createElement('div');
  Object.assign(row.style, {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '8px',
    padding: '10px 0',
    borderBottom: '1px solid #eee'
  });

  const text = document.createElement('div');
  text.style.flex = '1';
  text.style.minWidth = '0';

  const name = document.createElement('div');
  name.textContent = item.name || '(no name)';
  name.style.fontWeight = '600';
  name.style.marginBottom = '2px';
  text.appendChild(name);

  const reason = item.reason || item.suggestedAction || '';
  if (reason) {
    const r = document.createElement('div');
    r.textContent = reason;
    Object.assign(r.style, {
      fontSize: '13px',
      color: '#555',
      lineHeight: '1.4'
    });
    text.appendChild(r);
  }
  row.appendChild(text);

  const btns = document.createElement('div');
  Object.assign(btns.style, { display: 'flex', gap: '6px', flexShrink: '0' });

  // The first action is the recommended one — render filled-blue (primary);
  // others are outlined ghost buttons. Buttons no longer depend on a pre-
  // extracted threadUrl: at click time we look the conversation card up by
  // name on the page, click it (LinkedIn updates location.href), then
  // navigate with ?__fl-run=<id>. Robust against the conversation cards
  // being divs without href (the 2026 lite UI).
  const mkBtn = (label, playbookId, title, primary) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.title = title || label;
    Object.assign(b.style, {
      padding: '5px 12px',
      borderRadius: '14px',
      border: primary ? '1px solid #0a66c2' : '1px solid #d0d0d0',
      cursor: 'pointer',
      fontSize: '12px',
      fontWeight: primary ? '600' : '500',
      background: primary ? '#0a66c2' : 'white',
      color: primary ? 'white' : '#444',
      whiteSpace: 'nowrap',
      transition: 'background-color 0.15s, transform 0.05s'
    });
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!isUserGesture(e)) return;
      runActionByName(item.name, playbookId);
    });
    return b;
  };

  const actionMap = {
    star: (primary) => mkBtn('⭐ Star', 'star-thread', 'Open thread + toggle star', primary),
    reply: (primary) => mkBtn('📝 Reply', 'draft-reply', 'Open thread + AI-draft a reply', primary),
    move: (primary) => mkBtn('📦 Move to Other', 'mark-as-other', 'Open thread + move to Other inbox', primary)
  };
  actions.forEach((act, i) => {
    const make = actionMap[act];
    if (make) btns.appendChild(make(i === 0)); // first = primary
  });
  row.appendChild(btns);
  return row;
}

/**
 * Render the draft-reply result with two (or however many) labeled draft
 * blocks. Each draft shows a tone badge and the body text. The user picks
 * Send #1 / Send #2 from the bottom button row.
 */
function renderDraftReply(body) {
  const drafts = (body && body.drafts && Array.isArray(body.drafts.options))
    ? body.drafts.options
    : [];
  const wrap = document.createElement('div');
  wrap.style.fontSize = '14px';
  wrap.style.color = '#333';

  if (drafts.length === 0) {
    const empty = document.createElement('div');
    empty.textContent = 'No drafts returned. Cancel and try again.';
    empty.style.color = '#a00';
    wrap.appendChild(empty);
    return wrap;
  }

  drafts.forEach((d, i) => {
    const card = document.createElement('div');
    Object.assign(card.style, {
      padding: '12px 14px',
      marginBottom: '10px',
      border: '1px solid #e0e0e0',
      borderRadius: '8px',
      background: '#fafbfc'
    });

    const header = document.createElement('div');
    Object.assign(header.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      marginBottom: '8px'
    });
    const num = document.createElement('strong');
    num.textContent = `#${i + 1}`;
    num.style.color = '#0a66c2';
    header.appendChild(num);

    if (d.tone) {
      const badge = document.createElement('span');
      badge.textContent = d.tone;
      Object.assign(badge.style, {
        padding: '2px 8px',
        borderRadius: '10px',
        background: '#0a66c2',
        color: 'white',
        fontSize: '11px',
        textTransform: 'uppercase',
        letterSpacing: '0.5px'
      });
      header.appendChild(badge);
    }
    card.appendChild(header);

    const text = document.createElement('div');
    text.textContent = d.text || '(empty draft)';
    Object.assign(text.style, {
      lineHeight: '1.5',
      whiteSpace: 'pre-wrap'
    });
    card.appendChild(text);
    wrap.appendChild(card);
  });

  return wrap;
}

/**
 * Reply options for one conversation (reply-unread): what they want, their
 * last messages, up to five drafted replies with a confidence bar each, and
 * "Write my own". Body: { __type: 'reply-options', name, summary, messages,
 * category, options: [{intent, text, confidence}], error, textField,
 * choiceField }. A 'job_seeker' category shows a "Label as Jobs" hint.
 * Picking an option copies its text into the edit field (textField) and
 * records the pick (choiceField: '0'..'4' or 'own'); see wireReplyOptions.
 */
function renderReplyOptions(body) {
  const wrap = document.createElement('div');
  Object.assign(wrap.style, { fontSize: '14px', color: '#333' });

  if (body.summary) {
    const summary = document.createElement('div');
    summary.textContent = body.summary;
    Object.assign(summary.style, { fontWeight: '600', marginBottom: '8px' });
    wrap.appendChild(summary);
  }
  if (body.starred === true) {
    const star = document.createElement('div');
    star.dataset.hint = 'starred';
    star.textContent = '\u2605 Starred: it fits the conversations you star.';
    Object.assign(star.style, { color: '#915907', fontSize: '13px', marginBottom: '8px' });
    wrap.appendChild(star);
  }
  if (body.category === 'job_seeker') {
    const hint = document.createElement('div');
    hint.dataset.hint = 'jobs';
    hint.textContent = 'Looks like a job request. "Label as Jobs" files it under LinkedIn\'s Jobs filter and leaves it unread.';
    Object.assign(hint.style, { background: '#fff4e5', border: '1px solid #f5c26b', borderRadius: '8px', padding: '6px 10px', marginBottom: '8px', fontSize: '13px' });
    wrap.appendChild(hint);
  }

  // The last few messages, so the reply can be judged without the thread.
  const recent = (Array.isArray(body.messages) ? body.messages : []).slice(-3);
  if (recent.length) {
    const thread = document.createElement('div');
    Object.assign(thread.style, { background: '#f3f6f8', borderRadius: '8px', padding: '8px 12px', marginBottom: '12px', maxHeight: '160px', overflow: 'auto' });
    let sender = null;
    for (const m of recent) {
      sender = m?.sender || sender;
      const line = document.createElement('div');
      line.style.margin = '4px 0';
      const who = document.createElement('strong');
      who.textContent = `${sender || '…'}: `;
      line.appendChild(who);
      line.appendChild(document.createTextNode(String(m?.text || '').slice(0, 600)));
      thread.appendChild(line);
    }
    wrap.appendChild(thread);
  }

  if (body.noReply === true && !body.error) {
    const none = document.createElement('div');
    none.dataset.hint = 'no-reply';
    none.textContent = 'No reply suggested: you usually don\'t answer messages like this. Skip, or write your own.';
    Object.assign(none.style, { color: '#666', fontSize: '13px', marginBottom: '8px' });
    wrap.appendChild(none);
  }
  if (body.error) {
    const err = document.createElement('div');
    err.textContent = `The AI couldn't draft replies (${String(body.error).slice(0, 200)}). Write your own, or Skip.`;
    err.style.color = '#a00';
    wrap.appendChild(err);
  }

  const options = Array.isArray(body.options) ? body.options.slice(0, 5) : [];
  const row = (value, key, title, confidence, text) => {
    const label = document.createElement('label');
    label.dataset.choice = value;
    Object.assign(label.style, { display: 'block', padding: '10px 12px', marginBottom: '8px', border: '1px solid #e0e0e0', borderRadius: '8px', cursor: 'pointer' });
    const head = document.createElement('div');
    Object.assign(head.style, { display: 'flex', alignItems: 'center', gap: '8px' });
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'fl-reply-choice';
    radio.value = value;
    head.appendChild(radio);
    const t = document.createElement('strong');
    t.textContent = `${key}. ${title}`;
    head.appendChild(t);
    if (confidence !== null) {
      const pct = Math.round(Math.min(1, Math.max(0, Number(confidence) || 0)) * 100);
      const bar = document.createElement('span');
      bar.title = 'How likely you are to send this one (learns from your picks)';
      Object.assign(bar.style, { marginLeft: 'auto', width: '80px', height: '6px', background: '#e0e0e0', borderRadius: '3px', overflow: 'hidden', display: 'inline-block' });
      const fill = document.createElement('span');
      Object.assign(fill.style, { display: 'block', height: '100%', width: `${pct}%`, background: pct >= 50 ? '#057642' : pct >= 25 ? '#0a66c2' : '#8c8c8c' });
      bar.appendChild(fill);
      head.appendChild(bar);
      const num = document.createElement('span');
      num.textContent = `${pct}%`;
      Object.assign(num.style, { fontSize: '12px', color: '#555', minWidth: '34px', textAlign: 'right' });
      head.appendChild(num);
    }
    label.appendChild(head);
    if (text) {
      const body = document.createElement('div');
      body.textContent = text;
      Object.assign(body.style, { marginTop: '6px', whiteSpace: 'pre-wrap', lineHeight: '1.45' });
      label.appendChild(body);
    }
    return label;
  };
  // No reason line under each draft: the user found it wasted space (Oct 31).
  options.forEach((o, i) => wrap.appendChild(row(String(i), i + 1, o?.intent || 'Reply', o?.confidence ?? null, o?.text)));
  wrap.appendChild(row('own', options.length + 1, 'Let me write my own reply', null, null));
  return wrap;
}

/**
 * Hook the reply options to the edit field and the hidden pick field: a
 * pick copies its text into the editor (empty for "own"); keys 1..6 pick
 * when the editor isn't focused. The first option starts picked.
 */
function wireReplyOptions(wrap, body, fields) {
  const textField = fields.find(f => f.name === (body.textField || 'replyText'));
  const choiceField = fields.find(f => f.name === (body.choiceField || 'replyChoice'));
  const options = Array.isArray(body.options) ? body.options.slice(0, 5) : [];
  const radios = [...wrap.querySelectorAll('input[name="fl-reply-choice"]')];
  const pick = (value) => {
    const radio = radios.find(r => r.value === value);
    if (!radio) return;
    radio.checked = true;
    for (const label of wrap.querySelectorAll('label[data-choice]')) {
      label.style.borderColor = label.dataset.choice === value ? '#0a66c2' : '#e0e0e0';
      label.style.background = label.dataset.choice === value ? '#eef3f8' : 'white';
    }
    if (choiceField) choiceField.value = value;
    if (textField) {
      textField.value = value === 'own' ? '' : (options[Number(value)]?.text || '');
      if (value === 'own') textField.focus();
    }
  };
  radios.forEach(r => r.addEventListener('change', () => pick(r.value)));
  wrap.addEventListener('keydown', (e) => {
    const n = Number(e.key);
    if (Number.isInteger(n) && n >= 1 && n <= radios.length) { e.preventDefault(); pick(radios[n - 1].value); }
  });
  wrap.tabIndex = -1;
  pick(options.length ? '0' : 'own');
}

/**
 * Find a conversation card in the inbox sidebar by participant name, click
 * its inner link to make LinkedIn navigate to that thread, then once the URL
 * has updated re-navigate with a single-use ?__fl-run=<token> for
 * playbookId so the thread-page bundle auto-fires the playbook on init.
 *
 * Conversation cards in the 2026 lite UI are <div>s without an href, so we
 * can't extract a thread URL up front — clicking the card and reading
 * location.href afterwards is the most reliable way to derive it.
 */
async function runActionByName(name, playbookId) {
  // Found through the linkedin.messaging selector registry (AR-35).
  const opened = await openConversationAndRun(name, playbookId, (url) => { window.location.href = url; });
  if (!opened) {
    console.warn(`AIPanel: no conversation card found for "${name}"`);
    reportWarning(`no conversation card found for this name`, { action: 'inbox-action', playbookId });
  }
}

/**
 * Kick off a bulk action over a list of conversation names. Stores the
 * queue in chrome.storage.local so it survives page navigations; the
 * thread-page bundle pops the next item after each playbook completes
 * (see src/content/index.js advanceBulkQueue).
 */
async function startBulk(names, playbookId, sectionLabel) {
  if (!names || names.length === 0) return;
  const proceed = window.confirm(
    `Run "${playbookId}" on ${names.length} ${sectionLabel.toLowerCase()} conversation${names.length === 1 ? '' : 's'}?\n\nThis will visit each thread sequentially.`
  );
  if (!proceed) return;
  await new Promise((resolve) => {
    chrome.storage.local.set({
      [STORAGE_KEYS.PENDING_BULK]: {
        playbookId,
        names: names.slice(),
        index: 0,
        startedAt: new Date().toISOString()
      }
    }, resolve);
  });
  // Kick off the first item.
  runActionByName(names[0], playbookId);
}

/**
 * Show an AI result display (non-blocking, with dismiss).
 */
export function showResult({ title, content }) {
  return showPrompt({ title, body: content, options: ['Done'] });
}

/**
 * Close an open prompt as if dismissed: its promise resolves null. Used by
 * Stop, so a run waiting on a dialog ends instead of staying "running"
 * until someone clicks it (AR-20).
 */
export function cancelPrompt() {
  const resolve = pendingResolve;
  pendingResolve = null;
  removePanel();
  if (resolve) resolve(null);
}

export function removePanel() {
  const host = hostElement;
  hostElement = null;
  panelRoot = null;
  panelElement = null;
  if (host && host.parentNode) host.parentNode.removeChild(host);
}

/**
 * The open dialog's (closed) shadow root, for unit tests in this bundle —
 * page scripts can't import it. Returns null when no dialog is shown.
 * @returns {ShadowRoot|null}
 */
export function getPanelRootForTests() {
  return panelRoot;
}
