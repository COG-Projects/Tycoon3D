#!/usr/bin/env bun
// Card commit helper (docs/GIT_WORKFLOW.md).
// Usage: bun run commit-card <CARD-ID> --agent <name> [--type <type>] [--no-push]
//
// Commits only the card's write paths on the card's own branch, then pushes
// that branch to origin. Board state, missions and other files never ride
// along in a card commit. Agents do not push main; taskmasters merge card PRs.

import { closeSync, existsSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isKnownAgent, isLeadAgent, isRosterAgent } from './roster';
import { BOARD_ROOT } from './root';

export const COMMIT_TYPES = ['feat', 'fix', 'test', 'docs', 'chore', 'refactor', 'perf', 'build', 'ci', 'revert'] as const;
export type CommitType = (typeof COMMIT_TYPES)[number];

export const BOARD_STATE_PATH = '.agents/board/state.json';
export const MISSIONS_PATH = 'docs/agents/missions.md';

// Board state and missions are shared, broker-owned files and stay out of card commits.
const LOCK_STALE_MS = 120_000;
const LOCK_WAIT_MS = 60_000;
const CARD_ID_PATTERN = /^[A-Z]{2,4}-\d{3}$/;
const AGENT_PATTERN = /^[a-z][a-z0-9-]{1,30}$/;

const ROOT = BOARD_ROOT;

export interface CardDefinition {
  id: string;
  title: string;
  writePaths: string[];
}

export interface CommitCardOptions {
  cardId: string;
  agent: string;
  type?: CommitType;
  push?: boolean;
}

export function validateCardId(value: string): string {
  const id = value.trim();
  if (!CARD_ID_PATTERN.test(id)) throw new Error(`Invalid card ID "${value}". Use a card ID like CRG-011.`);
  return id;
}

export function validateAgent(value: string): string {
  const agent = value.trim();
  if (!AGENT_PATTERN.test(agent)) throw new Error(`Invalid agent name "${value}".`);
  if (!isKnownAgent(agent)) throw new Error(`Unknown agent name "${value}". Use a current slot name such as agent-a1 or taskmaster-a1.`);
  if (isLeadAgent(agent)) throw new Error(`${agent} is an old lead name. Use your current account slot name such as agent-a1.`);
  if (!isRosterAgent(agent)) throw new Error(`${agent} is a legacy history-only name. Use a current account slot name such as agent-a1 or taskmaster-a1.`);
  return agent;
}

export function validateCommitType(value: string | undefined): CommitType {
  const type = (value ?? 'feat').trim();
  if (!(COMMIT_TYPES as readonly string[]).includes(type)) {
    throw new Error(`Invalid commit type "${type}". Use one of: ${COMMIT_TYPES.join(', ')}.`);
  }
  return type as CommitType;
}

/** Normalize a repo-relative path from card front matter and reject escapes. */
export function normalizeRepoPath(raw: string): string {
  let value = raw.trim().replace(/\\/g, '/');
  while (value.startsWith('./')) value = value.slice(2);
  if (!value) throw new Error('Write path is empty.');
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) throw new Error(`Write path must be relative: ${raw}`);
  const segments = value.split('/');
  if (segments.some((part) => part === '..')) throw new Error(`Write path must stay inside the repository: ${raw}`);
  if (segments[0] === '.git') throw new Error(`Write path cannot touch .git: ${raw}`);
  if (value.endsWith('/')) value = value.slice(0, -1);
  return value;
}

/** Parse the front matter of a card file (id, title, write_paths). */
export function parseCard(markdown: string): CardDefinition {
  const text = markdown.replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  if (lines[0]?.trim() !== '---') throw new Error('Card file must start with front matter.');
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (end === -1) throw new Error('Card front matter is not closed.');

  let id = '';
  let title = '';
  const writePaths: string[] = [];
  let inWritePaths = false;

  for (let i = 1; i < end; i += 1) {
    const line = lines[i];
    const topLevel = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (topLevel) {
      const key = topLevel[1];
      const value = topLevel[2].trim();
      inWritePaths = key === 'write_paths';
      if (key === 'id') id = stripQuotes(value);
      if (key === 'title') title = stripQuotes(value);
      continue;
    }
    if (inWritePaths) {
      const item = /^\s+-\s+(.*)$/.exec(line);
      if (item) {
        const value = stripQuotes(item[1].trim());
        if (value) writePaths.push(normalizeRepoPath(value));
        continue;
      }
      if (line.trim() === '') continue;
      inWritePaths = false;
    }
  }

  if (!id) throw new Error('Card front matter has no id.');
  if (!title) throw new Error(`Card ${id} has no title.`);
  if (writePaths.length === 0) throw new Error(`Card ${id} has no write paths.`);
  return { id, title, writePaths };
}

