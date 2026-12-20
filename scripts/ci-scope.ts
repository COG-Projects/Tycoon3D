#!/usr/bin/env bun
// PR scope gate (FND-047).
//
// Reads PR_BODY, PR_HEAD_REF and PR_BASE_REF from the environment. A Card line
// checks the branch name and every changed file against the card's write_paths
// loaded from origin/<base>. A non-card tooling PR needs "Workflow: tooling"
// and may only change TOOLING_PATHS (never src/**). No shell interpolation is
// used for PR data: git runs with an argument array and shell disabled.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCard } from '../packages/board/commit-card';
import { pathCovers } from '../packages/board/cards';
import { TOOLING_PATHS } from '../packages/board/policy';

export type ScopeKind = 'card' | 'tooling';

export interface ScopeResult {
  ok: boolean;
  kind?: ScopeKind;
  cardId?: string;
  branch?: string;
  base?: string;
  files: string[];
  errors: string[];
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
}

const CARD_LINE_RE = /^[ \t]*Card:[ \t]*(.*)$/m;
const WORKFLOW_LINE_RE = /^[ \t]*Workflow:[ \t]*(.*)$/m;
const CARD_ID_RE = /^([A-Z][A-Z0-9]*-\d{3})\b/;
const CARD_BRANCH_RE = /^card\/([A-Z][A-Z0-9]*-\d{3})-(agent|taskmaster)-([ab][1-5])$/;
const REF_SAFE_RE = /^[A-Za-z0-9._/-]+$/;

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
      `Card PR branch "${branch || '(empty)'}" must match card/<ID>-(agent|taskmaster)-[ab][1-5] (for example card/${cardId}-agent-a1).`,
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
    if (!TOOLING_PATHS.some((pattern) => pathCovers(pattern, file))) {
      errors.push(`Tooling PR changes a file outside TOOLING_PATHS: ${file}.`);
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

  if (baseInvalid || headInvalid) {
    return { ok: false, files: [], errors };
  }

  if (hasCardLine) {
    const evaluated = evaluateCardScope({ body, headRef, baseRef, cwd, git });
    return {
      ...evaluated,
      errors: [...errors, ...evaluated.errors],
      ok: errors.length === 0 && evaluated.ok,
    };
  }
  if (hasWorkflowLine) {
    const evaluated = evaluateToolingScope({ body, headRef, baseRef, cwd, git });
    return {
      ...evaluated,
      errors: [...errors, ...evaluated.errors],
      ok: errors.length === 0 && evaluated.ok,
    };
  }
  return { ok: false, files: [], errors };
}

/** Read PR_BODY, PR_HEAD_REF and PR_BASE_REF directly from the environment. */
export function scopeFromEnv(
  env: Record<string, string | undefined> = process.env,
  options: { cwd?: string; gitRunner?: GitRunner } = {},
): ScopeResult {
  return evaluatePrScope({
    body: env.PR_BODY ?? '',
    headRef: env.PR_HEAD_REF ?? '',
    baseRef: env.PR_BASE_REF ?? '',
    cwd: options.cwd,
    gitRunner: options.gitRunner,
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
