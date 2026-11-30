import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { FSMEngine } from '../src/core/fsm-engine.js';
import { SkillManifestSchema } from '../src/core/types.js';
import { RUNTIME_ACTIONS_CAPABILITY } from '../src/core/runtime-actions.js';

const roots: string[] = [];
const engines: FSMEngine[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

const TIERS = { starter: { states: 4 }, standard: { states: 10 } };

/** The #146 reproduction: tier limits a guard reads, a self-transition, and a fit check. */
function orderManifest(policy: Record<string, unknown> = {}, writes: Record<string, string[]> = {}): Record<string, any> {
  const transition = (target: string, guard: string | undefined, signal: string) => ({
    target,
    ...(guard ? { guard } : {}),
    ...(writes[signal] ? { writes: writes[signal] } : {}),
  });
  return {
    schema_version: '2.1.0',
    name: 'write-policy',
    description: 'Context write policy fixture',
    initial_state: 'INTAKE',
    context_keys: ['tiers', 'tier', 'gaps', 'scope', 'note', 'flag'],
    default_context: { tiers: TIERS, tier: 'starter', gaps: [] },
    ...policy,
    states: {
      INTAKE: {
        initial_substate: 'CLARIFY',
        transitions: { ABORT: transition('DONE', undefined, 'ABORT_PARENT') },
        substates: {
          CLARIFY: {
            transitions: {
              QUESTIONS_DRAFTED: transition('INTAKE.CLARIFY', 'Array.isArray(payload.gaps)', 'QUESTIONS_DRAFTED'),
              NO_GAPS: transition('INTAKE.FIT', 'context.gaps.length === 0', 'NO_GAPS'),
              ABORT: transition('DONE', 'payload.force === true', 'ABORT_CHILD'),
            },
          },
          FIT: {
            transitions: {
              FITS: transition('DONE', 'payload.scope.states <= context.tiers[context.tier].states', 'FITS'),
            },
          },
        },
      },
      DONE: {},
    },
  };
}

function workspace(manifest: Record<string, any>): { root: string; skillDir: string; open: (options?: Record<string, any>) => FSMEngine; write: (next: Record<string, any>) => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'context-write-policy-'));
  roots.push(root);
  const skillDir = path.join(root, 'skill');
  fs.mkdirSync(skillDir);
  const write = (next: Record<string, any>) => fs.writeFileSync(path.join(skillDir, 'skill.yaml'), yaml.dump(next));
  write(manifest);
  return {
    root,
    skillDir,
    write,
    // Each open() mirrors one CLI invocation: a fresh engine rehydrating the same run.
    open: (options = {}) => {
      const engine = new FSMEngine({ skillDir, workspaceDir: root, jobId: 'order', ...options });
      engines.push(engine);
      return engine;
    },
  };
}

function refusals(engine: FSMEngine): string[] {
  return engine.getEventStore().getAll().filter((event) => event.type === 'SIGNAL_REFUSED').map((event) => String(event.payload.reason));
}

function issues(value: unknown): string[] {
  const parsed = SkillManifestSchema.safeParse(value);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
}

const RAISED = { starter: { states: 99 }, standard: { states: 10 } };

