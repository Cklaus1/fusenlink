/**
 * Playbook validation — checks structure before storage.
 * Prevents silent runtime failures from malformed JSON.
 */

import { ACTION_REGISTRY } from '../content/actions/index.js';
import { parseExpression } from './expression.js';
import { registryFor } from './registries.js';
import { DEFAULT_FRAGMENTS } from '../defaults/fragments.js';
import { missingStepField } from './step-fields.js';
import { MAX_RELOAD_PASSES } from './constants.js';

const CONTROL_FLOW_ACTIONS = ['loop', 'forEach', 'conditional', 'break', 'callSteps'];
const ALL_KNOWN_ACTIONS = [...Object.keys(ACTION_REGISTRY), ...CONTROL_FLOW_ACTIONS];

const REQUIRED_FIELDS = ['id', 'version', 'name', 'urlPattern', 'steps'];

/**
 * Validate a playbook definition.
 *
 * Returns `{ valid, errors, warnings }`:
 *  - `errors` block save (valid=false when present)
 *  - `warnings` are informational — surfaced to the user but don't block save.
 *    Bug 27: `looksStaticallyFalse` matches now feed warnings instead of
 *    errors so that intentional placeholders like `breakIf: 'false'` (used
 *    during playbook authoring/testing) don't refuse to save.
 *
 * Existing callers that destructure `{ valid, errors }` continue to work;
 * `warnings` is additive.
 * @param {Object} playbook
 * @returns {{ valid: boolean, errors: string[], warnings: string[] }}
 */
/**
 * @param {Object} playbook
 * @param {Object} [opts]
 * @param {Object} [opts.registries] - selector registries by key (e.g.
 *   DEFAULT_SELECTOR_REGISTRIES); when given, every selector key a step uses
 *   must exist in the playbook's registry (warning otherwise).
 */
const NUMERIC_SETTINGS = ['delayMs', 'maxItems', 'scrollRetries', 'scrollWaitMs', 'securityCheckInterval', 'maxPages', 'maxPosts', 'maxComments', 'maxConversations'];

export function validatePlaybook(playbook, { registries } = {}) {
  const errors = [];
  const warnings = [];

  if (!playbook || typeof playbook !== 'object') {
    return { valid: false, errors: ['Playbook must be a non-null object'], warnings };
  }

  // Required fields
  for (const field of REQUIRED_FIELDS) {
    if (!playbook[field]) {
      errors.push(`Missing required field: "${field}"`);
    }
  }

  // Type checks
  if (playbook.version && typeof playbook.version !== 'number') {
    errors.push('"version" must be a number');
  }

  if (playbook.urlPattern) {
    try {
      new RegExp(playbook.urlPattern);
    } catch {
      errors.push(`Invalid urlPattern regex: "${playbook.urlPattern}"`);
    }
  }

  if (playbook.trustLevel && !['auto', 'review', 'interactive'].includes(playbook.trustLevel)) {
    errors.push(`Invalid trustLevel: "${playbook.trustLevel}" (must be auto, review, or interactive)`);
  }

  // Numeric settings the engine's steps use as counts and delays. A string
  // or negative value silently changed behaviour — "500" made every wait 0
  // ms before AR-18.
  for (const key of NUMERIC_SETTINGS) {
    const v = playbook.settings?.[key];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
      errors.push(`settings.${key} must be a non-negative number (got ${JSON.stringify(v)})`);
    }
  }

  // Playbook-local fragments (take precedence over the shared library)
  const fragments = { ...DEFAULT_FRAGMENTS };
  if (playbook.fragments !== undefined) {
    if (!playbook.fragments || typeof playbook.fragments !== 'object' || Array.isArray(playbook.fragments)) {
      errors.push('"fragments" must be an object of name → fragment');
    } else {
      Object.assign(fragments, playbook.fragments);
      for (const [name, fragment] of Object.entries(playbook.fragments)) {
        checkFragmentShape(fragment, `fragments.${name}`, errors, warnings, fragments);
      }
    }
  }

  // Run again after a page reload while `while` holds (run-dispatch.js).
  if (playbook.repeatAfterReload !== undefined) {
    const r = playbook.repeatAfterReload;
    if (!r || typeof r !== 'object' || typeof r.while !== 'string') {
      errors.push('"repeatAfterReload" must be { while: "<expression>", maxPasses: <n> }');
    } else {
      try { parseExpression(r.while); } catch (err) { errors.push(`repeatAfterReload.while: invalid expression "${r.while}": ${err.message}`); }
      if (!(Number.isInteger(r.maxPasses) && r.maxPasses >= 1 && r.maxPasses <= MAX_RELOAD_PASSES)) {
        errors.push(`repeatAfterReload.maxPasses must be a whole number from 1 to ${MAX_RELOAD_PASSES} (got ${JSON.stringify(r.maxPasses)})`);
      }
    }
  }
  if (playbook.hidden !== undefined && typeof playbook.hidden !== 'boolean') {
    errors.push('"hidden" must be true or false');
  }
  if (playbook.freshPage !== undefined && typeof playbook.freshPage !== 'boolean') {
    errors.push('"freshPage" must be true or false');
  }
  if (playbook.resultVars !== undefined && !(Array.isArray(playbook.resultVars) && playbook.resultVars.every(v => typeof v === 'string' && v))) {
    errors.push('"resultVars" must be an array of variable names');
  }

  // Validate steps
  if (Array.isArray(playbook.steps)) {
    if (playbook.steps.length === 0) {
      errors.push('"steps" array must not be empty');
    } else {
      validateSteps(playbook.steps, errors, warnings, 'steps', fragments);
      if (registries && playbook.selectors && !registries[playbook.selectors]) {
        warnings.push(`selectors: registry "${playbook.selectors}" does not exist`);
      } else if (registries && playbook.selectors) {
        const merged = registryFor(registries, playbook.selectors);
        checkSelectorKeys(playbook.steps, merged, playbook.selectors, warnings, 'steps');
        // Fragments run against the calling playbook's registry, so check
        // the ones it calls (directly or nested) the same way.
        for (const name of calledFragments(playbook.steps, fragments)) {
          checkSelectorKeys(fragments[name].steps, merged, playbook.selectors, warnings, `fragments.${name}.steps`);
        }
      }
    }
  } else if (playbook.steps) {
    errors.push('"steps" must be an array');
  }

  return { valid: errors.length === 0, errors, warnings };
}

