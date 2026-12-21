// Per-claim worktrees and safe names (C6, PLAN 5.4/5.5). Each claim gets a
// fresh worktree on its card branch at the claimed base commit; names are
// validated before they reach git or the filesystem, and paths must stay
// inside the worktree root.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const SAFE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const SAFE_NAME_MAX = 64;

export interface GitWorktreeResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type GitWorktreeRunner = (args: string[], cwd: string) => GitWorktreeResult;

/** Default runner: git plumbing with hooks disabled and no prompts. */
export function defaultWorktreeGit(args: string[], cwd: string): GitWorktreeResult {
  const result = spawnSync('git', ['-c', 'core.hooksPath=', ...args], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** Returns an error text or null when the name is safe for git and file paths. */
export function safeNameIssue(raw: unknown, kind = 'name'): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return `empty ${kind}`;
  if (raw.length > SAFE_NAME_MAX) return `${kind} is longer than ${SAFE_NAME_MAX} characters`;
  if (!SAFE_NAME_RE.test(raw)) return `${kind} has unsafe characters: ${raw}`;
  if (raw.endsWith('.')) return `${kind} has a trailing dot: ${raw}`;
  if (WINDOWS_RESERVED_RE.test(raw)) return `${kind} is a Windows reserved name: ${raw}`;
  return null;
}

export function assertSafeName(raw: unknown, kind = 'name'): string {
  const issue = safeNameIssue(raw, kind);
  if (issue) throw new Error(issue);
  return String(raw);
}

/**
 * Card branch name; matches the coordinator's claim branch rule:
 * card/<ID>-<slot>, plus -q<epoch> when a fresh branch is required.
 */
export function cardBranchName(input: {
  cardId: string;
  slotId: string;
  epoch?: number;
  freshBranch?: boolean;
}): string {
  const cardId = assertSafeName(input.cardId, 'card id');
  const slotId = assertSafeName(input.slotId, 'slot id');
  if (input.freshBranch) {
    const epoch = Number(input.epoch ?? 0);
    if (!Number.isInteger(epoch) || epoch < 1) throw new Error('fresh branch needs an epoch of 1 or more');
    return `card/${cardId}-${slotId}-q${epoch}`;
  }
  return `card/${cardId}-${slotId}`;
}

export interface WorktreePathInput {
  root: string;
  pc: string;
  slotId: string;
  cardId: string;
  epoch: number;
  claimId: number;
}

/** Validated worktree directory for one claim, always inside root. */
export function worktreePathForClaim(input: WorktreePathInput): string {
  const pc = assertSafeName(input.pc, 'pc id');
  const slotId = assertSafeName(input.slotId, 'slot id');
  const cardId = assertSafeName(input.cardId, 'card id');
  const epoch = Number(input.epoch);
  const claimId = Number(input.claimId);
  if (!Number.isInteger(epoch) || epoch < 1) throw new Error('epoch must be 1 or more');
  if (!Number.isInteger(claimId) || claimId < 1) throw new Error('claim id must be 1 or more');
  const dirName = `${cardId}-e${epoch}-c${claimId}`;
  if (dirName.length > SAFE_NAME_MAX) throw new Error(`worktree directory name is longer than ${SAFE_NAME_MAX} characters`);
  const root = path.resolve(input.root);
  const target = path.resolve(root, pc, slotId, dirName);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('worktree path escapes the worktree root');
  }
  return target;
}

export interface CreateClaimWorktreeInput extends WorktreePathInput {
  repoDir: string;
  branch: string;
  baseSha: string;
  git?: GitWorktreeRunner;
}

export interface ClaimWorktree {
  path: string;
  branch: string;
  base_sha: string;
}

/**
 * Create a fresh worktree for a claim: the path is cleared first, then
 * `git worktree add -B <branch> <path> <baseSha>` resets the card branch to
 * the claimed base commit. Never force-pushes and never runs hooks.
 */
export function createClaimWorktree(input: CreateClaimWorktreeInput): ClaimWorktree {
  const git = input.git ?? defaultWorktreeGit;
  const baseSha = String(input.baseSha ?? '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(baseSha)) throw new Error('baseSha must be a 40-character commit sha');
  const fresh = Boolean(input.branch.endsWith(`-q${input.epoch}`));
  const expectedBranch = cardBranchName({ cardId: input.cardId, slotId: input.slotId, epoch: input.epoch, freshBranch: fresh });
  if (input.branch !== expectedBranch) throw new Error(`branch ${input.branch} does not match the claim branch ${expectedBranch}`);
  const worktreePath = worktreePathForClaim(input);
  mkdirSync(path.dirname(worktreePath), { recursive: true });
  if (existsSync(worktreePath)) {
    git(['worktree', 'remove', '--force', worktreePath], input.repoDir);
    rmSync(worktreePath, { recursive: true, force: true });
  }
  git(['worktree', 'prune'], input.repoDir);
  const added = git(['worktree', 'add', '-B', input.branch, worktreePath, baseSha], input.repoDir);
  if (added.status !== 0) {
    throw new Error(`git worktree add failed: ${(added.stderr || added.stdout || '').trim() || `exit ${added.status}`}`);
  }
  return { path: worktreePath, branch: input.branch, base_sha: baseSha };
}

export interface RemoveClaimWorktreeInput {
  repoDir: string;
  root: string;
  path: string;
  git?: GitWorktreeRunner;
}

/** Remove a claim worktree and prune; refuses paths outside the root. */
export function removeClaimWorktree(input: RemoveClaimWorktreeInput): { removed: boolean } {
  const git = input.git ?? defaultWorktreeGit;
  const root = path.resolve(input.root);
  const target = path.resolve(input.path);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('refusing to remove a worktree outside the worktree root');
  }
  git(['worktree', 'remove', '--force', target], input.repoDir);
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  git(['worktree', 'prune'], input.repoDir);
  return { removed: !existsSync(target) };
}

/** List registered worktree paths for the repository. */
export function listWorktrees(repoDir: string, git: GitWorktreeRunner = defaultWorktreeGit): string[] {
  const result = git(['worktree', 'list', '--porcelain'], repoDir);
  if (result.status !== 0) return [];
  const paths: string[] = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) paths.push(path.resolve(line.slice('worktree '.length).trim()));
  }
  return paths;
}