describe('read-only context keys (#146)', () => {
  it('refuses a contextUpdates rewrite of a read-only key before guards run and keeps the limit', async () => {
    const { open } = workspace(orderManifest({ readonly_context_keys: ['tiers'] }));
    const engine = open();

    const tampered = await engine.handleSignal('QUESTIONS_DRAFTED', { gaps: [], contextUpdates: { tiers: RAISED } });
    expect(tampered.transitioned).toBe(false);
    expect(tampered.refusalReason).toMatch(/tiers are read-only/);

    const resumed = open();
    expect(resumed.getContext().tiers).toEqual(TIERS);
    expect(refusals(resumed)).toEqual([expect.stringMatching(/tiers are read-only/)]);
    await resumed.handleSignal('NO_GAPS', {});
    const fits = await resumed.handleSignal('FITS', { scope: { states: 20 } });
    expect(fits.transitioned).toBe(false);
    expect(resumed.getCurrentState()).toBe('INTAKE.FIT');
  });

  it('refuses a top-level payload field named in context_keys that targets a read-only key', async () => {
    const { open } = workspace(orderManifest({ readonly_context_keys: ['tiers'] }));
    const engine = open();
    await engine.handleSignal('NO_GAPS', {});

    const result = await engine.handleSignal('FITS', { scope: { states: 20 }, tiers: RAISED });
    expect(result.transitioned).toBe(false);
    expect(result.refusalReason).toMatch(/tiers are read-only/);
    expect(engine.getContext().tiers).toEqual(TIERS);
  });

  it('still accepts signals that leave read-only keys alone', async () => {
    const { open } = workspace(orderManifest({ readonly_context_keys: ['tiers'] }));
    const engine = open();
    await engine.handleSignal('NO_GAPS', {});
    const result = await engine.handleSignal('FITS', { scope: { states: 4 } });
    expect(result.transitioned).toBe(true);
    expect(engine.getCurrentState()).toBe('DONE');
  });

  it('refuses to start a run whose initial context sets a read-only key, without registering the job', () => {
    const { open, root } = workspace(orderManifest({ readonly_context_keys: ['tiers'] }));
    expect(() => open({ initialContext: { tiers: RAISED } })).toThrow(/tiers of skill 'write-policy' are read-only/);
    expect(fs.existsSync(path.join(root, '.reactive'))).toBe(false);

    const started = open({ initialContext: { note: 'kept' } });
    expect(started.getContext()).toMatchObject({ note: 'kept', tiers: TIERS });
  });

  it('drops read-only keys from context handed down by an invoking skill instead of refusing', () => {
    const { open } = workspace(orderManifest({ readonly_context_keys: ['tiers'] }));
    const child = open({ parentContext: { tiers: RAISED, note: 'from parent' } });
    expect(child.getContext()).toMatchObject({ tiers: TIERS, note: 'from parent' });
  });

  it('replays a ledger recorded before the key became read-only', async () => {
    const ws = workspace(orderManifest());
    await ws.open().handleSignal('QUESTIONS_DRAFTED', { gaps: [], contextUpdates: { tiers: RAISED } });

    ws.write(orderManifest({ readonly_context_keys: ['tiers'] }));
    const resumed = ws.open();
    expect(resumed.getContext().tiers).toEqual(RAISED);
    expect(resumed.getCurrentState()).toBe('INTAKE.CLARIFY');
  });
});

describe('declared context writes (#146)', () => {
  const strict = { context_writes: 'declared' };
  const writes = { QUESTIONS_DRAFTED: ['gaps'], FITS: ['scope'], ABORT_PARENT: ['note'], ABORT_CHILD: ['flag'] };

  it('accepts writes the transition declares and refuses the rest on a self-transition', async () => {
    const { open } = workspace(orderManifest(strict, writes));
    const engine = open();

    const declared = await engine.handleSignal('QUESTIONS_DRAFTED', { gaps: ['q1'] });
    expect(declared.transitioned).toBe(true);
    expect(engine.getContext().gaps).toEqual(['q1']);

    const smuggled = await engine.handleSignal('QUESTIONS_DRAFTED', { gaps: ['q1'], contextUpdates: { tier: 'standard' } });
    expect(smuggled.transitioned).toBe(false);
    expect(smuggled.refusalReason).toMatch(/tier are not in the writes list/);
    expect(open().getContext().tier).toBe('starter');
  });

  it('treats a transition without writes as writing nothing', async () => {
    const { open } = workspace(orderManifest(strict, writes));
    const engine = open();
    const result = await engine.handleSignal('NO_GAPS', { note: 'x' });
    expect(result.transitioned).toBe(false);
    expect(result.refusalReason).toMatch(/note are not in the writes list/);
    expect(engine.getContext().note).toBeUndefined();
  });

  it('applies the writes a parent handler declares for a bubbled signal', async () => {
    const { open } = workspace(orderManifest(strict, writes));
    const engine = open();
    // The child ABORT guard fails, so the parent ABORT handles the signal and its writes list governs.
    const parentHandled = await engine.handleSignal('ABORT', { note: 'parent declares note' });
    expect(parentHandled.transitioned).toBe(true);
    expect(engine.getCurrentState()).toBe('DONE');
    expect(open().getContext().note).toBe('parent declares note');
  });

  it('refuses a write only the losing candidate declares', async () => {
    const { open } = workspace(orderManifest(strict, writes));
    const engine = open();
    // The child ABORT declares flag but its guard fails; the parent ABORT handles the signal and does not declare flag.
    const result = await engine.handleSignal('ABORT', { flag: true });
    expect(result.transitioned).toBe(false);
    expect(result.refusalReason).toMatch(/flag are not in the writes list/);
    expect(open().getContext().flag).toBeUndefined();
  });

  it('keeps an unhandled signal a silent no-op', async () => {
    const { open } = workspace(orderManifest(strict, writes));
    const engine = open();
    const result = await engine.handleSignal('UNKNOWN', { contextUpdates: { tier: 'standard' } });
    expect(result).toMatchObject({ transitioned: false });
    expect(result.refusalReason).toBeUndefined();
    expect(engine.getContext().tier).toBe('starter');
  });

  it('lets a runtime action record its result under strict writes', async () => {
    const { open, root } = workspace({
      schema_version: '2.1.0', name: 'write-policy', description: 'probe', initial_state: 'WORK',
      runtime_requirements: { required_capabilities: [RUNTIME_ACTIONS_CAPABILITY] },
      context_keys: ['result'],
      context_writes: 'declared',
      states: {
        WORK: { transitions: { DONE: 'CHECK' } },
        CHECK: {
          runtime_action: { kind: 'path_exists', path: 'out.txt', record_as: 'result', on_success: 'OK', on_failure: 'BAD' },
          transitions: { OK: 'END', BAD: 'WORK' },
        },
        END: {},
      },
    });
    fs.writeFileSync(path.join(root, 'out.txt'), 'x');
    const engine = open();
    await engine.handleSignal('DONE', {});
    expect(engine.getCurrentState()).toBe('END');
    expect(engine.getContext().result).toMatchObject({ outcome: 'success' });
  });
});

