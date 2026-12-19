#!/usr/bin/env bun
// Card branch + pull request helper.
//
// Usage:
//   bun run card:start <CARD-ID> --agent <name> [--base main]
//   bun run card:submit <CARD-ID> --agent <name> --note "<evidence>" [--title <text>] [--no-board]
//
// One card = one branch = one PR. Agents commit and push only their card
// branch. A taskmaster reviews and merges the PR on GitHub.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRosterAgent } from './roster';
import { BOARD_ROOT } from './root';
import { forwardCliToBroker } from './client';
import { defaultRunner, runGh, type CommandRunner, type RunnerResult } from './gh';

export const CARD_ID_PATTERN = /^[A-Z]{2,4}-\d{3}$/;
export const AGENT_PATTERN = /^[a-z][a-z0-9-]{1,30}$/;

export interface CardFlowOptions {
  root?: string;
  runner?: CommandRunner;
  ghRunner?: CommandRunner;
  ghPath?: string | null;
  remote?: string;
}

export function validateCardId(value: string): string {
  const id = value.trim();
  if (!CARD_ID_PATTERN.test(id)) throw new Error(`Invalid card ID "${value}". Use a card ID like FND-006.`);
  return id;
}

export function validateAgentName(value: string): string {
  const agent = value.trim();
  if (!AGENT_PATTERN.test(agent)) throw new Error(`Invalid agent name "${value}".`);
  if (!isRosterAgent(agent)) throw new Error(`Unknown or old agent name "${value}". Use a current slot such as agent-a1 or taskmaster-a1.`);
  return agent;
}

/** Branch name for one card and one agent: card/FND-006-agent-a1 */
export function cardBranchName(cardId: string, agent: string): string {
  return `card/${validateCardId(cardId)}-${validateAgentName(agent)}`;
}

function git(root: string, args: string[], opts: CardFlowOptions = {}): RunnerResult {
  return (opts.runner ?? defaultRunner)('git', args, { cwd: root });
}

function gitOk(root: string, args: string[], opts: CardFlowOptions = {}): string {
  const result = git(root, args, opts);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `git ${args[0]} failed.`);
  }
  return result.stdout.trim();
}

function ensureRepo(root: string, opts: CardFlowOptions): void {
  const inside = git(root, ['rev-parse', '--is-inside-work-tree'], opts);
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') throw new Error('This folder is not a Git repository.');
}

function branchExists(root: string, branch: string, opts: CardFlowOptions, remoteRef = false): boolean {
  const ref = remoteRef ? `refs/remotes/origin/${branch}` : `refs/heads/${branch}`;
  return git(root, ['rev-parse', '--verify', '--quiet', ref], opts).status === 0;
}

function currentBranch(root: string, opts: CardFlowOptions): string {
  const branch = gitOk(root, ['rev-parse', '--abbrev-ref', 'HEAD'], opts);
  if (!branch || branch === 'HEAD') throw new Error('Detached HEAD. Switch to your card branch first.');
  return branch;
}

/**
 * Create or switch to the card branch. Local only (no fetch, no API call):
 * the branch starts at the local base branch (main by default). If the branch
 * already exists, switch to it so re-entry is safe.
 */
export function startCardBranch(cardId: string, agent: string, options: CardFlowOptions & { base?: string; fetch?: boolean } = {}): {
  branch: string;
  created: boolean;
  base: string;
} {
  const id = validateCardId(cardId);
  const cleanAgent = validateAgentName(agent);
  const branch = cardBranchName(id, cleanAgent);
  const root = options.root ?? BOARD_ROOT;
  const base = (options.base ?? 'main').trim() || 'main';
  ensureRepo(root, options);
  if (branchExists(root, branch, options)) {
    gitOk(root, ['switch', branch], options);
    return { branch, created: false, base };
  }
  let startPoint = base;
  if (options.fetch) {
    gitOk(root, ['fetch', 'origin', base], options);
    // After a successful fetch, start from the fresh remote base so a stale
    // local main never seeds a new card branch.
    if (branchExists(root, base, options, true)) startPoint = `origin/${base}`;
    else if (!branchExists(root, base, options)) {
      if (base === 'main') startPoint = 'HEAD';
      else throw new Error(`Base branch ${base} does not exist.`);
    }
  } else if (!branchExists(root, base, options)) {
    if (branchExists(root, base, options, true)) startPoint = `origin/${base}`;
    else if (base === 'main') {
      // Empty or unusual repo: start from current HEAD.
      startPoint = 'HEAD';
    } else {
      throw new Error(`Base branch ${base} does not exist.`);
    }
  }
  // If the current dirty tree belongs to another card branch, git switch -c carries it along.
  // That is fine: the agent sees its own changes and commit-card commits only card write paths.
  const created = git(root, ['switch', '-c', branch, startPoint], options);
  if (created.status !== 0) {
    throw new Error(created.stderr.trim() || created.stdout.trim() || `Could not create branch ${branch}.`);
  }
  return { branch, created: true, base };
}

