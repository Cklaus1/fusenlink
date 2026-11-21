/**
 * Review Queue page (queue.html): replies prepared by the prepare-replies
 * playbook, reviewed keyboard-first. A or Enter approves and sends, E edits
 * (Ctrl+Enter sends from the editor), S skips, X archives, D discards, J/K or the arrows
 * move, 1-5 pick a draft, U undoes the last Send or Archive within the undo
 * window. Sending happens in the background (reply-queue.js), which checks
 * the conversation's title before typing anything.
 */

import { installPageErrorReporting, reportError } from '../shared/error-reporter.js';
import { MSG } from '../shared/messages.js';
import { STORAGE_KEYS } from '../shared/constants.js';

installPageErrorReporting('queue', window);

const CATEGORY_LABELS = { job_seeker: 'Job request', pitch: 'Pitch', networking: 'Networking', news: 'News', personal: 'Personal', other: 'Other' };
const DONE = { sent: 'Sent', archived: 'Archived', skipped: 'Skipped', failed: 'Failed', queued: 'Queued', sending: 'Sending…' };

const state = { items: [], undoMs: 5000, selected: null, filter: 'all', picks: {}, drafts: {}, undo: null };

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const kid of kids) if (kid) e.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
  return e;
};
const send = msg => new Promise(resolve => chrome.runtime.sendMessage(msg, r => resolve(r)));

/** Items the list shows under the current filter. */
function visible() {
  return state.items.filter(i => state.filter === 'all' || i.category === state.filter);
}
const pending = () => visible().filter(i => i.status === 'pending');
const current = () => state.items.find(i => i.name === state.selected) || null;

export async function load() {
  const res = await send({ action: MSG.GET_REPLY_QUEUE });
  state.items = Array.isArray(res?.items) ? res.items : [];
  state.undoMs = res?.undoMs || state.undoMs;
  if (!current()) state.selected = pending()[0]?.name || visible()[0]?.name || null;
  render();
}

function render() {
  const waiting = state.items.filter(i => i.status === 'pending').length;
  $('count').textContent = `${waiting} waiting`;
  renderFilters();
  renderList();
  renderDetail();
}

function renderFilters() {
  const counts = {};
  for (const i of state.items) if (i.status === 'pending') counts[i.category || 'other'] = (counts[i.category || 'other'] || 0) + 1;
  const box = $('filters');
  box.replaceChildren();
  const chip = (key, label) => box.appendChild(el('button', {
    class: `chip${state.filter === key ? ' on' : ''}`, text: label,
    onclick: () => { state.filter = key; state.selected = pending()[0]?.name || null; render(); }
  }));
  chip('all', 'All');
  for (const [key, n] of Object.entries(counts)) chip(key, `${CATEGORY_LABELS[key] || key} ${n}`);
}

function confidenceBar(c) {
  const pct = Math.round(Math.min(1, Math.max(0, Number(c) || 0)) * 100);
  const bar = el('span', { class: 'bar', title: `${pct}% likely you'd send the top draft` });
  bar.appendChild(el('span', { style: `width:${pct}%` }));
  return bar;
}

function renderList() {
  const list = $('list');
  list.replaceChildren();
  const items = visible();
  if (!items.length) {
    list.appendChild(el('li', { class: 'empty', text: 'Nothing waiting. Prepare more to draft replies for unread conversations.' }));
    return;
  }
  for (const item of items) {
    const top = item.options?.[0];
    const row = el('li', {
      class: `row${item.name === state.selected ? ' sel' : ''}${item.status !== 'pending' ? ' done' : ''}`,
      'data-name': item.name,
      onclick: () => { state.selected = item.name; render(); }
    },
    el('div', { class: 'top' },
      item.starred === true ? el('span', { class: 'star', text: '★', title: 'Starred' }) : null,
      el('span', { class: 'name', text: item.name }),
      el('span', { class: `badge ${item.category || 'other'}`, text: CATEGORY_LABELS[item.category] || 'Other' }),
      item.status !== 'pending' ? el('span', { class: `badge status ${item.status}`, text: statusLabel(item) }) : null,
      el('span', { class: 'when', text: item.time || '' })),
    el('div', { class: 'sum', text: item.summary || (item.error ? 'No drafts (AI error)' : '') }),
    top ? el('div', { class: 'draft' }, confidenceBar(top.confidence), ` ${top.text}`)
      : (item.noReply === true && !item.error ? el('div', { class: 'draft', text: 'No reply suggested' }) : null));
    list.appendChild(row);
  }
  list.querySelector('.row.sel')?.scrollIntoView({ block: 'nearest' });
}