// Step fields that name a selector-registry key, per action.
const SELECTOR_KEY_FIELDS = ['selector', 'fallbackKey', 'containerSelector', 'verificationKey'];

/** Names of fragments reachable through callSteps from `steps` (each once). */
function calledFragments(steps, fragments, seen = new Set()) {
  const walk = (list) => (list || []).forEach((s) => {
    if (!s || typeof s !== 'object') return;
    if (s.action === 'callSteps' && fragments[s.fragment] && !seen.has(s.fragment)) {
      seen.add(s.fragment);
      walk(fragments[s.fragment].steps);
    }
    for (const k of ['steps', 'onTrue', 'onFalse']) walk(s[k]);
  });
  walk(steps);
  return seen;
}

/** Warn for every selector key a step uses that its registry doesn't define. */
function checkSelectorKeys(steps, registry, registryName, warnings, path) {
  (steps || []).forEach((step, i) => {
    if (!step || typeof step !== 'object') return;
    const stepPath = `${path}[${i}]`;
    const keys = [];
    for (const f of SELECTOR_KEY_FIELDS) if (typeof step[f] === 'string') keys.push([f, step[f]]);
    for (const [name, spec] of Object.entries(step.selectors || {})) if (spec && spec.selector) keys.push([`selectors.${name}`, spec.selector]);
    for (const [name, spec] of Object.entries(step.fields || {})) if (spec && spec.childSelector) keys.push([`fields.${name}`, spec.childSelector]);
    for (const [field, key] of keys) {
      if (!(key in registry)) warnings.push(`${stepPath}.${field}: selector "${key}" is not in registry "${registryName}"`);
    }
    for (const nested of ['steps', 'onTrue', 'onFalse']) checkSelectorKeys(step[nested], registry, registryName, warnings, `${stepPath}.${nested}`);
  });
}

// Text the user sees; a "$var" inside it only works when the whole string
// is an expression (starts with "$").
const DISPLAY_TEXT_FIELDS = ['title', 'body', 'message', 'label', 'placeholder'];

/**
 * Expression checks for one step: breakIf/condition and every string that
 * starts with "$" must parse; display text with an embedded "$var" that
 * isn't an expression is flagged (it renders literally).
 */
function checkStepExpressions(step, stepPath, errors, warnings) {
  const visit = (value, at) => {
    if (typeof value === 'string') {
      if (value.startsWith('$')) {
        try { parseExpression(value); } catch (err) { errors.push(`${at}: invalid expression "${value}": ${err.message}`); }
      }
      return;
    }
    if (Array.isArray(value)) value.forEach((v, i) => visit(v, `${at}[${i}]`));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) visit(v, `${at}.${k}`);
  };
  for (const [k, v] of Object.entries(step)) {
    if (k === 'steps' || k === 'onTrue' || k === 'onFalse') continue; // validated as steps
    if (k === 'breakIf' || k === 'condition') {
      if (typeof v === 'string') {
        try { parseExpression(v); } catch (err) { errors.push(`${stepPath}.${k}: invalid expression "${v}": ${err.message}`); }
      }
      continue;
    }
    visit(v, `${stepPath}.${k}`);
  }
  const texts = DISPLAY_TEXT_FIELDS.map(f => [f, step[f]]).concat((step.inputs || []).flatMap((inp, i) => [[`inputs[${i}].label`, inp && inp.label]]));
  for (const [f, text] of texts) {
    if (typeof text === 'string' && !text.startsWith('$') && /\$[A-Za-z_]/.test(text)) {
      warnings.push(`${stepPath}.${f}: "${text}" contains a $variable but isn't an expression (doesn't start with "$"), so it will display literally`);
    }
  }
}

