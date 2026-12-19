import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  BOARD_STATE_PATH,
  MISSIONS_PATH,
  cardCommitPaths,
  commitCard,
  formatCommitMessage,
  normalizeRepoPath,
  parseCard,
  parseCommitCardArgs,
  toPathspec,
  validateAgent,
  validateCommitType,
} from '../../packages/board/commit-card';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const CARD = [
  '---',
  'id: FND-999',
  'title: Test card commit',
  'stage: 1',
  'lane: foundation',
  'size: S',
  'planned: false',
  'deps: []',
  'write_paths:',
  '  - src/a.ts',
  '  - tests/a.test.ts',
  'acceptance:',
  '  - test only',
  '---',
  '',
  '# FND-999 — Test card commit',
  '',
].join('\n');

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function tempRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-commit-card-'));
  temps.push(dir);
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  mkdirSync(path.join(dir, 'docs', 'backlog'), { recursive: true });
  mkdirSync(path.join(dir, 'docs', 'agents'), { recursive: true });
  mkdirSync(path.join(dir, '.agents', 'board'), { recursive: true });
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  writeFileSync(path.join(dir, 'docs', 'backlog', 'FND-999.md'), CARD, 'utf8');
  writeFileSync(path.join(dir, 'docs', 'agents', 'missions.md'), '# Missions\n', 'utf8');
  writeFileSync(path.join(dir, '.agents', 'board', 'state.json'), '{"version":2}\n', 'utf8');
  writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 1;\n', 'utf8');
  writeFileSync(path.join(dir, 'src', 'other.ts'), 'export const other = 1;\n', 'utf8');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-m', 'chore: initial']);
  return dir;
}

