#!/usr/bin/env bun
// Branch protection apply/check helper (FND-053).
//
// Applies and verifies classic branch protection on main or workflow/v4:
// required pull requests, 0 required approvals, required checks from
// packages/board/policy.ts, enforce_admins on, and blocked force-push and
// deletion.
//
// DO NOT APPLY before the v5 C7 cutover. Live protection on Tycoon3D stays
// unchanged until C7. Phase 0 / C1 / C2-C6 may only run `--check` (read-only)
// or the unit tests. The v5 cutover swaps this classic protection for the
// `v5-main` ruleset (see docs/workflow-v5/PLAN.md section 11).

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUIRED_CHECKS } from '../packages/board/policy';

const DEFAULT_REPO = 'COG-Projects/Tycoon3D';
const PROTECTED_BRANCHES = ['main', 'workflow/v4'] as const;

export interface GhResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type GhRunner = (args: string[], input?: string) => GhResult;

export interface ProtectOptions {
  branch?: string;
  check?: boolean;
  repo?: string;
  cwd?: string;
  ghRunner?: GhRunner;
  quiet?: boolean;
  requiredChecks?: readonly string[];
}

export interface ParsedProtectArgs {
  check: boolean;
  branch: string;
  repo?: string;
  help?: boolean;
}

export interface ProtectionPayload {
  required_status_checks: {
    strict: boolean;
    contexts: string[];
  };
  enforce_admins: boolean;
  required_pull_request_reviews: {
    dismiss_stale_reviews: boolean;
    require_code_owner_reviews: boolean;
    required_approving_review_count: number;
  };
  restrictions: null;
  required_linear_history: boolean;
  allow_force_pushes: boolean;
  allow_deletions: boolean;
  block_creations: boolean;
  required_conversation_resolution: boolean;
  lock_branch: boolean;
  allow_fork_syncing: boolean;
}

function defaultGhRunner(args: string[], input?: string): GhResult {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    input,
    shell: false,
    windowsHide: true,
  });
  if (result.error) {
    return { status: 1, stdout: result.stdout ?? '', stderr: result.error.message };
  }
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

