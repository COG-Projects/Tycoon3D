#!/usr/bin/env bun
// Read-only workflow v4 cutover readiness check (FND-054).
//
// Verifies every hard precondition for the workflow/v4 -> main cutover:
// policy shape and tooling paths, legacy removal, state untracked/ignored,
// docs budgets/retired files/clean active docs, zero thin cards via cardReady
// and verify --cards-only, and CI/E2E wiring.
//
// This script and the verify command it runs write nothing. It uses no
// network and never edits state, cards or docs.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface CutoverCheck {
  id: string;
  ok: boolean;
  detail: string;
}

export interface CutoverReport {
  ok: boolean;
  checks: CutoverCheck[];
}

type CheckResult = { ok: boolean; detail: string };
type UnknownRecord = Record<string, unknown>;

const KB = 1024;
const POLICY_REL = 'packages/board/policy.ts';
const BOARD_ENTRY = 'packages/board/board.ts';
const CI_REL = '.github/workflows/ci.yml';

export const DOCS_BUDGETS: Readonly<Record<string, number>> = Object.freeze({
  'AGENTS.md': 12 * KB,
  'docs/agent-protocol.md': 18 * KB,
  'docs/GIT_WORKFLOW.md': 9 * KB,
  'docs/agents/roles/agent.md': 3 * KB,
  'docs/agents/roles/taskmaster.md': 3 * KB,
  'docs/agents/prompts/account-agent.md': 3 * KB,
  'docs/agents/prompts/account-taskmaster.md': 3 * KB,
  'docs/agents/prompts/first-message.md': 3 * KB,
  'docs/agents/REJOIN.md': 5 * KB,
  'docs/agents/ownership.md': 4 * KB,
  'docs/agents/missions.md': 4 * KB,
});

export const REQUIRED_TOOLING_PATHS: readonly string[] = Object.freeze([
  'docs/agent-requests/**',
  'docs/gates/**',
  'docs/handoff.md',
  'docs/archive/**',
  'tests/e2e/**',
  'tests/architecture/**',
]);

const ACTIVE_RETIRED_FILES: readonly string[] = Object.freeze([
  'docs/agents/roles/lead.md',
  'docs/agents/roles/worker.md',
  ...Array.from({ length: 8 }, (_, index) => `docs/agents/prompts/chat-${index + 1}.md`),
  'docs/agents/prompts/swarm-lead.md',
  'docs/agents/prompts/swarm-worker.md',
]);

const ARCHIVED_REQUIRED_FILES: readonly string[] = Object.freeze([
  'docs/archive/README.md',
  'docs/archive/agents/roles/lead.md',
  'docs/archive/agents/roles/worker.md',
  ...Array.from({ length: 8 }, (_, index) => `docs/archive/agents/prompts/chat-${index + 1}.md`),
  'docs/archive/agents/prompts/swarm-lead.md',
  'docs/archive/agents/prompts/swarm-worker.md',
  'docs/archive/agent-requests/worker-audio.md',
  'docs/archive/agent-requests/worker-fleet.md',
  'docs/archive/agent-requests/worker-graphics.md',
  'docs/archive/agent-requests/worker-industry.md',
  'docs/archive/agent-requests/worker-systems.md',
  'docs/archive/agents/work/README.md',
]);

const ARCHIVED_WORK_DIR = 'docs/archive/agents/work';

// Build retired strings at runtime so scans of active scripts never match
// this checker's own source.
const LEGACY_COMMAND_TOKEN = ['all', 'hands'].join('');
const LEGACY_COMMAND_RE = new RegExp(`\\b${LEGACY_COMMAND_TOKEN}\\b`);
const LEGACY_MODE_PHRASE_RE = new RegExp(['all', '[\\s-]?', 'hands'].join(''), 'i');
const LEGACY_HANDS_SOURCE_FILES = new Set([
  'packages/board/state.ts',
  'packages/board/validate.ts',
  'packages/board/state-reconcile.ts',
]);
const OPEN_PR_CACHE_FILE = ['open', '-prs.json'].join('');
const OPEN_PR_TOKENS: readonly string[] = Object.freeze([
  ['open', 'Prs'].join(''),
  ['refresh', 'OpenPrs'].join(''),
  ['open', 'PrsSync'].join(''),
  ['schedule', 'OpenPrs'].join(''),
  ['open', 'PrsIntervalMs'].join(''),
  ['Open', ' PRs checked'].join(''),
]);
const PERSONAL_HOME = ['C:', 'Users', ['Crim', 'son'].join('')].join('\\');
const DUMMY_COPY = ['tycoon3d', 'HM'].join('');

