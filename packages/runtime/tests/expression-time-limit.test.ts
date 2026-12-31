import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GuardEvaluator } from '../src/core/guard-evaluator.js';
import { ScriptJudgmentAdapter } from '../src/core/judgment-engine.js';
import { evaluatePureRuntimeAction } from '../src/core/runtime-actions.js';

// #171: the limit is for work an expression does, not for time it waits for a CPU.

const evalContext = {
  event: { id: '1', type: 'GO', timestamp: '', payload: { count: 1 } },
  context: { limit: 5 },
  currentState: 'A',
};
const guard = (expression: string) => GuardEvaluator.evaluate(expression, undefined, evalContext as never);
const criterion = (expression: string) =>
  new ScriptJudgmentAdapter().evaluate({ criterion: expression, type: 'predicate' } as never, evalContext as never);
const action = (expression: string) =>
  evaluatePureRuntimeAction({ kind: 'expression', expression, on_success: 'S', on_failure: 'F' }, { limit: 5 });

const timeout = () => Object.assign(new Error('Script execution timed out after 100ms'), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' });
const useCpu = (ms: number) => vi.spyOn(process, 'cpuUsage').mockReturnValue({ user: ms * 1000, system: 0 });
const runs = () => vi.spyOn(vm.Script.prototype, 'runInContext');

afterEach(() => vi.restoreAllMocks());

describe('expression time limit (#171)', () => {
  it('tries again when the time passed without CPU work', async () => {
    useCpu(0);
    const run = runs();
    run.mockImplementationOnce(() => { throw timeout(); });
    expect((await guard('payload.count < context.limit')).passed).toBe(true);
    run.mockImplementationOnce(() => { throw timeout(); });
    expect((await criterion('payload.count < context.limit')).passed).toBe(true);
    run.mockImplementationOnce(() => { throw timeout(); });
    expect(action('context.limit > 4')).toEqual({ value: true });
    expect(run).toHaveBeenCalledTimes(6);
  });

  it('gives every try its own copy of the values', async () => {
    useCpu(0);
    const original = vm.Script.prototype.runInContext;
    runs().mockImplementationOnce(function (this: vm.Script, ...args) {
      original.apply(this, args);
      throw timeout();
    });
    expect((await guard('(payload.count += 1) === 2')).passed).toBe(true);
  });

  it('stops at the first timeout when the expression used its CPU time', async () => {
    useCpu(100);
    const run = runs().mockImplementation(() => { throw timeout(); });
    expect((await guard('true')).passed).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('stops after 20 tries on a machine that never gives it CPU time', async () => {
    useCpu(0);
    const run = runs().mockImplementation(() => { throw timeout(); });
    expect((await guard('true')).passed).toBe(false);
    expect(run).toHaveBeenCalledTimes(20);
  });

  it('stops an endless expression and says why', async () => {
    const endless = '(() => { for (;;) {} })()';
    const reason = 'timed out. The expression may never end, or this machine is overloaded.';
    const refused = await guard(endless);
    expect(refused.passed).toBe(false);
    expect(refused.error).toBe(`Guard evaluation failed: ${reason} The signal itself was not judged.`);
    expect((await criterion(endless)).error).toBe(`Criterion threw: ${reason}`);
    expect(action(endless)).toEqual({ error: `Expression failed: ${reason}` });
  });

  it('does not repeat an expression that throws', async () => {
    const run = runs();
    expect((await guard('context.missing.length > 0')).error).toMatch(/Cannot read properties/);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
