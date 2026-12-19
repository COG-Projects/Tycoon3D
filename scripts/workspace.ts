#!/usr/bin/env bun
// Chat workspace helper: one git worktree per chat slot, plus broker client config.
//
// Usage:
//   bun run workspace add <agent> [--dir <path>]   create .worktrees/<agent> on chat/<agent>
//   bun run workspace list                         list git worktrees
//   bun run workspace remove <agent>               remove a clean worktree
//   bun run workspace link [--from <main-checkout>] copy client.json into the current checkout
//
// Worktrees live under .worktrees/ (ignored). They share the canonical repo's
// node_modules by walking up the folder tree. Each chat still creates one card
// branch per claimed card with `bun run card:start <ID> --agent <name>`.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BOARD_ROOT } from '../packages/board/root';
import { isRosterAgent, ACCOUNT_GROUPS } from '../packages/board/roster';
import { clientConfigPath } from '../packages/board/client';

interface WorkspaceOptions {
  root?: string;
  quiet?: boolean;
}

function runGit(cwd: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 30_000 });
  if (result.error) return { status: 127, stdout: '', stderr: result.error.message };
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function gitOk(cwd: string, args: string[]): string {
  const result = runGit(cwd, args);
  if (result.status !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `git ${args[0]} failed.`);
  return result.stdout.trim();
}

export function validateWorkspaceAgent(value: string): string {
  const agent = value.trim();
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(agent)) throw new Error(`Invalid agent name "${value}".`);
  if (!isRosterAgent(agent)) throw new Error(`Unknown or old agent name "${value}". Use a current slot such as agent-a1 or taskmaster-a1.`);
  return agent;
}

function worktreePath(root: string, agent: string, customDir?: string): string {
  return customDir ? path.resolve(customDir) : path.join(root, '.worktrees', agent);
}

function copyClientConfig(root: string, targetRoot: string): boolean {
  const source = clientConfigPath(root);
  const target = clientConfigPath(targetRoot);
  if (!existsSync(source)) return false;
  if (path.resolve(source) === path.resolve(target)) return false;
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(source, target);
  return true;
}

function ensureIgnored(root: string, entry: string): void {
  const file = path.join(root, '.gitignore');
  if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8');
  if (text.split(/\r?\n/).includes(entry)) return;
  writeFileSync(file, `${text.replace(/\s*$/, '')}\n${entry}\n`, 'utf8');
}

export function addWorkspace(agentInput: string, options: WorkspaceOptions & { dir?: string } = {}): { agent: string; dir: string; branch: string; created: boolean; clientCopied: boolean } {
  const root = options.root ?? BOARD_ROOT;
  const agent = validateWorkspaceAgent(agentInput);
  const dir = worktreePath(root, agent, options.dir);
  const branch = `chat/${agent}`;
  ensureIgnored(root, '.worktrees/');
  mkdirSync(path.dirname(dir), { recursive: true });
  const existing = runGit(root, ['worktree', 'list', '--porcelain']);
  if (existing.status === 0 && existing.stdout.split(/\r?\n/).some((line) => line === `worktree ${dir.replace(/\\/g, '/')}` || line === `worktree ${dir}`)) {
    const clientCopied = copyClientConfig(root, dir);
    return { agent, dir, branch, created: false, clientCopied };
  }
  const branchExists = runGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0;
  const mainExists = runGit(root, ['rev-parse', '--verify', '--quiet', 'refs/heads/main']).status === 0;
  const base = mainExists ? 'main' : 'HEAD';
  const args = branchExists ? ['worktree', 'add', dir, branch] : ['worktree', 'add', '-b', branch, dir, base];
  const added = runGit(root, args);
  if (added.status !== 0) throw new Error(added.stderr.trim() || added.stdout.trim() || 'git worktree add failed.');
  const clientCopied = copyClientConfig(root, dir);
  return { agent, dir, branch, created: true, clientCopied };
}