function gitDir(root: string, opts: CardFlowOptions): string {
  const raw = gitOk(root, ['rev-parse', '--git-dir'], opts);
  return path.isAbsolute(raw) ? raw : path.join(root, raw);
}

function prCachePath(root: string, cardId: string, opts: CardFlowOptions): string {
  return path.join(gitDir(root, opts), `tycoon-pr-${cardId}.json`);
}

interface PrCache {
  branch: string;
  url: string;
  number?: number;
}

function readPrCache(root: string, cardId: string, branch: string, opts: CardFlowOptions): string | null {
  const file = prCachePath(root, cardId, opts);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<PrCache>;
    if (parsed.branch === branch && typeof parsed.url === 'string' && /^https:\/\/github\.com\/.+\/pull\/\d+$/.test(parsed.url)) {
      return parsed.url;
    }
  } catch {
    // Ignore a broken cache; ask gh once below.
  }
  return null;
}

function writePrCache(root: string, cardId: string, cache: PrCache, opts: CardFlowOptions): void {
  try {
    writeFileSync(prCachePath(root, cardId, opts), JSON.stringify(cache, null, 2));
  } catch {
    // Cache is an optimization only.
  }
}

export function buildPrBody(options: {
  cardId: string;
  title: string;
  agent: string;
  evidence: string;
  branch: string;
}): string {
  return [
    `Card: ${options.cardId} — ${options.title}`,
    `Agent: ${options.agent}`,
    `Branch: ${options.branch}`,
    '',
    '## Evidence',
    '',
    options.evidence.trim(),
    '',
    '## Review',
    '',
    '- Board mirror: local broker state is the operational source of truth; the card Issue mirrors it.',
    '- Taskmaster: review the diff, confirm evidence, squash/merge, then close the card Issue if it is still open.',
    '',
    '<!-- tycoon-card -->',
  ].join('\n');
}

export interface SubmitPrOptions extends CardFlowOptions {
  cardId: string;
  agent: string;
  title: string;
  evidence: string;
  base?: string;
  noPush?: boolean;
}

export interface SubmitPrResult {
  branch: string;
  prUrl: string;
  prCreated: boolean;
  pushed: boolean;
}

/**
 * Push the current card branch (idempotent) and return its open PR URL.
 * Uses a local cache first, then one `gh pr list`, then one `gh pr create`.
 * No polling.
 */
