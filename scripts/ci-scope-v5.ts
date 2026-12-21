#!/usr/bin/env bun
// Workflow v5 PR scope check (C3).
//
// Reads PR_BODY, PR_HEAD_REF and PR_BASE_REF from the environment, then loads
// everything else from origin/<base> (never the PR head): changed files from
// the diff, tracked files from git ls-tree, the card definition from
// docs/backlog/<ID>.md, and TOOLING_PATHS from packages/board/policy.ts.
// The pure decision logic lives in packages/coordinator/ci-scope.ts.
//
// The current v4 CI step still runs `bun run ci:scope`; wiring this helper
// from a base checkout (PR-only step) is C5.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCardDefinition, type CardDefinition } from '../packages/coordinator/cards';
import { evaluateV5Scope, type V5ScopeResult } from '../packages/coordinator/ci-scope';
import { parseBasePolicy, type GitRunner, type GitRunnerResult } from './ci-scope';

function defaultGitRunner(args: string[], cwd: string): GitRunnerResult {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function lines(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function scopeV5FromEnv(
  env: Record<string, string | undefined> = process.env,
  options: { cwd?: string; gitRunner?: GitRunner } = {},
): V5ScopeResult {
  const body = env.PR_BODY ?? '';
  const headRef = (env.PR_HEAD_REF ?? '').trim();
  const baseRef = (env.PR_BASE_REF ?? '').trim();
  const cwd = options.cwd ?? process.cwd();
  const git = options.gitRunner ?? defaultGitRunner;
  const baseSafe = baseRef.length > 0 && /^[A-Za-z0-9._/-]+$/.test(baseRef) && !baseRef.startsWith('-');
  if (!baseSafe) {
    return evaluateV5Scope({ body, headRef, baseRef, changedFiles: [], trackedFiles: [], toolingPaths: [] });
  }

  const diff = git(['diff', '--name-only', '--no-renames', `origin/${baseRef}...HEAD`], cwd);
  const files = diff.status === 0 ? lines(diff.stdout) : [];
  const tree = git(['ls-tree', '-r', '--name-only', `origin/${baseRef}`], cwd);
  const tracked = tree.status === 0 ? lines(tree.stdout) : [];
  const policyShow = git(['show', `origin/${baseRef}:packages/board/policy.ts`], cwd);
  let toolingPaths: string[] = [];
  if (policyShow.status === 0) {
    try {
      toolingPaths = parseBasePolicy(policyShow.stdout).toolingPaths;
    } catch {
      toolingPaths = [];
    }
  }
  const cardMatch = /^[ \t]*Card:[ \t]*([A-Z][A-Z0-9]*-\d{3})\b/m.exec(body.replace(/\r\n/g, '\n'));
  let card: CardDefinition | null = null;
  if (cardMatch) {
    const cardId = cardMatch[1]!;
    const show = git(['show', `origin/${baseRef}:docs/backlog/${cardId}.md`], cwd);
    if (show.status === 0) {
      try {
        card = parseCardDefinition(show.stdout, `${cardId}.md`);
      } catch {
        card = null;
      }
    }
  }

  const result = evaluateV5Scope({ body, headRef, baseRef, changedFiles: files, card, trackedFiles: tracked, toolingPaths });
  if (diff.status !== 0) {
    result.errors.push({ code: 'DIFF_FAILED', message: `Could not read the PR diff against origin/${baseRef}. Fetch origin/${baseRef} and retry.` });
  }
  if (tree.status !== 0) {
    result.errors.push({ code: 'TREE_FAILED', message: `Could not list tracked files on origin/${baseRef}. Fetch origin/${baseRef} and retry.` });
  }
  if (policyShow.status !== 0) {
    result.errors.push({ code: 'POLICY_MISSING', message: `Could not read base policy packages/board/policy.ts from origin/${baseRef}.` });
  } else if (toolingPaths.length === 0) {
    result.errors.push({ code: 'POLICY_MISSING', message: `Base policy on origin/${baseRef} has no readable TOOLING_PATHS.` });
  }
  result.ok = result.errors.length === 0;
  return result;
}

export function formatV5ScopeFailure(result: V5ScopeResult): string {
  const out = ['PR scope check failed (v5):'];
  for (const error of result.errors) out.push(`  - [${error.code}] ${error.message}`);
  return out.join('\n');
}

export function runCiScopeV5Cli(
  env: Record<string, string | undefined> = process.env,
  options: { cwd?: string; gitRunner?: GitRunner; quiet?: boolean } = {},
): number {
  const result = scopeV5FromEnv(env, options);
  if (!options.quiet) {
    if (result.ok) {
      const target = result.kind === 'card' ? `card ${result.card_id}` : result.kind ?? 'unknown';
      const warn = result.warnings.length > 0 ? `, ${result.warnings.length} warning(s)` : '';
      console.log(`PR scope OK (v5, ${target}, ${result.files.length} changed file(s)${warn}).`);
    } else {
      console.error(formatV5ScopeFailure(result));
    }
  }
  return result.ok ? 0 : 1;
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  process.exit(runCiScopeV5Cli());
}
