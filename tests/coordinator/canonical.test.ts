import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fastForwardCanonical } from '../../packages/coordinator/canonical';

describe('canonical checkout fast-forward', () => {
  test('fast-forwards main to origin/main, is a no-op when current, and never forces dirty, detached or other-branch checkouts', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'v5-canonical-'));
    const configFile = path.join(root, 'gitconfig-empty');
    writeFileSync(configFile, '');
    const env = { ...process.env, GIT_CONFIG_GLOBAL: configFile, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
    const raw = (cwd: string, args: string[]) =>
      spawnSync(
        'git',
        ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args],
        { cwd, encoding: 'utf8', shell: false, windowsHide: true, env },
      );
    const git = (cwd: string, args: string[]): string => {
      const result = raw(cwd, args);
      if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
      return result.stdout.trim();
    };
    try {
      const origin = path.join(root, 'origin.git');
      git(root, ['init', '--bare', '-q', '-b', 'main', origin]);
      const work = path.join(root, 'work');
      git(root, ['init', '-q', '-b', 'main', work]);
      writeFileSync(path.join(work, 'README.md'), 'one\n');
      git(work, ['add', 'README.md']);
      git(work, ['commit', '-q', '-m', 'one']);
      git(work, ['remote', 'add', 'origin', origin]);
      git(work, ['push', '-q', '-u', 'origin', 'main']);

      const other = path.join(root, 'other');
      git(root, ['clone', '-q', origin, other]);
      const commitOnOther = (content: string, message: string): string => {
        writeFileSync(path.join(other, 'README.md'), content);
        git(other, ['add', 'README.md']);
        git(other, ['commit', '-q', '-m', message]);
        git(other, ['push', '-q', 'origin', 'main']);
        return git(other, ['rev-parse', 'HEAD']);
      };

      // 1. Behind origin/main: fast-forward.
      const two = commitOnOther('two\n', 'two');
      const first = fastForwardCanonical(work);
      expect(first).toMatchObject({ ok: true, updated: true, branch: 'main', to: two });
      expect(git(work, ['rev-parse', 'HEAD'])).toBe(two);
      // 2. Already current: no-op.
      const second = fastForwardCanonical(work);
      expect(second).toMatchObject({ ok: true, updated: false, from: two, to: two });

      // 3. On another branch: untouched.
      git(work, ['checkout', '-q', '-b', 'feature']);
      const otherBranch = fastForwardCanonical(work);
      expect(otherBranch.ok).toBe(false);
      expect(otherBranch.updated).toBe(false);
      expect(otherBranch.branch).toBe('feature');
      expect(otherBranch.error ?? '').toMatch(/not main/);
      git(work, ['checkout', '-q', 'main']);

      // 4. Dirty checkout that conflicts with the incoming commit: not overwritten.
      const three = commitOnOther('three\n', 'three');
      writeFileSync(path.join(work, 'README.md'), 'dirty local edit\n');
      const dirty = fastForwardCanonical(work);
      expect(dirty.ok).toBe(false);
      expect(dirty.updated).toBe(false);
      expect(dirty.error ?? '').toMatch(/merge --ff-only failed/);
      expect(git(work, ['rev-parse', 'HEAD'])).toBe(two);
      expect(git(work, ['diff', '--name-only'])).toContain('README.md');
      git(work, ['checkout', '--', 'README.md']);
      const recovered = fastForwardCanonical(work);
      expect(recovered).toMatchObject({ ok: true, updated: true, to: three });

      // 5. Detached HEAD: untouched.
      git(work, ['checkout', '-q', '--detach']);
      const detached = fastForwardCanonical(work);
      expect(detached.ok).toBe(false);
      expect(detached.updated).toBe(false);
      expect(detached.error ?? '').toMatch(/detached HEAD/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