export function submitCardPullRequest(options: SubmitPrOptions): SubmitPrResult {
  const id = validateCardId(options.cardId);
  const agent = validateAgentName(options.agent);
  const branch = cardBranchName(id, agent);
  const root = options.root ?? BOARD_ROOT;
  const base = (options.base ?? 'main').trim() || 'main';
  const evidence = options.evidence.trim();
  if (!evidence) throw new Error('Submit needs evidence: use --note "<checks run and results>".');
  if (!options.title.trim()) throw new Error('Card title is empty.');
  ensureRepo(root, options);
  const current = currentBranch(root, options);
  if (current !== branch) {
    throw new Error(`Current branch is ${current}, not ${branch}. Start the card branch first: bun run card:start ${id} --agent ${agent}`);
  }
  if (!branchExists(root, branch, options)) throw new Error(`Card branch ${branch} does not exist.`);

  // Guard against an empty card branch: at least one commit must differ from the base.
  if (branchExists(root, base, options)) {
    const ahead = git(root, ['rev-list', '--count', `${base}..HEAD`], options);
    if (ahead.status === 0 && Number.parseInt(ahead.stdout.trim(), 10) === 0) {
      throw new Error(`Branch ${branch} has no commits ahead of ${base}. Commit card work first: bun run commit-card ${id} --agent ${agent}`);
    }
  }

  let pushed = false;
  const push = git(root, ['push', '-u', 'origin', `HEAD:refs/heads/${branch}`], options);
  if (push.status !== 0) {
    const text = `${push.stderr}\n${push.stdout}`;
    if (/up-to-date|Everything up-to-date/i.test(text)) {
      pushed = true;
    } else {
      throw new Error(`Push failed for ${branch}. The commit stays local.\n${text.trim()}`);
    }
  } else {
    pushed = true;
  }

  const ghOpts = { cwd: root, runner: options.ghRunner, ghPath: options.ghPath };
  const cached = readPrCache(root, id, branch, options);
  if (cached) {
    // One cheap check keeps the cache honest: a reopened card whose first PR
    // was merged/closed must not reuse the dead PR forever.
    const view = runGh(['pr', 'view', cached, '--json', 'state,url'], ghOpts);
    if (view.status === 0) {
      try {
        const info = JSON.parse(view.stdout || '{}') as { state?: string; url?: string };
        if (info.state === 'OPEN') {
          return { branch, prUrl: typeof info.url === 'string' && /\/pull\/\d+$/.test(info.url) ? info.url : cached, prCreated: false, pushed };
        }
      } catch {
        // Unreadable answer: fall through to the open-PR lookup below.
      }
    }
  }

  const listed = runGh(['pr', 'list', '--head', branch, '--state', 'open', '--json', 'url,number'], ghOpts);
  if (listed.status === 0) {
    try {
      const rows = JSON.parse(listed.stdout || '[]') as Array<{ url?: string; number?: number }>;
      const found = rows.find((row) => typeof row.url === 'string' && /\/pull\/\d+$/.test(row.url));
      if (found?.url) {
        writePrCache(root, id, { branch, url: found.url, number: found.number }, options);
        return { branch, prUrl: found.url, prCreated: false, pushed };
      }
    } catch {
      // Treat unreadable output as no PR and try create below.
    }
  } else {
    throw new Error(`Could not check for an existing PR with gh:\n${(listed.stderr || listed.stdout).trim()}`);
  }

  const body = buildPrBody({ cardId: id, title: options.title, agent, evidence, branch });
  const created = runGh(
    ['pr', 'create', '--base', base, '--head', branch, '--title', `${id}: ${options.title.trim()}`, '--body', body],
    ghOpts,
  );
  if (created.status !== 0) {
    const text = `${created.stderr}\n${created.stdout}`;
    // Another process may have created the PR in the meantime; check the URL text once.
    const match = /https:\/\/github\.com\/[^\s]+\/pull\/\d+/.exec(text);
    if (match) {
      writePrCache(root, id, { branch, url: match[0] }, options);
      return { branch, prUrl: match[0], prCreated: false, pushed };
    }
    throw new Error(`Could not create PR with gh:\n${text.trim()}`);
  }
  const urlMatch = /https:\/\/github\.com\/[^\s]+\/pull\/\d+/.exec(created.stdout);
  const prUrl = urlMatch ? urlMatch[0] : '';
  if (!prUrl) throw new Error(`gh pr create succeeded but printed no PR URL: ${created.stdout.trim()}`);
  writePrCache(root, id, { branch, url: prUrl }, options);
  return { branch, prUrl, prCreated: true, pushed };
}

