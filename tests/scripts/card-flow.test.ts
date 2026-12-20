import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  buildPrBody,
  cardBranchName,
  parseCardFlowArgs,
  startCardBranch,
  submitCardPullRequest,
  validateAgentName,
  validateCardId,
} from '../../packages/board/card-flow';
import type { CommandRunner, RunnerResult } from '../../packages/board/gh';
import { parseRepoSlug, resolveGhPath } from '../../packages/board/gh';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

const CARD = [
  '---',
  'id: FND-998',
  'title: Test card flow',
  'stage: 1',
  'lane: foundation',
  'size: S',
  'planned: false',
  'deps: []',
  'write_paths:',
  '  - src/card.ts',
  'acceptance:',
  '  - test only',
  '---',
  '',
].join('\n');

function tempRepoWithOrigin(): { dir: string; remote: string } {
  const remote = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-card-remote-'));
  temps.push(remote);
  git(remote, ['init', '--bare', '-b', 'main']);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-card-flow-'));
  temps.push(dir);
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  mkdirSync(path.join(dir, 'docs', 'backlog'), { recursive: true });
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  writeFileSync(path.join(dir, 'docs', 'backlog', 'FND-998.md'), CARD, 'utf8');
  writeFileSync(path.join(dir, 'src', 'card.ts'), 'export const value = 1;\n', 'utf8');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-m', 'chore: initial']);
  git(dir, ['remote', 'add', 'origin', remote]);
  git(dir, ['push', '-u', 'origin', 'main']);
  return { dir, remote };
}

function fakeGh(handler: (args: string[]) => RunnerResult): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = [];
  const runner: CommandRunner = (_command, args) => {
    calls.push(args);
    return handler(args);
  };
  return { runner, calls };
}

describe('card-flow parsing and validation', () => {
  test('validates card IDs and roster agent names', () => {
    expect(validateCardId('FND-006')).toBe('FND-006');
    expect(() => validateCardId('fnd-6')).toThrow(/Invalid card ID/);
    expect(validateAgentName('agent-a1')).toBe('agent-a1');
    expect(validateAgentName('taskmaster-b2')).toBe('taskmaster-b2');
    expect(() => validateAgentName('worker-1')).toThrow(/Unknown or old agent/);
    expect(() => validateAgentName('lead-1')).toThrow(/Unknown or old agent/);
    expect(cardBranchName('FND-006', 'agent-a1')).toBe('card/FND-006-agent-a1');
  });

  test('parses start and submit arguments', () => {
    expect(parseCardFlowArgs(['start', 'FND-006', '--agent', 'agent-a1', '--fetch'])).toMatchObject({
      command: 'start', cardId: 'FND-006', agent: 'agent-a1', fetch: true, base: 'main',
    });
    expect(parseCardFlowArgs(['submit', 'FND-006', '--agent', 'agent-b2', '--note', 'tests pass', '--title', 'Custom', '--no-board'])).toMatchObject({
      command: 'submit', cardId: 'FND-006', agent: 'agent-b2', note: 'tests pass', title: 'Custom', noBoard: true,
    });
    expect(parseCardFlowArgs(['--help'])).toEqual({ help: true });
    expect(() => parseCardFlowArgs(['start', 'FND-006'])).toThrow(/Missing --agent/);
    expect(() => parseCardFlowArgs(['submit', 'FND-006', '--agent', 'agent-a1', '--bogus'])).toThrow(/Unknown option/);
    expect(() => parseCardFlowArgs(['start', 'FND-006', '--agent'])).toThrow(/Missing value/);
  });

  test('PR body includes card, agent, branch, evidence and marker', () => {
    const body = buildPrBody({ cardId: 'FND-006', title: 'Card title', agent: 'agent-a1', evidence: 'check:fast green', branch: 'card/FND-006-agent-a1' });
    expect(body).toContain('Card: FND-006 — Card title');
    expect(body).toContain('Agent: agent-a1');
    expect(body).toContain('Branch: card/FND-006-agent-a1');
    expect(body).toContain('check:fast green');
    expect(body).toContain('<!-- tycoon-card -->');
  });

  test('gh resolver finds Windows install folder and parses repo remotes', () => {
    const windowsExists = (file: string) => file === 'C:\\Program Files\\GitHub CLI\\gh.exe';
    expect(resolveGhPath({}, { platform: 'win32', exists: windowsExists })).toBe('C:\\Program Files\\GitHub CLI\\gh.exe');
    expect(resolveGhPath({ GH_PATH: 'D:\\tools\\gh.exe' }, { platform: 'win32', exists: (file) => file === 'D:\\tools\\gh.exe' })).toBe('D:\\tools\\gh.exe');
    expect(resolveGhPath({}, { platform: 'linux' })).toBe('gh');
    expect(parseRepoSlug('https://github.com/CrimsonOnGit/Tycoon3D.git')?.slug).toBe('CrimsonOnGit/Tycoon3D');
    expect(parseRepoSlug('git@github.com:CrimsonOnGit/Tycoon3D.git')?.slug).toBe('CrimsonOnGit/Tycoon3D');
    expect(parseRepoSlug('CrimsonOnGit/Tycoon3D')?.slug).toBe('CrimsonOnGit/Tycoon3D');
    expect(parseRepoSlug('not a repo')).toBeNull();
  });
});

