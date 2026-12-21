#!/usr/bin/env bun
// PR scope gate (FND-047, FND-053).
//
// Reads PR_BODY, PR_HEAD_REF and PR_BASE_REF from the environment. A Card line
// checks the branch name and every changed file against the card's write_paths
// loaded from origin/<base>. A non-card tooling PR needs "Workflow: tooling"
// and may only change TOOLING_PATHS loaded from origin/<base>:packages/board/policy.ts.
// Required-check names also come from that base policy, never from the PR head.
// Local runs may override the lists with CI_SCOPE_TOOLING_PATHS and
// CI_SCOPE_REQUIRED_CHECKS (comma-separated or a JSON string array).
// No shell interpolation is used for PR data: git runs with an argument array
// and shell disabled.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCard } from '../packages/board/commit-card';
import { pathCovers } from '../packages/board/cards';

export type ScopeKind = 'card' | 'tooling';

export interface BasePolicy {
  toolingPaths: string[];
  requiredChecks: string[];
}

export interface BasePolicyLoad {
  policy?: BasePolicy;
  error?: string;
}

export interface ScopeResult {
  ok: boolean;
  kind?: ScopeKind;
  cardId?: string;
  branch?: string;
  base?: string;
  files: string[];
  errors: string[];
  requiredChecks?: string[];
  toolingPaths?: string[];
}

export interface GitRunnerResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type GitRunner = (args: string[], cwd: string) => GitRunnerResult;

export interface ScopeOptions {
  body?: string;
  headRef?: string;
  baseRef?: string;
  cwd?: string;
  gitRunner?: GitRunner;
  /** Local override for TOOLING_PATHS; base policy is used when omitted. */
  toolingPaths?: string[];
  /** Local override for REQUIRED_CHECKS; base policy is used when omitted. */
  requiredChecks?: string[];
}

const CARD_LINE_RE = /^[ \t]*Card:[ \t]*(.*)$/m;
const WORKFLOW_LINE_RE = /^[ \t]*Workflow:[ \t]*(.*)$/m;
const CARD_ID_RE = /^([A-Z][A-Z0-9]*-\d{3})\b/;
const CARD_BRANCH_RE = /^card\/([A-Z][A-Z0-9]*-\d{3})-(agent|taskmaster)-([ab][1-5])(?:-q\d+)?$/;
const REF_SAFE_RE = /^[A-Za-z0-9._/-]+$/;
const POLICY_PATH = 'packages/board/policy.ts';

