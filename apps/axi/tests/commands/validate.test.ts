import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { validateCommand, validateSkill, discoverSkillDirs } from '../../src/commands/validate.js';
import { AxiError } from '../../src/errors.js';
import { createReactiveBootloaderReference } from '@reactive-skills/runtime';

describe('validateCommand', () => {
  let tmpDir: string;
  let originalCwd: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axi-validate-test-'));
    process.chdir(tmpDir);
    process.exitCode = 0;
  });

  afterEach(() => {
    process.chdir(originalCwd);
    process.exitCode = 0;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  });

  it('validates a well-formed reactive skill cleanly', async () => {
    const skillDir = path.join(tmpDir, 'skills', 'good-skill');
    fs.mkdirSync(path.join(skillDir, 'states'), { recursive: true });

    fs.writeFileSync(
      path.join(skillDir, 'skill.yaml'),
      `schema_version: 2.1.0
name: good-skill
version: 1.0.0
description: A clean test skill
initial_state: START
states:
  START:
    description: Initial state
    prompt_template: states/start.md
    transitions:
      ADVANCE:
        target: DONE
  DONE:
    description: Completed state
    prompt_template: states/done.md
`
    );

    fs.writeFileSync(path.join(skillDir, 'states', 'start.md'), '# Start prompt');
    fs.writeFileSync(path.join(skillDir, 'states', 'done.md'), '# Done prompt');
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `${createReactiveBootloaderReference('good-skill')}\n\n# Good Skill Documentation`
    );

    const output = await validateCommand(['skills/good-skill']);
    expect(output).toContain('status: valid');
    expect(output).toContain('skill: good-skill');
    expect(output).toContain('errors: "0"');
    expect(process.exitCode).toBe(0);
  });

  it('detects missing prompt templates and unknown transition targets', async () => {
    const skillDir = path.join(tmpDir, 'skills', 'broken-skill');
    fs.mkdirSync(path.join(skillDir, 'states'), { recursive: true });

    fs.writeFileSync(
      path.join(skillDir, 'skill.yaml'),
      `schema_version: 2.1.0
name: broken-skill
description: A broken skill
initial_state: START
states:
  START:
    prompt_template: states/nonexistent.md
    transitions:
      ADVANCE:
        target: NON_EXISTENT_STATE
`
    );

    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `${createReactiveBootloaderReference('broken-skill')}\n\n# Broken Skill`
    );

    const output = await validateCommand(['skills/broken-skill']);
    expect(output).toContain('status: invalid');
    expect(output).toContain('prompt template not found on disk: states/nonexistent.md');
    expect(output).toContain('targets unknown state "NON_EXISTENT_STATE"');
    expect(process.exitCode).toBe(1);
  });

  it('flags missing universal bootloader in SKILL.md', async () => {
    const skillDir = path.join(tmpDir, 'skills', 'no-bootloader-skill');
    fs.mkdirSync(path.join(skillDir, 'states'), { recursive: true });

    fs.writeFileSync(
      path.join(skillDir, 'skill.yaml'),
      `schema_version: 2.1.0
name: no-bootloader-skill
description: Skill without bootloader
initial_state: START
states:
  START:
    prompt_template: states/start.md
`
    );
    fs.writeFileSync(path.join(skillDir, 'states', 'start.md'), '# Start');
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# Passive Markdown Only');

    const output = await validateCommand(['skills/no-bootloader-skill']);
    expect(output).toContain('status: invalid');
    expect(output).toContain('SKILL.md must contain exactly one complete runtime bootloader pointer block');
    expect(process.exitCode).toBe(1);
  });

  it('flags initial_state not defined in states', async () => {
    const skillDir = path.join(tmpDir, 'skills', 'bad-initial');
    fs.mkdirSync(skillDir, { recursive: true });

    fs.writeFileSync(
      path.join(skillDir, 'skill.yaml'),
      `schema_version: 2.1.0
name: bad-initial
description: Bad initial state
initial_state: MISSING_START
states:
  ACTUAL_START:
    description: Other
`
    );

    const output = await validateCommand(['skills/bad-initial']);
    expect(output).toContain('status: invalid');
    expect(output).toContain('initial_state "MISSING_START" is not defined in states');
    expect(process.exitCode).toBe(1);
  });

  function validateManifest(yamlText: string): string[] {
    const skillDir = path.join(tmpDir, 'skills', 'nested');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'skill.yaml'), yamlText);
    return validateSkill(skillDir).errors;
  }

  it('rejects the short name of a substate as a target and names the full one (#156)', () => {
    const errors = validateManifest(`schema_version: 2.1.0
name: nested
description: Short substate names
initial_state: UPGRADE
states:
  UPGRADE:
    initial_substate: TEST
    substates:
      TEST:
        transitions:
          FAILED: FIX
          PASSED: UPGRADE.FIX
          CHECK:
            target: DONE
            judgment:
              type: boolean
              criterion: Is it done?
              escalate:
                target: FIX
      FIX:
        transitions:
          FIXED: DONE
  DONE:
    description: Done
`);
    expect(errors).toContain('State "UPGRADE.TEST" transition on signal "FAILED" targets unknown state "FIX"; use the full name "UPGRADE.FIX"');
    expect(errors).toContain('State "UPGRADE.TEST" transition on "CHECK" judgment escalates to unknown state "FIX"; use the full name "UPGRADE.FIX"');
    expect(errors.filter((error) => error.includes('unknown state'))).toHaveLength(2);
  });

  it('rejects a parent state without initial_substate (#156)', () => {
    const errors = validateManifest(`schema_version: 2.1.0
name: nested
description: Parent without a first substate
initial_state: UPGRADE
states:
  UPGRADE:
    substates:
      TEST:
        description: Test
`);
    expect(errors).toContain('State "UPGRADE" has substates but no initial_substate; set it to one of: TEST');
  });

  it.each(['TEST', 'UPGRADE.TEST'])('rejects the substate "%s" as initial_state (#156)', (initialState) => {
    const errors = validateManifest(`schema_version: 2.1.0
name: nested
description: Nested initial state
initial_state: ${initialState}
states:
  UPGRADE:
    initial_substate: TEST
    substates:
      TEST:
        description: Test
`);
    expect(errors).toContain(`initial_state "${initialState}" must be a top-level state`);
  });

  it('throws NOT_FOUND when target path does not exist', async () => {
    await expect(validateCommand(['skills/non-existent-skill'])).rejects.toThrow(AxiError);
  });

  it('warns about stale guard patterns without invalidating the skill', async () => {
    const skillDir = path.join(tmpDir, 'skills', 'stale-guard-skill');
    fs.mkdirSync(path.join(skillDir, 'states'), { recursive: true });

    fs.writeFileSync(
      path.join(skillDir, 'skill.yaml'),
      `schema_version: 2.1.0
name: stale-guard-skill
version: 1.0.0
description: Guard lint test skill
initial_state: INTAKE
context_keys:
  - category
  - target_url
states:
  INTAKE:
    prompt_template: states/intake.md
    transitions:
      INGESTED:
        target: DONE
        guard: category != null
      CONFIGURE:
        target: DONE
        guard: Boolean(context.target_url)
  DONE:
    prompt_template: states/done.md
`
    );
    fs.writeFileSync(path.join(skillDir, 'states', 'intake.md'), '# Intake');
    fs.writeFileSync(path.join(skillDir, 'states', 'done.md'), '# Done');
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `${createReactiveBootloaderReference('stale-guard-skill')}\n\n# Stale Guard Skill`
    );

    const output = await validateCommand(['skills/stale-guard-skill']);
    expect(output).toContain('status: valid');
    expect(output).toContain('warnings: "2"');
    expect(output).toContain('guard references bare data field(s) category');
    expect(output).toContain('uses context.* in an intake-like state');
    expect(process.exitCode).toBe(0);
  });

  it('warns about Python-style None guard syntax alongside syntax validation', async () => {
    const skillDir = path.join(tmpDir, 'skills', 'python-guard-skill');
    fs.mkdirSync(path.join(skillDir, 'states'), { recursive: true });

    fs.writeFileSync(
      path.join(skillDir, 'skill.yaml'),
      `schema_version: 2.1.0
name: python-guard-skill
description: Python guard syntax test
initial_state: START
context_keys:
  - category
states:
  START:
    prompt_template: states/start.md
    transitions:
      NEXT:
        target: DONE
        guard: category is not None
  DONE:
    prompt_template: states/done.md
`
    );
    fs.writeFileSync(path.join(skillDir, 'states', 'start.md'), '# Start');
    fs.writeFileSync(path.join(skillDir, 'states', 'done.md'), '# Done');
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `${createReactiveBootloaderReference('python-guard-skill')}\n\n# Python Guard Skill`
    );

    const output = await validateCommand(['skills/python-guard-skill']);
    expect(output).toContain('status: invalid');
    expect(output).toContain('invalid guard syntax');
    expect(output).toContain('guard uses Python-style None syntax');
    expect(output).toContain('guard references bare data field(s) category');
    expect(process.exitCode).toBe(1);
  });

  it('discovers and validates multiple skills in ./skills/', async () => {
    const skillA = path.join(tmpDir, 'skills', 'skill-a');
    const skillB = path.join(tmpDir, 'skills', 'skill-b');
    fs.mkdirSync(skillA, { recursive: true });
    fs.mkdirSync(skillB, { recursive: true });

    fs.writeFileSync(
      path.join(skillA, 'skill.yaml'),
      `schema_version: 2.1.0
name: skill-a
description: Skill A
initial_state: START
states:
  START: {}
`
    );
    fs.writeFileSync(
      path.join(skillA, 'SKILL.md'),
      `${createReactiveBootloaderReference('skill-a')}\n\n# Skill A`
    );

    fs.writeFileSync(
      path.join(skillB, 'skill.yaml'),
      `schema_version: 2.1.0
name: skill-b
description: Skill B
initial_state: START
states:
  START: {}
`
    );
    fs.writeFileSync(
      path.join(skillB, 'SKILL.md'),
      `${createReactiveBootloaderReference('skill-b')}\n\n# Skill B`
    );

    const output = await validateCommand([]);
    expect(output).toContain('skill-a');
    expect(output).toContain('skill-b');
    expect(output).toContain('All 2 reactive skill(s) validated successfully');
    expect(process.exitCode).toBe(0);
  });

  it('warns when a guard reads a context name the skill never declares (#158)', () => {
    const skillDir = path.join(tmpDir, 'skills', 'context-names');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'skill.yaml'), `schema_version: 2.1.0
name: context-names
description: Context name fixture
initial_state: LIST
context_keys: [listed]
default_context: { limit: 3 }
states:
  LIST:
    on_enter:
      - set_context: { entered: true }
    transitions:
      TYPO: { target: DONE, guard: payload.covered === context.lsited }
      UNRELATED: { target: DONE, guard: context.budget > 1 }
      DECLARED: { target: DONE, guard: context.listed && context.limit && context.entered && context?.written && context.user_choice }
      REPORTED: { target: DONE, guard: Boolean(payload.contextUpdates.reported) }
      REPORTED_LATER: { target: DONE, guard: context.reported === true, writes: [written] }
      QUOTED: { target: DONE, guard: "payload.text !== 'context.quoted' && context.hasOwnProperty('listed')" }
  DONE: {}
`);

    const found = validateSkill(skillDir).warnings.filter((warning) => warning.includes('does not declare'));

    expect(found).toEqual([
      'State "LIST" transition on "TYPO" guard reads context.lsited, which skill.yaml does not declare; did you mean context.listed? Otherwise add it to context_keys or default_context',
      'State "LIST" transition on "UNRELATED" guard reads context.budget, which skill.yaml does not declare; add it to context_keys or default_context',
    ]);
  });

  it('warns when STATECHART.md does not name a state or signal (#161)', () => {
    const skillDir = path.join(tmpDir, 'skills', 'charted');
    fs.mkdirSync(skillDir, { recursive: true });
    const manifest = (extra = '') => fs.writeFileSync(path.join(skillDir, 'skill.yaml'), `schema_version: 2.1.0
name: charted
description: Statechart fixture
initial_state: START
states:
  START:
    transitions:
      FINISH: DONE
${extra}  DONE: {}
  BYPASS_DETECTED: {}
`);
    const chartWarnings = () => validateSkill(skillDir).warnings.filter((warning) => warning.includes('STATECHART.md'));

    manifest();
    expect(chartWarnings()).toEqual([]);

    fs.writeFileSync(path.join(skillDir, 'STATECHART.md'), 'stateDiagram-v2\n  [*]-->START\n  START-->DONE:FINISH\n');
    expect(chartWarnings()).toEqual([]);

    manifest('      PAUSE: REVIEW.WAIT\n  REVIEW:\n    initial_substate: WAIT\n    substates:\n      WAIT: {}\n');
    expect(chartWarnings()).toEqual(['STATECHART.md does not mention REVIEW, WAIT, PAUSE from skill.yaml; update the chart']);
  });
});
