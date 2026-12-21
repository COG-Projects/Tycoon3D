import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  desiredProtection,
  parseGithubProtectArgs,
  protectionDrift,
  runGithubProtectCli,
  type GhResult,
  type GhRunner,
} from '../../scripts/github-protect';
import { REQUIRED_CHECKS } from '../../packages/board/policy';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

interface FakeGh {
  calls: Array<{ args: string[]; input?: string }>;
  runner: GhRunner;
}

function ok(stdout = '{}'): GhResult {
  return { status: 0, stdout, stderr: '' };
}

function fail(stderr: string, status = 1): GhResult {
  return { status, stdout: '', stderr };
}

function matchingProtection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    required_status_checks: { strict: true, contexts: [...REQUIRED_CHECKS] },
    required_pull_request_reviews: { required_approving_review_count: 0 },
    enforce_admins: { enabled: true },
    allow_force_pushes: { enabled: false },
    allow_deletions: { enabled: false },
    restrictions: null,
    ...overrides,
  };
}

function fakeGh(initial: Record<string, unknown> | null, options: { putStatus?: number; ignorePut?: boolean } = {}): FakeGh {
  let current = initial;
  const calls: Array<{ args: string[]; input?: string }> = [];
  const runner: GhRunner = (args, input) => {
    calls.push(input === undefined ? { args } : { args, input });
    if (args[0] !== 'api') return fail(`unexpected command: ${args.join(' ')}`);
    const endpoint = args.find((arg) => arg.includes('/protection')) ?? '';
    if (args.includes('--method') && args[args.indexOf('--method') + 1] === 'PUT') {
      if ((options.putStatus ?? 0) !== 0) return fail('HTTP 403: Forbidden', options.putStatus);
      if (!options.ignorePut) current = JSON.parse(input ?? '{}') as Record<string, unknown>;
      return ok('{}');
    }
    if (!endpoint) return fail('missing protection endpoint');
    if (current === null) return fail('HTTP 404: Branch not protected', 1);
    return ok(JSON.stringify(current));
  };
  return { calls, runner };
}

const TEST_REPO = 'CrimsonOnGit/Tycoon3D';

function quietProtect(argv: string[], ghRunner: GhRunner, extra: { branch?: string; repo?: string } = {}): { code: number; stdout: string; stderr: string } {
  const logs: string[] = [];
  const errors: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...args: unknown[]) => logs.push(args.join(' '));
  console.error = (...args: unknown[]) => errors.push(args.join(' '));
  try {
    const code = runGithubProtectCli(argv, { ghRunner, repo: extra.repo ?? TEST_REPO, ...(extra.branch ? { branch: extra.branch } : {}) });
    return { code, stdout: logs.join('\n'), stderr: errors.join('\n') };
  } finally {
    console.log = log;
    console.error = error;
  }
}