export function parseCardFlowArgs(argv: string[]): {
  help: boolean;
  command?: 'start' | 'submit';
  cardId?: string;
  agent?: string;
  note?: string;
  title?: string;
  base?: string;
  fetch?: boolean;
  noBoard?: boolean;
} {
  let command: 'start' | 'submit' | undefined;
  let cardId = '';
  let agent = '';
  let note = '';
  let title = '';
  let base = '';
  let fetch = false;
  let noBoard = false;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === 'start' && !command) {
      command = 'start';
      continue;
    }
    if (arg === 'submit' && !command) {
      command = 'submit';
      continue;
    }
    if (arg === '--fetch') {
      fetch = true;
      continue;
    }
    if (arg === '--no-board') {
      noBoard = true;
      continue;
    }
    if (['--agent', '--note', '--title', '--base'].includes(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${arg}.`);
      i++;
      if (arg === '--agent') agent = value;
      else if (arg === '--note') note = value;
      else if (arg === '--title') title = value;
      else base = value;
      continue;
    }
    if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    if (!cardId) {
      cardId = arg;
      continue;
    }
    throw new Error(`Unexpected argument: ${arg}`);
  }
  if (help) return { help };
  if (!command) throw new Error('Usage: bun run card:start <CARD-ID> --agent <name> | bun run card:submit <CARD-ID> --agent <name> --note "<evidence>"');
  if (!cardId) throw new Error('Missing card ID.');
  if (!agent) throw new Error('Missing --agent <name>.');
  return {
    help: false,
    command,
    cardId: validateCardId(cardId),
    agent: validateAgentName(agent),
    note,
    title,
    base: base || 'main',
    fetch,
    noBoard,
  };
}

export function cardTitleFromBacklog(root: string, cardId: string): string {
  const file = path.join(root, 'docs', 'backlog', `${cardId}.md`);
  if (!existsSync(file)) throw new Error(`Card file not found: docs/backlog/${cardId}.md`);
  const text = readFileSync(file, 'utf8');
  const match = /^title:\s*(.+)$/m.exec(text);
  if (!match) throw new Error(`Card ${cardId} has no title.`);
  return match[1].trim().replace(/^["']|["']$/g, '');
}

const CARD_FLOW_HELP = `Card branch and PR helper

Usage:
  bun run card:start <CARD-ID> --agent <name> [--base main] [--fetch]
  bun run card:submit <CARD-ID> --agent <name> --note "<evidence>" [--title <text>] [--base main] [--no-board]

card:start creates or switches to card/<CARD-ID>-<agent> (local only).
card:submit pushes the branch, reuses or creates one PR via gh, then submits the
card on the board with the PR URL (unless --no-board).

Typical flow:
  bun run board claim FND-006 --agent agent-a1
  bun run card:start FND-006 --agent agent-a1
  ... edit only the card write paths ...
  bun run commit-card FND-006 --agent agent-a1
  bun run card:submit FND-006 --agent agent-a1 --note "check:fast + focused tests pass"
`;

export async function main(argv: string[] = process.argv.slice(2), options: CardFlowOptions = {}): Promise<number> {
  try {
    const parsed = parseCardFlowArgs(argv);
    if (parsed.help) {
      console.log(CARD_FLOW_HELP);
      return 0;
    }
    const root = options.root ?? BOARD_ROOT;
    if (parsed.command === 'start') {
      const result = startCardBranch(parsed.cardId!, parsed.agent!, { ...options, base: parsed.base, fetch: parsed.fetch });
      console.log(`${result.created ? 'Created' : 'Switched to'} ${result.branch} (base ${result.base}).`);
      return 0;
    }
    const title = parsed.title?.trim() || cardTitleFromBacklog(root, parsed.cardId!);
    const result = submitCardPullRequest({
      ...options,
      cardId: parsed.cardId!,
      agent: parsed.agent!,
      title,
      evidence: parsed.note ?? '',
      base: parsed.base,
    });
    console.log(`${result.prCreated ? 'Created PR' : 'Existing PR'}: ${result.prUrl}`);
    if (parsed.noBoard) return 0;
    const submitArgs = ['submit', parsed.cardId!, '--agent', parsed.agent!, '--note', parsed.note ?? '', '--pr', result.prUrl];
    const forwarded = await forwardCliToBroker(root, submitArgs);
    if (forwarded) {
      if (forwarded.stdout) process.stdout.write(forwarded.stdout);
      if (forwarded.stderr) process.stderr.write(forwarded.stderr);
      return forwarded.code;
    }
    const { run } = await import('./board');
    return run(root, submitArgs, { agent: parsed.agent });
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  process.exit(await main());
}
