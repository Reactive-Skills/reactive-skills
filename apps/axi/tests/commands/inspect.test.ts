import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('inspectCommand', () => {
  let originalCwd: string;
  let tmpDir: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmpDir = path.resolve(process.cwd(), '.tmp-inspect-test');
    fs.mkdirSync(tmpDir, { recursive: true });
    process.chdir(tmpDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('defaults to first discovered skill when no args', async () => {
    const skillDir = path.join(process.cwd(), 'skills', 'test-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'skill.yaml'), 'name: test-skill\nschema_version: 2.0.0\ndescription: Test skill\ninitial_state: START\nstates:\n  START:\n    description: Initial\n    transitions:\n      DONE:\n        target: DONE\n  DONE:\n    description: Done\n');

    const { inspectCommand } = await import('../../src/commands/inspect.js');
    const result = await inspectCommand([]);
    expect(result).toContain('test-skill');
  });

  it('returns skill metadata', async () => {
    const skillDir = path.join(process.cwd(), 'skills', 'test-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'skill.yaml'), 'name: test-skill\nschema_version: 2.0.0\ndescription: Test skill\ninitial_state: START\nstates:\n  START:\n    description: Initial\n    transitions:\n      DONE:\n        target: DONE\n  DONE:\n    description: Done\n');

    const { inspectCommand } = await import('../../src/commands/inspect.js');
    const result = await inspectCommand(['skills/test-skill']);
    expect(result).toContain('skill:');
    expect(result).toContain('name: test-skill');
    expect(result).toContain('schema_version: 2.0.0');
  });

  it('contains states and transitions', async () => {
    const skillDir = path.join(process.cwd(), 'skills', 'test-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'skill.yaml'), 'name: test-skill\nschema_version: 2.0.0\ndescription: Test skill\ninitial_state: START\nstates:\n  START:\n    description: Initial\n    transitions:\n      DONE:\n        target: DONE\n  DONE:\n    description: Done\n');

    const { inspectCommand } = await import('../../src/commands/inspect.js');
    const result = await inspectCommand(['skills/test-skill']);
    expect(result).toContain('states[');
    expect(result).toContain('transitions[');
  });

  it('uses TOON format with skill: key from renderDetail', async () => {
    const skillDir = path.join(process.cwd(), 'skills', 'test-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'skill.yaml'), 'name: test-skill\nschema_version: 2.0.0\ndescription: Test skill\ninitial_state: START\nstates:\n  START:\n    description: Initial\n    transitions:\n      DONE:\n        target: DONE\n  DONE:\n    description: Done\n');

    const { inspectCommand } = await import('../../src/commands/inspect.js');
    const result = await inspectCommand(['skills/test-skill']);
    expect(result).toContain('skill:');
  });

  const nested = `schema_version: "2.1.0"
name: nested
description: Nested fixture
initial_state: WORK
states:
  WORK:
    initial_substate: WRITE
    transitions:
      STOP: DONE
    substates:
      WRITE:
        description: Write it
        transitions:
          CHECKED: { target: DONE, guardFunction: guards/check.mjs }
          JUDGED:
            target: DONE
            guard: payload.ok === true
            judgment: { type: predicate, criterion: Is it done?, min_probability: 0.9 }
  DONE: {}
`;
  const writeNested = (extra = '') => {
    const skillDir = path.join(process.cwd(), 'skills', 'nested');
    fs.mkdirSync(path.join(skillDir, 'guards'), { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'guards', 'check.mjs'), 'export default () => false;\n');
    fs.writeFileSync(path.join(skillDir, 'skill.yaml'), nested + extra);
  };

  it('lists substates by full name, with the same counts and version as validate (#160)', async () => {
    writeNested();
    const { inspectCommand } = await import('../../src/commands/inspect.js');
    const { validateSkill } = await import('../../src/commands/validate.js');

    const result = await inspectCommand(['skills/nested']);
    const validation = validateSkill(path.resolve('skills/nested'));

    expect(result).toContain('WORK.WRITE,Write it');
    expect(result).toContain(`state_count: "${validation.stateCount}"`);
    expect(result).toContain(`transition_count: "${validation.transitionCount}"`);
    expect(validation.transitionCount).toBe(3);
    expect(result).toContain('\n  version: unknown');
    expect(result).toContain('schema_version: 2.1.0');

    writeNested('version: 1.2.3\n');
    expect(await inspectCommand(['skills/nested'])).toContain('\n  version: 1.2.3');
  });

  it('shows guard functions and judgments instead of an empty guard (#160)', async () => {
    writeNested();
    const { inspectCommand } = await import('../../src/commands/inspect.js');

    const result = await inspectCommand(['skills/nested']);

    expect(result).toContain('WORK.WRITE,CHECKED,DONE,guards/check.mjs');
    expect(result).toContain('WORK.WRITE,JUDGED,DONE,"payload.ok === true; judgment:predicate"');
  });

  it('does not start a run (#160)', async () => {
    writeNested();
    const { inspectCommand } = await import('../../src/commands/inspect.js');

    await inspectCommand(['skills/nested']);

    expect(fs.readdirSync(process.cwd())).toEqual(['skills']);
  });
});