function stripQuotes(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
}

/** Files the helper commits for a card: only the card's write paths, in stable order. */
export function cardCommitPaths(card: CardDefinition): string[] {
  const paths: string[] = [];
  for (const item of card.writePaths) {
    if (!paths.includes(item)) paths.push(item);
  }
  return paths;
}

/** Git pathspec for a card write path; globs use pathspec magic so the shell does not expand them. */
export function toPathspec(repoPath: string): string {
  return /[*?[]/.test(repoPath) ? `:(glob)${repoPath}` : repoPath;
}

export function formatCommitMessage(
  cardId: string,
  title: string,
  type: CommitType,
  agent: string,
  extraBody?: string,
): { subject: string; body: string } {
  const id = validateCardId(cardId);
  const cleanTitle = title.trim();
  if (!cleanTitle) throw new Error('Commit title is empty.');
  const cleanAgent = validateAgent(agent);
  const cleanType = validateCommitType(type);
  const subject = `${cleanType}(${id}): ${cleanTitle}`;
  const bodyLines = [`Card: ${id}`, `Agent: ${cleanAgent}`];
  if (extraBody?.trim()) bodyLines.push('', extraBody.trim());
  return { subject, body: bodyLines.join('\n') };
}

export function parseCommitCardArgs(argv: string[]): { help: boolean; options?: CommitCardOptions } {
  let cardId = '';
  let agent = '';
  let type = 'feat';
  let push = true;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--no-push') {
      push = false;
      continue;
    }
    if (arg === '--agent' || arg === '--type') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${arg}.`);
      i += 1;
      if (arg === '--agent') agent = value;
      else type = value;
      continue;
    }
    if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    if (!cardId) {
      cardId = arg;
      continue;
    }
    throw new Error(`Unexpected argument: ${arg}`);
  }
  if (!cardId) throw new Error('Missing card ID. Usage: bun run commit-card <CARD-ID> --agent <name> [--type <type>] [--no-push]');
  if (!agent) throw new Error('Missing --agent <name>.');
  return {
    help: false,
    options: {
      cardId: validateCardId(cardId),
      agent: validateAgent(agent),
      type: validateCommitType(type),
      push,
    },
  };
}

interface GitResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runGit(root: string, args: string[]): GitResult {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.error) throw new Error(`Could not run git: ${result.error.message}`);
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function gitOk(root: string, args: string[]): string {
  const result = runGit(root, args);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `git ${args[0]} failed.`);
  }
  return result.stdout.trim();
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function acquireLock(lockPath: string): number {
  const start = Date.now();
  while (true) {
    try {
      const fd = openSync(lockPath, 'wx');
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      return fd;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock vanished between checks. Retry.
      }
      if (Date.now() - start > LOCK_WAIT_MS) {
        throw new Error('Another card commit is running. Try again in a moment.');
      }
      sleepSync(100);
    }
  }
}

function releaseLock(lockPath: string, fd: number): void {
  try {
    closeSync(fd);
  } catch {
    // Ignore close errors.
  }
  try {
    unlinkSync(lockPath);
  } catch {
    // Ignore missing lock.
  }
}

function currentBranch(root: string): string {
  const branch = gitOk(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!branch || branch === 'HEAD') throw new Error('Detached HEAD. Check out main before committing.');
  return branch;
}

function hasRemote(root: string, name = 'origin'): boolean {
  return runGit(root, ['remote', 'get-url', name]).status === 0;
}

function remoteBranchExists(root: string, branch: string): boolean {
  return runGit(root, ['rev-parse', '--verify', `--quiet`, `refs/remotes/origin/${branch}`]).status === 0;
}

function isBehind(root: string, branch: string): boolean {
  const result = runGit(root, ['rev-list', '--count', `HEAD..origin/${branch}`]);
  return result.status === 0 && Number.parseInt(result.stdout.trim(), 10) > 0;
}

function rebaseOntoRemote(root: string, branch: string): void {
  const result = runGit(root, ['rebase', '--autostash', `origin/${branch}`]);
  if (result.status !== 0) {
    runGit(root, ['rebase', '--abort']);
    throw new Error(
      `Could not rebase onto origin/${branch}. The commit is saved locally; resolve the conflict by hand.\n${(result.stderr || result.stdout).trim()}`,
    );
  }
}

function syncAndPush(root: string, branch: string): void {
  gitOk(root, ['fetch', 'origin']);
  if (remoteBranchExists(root, branch) && isBehind(root, branch)) {
    rebaseOntoRemote(root, branch);
  }
  let pushed = runGit(root, ['push', '-u', 'origin', `HEAD:refs/heads/${branch}`]);
  if (pushed.status === 0) {
    console.log(`Pushed to origin/${branch}.`);
    return;
  }
  gitOk(root, ['fetch', 'origin']);
  if (remoteBranchExists(root, branch) && isBehind(root, branch)) {
    rebaseOntoRemote(root, branch);
  }
  pushed = runGit(root, ['push', '-u', 'origin', `HEAD:refs/heads/${branch}`]);
  if (pushed.status === 0) {
    console.log(`Pushed to origin/${branch}.`);
    return;
  }
  throw new Error(`Push failed. The commit is saved locally.\n${(pushed.stderr || pushed.stdout).trim()}`);
}

export function commitCard(root: string, options: CommitCardOptions): number {
  const cardId = validateCardId(options.cardId);
  const agent = validateAgent(options.agent);
  const type = validateCommitType(options.type);
  const push = options.push !== false;

  const inside = runGit(root, ['rev-parse', '--is-inside-work-tree']);
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') {
    throw new Error('This folder is not a Git repository.');
  }

  const cardFile = path.join(root, 'docs', 'backlog', `${cardId}.md`);
  if (!existsSync(cardFile)) throw new Error(`Card file not found: docs/backlog/${cardId}.md`);
  const card = parseCard(readFileSync(cardFile, 'utf8'));
  if (card.id !== cardId) throw new Error(`Card file docs/backlog/${cardId}.md has id ${card.id}.`);

  const paths = cardCommitPaths(card);
  // Keep only pathspecs that match a tracked or untracked (non-ignored) file. Card
  // write paths can list optional files that were never created.
  const pathspecs = paths
    .map(toPathspec)
    .filter((spec) => runGit(root, ['ls-files', '--cached', '--others', '--exclude-standard', '--', spec]).stdout.trim() !== '');
  if (pathspecs.length === 0) {
    // Never run git add/status without a pathspec: that would stage unrelated files.
    console.log(`Nothing to commit for ${cardId}: no card write path matches a tracked or untracked file.`);
    return 0;
  }
  const message = formatCommitMessage(cardId, card.title, type, agent);
  const gitDirRaw = gitOk(root, ['rev-parse', '--git-dir']);
  const lockPath = path.join(path.isAbsolute(gitDirRaw) ? gitDirRaw : path.join(root, gitDirRaw), 'tycoon-commit.lock');
  const branch = currentBranch(root);
  if (branch === 'main' || branch === 'master') {
    throw new Error(`Refusing to commit a card on ${branch}. Start a card branch first: bun run card:start ${cardId} --agent ${agent}`);
  }

  const fd = acquireLock(lockPath);
  try {
    const dirty = runGit(root, ['status', '--porcelain', '--', ...pathspecs]);
    if (dirty.status !== 0) throw new Error(dirty.stderr.trim() || 'git status failed.');
    if (!dirty.stdout.trim()) {
      console.log(`Nothing to commit for ${cardId}.`);
      return 0;
    }

    const added = runGit(root, ['add', '-A', '--', ...pathspecs]);
    if (added.status !== 0) throw new Error(added.stderr.trim() || 'git add failed.');

    const committed = runGit(root, ['commit', '--only', '-m', message.subject, '-m', message.body, '--', ...pathspecs]);
    if (committed.status !== 0) throw new Error(committed.stderr.trim() || committed.stdout.trim() || 'git commit failed.');
    const hash = gitOk(root, ['rev-parse', '--short', 'HEAD']);
    console.log(`Committed ${hash}: ${message.subject}`);

    if (!push) return 0;
    if (!hasRemote(root, 'origin')) {
      console.log("No 'origin' remote configured; the commit stays local.");
      return 0;
    }
    syncAndPush(root, branch);
    return 0;
  } finally {
    releaseLock(lockPath, fd);
  }
}

function printHelp(): void {
  console.log(`Usage: bun run commit-card <CARD-ID> --agent <name> [--type <type>] [--no-push]

Commits only the card's write paths on the current card branch, then pushes
that branch to origin. Shared board state never rides along. See docs/GIT_WORKFLOW.md.

Options:
  --agent <name>   Current roster name (agent-a1..agent-a5, taskmaster-a1/a2, ...)
  --type <type>    Commit type: ${COMMIT_TYPES.join(', ')} (default: feat)
  --no-push        Commit locally without pushing
  --help           Show this help`);
}

export async function main(argv: string[] = process.argv.slice(2), root = ROOT): Promise<number> {
  try {
    const parsed = parseCommitCardArgs(argv);
    if (parsed.help) {
      printHelp();
      return 0;
    }
    return commitCard(root, parsed.options!);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  process.exit(await main());
}