describe('github:protect branch protection helper (FND-053)', () => {
  test('parses flags and rejects unknown branches and options', () => {
    expect(parseGithubProtectArgs([])).toEqual({ check: false, branch: 'main' });
    expect(parseGithubProtectArgs(['--check', '--branch', 'workflow/v4', '--repo', 'Owner/Repo'])).toEqual({
      check: true,
      branch: 'workflow/v4',
      repo: 'Owner/Repo',
    });
    expect(parseGithubProtectArgs(['--branch=main'])).toEqual({ check: false, branch: 'main' });
    expect(() => parseGithubProtectArgs(['--branch', 'feature/x'])).toThrow(/main or workflow\/v4/);
    expect(() => parseGithubProtectArgs(['--branch'])).toThrow(/Missing value/);
    expect(() => parseGithubProtectArgs(['--bogus'])).toThrow(/Unknown option/);
  });

  test('desired payload requires PRs, 0 approvals, policy checks, enforce_admins and blocks force-push and deletion', () => {
    const desired = desiredProtection();
    expect(desired.required_pull_request_reviews.required_approving_review_count).toBe(0);
    expect(desired.required_status_checks.contexts).toEqual(['PR check', 'E2E smoke']);
    expect(desired.required_status_checks.contexts).toEqual([...REQUIRED_CHECKS]);
    expect(desired.enforce_admins).toBe(true);
    expect(desired.allow_force_pushes).toBe(false);
    expect(desired.allow_deletions).toBe(false);
    expect(protectionDrift(matchingProtection(), desired)).toEqual([]);
  });

  test('protectionDrift names each missing rule', () => {
    expect(protectionDrift(null)).toEqual(['branch protection is not configured']);
    expect(protectionDrift(matchingProtection({ required_pull_request_reviews: null })).join('\n')).toMatch(/pull requests are not required/);
    expect(protectionDrift(matchingProtection({ required_pull_request_reviews: { required_approving_review_count: 2 } })).join('\n')).toMatch(/approvals must be 0/);
    expect(protectionDrift(matchingProtection({ required_status_checks: { strict: false, contexts: ['PR check'] } })).join('\n')).toMatch(/required check is missing: E2E smoke/);
    expect(protectionDrift(matchingProtection({ enforce_admins: { enabled: false } })).join('\n')).toMatch(/enforce_admins must be true/);
    expect(protectionDrift(matchingProtection({ enforce_admins: false })).join('\n')).toMatch(/enforce_admins must be true/);
    expect(protectionDrift({ ...matchingProtection(), enforce_admins: undefined }).join('\n')).toMatch(/enforce_admins must be true/);
    expect(protectionDrift(matchingProtection({ allow_force_pushes: { enabled: true } })).join('\n')).toMatch(/force pushes are not blocked/);
    expect(protectionDrift(matchingProtection({ allow_deletions: { enabled: true } })).join('\n')).toMatch(/branch deletion is not blocked/);
  });

  test('default repo is the COG-Projects org repo and the helper warns not to apply before C7', () => {
    const gh = fakeGh(matchingProtection());
    const savedRepository = process.env.GITHUB_REPOSITORY;
    delete process.env.GITHUB_REPOSITORY;
    try {
      const code = runGithubProtectCli(['--check'], { ghRunner: gh.runner, quiet: true });
      expect(code).toBe(0);
    } finally {
      if (savedRepository === undefined) delete process.env.GITHUB_REPOSITORY;
      else process.env.GITHUB_REPOSITORY = savedRepository;
    }
    expect(gh.calls[0].args).toEqual(['api', 'repos/COG-Projects/Tycoon3D/branches/main/protection']);

    const help = quietProtect(['--help'], gh.runner);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('COG-Projects/Tycoon3D');
    expect(help.stdout).toMatch(/DO NOT APPLY during Phase 0 or C1/);
    expect(help.stdout).toMatch(/C7 cutover/);
  });

  test('--check exits 0 when protection matches and non-zero when it differs', () => {
    const good = fakeGh(matchingProtection());
    const pass = quietProtect(['--check'], good.runner);
    expect(pass.code).toBe(0);
    expect(pass.stdout).toContain('Branch protection OK for main');
    expect(good.calls[0].args).toEqual(['api', 'repos/CrimsonOnGit/Tycoon3D/branches/main/protection']);

    const branchGood = fakeGh(matchingProtection());
    const workflow = quietProtect(['--check', '--branch', 'workflow/v4'], branchGood.runner);
    expect(workflow.code).toBe(0);
    expect(branchGood.calls[0].args[1]).toBe('repos/CrimsonOnGit/Tycoon3D/branches/workflow/v4/protection');

    const drift = fakeGh(matchingProtection({ required_status_checks: { strict: true, contexts: ['PR check'] }, allow_force_pushes: { enabled: true } }));
    const bad = quietProtect(['--check'], drift.runner);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('Branch protection drift on main');
    expect(bad.stderr).toContain('required check is missing: E2E smoke');
    expect(bad.stderr).toContain('force pushes are not blocked');

    const unprotected = fakeGh(null);
    const missing = quietProtect(['--check'], unprotected.runner);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toMatch(/Could not read branch protection/);
  });

  test('apply mode PUTs the desired payload and verifies the result', () => {
    const gh = fakeGh(null);
    const result = quietProtect([], gh.runner);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Applied and verified branch protection for main');
    expect(gh.calls).toHaveLength(2);
    const put = gh.calls[0];
    expect(put.args).toEqual([
      'api',
      '--method',
      'PUT',
      'repos/CrimsonOnGit/Tycoon3D/branches/main/protection',
      '--input',
      '-',
    ]);
    const payload = JSON.parse(put.input ?? '{}') as ReturnType<typeof desiredProtection>;
    expect(payload.required_status_checks.contexts).toEqual(['PR check', 'E2E smoke']);
    expect(payload.required_pull_request_reviews.required_approving_review_count).toBe(0);
    expect(payload.enforce_admins).toBe(true);
    expect(payload.allow_force_pushes).toBe(false);
    expect(payload.allow_deletions).toBe(false);
    expect(gh.calls[1].args).toEqual(['api', 'repos/CrimsonOnGit/Tycoon3D/branches/main/protection']);

    const again = quietProtect([], gh.runner);
    expect(again.code).toBe(0);
  });

  test('apply reports PUT failure and post-apply drift as non-zero', () => {
    const putFail = fakeGh(null, { putStatus: 2 });
    const failed = quietProtect([], putFail.runner);
    expect(failed.code).toBe(1);
    expect(failed.stderr).toMatch(/Could not apply branch protection to main/);

    const drifted = fakeGh(matchingProtection({ allow_deletions: { enabled: true } }), { ignorePut: true });
    const drift = quietProtect([], drifted.runner);
    expect(drift.code).toBe(1);
    expect(drift.stderr).toMatch(/still differs after apply/);
    expect(drift.stderr).toContain('branch deletion is not blocked');
  });

  test('package.json defines github:protect and ci.yml matches REQUIRED_CHECKS on main and workflow/v4', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['github:protect']).toBe('bun scripts/github-protect.ts');

    const ci = readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const prSection = ci.slice(ci.indexOf('pull_request:'), ci.indexOf('workflow_dispatch:'));
    expect(prSection).toContain('branches: [main, workflow/v4]');
    const prJob = ci.slice(ci.indexOf('  pr-check:'), ci.indexOf('  full-check:'));
    expect(prJob).toContain('name: PR check');
    expect(prJob).toContain('run: bun run ci:scope');
    expect(prJob).toContain('run: bun run check');
    expect(prJob.indexOf('run: bun run ci:scope')).toBeLessThan(prJob.indexOf('run: bun run check'));
    expect(prJob).not.toContain('check:fast');
    const e2eJob = ci.slice(ci.indexOf('  e2e-smoke:'));
    expect(e2eJob).toContain('name: E2E smoke');
    expect(e2eJob).toContain('run: bun run test:e2e');

    const jobNames = [...ci.matchAll(/^    name: (.+)$/gm)].map((match) => match[1].trim());
    for (const check of REQUIRED_CHECKS) {
      expect(jobNames).toContain(check);
    }
  });
});