/**
 * Validate a single step fragment (an entry of DEFAULT_FRAGMENTS or the
 * stored fragment library). Mirrors validatePlaybook's contract.
 * @param {Object} fragment
 * @param {Object} [library] - other fragments it may call (defaults to DEFAULT_FRAGMENTS)
 * @returns {{ valid: boolean, errors: string[], warnings: string[] }}
 */
export function validateFragment(fragment, library = DEFAULT_FRAGMENTS) {
  const errors = [];
  const warnings = [];
  checkFragmentShape(fragment, 'fragment', errors, warnings, library);
  return { valid: errors.length === 0, errors, warnings };
}

function checkFragmentShape(fragment, path, errors, warnings, library) {
  if (!fragment || typeof fragment !== 'object') {
    errors.push(`${path}: must be an object`);
    return;
  }
  if (!Array.isArray(fragment.steps) || fragment.steps.length === 0) {
    errors.push(`${path}: "steps" must be a non-empty array`);
  } else {
    validateSteps(fragment.steps, errors, warnings, `${path}.steps`, library);
  }
  if (fragment.params !== undefined &&
      (!Array.isArray(fragment.params) || fragment.params.some(p => typeof p !== 'string'))) {
    errors.push(`${path}: "params" must be an array of strings`);
  }
  if (fragment.returns !== undefined && typeof fragment.returns !== 'string') {
    errors.push(`${path}: "returns" must be an expression string`);
  }
}

/**
 * Recursively validate step arrays.
 * @param {Object[]} steps
 * @param {string[]} errors
 * @param {string[]} warnings
 * @param {string} path - For error messages
 */
function validateSteps(steps, errors, warnings, path, fragments = DEFAULT_FRAGMENTS) {
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const stepPath = `${path}[${i}]`;

    if (!step || typeof step !== 'object') {
      errors.push(`${stepPath}: step must be an object`);
      continue;
    }

    if (!step.action) {
      errors.push(`${stepPath}: missing "action" field`);
      continue;
    }

    if (!ALL_KNOWN_ACTIONS.includes(step.action)) {
      errors.push(`${stepPath}: unknown action "${step.action}"`);
    }
    // The engine silently skips such a step (or fails a `required` one), so
    // catch it at push time instead (AR-17).
    const missingField = missingStepField(step);
    if (missingField) errors.push(`${stepPath}: "${step.action}" needs "${missingField}"`);
    checkStepExpressions(step, stepPath, errors, warnings);

    // Validate nested steps in control flow
    if (step.action === 'loop' || step.action === 'forEach') {
      if (step.steps) validateSteps(step.steps, errors, warnings, `${stepPath}.steps`, fragments);
    }
    if (step.action === 'conditional') {
      if (!step.condition) {
        errors.push(`${stepPath}: conditional requires "condition"`);
      }
      if (step.onTrue) validateSteps(step.onTrue, errors, warnings, `${stepPath}.onTrue`, fragments);
      if (step.onFalse) validateSteps(step.onFalse, errors, warnings, `${stepPath}.onFalse`, fragments);
    }
    // Bug 11: loops without a termination guard silently spin forever.
    if (step.action === 'loop') {
      if (!step.breakIf && typeof step.maxIterations !== 'number' && typeof step.safetyCap !== 'number') {
        errors.push(`${stepPath}: loop requires "breakIf" expression OR a "safetyCap"/"maxIterations" number`);
      }
      // Bug 16/27: a literal `breakIf: 'false'` (or another statically-false
      // literal with no $variable references) will never break the loop.
      // We surface this as a *warning* rather than an error so authors can
      // intentionally stub `breakIf: 'false'` while iterating on a playbook
      // (Bug 27). The catch is conservative — only well-known constants.
      if (step.breakIf && looksStaticallyFalse(step.breakIf)) {
        warnings.push(`${stepPath}: breakIf "${step.breakIf}" appears to always be false — loop will never break`);
      }
    }
    if (step.action === 'callSteps') {
      const fragment = step.fragment && fragments[step.fragment];
      if (!step.fragment) {
        errors.push(`${stepPath}: callSteps requires "fragment"`);
      } else if (!fragment) {
        // May still exist in the user's stored fragment library.
        warnings.push(`${stepPath}: fragment "${step.fragment}" is not a shipped or playbook-local fragment`);
      } else {
        const missing = (fragment.params || []).filter(p => !(p in (step.with || {})));
        if (missing.length) {
          errors.push(`${stepPath}: fragment "${step.fragment}" missing argument(s): ${missing.join(', ')}`);
        }
      }
      if (step.with !== undefined && (typeof step.with !== 'object' || Array.isArray(step.with))) {
        errors.push(`${stepPath}: "with" must be an object`);
      }
    }
    if (step.action === 'forEach') {
      if (!step.items) errors.push(`${stepPath}: forEach requires "items"`);
      if (!step.itemVar) errors.push(`${stepPath}: forEach requires "itemVar"`);
    }
  }
}