function defaultGitRunner(args: string[], cwd: string): GitRunnerResult {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function readPolicyList(source: string, name: 'TOOLING_PATHS' | 'REQUIRED_CHECKS'): string[] {
  const declaration = new RegExp(
    `export\\s+const\\s+${name}\\b[^=]*=\\s*(?:Object\\.freeze\\s*\\()?\\s*\\[([\\s\\S]*?)\\]\\s*\\)?\\s*;?`,
    'm',
  );
  const match = declaration.exec(source);
  if (!match) throw new Error(`Base policy is missing ${name}.`);
  const body = (match[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const literal = /(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  const values = [...body.matchAll(literal)].map((entry) => (entry[2] ?? '').replace(/\\(['"`\\])/g, '$1').trim());
  const leftover = body.replace(new RegExp(literal.source, 'g'), '').replace(/,/g, '').trim();
  if (leftover.length > 0) throw new Error(`Base policy ${name} contains an unsupported entry.`);
  if (values.length === 0 || values.some((value) => value.length === 0)) {
    throw new Error(`Base policy ${name} must be a non-empty list of strings.`);
  }
  return [...new Set(values)];
}

/** Parse the base policy source for tooling paths and required-check names. */
export function parseBasePolicy(source: string): BasePolicy {
  const toolingPaths = readPolicyList(source, 'TOOLING_PATHS');
  const requiredChecks = readPolicyList(source, 'REQUIRED_CHECKS');
  for (const pattern of toolingPaths) {
    if (pattern === 'src' || pattern.startsWith('src/')) {
      throw new Error('Base policy TOOLING_PATHS must never overlap src/**.');
    }
  }
  return { toolingPaths, requiredChecks };
}

/** Read the policy from the base branch, never from the PR head checkout. */
export function loadBasePolicy(baseRef: string, cwd: string, git: GitRunner): BasePolicyLoad {
  const show = git(['show', `origin/${baseRef}:${POLICY_PATH}`], cwd);
  if (show.status !== 0) {
    const detail = (show.stderr || show.stdout).trim();
    return {
      error: `Could not read base policy ${POLICY_PATH} from origin/${baseRef}${detail ? `: ${detail}` : ''}. Fetch origin/${baseRef} and retry.`,
    };
  }
  try {
    return { policy: parseBasePolicy(show.stdout) };
  } catch (error) {
    return {
      error: `Could not load base policy ${POLICY_PATH} from origin/${baseRef}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Parse a local list override from env: comma-separated text or a JSON string array. */
export function parseListOverride(value: string | undefined): string[] | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
      throw new Error('List override JSON must be an array of strings.');
    }
    const list = parsed.map((item) => item.trim()).filter(Boolean);
    return list.length > 0 ? list : undefined;
  }
  const list = trimmed.split(',').map((item) => item.trim()).filter(Boolean);
  return list.length > 0 ? list : undefined;
}

function changedFilesFromDiff(
  options: ScopeOptions,
  baseRef: string,
  cwd: string,
  git: GitRunner,
  errors: string[],
): string[] {
  const diff = git(['diff', '--name-only', '--no-renames', `origin/${baseRef}...HEAD`], cwd);
  if (diff.status !== 0) {
    const detail = (diff.stderr || diff.stdout).trim();
    errors.push(
      `Could not read the PR diff against origin/${baseRef}${detail ? `: ${detail}` : ''}. Fetch origin/${baseRef} and retry.`,
    );
    return [];
  }
  const files = diff.stdout
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (files.length === 0) {
    errors.push(`PR diff against origin/${baseRef} is empty; a PR must change at least one file.`);
  }
  return files;
}

function evaluateCardScope(options: {
  body: string;
  headRef: string;
  baseRef: string;
  cwd: string;
  git: GitRunner;
}): ScopeResult {
  const errors: string[] = [];
  const normalizedBody = options.body.replace(/\r\n/g, '\n');
  const cardLine = CARD_LINE_RE.exec(normalizedBody);
  const idMatch = cardLine ? CARD_ID_RE.exec((cardLine[1] ?? '').trim()) : null;
  const cardId = idMatch?.[1];
  const branch = options.headRef;
  const result: ScopeResult = {
    ok: false,
    kind: 'card',
    ...(cardId ? { cardId } : {}),
    branch,
    base: options.baseRef,
    files: [],
    errors,
  };

  if (!cardId) {
    errors.push('The Card line must name a card ID such as "Card: FND-047 — Title".');
    return result;
  }

  const branchMatch = CARD_BRANCH_RE.exec(branch);
  if (!branchMatch) {
    errors.push(
      `Card PR branch "${branch || '(empty)'}" must match card/<ID>-(agent|taskmaster)-[ab][1-5] (optional -q<epoch> suffix, for example card/${cardId}-agent-a1).`,
    );
  } else if (branchMatch[1] !== cardId) {
    errors.push(`Branch card ID ${branchMatch[1]} does not match Card: ${cardId}.`);
  }

  const cardPath = `docs/backlog/${cardId}.md`;
  const show = options.git(['show', `origin/${options.baseRef}:${cardPath}`], options.cwd);
  let writePaths: string[] | null = null;
  if (show.status !== 0) {
    errors.push(
      `Card ${cardId} is missing from origin/${options.baseRef} (${cardPath}). Merge the card file to ${options.baseRef} before opening the card PR.`,
    );
  } else {
    try {
      const definition = parseCard(show.stdout);
      if (definition.id !== cardId) {
        errors.push(`Card file ${cardPath} on origin/${options.baseRef} has id ${definition.id}, not ${cardId}.`);
      } else {
        writePaths = definition.writePaths;
      }
    } catch (error) {
      errors.push(
        `Could not load card ${cardId} from origin/${options.baseRef}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const files = changedFilesFromDiff(options, options.baseRef, options.cwd, options.git, errors);
  result.files = files;

  if (writePaths) {
    const uncovered = files.filter((file) => !writePaths!.some((pattern) => pathCovers(pattern, file)));
    if (uncovered.length > 0) {
      errors.push(
        `Out-of-scope file(s) for card ${cardId}: ${uncovered.join(', ')}. Card write_paths on origin/${options.baseRef}: ${writePaths.join(', ')}.`,
      );
    }
  }

  result.ok = errors.length === 0;
  return result;
}

function evaluateToolingScope(options: {
  body: string;
  headRef: string;
  baseRef: string;
  cwd: string;
  git: GitRunner;
  policy: BasePolicy;
}): ScopeResult {
  const errors: string[] = [];
  const normalizedBody = options.body.replace(/\r\n/g, '\n');
  const workflowLine = WORKFLOW_LINE_RE.exec(normalizedBody);
  const workflowValue = (workflowLine?.[1] ?? '').trim();
  const result: ScopeResult = {
    ok: false,
    kind: 'tooling',
    ...(options.headRef ? { branch: options.headRef } : {}),
    base: options.baseRef,
    files: [],
    errors,
    requiredChecks: options.policy.requiredChecks,
    toolingPaths: options.policy.toolingPaths,
  };

  if (!workflowLine || workflowValue.toLowerCase() !== 'tooling') {
    errors.push('PR body needs "Card: <CARD-ID> — <title>" for a card PR or "Workflow: tooling" for a tooling PR.');
    return result;
  }

  const files = changedFilesFromDiff(options, options.baseRef, options.cwd, options.git, errors);
  result.files = files;
  for (const file of files) {
    if (file === 'src' || file.startsWith('src/')) {
      errors.push(`Tooling PR cannot change src/**: ${file} is a game source file.`);
      continue;
    }
    if (!options.policy.toolingPaths.some((pattern) => pathCovers(pattern, file))) {
      errors.push(
        `Tooling PR changes a file outside TOOLING_PATHS: ${file} (base origin/${options.baseRef}:${POLICY_PATH}).`,
      );
    }
  }
  result.ok = errors.length === 0;
  return result;
}

/** Evaluate PR scope from explicit values (used by tests and scopeFromEnv). */
export function evaluatePrScope(options: ScopeOptions = {}): ScopeResult {
  const errors: string[] = [];
  const body = options.body ?? '';
  const headRef = (options.headRef ?? '').trim();
  const baseRef = (options.baseRef ?? '').trim();
  const cwd = options.cwd ?? process.cwd();
  const git = options.gitRunner ?? defaultGitRunner;

  if (!baseRef) {
    errors.push('PR_BASE_REF is required (for example main).');
  } else if (!REF_SAFE_RE.test(baseRef) || baseRef.startsWith('-')) {
    errors.push(`PR_BASE_REF "${baseRef}" is not a valid base branch name.`);
  }
  if (!headRef) {
    errors.push('PR_HEAD_REF is required (for example card/FND-047-agent-a1).');
  } else if (!REF_SAFE_RE.test(headRef) || headRef.startsWith('-')) {
    errors.push(`PR_HEAD_REF "${headRef}" is not a valid branch name.`);
  }

  const baseInvalid = errors.length > 0 && (!baseRef || !REF_SAFE_RE.test(baseRef) || baseRef.startsWith('-'));
  const headInvalid = errors.length > 0 && (!headRef || !REF_SAFE_RE.test(headRef) || headRef.startsWith('-'));
  const normalizedBody = body.replace(/\r\n/g, '\n');
  const hasCardLine = CARD_LINE_RE.test(normalizedBody);
  const hasWorkflowLine = WORKFLOW_LINE_RE.test(normalizedBody);

  if (!hasCardLine && !hasWorkflowLine) {
    errors.push('PR body needs "Card: <CARD-ID> — <title>" for a card PR or "Workflow: tooling" for a tooling PR.');
  }

  if (baseInvalid || headInvalid || errors.length > 0) {
    return { ok: false, files: [], errors };
  }

  const kind: ScopeKind = hasCardLine ? 'card' : 'tooling';
  const loaded = loadBasePolicy(baseRef, cwd, git);
  const toolingOverride = options.toolingPaths && options.toolingPaths.length > 0 ? options.toolingPaths : undefined;
  const checksOverride = options.requiredChecks && options.requiredChecks.length > 0 ? options.requiredChecks : undefined;
  let policy = loaded.policy;
  if (!policy) {
    if (toolingOverride && checksOverride) {
      policy = { toolingPaths: toolingOverride, requiredChecks: checksOverride };
    } else {
      errors.push(loaded.error ?? `Could not load base policy ${POLICY_PATH} from origin/${baseRef}.`);
      return { ok: false, kind, branch: headRef, base: baseRef, files: [], errors };
    }
  } else {
    policy = {
      toolingPaths: toolingOverride ?? policy.toolingPaths,
      requiredChecks: checksOverride ?? policy.requiredChecks,
    };
  }

  if (hasCardLine) {
    const evaluated = evaluateCardScope({ body, headRef, baseRef, cwd, git });
    return {
      ...evaluated,
      errors: [...errors, ...evaluated.errors],
      ok: errors.length === 0 && evaluated.ok,
      requiredChecks: policy.requiredChecks,
      toolingPaths: policy.toolingPaths,
    };
  }
  if (hasWorkflowLine) {
    const evaluated = evaluateToolingScope({ body, headRef, baseRef, cwd, git, policy });
    return {
      ...evaluated,
      errors: [...errors, ...evaluated.errors],
      ok: errors.length === 0 && evaluated.ok,
    };
  }
  return { ok: false, files: [], errors, requiredChecks: policy.requiredChecks, toolingPaths: policy.toolingPaths };
}

/** Read PR_BODY, PR_HEAD_REF and PR_BASE_REF directly from the environment. */
export function scopeFromEnv(
  env: Record<string, string | undefined> = process.env,
  options: { cwd?: string; gitRunner?: GitRunner } = {},
): ScopeResult {
  let toolingPaths: string[] | undefined;
  let requiredChecks: string[] | undefined;
  try {
    toolingPaths = parseListOverride(env.CI_SCOPE_TOOLING_PATHS ?? env.SCOPE_TOOLING_PATHS);
    requiredChecks = parseListOverride(env.CI_SCOPE_REQUIRED_CHECKS ?? env.SCOPE_REQUIRED_CHECKS);
  } catch (error) {
    return {
      ok: false,
      files: [],
      errors: [`Invalid local scope override: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
  return evaluatePrScope({
    body: env.PR_BODY ?? '',
    headRef: env.PR_HEAD_REF ?? '',
    baseRef: env.PR_BASE_REF ?? '',
    cwd: options.cwd,
    gitRunner: options.gitRunner,
    ...(toolingPaths ? { toolingPaths } : {}),
    ...(requiredChecks ? { requiredChecks } : {}),
  });
}

export function formatScopeFailure(result: ScopeResult): string {
  const lines = ['PR scope check failed:'];
  for (const error of result.errors) lines.push(`  - ${error}`);
  return lines.join('\n');
}

export function runCiScopeCli(
  env: Record<string, string | undefined> = process.env,
  options: { cwd?: string; gitRunner?: GitRunner; quiet?: boolean } = {},
): number {
  const result = scopeFromEnv(env, options);
  if (!options.quiet) {
    if (result.ok) {
      const target = result.kind === 'card' ? `card ${result.cardId}` : 'tooling';
      console.log(`PR scope OK (${target}, ${result.files.length} changed file(s), base ${result.base}).`);
    } else {
      console.error(formatScopeFailure(result));
    }
  }
  return result.ok ? 0 : 1;
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  process.exit(runCiScopeCli());
}
