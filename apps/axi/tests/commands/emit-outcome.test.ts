import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const cli = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));
let project: string;

function run(...args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: project, encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, HOME: project, USERPROFILE: project, XDG_STATE_HOME: path.join(project, 'state'), WORKSPACE_DIR: '', REACTIVE_JOB_ID: '', NODE_NO_WARNINGS: '1' },
  });
  expect(result.error).toBeUndefined();
  return { text: result.stdout + result.stderr, status: result.status };
}

beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'reactive-emit-outcome-'));
  const dir = path.join(project, 'skills', 'notes');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'skill.yaml'), `schema_version: "2.1.0"
name: notes
description: Emit outcome fixture
initial_state: WORK
states:
  WORK:
    initial_substate: WRITE
    transitions:
      STOP: DONE
    substates:
      WRITE:
        transitions:
          WRITTEN: { target: DONE, guard: "payload.ok === true" }
  DONE: {}
`);
  expect(run('invoke', 'notes', '--job', 'outcome').status).toBe(0);
});

afterEach(() => fs.rmSync(project, { recursive: true, force: true, maxRetries: 5 }));

const emit = (...args: string[]) => run('emit', 'notes', ...args, '--job', 'outcome');

it('exits with 0 only for an accepted signal, also when it is replayed (#159)', () => {
  const accepted = emit('WRITTEN', '--payload', '{"ok":true}', '--idempotency-key', 'once');
  expect(accepted.text).toContain('transitioned: "true"');
  expect(accepted.status).toBe(0);

  const replayed = emit('WRITTEN', '--payload', '{"ok":true}', '--idempotency-key', 'once');
  expect(replayed.text).toContain('transitioned: "false"');
  expect(replayed.text).not.toContain('refusal_reason');
  expect(replayed.text).not.toContain('new state prompt');
  expect(replayed.status).toBe(0);
});

it('exits with 3 and says the state has not changed when a guard refuses (#159)', () => {
  const refused = emit('WRITTEN', '--payload', '{"ok":false}');
  expect(refused.text).toContain('Guard refused: payload.ok === true');
  expect(refused.text).toContain('The state has not changed');
  expect(refused.text).not.toContain('new state prompt');
  expect(refused.status).toBe(3);
});

it.each([[], ['--output', 'compact-v1']])('names the accepted signals of the state and its parents for an unknown signal (#159) %s', (...output) => {
  const unknown = emit('NOPE', ...output);
  expect(unknown.text).toContain("Signal 'NOPE' is not accepted in WORK.WRITE; accepted signals: WRITTEN, STOP");
  expect(unknown.status).toBe(3);
});

it('says so when a state accepts no signals (#159)', () => {
  emit('STOP');
  const unknown = emit('NOPE');
  expect(unknown.text).toContain("Signal 'NOPE' is not accepted in DONE; this state accepts no signals");
  expect(unknown.status).toBe(3);
});

it('exits with 1 when a command reports an error (#159)', () => {
  expect(emit('WRITTEN', '--payload', '{oops')).toMatchObject({ status: 1, text: expect.stringContaining('Invalid JSON payload') });
  expect(run('state', 'missing-skill')).toMatchObject({ status: 1, text: expect.stringContaining('not found') });
  expect(run('inspect', 'missing-skill').status).toBe(1);
});
