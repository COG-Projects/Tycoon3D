import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  cardBranchName,
  createClaimWorktree,
  listWorktrees,
  removeClaimWorktree,
  safeNameIssue,
  worktreePathForClaim,
} from '../../packages/coordinator/worktrees';
import { WORKER, makeEnv, seedManifest, seedSlots, tempDir } from './helpers';

function git(args: string[], cwd: string): { status: number | null; stdout: string; stderr: string } {
  return spawnSync('git', ['-c', 'core.hooksPath=', ...args], { cwd, encoding: 'utf8', timeout: 60_000 });
}

function gitOut(args: string[], cwd: string): string {
  const result = git(args, cwd);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function makeBaseRepo(): { dir: string; baseSha: string } {
  const dir = tempDir('v5-c6-wt-');
  git(['init', '-q', '-b', 'main'], dir);
  git(['config', 'user.email', 'test@example.com'], dir);
  git(['config', 'user.name', 'Test'], dir);
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  writeFileSync(path.join(dir, 'src/a.ts'), 'export const a = 0;\n');
  git(['add', 'src/a.ts'], dir);
  git(['commit', '-q', '-m', 'base'], dir);
  return { dir, baseSha: gitOut(['rev-parse', 'HEAD'], dir) };
}

describe('v5 per-claim worktrees and safe names (C6)', () => {
  test('safe names reject traversal, reserved names, trailing dots, separators and long names', () => {
    for (const bad of ['', '../x', 'a/b', 'a\\b', 'CON', 'nul.txt', 'trailing.', 'has space', '.hidden', 'x'.repeat(65), '-dash']) {
      expect(safeNameIssue(bad)).not.toBeNull();
    }
    for (const good of ['FND-001', 'agent-a1', 'pc1', 'taskmaster-b2', 'card_v2']) {
      expect(safeNameIssue(good)).toBeNull();
    }
    expect(() => cardBranchName({ cardId: 'FND/001', slotId: 'agent-a1' })).toThrow('unsafe characters');
    expect(cardBranchName({ cardId: 'FND-001', slotId: 'agent-a1' })).toBe('card/FND-001-agent-a1');
    expect(cardBranchName({ cardId: 'FND-001', slotId: 'agent-b2', epoch: 3, freshBranch: true })).toBe('card/FND-001-agent-b2-q3');
    expect(() => cardBranchName({ cardId: 'FND-001', slotId: 'agent-b2', freshBranch: true })).toThrow('fresh branch needs an epoch');
    const root = tempDir('v5-c6-root-');
    expect(worktreePathForClaim({ root, pc: 'pc1', slotId: 'agent-a1', cardId: 'FND-001', epoch: 1, claimId: 4 })).toBe(
      path.resolve(root, 'pc1', 'agent-a1', 'FND-001-e1-c4'),
    );
    expect(() => worktreePathForClaim({ root, pc: '..', slotId: 'agent-a1', cardId: 'FND-001', epoch: 1, claimId: 4 })).toThrow('unsafe characters');
    expect(() => worktreePathForClaim({ root, pc: 'pc1', slotId: 'agent-a1', cardId: 'FND-001', epoch: 0, claimId: 4 })).toThrow('epoch must be 1 or more');
    rmSync(root, { recursive: true, force: true });
  });

  test('real worktree: fresh at base sha, branch reset on re-claim, distinct fresh branch, clean removal', () => {
    const repo = makeBaseRepo();
    const root = tempDir('v5-c6-root-');
    try {
      const base = { repoDir: repo.dir, root, pc: 'pc1', slotId: 'agent-a1', cardId: 'C6-1', epoch: 1, baseSha: repo.baseSha };
      const first = createClaimWorktree({ ...base, claimId: 1, branch: 'card/C6-1-agent-a1' });
      expect(first.path).toBe(path.resolve(root, 'pc1', 'agent-a1', 'C6-1-e1-c1'));
      expect(first.branch).toBe('card/C6-1-agent-a1');
      expect(existsSync(path.join(first.path, 'src/a.ts'))).toBe(true);
      expect(gitOut(['-C', first.path, 'rev-parse', 'HEAD'], repo.dir)).toBe(repo.baseSha);
      expect(gitOut(['-C', first.path, 'rev-parse', '--abbrev-ref', 'HEAD'], repo.dir)).toBe('card/C6-1-agent-a1');
      expect(listWorktrees(repo.dir)).toContain(path.resolve(first.path));

      // Worker commits in the worktree; the next claim gets a fresh worktree reset to base.
      writeFileSync(path.join(first.path, 'src/a.ts'), 'export const a = 1;\n');
      git(['-C', first.path, 'add', 'src/a.ts'], repo.dir);
      git(['-C', first.path, 'commit', '-q', '-m', 'wip'], repo.dir);
      expect(gitOut(['-C', first.path, 'rev-parse', 'HEAD'], repo.dir)).not.toBe(repo.baseSha);
      expect(removeClaimWorktree({ repoDir: repo.dir, root, path: first.path }).removed).toBe(true);
      expect(existsSync(first.path)).toBe(false);
      expect(listWorktrees(repo.dir)).not.toContain(path.resolve(first.path));

      const again = createClaimWorktree({ ...base, claimId: 2, branch: 'card/C6-1-agent-a1' });
      expect(again.path).toBe(path.resolve(root, 'pc1', 'agent-a1', 'C6-1-e1-c2'));
      expect(gitOut(['-C', again.path, 'rev-parse', 'HEAD'], repo.dir)).toBe(repo.baseSha);

      // Fresh-branch epoch gets -q<epoch> and its own directory.
      const fresh = createClaimWorktree({ ...base, epoch: 2, claimId: 3, branch: 'card/C6-1-agent-a1-q2' });
      expect(fresh.path).not.toBe(again.path);
      expect(gitOut(['-C', fresh.path, 'rev-parse', '--abbrev-ref', 'HEAD'], repo.dir)).toBe('card/C6-1-agent-a1-q2');

      // A leftover directory at an existing target is cleared, not reused.
      rmSync(again.path, { recursive: true, force: true });
      mkdirSync(again.path, { recursive: true });
      writeFileSync(path.join(again.path, 'stale.txt'), 'x');
      const recreated = createClaimWorktree({ ...base, claimId: 4, branch: 'card/C6-1-agent-a1' });
      expect(existsSync(path.join(recreated.path, 'stale.txt'))).toBe(false);
      expect(existsSync(path.join(recreated.path, 'src/a.ts'))).toBe(true);

      // Guards: branch must match the claim, base must be a full sha, removal stays inside root.
      expect(() => createClaimWorktree({ ...base, claimId: 5, branch: 'card/OTHER-agent-a1' })).toThrow('does not match the claim branch');
      expect(() => createClaimWorktree({ ...base, claimId: 5, branch: 'card/C6-1-agent-a1', baseSha: 'abc123' })).toThrow('40-character');
      expect(() => removeClaimWorktree({ repoDir: repo.dir, root, path: repo.dir })).toThrow('outside the worktree root');
      expect(() => removeClaimWorktree({ repoDir: repo.dir, root: path.dirname(root), path: path.dirname(root) })).toThrow('outside the worktree root');
      // Removing an unregistered path inside the root is tolerated.
      const orphan = path.resolve(root, 'pc1', 'agent-a1', 'gone-e1-c9');
      expect(removeClaimWorktree({ repoDir: repo.dir, root, path: orphan }).removed).toBe(true);
    } finally {
      rmSync(repo.dir, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('coordinator claim branch matches cardBranchName', () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'C6-BR', scope: ['src/a.ts'], title: 'branch parity' });
    const claim = env.c.claimCard(WORKER, 'C6-BR');
    expect(claim.branch).toBe(cardBranchName({ cardId: 'C6-BR', slotId: WORKER, epoch: claim.epoch }));
    expect(claim.branch).toBe(`card/C6-BR-${WORKER}`);
    env.close();
  });
});
