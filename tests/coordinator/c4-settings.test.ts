import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  ACTIONS_INTEGRATION_ID,
  LIVE_REPO,
  V5_CHECK_NAME,
  V5_RULESET,
  applyRuleset,
  buildRulesetApplyPreview,
  captureProtectionPayloads,
  deleteClassicProtection,
  repoSettingsDrift,
  restoreProtectionPayloads,
  rulesetDrift,
  type GhResult,
} from '../../packages/coordinator/settings';
import { tempDir } from './helpers';

const ROOT = path.resolve(import.meta.dir, '..', '..');

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function ruleOf(ruleset: any, type: string): any {
  return ruleset.rules.find((rule: any) => rule.type === type);
}

function fakeGh(handler: (args: string[], input?: string) => GhResult) {
  const calls: Array<{ args: string[]; input?: string }> = [];
  const runner = (args: string[], input?: string): GhResult => {
    calls.push(input === undefined ? { args } : { args, input });
    return handler(args, input);
  };
  return { runner, calls };
}

describe('v5 ruleset and merge-queue tooling (C4)', () => {
  test('v5 ruleset template matches PLAN 8.2: no bypass, CI gate pinned to Actions, ALLGREEN squash queue', () => {
    expect(V5_RULESET.name).toBe('v5-main');
    expect(V5_RULESET.target).toBe('branch');
    expect(V5_RULESET.enforcement).toBe('active');
    expect(V5_RULESET.conditions).toEqual({ ref_name: { include: ['refs/heads/main'], exclude: [] } });
    expect(V5_RULESET.bypass_actors).toEqual([]);
    expect(V5_RULESET.rules.map((rule) => rule.type)).toEqual([
      'deletion',
      'non_fast_forward',
      'pull_request',
      'required_status_checks',
      'merge_queue',
    ]);

    const pr = ruleOf(V5_RULESET, 'pull_request').parameters;
    expect(pr.required_approving_review_count).toBe(0);
    expect(pr.allowed_merge_methods).toEqual(['squash']);
    expect(pr.dismiss_stale_reviews_on_push).toBe(false);
    expect(pr.require_code_owner_review).toBe(false);

    const checks = ruleOf(V5_RULESET, 'required_status_checks').parameters;
    expect(checks.strict_required_status_checks_policy).toBe(false);
    expect(checks.required_status_checks).toEqual([{ context: V5_CHECK_NAME, integration_id: ACTIONS_INTEGRATION_ID }]);
    expect(V5_CHECK_NAME).toBe('CI gate');
    expect(ACTIONS_INTEGRATION_ID).toBe(15368);

    const queue = ruleOf(V5_RULESET, 'merge_queue').parameters;
    expect(queue).toEqual({
      merge_method: 'SQUASH',
      grouping_strategy: 'ALLGREEN',
      min_entries_to_merge: 1,
      max_entries_to_merge: 5,
      max_entries_to_build: 2,
      min_entries_to_merge_wait_minutes: 0,
      check_response_timeout_minutes: 30,
    });
  });

  test('ruleset drift: a read-back with extra fields matches; bypass, check, queue, or extra rules are drift', () => {
    const readBack = { id: 30078566, source_type: 'Repository', source: LIVE_REPO, node_id: 'RRS_x', ...clone(V5_RULESET) };
    expect(rulesetDrift(readBack)).toEqual([]);
    expect(rulesetDrift(null)).toEqual(['ruleset is missing or not an object']);

    const bypass = clone(readBack);
    bypass.bypass_actors = [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }];
    expect(rulesetDrift(bypass).some((line) => line.includes('bypass_actors'))).toBe(true);

    const wrongCheck = clone(readBack);
    ruleOf(wrongCheck, 'required_status_checks').parameters.required_status_checks[0].context = 'PR check';
    expect(rulesetDrift(wrongCheck)).toContain('rules.required_status_checks.parameters.required_status_checks[0].context: expected "CI gate", found "PR check"');

    const wrongIntegration = clone(readBack);
    ruleOf(wrongIntegration, 'required_status_checks').parameters.required_status_checks[0].integration_id = 1;
    expect(rulesetDrift(wrongIntegration).some((line) => line.includes('integration_id'))).toBe(true);

    const wrongQueue = clone(readBack);
    ruleOf(wrongQueue, 'merge_queue').parameters.grouping_strategy = 'HEADGREEN';
    expect(rulesetDrift(wrongQueue).some((line) => line.includes('grouping_strategy'))).toBe(true);

    const noQueue = clone(readBack);
    noQueue.rules = noQueue.rules.filter((rule: any) => rule.type !== 'merge_queue');
    expect(rulesetDrift(noQueue)).toContain('rules.merge_queue: missing');

    const extra = clone(readBack);
    extra.rules.push({ type: 'required_linear_history' });
    expect(rulesetDrift(extra)).toContain('rules.required_linear_history: unexpected extra rule');

    const disabled = clone(readBack);
    disabled.enforcement = 'disabled';
    expect(rulesetDrift(disabled)).toContain('enforcement: expected "active", found "disabled"');

    const wrongRef = clone(readBack);
    wrongRef.conditions.ref_name.include = ['refs/heads/*'];
    expect(rulesetDrift(wrongRef).some((line) => line.includes('conditions.ref_name.include'))).toBe(true);

    const wrongSquash = clone(readBack);
    ruleOf(wrongSquash, 'pull_request').parameters.allowed_merge_methods = ['squash', 'merge'];
    expect(rulesetDrift(wrongSquash).some((line) => line.includes('allowed_merge_methods'))).toBe(true);
  });

  test('repo settings drift keeps allow_auto_merge false and default branch main', () => {
    expect(repoSettingsDrift({ allow_auto_merge: false, default_branch: 'main' })).toEqual([]);
    expect(repoSettingsDrift({ allow_auto_merge: true, default_branch: 'main' })).toEqual(['allow_auto_merge must be false (found true)']);
    expect(repoSettingsDrift({ allow_auto_merge: false, default_branch: 'master' })).toEqual(['default_branch must be main (found master)']);
    expect(repoSettingsDrift(null)).toEqual(['repository settings are missing']);
  });

  test('live repo apply, delete, and restore are refused unless allowLive is explicit; preview marks it blocked', () => {
    const preview = buildRulesetApplyPreview(LIVE_REPO);
    expect(preview).toMatchObject({ repo: LIVE_REPO, live: true, blocked: true });
    expect(preview.reason).toContain('before C7');
    expect(buildRulesetApplyPreview('COG-Projects/v5-spike')).toMatchObject({ live: false, blocked: false, reason: null });

    const gh = fakeGh(() => ({ status: 201, stdout: JSON.stringify({ id: 42, name: 'v5-main' }), stderr: '' }));
    expect(() => applyRuleset(gh.runner, LIVE_REPO)).toThrow(/refusing to apply a ruleset to the live repo/);
    expect(gh.calls.length).toBe(0);
    expect(() => applyRuleset(gh.runner, LIVE_REPO, { allowLive: true })).not.toThrow();
    expect(gh.calls[0]!.args).toEqual(['api', '--method', 'POST', `repos/${LIVE_REPO}/rulesets`, '--input', '-']);
    expect(JSON.parse(gh.calls[0]!.input!)).toEqual(clone(V5_RULESET));
    expect(applyRuleset(gh.runner, 'COG-Projects/v5-spike')).toMatchObject({ id: 42 });

    const del = fakeGh(() => ({ status: 204, stdout: '', stderr: '' }));
    expect(() => deleteClassicProtection(del.runner, LIVE_REPO, ['main', 'workflow/v4'])).toThrow(/refusing to delete/);
    expect(del.calls.length).toBe(0);
    expect(deleteClassicProtection(del.runner, 'COG-Projects/v5-spike', ['main', 'workflow/v4']).map((item) => item.status)).toEqual([204, 204]);

    const saved = { branches: { main: { enforce_admins: { enabled: true } }, 'workflow/v4': { enforce_admins: { enabled: false } }, missing: null } };
    const restore = fakeGh(() => ({ status: 200, stdout: '{}', stderr: '' }));
    expect(() => restoreProtectionPayloads(restore.runner, LIVE_REPO, saved)).toThrow(/refusing to restore/);
    expect(restore.calls.length).toBe(0);
    expect(restoreProtectionPayloads(restore.runner, 'COG-Projects/v5-spike', saved)).toEqual([
      { branch: 'main', restored: true },
      { branch: 'workflow/v4', restored: true },
      { branch: 'missing', restored: false },
    ]);
    expect(JSON.parse(restore.calls[0]!.input!)).toEqual({ enforce_admins: { enabled: true } });
  });

  test('captureProtectionPayloads saves exact main and workflow/v4 payloads and handles 404 as null', () => {
    const gh = fakeGh((args) => {
      if (args[1]?.endsWith('/branches/main/protection')) {
        return { status: 0, stdout: JSON.stringify({ enforce_admins: { enabled: true }, required_status_checks: { contexts: ['PR check', 'E2E smoke'] } }), stderr: '' };
      }
      return { status: 404, stdout: '{"message":"Branch not protected"}', stderr: '' };
    });
    const saved = captureProtectionPayloads(gh.runner, LIVE_REPO, ['main', 'workflow/v4'], 1234);
    expect(saved).toEqual({
      repo: LIVE_REPO,
      captured_at: 1234,
      branches: {
        main: { enforce_admins: { enabled: true }, required_status_checks: { contexts: ['PR check', 'E2E smoke'] } },
        'workflow/v4': null,
      },
    });
    const failing = fakeGh(() => ({ status: 500, stdout: '', stderr: 'server error' }));
    expect(() => captureProtectionPayloads(failing.runner, LIVE_REPO, ['main'])).toThrow(/could not capture protection/);
  });

  test('CLI ruleset plan is read-only and ruleset drift reports exact differences', () => {
    const dir = tempDir('v5-ruleset-cli-');
    const run = (args: string[]) =>
      spawnSync(process.execPath, ['packages/coordinator/cli.ts', ...args], { cwd: ROOT, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
    const plan = run(['ruleset', 'plan']);
    expect(plan.status).toBe(0);
    const parsed = JSON.parse(plan.stdout);
    expect(parsed.live_repo).toBe(LIVE_REPO);
    expect(parsed.live_preview.blocked).toBe(true);
    expect(parsed.ruleset.name).toBe('v5-main');
    expect(parsed.ruleset.bypass_actors).toEqual([]);

    const good = path.join(dir, 'good.json');
    writeFileSync(good, JSON.stringify({ id: 1, ...clone(V5_RULESET) }));
    expect(run(['ruleset', 'drift', '--current', good]).status).toBe(0);

    const bad = clone(V5_RULESET);
    bad.enforcement = 'disabled';
    const badPath = path.join(dir, 'bad.json');
    writeFileSync(badPath, JSON.stringify(bad));
    const drift = run(['ruleset', 'drift', '--current', badPath]);
    expect(drift.status).toBe(1);
    const report = JSON.parse(drift.stdout);
    expect(report.ok).toBe(false);
    expect(report.ruleset_drift).toContain('enforcement: expected "active", found "disabled"');

    const repoSettings = path.join(dir, 'repo.json');
    writeFileSync(repoSettings, JSON.stringify({ allow_auto_merge: true, default_branch: 'main' }));
    const driftRepo = run(['ruleset', 'drift', '--current', good, '--repo-settings', repoSettings]);
    expect(driftRepo.status).toBe(1);
    expect(JSON.parse(driftRepo.stdout).repo_settings_drift).toEqual(['allow_auto_merge must be false (found true)']);
  });
});