export function removeWorkspace(agentInput: string, options: WorkspaceOptions & { dir?: string } = {}): { agent: string; dir: string; removed: boolean } {
  const root = options.root ?? BOARD_ROOT;
  const agent = validateWorkspaceAgent(agentInput);
  const dir = worktreePath(root, agent, options.dir);
  if (!existsSync(dir)) return { agent, dir, removed: false };
  const removed = runGit(root, ['worktree', 'remove', dir]);
  if (removed.status !== 0) {
    throw new Error(`${removed.stderr.trim() || removed.stdout.trim() || 'git worktree remove failed'} (commit or discard work in ${dir}, or remove it by hand).`);
  }
  return { agent, dir, removed: true };
}

export function linkClientConfig(options: WorkspaceOptions & { from?: string; target?: string } = {}): { copied: boolean; source: string; target: string } {
  const sourceRoot = path.resolve(options.from ?? BOARD_ROOT);
  const targetRoot = path.resolve(options.target ?? process.cwd());
  const source = clientConfigPath(sourceRoot);
  const target = clientConfigPath(targetRoot);
  if (!existsSync(source)) throw new Error(`No client.json at ${source}. Start the board server first: bun run board:server`);
  if (path.resolve(source) === path.resolve(target)) return { copied: false, source, target };
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(source, target);
  return { copied: true, source, target };
}

const WORKSPACE_HELP = `Chat workspace helper (one worktree per slot)

Usage:
  bun run workspace add <agent> [--dir <path>]   create .worktrees/<agent> on branch chat/<agent>
  bun run workspace list                         list worktrees
  bun run workspace remove <agent> [--dir <path>] remove a clean worktree
  bun run workspace link [--from <main>] [--target <dir>] copy .agents/board/client.json

Slots:
${ACCOUNT_GROUPS.map((group) => `  ${group.label}: ${group.agents.map((a) => a.id).join(', ')}`).join('\n')}

After adding a worktree, open a chat there. In the chat:
  bun run board open --agent <agent>
  bun run board claim <CARD-ID> --agent <agent>
  bun run card:start <CARD-ID> --agent <agent>
  ... work, commit-card, card:submit ...
  bun run board close --agent <agent>`;

export function main(argv: string[] = process.argv.slice(2), options: WorkspaceOptions = {}): number {
  try {
    const [command, ...rest] = argv;
    if (!command || command === 'help' || command === '--help' || command === '-h') {
      console.log(WORKSPACE_HELP);
      return 0;
    }
    const positional: string[] = [];
    let dir: string | undefined;
    let from: string | undefined;
    let target: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === '--dir' || arg === '--from' || arg === '--target') {
        const value = rest[i + 1];
        if (!value) throw new Error(`Missing value for ${arg}.`);
        if (arg === '--dir') dir = value; else if (arg === '--from') from = value; else target = value;
        i++;
      } else if (arg.startsWith('--')) {
        throw new Error(`Unknown option: ${arg}`);
      } else {
        positional.push(arg);
      }
    }
    if (command === 'add') {
      if (!positional[0]) throw new Error('Usage: bun run workspace add <agent> [--dir <path>]');
      const result = addWorkspace(positional[0], { ...options, dir });
      console.log(`${result.created ? 'Created' : 'Existing'} worktree: ${result.dir} (branch ${result.branch})`);
      if (result.clientCopied) console.log('Copied .agents/board/client.json for broker forwarding.');
      else console.log('No broker client.json yet. Start bun run board:server in the main checkout, then run `bun run workspace link --from <main-checkout>` here.');
      return 0;
    }
    if (command === 'remove') {
      if (!positional[0]) throw new Error('Usage: bun run workspace remove <agent> [--dir <path>]');
      const result = removeWorkspace(positional[0], { ...options, dir });
      console.log(result.removed ? `Removed worktree: ${result.dir}` : `Worktree not found: ${result.dir}`);
      return 0;
    }
    if (command === 'list') {
      console.log(gitOk(options.root ?? BOARD_ROOT, ['worktree', 'list']));
      return 0;
    }
    if (command === 'link') {
      const result = linkClientConfig({ ...options, from, target });
      console.log(result.copied ? `Copied ${result.source} -> ${result.target}` : `Client config already at ${result.target}`);
      return 0;
    }
    throw new Error(`Unknown workspace command: ${command}. Run \`bun run workspace help\`.`);
  } catch (error) {
    if (!options.quiet) console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) process.exit(main());
