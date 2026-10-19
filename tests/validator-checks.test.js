/**
 * FL-16: the validator catches the classes of bug this hardening pass found.
 */
import { validatePlaybook } from '../src/shared/playbook-validator.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';
import { DEFAULT_SELECTOR_REGISTRIES } from '../src/defaults/selectors.js';

const pb = (steps, extra = {}) => ({ id: 't', version: 1, name: 'T', urlPattern: 'x', selectors: 'reg', steps, ...extra });
const registries = { reg: { version: 1, known: { strategies: [{ type: 'css', value: 'a' }] } } };

test('selector keys missing from the playbook registry are flagged (would have caught FL-11/FL-12)', () => {
  const r = validatePlaybook(pb([
    { action: 'find', selector: 'known', var: 'a' },
    { action: 'typeText', selector: 'missingInput', text: 'x' },
    { action: 'extractAll', var: 'rows', containerSelector: 'missingRow', fields: { n: { childSelector: 'missingName' } } },
    { action: 'conditional', condition: '$a', onTrue: [{ action: 'find', selector: 'nestedMissing', var: 'b' }] }
  ]), { registries });
  expect(r.warnings.join('\n')).toMatch(/"missingInput"[\s\S]*"missingRow"[\s\S]*"missingName"[\s\S]*"nestedMissing"/);
  expect(r.warnings.join('\n')).not.toMatch(/"known"/);
});

test('invalid expressions anywhere in a step are errors', () => {
  const r = validatePlaybook(pb([
    { action: 'loop', breakIf: '$x >=', steps: [{ action: 'log', message: 'x' }] },
    { action: 'setVar', var: 'y', value: '$a $b' },
    { action: 'callSteps', fragment: 'stop', with: { message: '$q +' } }
  ]));
  expect(r.valid).toBe(false);
  expect(r.errors.join('\n')).toMatch(/breakIf: invalid expression[\s\S]*value: invalid expression[\s\S]*with\.message: invalid expression/);
});

test('display text with an embedded $var that is not an expression is flagged', () => {
  const r = validatePlaybook(pb([
    { action: 'prompt', var: 'x', title: 'Message to $profile.name', body: '$profile.name + " ok"', options: ['OK'] },
    { action: 'log', message: 'Costs $5' }
  ]));
  expect(r.warnings).toHaveLength(1);
  expect(r.warnings[0]).toMatch(/title: "Message to \$profile\.name" .* display literally/);
});

test('a loop with only safetyCap is valid', () => {
  expect(validatePlaybook(pb([{ action: 'loop', safetyCap: 5, steps: [{ action: 'log', message: 'x' }] }])).valid).toBe(true);
});

test('every shipped playbook validates against its registry with no errors or warnings', () => {
  const problems = {};
  for (const [id, p] of Object.entries(DEFAULT_PLAYBOOKS)) {
    const r = validatePlaybook(p, { registries: DEFAULT_SELECTOR_REGISTRIES });
    if (r.errors.length || r.warnings.length) problems[id] = [...r.errors, ...r.warnings];
  }
  expect(problems).toEqual({});
});

test('saving a playbook through the router returns validator warnings (shown by `fusenlink playbook push`)', async () => {
  const { handleMessage } = await import('../src/background/message-router.js');
  const { seedStorage } = await import('./helpers/storage-fake.js');
  seedStorage({ selectors: registries, playbooks: {} });
  const r = await new Promise(res => handleMessage({ action: 'savePlaybook', playbook: pb([{ action: 'find', selector: 'typo', var: 'a' }]) }, null, res));
  expect(r.success).toBe(true);
  expect(r.warnings[0]).toMatch(/selector "typo" is not in registry "reg"/);
});

test('selector keys inside called fragments are checked against the playbook registry', () => {
  const r = validatePlaybook(pb([{ action: 'callSteps', fragment: 'frag' }], {
    fragments: { frag: { steps: [{ action: 'find', selector: 'typoInFragment', var: 'x' }] } }
  }), { registries });
  expect(r.warnings.join('\n')).toMatch(/fragments\.frag.*"typoInFragment" is not in registry "reg"/);
});
