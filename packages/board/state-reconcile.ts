#!/usr/bin/env bun
// Reconcile pre-v4 runtime state for the workflow v4 cutover (FND-045).
// Prints a diff report with no writes unless --apply; --apply requires a
// stopped broker and --backup <path>. Existing accepted tasks are treated as
// legacy accepted; with --from-github, merged PR metadata is added only when
// the card's PR link is unambiguous and verified. Conflicting PRs are never
// guessed and block apply.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPrUrl } from './args';
import { runGh, type CommandRunner } from './gh';
import { BOARD_ROOT } from './root';
import { activeBoardHolders, STATE_FILE_REL } from './state-restore';
import { missingStateMessage } from './state';

export interface ReconcileConflict {
  taskId: string;
  reason: string;
}

export interface ReconcileTaskChange {
  taskId: string;
  changes: string[];
}

export interface MergedPrMetadata {
  prUrl: string;
  mergedAt: string;
  mergeCommit: string;
  headSha?: string;
  headBranch?: string;
}

type RawTask = Record<string, unknown> & {
  status?: unknown;
  prUrl?: unknown;
  legacyAccepted?: unknown;
  mergedAt?: unknown;
  mergeCommit?: unknown;
  headSha?: unknown;
  headBranch?: unknown;
};

export interface RawReconcileState {
  version: number;
  updatedAt?: string;
  tasks: Record<string, RawTask>;
  notes?: unknown[];
  allHands?: unknown;
  [key: string]: unknown;
}

export interface ReconcileOptions {
  root: string;
  fromGitHub?: boolean;
  now?: () => number;
  ghRunner?: CommandRunner;
  ghPath?: string | null;
}

export interface ReconcilePlan {
  ok: boolean;
  fromGitHub: boolean;
  statePath: string;
  versionFrom: number;
  versionTo: number;
  nextState: RawReconcileState;
  acceptedLegacy: string[];
  mergedMetadata: Record<string, MergedPrMetadata>;
  removedAllHands: boolean;
  conflicts: ReconcileConflict[];
  changes: ReconcileTaskChange[];
}

function parseStateForReconcile(root: string): { statePath: string; raw: RawReconcileState } {
  const statePath = path.join(root, ...STATE_FILE_REL.split('/'));
  if (!existsSync(statePath)) throw new Error(missingStateMessage(statePath));
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch {
    throw new Error('Board state is not valid JSON; reconcile cannot continue.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Board state must be a JSON object; reconcile cannot continue.');
  }
  const raw = parsed as Record<string, unknown>;
  if (raw.version !== 1 && raw.version !== 2 && raw.version !== 3) {
    throw new Error(`Board state has an unsupported version: ${String(raw.version)} (expected 1, 2 or 3).`);
  }
  if (!raw.tasks || typeof raw.tasks !== 'object' || Array.isArray(raw.tasks)) {
    throw new Error('Board state has no tasks object; reconcile cannot continue.');
  }
  return { statePath, raw: raw as unknown as RawReconcileState };
}

