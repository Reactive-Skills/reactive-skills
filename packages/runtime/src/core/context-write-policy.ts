import type { SkillManifest, StateDefinition, TransitionDefinition } from './types.js';

/** Capability advertised by runtimes that enforce `readonly_context_keys` and `context_writes: declared` (#146). */
export const CONTEXT_WRITE_POLICY_CAPABILITY = 'context.write_policy';

/** Context keys the runtime itself writes from human responses; a manifest cannot make them read-only. */
export const RUNTIME_OWNED_KEYS: Record<string, true> = { user_feedback: true, user_choice: true };

export interface ContextWritePolicyIssue {
  path: (string | number)[];
  message: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Context keys a signal payload asks to write: top-level fields named in `context_keys`, then `contextUpdates` keys.
 * # Performance & Risk Budget
 * - Tier: P0 (< 5ms)
 * - Complexity: O(k + u), declared keys and explicit updates
 * - Cyclomatic Complexity (CC): target <= 4
 * - Branch Coverage: target >= 90%
 * - CRAP Score: target <= 10.0
 */
export function signalWrittenKeys(contextKeys: readonly string[], payload: Record<string, any> | undefined): string[] {
  const keys = new Set<string>();
  for (const key of contextKeys) {
    if (payload?.[key] !== undefined) keys.add(key);
  }
  if (isPlainObject(payload?.contextUpdates)) {
    for (const key of Object.keys(payload.contextUpdates)) keys.add(key);
  }
  return [...keys];
}

/** True when the manifest opts into either write restriction. */
export function hasContextWritePolicy(manifest: Pick<SkillManifest, 'readonly_context_keys' | 'context_writes'>): boolean {
  return (manifest.readonly_context_keys?.length ?? 0) > 0 || manifest.context_writes === 'declared';
}

/** Keys in `keys` the manifest marks read-only. */
export function readonlyKeysIn(manifest: Pick<SkillManifest, 'readonly_context_keys'>, keys: Iterable<string>): string[] {
  const readonly = new Set(manifest.readonly_context_keys ?? []);
  return [...keys].filter((key) => readonly.has(key));
}

/** A copy of `context` without the manifest's read-only keys, for context a run inherits from a parent. */
export function withoutReadonlyKeys(manifest: Pick<SkillManifest, 'readonly_context_keys'>, context: Record<string, any>): Record<string, any> {
  const readonly = manifest.readonly_context_keys;
  if (!readonly?.length) return context;
  const copy = { ...context };
  for (const key of readonly) delete copy[key];
  return copy;
}

/** Keys outside a transition's declared `writes`. */
export function undeclaredWrites(transition: Pick<TransitionDefinition, 'writes'>, keys: readonly string[]): string[] {
  const allowed = new Set(transition.writes ?? []);
  return keys.filter((key) => !allowed.has(key));
}

/** One-line refusal reason for a write the policy rejects. */
export function contextWriteRefusal(signalName: string, readonlyKeys: readonly string[], undeclared: readonly string[]): string | undefined {
  if (readonlyKeys.length > 0) {
    return `Signal '${signalName}' refused: context key(s) ${readonlyKeys.join(', ')} are read-only and take their values from default_context.`;
  }
  if (undeclared.length > 0) {
    return `Signal '${signalName}' refused: context key(s) ${undeclared.join(', ')} are not in the writes list of the transition handling it.`;
  }
  return undefined;
}

/**
 * Manifest issues for read-only keys and declared writes; reported by schema validation.
 * # Performance & Risk Budget
 * - Tier: P2 (< 100ms)
 * - Complexity: O(s + t + w), states, transitions and declared keys
 * - Cyclomatic Complexity (CC): target <= 15
 * - Branch Coverage: target >= 80%
 * - CRAP Score: target <= 25.0
 */
export function contextWritePolicyIssues(manifest: SkillManifest): ContextWritePolicyIssue[] {
  const issues: ContextWritePolicyIssue[] = [];
  const contextKeys = new Set(manifest.context_keys ?? []);
  const readonly = new Set(manifest.readonly_context_keys ?? []);
  const strict = manifest.context_writes === 'declared';

  for (const key of readonly) {
    const path = ['readonly_context_keys'];
    if (!contextKeys.has(key)) issues.push({ path, message: `readonly_context_keys entry '${key}' must be listed in context_keys` });
    if (!isPlainObject(manifest.default_context) || !(key in manifest.default_context)) {
      issues.push({ path, message: `readonly_context_keys entry '${key}' must have a value in default_context` });
    }
    if (RUNTIME_OWNED_KEYS[key]) issues.push({ path, message: `readonly_context_keys entry '${key}' is written by the runtime from human responses` });
  }

  const visit = (states: Record<string, StateDefinition> | undefined, prefix: string[]): void => {
    for (const [name, state] of Object.entries(states ?? {})) {
      const at = [...prefix, name];
      for (const hook of ['on_enter', 'on_exit'] as const) {
        for (const [index, action] of (state[hook] ?? []).entries()) {
          for (const key of readonlyKeysIn(manifest, Object.keys(action.set_context ?? {}))) {
            issues.push({ path: ['states', ...at, hook, index], message: `${hook} set_context writes read-only context key '${key}'` });
          }
        }
      }
      const recordAs = state.runtime_action?.record_as;
      if (recordAs && readonly.has(recordAs)) {
        issues.push({ path: ['states', ...at, 'runtime_action', 'record_as'], message: `runtime_action record_as writes read-only context key '${recordAs}'` });
      }
      for (const [signal, raw] of Object.entries(state.transitions ?? {})) {
        if (typeof raw === 'string' || raw.writes === undefined) continue;
        const path = ['states', ...at, 'transitions', signal, 'writes'];
        if (!strict) issues.push({ path, message: `writes on ${at.join('.')} ${signal} has no effect unless context_writes is 'declared'` });
        for (const key of raw.writes) {
          if (!contextKeys.has(key)) issues.push({ path, message: `writes entry '${key}' must be listed in context_keys` });
          if (readonly.has(key)) issues.push({ path, message: `writes entry '${key}' is read-only` });
        }
      }
      visit(state.substates, at);
    }
  };
  visit(manifest.states, []);
  return issues;
}