/**
 * Bug 4 / Bug 16: detect breakIf expressions that are well-known static
 * falsy literals AND have no $variable references.
 *
 * Conservative: it catches the common typos (`'false'`, `'0'`, `'null'`,
 * `''`) but won't catch composed expressions like `'0 + 0'`. The validator
 * flags obvious mistakes; it doesn't evaluate.
 * @param {string} expr
 * @returns {boolean}
 */
export function looksStaticallyFalse(expr) {
  if (!expr || typeof expr !== 'string') return false;
  const trimmed = expr.trim();
  // If expr references any $variable, can't statically evaluate.
  if (/\$\w/.test(trimmed)) return false;
  // Match well-known static-false literals only.
  return /^(false|0|null|undefined|''|"")$/.test(trimmed);
}

const VALID_STRATEGY_TYPES = [
  'css', 'cssWithText', 'ariaLabel', 'textExact', 'textMatch', 'hasChild',
  // v4: walk-from-heading / walk-from-anchor strategies (use anchorSelector /
  // headingSelector + text instead of `value`)
  'sectionByHeading', 'walkFromAnchor'
];

// Strategy types that don't require a top-level `value` field. ariaLabel uses
// `pattern`; sectionByHeading uses `headingSelector`+`text`; walkFromAnchor
// uses `anchorSelector`+`relative`+`then`.
const STRATEGY_TYPES_WITHOUT_VALUE = new Set([
  'ariaLabel', 'sectionByHeading', 'walkFromAnchor'
]);

/**
 * Bug 1: top-level metadata keys in a selector registry are not selector
 * entries — they're documentation/version fields. The previous
 * `key === 'version'` check missed `description`, `notes`, `updatedAt`,
 * causing shipped registries with those fields to fail validation.
 */
const SELECTOR_METADATA_KEYS = new Set(['version', 'description', 'notes', 'updatedAt']);

/**
 * Bug 18: validate a selector registry (the value side of
 * DEFAULT_SELECTOR_REGISTRIES — e.g. the object under
 * `linkedin.invitations`). Mirrors validatePlaybook's contract so callers
 * can use the same { valid, errors } pattern.
 * @param {Object} registry
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateSelectorRegistry(registry) {
  const errors = [];
  if (!registry || typeof registry !== 'object') {
    return { valid: false, errors: ['Registry must be an object'] };
  }
  if (!Object.keys(registry).some(k => !SELECTOR_METADATA_KEYS.has(k))) {
    return { valid: false, errors: ['Registry has no selector entries'] };
  }
  for (const [key, entry] of Object.entries(registry)) {
    if (SELECTOR_METADATA_KEYS.has(key)) continue; // metadata: version/description/notes/updatedAt
    if (!entry || typeof entry !== 'object') {
      errors.push(`${key}: entry must be an object`);
      continue;
    }
    if (!Array.isArray(entry.strategies) || entry.strategies.length === 0) {
      errors.push(`${key}: strategies must be a non-empty array`);
      continue;
    }
    for (let i = 0; i < entry.strategies.length; i++) {
      const s = entry.strategies[i];
      if (!s || typeof s !== 'object') {
        errors.push(`${key}.strategies[${i}]: must be an object`);
        continue;
      }
      if (!s.type) {
        errors.push(`${key}.strategies[${i}]: missing type`);
        continue;
      }
      if (!VALID_STRATEGY_TYPES.includes(s.type)) {
        errors.push(`${key}.strategies[${i}]: unknown type "${s.type}"`);
        continue;
      }
      // Some strategies don't use a top-level `value` (ariaLabel uses
      // `pattern`; sectionByHeading / walkFromAnchor use heading/anchor
      // selectors). For those, value is optional.
      if (typeof s.value !== 'string' && !STRATEGY_TYPES_WITHOUT_VALUE.has(s.type)) {
        errors.push(`${key}.strategies[${i}]: missing value (string)`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}