function verifyMergedPr(
  taskId: string,
  url: string,
  options: ReconcileOptions,
): { metadata?: MergedPrMetadata; conflict?: ReconcileConflict } {
  const result = runGh(
    ['pr', 'view', url, '--json', 'state,mergedAt,mergeCommit,headRefOid,headRefName,baseRefName,url'],
    { cwd: options.root, runner: options.ghRunner, ghPath: options.ghPath },
  );
  if (result.status !== 0) {
    const error = (result.stderr || result.stdout || 'gh pr view failed').trim().slice(0, 240);
    return { conflict: { taskId, reason: `could not verify PR ${url}: ${error}` } };
  }
  let info: Record<string, unknown>;
  try {
    const parsed = JSON.parse(result.stdout) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    info = parsed as Record<string, unknown>;
  } catch {
    return { conflict: { taskId, reason: `PR ${url} returned invalid JSON from gh pr view` } };
  }
  const state = typeof info.state === 'string' ? info.state.toUpperCase() : '';
  if (state !== 'MERGED') {
    return { conflict: { taskId, reason: `accepted task PR ${url} is ${state || 'unknown'}, not MERGED` } };
  }
  const mergeCommitRaw = info.mergeCommit;
  const mergeCommit =
    typeof mergeCommitRaw === 'string'
      ? mergeCommitRaw
      : mergeCommitRaw && typeof mergeCommitRaw === 'object' && typeof (mergeCommitRaw as { oid?: unknown }).oid === 'string'
        ? String((mergeCommitRaw as { oid: string }).oid)
        : '';
  const mergedAt = typeof info.mergedAt === 'string' ? info.mergedAt : '';
  if (!/^[0-9a-f]{7,64}$/i.test(mergeCommit) || !mergedAt || !Number.isFinite(Date.parse(mergedAt))) {
    return { conflict: { taskId, reason: `PR ${url} is MERGED but has no merge commit or merge time` } };
  }
  const baseRef = typeof info.baseRefName === 'string' ? info.baseRefName : '';
  if (baseRef && baseRef !== 'main') {
    return { conflict: { taskId, reason: `PR ${url} targets ${baseRef}, not main` } };
  }
  const metadata: MergedPrMetadata = { prUrl: url, mergedAt, mergeCommit };
  if (typeof info.headRefOid === 'string' && info.headRefOid) metadata.headSha = info.headRefOid;
  if (typeof info.headRefName === 'string' && info.headRefName) metadata.headBranch = info.headRefName;
  return { metadata };
}

/** Build the read-only reconciliation plan. Never writes to disk. */
export function buildReconcilePlan(options: ReconcileOptions): ReconcilePlan {
  const { statePath, raw } = parseStateForReconcile(options.root);
  const versionFrom = raw.version;
  const nextState = JSON.parse(JSON.stringify(raw)) as RawReconcileState;
  nextState.version = 3;
  const nextTasks = nextState.tasks as Record<string, RawTask>;
  const conflicts: ReconcileConflict[] = [];
  const acceptedLegacy: string[] = [];
  const mergedMetadata: Record<string, MergedPrMetadata> = {};
  const changeMap = new Map<string, string[]>();
  const addChange = (taskId: string, change: string): void => {
    const list = changeMap.get(taskId) ?? [];
    if (!list.includes(change)) list.push(change);
    changeMap.set(taskId, list);
  };
  let removedAllHands = false;
  if (Object.prototype.hasOwnProperty.call(nextState, 'allHands')) {
    delete nextState.allHands;
    removedAllHands = true;
  }

  const acceptedIds = Object.keys(raw.tasks)
    .filter((id) => raw.tasks[id]?.status === 'accepted')
    .sort();

  for (const id of acceptedIds) {
    const task = nextTasks[id];
    if (versionFrom < 3) {
      if (task.legacyAccepted !== true) {
        task.legacyAccepted = true;
        addChange(id, 'legacyAccepted');
      }
      acceptedLegacy.push(id);
    } else if (task.legacyAccepted === true) {
      acceptedLegacy.push(id);
    }
  }

  if (options.fromGitHub) {
    const urlsByTask = new Map<string, string>();
    const idsByUrl = new Map<string, string[]>();
    for (const id of acceptedIds) {
      const rawPr = raw.tasks[id]?.prUrl;
      if (rawPr === undefined || rawPr === null || rawPr === '') continue;
      if (typeof rawPr !== 'string') {
        conflicts.push({ taskId: id, reason: 'PR link is not text' });
        continue;
      }
      const url = extractPrUrl(rawPr);
      if (!url) {
        conflicts.push({ taskId: id, reason: `invalid PR link: ${rawPr.slice(0, 100)}` });
        continue;
      }
      urlsByTask.set(id, url);
      const ids = idsByUrl.get(url) ?? [];
      ids.push(id);
      idsByUrl.set(url, ids);
    }
    const duplicateUrls = new Set<string>();
    for (const [url, ids] of idsByUrl) {
      if (ids.length < 2) continue;
      duplicateUrls.add(url);
      for (const id of ids) {
        conflicts.push({ taskId: id, reason: `PR ${url} is linked to multiple tasks: ${ids.join(', ')}` });
      }
    }
    for (const id of acceptedIds) {
      const url = urlsByTask.get(id);
      if (!url || duplicateUrls.has(url)) continue;
      const verified = verifyMergedPr(id, url, options);
      if (verified.conflict) {
        conflicts.push(verified.conflict);
        continue;
      }
      if (!verified.metadata) continue;
      const task = nextTasks[id];
      task.mergedAt = verified.metadata.mergedAt;
      task.mergeCommit = verified.metadata.mergeCommit;
      task.prUrl = verified.metadata.prUrl;
      if (verified.metadata.headSha) task.headSha = verified.metadata.headSha;
      if (verified.metadata.headBranch) task.headBranch = verified.metadata.headBranch;
      mergedMetadata[id] = verified.metadata;
      addChange(id, 'mergeMetadata');
    }
  }

  const changes: ReconcileTaskChange[] = [...changeMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([taskId, list]) => ({ taskId, changes: list }));
  conflicts.sort((a, b) => a.taskId.localeCompare(b.taskId) || a.reason.localeCompare(b.reason));
  return {
    ok: conflicts.length === 0,
    fromGitHub: options.fromGitHub === true,
    statePath,
    versionFrom,
    versionTo: 3,
    nextState,
    acceptedLegacy,
    mergedMetadata,
    removedAllHands,
    conflicts,
    changes,
  };
}