describe('card branch and PR flow in a real git repo (fake gh)', () => {
  test('start creates a card branch from main and re-entry switches back safely', () => {
    const { dir } = tempRepoWithOrigin();
    const first = startCardBranch('FND-998', 'agent-a1', { root: dir });
    expect(first).toMatchObject({ branch: 'card/FND-998-agent-a1', created: true, base: 'main' });
    expect(git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('card/FND-998-agent-a1');
    git(dir, ['switch', 'main']);
    const second = startCardBranch('FND-998', 'agent-a1', { root: dir });
    expect(second.created).toBe(false);
    expect(git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('card/FND-998-agent-a1');
    // A second agent gets its own branch from main.
    const other = startCardBranch('FND-998', 'agent-b1', { root: dir });
    expect(other.branch).toBe('card/FND-998-agent-b1');
    expect(git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('card/FND-998-agent-b1');
  });

  test('submit pushes the branch, creates one PR, caches it, and reuses it', () => {
    const { dir, remote } = tempRepoWithOrigin();
    startCardBranch('FND-998', 'agent-a1', { root: dir });
    writeFileSync(path.join(dir, 'src', 'card.ts'), 'export const value = 2;\n', 'utf8');
    git(dir, ['add', 'src/card.ts']);
    git(dir, ['commit', '-m', 'feat(FND-998): change value']);

    const gh = fakeGh((args) => {
      if (args[0] === 'pr' && args[1] === 'list') return { status: 0, stdout: '[]', stderr: '' };
      if (args[0] === 'pr' && args[1] === 'create') return { status: 0, stdout: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/321\n', stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected gh call' };
    });
    const result = submitCardPullRequest({
      root: dir,
      cardId: 'FND-998',
      agent: 'agent-a1',
      title: 'Test card flow',
      evidence: 'bun run check:fast passes',
      ghRunner: gh.runner,
      ghPath: 'gh',
    });
    expect(result).toMatchObject({ branch: 'card/FND-998-agent-a1', prUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/321', prCreated: true, pushed: true });
    expect(result.headSha).toMatch(/^[0-9a-f]{40}$/);
    expect(gh.calls.length).toBe(2);
    expect(gh.calls[0].slice(0, 2)).toEqual(['pr', 'list']);
    expect(gh.calls[1]).toContain('--base');
    expect(gh.calls[1]).toContain('main');
    expect(gh.calls[1]).toContain('card/FND-998-agent-a1');
    expect(gh.calls[1].join(' ')).toContain('check:fast passes');
    expect(git(remote, ['log', '-1', '--pretty=%s', 'card/FND-998-agent-a1'])).toBe('feat(FND-998): change value');

    // Cache is validated with one gh pr view call on repeat submit.
    gh.calls.length = 0;
    const ghCached = fakeGh((args) => {
      if (args[0] === 'pr' && args[1] === 'view') return { status: 0, stdout: JSON.stringify({ state: 'OPEN', url: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/321' }), stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected gh call' };
    });
    const cached = submitCardPullRequest({
      root: dir,
      cardId: 'FND-998',
      agent: 'agent-a1',
      title: 'Test card flow',
      evidence: 'bun run check:fast passes',
      ghRunner: ghCached.runner,
      ghPath: 'gh',
    });
    expect(cached.prCreated).toBe(false);
    expect(cached.prUrl).toBe('https://github.com/CrimsonOnGit/Tycoon3D/pull/321');
    expect(ghCached.calls.length).toBe(1);
    expect(ghCached.calls[0].slice(0, 3)).toEqual(['pr', 'view', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/321']);
  });

  test('submit ignores a cached PR that was merged or closed and opens a fresh PR', () => {
    const { dir } = tempRepoWithOrigin();
    startCardBranch('FND-998', 'agent-a1', { root: dir });
    writeFileSync(path.join(dir, 'src', 'card.ts'), 'export const value = 2;\n', 'utf8');
    git(dir, ['add', 'src/card.ts']);
    git(dir, ['commit', '-m', 'feat(FND-998): change value']);
    writeFileSync(path.join(dir, '.git', 'tycoon-pr-FND-998.json'), JSON.stringify({ branch: 'card/FND-998-agent-a1', url: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/321' }), 'utf8');
    const gh = fakeGh((args) => {
      if (args[0] === 'pr' && args[1] === 'view') return { status: 0, stdout: JSON.stringify({ state: 'MERGED', url: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/321' }), stderr: '' };
      if (args[0] === 'pr' && args[1] === 'list') return { status: 0, stdout: '[]', stderr: '' };
      if (args[0] === 'pr' && args[1] === 'create') return { status: 0, stdout: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/654\n', stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected gh call' };
    });
    const result = submitCardPullRequest({ root: dir, cardId: 'FND-998', agent: 'agent-a1', title: 'Test', evidence: 'green', ghRunner: gh.runner, ghPath: 'gh' });
    expect(result.prUrl).toBe('https://github.com/CrimsonOnGit/Tycoon3D/pull/654');
    expect(result.prCreated).toBe(true);
    expect(gh.calls.map((call) => call.slice(0, 2).join(' '))).toEqual(['pr view', 'pr list', 'pr create']);
  });

  test('startCardBranch --fetch starts from the fresh origin base, not stale local main', () => {
    const { dir, remote } = tempRepoWithOrigin();
    // Advance origin/main from a second clone/checkout while local main stays behind.
    const other = path.join(path.dirname(dir), `other-${Date.now()}`);
    temps.push(other);
    git(path.dirname(dir), ['clone', '-b', 'main', remote, other]);
    git(other, ['config', 'user.email', 'test@example.com']);
    git(other, ['config', 'user.name', 'Test']);
    writeFileSync(path.join(other, 'fresh.txt'), 'fresh\n', 'utf8');
    git(other, ['add', 'fresh.txt']);
    git(other, ['commit', '-m', 'chore: advance main']);
    git(other, ['push', 'origin', 'main']);
    const remoteHead = git(other, ['rev-parse', 'HEAD']);
    startCardBranch('FND-998', 'agent-a1', { root: dir, fetch: true });
    expect(git(dir, ['rev-parse', 'HEAD'])).toBe(remoteHead);
    expect(git(dir, ['rev-parse', 'main'])).not.toBe(remoteHead);
  });

  test('submit reuses an existing open PR from gh pr list instead of creating a duplicate', () => {
    const { dir } = tempRepoWithOrigin();
    startCardBranch('FND-998', 'agent-a1', { root: dir });
    writeFileSync(path.join(dir, 'src', 'card.ts'), 'export const value = 2;\n', 'utf8');
    git(dir, ['add', 'src/card.ts']);
    git(dir, ['commit', '-m', 'feat(FND-998): change value']);
    const gh = fakeGh((args) => {
      if (args[0] === 'pr' && args[1] === 'list') return { status: 0, stdout: JSON.stringify([{ url: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/77', number: 77 }]), stderr: '' };
      return { status: 1, stdout: '', stderr: 'should not create' };
    });
    const result = submitCardPullRequest({ root: dir, cardId: 'FND-998', agent: 'agent-a1', title: 'Test', evidence: 'green', ghRunner: gh.runner, ghPath: 'gh' });
    expect(result.prCreated).toBe(false);
    expect(result.prUrl).toBe('https://github.com/CrimsonOnGit/Tycoon3D/pull/77');
    expect(gh.calls.length).toBe(1);
  });

  test('submit refuses wrong branch, main or a branch without commits ahead', () => {
    const { dir } = tempRepoWithOrigin();
    expect(() => submitCardPullRequest({ root: dir, cardId: 'FND-998', agent: 'agent-a1', title: 'Test', evidence: 'green', ghRunner: () => ({ status: 0, stdout: '', stderr: '' }), ghPath: 'gh' })).toThrow(/Current branch is main, not card\/FND-998-agent-a1/);
    startCardBranch('FND-998', 'agent-a1', { root: dir });
    expect(() => submitCardPullRequest({ root: dir, cardId: 'FND-998', agent: 'agent-a1', title: 'Test', evidence: 'green', ghRunner: () => ({ status: 0, stdout: '', stderr: '' }), ghPath: 'gh' })).toThrow(/no commits ahead of main/);
    writeFileSync(path.join(dir, 'src', 'card.ts'), 'export const value = 3;\n', 'utf8');
    git(dir, ['add', 'src/card.ts']);
    git(dir, ['commit', '-m', 'feat(FND-998): change value']);
    expect(() => submitCardPullRequest({ root: dir, cardId: 'FND-998', agent: 'agent-a1', title: 'Test', evidence: '   ', ghRunner: () => ({ status: 0, stdout: '', stderr: '' }), ghPath: 'gh' })).toThrow(/Submit needs evidence/);
    expect(() => submitCardPullRequest({ root: dir, cardId: 'FND-998', agent: 'agent-a1', title: 'Test', evidence: 'green', ghRunner: () => ({ status: 1, stdout: '', stderr: 'not logged in' }), ghPath: 'gh' })).toThrow(/Could not check for an existing PR/);
  });

  test('commit-card commit on the card branch is visible in the PR body evidence flow', () => {
    const { dir } = tempRepoWithOrigin();
    startCardBranch('FND-998', 'agent-a1', { root: dir });
    writeFileSync(path.join(dir, 'src', 'card.ts'), 'export const value = 4;\n', 'utf8');
    git(dir, ['add', 'src/card.ts']);
    git(dir, ['commit', '-m', 'feat(FND-998): change value']);
    const gh = fakeGh((args) => {
      if (args[0] === 'pr' && args[1] === 'list') return { status: 0, stdout: '[]', stderr: '' };
      return { status: 0, stdout: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/9', stderr: '' };
    });
    const result = submitCardPullRequest({ root: dir, cardId: 'FND-998', agent: 'agent-a1', title: 'Test card flow', evidence: 'focused tests pass', ghRunner: gh.runner, ghPath: 'gh' });
    expect(result.prUrl).toBe('https://github.com/CrimsonOnGit/Tycoon3D/pull/9');
    const prCreate = gh.calls.find((call) => call[0] === 'pr' && call[1] === 'create')!;
    const bodyIndex = prCreate.indexOf('--body');
    expect(prCreate[bodyIndex + 1]).toContain('focused tests pass');
    expect(readFileSync(path.join(dir, 'docs', 'backlog', 'FND-998.md'), 'utf8')).toContain('id: FND-998');
  });
});