function statusLabel(item) {
  return item.autoArchived === true && item.status === 'archived' ? 'Auto-archived' : (DONE[item.status] || item.status);
}

function draftFor(item) {
  if (state.drafts[item.name] !== undefined) return state.drafts[item.name];
  const pick = state.picks[item.name] ?? '0';
  return pick === 'own' ? '' : (item.options?.[Number(pick)]?.text || '');
}

function renderDetail() {
  const box = $('detail');
  box.replaceChildren();
  const item = current();
  if (!item) {
    box.appendChild(el('div', { class: 'empty', text: state.items.length ? 'All done. Nice.' : 'No prepared replies yet.' }));
    return;
  }
  box.appendChild(el('h2', {}, item.starred === true ? el('span', { class: 'star', text: '★ ' }) : null, item.name));
  box.appendChild(el('div', { class: 'meta', text: [CATEGORY_LABELS[item.category] || 'Other', item.summary, item.time].filter(Boolean).join(' · ') }));

  const thread = el('div', { class: 'thread' });
  let sender = null;
  for (const m of item.messages || item.recent || []) {
    sender = m?.sender || sender;
    const mine = sender && sender !== item.name;
    thread.appendChild(el('div', { class: `msg${mine ? ' mine' : ''}` }, el('strong', { text: `${sender || '…'}: ` }), String(m?.text || '')));
  }
  box.appendChild(thread);
  requestAnimationFrame(() => { thread.scrollTop = thread.scrollHeight; });

  if (item.status !== 'pending') {
    box.appendChild(el('div', { class: 'meta', text: `${statusLabel(item)}${item.text ? `: "${item.text}"` : ''}` }));
    if (item.autoArchived === true) box.appendChild(el('div', { class: 'meta', 'data-hint': 'auto-archived', text: 'Archived automatically: a cold pitch you would not answer. If that is wrong, open it from LinkedIn\'s Archived filter and move it back.' }));
    if (item.failure) box.appendChild(el('div', { class: 'failure', text: item.failure }));
    if (item.status !== 'failed') return;
  }

  const pick = state.picks[item.name] ?? (item.options?.length ? '0' : 'own');
  (item.options || []).slice(0, 5).forEach((o, i) => {
    box.appendChild(el('div', { class: `opt${pick === String(i) ? ' sel' : ''}`, onclick: () => choose(String(i)) },
      el('span', { class: 'n', text: String(i + 1) }),
      el('span', { class: 't' }, el('div', { text: o.text }), el('div', { class: 'i' }, `${o.intent || ''} `, confidenceBar(o.confidence), ` ${Math.round((Number(o.confidence) || 0) * 100)}%`))));
  });
  if (item.error) box.appendChild(el('div', { class: 'failure', text: `The AI couldn't draft replies (${item.error}). Write your own.` }));
  else if (item.noReply === true) box.appendChild(el('div', { class: 'meta', 'data-hint': 'no-reply', text: 'No reply suggested: you usually don\'t answer messages like this. Archive (X) or Skip (S), or write your own.' }));

  const editor = el('textarea', { id: 'editor', 'aria-label': 'Your reply' });
  editor.value = draftFor(item);
  editor.addEventListener('input', () => { state.drafts[item.name] = editor.value; });
  box.appendChild(editor);
  box.appendChild(el('div', { class: 'actions' },
    el('button', { class: 'act primary', onclick: () => approve() }, 'Approve & Send', el('kbd', { text: 'A' })),
    el('button', { class: 'act', onclick: () => editor.focus() }, 'Edit', el('kbd', { text: 'E' })),
    el('button', { class: 'act', onclick: () => skip() }, 'Skip', el('kbd', { text: 'S' })),
    el('button', { class: 'act', onclick: () => archive() }, 'Archive', el('kbd', { text: 'X' })),
    el('button', { class: 'act', title: 'Remove from the queue; nothing happens on LinkedIn and nothing is learned (for drafts that are wrong)', onclick: () => discard() }, 'Discard', el('kbd', { text: 'D' }))));
  box.appendChild(el('div', { class: 'help', text: 'J/K or ↑↓ move · 1-5 pick a draft · Ctrl+Enter sends from the editor · U undoes within 5 seconds' }));
}

