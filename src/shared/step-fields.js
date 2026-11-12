/**
 * Fields each step action needs to do anything. Shared by the engine (which
 * skips a step that lacks one, and fails the run if the step is `required`)
 * and the validator (which rejects the playbook up front) — AR-17. An inner
 * array means "one of these".
 */
export const REQUIRED_FIELDS = {
  find: ['selector', 'var'],
  findAll: ['selector', 'var'],
  click: ['element'],
  wait: ['ms'],
  scroll: ['direction'],
  typeText: [['selector', 'element'], 'text'],
  extract: ['var'],
  navigate: ['url'],
  countElements: ['selector', 'var'],
  waitForElement: ['selector'],
  waitForNew: ['selector'],
  prompt: ['title', 'body', 'options', 'var'],
  log: ['message'],
  report: ['message'],
  getUrl: ['var'],
  getPageContent: ['var']
};

const present = (step, f) => step[f] !== undefined && step[f] !== null;

/**
 * @param {Object} step
 * @returns {string|null} the first missing field (alternatives joined by
 *   " or "), or null
 */
export function missingStepField(step) {
  for (const field of REQUIRED_FIELDS[step?.action] || []) {
    if (Array.isArray(field) ? !field.some(f => present(step, f)) : !present(step, field)) {
      return Array.isArray(field) ? field.join('" or "') : field;
    }
  }
  return null;
}
