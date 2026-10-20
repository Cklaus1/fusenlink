/**
 * The migration log playbook-store.js writes when a build ships newer
 * playbooks, selectors or fragments: { entries: [...], truncated }. Both the
 * options page and the popup read it through here (AR-14: each read a
 * different key or shape, so neither ever showed anything).
 */

import { STORAGE_KEYS } from './constants.js';

export const MIGRATIONS_KEY = STORAGE_KEYS.META_MIGRATIONS;

/**
 * @param {*} stored - the value under MIGRATIONS_KEY (older builds wrote a bare array)
 * @returns {{entries: Object[], truncated: boolean}}
 */
export function readMigrationLog(stored) {
  if (Array.isArray(stored)) return { entries: stored, truncated: false };
  return {
    entries: Array.isArray(stored?.entries) ? stored.entries : [],
    truncated: !!stored?.truncated
  };
}

/** One line per entry, e.g. "playbooks: send-message:v4 | fragments: stop:v2". */
export function describeMigration(entry) {
  const c = entry?.changes || {};
  const parts = ['playbooks', 'selectors', 'fragments']
    .filter(k => Array.isArray(c[k]) && c[k].length)
    .map(k => `${k}: ${c[k].join(', ')}`);
  if (c.droppedSettings && Object.keys(c.droppedSettings).length) {
    parts.push(`settings dropped: ${Object.entries(c.droppedSettings).map(([id, s]) => `${id} (${Object.keys(s).join(', ')})`).join('; ')}`);
  }
  return parts.join(' | ') || 'no changes';
}
