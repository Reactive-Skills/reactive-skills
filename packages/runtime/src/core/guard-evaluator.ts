import path from 'node:path';
import fs from 'node:fs';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import { SignalEvent, JudgmentDefinition, JudgmentResult } from './types.js';
import { JudgmentEngine } from './judgment-engine.js';
import { inspectGuardModuleFormat } from './guard-module-format.js';

export interface GuardEvaluationContext {
  event: SignalEvent;
  context: Record<string, any>;
  currentState: string;
  skillDir?: string;
  /** True when an operator granted self-reported decisions for this workspace (ADR 0012). */
  selfReportAllowed?: boolean;
  /** A validated human decision for this transition's judgment (ADR 0012). */
  humanDecision?: 'approve' | 'reject';
  /** Remaining adapter budget and cooperative cancellation, supplied by bounded judgments. */
  timeout_ms?: number;
  signal?: AbortSignal;
}

const ALLOWED_GUARD_EXTENSIONS = ['.js', '.mjs', '.cjs'];

/** A guard function may return a boolean or `{ passed, reason }` so a refusal can say why (#32). */
function readGuardFunctionResult(result: unknown): { passed: boolean; reason?: string } {
  if (result !== null && typeof result === 'object' && 'passed' in result) {
    const { passed, reason } = result as { passed: unknown; reason?: unknown };
    return { passed: Boolean(passed), reason: typeof reason === 'string' && reason.trim() ? reason : undefined };
  }
  return { passed: Boolean(result) };
}

function describeJudgmentFailure(judgment: JudgmentDefinition, result: JudgmentResult): string {
  if (result.threshold?.field !== 'min_probability') {
    return `Judgment rejected: '${judgment.criterion}' (confidence: ${result.confidence})`;
  }
  const outcome = result.band === 'escalate' ? 'escalated' : 'rejected';
  return `Judgment ${outcome}: '${judgment.criterion}' (probability: ${result.probability}, min_probability: ${result.threshold.value})`;
}

/**
 * Names an inline guard reads as `context.<name>`, ignoring text inside strings and built-in object methods.
 * # Performance & Risk Budget
 * - Tier: P0 (< 5ms)
 * - Complexity: O(b), guard bytes
 * - Cyclomatic Complexity (CC): target <= 3
 * - Branch Coverage: target >= 90%
 * - CRAP Score: target <= 10
 */
