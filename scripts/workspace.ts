#!/usr/bin/env bun
// Chat workspace helper: one git worktree per chat slot, plus broker client config.
//
// Usage:
//   bun run workspace add <agent> [--dir <path>]   create .worktrees/<agent> on chat/<agent>
//   bun run workspace add-account <a|b>            create worktrees for all slots of an account
//   bun run workspace join <url#token> [--account <a|b>] link this checkout to a LAN broker
//   bun run workspace list                         list git worktrees
//   bun run workspace remove <agent>               remove a clean worktree
//   bun run workspace link [--from <main-checkout>] copy client.json into the current checkout
//
// Worktrees live under .worktrees/ (ignored). They share the canonical repo's
// node_modules by walking up the folder tree. Each chat still creates one card
// branch per claimed card with `bun run card:start <ID> --agent <name>`.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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

export interface JoinCode {
  url: string;
  token: string;
}

/** Parse the PC 1 join code: http://<PC-1-IP>:5181#<token>. */
export function parseJoinCode(input: string): JoinCode {
  const raw = input.trim().replace(/^["']|["']$/g, '').trim();
  const hash = raw.indexOf('#');
  if (hash <= 0 || hash === raw.length - 1) {
    throw new Error('Join code must look like http://<PC-1-IP>:5181#<token>. Copy it from the PC 1 broker output or .agents/board/join.json.');
  }
  const url = raw.slice(0, hash).trim().replace(/\/+$/, '');
  const token = raw.slice(hash + 1).trim();
  if (!/^https?:\/\/[^/\s]+$/.test(url)) throw new Error(`Invalid broker URL in join code: "${url}".`);
  if (!/^[A-Za-z0-9_-]{16,}$/.test(token)) throw new Error('Join code token is missing or too short. Copy the full join code again.');
  return { url, token };
}

function accountSlots(accountInput: string): { account: string; slots: string[] } {
  const account = accountInput.trim().toLowerCase();
  const group = ACCOUNT_GROUPS.find((item) => item.account === account);
  if (!group) {
    throw new Error(`Unknown account "${accountInput}". Use one of: ${ACCOUNT_GROUPS.map((item) => item.account).join(', ')}.`);
  }
  return { account: group.account, slots: group.agents.map((agent) => agent.id) };
}

export interface AccountWorkspaceResult {
  agent: string;
  dir: string;
  branch: string;
  created: boolean;
  clientCopied: boolean;
}

/** Create worktrees for every slot of one account (7 on the default roster). */
export function addAccountWorkspaces(
  accountInput: string,
  options: WorkspaceOptions = {},
): { account: string; results: AccountWorkspaceResult[] } {
  const root = options.root ?? BOARD_ROOT;
  const { account, slots } = accountSlots(accountInput);
  const results = slots.map((agent) => addWorkspace(agent, { root, quiet: true }));
  return { account, results };
}

export interface JoinDetails {
  code: string;
  url: string;
  pageUrl?: string;
}

/** Read the current LAN join code written by the PC 1 broker (.agents/board/join.json). */
export function readJoinCode(root: string = BOARD_ROOT): JoinDetails {
  const file = path.join(path.resolve(root), '.agents', 'board', 'join.json');
  if (!existsSync(file)) {
    throw new Error('No LAN join file found (.agents/board/join.json). Start the PC 1 broker with start-cluster.cmd or `bun run board:server --lan`, then try again.');
  }
  let parsed: Partial<{ code: string; url: string; pageUrl: string; token: string }>;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<{ code: string; url: string; pageUrl: string; token: string }>;
  } catch {
    throw new Error(`Join file ${file} is not valid JSON. Restart the broker with start-cluster.cmd or \`bun run board:server --lan\`.`);
  }
  const code = typeof parsed.code === 'string' && parsed.code.trim()
    ? parsed.code.trim()
    : typeof parsed.url === 'string' && typeof parsed.token === 'string' && parsed.url && parsed.token
      ? `${parsed.url}#${parsed.token}`
      : '';
  if (!code) throw new Error(`Join file ${file} is incomplete. Restart the broker with start-cluster.cmd or \`bun run board:server --lan\`.`);
  return {
    code,
    url: typeof parsed.url === 'string' ? parsed.url : code.split('#')[0],
    pageUrl: typeof parsed.pageUrl === 'string' ? parsed.pageUrl : undefined,
  };
}

export interface JoinClusterResult {
  url: string;
  pageUrl?: string;
  clientFile: string;
  account?: string;
  worktrees: AccountWorkspaceResult[];
}

/** Link a checkout to a LAN broker (second PC) and optionally create all worktrees for one account. */
export async function joinCluster(
  codeInput: string,
  options: WorkspaceOptions & { account?: string; target?: string } = {},
): Promise<JoinClusterResult> {
  const { url, token } = parseJoinCode(codeInput);
  const account = options.account ? accountSlots(options.account).account : undefined;
  const targetRoot = path.resolve(options.target ?? process.cwd());
  let health: { ok?: boolean; pageUrl?: string; root?: string; commandUrl?: string };
  try {
    const response = await fetch(`${url}/health`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(6000),
    });
    if (response.status === 401) {
      throw new Error('The broker refused the join token. Copy the join code again from PC 1 (it is in .agents/board/join.json on PC 1).');
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    health = (await response.json()) as { ok?: boolean; pageUrl?: string; root?: string; commandUrl?: string };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/refused the join token/.test(message)) throw error;
    throw new Error(
      `Could not reach the PC 1 broker at ${url} (${message}). Check that both PCs are on the same network, that PC 1 started the broker with --lan, and that Windows Firewall allows Bun on PC 1.`,
    );
  }
  if (health.ok !== true) throw new Error(`Unexpected /health reply from ${url}.`);
  const clientFile = clientConfigPath(targetRoot);
  mkdirSync(path.dirname(clientFile), { recursive: true });
  const config: Record<string, unknown> = { url, token, startedAt: new Date().toISOString() };
  if (typeof health.pageUrl === 'string') config.pageUrl = health.pageUrl;
  if (typeof health.commandUrl === 'string') {
    const port = Number(new URL(health.commandUrl).port);
    if (Number.isInteger(port) && port > 0) config.port = port;
  }
  if (typeof health.root === 'string') config.root = health.root;
  const tmp = `${clientFile}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  renameSync(tmp, clientFile);
  const worktrees: AccountWorkspaceResult[] = account
    ? addAccountWorkspaces(account, { root: targetRoot, quiet: true }).results
    : [];
  return { url, pageUrl: typeof health.pageUrl === 'string' ? health.pageUrl : undefined, clientFile, account, worktrees };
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
  bun run workspace add-account <a|b>            create worktrees for all 7 slots of an account
  bun run workspace join <url#token> [--account <a|b>] [--target <dir>]
                                                 link this checkout to another PC's LAN broker and
                                                 optionally create all worktrees for one account
  bun run workspace code [--target <dir>]        show the LAN join code from .agents/board/join.json
  bun run workspace list                         list worktrees
  bun run workspace remove <agent> [--dir <path>] remove a clean worktree
  bun run workspace link [--from <main>] [--target <dir>] copy .agents/board/client.json

Second PC: start the broker with --lan (or start-cluster.cmd) on PC 1, copy the
join code (http://<PC-1-IP>:5181#<token>), then on PC 2 run:
  bun run workspace join "<join code>" --account b
Then keep the PC 2 CPU meter running on PC 2:
  bun run board cpu-watch --account b

Slots:
${ACCOUNT_GROUPS.map((group) => `  ${group.label}: ${group.agents.map((a) => a.id).join(', ')}`).join('\n')}

After adding a worktree, open a chat there. In the chat:
  bun run board open --agent <agent>
  bun run board claim <CARD-ID> --agent <agent>
  bun run card:start <CARD-ID> --agent <agent> --fetch
  ... work, commit-card, card:submit ...
  bun run board close --agent <agent>`;

export async function main(argv: string[] = process.argv.slice(2), options: WorkspaceOptions = {}): Promise<number> {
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
    let account: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === '--dir' || arg === '--from' || arg === '--target' || arg === '--account') {
        const value = rest[i + 1];
        if (!value) throw new Error(`Missing value for ${arg}.`);
        if (arg === '--dir') dir = value; else if (arg === '--from') from = value; else if (arg === '--account') account = value; else target = value;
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
    if (command === 'add-account') {
      if (!positional[0]) throw new Error('Usage: bun run workspace add-account <a|b>');
      const result = addAccountWorkspaces(positional[0], options);
      for (const item of result.results) {
        console.log(`${item.created ? 'Created' : 'Existing'} worktree: ${item.dir} (branch ${item.branch})`);
      }
      if (result.results.some((item) => item.clientCopied)) {
        console.log('Copied .agents/board/client.json into the worktrees for broker forwarding.');
      } else {
        console.log('No broker client.json yet. Start the broker on PC 1, then run `bun run workspace join "<join code>" --account <a|b>` here.');
      }
      return 0;
    }
    if (command === 'code') {
      const details = readJoinCode(target ?? options.root ?? process.cwd());
      console.log(`Join code:     ${details.code}`);
      console.log(`PC 2 setup:    bun run workspace join "${details.code}" --account b`);
      console.log('PC 2 CPU meter: on PC 2 keep running: bun run board cpu-watch --account b');
      if (details.pageUrl) console.log(`LAN live page: ${details.pageUrl}`);
      return 0;
    }
    if (command === 'join') {
      if (!positional[0]) throw new Error('Usage: bun run workspace join "http://<PC-1-IP>:5181#<token>" [--account <a|b>]');
      const result = await joinCluster(positional[0], { ...options, account, target });
      console.log(`Linked broker: ${result.url}${result.pageUrl ? ` (live page ${result.pageUrl})` : ''}`);
      console.log(`Wrote ${result.clientFile} (ignored; never commit it).`);
      if (result.account) {
        for (const item of result.worktrees) {
          console.log(`${item.created ? 'Created' : 'Existing'} worktree: ${item.dir} (branch ${item.branch})`);
        }
        console.log(`Account ${result.account.toUpperCase()} is ready: ${result.worktrees.length} worktrees. Open chats in those folders.`);
        console.log(`CPU meter: keep this running on PC 2 in another window: bun run board cpu-watch --account ${result.account}`);
      } else {
        console.log('Next: create worktrees with `bun run workspace add <slot>` or `bun run workspace add-account b`.');
      }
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
if (isCli) {
  const code = await main();
  process.exit(code);
}