export interface ApplyReconcileOptions extends ReconcileOptions {
  apply?: boolean;
  backup?: string;
}

export interface ReconcileApplyResult {
  plan: ReconcilePlan;
  applied: boolean;
  backupPath?: string;
}

/** Plan, and only with apply=true (clean conflicts, stopped broker, backup path) write the reconciled state. */
export function runReconcile(options: ApplyReconcileOptions): ReconcileApplyResult {
  const plan = buildReconcilePlan(options);
  if (!options.apply) return { plan, applied: false };
  if (plan.conflicts.length > 0) {
    throw new Error(
      `Refusing to apply reconcile with ${plan.conflicts.length} conflict(s): ${plan.conflicts
        .map((conflict) => `${conflict.taskId}: ${conflict.reason}`)
        .join('; ')}`,
    );
  }
  const nowMs = (options.now ?? Date.now)();
  const holders = activeBoardHolders(options.root, nowMs);
  if (holders.length > 0) {
    throw new Error(`Refusing to apply reconcile: ${holders.join('; ')}. Stop the broker and wait for live board commands first.`);
  }
  const backupArg = (options.backup ?? '').trim();
  if (!backupArg) throw new Error('--backup <path> is required with --apply.');
  const statePath = plan.statePath;
  const backupPath = path.resolve(options.root, backupArg);
  if (backupPath === path.resolve(statePath)) throw new Error('Backup path must not be the state file itself.');
  const currentText = readFileSync(statePath, 'utf8');
  mkdirSync(path.dirname(backupPath), { recursive: true });
  writeFileSync(backupPath, currentText, 'utf8');
  plan.nextState.updatedAt = new Date(nowMs).toISOString();
  const tmp = `${statePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(plan.nextState, null, 2)}\n`, 'utf8');
    try {
      renameSync(tmp, statePath);
    } catch {
      rmSync(statePath, { force: true });
      renameSync(tmp, statePath);
    }
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Ignore temp cleanup errors.
    }
    throw error;
  }
  return { plan, applied: true, backupPath };
}

export interface ReconcileCliArgs {
  help: boolean;
  fromGitHub: boolean;
  apply: boolean;
  backup?: string;
  json: boolean;
}

