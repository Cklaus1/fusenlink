/**
 * Tests for the callSteps action: reusable step fragments with arguments,
 * return values, scoping, and validation.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { validatePlaybook, validateFragment } from '../src/shared/playbook-validator.js';
import { DEFAULT_FRAGMENTS } from '../src/defaults/fragments.js';
import { DEFAULT_PLAYBOOKS } from '../src/defaults/playbooks.js';

function makePlaybook(steps, extra = {}) {
  return { id: 'test', version: 1, name: 'Test', urlPattern: 'test', steps, settings: {}, ...extra };
}

const library = {
  greet: {
    params: ['who'],
    steps: [{ action: 'setVar', var: 'greeting', value: "$args.who + '!'" }],
    returns: '$greeting'
  },
  outer: {
    params: ['x'],
    steps: [
      { action: 'callSteps', fragment: 'greet', with: { who: "$args.x + ' inner'" }, var: 'innerResult' },
      { action: 'setVar', var: 'seenX', value: '$args.x' }
    ],
    returns: '$innerResult'
  },
  breaker: { steps: [{ action: 'incrementVar', var: 'count' }, { action: 'break' }] },
  recurse: { steps: [{ action: 'callSteps', fragment: 'recurse' }] }
};

beforeEach(() => {
  const store = new Map();
  chrome.storage.local.get.mockImplementation((keys, cb) => {
    const out = {};
    const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || {});
    for (const k of list) if (store.has(k)) out[k] = store.get(k);
    cb(out);
  });
  chrome.storage.local.set.mockImplementation((items, cb) => {
    for (const [k, v] of Object.entries(items)) store.set(k, v);
    if (cb) cb();
  });
});

async function run(steps, { fragments = library, extra } = {}) {
  const engine = new PlaybookEngine(makePlaybook(steps, extra), {}, {}, { fragments });
  const result = await engine.run();
  return { engine, result };
}

describe('callSteps', () => {
  test('binds `with` args as $args and stores `returns` in var', async () => {
    const { engine } = await run([
      { action: 'setVar', var: 'name', value: 'Jane' },
      { action: 'callSteps', fragment: 'greet', with: { who: '$name' }, var: 'out' }
    ]);
    expect(engine.vars.out).toBe('Jane!');
  });

  test('nested calls see their own $args and restore the caller\'s afterwards', async () => {
    const { engine } = await run([
      { action: 'callSteps', fragment: 'outer', with: { x: 'A' }, var: 'out' }
    ]);
    expect(engine.vars.out).toBe('A inner!');
    expect(engine.vars.seenX).toBe('A');
    expect(engine.vars.args).toBeUndefined();
  });

  test('a playbook-local fragment overrides the shared library', async () => {
    const { engine } = await run(
      [{ action: 'callSteps', fragment: 'greet', with: { who: 'Sam' }, var: 'out' }],
      { extra: { fragments: { greet: { params: ['who'], steps: [{ action: 'setVar', var: 'g', value: 'local' }], returns: '$g' } } } }
    );
    expect(engine.vars.out).toBe('local');
  });

  test('break inside a fragment breaks the caller\'s loop', async () => {
    const { engine } = await run([
      { action: 'setVar', var: 'count', value: 0 },
      { action: 'loop', maxIterations: 5, steps: [{ action: 'callSteps', fragment: 'breaker' }] },
      { action: 'setVar', var: 'after', value: true }
    ]);
    expect(engine.vars.count).toBe(1);
    expect(engine.vars.after).toBe(true);
  });

  test('missing required args, unknown fragments and recursion fail the run', async () => {
    expect((await run([{ action: 'callSteps', fragment: 'greet' }])).result.error).toMatch(/missing argument\(s\): who/);
    expect((await run([{ action: 'callSteps', fragment: 'nope' }])).result.error).toMatch(/unknown fragment "nope"/);
    expect((await run([{ action: 'callSteps', fragment: 'recurse' }])).result.error).toMatch(/nesting deeper than/);
  });

  test('emits a call trace event', async () => {
    const traces = [];
    chrome.runtime.sendMessage.mockImplementation((msg) => { if (msg.action === 'runTrace') traces.push(msg.entry); });
    await run([{ action: 'callSteps', fragment: 'greet', with: { who: 'x' } }]);
    chrome.runtime.sendMessage.mockReset();
    expect(traces.find(e => e.kind === 'call')).toMatchObject({ fragment: 'greet' });
  });
});

describe('validator', () => {
  test('every shipped fragment and playbook validates without warnings', () => {
    for (const [name, f] of Object.entries(DEFAULT_FRAGMENTS)) {
      expect({ name, ...validateFragment(f) }).toMatchObject({ name, valid: true, warnings: [] });
    }
    for (const [id, pb] of Object.entries(DEFAULT_PLAYBOOKS)) {
      expect({ id, ...validatePlaybook(pb) }).toMatchObject({ id, valid: true, warnings: [] });
    }
  });

  test('rejects callSteps without fragment or with missing args; warns on unknown fragment', () => {
    const v = (steps, extra) => validatePlaybook(makePlaybook(steps, extra));
    expect(v([{ action: 'callSteps' }]).errors[0]).toMatch(/requires "fragment"/);
    expect(v([{ action: 'callSteps', fragment: 'addRecipient' }]).errors[0]).toMatch(/missing argument\(s\): query/);
    const unknown = v([{ action: 'callSteps', fragment: 'mine' }]);
    expect(unknown.valid).toBe(true);
    expect(unknown.warnings[0]).toMatch(/not a shipped or playbook-local fragment/);
    expect(v([{ action: 'callSteps', fragment: 'mine' }], { fragments: { mine: { steps: [{ action: 'log', message: 'x' }] } } }).warnings).toEqual([]);
  });

  test('validates playbook-local fragment shape', () => {
    const r = validatePlaybook(makePlaybook([{ action: 'log', message: 'x' }], { fragments: { bad: { steps: [] } } }));
    expect(r.errors[0]).toMatch(/fragments.bad: "steps" must be a non-empty array/);
  });
});
