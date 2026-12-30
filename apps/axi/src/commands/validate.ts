import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import {
  createReactiveBootloaderReference,
  CONTEXT_WRITE_POLICY_CAPABILITY,
  guardContextReads,
  hasContextWritePolicy,
  inspectGuardModuleFormat,
  RUNTIME_OWNED_KEYS,
  SkillManifestSchema,
  SkillManifest,
} from '@reactive-skills/runtime';
import { AxiError } from '../errors.js';
import { lintGuardContracts, lintJudgmentThresholds } from './judgment-contracts.js';
import { renderDetail, renderList, renderHelp, renderOutput } from '../toon.js';

export interface SkillValidationResult {
  name: string;
  path: string;
  valid: boolean;
  schemaVersion: string;
  version: string;
  stateCount: number;
  transitionCount: number;
  errors: string[];
  warnings: string[];
}

const JS_GUARD_GLOBALS = new Set([
  'Array',
  'Boolean',
  'Date',
  'JSON',
  'Math',
  'Number',
  'Object',
  'RegExp',
  'String',
  'context',
  'event',
  'false',
  'null',
  'payload',
  'true',
  'undefined',
]);

const COMMON_SIGNAL_FIELD_NAMES = new Set([
  'ack_id',
  'approved',
  'category',
  'confidence',
  'error',
  'exit_code',
  'nop_pass',
  'nop_passed',
  'oracle_pass',
  'oracle_passed',
  'status',
  'subcategory',
  'task_name',
]);

