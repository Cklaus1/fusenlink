/**
 * Selector registries are per page ('linkedin.invitations', ...). Entries
 * every page needs — modal dismissal, security-check detection, the message
 * composer — live once in a base registry merged underneath each page's.
 */

export const BASE_REGISTRY_KEY = 'linkedin.base';

/**
 * The effective registry for a playbook: base entries, overridden by the
 * page registry's own (including its `version`).
 * @param {Object} registries - all registries by key
 * @param {string} key - the playbook's `selectors` key
 * @returns {Object}
 */
export function registryFor(registries, key) {
  return { ...(registries?.[BASE_REGISTRY_KEY] || {}), ...(registries?.[key] || {}) };
}