function quiet<T>(fn: () => T): { value: T; text: string } {
  const lines: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  try {
    return { value: fn(), text: lines.join('\n') };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

describe('commit-card helper parsing', () => {
  test('parses card id, title and write paths from front matter (LF and CRLF)', () => {
    const card = parseCard(CARD.replace(/\n/g, '\r\n'));
    expect(card.id).toBe('FND-999');
    expect(card.title).toBe('Test card commit');
    expect(card.writePaths).toEqual(['src/a.ts', 'tests/a.test.ts']);
  });

  test('card commit paths contain only card write paths, never shared board state or missions', () => {
    const card = parseCard(CARD.replace('  - tests/a.test.ts', '  - .agents/board/state.json'));
    expect(cardCommitPaths(card)).toEqual(['src/a.ts', '.agents/board/state.json']);
    expect(cardCommitPaths(parseCard(CARD))).not.toContain(BOARD_STATE_PATH);
    expect(cardCommitPaths(parseCard(CARD))).not.toContain(MISSIONS_PATH);
    expect(cardCommitPaths(parseCard(CARD))).toEqual(['src/a.ts', 'tests/a.test.ts']);
  });

  test('rejects unsafe or absolute write paths', () => {
    expect(normalizeRepoPath('./src/a.ts')).toBe('src/a.ts');
    expect(normalizeRepoPath('src\\sim\\a.ts')).toBe('src/sim/a.ts');
    expect(() => normalizeRepoPath('../outside.ts')).toThrow(/inside the repository/);
    expect(() => normalizeRepoPath('/etc/passwd')).toThrow(/relative/);
    expect(() => normalizeRepoPath('C:/Windows/x.ts')).toThrow(/relative/);
    expect(() => normalizeRepoPath('.git/config')).toThrow(/\.git/);
  });

  test('formats conventional card commits with card and agent trailers', () => {
    const message = formatCommitMessage('CRG-011', 'Add industry stock and production simulation', 'feat', 'agent-a1');
    expect(message.subject).toBe('feat(CRG-011): Add industry stock and production simulation');
    expect(message.body).toBe('Card: CRG-011\nAgent: agent-a1');
    expect(() => formatCommitMessage('bad', 'Title', 'feat', 'agent-a1')).toThrow(/Invalid card ID/);
    expect(() => formatCommitMessage('CRG-011', 'Title', 'nope' as never, 'agent-a1')).toThrow(/Invalid commit type/);
  });

  test('validates commit types and CLI arguments', () => {
    expect(validateCommitType(undefined)).toBe('feat');
    expect(validateCommitType('fix')).toBe('fix');
    expect(() => validateCommitType('feature')).toThrow(/Invalid commit type/);
    expect(parseCommitCardArgs(['--help'])).toEqual({ help: true });
    expect(parseCommitCardArgs(['CRG-011', '--agent', 'agent-b2', '--type', 'fix', '--no-push'])).toEqual({
      help: false,
      options: { cardId: 'CRG-011', agent: 'agent-b2', type: 'fix', push: false },
    });
    expect(() => parseCommitCardArgs(['CRG-011'])).toThrow(/Missing --agent/);
    expect(() => parseCommitCardArgs(['CRG-011', '--agent', 'agent-b2', '--bogus'])).toThrow(/Unknown option/);
    expect(() => parseCommitCardArgs(['CRG-011', '--agent', 'Bad Name'])).toThrow(/Invalid agent name/);
  });

  test('accepts current roster names only and rejects legacy and old lead names', () => {
    expect(validateAgent('taskmaster-a1')).toBe('taskmaster-a1');
    expect(validateAgent('agent-b5')).toBe('agent-b5');
    expect(() => validateAgent('taskmaster-1')).toThrow(/legacy history-only/);
    expect(() => validateAgent('worker-1')).toThrow(/legacy history-only/);
    expect(() => validateAgent('worker-industry')).toThrow(/legacy history-only/);
    expect(() => validateAgent('lead-2')).toThrow(/old lead name/);
    expect(() => validateAgent('taskmaster-9')).toThrow(/Unknown agent name/);
    expect(() => parseCommitCardArgs(['CRG-011', '--agent', 'worker-1'])).toThrow(/legacy history-only/);
    expect(() => parseCommitCardArgs(['CRG-011', '--agent', 'lead-2'])).toThrow(/old lead name/);
  });

  test('turns glob write paths into git pathspecs', () => {
    expect(toPathspec('src/a.ts')).toBe('src/a.ts');
    expect(toPathspec('src/render/*.ts')).toBe(':(glob)src/render/*.ts');
  });
});

describe('commit-card helper in a git repository', () => {
  test('refuses to commit a card on main', () => {
    const dir = tempRepo();
    writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 2;\n', 'utf8');
    expect(() => quiet(() => commitCard(dir, { cardId: 'FND-999', agent: 'agent-a1', push: false }))).toThrow(/Start a card branch first/);
    // No card commit was created; only the initial commit exists.
    expect(git(dir, ['rev-list', '--count', 'HEAD'])).toBe('1');
  });

  test('commits only card write paths on a card branch, leaves shared state and other work alone', () => {
    const dir = tempRepo();
    git(dir, ['switch', '-c', 'card/FND-999-agent-a1']);
    writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 2;\n', 'utf8');
    writeFileSync(path.join(dir, 'src', 'other.ts'), 'export const other = 2;\n', 'utf8');
    mkdirSync(path.join(dir, 'tests'), { recursive: true });
    writeFileSync(path.join(dir, 'tests', 'a.test.ts'), '// test\n', 'utf8');
    writeFileSync(path.join(dir, '.agents', 'board', 'state.json'), '{"version":2,"updatedAt":"now"}\n', 'utf8');
    writeFileSync(path.join(dir, 'docs', 'agents', 'missions.md'), '# Missions\n\nUpdated.\n', 'utf8');

    const first = quiet(() => commitCard(dir, { cardId: 'FND-999', agent: 'agent-a1', push: false }));
    expect(first.value).toBe(0);
    expect(first.text).toContain('Committed');
    expect(git(dir, ['log', '-1', '--pretty=%s'])).toBe('feat(FND-999): Test card commit');
    expect(git(dir, ['log', '-1', '--pretty=%B'])).toContain('Agent: agent-a1');
    const committedFiles = git(dir, ['show', '--name-only', '--pretty=format:', 'HEAD']).split('\n').filter(Boolean).sort();
    expect(committedFiles).toEqual(['src/a.ts', 'tests/a.test.ts']);
    // Shared board state, missions and unrelated work stay out of the card commit.
    const dirty = git(dir, ['status', '--porcelain']);
    expect(dirty).toContain('M src/other.ts');
    expect(dirty).toContain('.agents/board/state.json');
    expect(dirty).toContain('docs/agents/missions.md');

    const second = quiet(() => commitCard(dir, { cardId: 'FND-999', agent: 'agent-a1', push: false }));
    expect(second.value).toBe(0);
    expect(second.text).toContain('Nothing to commit for FND-999.');
    expect(git(dir, ['rev-list', '--count', 'HEAD'])).toBe('2');

    writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 3;\n', 'utf8');
    const third = quiet(() => commitCard(dir, { cardId: 'FND-999', agent: 'agent-a1', type: 'fix', push: false }));
    expect(third.value).toBe(0);
    expect(git(dir, ['log', '-1', '--pretty=%s'])).toBe('fix(FND-999): Test card commit');
    expect(readFileSync(path.join(dir, 'src', 'a.ts'), 'utf8')).toContain('a = 3');
  }, 30_000);

  test('never stages unrelated files when no card write path exists yet', () => {
    const dir = tempRepo();
    const missingCard = CARD.replace('  - src/a.ts\n  - tests/a.test.ts', '  - src/missing.ts');
    writeFileSync(path.join(dir, 'docs', 'backlog', 'FND-999.md'), missingCard, 'utf8');
    git(dir, ['add', 'docs/backlog/FND-999.md']);
    git(dir, ['commit', '-m', 'test: card lists missing file only']);
    git(dir, ['switch', '-c', 'card/FND-999-agent-a1']);
    writeFileSync(path.join(dir, 'src', 'other.ts'), 'export const other = 2;\n', 'utf8');
    writeFileSync(path.join(dir, 'unrelated.txt'), 'do not stage me\n', 'utf8');

    const result = quiet(() => commitCard(dir, { cardId: 'FND-999', agent: 'agent-a1', push: false }));
    expect(result.value).toBe(0);
    expect(result.text).toContain('Nothing to commit for FND-999');
    expect(git(dir, ['rev-list', '--count', 'HEAD'])).toBe('2');
    expect(git(dir, ['diff', '--cached', '--name-only'])).toBe('');
    expect(git(dir, ['status', '--porcelain'])).toContain('?? unrelated.txt');
    expect(git(dir, ['status', '--porcelain'])).toContain('M src/other.ts');
  }, 30_000);

  test('pushes a card branch to origin and reports a missing origin', () => {
    const remote = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-commit-remote-'));
    temps.push(remote);
    git(remote, ['init', '--bare', '-b', 'main']);
    const dir = tempRepo();
    git(dir, ['switch', '-c', 'card/FND-999-agent-b1']);
    writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 3;\n', 'utf8');
    const noRemote = quiet(() => commitCard(dir, { cardId: 'FND-999', agent: 'agent-b1' }));
    expect(noRemote.value).toBe(0);
    expect(noRemote.text).toContain("No 'origin' remote configured");
    git(dir, ['remote', 'add', 'origin', remote]);
    git(dir, ['push', '-u', 'origin', 'main']);

    writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 4;\n', 'utf8');
    const pushed = quiet(() => commitCard(dir, { cardId: 'FND-999', agent: 'agent-b1' }));
    expect(pushed.value).toBe(0);
    expect(pushed.text).toContain('Pushed to origin/card/FND-999-agent-b1.');
    expect(git(remote, ['log', '-1', '--pretty=%s', 'card/FND-999-agent-b1'])).toBe('feat(FND-999): Test card commit');
  }, 30_000);
});