export function parseReconcileArgs(argv: string[]): ReconcileCliArgs {
  let help = false;
  let fromGitHub = false;
  let apply = false;
  let backup: string | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--from-github') fromGitHub = true;
    else if (arg === '--apply') apply = true;
    else if (arg === '--json') json = true;
    else if (arg === '--backup') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--backup needs a path.');
      backup = next;
      i++;
    } else if (arg.startsWith('--backup=')) {
      const value = arg.slice('--backup='.length).trim();
      if (!value) throw new Error('--backup needs a path.');
      backup = value;
    } else {
      throw new Error(`Unknown option: ${arg}. Use bun run board:reconcile [--from-github] [--apply --backup <path>] [--json].`);
    }
  }
  return { help, fromGitHub, apply, backup, json };
}

const RECONCILE_HELP = `Reconcile board state for workflow v4 (FND-045)

Usage:
  bun run board:reconcile [--from-github] [--apply --backup <path>] [--json] [--help]

Prints a diff report and writes nothing by default. --apply requires a stopped
broker, no conflicts and --backup <path>. Existing accepted tasks are treated
as legacy accepted; --from-github adds merge metadata only for unambiguous
merged PRs and never guesses on conflicts.`;

export function runReconcileCli(
  argv: string[] = process.argv.slice(2),
  options: { root?: string; quiet?: boolean; ghRunner?: CommandRunner; ghPath?: string | null; now?: () => number } = {},
): number {
  let args: ReconcileCliArgs;
  try {
    args = parseReconcileArgs(argv);
  } catch (error) {
    if (!options.quiet) console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (args.help) {
    if (!options.quiet) console.log(RECONCILE_HELP);
    return 0;
  }
  const root = path.resolve(options.root ?? ((process.env.TYCOON_BOARD_ROOT ?? '').trim() || BOARD_ROOT));
  try {
    const result = runReconcile({
      root,
      fromGitHub: args.fromGitHub,
      apply: args.apply,
      backup: args.backup,
      ghRunner: options.ghRunner,
      ghPath: options.ghPath,
      now: options.now,
    });
    const { plan, applied, backupPath } = result;
    if (!options.quiet) {
      if (args.json) {
        console.log(
          JSON.stringify(
            {
              ok: plan.ok,
              applied,
              versionFrom: plan.versionFrom,
              versionTo: plan.versionTo,
              tasks: Object.keys(plan.nextState.tasks).length,
              acceptedLegacy: plan.acceptedLegacy,
              mergedMetadata: plan.mergedMetadata,
              removedAllHands: plan.removedAllHands,
              conflicts: plan.conflicts,
              changes: plan.changes,
              ...(backupPath ? { backupPath } : {}),
            },
            null,
            2,
          ),
        );
      } else {
        console.log(`Reconcile report (${plan.fromGitHub ? 'with --from-github' : 'state only'}):`);
        console.log(`  state version: ${plan.versionFrom} -> ${plan.versionTo}`);
        console.log(`  tasks: ${Object.keys(plan.nextState.tasks).length}`);
        console.log(`  existing accepted treated as legacyAccepted: ${plan.acceptedLegacy.length}${plan.acceptedLegacy.length ? ` (${plan.acceptedLegacy.join(', ')})` : ''}`);
        const mergedIds = Object.keys(plan.mergedMetadata).sort();
        console.log(`  merged PR metadata added: ${mergedIds.length}${mergedIds.length ? ` (${mergedIds.join(', ')})` : ''}`);
        console.log(`  allHands removed: ${plan.removedAllHands ? 'yes' : 'no'}`);
        console.log(`  conflicts: ${plan.conflicts.length}`);
        for (const conflict of plan.conflicts) console.log(`    CONFLICT ${conflict.taskId}: ${conflict.reason}`);
        for (const change of plan.changes) console.log(`    ${change.taskId}: ${change.changes.join(', ')}`);
        if (applied) {
          console.log(`Applied reconciled state to ${plan.statePath}.`);
          if (backupPath) console.log(`Backup written to ${backupPath}.`);
        } else {
          console.log('Dry run: no files were written. Pass --apply --backup <path> to write.');
        }
      }
    }
    return plan.conflicts.length > 0 ? 1 : 0;
  } catch (error) {
    if (!options.quiet) console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  process.exit(runReconcileCli());
}
