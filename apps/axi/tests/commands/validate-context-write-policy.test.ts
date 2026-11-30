import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateSkill } from '../../src/commands/validate.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function skill(requirements: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'axi-validate-write-policy-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'skill.yaml'), `schema_version: 2.1.0
name: write-policy
description: Write policy fixture
initial_state: WORK
${requirements}context_keys: [limits]
default_context:
  limits: { states: 4 }
readonly_context_keys: [limits]
states:
  WORK:
    transitions:
      DONE: END
  END: {}
`);
  return dir;
}

const CAPABILITY_WARNING = /does not include context\.write_policy; older runtimes ignore these fields/;

describe('validate: context write policy capability', () => {
  it('warns when a write policy does not require context.write_policy', () => {
    const result = validateSkill(skill(''));
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual(expect.arrayContaining([expect.stringMatching(CAPABILITY_WARNING)]));
  });

  it('stays quiet when the capability is required', () => {
    const result = validateSkill(skill('runtime_requirements:\n  required_capabilities: [context.write_policy]\n'));
    expect(result.errors).toEqual([]);
    expect(result.warnings.filter((warning) => CAPABILITY_WARNING.test(warning))).toEqual([]);
  });
});
