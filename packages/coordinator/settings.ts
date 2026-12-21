// Ruleset, merge-queue, and protection tooling (C4, PLAN 8.2).
// Pure payload builders and drift checks; no live GitHub writes before C7.
// Applying or deleting protection on the live repo is refused in C4.

import { REQUIRED_CHECKS } from '../board/policy';

export const LIVE_REPO = 'COG-Projects/Tycoon3D';
export const V5_CHECK_NAME = 'CI gate';
export const ACTIONS_INTEGRATION_ID = 15368;
export const V5_RULESET_NAME = 'v5-main';

/** Desired v5 ruleset payload (PLAN 8.2 template). */
export const V5_RULESET = Object.freeze({
  name: V5_RULESET_NAME,
  target: 'branch',
  enforcement: 'active',
  conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] as string[] } },
  bypass_actors: [] as unknown[],
  rules: [
    { type: 'deletion' },
    { type: 'non_fast_forward' },
    {
      type: 'pull_request',
      parameters: {
        required_approving_review_count: 0,
        dismiss_stale_reviews_on_push: false,
        require_code_owner_review: false,
        require_last_push_approval: false,
        required_review_thread_resolution: false,
        allowed_merge_methods: ['squash'],
      },
    },
    {
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: false,
        required_status_checks: [{ context: V5_CHECK_NAME, integration_id: ACTIONS_INTEGRATION_ID }],
      },
    },
    {
      type: 'merge_queue',
      parameters: {
        merge_method: 'SQUASH',
        grouping_strategy: 'ALLGREEN',
        min_entries_to_merge: 1,
        max_entries_to_merge: 5,
        max_entries_to_build: 2,
        min_entries_to_merge_wait_minutes: 0,
        check_response_timeout_minutes: 30,
      },
    },
  ],
});

export interface GhResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type GhRunner = (args: string[], input?: string) => GhResult;

function subsetDrift(prefix: string, desired: unknown, actual: unknown, out: string[]): void {
  if (Array.isArray(desired)) {
    if (!Array.isArray(actual)) {
      out.push(`${prefix}: expected an array`);
      return;
    }
    if (desired.length !== actual.length) {
      out.push(`${prefix}: expected ${desired.length} item(s), found ${actual.length}`);
      return;
    }
    desired.forEach((item, index) => subsetDrift(`${prefix}[${index}]`, item, actual[index], out));
    return;
  }
  if (desired && typeof desired === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) {
      out.push(`${prefix}: expected an object`);
      return;
    }
    for (const [key, value] of Object.entries(desired as Record<string, unknown>)) {
      if (!(key in (actual as Record<string, unknown>))) {
        out.push(`${prefix}.${key}: missing`);
        continue;
      }
      subsetDrift(`${prefix}.${key}`, value, (actual as Record<string, unknown>)[key], out);
    }
    return;
  }
  if (!Object.is(desired, actual)) {
    out.push(`${prefix}: expected ${JSON.stringify(desired)}, found ${JSON.stringify(actual)}`);
  }
}

/** Compare a ruleset read back from GitHub with the v5 template. */
export function rulesetDrift(current: unknown, desired: unknown = V5_RULESET): string[] {
  if (!current || typeof current !== 'object' || Array.isArray(current)) return ['ruleset is missing or not an object'];
  const data = current as Record<string, unknown>;
  const want = desired as Record<string, unknown>;
  const drift: string[] = [];
  for (const key of ['name', 'target', 'enforcement', 'conditions', 'bypass_actors']) {
    if (!(key in data)) drift.push(`${key}: missing`);
    else subsetDrift(key, want[key], data[key], drift);
  }
  const wantRules = Array.isArray(want.rules) ? (want.rules as Array<Record<string, unknown>>) : [];
  const currentRules = Array.isArray(data.rules) ? (data.rules as Array<Record<string, unknown>>) : null;
  if (!currentRules) {
    drift.push('rules: missing or not an array');
    return drift;
  }
  const byType = new Map<string, Record<string, unknown>>();
  for (const rule of currentRules) {
    if (rule && typeof rule === 'object' && typeof rule.type === 'string') byType.set(rule.type, rule);
  }
  for (const rule of wantRules) {
    const type = String(rule.type);
    const found = byType.get(type);
    if (!found) {
      drift.push(`rules.${type}: missing`);
      continue;
    }
    if ('parameters' in rule) subsetDrift(`rules.${type}.parameters`, rule.parameters, found.parameters, drift);
  }
  const wantedTypes = new Set(wantRules.map((rule) => String(rule.type)));
  for (const type of byType.keys()) {
    if (!wantedTypes.has(type)) drift.push(`rules.${type}: unexpected extra rule`);
  }
  return drift;
}

