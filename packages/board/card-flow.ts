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
import { agentRole, isRosterAgent } from './roster';
import { BOARD_ROOT } from './root';
import { forwardCliToBroker, readClientConfig } from './client';
import { pathCovers } from './cards';
import { parseCard } from './commit-card';
import { REQUIRED_CHECKS } from './policy';
import { HEAD_SHA_PATTERN } from './types';
import { defaultRunner, runGh, type CommandRunner, type RunnerResult } from './gh';

export const CARD_ID_PATTERN = /^[A-Z]{2,4}-\d{3}$/;
export const AGENT_PATTERN = /^[a-z][a-z0-9-]{1,30}$/;

export interface CardFlowOptions {
  root?: string;
  runner?: CommandRunner;
  ghRunner?: CommandRunner;
  ghPath?: string | null;
  remote?: string;
  /** Main checkout to fast-forward after a land; defaults to the broker root or root. */
  canonicalRoot?: string;
  /** Test hook: run one board CLI argv and return its exit status. */
  boardCli?: (argv: string[]) => RunnerResult | Promise<RunnerResult>;
  /** Test hook: CommandRunner form for board CLI calls. */
  boardRunner?: CommandRunner;
  /** Test hook: stable clock for mergedAt fallbacks. */
  now?: () => number;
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
  if (options.fetch) gitOk(root, ['fetch', 'origin', base], options);
  const localBase = branchExists(root, base, options);
  const remoteBase = branchExists(root, base, options, true);
  const checkRef = options.fetch && remoteBase ? `origin/${base}` : localBase ? base : remoteBase ? `origin/${base}` : base === 'main' ? 'HEAD' : null;
  if (!checkRef) throw new Error(`Base branch ${base} does not exist.`);
  const onBase = git(root, ['cat-file', '-e', `${checkRef}:docs/backlog/${id}.md`], options);
  if (onBase.status !== 0) {
    throw new Error(`Card ${id} is missing from ${checkRef} (docs/backlog/${id}.md). Add the card file to the base branch before starting work.`);
  }
  if (branchExists(root, branch, options)) {
    gitOk(root, ['switch', branch], options);
    return { branch, created: false, base };
  }
  let startPoint = base;
  if (options.fetch && remoteBase) startPoint = `origin/${base}`;
  else if (!localBase) {
    if (remoteBase) startPoint = `origin/${base}`;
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
  headSha: string;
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
  const headSha = gitOk(root, ['rev-parse', 'HEAD'], options).toLowerCase();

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
          return { branch, prUrl: typeof info.url === 'string' && /\/pull\/\d+$/.test(info.url) ? info.url : cached, prCreated: false, pushed, headSha };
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
        return { branch, prUrl: found.url, prCreated: false, pushed, headSha };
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
      return { branch, prUrl: match[0], prCreated: false, pushed, headSha };
    }
    throw new Error(`Could not create PR with gh:\n${text.trim()}`);
  }
  const urlMatch = /https:\/\/github\.com\/[^\s]+\/pull\/\d+/.exec(created.stdout);
  const prUrl = urlMatch ? urlMatch[0] : '';
  if (!prUrl) throw new Error(`gh pr create succeeded but printed no PR URL: ${created.stdout.trim()}`);
  writePrCache(root, id, { branch, url: prUrl }, options);
  return { branch, prUrl, prCreated: true, pushed, headSha };
}

interface LandTaskState {
  status?: string;
  prUrl?: string;
  headSha?: string;
  headBranch?: string;
  submittedAt?: string;
  submittedBy?: string;
  mergeCommit?: string;
  mergedAt?: string;
  legacyAccepted?: boolean;
}

interface PrView {
  state?: string;
  url?: string;
  headRefOid?: string;
  headRefName?: string;
  baseRefName?: string;
  mergeable?: string;
  reviewDecision?: string;
  statusCheckRollup?: Array<Record<string, unknown>> | null;
  mergeCommit?: { oid?: string } | string | null;
  mergedAt?: string | null;
}

function normalizePrUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function resolveCanonicalRoot(root: string, options: CardFlowOptions): string {
  if (options.canonicalRoot) return path.resolve(options.canonicalRoot);
  const config = readClientConfig(root);
  if (config?.root && typeof config.root === 'string') return path.resolve(config.root);
  return root;
}

function readLandTask(root: string, canonicalRoot: string, cardId: string): { task: LandTaskState | null; stateRoot: string } {
  const candidates = canonicalRoot === root ? [root] : [canonicalRoot, root];
  for (const dir of candidates) {
    const file = path.join(dir, '.agents', 'board', 'state.json');
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { tasks?: Record<string, LandTaskState> };
      return { task: parsed?.tasks?.[cardId] ?? null, stateRoot: dir };
    } catch {
      throw new Error(`Board state in ${dir} is not valid JSON; fix it before card:land.`);
    }
  }
  throw new Error(`Board state not found in ${candidates.map((dir) => path.join(dir, '.agents', 'board', 'state.json')).join(' or ')}.`);
}

async function runBoardCommand(root: string, stateRoot: string, argv: string[], options: CardFlowOptions): Promise<RunnerResult> {
  if (options.boardCli) return await options.boardCli(argv);
  if (options.boardRunner) return await options.boardRunner('board', argv, { cwd: stateRoot });
  const forwarded = await forwardCliToBroker(root, argv);
  if (forwarded) return { status: forwarded.code, stdout: forwarded.stdout, stderr: forwarded.stderr };
  const { run } = await import('./board');
  try {
    const code = run(stateRoot, argv);
    return { status: code, stdout: '', stderr: '' };
  } catch (error) {
    return { status: 1, stdout: '', stderr: `Error: ${error instanceof Error ? error.message : String(error)}\n` };
  }
}

function viewPullRequest(root: string, prUrl: string, options: CardFlowOptions): PrView {
  const view = runGh(
    ['pr', 'view', prUrl, '--json', 'state,url,headRefOid,headRefName,baseRefName,mergeable,reviewDecision,statusCheckRollup,mergeCommit,mergedAt'],
    { cwd: root, runner: options.ghRunner, ghPath: options.ghPath },
  );
  if (view.status !== 0) {
    throw new Error(`Could not read PR ${prUrl}: ${(view.stderr || view.stdout || 'gh pr view failed').trim()}`);
  }
  try {
    return JSON.parse(view.stdout || '{}') as PrView;
  } catch {
    throw new Error(`gh pr view returned invalid JSON for ${prUrl}.`);
  }
}

function mergeCommitOf(pr: PrView): string | null {
  const raw = pr.mergeCommit;
  const oid = typeof raw === 'string' ? raw : raw && typeof raw === 'object' ? raw.oid : null;
  return typeof oid === 'string' && HEAD_SHA_PATTERN.test(oid) ? oid.toLowerCase() : null;
}

function requiredCheckResults(rollup: PrView['statusCheckRollup'], headSha: string): { ok: boolean; passed: string[]; failures: string[] } {
  const entries = Array.isArray(rollup) ? rollup : [];
  const passed: string[] = [];
  const failures: string[] = [];
  for (const name of REQUIRED_CHECKS) {
    const matches = entries.filter((entry) => entry && (entry.name === name || entry.context === name));
    if (matches.length === 0) {
      failures.push(`${name} (missing)`);
      continue;
    }
    const stamp = (entry: Record<string, unknown>): number => {
      for (const key of ['completedAt', 'startedAt']) {
        const ms = typeof entry[key] === 'string' ? Date.parse(entry[key] as string) : NaN;
        if (Number.isFinite(ms)) return ms;
      }
      return 0;
    };
    const latest = matches.reduce((best, entry) => (stamp(entry) >= stamp(best) ? entry : best), matches[0]);
    const conclusion = typeof latest.conclusion === 'string' ? latest.conclusion.toUpperCase() : '';
    const state = typeof latest.state === 'string' ? latest.state.toUpperCase() : '';
    const status = typeof latest.status === 'string' ? latest.status.toUpperCase() : '';
    if (conclusion === 'SUCCESS' || state === 'SUCCESS') {
      passed.push(`${name}=SUCCESS`);
    } else {
      failures.push(`${name} (${conclusion || state || status || 'not successful'})`);
    }
  }
  return { ok: failures.length === 0, passed, failures };
}