export function parseGithubProtectArgs(argv: string[]): ParsedProtectArgs {
  let check = false;
  let branch = 'main';
  let repo: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true, check: false, branch };
    if (arg === '--check') {
      check = true;
      continue;
    }
    if (arg === '--branch' || arg === '--repo') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${arg}.`);
      i += 1;
      if (arg === '--branch') branch = value;
      else repo = value;
      continue;
    }
    if (arg.startsWith('--branch=')) {
      branch = arg.slice('--branch='.length);
      continue;
    }
    if (arg.startsWith('--repo=')) {
      repo = arg.slice('--repo='.length);
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }
  if (!(PROTECTED_BRANCHES as readonly string[]).includes(branch)) {
    throw new Error(`--branch must be main or workflow/v4, got "${branch}".`);
  }
  if (repo !== undefined && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error(`--repo must look like owner/name, got "${repo}".`);
  }
  return { check, branch, ...(repo ? { repo } : {}) };
}

/** Desired branch protection payload for a protected branch. */
export function desiredProtection(requiredChecks: readonly string[] = REQUIRED_CHECKS): ProtectionPayload {
  if (requiredChecks.length === 0) throw new Error('At least one required check is needed.');
  return {
    required_status_checks: {
      strict: true,
      contexts: [...requiredChecks],
    },
    enforce_admins: true,
    required_pull_request_reviews: {
      dismiss_stale_reviews: false,
      require_code_owner_reviews: false,
      required_approving_review_count: 0,
    },
    restrictions: null,
    required_linear_history: false,
    allow_force_pushes: false,
    allow_deletions: false,
    block_creations: false,
    required_conversation_resolution: false,
    lock_branch: false,
    allow_fork_syncing: false,
  };
}

function enabledValue(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value && typeof value === 'object' && 'enabled' in value) {
    const enabled = (value as { enabled?: unknown }).enabled;
    return typeof enabled === 'boolean' ? enabled : null;
  }
  return null;
}

/** Compare current GitHub branch protection with the desired payload. */
export function protectionDrift(current: unknown, desired: ProtectionPayload = desiredProtection()): string[] {
  if (!current || typeof current !== 'object') return ['branch protection is not configured'];
  const data = current as {
    required_pull_request_reviews?: { required_approving_review_count?: unknown } | null;
    required_status_checks?: { contexts?: unknown } | null;
    enforce_admins?: unknown;
    allow_force_pushes?: unknown;
    allow_deletions?: unknown;
  };
  const drift: string[] = [];

  const enforceAdmins = enabledValue(data.enforce_admins);
  if (enforceAdmins !== true) drift.push('admins can bypass branch protection (enforce_admins must be true)');

  if (!data.required_pull_request_reviews || typeof data.required_pull_request_reviews !== 'object') {
    drift.push('pull requests are not required');
  } else {
    const approvals = data.required_pull_request_reviews.required_approving_review_count;
    const count = approvals === undefined || approvals === null ? 0 : Number(approvals);
    if (!Number.isFinite(count) || count !== 0) {
      drift.push(`required approvals must be 0 (found ${String(approvals)})`);
    }
  }

  const contexts = Array.isArray(data.required_status_checks?.contexts)
    ? (data.required_status_checks!.contexts as unknown[]).filter((item): item is string => typeof item === 'string')
    : [];
  for (const check of desired.required_status_checks.contexts) {
    if (!contexts.includes(check)) drift.push(`required check is missing: ${check}`);
  }

  const forcePush = enabledValue(data.allow_force_pushes);
  if (forcePush !== false) drift.push('force pushes are not blocked');
  const deletions = enabledValue(data.allow_deletions);
  if (deletions !== false) drift.push('branch deletion is not blocked');

  return drift;
}

function protectionEndpoint(repo: string, branch: string): string {
  return `repos/${repo}/branches/${branch}/protection`;
}

function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    return null;
  }
}

function fetchProtection(
  gh: GhRunner,
  endpoint: string,
): { ok: boolean; current?: unknown; error?: string } {
  const result = gh(['api', endpoint]);
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    return {
      ok: false,
      error: `Could not read branch protection (${endpoint})${detail ? `: ${detail}` : ''}.`,
    };
  }
  const parsed = parseJson(result.stdout);
  if (parsed === null) return { ok: false, error: `Branch protection response from ${endpoint} was not valid JSON.` };
  return { ok: true, current: parsed };
}

/** Run the apply/check CLI. Returns an exit code; never throws for API or drift failures. */
export function runGithubProtectCli(argv: string[] = process.argv.slice(2), options: ProtectOptions = {}): number {
  const quiet = options.quiet === true;
  let parsed: ParsedProtectArgs;
  try {
    parsed = parseGithubProtectArgs(argv);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (parsed.help) {
    console.log(helpText());
    return 0;
  }
  const branch = options.branch ?? parsed.branch;
  const check = options.check ?? parsed.check;
  const repo = options.repo ?? parsed.repo ?? process.env.GITHUB_REPOSITORY ?? DEFAULT_REPO;
  const gh = options.ghRunner ?? defaultGhRunner;
  const desired = desiredProtection(options.requiredChecks ?? REQUIRED_CHECKS);
  const endpoint = protectionEndpoint(repo, branch);
  const log = (line: string): void => {
    if (!quiet) console.log(line);
  };
  const fail = (line: string): number => {
    console.error(line);
    return 1;
  };

  if (check) {
    const fetched = fetchProtection(gh, endpoint);
    if (!fetched.ok) {
      return fail(`Branch protection check failed for ${branch}: ${fetched.error}`);
    }
    const drift = protectionDrift(fetched.current, desired);
    if (drift.length > 0) {
      console.error(`Branch protection drift on ${branch}:`);
      for (const item of drift) console.error(`  - ${item}`);
      return 1;
    }
    log(`Branch protection OK for ${branch}: PR required, 0 approvals, checks ${desired.required_status_checks.contexts.join(', ')}, admins enforced, force-push and deletion blocked.`);
    return 0;
  }

  const put = gh(['api', '--method', 'PUT', endpoint, '--input', '-'], JSON.stringify(desired));
  if (put.status !== 0) {
    const detail = (put.stderr || put.stdout).trim();
    return fail(`Could not apply branch protection to ${branch} (${endpoint})${detail ? `: ${detail}` : ''}.`);
  }
  const fetched = fetchProtection(gh, endpoint);
  if (!fetched.ok) {
    return fail(`Branch protection was applied to ${branch} but could not be verified: ${fetched.error}`);
  }
  const drift = protectionDrift(fetched.current, desired);
  if (drift.length > 0) {
    console.error(`Branch protection on ${branch} still differs after apply:`);
    for (const item of drift) console.error(`  - ${item}`);
    return 1;
  }
  log(`Applied and verified branch protection for ${branch}: PR required, 0 approvals, checks ${desired.required_status_checks.contexts.join(', ')}, admins enforced, force-push and deletion blocked.`);
  return 0;
}

function helpText(): string {
  return `Usage: bun run github:protect [--check] [--branch main|workflow/v4] [--repo owner/name]

Applies classic v4 branch protection (required pull request, 0 required
approvals, required checks PR check and E2E smoke, enforce_admins on,
force-push and deletion blocked) or verifies it with --check. --check exits
non-zero when protection differs.

Default repo: ${DEFAULT_REPO}.

DO NOT APPLY during Phase 0 or C1, or before the v5 C7 cutover. Live
protection on Tycoon3D stays unchanged until C7. Use --check (read-only)
only.`;
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  process.exit(runGithubProtectCli());
}