function git(root: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) return { status: 1, stdout: result.stdout ?? '', stderr: result.error.message };
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function trackedFiles(root: string): string[] {
  const result = git(root, ['ls-files', '-z']);
  if (result.status !== 0) {
    throw new Error(`git ls-files failed${result.stderr.trim() ? `: ${result.stderr.trim()}` : ''}`);
  }
  return result.stdout.split('\0').filter(Boolean);
}

function readText(root: string, rel: string): string {
  return readFileSync(path.join(root, rel), 'utf8');
}

function exists(root: string, rel: string): boolean {
  return existsSync(path.join(root, rel));
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function importModule(root: string, rel: string): Promise<UnknownRecord> {
  const file = path.join(root, rel);
  if (!existsSync(file)) throw new Error(`${rel} does not exist`);
  const url = `${pathToFileURL(file).href}?cutover=${encodeURIComponent(String(Date.now()))}`;
  return (await import(url)) as UnknownRecord;
}

async function checkPolicyShape(root: string): Promise<CheckResult> {
  let policy: UnknownRecord;
  try {
    policy = await importModule(root, POLICY_REL);
  } catch (error) {
    return { ok: false, detail: `${POLICY_REL} could not be loaded: ${errorMessage(error)}` };
  }
  const issues: string[] = [];
  const requireList = (name: string, exact?: readonly string[]): string[] => {
    const value = policy[name];
    if (!isStringArray(value)) {
      issues.push(`${POLICY_REL} ${name} must be a string array`);
      return [];
    }
    if (value.length === 0) issues.push(`${POLICY_REL} ${name} must not be empty`);
    if (!unique(value)) issues.push(`${POLICY_REL} ${name} must not contain duplicates`);
    if (exact) {
      const missing = exact.filter((entry) => !value.includes(entry));
      if (missing.length > 0 || value.length !== exact.length) {
        issues.push(`${POLICY_REL} ${name} must list ${exact.join(', ')}`);
      }
    }
    return value;
  };

  requireList('SHARED_FILES', ['src/main.ts', 'src/save.ts', 'index.html', 'src/style.css', 'src/data/settings.ts']);
  requireList('SHARED_AREAS', ['src/contracts', 'src/app']);
  const toolingPaths = requireList('TOOLING_PATHS');
  if (toolingPaths.length > 0 && unique(toolingPaths)) {
    // The detailed required-pattern and overlap rules live in policy-tooling-paths.
  }
  const slowTests = requireList('SLOW_TEST_FILES');
  if (slowTests.length !== 15) issues.push(`${POLICY_REL} SLOW_TEST_FILES must list 15 slow test files`);

  const queue = policy.INTEGRATION_QUEUE_FILES;
  if (!Array.isArray(queue) || queue.length === 0) {
    issues.push(`${POLICY_REL} INTEGRATION_QUEUE_FILES must be a non-empty list`);
  } else {
    const queuePaths: string[] = [];
    for (const entry of queue) {
      const entryPath = entry && typeof entry === 'object' ? (entry as { path?: unknown }).path : undefined;
      if (typeof entryPath !== 'string' || !entryPath.trim()) {
        issues.push(`${POLICY_REL} INTEGRATION_QUEUE_FILES entries must have a string path`);
      } else {
        queuePaths.push(entryPath);
      }
    }
    if (!unique(queuePaths)) issues.push(`${POLICY_REL} INTEGRATION_QUEUE_FILES paths must be unique`);
    if (!queuePaths.includes('src/audio/audio.css')) {
      issues.push(`${POLICY_REL} INTEGRATION_QUEUE_FILES must include src/audio/audio.css`);
    }
  }

  requireList('REQUIRED_CHECKS', ['PR check', 'E2E smoke']);

  if (policy.FULL_CHECK_ON_EVERY_PR !== true) {
    issues.push(`${POLICY_REL} FULL_CHECK_ON_EVERY_PR must be true`);
  }
  if (policy.FULL_CHECK_IS_AUTHORITATIVE !== true) {
    issues.push(`${POLICY_REL} FULL_CHECK_IS_AUTHORITATIVE must be true`);
  }
  if (policy.SNAPSHOT_BRANCH !== 'board-state') {
    issues.push(`${POLICY_REL} SNAPSHOT_BRANCH must be board-state`);
  }

  return issues.length > 0
    ? { ok: false, detail: issues.join('; ') }
    : { ok: true, detail: `${POLICY_REL} exports the v4 policy shape with the required lists and flags.` };
}

async function checkPolicyToolingPaths(root: string): Promise<CheckResult> {
  let policy: UnknownRecord;
  try {
    policy = await importModule(root, POLICY_REL);
  } catch (error) {
    return { ok: false, detail: `${POLICY_REL} could not be loaded: ${errorMessage(error)}` };
  }
  const raw = policy.TOOLING_PATHS;
  if (!isStringArray(raw) || raw.length === 0) {
    return { ok: false, detail: `${POLICY_REL} TOOLING_PATHS must be a non-empty string array` };
  }
  const issues: string[] = [];
  if (!unique(raw)) issues.push(`${POLICY_REL} TOOLING_PATHS must not contain duplicates`);

  for (const required of REQUIRED_TOOLING_PATHS) {
    if (!raw.includes(required)) {
      issues.push(`${POLICY_REL} TOOLING_PATHS is missing required pattern: ${required}`);
    }
  }

  let overlaps: ((a: string, b: string) => boolean) | null = null;
  try {
    const cards = await importModule(root, 'packages/board/cards.ts');
    if (typeof cards.pathsOverlap === 'function') {
      overlaps = cards.pathsOverlap as (a: string, b: string) => boolean;
    }
  } catch {
    // Fall back to a direct src prefix rule below.
  }
  for (const pattern of raw) {
    const trimmed = pattern.trim();
    const overlapsSrc =
      trimmed === 'src' ||
      trimmed.startsWith('src/') ||
      (overlaps ? overlaps(pattern, 'src/**') : pattern === '**' || pattern === '*');
    if (overlapsSrc) {
      issues.push(`${POLICY_REL} TOOLING_PATHS pattern overlaps src/** (never allowed): ${pattern}`);
    }
  }

  return issues.length > 0
    ? { ok: false, detail: issues.join('; ') }
    : {
        ok: true,
        detail: `${POLICY_REL} TOOLING_PATHS covers all required v4 paths and never overlaps src/**.`,
      };
}

async function checkLegacyRemoval(root: string): Promise<CheckResult> {
  const tracked = trackedFiles(root);
  const activeCode = tracked.filter(
    (rel) =>
      (rel.startsWith('packages/board/') || rel.startsWith('scripts/') || rel.startsWith('src/')) &&
      /\.(?:ts|tsx|js|mjs|cjs|html|css)$/.test(rel),
  );
  const issues: string[] = [];

  for (const rel of activeCode) {
    if (!exists(root, rel)) continue;
    const text = readText(root, rel);
    if (LEGACY_COMMAND_RE.test(text)) {
      issues.push(`${rel}: retired legacy command token must be removed`);
    }
    if (!LEGACY_HANDS_SOURCE_FILES.has(rel) && LEGACY_MODE_PHRASE_RE.test(text)) {
      issues.push(`${rel}: retired legacy mode reference must be removed (only v3 migration/rejection code may mention it)`);
    }
    for (const token of OPEN_PR_TOKENS) {
      if (text.includes(token)) {
        issues.push(`${rel}: retired open-PR polling token must be removed`);
        break;
      }
    }
  }

  for (const rel of tracked) {
    if (rel === `.agents/board/${OPEN_PR_CACHE_FILE}` || rel.endsWith(`/${OPEN_PR_CACHE_FILE}`)) {
      issues.push(`${rel}: retired open-PR cache file must not be tracked`);
    }
  }

  return issues.length > 0
    ? { ok: false, detail: [...new Set(issues)].join('; ') }
    : { ok: true, detail: 'Retired legacy command, state field (outside migrations), and open-PR polling code are removed.' };
}

async function checkStateUntrackedIgnored(root: string): Promise<CheckResult> {
  const issues: string[] = [];
  const tracked = trackedFiles(root);
  const trackedBoardFiles = tracked.filter((rel) => rel === '.agents/board' || rel.startsWith('.agents/board/'));
  if (trackedBoardFiles.length > 0) {
    issues.push(`Board runtime file(s) must be untracked: ${trackedBoardFiles.join(', ')}`);
  }
  const ignored = git(root, ['check-ignore', '-q', '.agents/board/state.json']);
  if (ignored.status !== 0) {
    issues.push('.agents/board/state.json is not ignored by .gitignore (git check-ignore failed)');
  }
  return issues.length > 0
    ? { ok: false, detail: issues.join('; ') }
    : { ok: true, detail: '.agents/board/state.json is untracked and ignored by .gitignore.' };
}

function checkDocsBudgets(root: string): CheckResult {
  const issues: string[] = [];
  for (const [rel, budget] of Object.entries(DOCS_BUDGETS)) {
    const file = path.join(root, rel);
    if (!existsSync(file)) {
      issues.push(`${rel}: active docs file is missing`);
      continue;
    }
    const size = statSync(file).size;
    if (size > budget) {
      issues.push(`${rel}: ${size} bytes exceeds the ${budget} byte budget`);
    }
  }
  return issues.length > 0
    ? { ok: false, detail: issues.join('; ') }
    : { ok: true, detail: `All ${Object.keys(DOCS_BUDGETS).length} active docs files stay within their byte budgets.` };
}

function checkDocsRetired(root: string): CheckResult {
  const issues: string[] = [];
  for (const rel of ACTIVE_RETIRED_FILES) {
    if (exists(root, rel)) {
      issues.push(`${rel}: retired file must exist only under docs/archive/`);
    }
  }
  for (const dir of ['docs/agents/work', 'docs/agent-requests']) {
    if (exists(root, dir)) {
      issues.push(`${dir}: retired directory must exist only under docs/archive/`);
    }
  }
  for (const rel of ARCHIVED_REQUIRED_FILES) {
    if (!exists(root, rel)) {
      issues.push(`${rel}: archived retired file is missing`);
    }
  }
  if (exists(root, ARCHIVED_WORK_DIR)) {
    const workFiles = readdirSync(path.join(root, ARCHIVED_WORK_DIR)).filter((name) => name.endsWith('.md'));
    if (!workFiles.some((name) => name !== 'README.md')) {
      issues.push(`${ARCHIVED_WORK_DIR}: archived work-report files are missing`);
    }
  }
  return issues.length > 0
    ? { ok: false, detail: issues.join('; ') }
    : { ok: true, detail: 'Retired roles, prompts, work reports and agent requests exist only under docs/archive/.' };
}

function checkDocsActiveClean(root: string): CheckResult {
  const tracked = trackedFiles(root);
  const files = tracked.filter((rel) => {
    if (rel.startsWith('scripts/')) return true;
    if (rel === 'AGENTS.md' || rel === 'README.md') return true;
    if (!rel.startsWith('docs/')) return false;
    if (rel.startsWith('docs/backlog/') || rel.startsWith('docs/archive/')) return false;
    return rel.endsWith('.md');
  });
  const issues: string[] = [];
  for (const rel of files) {
    if (!exists(root, rel)) continue;
    const text = readText(root, rel);
    if (text.includes(PERSONAL_HOME)) {
      issues.push(`${rel}: contains a personal Windows home path`);
    }
    if (text.includes(DUMMY_COPY)) {
      issues.push(`${rel}: contains the dummy copy name`);
    }
  }
  return issues.length > 0
    ? { ok: false, detail: issues.join('; ') }
    : { ok: true, detail: 'Active tracked docs and scripts contain no personal machine path or dummy copy name.' };
}

async function checkCardsReady(root: string): Promise<CheckResult> {
  let board: UnknownRecord;
  try {
    board = await importModule(root, BOARD_ENTRY);
  } catch (error) {
    return { ok: false, detail: `${BOARD_ENTRY} could not be loaded for cardReady check: ${errorMessage(error)}` };
  }
  const cardReady = board.cardReady;
  const loadCards = board.loadCards;
  const makeCtx = board.makeCtx;
  if (typeof cardReady !== 'function' || typeof loadCards !== 'function' || typeof makeCtx !== 'function') {
    return { ok: false, detail: `${BOARD_ENTRY} must export cardReady, loadCards and makeCtx for the cutover check` };
  }
  const cards = (loadCards as (ctx: unknown) => unknown[])((makeCtx as (root: string) => unknown)(root));
  const issues: string[] = [];
  for (const card of cards) {
    if (typeof cardReady === 'function' && !cardReady(card)) {
      const id = card && typeof card === 'object' ? (card as { id?: unknown }).id : undefined;
      const issuesTxt = board.cardReadyIssues;
      const reasons =
        typeof issuesTxt === 'function' ? (issuesTxt as (c: unknown) => string[])(card).join('; ') : '';
      issues.push(
        `docs/backlog/${String(id ?? 'unknown')}.md (${String(id ?? 'unknown')}) is a thin card: cardReady failed${reasons ? ` (${reasons})` : ''}`,
      );
    }
  }
  return issues.length > 0
    ? { ok: false, detail: issues.join('; ') }
    : { ok: true, detail: `${cards.length} cards pass cardReady; zero thin cards.` };
}

function checkCardsVerify(root: string): CheckResult {
  const result = spawnSync(process.execPath, [path.join(root, 'packages', 'board', 'board.ts'), 'verify', '--cards-only'], {
    cwd: root,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
    // Force the local board CLI to validate this checkout's cards instead of
    // forwarding to a running broker (which may run another branch's code).
    env: { ...process.env, TYCOON_BOARD_INTERNAL: '1' },
  });
  if (result.error) {
    return { ok: false, detail: `bun packages/board/board.ts verify --cards-only could not run: ${result.error.message}` };
  }
  if (result.status !== 0) {
    const output = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim().replace(/\s+/g, ' ');
    return {
      ok: false,
      detail: `packages/board/board.ts verify --cards-only failed${output ? `: ${output}` : ` with exit ${String(result.status)}`}`,
    };
  }
  const firstLine = (result.stdout ?? '').trim().split(/\r?\n/)[0] ?? '';
  return { ok: true, detail: firstLine || 'bun packages/board/board.ts verify --cards-only passed.' };
}

function parsePullRequestBranches(ciText: string): { found: boolean; branches: string[] } {
  const lines = ciText.split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s*pull_request:\s*$/.test(line));
  if (start < 0) return { found: false, branches: [] };
  const baseIndent = lines[start].match(/^\s*/)?.[0].length ?? 0;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const indent = line.match(/^\s*/)?.[0].length ?? 0;
    if (indent <= baseIndent) break;
    const match = /^\s*branches:\s*\[([^\]]*)\]/.exec(line);
    if (match) {
      return {
        found: true,
        branches: match[1]
          .split(',')
          .map((entry) => entry.trim().replace(/^['"]|['"]$/g, ''))
          .filter(Boolean),
      };
    }
  }
  return { found: true, branches: [] };
}

function ciJobBlocks(ciText: string): Array<{ key: string; name: string; text: string }> {
  const lines = ciText.split(/\r?\n/);
  const jobsIndex = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsIndex < 0) return [];
  const blocks: Array<{ key: string; name: string; text: string }> = [];
  let current: { key: string; lines: string[] } | null = null;
  const flush = (): void => {
    if (!current) return;
    const text = current.lines.join('\n');
    const nameMatch = /^\s{4}name:\s*(.+?)\s*$/m.exec(text);
    blocks.push({ key: current.key, name: nameMatch ? nameMatch[1].replace(/^['"]|['"]$/g, '') : current.key, text });
  };
  for (let i = jobsIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\S/.test(line)) break;
    const jobMatch = /^  ([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (jobMatch) {
      flush();
      current = { key: jobMatch[1], lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  flush();
  return blocks;
}

async function checkCiE2eWiring(root: string): Promise<CheckResult> {
  const issues: string[] = [];

  if (!exists(root, 'playwright.config.ts')) {
    issues.push('playwright.config.ts: file is missing');
  } else {
    const config = readText(root, 'playwright.config.ts');
    if (!/testDir\s*:\s*['"](?:\.\/)?tests\/e2e['"]/.test(config)) {
      issues.push("playwright.config.ts: testDir must point to './tests/e2e'");
    }
  }

  const e2eDir = path.join(root, 'tests', 'e2e');
  if (!existsSync(e2eDir)) {
    issues.push('tests/e2e: E2E test folder is missing');
  } else {
    const specs = readdirSync(e2eDir).filter((name) => name.endsWith('.spec.ts'));
    if (specs.length === 0) issues.push('tests/e2e: no *.spec.ts test files found');
    if (!specs.includes('board.spec.ts')) issues.push('tests/e2e/board.spec.ts: board E2E smoke spec is missing');
  }

  try {
    const pkg = JSON.parse(readText(root, 'package.json')) as { scripts?: Record<string, unknown> };
    if (!pkg.scripts || typeof pkg.scripts['test:e2e'] !== 'string' || !pkg.scripts['test:e2e'].trim()) {
      issues.push('package.json: missing "test:e2e" script');
    }
  } catch (error) {
    issues.push(`package.json could not be read: ${errorMessage(error)}`);
  }

  let requiredChecks: string[] = ['PR check', 'E2E smoke'];
  try {
    const policy = await importModule(root, POLICY_REL);
    if (isStringArray(policy.REQUIRED_CHECKS) && policy.REQUIRED_CHECKS.length > 0) {
      requiredChecks = policy.REQUIRED_CHECKS;
    }
  } catch {
    // The policy checks report this separately; wiring still uses the defaults.
  }

  if (!exists(root, CI_REL)) {
    issues.push(`${CI_REL}: CI workflow file is missing`);
  } else {
    const ci = readText(root, CI_REL);
    const pr = parsePullRequestBranches(ci);
    if (!pr.found) {
      issues.push(`${CI_REL}: pull_request trigger is missing`);
    } else {
      for (const branch of ['main', 'workflow/v4']) {
        if (!pr.branches.includes(branch)) {
          issues.push(`${CI_REL}: pull_request.branches must include ${branch} (found: ${pr.branches.join(', ') || 'none'})`);
        }
      }
    }
    const jobs = ciJobBlocks(ci);
    for (const check of requiredChecks) {
      const job = jobs.find((item) => item.name === check);
      if (!job) {
        issues.push(`${CI_REL}: required job name is missing: ${check}`);
        continue;
      }
      const ifLine = /^\s{4}if:\s*(.+)$/m.exec(job.text)?.[1] ?? '';
      if (ifLine && !ifLine.includes('pull_request')) {
        issues.push(`${CI_REL}: job "${check}" must also run on pull_request`);
      }
      if (check === 'PR check') {
        const scopeIndex = job.text.indexOf('bun run ci:scope');
        const checkIndex = job.text.indexOf('bun run check');
        if (scopeIndex < 0) issues.push(`${CI_REL}: job "PR check" must run bun run ci:scope`);
        if (checkIndex < 0) issues.push(`${CI_REL}: job "PR check" must run bun run check`);
        if (scopeIndex >= 0 && checkIndex >= 0 && scopeIndex > checkIndex) {
          issues.push(`${CI_REL}: job "PR check" must run ci:scope before the full bun run check`);
        }
      }
      if (check === 'E2E smoke' && !job.text.includes('bun run test:e2e')) {
        issues.push(`${CI_REL}: job "E2E smoke" must run bun run test:e2e`);
      }
    }
  }

  return issues.length > 0
    ? { ok: false, detail: issues.join('; ') }
    : {
        ok: true,
        detail: `playwright.config.ts, tests/e2e specs, package.json test:e2e and ${CI_REL} PR jobs/branches match REQUIRED_CHECKS.`,
      };
}

async function runCheck(id: string, fn: () => Promise<CheckResult> | CheckResult): Promise<CutoverCheck> {
  try {
    const result = await fn();
    return { id, ok: result.ok, detail: result.detail };
  } catch (error) {
    return { id, ok: false, detail: `${id} check failed: ${errorMessage(error)}` };
  }
}

/** Run all cutover readiness checks against a repository root without writing anything. */
export async function runCutoverCheck(root: string = process.cwd()): Promise<CutoverReport> {
  const resolved = path.resolve(root);
  const checks: CutoverCheck[] = [
    await runCheck('policy-shape', () => checkPolicyShape(resolved)),
    await runCheck('policy-tooling-paths', () => checkPolicyToolingPaths(resolved)),
    await runCheck('legacy-removal', () => checkLegacyRemoval(resolved)),
    await runCheck('state-untracked-ignored', () => checkStateUntrackedIgnored(resolved)),
    await runCheck('docs-budgets', () => checkDocsBudgets(resolved)),
    await runCheck('docs-retired', () => checkDocsRetired(resolved)),
    await runCheck('docs-active-clean', () => checkDocsActiveClean(resolved)),
    await runCheck('cards-ready', () => checkCardsReady(resolved)),
    await runCheck('cards-verify', () => checkCardsVerify(resolved)),
    await runCheck('ci-e2e-wiring', () => checkCiE2eWiring(resolved)),
  ];
  return { ok: checks.every((check) => check.ok), checks };
}

export interface ParsedCutoverArgs {
  json: boolean;
  root: string;
  help: boolean;
}

export function parseCutoverArgs(argv: readonly string[]): ParsedCutoverArgs {
  let json = false;
  let root = process.cwd();
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--root') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('Missing value for --root.');
      root = path.resolve(value);
      i += 1;
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (!value) throw new Error('Missing value for --root.');
      root = path.resolve(value);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { json, root, help };
}

function helpText(): string {
  return `Usage: bun run cutover:check [--json] [--root <dir>]

Read-only workflow v4 cutover readiness check. Verifies policy shape and
tooling paths, legacy removal, state untracked/ignored, docs budgets and
retired files, zero thin cards via cardReady and verify --cards-only, and
CI/E2E wiring. --json prints { ok, checks: [{ id, ok, detail }] }. The exit
code is 0 only when every check passes.`;
}

export async function runCutoverCli(
  argv: readonly string[] = process.argv.slice(2),
  io: { log?: (line: string) => void; error?: (line: string) => void } = {},
): Promise<number> {
  const log = io.log ?? ((line: string) => console.log(line));
  const error = io.error ?? ((line: string) => console.error(line));
  let parsed: ParsedCutoverArgs;
  try {
    parsed = parseCutoverArgs(argv);
  } catch (err) {
    error(`Cutover check error: ${errorMessage(err)}`);
    return 1;
  }
  if (parsed.help) {
    log(helpText());
    return 0;
  }
  const report = await runCutoverCheck(parsed.root);
  if (parsed.json) {
    log(JSON.stringify(report, null, 2));
  } else {
    log(`Cutover readiness check (${parsed.root}):`);
    for (const check of report.checks) {
      log(`  ${check.ok ? 'PASS' : 'FAIL'} ${check.id}: ${check.detail}`);
    }
    const failed = report.checks.filter((check) => !check.ok);
    log(
      report.ok
        ? `Cutover check passed: ${report.checks.length} of ${report.checks.length} checks OK.`
        : `Cutover check failed: ${failed.length} of ${report.checks.length} check(s) failed (${failed.map((check) => check.id).join(', ')}).`,
    );
  }
  return report.ok ? 0 : 1;
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  runCutoverCli()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`Cutover check error: ${errorMessage(err)}`);
      process.exit(1);
    });
}
