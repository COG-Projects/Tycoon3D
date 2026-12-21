import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createClaimWorktree, listWorktrees } from '../../packages/coordinator/worktrees';
import { WorkerWorktrees, parseClaimWorktreeName } from '../../packages/coordinator/worker';
import { tempDir } from './helpers';

function git(args: string[], cwd: string): { status: number | null; stdout: string; stderr: string } {
  return spawnSync('git', ['-c', 'core.hooksPath=', ...args], { cwd, encoding: 'utf8', timeout: 60_000 });
}

function gitOut(args: string[], cwd: string): string {
  const result = git(args, cwd);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function makeBaseRepo(): { dir: string; baseSha: string } {
  const dir = tempDir('v5-c6-worker-');
  git(['init', '-q', '-b', 'main'], dir);
  git(['config', 'user.email', 'test@example.com'], dir);
  git(['config', 'user.name', 'Test'], dir);
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  writeFileSync(path.join(dir, 'src/a.ts'), 'export const a = 0;\n');
  git(['add', 'src/a.ts'], dir);
  git(['commit', '-q', '-m', 'base'], dir);
  return { dir, baseSha: gitOut(['rev-parse', 'HEAD'], dir) };
}

describe('v5 worker claim worktrees (C6 part 2)', () => {
  test('parseClaimWorktreeName accepts claim folders and rejects other names', () => {
    expect(parseClaimWorktreeName('FND-001-e2-c7')).toEqual({ cardId: 'FND-001', epoch: 2, claimId: 7 });
    expect(parseClaimWorktreeName('C6-1-e1-c13')).toEqual({ cardId: 'C6-1', epoch: 1, claimId: 13 });
    for (const bad of ['', 'agent-a1', 'FND-001-e0-c1', 'FND-001-e1-c0', 'FND-001-e1', 'FND-001-x1-c1', '-e1-c1']) {
      expect(parseClaimWorktreeName(bad)).toBeNull();
    }
    const root = tempDir('v5-c6-wroot-');
    expect(() => new WorkerWorktrees({ repoDir: root, root, pc: '..', slotId: 'agent-a1' })).toThrow('unsafe characters');
    expect(() => new WorkerWorktrees({ repoDir: root, root, pc: 'pc1', slotId: 'a/b' })).toThrow('unsafe characters');
    rmSync(root, { recursive: true, force: true });
  });

  test('prepare creates a fresh worktree at the claimed base, is idempotent, and finish removes it', () => {
    const repo = makeBaseRepo();
    const root = tempDir('v5-c6-wroot-');
    try {
      const manager = new WorkerWorktrees({ repoDir: repo.dir, root, pc: 'pc1', slotId: 'agent-a1' });
      const claim = { claimId: 1, cardId: 'C6-1', epoch: 1, branch: 'card/C6-1-agent-a1', baseSha: repo.baseSha };
      const first = manager.prepare(claim);
      expect(first.path).toBe(path.resolve(root, 'pc1', 'agent-a1', 'C6-1-e1-c1'));
      expect(first.branch).toBe('card/C6-1-agent-a1');
      expect(existsSync(path.join(first.path, 'src/a.ts'))).toBe(true);
      expect(gitOut(['-C', first.path, 'rev-parse', 'HEAD'], repo.dir)).toBe(repo.baseSha);
      expect(manager.tracked().map((entry) => entry.path)).toEqual([first.path]);

      // Idempotent for the same claim: same path, still tracked once.
      const again = manager.prepare(claim);
      expect(again.path).toBe(first.path);
      expect(manager.tracked().length).toBe(1);
      expect(listWorktrees(repo.dir).filter((p) => p === first.path).length).toBe(1);

      // Local work in the worktree is discarded when the claim ends.
      writeFileSync(path.join(first.path, 'src/a.ts'), 'export const a = 1;\n');
      expect(manager.finish(1).removed).toBe(true);
      expect(existsSync(first.path)).toBe(false);
      expect(manager.tracked()).toEqual([]);
      expect(listWorktrees(repo.dir)).not.toContain(first.path);
      expect(manager.finish(99).removed).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
  });

  test('reconcile keeps active claims, removes ended or expired claims and leftovers, and leaves other slots alone', () => {
    const repo = makeBaseRepo();
    const root = tempDir('v5-c6-wroot-');
    try {
      const manager = new WorkerWorktrees({ repoDir: repo.dir, root, pc: 'pc1', slotId: 'agent-a1' });
      const other = new WorkerWorktrees({ repoDir: repo.dir, root, pc: 'pc1', slotId: 'agent-a2' });
      const active = manager.prepare({ claimId: 1, cardId: 'C6-1', epoch: 1, branch: 'card/C6-1-agent-a1', baseSha: repo.baseSha });
      const expired = manager.prepare({ claimId: 2, cardId: 'C6-2', epoch: 1, branch: 'card/C6-2-agent-a1', baseSha: repo.baseSha });
      const ended = manager.prepare({ claimId: 3, cardId: 'C6-3', epoch: 2, branch: 'card/C6-3-agent-a1-q2', baseSha: repo.baseSha });
      const otherSlot = other.prepare({ claimId: 4, cardId: 'C6-4', epoch: 1, branch: 'card/C6-4-agent-a2', baseSha: repo.baseSha });
      // A stale directory left on disk without a registered worktree.
      const leftover = path.resolve(root, 'pc1', 'agent-a1', 'C6-9-e1-c9');
      mkdirSync(leftover, { recursive: true });
      writeFileSync(path.join(leftover, 'junk.txt'), 'x');

      // Claim 1 active, claim 2 expired (not in the active list), claim 3 active on its epoch.
      const result = manager.reconcile([
        { claimId: 1, epoch: 1 },
        { claimId: 3, epoch: 2 },
      ]);
      expect(result.removed.map((p) => path.basename(p)).sort()).toEqual(['C6-2-e1-c2', 'C6-9-e1-c9']);
      expect(existsSync(active.path)).toBe(true);
      expect(existsSync(ended.path)).toBe(true);
      expect(existsSync(expired.path)).toBe(false);
      expect(existsSync(leftover)).toBe(false);
      expect(existsSync(otherSlot.path)).toBe(true);
      expect(manager.tracked().map((entry) => entry.claimId).sort()).toEqual([1, 3]);
      expect(listWorktrees(repo.dir)).not.toContain(expired.path);
      expect(listWorktrees(repo.dir)).toContain(otherSlot.path);

      // Same claim id with a different active epoch counts as inactive (old epoch cleanup).
      const stale = manager.reconcile([{ claimId: 1, epoch: 2 }, { claimId: 3, epoch: 2 }]);
      expect(stale.removed.map((p) => path.basename(p))).toEqual(['C6-1-e1-c1']);
      expect(existsSync(active.path)).toBe(false);
      expect(existsSync(otherSlot.path)).toBe(true);

      // Reconcile again with nothing active removes the rest of this slot only.
      const empty = manager.reconcile([]);
      expect(empty.removed.map((p) => path.basename(p))).toEqual(['C6-3-e2-c3']);
      expect(existsSync(otherSlot.path)).toBe(true);
      expect(manager.reconcile([]).removed).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(repo.dir, { recursive: true, force: true });
    }
  });
});