function stripGuardStrings(guard: string): string {
  return guard
    .replace(/`(?:\\.|[^`])*`/g, ' ')
    .replace(/"(?:\\.|[^"])*"/g, ' ')
    .replace(/'(?:\\.|[^'])*'/g, ' ');
}

function lintGuardExpression(guard: string, contextKeys: string[], stateName: string, signal: string): string[] {
  const warnings: string[] = [];
  const stripped = stripGuardStrings(guard);

  if (/\bNone\b|\bis\s+(?:not\s+)?None\b/.test(stripped)) {
    warnings.push(
      `State "${stateName}" transition on "${signal}" guard uses Python-style None syntax; use JavaScript null checks such as payload.field != null`
    );
  }

  const dataFieldNames = new Set([...contextKeys, ...COMMON_SIGNAL_FIELD_NAMES]);
  const bareFields = new Set<string>();
  const identifierPattern = /\b[A-Za-z_$][A-Za-z0-9_$]*\b/g;
  let match: RegExpExecArray | null;
  while ((match = identifierPattern.exec(stripped)) !== null) {
    const identifier = match[0];
    const previous = stripped[match.index - 1];
    if (JS_GUARD_GLOBALS.has(identifier) || previous === '.') {
      continue;
    }
    if (dataFieldNames.has(identifier)) {
      bareFields.add(identifier);
    }
  }
  if (bareFields.size > 0) {
    warnings.push(
      `State "${stateName}" transition on "${signal}" guard references bare data field(s) ${Array.from(bareFields).sort().join(', ')}; use payload.*, event.payload.*, or context.* explicitly`
    );
  }

  if (/\bcontext\.[A-Za-z_$][A-Za-z0-9_$]*/.test(stripped) && /(?:^|\.)(?:INTAKE|READY|SELECT|START|INITIAL)(?:$|\.)/i.test(stateName)) {
    warnings.push(
      `State "${stateName}" transition on "${signal}" uses context.* in an intake-like state; if the value is supplied by this signal, prefer payload.* so the guard does not depend on stale context`
    );
  }

  return warnings;
}

/**
 * Context names the manifest declares, sets, or mentions as `contextUpdates.<name>`.
 * # Performance & Risk Budget
 * - Tier: P1 (<25ms target)
 * - Complexity: O(b + s + t), manifest bytes, states and transitions
 * - Cyclomatic Complexity (CC): target <=10
 * - Branch Coverage: target >=80%
 * - CRAP Score: target <=15
 */
function declaredContextNames(manifest: any, rawContent: string): Set<string> {
  const names = new Set<string>([
    ...Object.keys(RUNTIME_OWNED_KEYS),
    ...(Array.isArray(manifest.context_keys) ? manifest.context_keys : []),
    ...Object.keys(manifest.default_context ?? {}),
    ...[...rawContent.matchAll(/contextUpdates\??\.([A-Za-z_$][\w$]*)/g)].map((match) => match[1]),
  ]);
  const pending: any[] = Object.values(manifest.states ?? {});
  while (pending.length > 0) {
    const state = pending.pop();
    for (const action of [state?.on_enter, state?.on_exit].flat()) {
      Object.keys(action?.set_context ?? {}).forEach((name) => names.add(name));
    }
    if (state?.runtime_action?.record_as) names.add(state.runtime_action.record_as);
    for (const transition of Object.values<any>(state?.transitions ?? {})) {
      if (Array.isArray(transition?.writes)) transition.writes.forEach((name: string) => names.add(name));
    }
    pending.push(...Object.values(state?.substates ?? {}));
  }
  return names;
}

/**
 * Find a declared name within two edits, so a warning can suggest the intended one.
 * # Performance & Risk Budget
 * - Tier: P0 (<5ms target)
 * - Complexity: O(n * k²), candidates and name length
 * - Cyclomatic Complexity (CC): target <=5
 * - Branch Coverage: target >=90%
 * - CRAP Score: target <=10
 */
function closestName(name: string, candidates: Iterable<string>): string | undefined {
  const distance = (a: string, b: string): number => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) {
        next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
      }
      row = next;
    }
    return row[b.length];
  };
  // Short names are all close to each other, so they get no suggestion.
  if (name.length < 4) return undefined;
  return [...candidates].find((candidate) => distance(name, candidate) <= 2);
}

/**
 * Warn when STATECHART.md leaves out a state or signal. Compares names only: charts may group or shorten transitions (#161).
 * # Performance & Risk Budget
 * - Tier: P1 (<25ms target)
 * - Complexity: O(b + n), chart bytes and declared names
 * - Cyclomatic Complexity (CC): target <=5
 * - Branch Coverage: target >=90%
 * - CRAP Score: target <=10
 */
function lintStatechart(skillDir: string, names: Iterable<string>): string[] {
  const chartPath = path.join(skillDir, 'STATECHART.md');
  if (!fs.existsSync(chartPath)) return [];
  const words = new Set(fs.readFileSync(chartPath, 'utf8').split(/\W+/));
  // Charts written by `init` leave out the bypass state.
  const missing = [...new Set(names)].filter((name) => name !== 'BYPASS_DETECTED' && !name.split(/\W+/).every((part) => words.has(part)));
  if (missing.length === 0) return [];
  const more = missing.length > 5 ? ` and ${missing.length - 5} more` : '';
  return [`STATECHART.md does not mention ${missing.slice(0, 5).join(', ')}${more} from skill.yaml; update the chart`];
}

const GUARD_EXTENSIONS = ['.js', '.mjs', '.cjs'];

/**
 * Statically check a transition's guardFunction file: extension, containment, and that its
 * module syntax matches the format Node will load it as. The file is read, never imported.
 */
function lintGuardFunction(skillDir: string, guardFunction: string, stateName: string, signal: string): string[] {
  const where = `State "${stateName}" transition on "${signal}" guardFunction "${guardFunction}"`;
  if (!GUARD_EXTENSIONS.includes(path.extname(guardFunction).toLowerCase())) {
    return [`${where} must be a JavaScript file (.js, .mjs, .cjs)`];
  }

  const skillRoot = path.resolve(skillDir);
  const fullPath = path.resolve(skillRoot, guardFunction);
  const escapes = (rel: string) => rel.startsWith('..') || path.isAbsolute(rel);
  if (escapes(path.relative(skillRoot, fullPath))) {
    return [`${where} escapes the skill directory`];
  }
  if (!fs.existsSync(fullPath)) {
    return [`${where} not found on disk`];
  }
  const realFullPath = fs.realpathSync(fullPath);
  if (escapes(path.relative(fs.realpathSync(skillRoot), realFullPath))) {
    return [`${where} escapes the skill directory`];
  }

  try {
    const { problem } = inspectGuardModuleFormat(realFullPath, guardFunction);
    return problem ? [`${where}: ${problem}`] : [];
  } catch (err: any) {
    return [`${where} could not be read: ${err.message}`];
  }
}

/**
 * Discover skill directories to validate based on target argument or workspace conventions
 */
export function discoverSkillDirs(targetArg?: string): string[] {
  if (targetArg) {
    let resolved = path.resolve(process.cwd(), targetArg);

    // If pointing to a skill.yaml file directly
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      if (resolved.endsWith('skill.yaml') || resolved.endsWith('skill.yml')) {
        return [path.dirname(resolved)];
      }
    }

    // If pointing to a directory that directly contains skill.yaml
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      if (fs.existsSync(path.join(resolved, 'skill.yaml')) || fs.existsSync(path.join(resolved, 'skill.yml'))) {
        return [resolved];
      }

      // Check if this directory contains subdirectories with skill.yaml
      const subSkills = findSkillsInDir(resolved);
      if (subSkills.length > 0) {
        return subSkills;
      }
    }

    // Check ./skills/<targetArg>
    const relativeToSkills = path.resolve(process.cwd(), 'skills', targetArg);
    if (fs.existsSync(relativeToSkills) && fs.statSync(relativeToSkills).isDirectory()) {
      if (fs.existsSync(path.join(relativeToSkills, 'skill.yaml')) || fs.existsSync(path.join(relativeToSkills, 'skill.yml'))) {
        return [relativeToSkills];
      }
    }

    throw new AxiError(
      `Skill not found at "${targetArg}"`,
      'NOT_FOUND',
      [
        'Provide a directory containing skill.yaml',
        'Usage: reactive-skills-axi validate [path-to-skill]',
      ]
    );
  }

  // Omitted target: check current working directory first
  if (fs.existsSync(path.join(process.cwd(), 'skill.yaml')) || fs.existsSync(path.join(process.cwd(), 'skill.yml'))) {
    return [process.cwd()];
  }

  // Check ./skills/
  const skillsDir = path.resolve(process.cwd(), 'skills');
  if (fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
    const subSkills = findSkillsInDir(skillsDir);
    if (subSkills.length > 0) {
      return subSkills;
    }
  }

  throw new AxiError(
    'No reactive skills found to validate in current directory',
    'NOT_FOUND',
    [
      'Run from a directory containing skill.yaml or a skills/ directory',
      'Or specify target path: reactive-skills-axi validate <path>',
    ]
  );
}

function findSkillsInDir(dir: string): string[] {
  const results: string[] = [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
        const subPath = path.join(dir, entry.name);
        if (fs.existsSync(path.join(subPath, 'skill.yaml')) || fs.existsSync(path.join(subPath, 'skill.yml'))) {
          results.push(subPath);
        }
      }
    }
  } catch {
    // Ignore unreadable directories
  }
  return results;
}

/**
 * Name the full path when an unknown target is a substate's short name.
 * # Performance & Risk Budget
 * - Tier: P0 (<5ms target)
 * - Complexity: O(s), declared states
 * - Cyclomatic Complexity (CC): target <=3
 * - Branch Coverage: target >=90%
 * - CRAP Score: target <=10
 */
function fullNameHint(stateNames: Set<string>, target: string): string {
  const matches = [...stateNames].filter((name) => name.endsWith(`.${target}`));
  return matches.length > 0 ? `; use the full name ${matches.map((name) => `"${name}"`).join(' or ')}` : '';
}

/**
 * Validate an individual reactive skill directory
 * # Performance & Risk Budget
 * - Tier: P2 (<100ms target per skill)
 * - Complexity: O(b + s + t + u * s), manifest and referenced file bytes, states, transitions and unknown targets
 * - Cyclomatic Complexity (CC): existing orchestration retained
 * - Branch Coverage: target >=80%
 * - CRAP Score: target <=30
 */
export function validateSkill(skillDir: string): SkillValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const yamlPath = fs.existsSync(path.join(skillDir, 'skill.yaml'))
    ? path.join(skillDir, 'skill.yaml')
    : path.join(skillDir, 'skill.yml');

  if (!fs.existsSync(yamlPath)) {
    return {
      name: path.basename(skillDir),
      path: skillDir,
      valid: false,
      schemaVersion: 'unknown',
      version: 'unknown',
      stateCount: 0,
      transitionCount: 0,
      errors: [`skill.yaml not found at ${skillDir}`],
      warnings: [],
    };
  }

  let rawContent = '';
  try {
    rawContent = fs.readFileSync(yamlPath, 'utf8');
  } catch (err: any) {
    return {
      name: path.basename(skillDir),
      path: skillDir,
      valid: false,
      schemaVersion: 'unknown',
      version: 'unknown',
      stateCount: 0,
      transitionCount: 0,
      errors: [`Could not read ${yamlPath}: ${err.message}`],
      warnings: [],
    };
  }

  let parsed: any;
  try {
    parsed = yaml.load(rawContent);
  } catch (err: any) {
    return {
      name: path.basename(skillDir),
      path: skillDir,
      valid: false,
      schemaVersion: 'unknown',
      version: 'unknown',
      stateCount: 0,
      transitionCount: 0,
      errors: [`Invalid YAML syntax: ${err.message}`],
      warnings: [],
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return {
      name: path.basename(skillDir),
      path: skillDir,
      valid: false,
      schemaVersion: 'unknown',
      version: 'unknown',
      stateCount: 0,
      transitionCount: 0,
      errors: ['skill.yaml must contain a valid YAML object mapping'],
      warnings: [],
    };
  }

  const skillName = parsed.name || path.basename(skillDir);
  const schemaVersion = String(parsed.schema_version || 'unknown');
  const version = String(parsed.version || 'unknown');

  // 1. Zod Schema Validation
  const parseResult = SkillManifestSchema.safeParse(parsed);
  if (!parseResult.success) {
    for (const issue of parseResult.error.issues) {
      const fieldPath = issue.path.join('.');
      errors.push(`schema error at ${fieldPath || 'root'}: ${issue.message}`);
    }
  }

  // 2. State & Substate Traversal
  const allStateNames = new Set<string>();
  const signalNames = new Set<string>();
  const referencedTemplates = new Set<string>();
  let transitionCount = 0;
  let stateCount = 0;

  function registerStates(statesObj: Record<string, any>, prefix = '') {
    if (!statesObj || typeof statesObj !== 'object') return;

    for (const [sName, sDef] of Object.entries(statesObj)) {
      const fullName = prefix ? `${prefix}.${sName}` : sName;
      allStateNames.add(fullName);
      stateCount++;

      if (sDef && typeof sDef === 'object') {
        // Check prompt_template
        if (sDef.prompt_template) {
          const tplPath = path.resolve(skillDir, sDef.prompt_template);
          referencedTemplates.add(tplPath);
          if (!fs.existsSync(tplPath)) {
            errors.push(`State "${fullName}" prompt template not found on disk: ${sDef.prompt_template}`);
          }
        }

        // Count transitions
        if (sDef.transitions && typeof sDef.transitions === 'object') {
          transitionCount += Object.keys(sDef.transitions).length;
          Object.keys(sDef.transitions).forEach((signal) => signalNames.add(signal));
        }

        // Check substates
        if (sDef.substates && typeof sDef.substates === 'object') {
          if (sDef.initial_substate && !sDef.substates[sDef.initial_substate]) {
            errors.push(`State "${fullName}" initial_substate "${sDef.initial_substate}" not found in substates`);
          }
          const substateNames = Object.keys(sDef.substates);
          if (!sDef.initial_substate && substateNames.length > 0) {
            errors.push(`State "${fullName}" has substates but no initial_substate; set it to one of: ${substateNames.join(', ')}`);
          }
          registerStates(sDef.substates, fullName);
        }
      }
    }
  }

  if (parsed.states && typeof parsed.states === 'object') {
    registerStates(parsed.states);
  }

  // 3. Initial State Check
  if (parsed.initial_state && !Object.hasOwn(parsed.states ?? {}, parsed.initial_state)) {
    const isSubstate = allStateNames.has(parsed.initial_state) || fullNameHint(allStateNames, parsed.initial_state) !== '';
    errors.push(`initial_state "${parsed.initial_state}" ${isSubstate ? 'must be a top-level state' : 'is not defined in states'}`);
  }

  // 4. Transition Targets & Guard Syntax Check
  const contextKeys = Array.isArray(parsed.context_keys)
    ? parsed.context_keys.filter((key: unknown): key is string => typeof key === 'string')
    : [];

  const declaredNames = declaredContextNames(parsed, rawContent);

  function validateTransitions(statesObj: Record<string, any>, prefix = '') {
    if (!statesObj || typeof statesObj !== 'object') return;

    for (const [sName, sDef] of Object.entries(statesObj)) {
      const fullName = prefix ? `${prefix}.${sName}` : sName;
      if (sDef?.transitions && typeof sDef.transitions === 'object') {
        for (const [signal, trans] of Object.entries(sDef.transitions)) {
          const target = typeof trans === 'string' ? trans : (trans as any)?.target;
          const guard = typeof trans === 'object' ? (trans as any)?.guard : undefined;

          if (!target) {
            errors.push(`State "${fullName}" transition on signal "${signal}" has no target state`);
          } else if (!allStateNames.has(target)) {
            errors.push(`State "${fullName}" transition on signal "${signal}" targets unknown state "${target}"${fullNameHint(allStateNames, target)}`);
          }

          const escalateTarget = typeof trans === 'object' ? (trans as any)?.judgment?.escalate?.target : undefined;
          if (typeof escalateTarget === 'string' && !allStateNames.has(escalateTarget)) {
            errors.push(`State "${fullName}" transition on "${signal}" judgment escalates to unknown state "${escalateTarget}"${fullNameHint(allStateNames, escalateTarget)}`);
          }

          const guardFunction = typeof trans === 'object' ? (trans as any)?.guardFunction : undefined;
          if (guardFunction && typeof guardFunction === 'string') {
            errors.push(...lintGuardFunction(skillDir, guardFunction, fullName, signal));
          }

          if (guard && typeof guard === 'string') {
            try {
              new Function('event', 'payload', 'context', `return (${guard});`);
            } catch (guardErr: any) {
              errors.push(`State "${fullName}" transition on "${signal}" has invalid guard syntax: ${guardErr.message}`);
            }
            warnings.push(...lintGuardExpression(guard, contextKeys, fullName, signal));
            for (const name of guardContextReads(guard).filter((read) => !declaredNames.has(read))) {
              const close = closestName(name, declaredNames);
              warnings.push(
                `State "${fullName}" transition on "${signal}" guard reads context.${name}, which skill.yaml does not declare; ${close ? `did you mean context.${close}? Otherwise ` : ''}add it to context_keys or default_context`
              );
            }
          }
        }
      }

      if (sDef?.substates && typeof sDef.substates === 'object') {
        validateTransitions(sDef.substates, fullName);
      }
    }
  }

  if (parsed.states && typeof parsed.states === 'object') {
    validateTransitions(parsed.states);
  }

  // 4b. Judgment Thresholds & Guard Contract Drift
  const thresholdLint = lintJudgmentThresholds(parsed);
  const contractLint = lintGuardContracts(skillDir, parsed);
  errors.push(...thresholdLint.errors, ...contractLint.errors);
  warnings.push(...thresholdLint.warnings, ...contractLint.warnings);
  const requiredCapabilities = parsed.runtime_requirements?.required_capabilities;
  if (hasContextWritePolicy(parsed) && !(Array.isArray(requiredCapabilities) && requiredCapabilities.includes(CONTEXT_WRITE_POLICY_CAPABILITY))) {
    warnings.push(
      `readonly_context_keys or context_writes is declared, but runtime_requirements.required_capabilities does not include ${CONTEXT_WRITE_POLICY_CAPABILITY}; older runtimes ignore these fields and enforce no write restrictions`
    );
  }

  // 5. Deliverable Projections Check
  if (Array.isArray(parsed.deliverable_projections)) {
    for (const proj of parsed.deliverable_projections) {
      if (proj.template) {
        const tplPath = path.resolve(skillDir, proj.template);
        if (!fs.existsSync(tplPath)) {
          errors.push(`Deliverable projection template not found on disk: ${proj.template}`);
        }
      }
      if (proj.output && path.isAbsolute(proj.output)) {
        errors.push(`Deliverable projection output must be a relative path: ${proj.output}`);
      }
    }
  }

  warnings.push(...lintStatechart(skillDir, [...[...allStateNames].map((name) => name.slice(name.lastIndexOf('.') + 1)), ...signalNames]));

  // 6. SKILL.md & Bootloader Check
  const skillMdPath = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(skillMdPath)) {
    warnings.push('SKILL.md not found in skill directory');
  } else {
    try {
      const skillMdContent = fs.readFileSync(skillMdPath, 'utf8');
      const startMarker = '<!-- REACTIVE BOOTLOADER -->';
      const endMarker = '<!-- END REACTIVE BOOTLOADER -->';
      const startCount = skillMdContent.split(startMarker).length - 1;
      const endCount = skillMdContent.split(endMarker).length - 1;
      const start = skillMdContent.indexOf(startMarker);
      const end = start < 0 ? -1 : skillMdContent.indexOf(endMarker, start + startMarker.length);

      if (startCount !== 1 || endCount !== 1 || end < 0) {
        errors.push('SKILL.md must contain exactly one complete runtime bootloader pointer block');
      } else {
        const actualBlock = skillMdContent
          .slice(start, end + endMarker.length)
          .replace(/\r\n/g, '\n')
          .trim();

        try {
          const expectedBlock = createReactiveBootloaderReference(skillName)
            .replace(/\r\n/g, '\n')
            .trim();

          if (actualBlock !== expectedBlock) {
            errors.push('SKILL.md bootloader block does not match the runtime-served pointer');
          }
        } catch (err: any) {
          errors.push(`Could not render the runtime bootloader pointer: ${err.message}`);
        }
      }
    } catch (err: any) {
      warnings.push(`Could not read SKILL.md: ${err.message}`);
    }
  }

  // 7. Orphan Templates Check (Hygiene)
  const statesDir = path.join(skillDir, 'states');
  if (fs.existsSync(statesDir)) {
    function getMdFiles(dir: string): string[] {
      const list: string[] = [];
      try {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            list.push(...getMdFiles(full));
          } else if (entry.isFile() && entry.name.endsWith('.md')) {
            list.push(full);
          }
        }
      } catch {
        // Ignore unreadable dirs
      }
      return list;
    }

    const diskMdFiles = getMdFiles(statesDir);
    for (const diskFile of diskMdFiles) {
      if (!referencedTemplates.has(path.resolve(diskFile))) {
        const rel = path.relative(skillDir, diskFile).replace(/\\/g, '/');
        warnings.push(`Orphan prompt template detected: "${rel}" is not referenced in skill.yaml`);
      }
    }
  }

  return {
    name: skillName,
    path: skillDir,
    valid: errors.length === 0,
    schemaVersion,
    version,
    stateCount,
    transitionCount,
    errors,
    warnings,
  };
}

/**
 * Validate command handler for reactive-skills-axi
 */
export async function validateCommand(args: string[]): Promise<string> {
  const targetArg = args.find((a) => !a.startsWith('--'));
  const skillDirs = discoverSkillDirs(targetArg);

  const results: SkillValidationResult[] = [];
  for (const dir of skillDirs) {
    results.push(validateSkill(dir));
  }

  const hasErrors = results.some((r) => !r.valid);
  if (hasErrors) {
    process.exitCode = 1;
  }

  if (results.length === 1) {
    const res = results[0];
    const detail = renderDetail(
      'validation',
      {
        skill: res.name,
        status: res.valid ? 'valid' : 'invalid',
        schema: res.schemaVersion,
        version: res.version,
        states: res.stateCount,
        transitions: res.transitionCount,
        errors: res.errors.length,
        warnings: res.warnings.length,
      },
      [
        { type: 'field', key: 'skill' },
        { type: 'field', key: 'status' },
        { type: 'field', key: 'schema' },
        { type: 'field', key: 'version' },
        { type: 'field', key: 'states' },
        { type: 'field', key: 'transitions' },
        { type: 'field', key: 'errors' },
        { type: 'field', key: 'warnings' },
      ]
    );

    const blocks: (string | undefined)[] = [detail];

    if (res.errors.length > 0) {
      blocks.push(`errors[${res.errors.length}]:\n` + res.errors.map((e) => `  ${e}`).join('\n'));
    }

    if (res.warnings.length > 0) {
      blocks.push(`warnings[${res.warnings.length}]:\n` + res.warnings.map((w) => `  ${w}`).join('\n'));
    }

    if (res.valid) {
      blocks.push(
        renderHelp([
          `Run \`reactive-skills-axi inspect ${res.path}\` to inspect statechart`,
          `Run \`reactive-skills-axi state ${res.name}\` to inspect active state`,
        ])
      );
    } else {
      blocks.push(
        renderHelp([
          'Fix the validation errors listed above in skill.yaml or prompt templates',
        ])
      );
    }

    return renderOutput(blocks);
  }

  // Multi-skill output
  const list = renderList(
    'validation',
    results.map((r) => ({
      skill: r.name,
      status: r.valid ? 'valid' : 'invalid',
      states: r.stateCount,
      errors: r.errors.length,
      warnings: r.warnings.length,
    })),
    [
      { type: 'field', key: 'skill' },
      { type: 'field', key: 'status' },
      { type: 'field', key: 'states' },
      { type: 'field', key: 'errors' },
      { type: 'field', key: 'warnings' },
    ]
  );

  const allErrors: string[] = [];
  const allWarnings: string[] = [];

  for (const r of results) {
    for (const e of r.errors) allErrors.push(`${r.name}: ${e}`);
    for (const w of r.warnings) allWarnings.push(`${r.name}: ${w}`);
  }

  const blocks: (string | undefined)[] = [list];

  if (allErrors.length > 0) {
    blocks.push(`errors[${allErrors.length}]:\n` + allErrors.map((e) => `  ${e}`).join('\n'));
  }

  if (allWarnings.length > 0) {
    blocks.push(`warnings[${allWarnings.length}]:\n` + allWarnings.map((w) => `  ${w}`).join('\n'));
  }

  if (!hasErrors) {
    blocks.push(
      renderHelp([
        `All ${results.length} reactive skill(s) validated successfully`,
      ])
    );
  } else {
    blocks.push(
      renderHelp([
        'Fix the validation errors listed above in skill.yaml or prompt templates',
      ])
    );
  }

  return renderOutput(blocks);
}
