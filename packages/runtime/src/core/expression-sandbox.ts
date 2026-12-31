import vm from 'node:vm';

const CPU_LIMIT_MS = 100;
const MAX_TRIES = 20;
export const EXPRESSION_TIMEOUT_CODE = 'ERR_SCRIPT_EXECUTION_TIMEOUT';

/**
 * Run a short manifest expression in `node:vm`, with a fresh `sandbox()` for each try. This is not a security boundary.
 * The `timeout` option counts wall-clock time, so a busy machine can use it up before the expression has run.
 * A timeout with little CPU time used is therefore tried again (#171).
 * # Performance & Risk Budget
 * - Tier: P0 (< 5ms); an endless expression is stopped after about 100ms of CPU time, or 20 tries
 * - Complexity: O(v) per try, copied values, plus the expression
 * - Cyclomatic Complexity (CC): target <= 5
 * - Branch Coverage: target 100%
 * - CRAP Score: target <= 5
 */
export function runExpression(source: string, sandbox: () => vm.Context): unknown {
  const script = new vm.Script(source);
  let cpuMs = 0;
  for (let tries = 1; ; tries++) {
    const context = vm.createContext(sandbox(), { codeGeneration: { strings: false, wasm: false } });
    const start = process.cpuUsage();
    try {
      return script.runInContext(context, { timeout: CPU_LIMIT_MS });
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== EXPRESSION_TIMEOUT_CODE) throw error;
      const used = process.cpuUsage(start);
      cpuMs += (used.user + used.system) / 1000;
      // CPU time is reported in steps of up to 16ms, so an endless expression can show slightly less than the limit.
      if (cpuMs >= CPU_LIMIT_MS * 0.8 || tries === MAX_TRIES) {
        throw Object.assign(new Error('timed out. The expression may never end, or this machine is overloaded.'), { code: EXPRESSION_TIMEOUT_CODE });
      }
    }
  }
}