function loadWritePathsFromBase(root: string, cardId: string, base: string, options: CardFlowOptions): string[] {
  const show = git(root, ['show', `origin/${base}:docs/backlog/${cardId}.md`], options);
  if (show.status !== 0) {
    throw new Error(`Card ${cardId} is missing from origin/${base} (docs/backlog/${cardId}.md). Merge the card file to ${base} first.`);
  }
  let definition;
  try {
    definition = parseCard(show.stdout);
  } catch (error) {
    throw new Error(`Could not parse card ${cardId} from origin/${base}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (definition.id !== cardId) throw new Error(`Card file docs/backlog/${cardId}.md on origin/${base} has id ${definition.id}.`);
  return definition.writePaths;
}

function changedFilesForHead(root: string, cardId: string, headSha: string, headBranch: string, prUrl: string, base: string, options: CardFlowOptions): string[] {
  const diffArgs = ['diff', '--name-only', '--no-renames', `origin/${base}...${headSha}`];
  let diff = git(root, diffArgs, options);
  if (diff.status !== 0) {
    git(root, ['fetch', 'origin', headBranch], options);
    diff = git(root, diffArgs, options);
  }
  if (diff.status !== 0) {
    const match = /\/pull\/(\d+)/.exec(prUrl);
    if (match) {
      git(root, ['fetch', 'origin', `pull/${match[1]}/head`], options);
      diff = git(root, diffArgs, options);
    }
  }
  if (diff.status !== 0) {
    throw new Error(`Could not re-check scope for ${cardId} against origin/${base}: ${(diff.stderr || diff.stdout || 'git diff failed').trim()}`);
  }
  const files = diff.stdout
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (files.length === 0) throw new Error(`PR diff for ${cardId} against origin/${base} is empty; a PR must change at least one file.`);
  return files;
}

function confirmMergeOnBase(root: string, mergeCommit: string, base: string, options: CardFlowOptions): void {
  gitOk(root, ['fetch', 'origin', base], options);
  const ancestor = git(root, ['merge-base', '--is-ancestor', mergeCommit, `origin/${base}`], options);
  if (ancestor.status !== 0) {
    throw new Error(`Merge commit ${mergeCommit.slice(0, 7)} is not on origin/${base}. Fetch origin/${base} and verify the merge before retrying.`);
  }
}

function assertCanonicalReady(canonicalRoot: string, base: string, options: CardFlowOptions): void {
  ensureRepo(canonicalRoot, options);
  const status = git(canonicalRoot, ['status', '--porcelain'], options);
  if (status.status !== 0) throw new Error(`Could not check canonical checkout ${canonicalRoot}: ${(status.stderr || status.stdout).trim()}`);
  if (status.stdout.trim() !== '') {
    throw new Error(`Canonical checkout ${canonicalRoot} has uncommitted changes. Commit, stash or remove them before card:land.`);
  }
  const branch = gitOk(canonicalRoot, ['rev-parse', '--abbrev-ref', 'HEAD'], options);
  if (branch !== base) throw new Error(`Canonical checkout ${canonicalRoot} is on ${branch}, not ${base}. Switch it to ${base} before card:land.`);
}

function fastForwardCanonical(canonicalRoot: string, base: string, options: CardFlowOptions): void {
  assertCanonicalReady(canonicalRoot, base, options);
  gitOk(canonicalRoot, ['fetch', 'origin', base], options);
  gitOk(canonicalRoot, ['merge', '--ff-only', `origin/${base}`], options);
}

export interface LandCardOptions extends CardFlowOptions {
  cardId: string;
  agent: string;
  note: string;
  dryRun?: boolean;
  base?: string;
}

export interface LandCardResult {
  cardId: string;
  prUrl: string;
  headSha: string;
  headBranch: string;
  base: string;
  mergeCommit: string | null;
  mergedAt: string | null;
  dryRun: boolean;
  merged: boolean;
  resumed: boolean;
  alreadyAccepted: boolean;
  checks: string[];
}

/**
 * Land one submitted card: verify every merge guard, squash-merge the PR,
 * confirm the merge commit on origin/<base>, fast-forward the clean canonical
 * checkout, then let the broker accept the card with merge proof. Safe to
 * re-run after a merge or after a failed broker accept.
 */
export async function landCard(options: LandCardOptions): Promise<LandCardResult> {
  const id = validateCardId(options.cardId);
  const agent = validateAgentName(options.agent);
  if (agentRole(agent) !== 'taskmaster') throw new Error(`card:land needs a taskmaster --agent (got ${agent}).`);
  const note = (options.note ?? '').trim();
  if (!note) throw new Error('card:land needs review evidence: use --note "<checks run and review summary>".');
  const root = options.root ?? BOARD_ROOT;
  const base = (options.base ?? 'main').trim() || 'main';
  if (!/^[A-Za-z0-9._/-]+$/.test(base) || base.startsWith('-')) throw new Error(`Invalid base branch ${base}.`);
  const canonicalRoot = resolveCanonicalRoot(root, options);
  const { task, stateRoot } = readLandTask(root, canonicalRoot, id);
  if (!task) throw new Error(`State has no entry for ${id}.`);
  if (task.status === 'accepted') {
    return {
      cardId: id,
      prUrl: task.prUrl ?? '',
      headSha: task.headSha ?? '',
      headBranch: task.headBranch ?? '',
      base,
      mergeCommit: task.mergeCommit ?? null,
      mergedAt: task.mergedAt ?? null,
      dryRun: false,
      merged: false,
      resumed: false,
      alreadyAccepted: true,
      checks: [],
    };
  }
  if (task.status !== 'in_review') throw new Error(`Task ${id} is ${task.status}, not in_review. card:land only lands submitted work.`);
  if (!task.prUrl || !task.headSha || !task.headBranch) {
    throw new Error(`Task ${id} is missing v4 submit fields (prUrl, headSha, headBranch). Run bun run board verify.`);
  }
  if (!/^https:\/\/github\.com\/.+\/pull\/\d+$/.test(task.prUrl)) throw new Error(`Task ${id} has an invalid prUrl: ${task.prUrl}`);
  if (!HEAD_SHA_PATTERN.test(task.headSha)) throw new Error(`Task ${id} has an invalid headSha: ${task.headSha}`);
  const pr = viewPullRequest(root, task.prUrl, options);
  const state = String(pr.state ?? '').toUpperCase();
  if (state !== 'OPEN' && state !== 'MERGED') throw new Error(`PR ${task.prUrl} is ${state || 'unknown'}, not open or merged.`);
  if (pr.url && normalizePrUrl(pr.url) !== normalizePrUrl(task.prUrl)) {
    throw new Error(`PR mismatch: state points at ${task.prUrl}, but gh returned ${pr.url}.`);
  }
  if (!pr.baseRefName || pr.baseRefName !== base) throw new Error(`PR base is ${pr.baseRefName ?? 'unknown'}, expected ${base}.`);
  if (!pr.headRefOid || String(pr.headRefOid).toLowerCase() !== task.headSha.toLowerCase()) {
    throw new Error(`PR head ${String(pr.headRefOid ?? 'unknown').slice(0, 7)} does not match submitted head ${task.headSha.slice(0, 7)}.`);
  }
  if (pr.headRefName && task.headBranch && pr.headRefName !== task.headBranch) {
    throw new Error(`PR head branch ${pr.headRefName} does not match submitted branch ${task.headBranch}.`);
  }
  const resumed = state === 'MERGED';
  let checkDetail: string[] = [];
  if (state === 'OPEN') {
    if (String(pr.mergeable ?? '').toUpperCase() !== 'MERGEABLE') throw new Error(`PR ${task.prUrl} is not mergeable (${pr.mergeable ?? 'UNKNOWN'}).`);
    if (String(pr.reviewDecision ?? '').toUpperCase() === 'CHANGES_REQUESTED') {
      throw new Error(`PR ${task.prUrl} has CHANGES_REQUESTED. Request changes instead of landing.`);
    }
    const checks = requiredCheckResults(pr.statusCheckRollup, task.headSha);
    if (!checks.ok) throw new Error(`Required checks are not successful on head ${task.headSha.slice(0, 7)}: ${checks.failures.join(', ')}`);
    checkDetail = checks.passed;
  }
  gitOk(root, ['fetch', 'origin', base], options);
  const writePaths = loadWritePathsFromBase(root, id, base, options);
  const files = changedFilesForHead(root, id, task.headSha, task.headBranch, task.prUrl, base, options);
  const uncovered = files.filter((file) => !writePaths.some((pattern) => pathCovers(pattern, file)));
  if (uncovered.length > 0) {
    throw new Error(`Out-of-scope file(s) for card ${id}: ${uncovered.join(', ')}. Card write_paths on origin/${base}: ${writePaths.join(', ')}.`);
  }
  if (options.dryRun) {
    return {
      cardId: id,
      prUrl: task.prUrl,
      headSha: task.headSha,
      headBranch: task.headBranch,
      base,
      mergeCommit: null,
      mergedAt: null,
      dryRun: true,
      merged: false,
      resumed,
      alreadyAccepted: false,
      checks: checkDetail,
    };
  }
  if (!options.dryRun) assertCanonicalReady(canonicalRoot, base, options);
  let mergeCommit: string | null = null;
  let mergedAt: string | null = null;
  let mergedNow = false;
  if (state === 'OPEN') {
    const merged = runGh(['pr', 'merge', task.prUrl, '--squash'], { cwd: root, runner: options.ghRunner, ghPath: options.ghPath });
    if (merged.status !== 0) {
      let after: PrView | null = null;
      try {
        after = viewPullRequest(root, task.prUrl, options);
      } catch {
        after = null;
      }
      if (!after || String(after.state ?? '').toUpperCase() !== 'MERGED') {
        throw new Error(`Could not squash-merge PR ${task.prUrl}: ${(merged.stderr || merged.stdout || 'gh pr merge failed').trim()}`);
      }
    } else {
      mergedNow = true;
    }
    const finalPr = viewPullRequest(root, task.prUrl, options);
    if (String(finalPr.state ?? '').toUpperCase() !== 'MERGED') {
      throw new Error(`PR ${task.prUrl} did not report state MERGED after squash merge.`);
    }
    mergeCommit = mergeCommitOf(finalPr);
    mergedAt = typeof finalPr.mergedAt === 'string' && Number.isFinite(Date.parse(finalPr.mergedAt)) ? finalPr.mergedAt : null;
  } else {
    mergeCommit = mergeCommitOf(pr);
    mergedAt = typeof pr.mergedAt === 'string' && Number.isFinite(Date.parse(pr.mergedAt)) ? pr.mergedAt : null;
    if (!mergeCommit) {
      const finalPr = viewPullRequest(root, task.prUrl, options);
      mergeCommit = mergeCommitOf(finalPr);
      mergedAt = typeof finalPr.mergedAt === 'string' && Number.isFinite(Date.parse(finalPr.mergedAt)) ? finalPr.mergedAt : null;
    }
  }
  if (!mergeCommit) throw new Error(`PR ${task.prUrl} is merged but has no merge commit SHA. Refusing to accept without merge proof.`);
  if (!mergedAt) mergedAt = new Date((options.now ?? Date.now)()).toISOString();
  confirmMergeOnBase(root, mergeCommit, base, options);
  fastForwardCanonical(canonicalRoot, base, options);
  const accepted = await runBoardCommand(
    root,
    stateRoot,
    ['accept', id, '--agent', agent, '--note', note, '--merge-commit', mergeCommit, '--merged-at', mergedAt, '--pr', task.prUrl, '--head-sha', task.headSha],
    options,
  );
  if (accepted.status !== 0) {
    const detail = (accepted.stderr || accepted.stdout || 'board accept failed').trim();
    throw new Error(
      `Merge commit ${mergeCommit.slice(0, 7)} is on origin/${base} and the canonical checkout is up to date, but board accept failed: ${detail}. Re-run card:land ${id} --agent ${agent} --note "..." to resume; do not merge again.`,
    );
  }
  return {
    cardId: id,
    prUrl: task.prUrl,
    headSha: task.headSha,
    headBranch: task.headBranch,
    base,
    mergeCommit,
    mergedAt,
    dryRun: false,
    merged: mergedNow,
    resumed,
    alreadyAccepted: false,
    checks: checkDetail,
  };
}

export interface ChangesCardOptions extends CardFlowOptions {
  cardId: string;
  agent: string;
  note: string;
}

export interface ChangesCardResult {
  cardId: string;
  prUrl: string;
  closed: boolean;
}

/** card:changes: close the open PR with the note, then return the card to work. */
export async function requestCardChanges(options: ChangesCardOptions): Promise<ChangesCardResult> {
  const id = validateCardId(options.cardId);
  const agent = validateAgentName(options.agent);
  if (agentRole(agent) !== 'taskmaster') throw new Error(`card:changes needs a taskmaster --agent (got ${agent}).`);
  const note = (options.note ?? '').trim();
  if (!note) throw new Error('card:changes needs a reason: use --note "<changes requested>".');
  const root = options.root ?? BOARD_ROOT;
  const canonicalRoot = resolveCanonicalRoot(root, options);
  const { task, stateRoot } = readLandTask(root, canonicalRoot, id);
  if (!task) throw new Error(`State has no entry for ${id}.`);
  if (task.status !== 'in_review') throw new Error(`Task ${id} is ${task.status}, not in_review. Changes can only be requested on submitted cards.`);
  if (!task.prUrl) throw new Error(`Task ${id} has no PR URL to close.`);
  const closed = runGh(['pr', 'close', task.prUrl, '--comment', note], { cwd: root, runner: options.ghRunner, ghPath: options.ghPath });
  if (closed.status !== 0) {
    throw new Error(`Could not close PR ${task.prUrl}: ${(closed.stderr || closed.stdout || 'gh pr close failed').trim()}`);
  }
  const result = await runBoardCommand(root, stateRoot, ['changes', id, '--agent', agent, '--note', note], options);
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || 'board changes failed').trim();
    throw new Error(`Closed PR ${task.prUrl}, but the board changes call failed: ${detail}. Run bun run board changes ${id} --agent ${agent} --note "..." to finish.`);
  }
  return { cardId: id, prUrl: task.prUrl, closed: true };
}

export const requestChanges = requestCardChanges;

export function parseCardFlowArgs(argv: string[]): {
  help: boolean;
  command?: 'start' | 'submit' | 'land' | 'changes';
  cardId?: string;
  agent?: string;
  note?: string;
  title?: string;
  base?: string;
  fetch?: boolean;
  noBoard?: boolean;
  dryRun?: boolean;
} {
  let command: 'start' | 'submit' | 'land' | 'changes' | undefined;
  let cardId = '';
  let agent = '';
  let note = '';
  let title = '';
  let base = '';
  let fetch = false;
  let noBoard = false;
  let dryRun = false;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if ((arg === 'start' || arg === 'submit' || arg === 'land' || arg === 'changes') && !command) {
      command = arg;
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
    if (arg === '--dry-run') {
      dryRun = true;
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
  if (!command) {
    throw new Error('Usage: bun run card:start <CARD-ID> --agent <name> | bun run card:submit <CARD-ID> --agent <name> --note "<evidence>" | bun run card:land <CARD-ID> --agent <taskmaster> --note "<evidence>" [--dry-run] | bun run card:changes <CARD-ID> --agent <taskmaster> --note "<changes>"');
  }
  if (!cardId) throw new Error('Missing card ID.');
  if (!agent) throw new Error('Missing --agent <name>.');
  if ((command === 'land' || command === 'changes') && !note.trim()) {
    throw new Error(command === 'land' ? 'card:land needs review evidence: use --note "<checks run and review summary>".' : 'card:changes needs a reason: use --note "<changes requested>".');
  }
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
    dryRun,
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
  bun run card:land <CARD-ID> --agent <taskmaster> --note "<review evidence>" [--base main] [--dry-run]
  bun run card:changes <CARD-ID> --agent <taskmaster> --note "<changes requested>"

card:start requires the card file on the base ref and creates or switches to
card/<CARD-ID>-<agent> (local only).
card:submit pushes the branch, reuses or creates one PR via gh, then submits the
card on the board with the PR URL and pushed head SHA (unless --no-board).
card:land checks the submitted PR, head SHA, base, mergeability, review state,
required checks and scope; squash-merges it, confirms the merge commit on
origin, fast-forwards the clean canonical checkout and accepts the card with
merge proof. Re-run it to resume after a failed board call.
card:changes closes the open PR with the note and returns the card to work.

Typical flow:
  bun run board claim FND-006 --agent agent-a1
  bun run card:start FND-006 --agent agent-a1
  ... edit only the card write paths ...
  bun run commit-card FND-006 --agent agent-a1
  bun run card:submit FND-006 --agent agent-a1 --note "check:fast + focused tests pass"
  bun run card:land FND-006 --agent taskmaster-a1 --note "reviewed; checks green"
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
    if (parsed.command === 'land') {
      const result = await landCard({
        ...options,
        cardId: parsed.cardId!,
        agent: parsed.agent!,
        note: parsed.note ?? '',
        base: parsed.base,
        dryRun: parsed.dryRun === true,
      });
      if (result.alreadyAccepted) {
        console.log(`${result.cardId} is already accepted${result.mergeCommit ? ` (merge ${result.mergeCommit.slice(0, 7)})` : ''}.`);
      } else if (result.dryRun) {
        console.log(`Dry run OK for ${result.cardId}: PR ${result.prUrl}, head ${result.headSha.slice(0, 7)}, base ${result.base}.`);
        console.log(`Would squash-merge, confirm the merge commit on origin/${result.base}, fast-forward ${resolveCanonicalRoot(root, options)} and accept with merge proof.`);
      } else {
        console.log(`${result.resumed ? 'Resumed' : 'Landed'} ${result.cardId}: PR ${result.prUrl} (${result.merged ? 'squash-merged' : 'already merged'}).`);
        console.log(`Merge commit: ${result.mergeCommit} on origin/${result.base}`);
        console.log('Canonical checkout fast-forwarded; card accepted with merge proof.');
      }
      return 0;
    }
    if (parsed.command === 'changes') {
      const result = await requestCardChanges({
        ...options,
        cardId: parsed.cardId!,
        agent: parsed.agent!,
        note: parsed.note ?? '',
      });
      console.log(`Closed PR ${result.prUrl} with the changes note; board returned ${result.cardId} to work.`);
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
    console.log(`Head: ${result.branch} @ ${result.headSha.slice(0, 7)}`);
    if (parsed.noBoard) return 0;
    const submitArgs = ['submit', parsed.cardId!, '--agent', parsed.agent!, '--note', parsed.note ?? '', '--pr', result.prUrl, '--head-sha', result.headSha, '--head-branch', result.branch];
    if (options.boardCli || options.boardRunner) {
      const submitted = await runBoardCommand(root, root, submitArgs, options);
      if (submitted.stdout) process.stdout.write(submitted.stdout);
      if (submitted.stderr) process.stderr.write(submitted.stderr);
      return submitted.status;
    }
    const forwarded = await forwardCliToBroker(root, submitArgs, { agent: parsed.agent });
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
