// Canonical checkout maintenance: fast-forward the local `main` checkout to
// `origin/main` so workers, the CI scope check and the merge queue read the
// same base. Guarded: only on branch `main`, only --ff-only, never destructive.
// See docs/workflow-v5/CONTRACT.md section 9.

import { spawnSync } from 'node:child_process';

export interface FastForwardResult {
  ok: boolean;
  updated: boolean;
  branch: string | null;
  from: string | null;
  to: string | null;
  error?: string;
}

function git(repoDir: string, args: string[], timeoutMs: number): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('git', ['-C', repoDir, ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    shell: false,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : String(result.error ?? ''),
  };
}

/**
 * Fetch `origin <branch>` and fast-forward the canonical checkout when it is on
 * `<branch>` (default `main`). Dirty checkouts are left untouched (the ff-only
 * merge refuses); a detached HEAD or another branch is reported as not updated.
 */
export function fastForwardCanonical(
  repoDir: string,
  opts: { branch?: string; timeoutMs?: number } = {},
): FastForwardResult {
  const branch = opts.branch ?? 'main';
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const base: FastForwardResult = { ok: false, updated: false, branch: null, from: null, to: null };
  if (!repoDir) return { ...base, error: 'repoDir is empty' };
  const current = git(repoDir, ['symbolic-ref', '--quiet', '--short', 'HEAD'], timeoutMs);
  const currentBranch = current.status === 0 ? current.stdout.trim() : '';
  if (current.status !== 0 || currentBranch === '') {
    return { ...base, error: 'canonical checkout is not on a branch (detached HEAD or not a git checkout)' };
  }
  const head = git(repoDir, ['rev-parse', 'HEAD'], timeoutMs);
  const from = head.status === 0 ? head.stdout.trim() : null;
  const withHead = { ...base, branch: currentBranch, from };
  if (currentBranch !== branch) {
    return { ...withHead, error: `canonical checkout is on ${currentBranch}, not ${branch}` };
  }
  const fetched = git(repoDir, ['fetch', '--no-tags', '--quiet', 'origin', `refs/heads/${branch}:refs/remotes/origin/${branch}`], timeoutMs);
  if (fetched.status !== 0) {
    return { ...withHead, error: `git fetch failed: ${(fetched.stderr || fetched.stdout).trim() || `exit ${fetched.status}`}` };
  }
  const target = git(repoDir, ['rev-parse', `refs/remotes/origin/${branch}`], timeoutMs);
  const to = target.status === 0 ? target.stdout.trim() : null;
  if (!to) return { ...withHead, error: `cannot resolve refs/remotes/origin/${branch}` };
  if (from === to) return { ...withHead, ok: true, to };
  const merge = git(repoDir, ['merge', '--ff-only', '--quiet', `refs/remotes/origin/${branch}`], timeoutMs);
  if (merge.status !== 0) {
    return {
      ...withHead,
      to,
      error: `git merge --ff-only failed: ${(merge.stderr || merge.stdout).trim() || `exit ${merge.status}`}`,
    };
  }
  const after = git(repoDir, ['rev-parse', 'HEAD'], timeoutMs);
  const finalSha = after.status === 0 ? after.stdout.trim() : to;
  return { ok: true, updated: finalSha !== from, branch: currentBranch, from, to: finalSha };
}
