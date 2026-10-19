/**
 * FL-10: loops always terminate — finite default cap, a no-progress guard,
 * and parse errors in breakIf/condition fail loudly instead of evaluating
 * to undefined forever.
 */
import { PlaybookEngine } from '../src/content/engine.js';
import { evaluateStrict, evaluate } from '../src/content/expression.js';

function run(steps) {
  const engine = new PlaybookEngine({ id: 'loop-test', version: 1, name: 'L', urlPattern: 'x', steps, settings: { delayMs: 1 } }, {});
  return engine.run().then(result => ({ engine, result }));
}

test('a breakIf loop that never makes progress stops (no-progress guard)', async () => {
  const { engine, result } = await run([
    { action: 'setVar', var: 'spins', value: 0 },
    { action: 'loop', breakIf: '$processedCount >= 5', steps: [{ action: 'wait', ms: 1 }] },
    { action: 'setVar', var: 'after', value: true }
  ]);
  expect(result.error).toBeUndefined();
  expect(engine.vars.after).toBe(true);
});

test('loops that keep making progress are not cut off early', async () => {
  const { engine } = await run([
    { action: 'loop', breakIf: '$processedCount >= 60', steps: [{ action: 'incrementVar', var: 'processedCount' }] }
  ]);
  expect(engine.vars.processedCount).toBe(60);
});

test('progress in a collected list counts as progress', async () => {
  const { engine } = await run([
    { action: 'setVar', var: 'rows', value: [] },
    { action: 'loop', breakIf: '$rows.length >= 30', steps: [{ action: 'appendArray', var: 'rows', items: ['x'] }] }
  ]);
  expect(engine.vars.rows).toHaveLength(30);
});

test('a breakIf loop has a finite default cap (100000)', async () => {
  const { engine } = await run([
    { action: 'loop', breakIf: '$processedCount < 0', steps: [{ action: 'incrementVar', var: 'processedCount' }] }
  ]);
  expect(engine.vars.processedCount).toBe(100000);
});

test('a typo in breakIf fails the run instead of looping forever', async () => {
  const { result } = await run([
    { action: 'loop', breakIf: '$processedCount >=', steps: [{ action: 'incrementVar', var: 'processedCount' }] }
  ]);
  expect(result.error).toMatch(/Invalid expression "\$processedCount >="/);
});

test('a typo in a conditional fails the run', async () => {
  const { result } = await run([{ action: 'conditional', condition: '$a ==== 1', onTrue: [] }]);
  expect(result.error).toMatch(/Invalid expression/);
});

test('evaluateStrict throws only on parse errors; unset vars stay falsy', () => {
  expect(() => evaluateStrict('$a &&', {})).toThrow(/Invalid expression/);
  expect(evaluateStrict('$missing.deep.path', {})).toBeUndefined();
  expect(evaluateStrict('!$missing', {})).toBe(true);
  expect(evaluate('$a &&', {})).toBeUndefined(); // lenient form unchanged
});

test('trailing junk and unknown characters are syntax errors', () => {
  expect(() => evaluateStrict('$a 1', { a: 1 })).toThrow(/Invalid expression/);
  expect(() => evaluateStrict('$a == 1 junk', { a: 1 })).toThrow(/Invalid expression/);
  expect(() => evaluateStrict('$a # 1', { a: 1 })).toThrow(/unexpected character/);
  expect(evaluate('$a 1', { a: 1 })).toBeUndefined();
});

test('every shipped breakIf / condition parses strictly', async () => {
  const { DEFAULT_PLAYBOOKS } = await import('../src/defaults/playbooks.js');
  const { DEFAULT_FRAGMENTS } = await import('../src/defaults/fragments.js');
  const exprs = [];
  const walk = (steps, where) => (steps || []).forEach((s, i) => {
    if (s.breakIf) exprs.push([`${where}[${i}].breakIf`, s.breakIf]);
    if (s.condition) exprs.push([`${where}[${i}].condition`, s.condition]);
    walk(s.steps, `${where}[${i}].steps`); walk(s.onTrue, `${where}[${i}].onTrue`); walk(s.onFalse, `${where}[${i}].onFalse`);
  });
  for (const [id, pb] of Object.entries(DEFAULT_PLAYBOOKS)) walk(pb.steps, id);
  for (const [n, f] of Object.entries(DEFAULT_FRAGMENTS)) walk(f.steps, `fragment:${n}`);
  expect(exprs.length).toBeGreaterThan(30);
  const bad = exprs.filter(([, e]) => { try { evaluateStrict(e, {}); return false; } catch { return true; } });
  expect(bad).toEqual([]);
});
