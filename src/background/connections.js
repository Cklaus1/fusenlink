/**
 * Connections — the user's 1st-degree connections, imported from LinkedIn's
 * data export (Connections.csv) with `fusenlink import connections <file>`.
 *
 * Kept in their own collection, keyed by profile URL, and never in
 * `contacts` (the lead list outreach works from): importing 20,000
 * connections must not turn them into outreach targets.
 *
 * Row: { profileUrl, name, firstName, lastName, email, company, position,
 *        connectedOn (YYYY-MM-DD), source: 'export' }
 */

import { storeData } from './data-store.js';

export const CONNECTIONS_COLLECTION = 'connections';
export const MAX_IMPORT_BATCH = 2000;
const FIELD_MAX = 300;

const text = v => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, FIELD_MAX) : '');

/** A linkedin.com/in/ profile URL, normalized (https, www, trailing slash), or null. */
export function normalizeProfileUrl(url) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !/(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
  const m = /^\/in\/([^/?#]+)/i.exec(u.pathname);
  return m ? `https://www.linkedin.com/in/${m[1]}/` : null;
}

/** "25 Nov 2026" or an ISO date → "2026-11-25"; '' when unreadable. */
export function normalizeDate(v) {
  const s = text(v);
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(`${s} UTC`);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

/**
 * Clean imported rows: only rows with a profile URL are kept (rows LinkedIn
 * exports blank, for deleted or hidden accounts, are dropped).
 * @param {Object[]} rows - {firstName, lastName, profileUrl, email, company, position, connectedOn}
 * @returns {{rows: Object[], dropped: number}}
 */
export function cleanConnections(rows) {
  const out = [];
  let dropped = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    const profileUrl = normalizeProfileUrl(r?.profileUrl);
    if (!profileUrl) { dropped++; continue; }
    const firstName = text(r.firstName);
    const lastName = text(r.lastName);
    const email = text(r.email);
    out.push({
      profileUrl,
      name: `${firstName} ${lastName}`.trim(),
      firstName,
      lastName,
      email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '',
      company: text(r.company),
      position: text(r.position),
      connectedOn: normalizeDate(r.connectedOn),
      source: 'export'
    });
  }
  return { rows: out, dropped };
}

/**
 * Import one batch (the CLI sends the export in batches).
 * @returns {Promise<{success: boolean, stored?: number, dropped?: number, error?: string}>}
 */
export async function importConnections(rows) {
  if (!Array.isArray(rows)) return { success: false, error: 'rows must be a list' };
  if (rows.length > MAX_IMPORT_BATCH) return { success: false, error: `At most ${MAX_IMPORT_BATCH} rows per batch` };
  const { rows: clean, dropped } = cleanConnections(rows);
  if (!clean.length) return { success: true, stored: 0, dropped };
  const res = await storeData(CONNECTIONS_COLLECTION, clean, { mergeKey: 'profileUrl' });
  if (!res?.success) return { success: false, error: res?.error || 'Could not store the connections' };
  return { success: true, stored: clean.length, dropped };
}