describe('manifests without a write policy', () => {
  it('keep accepting contextUpdates on any key', async () => {
    const { open } = workspace(orderManifest());
    const engine = open({ initialContext: { tiers: RAISED } });
    await engine.handleSignal('NO_GAPS', {});
    const result = await engine.handleSignal('FITS', { scope: { states: 20 } });
    expect(result.transitioned).toBe(true);
  });
});

describe('write policy validation', () => {
  it.each([
    ['read-only key outside context_keys', { readonly_context_keys: ['limits'] }, /'limits' must be listed in context_keys/],
    ['read-only key without a default', { readonly_context_keys: ['note'] }, /'note' must have a value in default_context/],
    ['runtime-owned read-only key', { context_keys: ['user_choice'], default_context: { user_choice: null }, readonly_context_keys: ['user_choice'] }, /written by the runtime/],
    ['unknown context_writes value', { context_writes: 'all' }, /Invalid literal value/],
  ])('rejects %s', (_label, policy, message) => {
    expect(issues(orderManifest(policy))).toEqual(expect.arrayContaining([expect.stringMatching(message)]));
  });

  it('rejects writes that are undeclared keys, read-only, or inert without context_writes', () => {
    expect(issues(orderManifest({ context_writes: 'declared' }, { FITS: ['limits'] }))).toEqual([expect.stringMatching(/'limits' must be listed in context_keys/)]);
    expect(issues(orderManifest({ context_writes: 'declared', readonly_context_keys: ['tiers'] }, { FITS: ['tiers'] }))).toEqual([expect.stringMatching(/'tiers' is read-only/)]);
    expect(issues(orderManifest({}, { FITS: ['scope'] }))).toEqual([expect.stringMatching(/has no effect unless context_writes is 'declared'/)]);
  });

  it('rejects lifecycle hooks that assign a read-only key', () => {
    const manifest = orderManifest({ readonly_context_keys: ['tiers'] });
    manifest.states.DONE = { on_enter: [{ set_context: { tiers: RAISED } }] };
    expect(issues(manifest)).toEqual([expect.stringMatching(/on_enter set_context writes read-only context key 'tiers'/)]);
  });

  it('accepts a complete policy', () => {
    expect(issues(orderManifest({ readonly_context_keys: ['tiers'], context_writes: 'declared' }, { FITS: ['scope'] }))).toEqual([]);
  });
});