export function guardContextReads(guard: string): string[] {
  const code = guard.replace(/`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ');
  const names = [...code.matchAll(/(?<![\w$.])context\??\.([A-Za-z_$][\w$]*)/g)].map((match) => match[1]);
  return [...new Set(names)].filter((name) => !(name in Object.prototype));
}

/** Add the context values a refusing guard could not find, so a typo does not look like the agent's mistake (#158). */
function withUnsetContext(reason: string, guard: string, context: Record<string, any> | undefined): string {
  const unset = guardContextReads(guard).filter((name) => context?.[name] === undefined);
  if (unset.length === 0) return reason;
  return `${reason}${/[.!?]$/.test(reason) ? '' : '.'} Not set in context: ${unset.join(', ')}.`;
}

/**
 * Guard Evaluator: Safely checks transition guards and domain invariants inside an isolated sandbox
 */
export class GuardEvaluator {
  /**
   * Evaluate a transition guard expression, custom JS function file, or snap-on judgment
   * Tier: P2 orchestration (< 100ms local), adapter waiting bounded separately.
   * Complexity: O(b + p²*d*i + e), input bytes, selected paths/depth and non-empty checked string bytes/object keys.
   * CRAP target <= 25 per evaluation path (CC <= 15, branch coverage >= 70%).
   */
  public static async evaluate(
    guardExpr: string | undefined,
    guardFunctionPath: string | undefined,
    evalContext: GuardEvaluationContext,
    judgment?: JudgmentDefinition,
    guardMessage?: string
  ): Promise<{
    passed: boolean;
    error?: string;
    judgmentResult?: JudgmentResult;
    fallbackTriggered?: boolean;
    fallbackTarget?: string;
  }> {
    // If no guard and no judgment defined, it unconditionally passes
    if (!guardExpr && !guardFunctionPath && !judgment) {
      return { passed: true };
    }

    let judgmentResult: JudgmentResult | undefined;
    let fallbackTriggered = false;
    let fallbackTarget: string | undefined;
    try {

      // 0. Evaluate snap-on judgment if defined
      if (judgment) {
        const jEval = await JudgmentEngine.evaluate(judgment, evalContext);
        judgmentResult = jEval;
        fallbackTriggered = Boolean(jEval.fallbackTriggered);
        fallbackTarget = jEval.fallbackTarget;

        if (!jEval.passed) {
          return {
            passed: false,
            error: jEval.error || describeJudgmentFailure(judgment, jEval),
            judgmentResult,
            fallbackTriggered,
            fallbackTarget,
          };
        }
      }
      // 1. Evaluate custom guard function file if specified (SEC-01)
      if (guardFunctionPath && evalContext.skillDir) {
        const ext = path.extname(guardFunctionPath).toLowerCase();
        if (!ALLOWED_GUARD_EXTENSIONS.includes(ext)) {
          return {
            passed: false,
            error: `Guard function must be a JavaScript file (.js, .mjs, .cjs): ${guardFunctionPath}`,
            judgmentResult, fallbackTriggered, fallbackTarget,
          };
        }

        const skillRoot = path.resolve(evalContext.skillDir);
        const fullPath = path.resolve(skillRoot, guardFunctionPath);
        const relativePath = path.relative(skillRoot, fullPath);
        if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
          return {
            passed: false,
            error: `Guard function path escapes skill directory: ${guardFunctionPath}`,
            judgmentResult, fallbackTriggered, fallbackTarget,
          };
        }

        if (fs.existsSync(fullPath)) {
          const realSkillRoot = fs.existsSync(skillRoot) ? fs.realpathSync(skillRoot) : skillRoot;
          const realFullPath = fs.realpathSync(fullPath);
          const realRel = path.relative(realSkillRoot, realFullPath);
          if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
            return {
              passed: false,
              error: `Guard function path escapes skill directory: ${guardFunctionPath}`,
              judgmentResult, fallbackTriggered, fallbackTarget,
            };
          }

          const fileUrl = pathToFileURL(realFullPath).href;
          let module: any;
          try {
            module = await import(fileUrl);
          } catch (importErr: any) {
            const hint = inspectGuardModuleFormat(realFullPath, guardFunctionPath).problem;
            return {
              passed: false,
              error: `Guard function ${guardFunctionPath} failed to load: ${importErr.message}. ${
                hint ?? 'Check the file for syntax errors, and that its module format (.js, .mjs, .cjs) matches how it is written.'
              }`,
              judgmentResult,
              fallbackTriggered,
              fallbackTarget,
            };
          }
          const fn = module.default || module.guard || module.check;
          if (typeof fn === 'function') {
            const { passed, reason } = readGuardFunctionResult(await fn(evalContext));
            return {
              passed,
              ...(passed ? {} : { error: reason ?? `Guard function ${guardFunctionPath} refused` }),
              judgmentResult,
              fallbackTriggered,
              fallbackTarget,
            };
          }
          return {
            passed: false,
            error: `Guard function file does not export a valid function (default, guard, check): ${guardFunctionPath}`,
            judgmentResult,
            fallbackTriggered,
            fallbackTarget,
          };
        } else {
          return {
            passed: false,
            error: `Guard function file not found: ${guardFunctionPath}`,
            judgmentResult,
            fallbackTriggered,
            fallbackTarget,
          };
        }
      }

      // 2. Evaluate inline expression using hardened node:vm sandbox
      if (guardExpr) {
        // Deep clone / sanitize sandbox variables to prevent prototype pollution or escape
        const sandbox = {
          event: JSON.parse(JSON.stringify(evalContext.event)),
          context: JSON.parse(JSON.stringify(evalContext.context || {})),
          currentState: String(evalContext.currentState),
          state: String(evalContext.currentState),
          payload: JSON.parse(JSON.stringify(evalContext.event.payload || {})),
          Boolean,
          Number,
          String,
          Array,
          Object,
          Math,
          JSON,
        };

        const vmContext = vm.createContext(sandbox, {
          codeGeneration: {
            strings: false, // Disable eval / new Function inside guard
            wasm: false,
          },
        });

        // Wrap expression safely with 100ms timeout
        const script = new vm.Script(`"use strict"; Boolean(${guardExpr})`);
        const passed = Boolean(script.runInContext(vmContext, { timeout: 100 }));

        return {
          passed,
          ...(passed ? {} : { error: withUnsetContext(guardMessage?.trim() ? guardMessage : `Guard refused: ${guardExpr}`, guardExpr, evalContext.context) }),
          judgmentResult,
          fallbackTriggered,
          fallbackTarget,
        };
      }

      return {
        passed: true,
        judgmentResult,
        fallbackTriggered,
        fallbackTarget,
      };
    } catch (err: any) {
      const reason = `Guard evaluation failed: ${err.message}`;
      return {
        passed: false,
        error: guardExpr && !guardFunctionPath ? withUnsetContext(reason, guardExpr, evalContext.context) : reason,
        judgmentResult, fallbackTriggered, fallbackTarget,
      };
    }
  }
}