/** Check repository settings that affect the merge queue (allow_auto_merge must stay false). */
export function repoSettingsDrift(current: unknown, expectedBranch = 'main'): string[] {
  if (!current || typeof current !== 'object') return ['repository settings are missing'];
  const data = current as Record<string, unknown>;
  const drift: string[] = [];
  if (data.allow_auto_merge !== false) drift.push(`allow_auto_merge must be false (found ${String(data.allow_auto_merge)})`);
  if (data.default_branch !== expectedBranch) drift.push(`default_branch must be ${expectedBranch} (found ${String(data.default_branch)})`);
  return drift;
}

/** Required checks must stay the v4 names during transition; v5 requires the single CI gate. */
export function checkTransitionChecks(demoChecks: readonly string[] = REQUIRED_CHECKS): string[] {
  const drift: string[] = [];
  for (const check of demoChecks) {
    if (!check || typeof check !== 'string') drift.push('empty required check name');
  }
  return drift;
}

export function buildRulesetApplyPreview(repo: string): {
  repo: string;
  ruleset: typeof V5_RULESET;
  live: boolean;
  blocked: boolean;
  reason: string | null;
} {
  const live = repo === LIVE_REPO;
  return {
    repo,
    ruleset: V5_RULESET,
    live,
    blocked: live,
    reason: live ? 'live repo ruleset apply is blocked before C7 cutover (user-approved cutover only)' : null,
  };
}

/** Apply the v5 ruleset. Refuses the live repo unless allowLive is explicit (C7 only). */
export function applyRuleset(gh: GhRunner, repo: string, options: { ruleset?: unknown; allowLive?: boolean } = {}): unknown {
  if (repo === LIVE_REPO && options.allowLive !== true) {
    throw new Error('refusing to apply a ruleset to the live repo before C7 cutover');
  }
  const result = gh(['api', '--method', 'POST', `repos/${repo}/rulesets`, '--input', '-'], JSON.stringify(options.ruleset ?? V5_RULESET));
  if (result.status !== 0 && result.status !== 201) {
    throw new Error(`ruleset apply failed (${result.status ?? 'no status'}): ${(result.stderr || result.stdout).trim()}`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    return result.stdout.trim();
  }
}

/** Save the exact protection payloads for main and workflow/v4 before cutover (C7 rollback). */
export function captureProtectionPayloads(
  gh: GhRunner,
  repo: string,
  branches: readonly string[] = ['main', 'workflow/v4'],
  now: number = Date.now(),
): { repo: string; captured_at: number; branches: Record<string, unknown | null> } {
  const saved: Record<string, unknown | null> = {};
  for (const branch of branches) {
    const result = gh(['api', `repos/${repo}/branches/${branch}/protection`]);
    if (result.status === 404) {
      saved[branch] = null;
      continue;
    }
    if (result.status !== 0) {
      throw new Error(`could not capture protection for ${branch}: ${(result.stderr || result.stdout).trim()}`);
    }
    try {
      saved[branch] = JSON.parse(result.stdout);
    } catch {
      throw new Error(`protection response for ${branch} was not valid JSON`);
    }
  }
  return { repo, captured_at: now, branches: saved };
}

/** Remove classic protection after the v5 ruleset is live. Refuses the live repo in C4. */
export function deleteClassicProtection(gh: GhRunner, repo: string, branches: readonly string[], options: { allowLive?: boolean } = {}): Array<{ branch: string; status: number | null }> {
  if (repo === LIVE_REPO && options.allowLive !== true) {
    throw new Error('refusing to delete classic protection on the live repo before C7 cutover');
  }
  const results: Array<{ branch: string; status: number | null }> = [];
  for (const branch of branches) {
    const result = gh(['api', '--method', 'DELETE', `repos/${repo}/branches/${branch}/protection`]);
    if (result.status !== 0 && result.status !== 204 && result.status !== 404) {
      throw new Error(`could not delete classic protection for ${branch}: ${(result.stderr || result.stdout).trim()}`);
    }
    results.push({ branch, status: result.status });
  }
  return results;
}

/** Restore saved protection payloads (rollback before the point of no return). Refuses the live repo in C4. */
export function restoreProtectionPayloads(gh: GhRunner, repo: string, saved: { branches: Record<string, unknown | null> }, options: { allowLive?: boolean } = {}): Array<{ branch: string; restored: boolean }> {
  if (repo === LIVE_REPO && options.allowLive !== true) {
    throw new Error('refusing to restore protection on the live repo before C7 cutover');
  }
  const results: Array<{ branch: string; restored: boolean }> = [];
  for (const [branch, payload] of Object.entries(saved.branches)) {
    if (!payload) {
      results.push({ branch, restored: false });
      continue;
    }
    const result = gh(['api', '--method', 'PUT', `repos/${repo}/branches/${branch}/protection`, '--input', '-'], JSON.stringify(payload));
    if (result.status !== 0 && result.status !== 200) {
      throw new Error(`could not restore protection for ${branch}: ${(result.stderr || result.stdout).trim()}`);
    }
    results.push({ branch, restored: true });
  }
  return results;
}