function choose(pick) {
  const item = current();
  if (!item) return;
  state.picks[item.name] = pick;
  delete state.drafts[item.name];
  renderDetail();
}

function move(step) {
  const items = visible();
  const i = items.findIndex(x => x.name === state.selected);
  const next = items[Math.min(items.length - 1, Math.max(0, i + step))];
  if (next) { state.selected = next.name; render(); }
}

/** After a decision: the next item still waiting, below this one first. */
function advance(fromName) {
  const items = visible();
  const i = items.findIndex(x => x.name === fromName);
  const next = items.slice(i + 1).find(x => x.status === 'pending' && x.name !== fromName)
    || items.find(x => x.status === 'pending' && x.name !== fromName);
  state.selected = next?.name || fromName;
}

async function decide(op, extra = {}) {
  const item = current();
  if (!item || (item.status !== 'pending' && item.status !== 'failed')) return;
  const res = await send({ action: MSG.REPLY_QUEUE_ACTION, name: item.name, op, ...extra });
  if (!res?.success) { toast(res?.error || 'That did not work', null); return; }
  if (op === 'send' || op === 'archive') {
    toast(`${op === 'send' ? 'Sending to' : 'Archiving'} ${item.name} in ${Math.round(state.undoMs / 1000)}s`, item.name);
  }
  advance(item.name);
  await load();
}

function approve() {
  const item = current();
  const text = (document.getElementById('editor')?.value ?? draftFor(item || {})).trim();
  if (!text) { toast('Nothing to send: pick a draft or write your reply', null); return; }
  const pick = state.picks[item.name] ?? (item.options?.length ? '0' : 'own');
  return decide('send', { text, choice: pick });
}
const skip = () => decide('skip');
const archive = () => decide('archive');
const discard = () => decide('discard');

async function undo() {
  if (!state.undo) return;
  const name = state.undo;
  const res = await send({ action: MSG.REPLY_QUEUE_ACTION, name, op: 'undo' });
  hideToast();
  if (res?.success) state.selected = name;
  else toast(res?.error || 'Too late to undo', null);
  await load();
}

let toastTimer = null;
function toast(text, undoName) {
  state.undo = undoName;
  $('toast-text').textContent = text;
  $('undo').style.display = undoName ? '' : 'none';
  $('toast').style.display = 'flex';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undoName ? state.undoMs : 3000);
}
function hideToast() {
  $('toast').style.display = 'none';
  state.undo = null;
}

function onKey(e) {
  const inEditor = e.target?.id === 'editor';
  if (inEditor) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); approve(); }
    else if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (e.target?.tagName === 'INPUT' || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  const run = { a: approve, enter: approve, e: () => document.getElementById('editor')?.focus(), s: skip, x: archive, d: discard, u: undo, j: () => move(1), arrowdown: () => move(1), k: () => move(-1), arrowup: () => move(-1) }[k];
  if (run) { e.preventDefault(); run(); return; }
  if (/^[1-5]$/.test(e.key) && current()?.options?.[Number(e.key) - 1]) { e.preventDefault(); choose(String(Number(e.key) - 1)); }
}

/** Remove the page's document-level listener (tests load the page more than once). */
export function teardown() {
  document.removeEventListener('keydown', onKey);
}

export function init() {
  document.addEventListener('keydown', onKey);
  $('undo').addEventListener('click', undo);
  $('prepare').addEventListener('click', async () => {
    toast('Preparing replies in the LinkedIn tab…', null);
    const res = await send({ action: MSG.RUN_PLAYBOOK, playbookId: 'prepare-replies' });
    if (res?.error) toast(`Could not prepare: ${res.error}`, null);
    await load();
  });
  // The background updates items as they are prepared and sent.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[STORAGE_KEYS.DATA_REPLY_QUEUE]) load().catch(err => reportError(err, { action: 'queue-load' }));
  });
  return load();
}

if (document.getElementById('detail')) init().catch(err => reportError(err, { action: 'queue-init' }));
