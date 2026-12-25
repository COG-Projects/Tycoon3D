import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { Coordinator } from '../../packages/coordinator/core';
import { manifestDigest, sha256Hex } from '../../packages/coordinator/paths';
import { GitFixture, makeEnv, seedManifest, tempDir } from './helpers';

const ROOT = path.resolve(import.meta.dir, '..', '..');

function runCli(args: string[]) {
  return spawnSync(process.execPath, ['packages/coordinator/cli.ts', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: 30_000,
  });
}

describe('v5 coordinator admin CLI (C2)', () => {
  test('slot-token add, rotate, revoke; hashes only in the DB; Coordinator authenticates', () => {
    const dir = tempDir('v5-cli-');
    const dbPath = path.join(dir, 'coordinator.db');
    const add = runCli(['slot-token', 'add', '--db', dbPath, '--slot', 'agent-a1', '--role', 'worker']);
    expect(add.status).toBe(0);
    const added = JSON.parse(add.stdout);
    expect(added.ok).toBe(true);
    expect(added.token).toMatch(/^v5_/);
    expect(added.token_epoch).toBe(1);

    const db = new Database(dbPath, { readonly: true });
    const row = db.query('SELECT token_hash, role FROM slots WHERE id = ?').get('agent-a1') as { token_hash: string; role: string };
    expect(row.role).toBe('worker');
    expect(row.token_hash).toBe(sha256Hex(added.token));
    expect(row.token_hash).not.toContain(added.token);
    db.close();

    const coordinator = new Coordinator({ dbPath, instanceId: 'cli-test' });
    expect(coordinator.authenticate(added.token)?.id).toBe('agent-a1');
    expect(coordinator.authenticate('v5_wrong-token-value-0000')).toBeNull();

    const rotate = runCli(['slot-token', 'rotate', '--db', dbPath, '--slot', 'agent-a1']);
    expect(rotate.status).toBe(0);
    const rotated = JSON.parse(rotate.stdout);
    expect(rotated.token).not.toBe(added.token);
    expect(rotated.token_epoch).toBe(2);
    expect(coordinator.authenticate(added.token)).toBeNull();
    expect(coordinator.authenticate(rotated.token)?.id).toBe('agent-a1');

    const revoke = runCli(['slot-token', 'revoke', '--db', dbPath, '--slot', 'agent-a1']);
    expect(revoke.status).toBe(0);
    expect(coordinator.authenticate(rotated.token)).toBeNull();

    const duplicate = runCli(['slot-token', 'add', '--db', dbPath, '--slot', 'agent-a1', '--role', 'worker']);
    expect(duplicate.status).toBe(1);
    expect(JSON.parse(duplicate.stderr).ok).toBe(false);

    const doctor = runCli(['doctor', '--db', dbPath]);
    expect(doctor.status).toBe(0);
    const report = JSON.parse(doctor.stdout);
    expect(report.ok).toBe(true);
    expect(report.report.coordinator.holder).toBe('cli-test');
    expect(report.report.coordinator.epoch).toBe(coordinator.epoch);
    expect(report.report.issues).toEqual([]);
    coordinator.close();
  });

  test('gate-approve hashes protected files only, needs a drain window, and takeover works after close', () => {
    const fx = new GitFixture();
    mkdirSync(path.join(fx.dir, '.github', 'workflows'), { recursive: true });
    fx.commitFile('package.json', '{"name":"fixture"}\n');
    fx.commitFile('.github/workflows/ci.yml', 'name: CI\n');
    fx.commitFile('scripts/check.ts', 'export const check = 1;\n');
    fx.commitFile('src/x.ts', 'export const x = 1;\n');
    const dir = tempDir('v5-cli-gate-');
    const dbPath = path.join(dir, 'coordinator.db');
    const approve = runCli(['gate-approve', '--db', dbPath, '--dir', fx.dir, '--by', 'owner']);
    expect(approve.status).toBe(0);
    const approved = JSON.parse(approve.stdout);
    const expectedFiles: Record<string, string> = {};
    for (const rel of ['package.json', '.github/workflows/ci.yml', 'scripts/check.ts']) {
      expectedFiles[rel] = sha256Hex(readFileSync(path.join(fx.dir, rel)));
    }
    expect(approved.paths).toBe(3);
    expect(approved.digest).toBe(manifestDigest(expectedFiles));

    const env = makeEnv({ dbPath, instanceId: 'cli-gate' });
    expect(env.c.getMetaValue('gate_manifest_digest')).toBe(approved.digest);
    expect(env.c.getMetaValue('gate_manifest_status')).toBe('ok');
    expect(env.c.status().gate_manifest.paths).toBe(3);

    // Drain window required: a claimed card blocks gate-approve.
    env.c.addSlot({ id: 'w-drain', role: 'worker' });
    env.c.addCard({ id: 'DRAIN-1', scope: ['src/drain/one.ts'] });
    env.c.claimCard('w-drain', 'DRAIN-1');
    const blocked = runCli(['gate-approve', '--db', dbPath, '--dir', fx.dir, '--by', 'owner']);
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toMatch(/drain window/);
    env.c.releaseClaim('w-drain', env.c.cardView('DRAIN-1').active_claim.claim_id);

    env.c.coordinatorHeartbeat();
    env.close();
    const takeover = runCli(['takeover', '--db', dbPath, '--instance', 'cli-takeover']);
    expect(takeover.status).toBe(0);
    const taken = JSON.parse(takeover.stdout);
    expect(taken.ok).toBe(true);
    expect(taken.epoch).toBe(env.c.epoch + 1);
  }, 30_000);

  test('cards verify and report use the golden lock and baseline; lock --write refuses frozen changes', () => {
    // Keep the C3 baseline counts stable after pool sync adds cards: mark cards
    // outside the 408-card baseline snapshot as accepted for this report only.
    const baseline = JSON.parse(readFileSync(path.join(ROOT, 'docs/workflow-v5/import-baseline.json'), 'utf8')) as { tasks: Record<string, string> };
    for (const file of readdirSync(path.join(ROOT, 'docs/backlog'))) {
      if (!file.endsWith('.md')) continue;
      const id = file.slice(0, -3);
      if (!(id in baseline.tasks)) baseline.tasks[id] = 'accepted';
    }
    const statePath = path.join(tempDir('v5-cards-state-'), 'state.json');
    writeFileSync(statePath, JSON.stringify(baseline), 'utf8');
    const lockCount = (JSON.parse(readFileSync(path.join(ROOT, 'docs/workflow-v5/cards.lock.json'), 'utf8')) as { card_count: number }).card_count;
    const verify = runCli([
      'cards', 'verify', '--dir', 'docs/backlog', '--lock', 'docs/workflow-v5/cards.lock.json',
      '--state', statePath, '--git-dir', '.',
    ]);
    expect(verify.status).toBe(0);
    const verified = JSON.parse(verify.stdout);
    expect(verified.ok).toBe(true);
    expect(verified.card_count).toBe(lockCount);
    expect(verified.lock_matches).toBe(true);
    expect(verified.lock_diffs).toEqual([]);
    expect(verified.frozen).toEqual([]);
    expect(verified.duplicate_case_tracked).toEqual([]);
    // Authoring issue counts depend on the live tracked-file list (new files under a card
    // glob add GLOB_ON_EXISTING_DIR), so assert invariants and known baseline sets.
    expect(verified.authoring.open_issue_count).toBe(verified.authoring.open_issues.length);
    expect(verified.authoring.open_issue_count).toBeGreaterThanOrEqual(67);
    expect(
      verified.authoring.open_issues.every(
        (issue: { card_id: string }) => issue.card_id in baseline.tasks && baseline.tasks[issue.card_id] !== 'accepted',
      ),
    ).toBe(true);
    expect(
      verified.authoring.wide_open.map((entry: { card_id: string }) => entry.card_id).sort(),
    ).toEqual(
      expect.arrayContaining([
        'AUD-045',
        'FLT-042',
        'FLT-043',
        'FLT-044',
        'FND-055',
        'QA-057',
        'UI-047',
      ]),
    );
    expect(
      verified.authoring.wide_open.every((entry: { covered_files: number }) => entry.covered_files > 20),
    ).toBe(true);
    expect(verified.authoring.forbidden_globs_open.map((entry: { card_id: string }) => entry.card_id)).toEqual(
      expect.arrayContaining([
        'AUD-045',
        'FLT-042',
        'FLT-043',
        'FLT-044',
        'FND-055',
        'QA-054',
        'QA-055',
        'QA-056',
        'QA-057',
        'RIV-017',
        'UI-047',
      ]),
    );
    expect(verified.authoring.protected_scope_open.length).toBe(5);
    // --strict fails while open cards have authoring issues (reported, not auto-fixed).
    const strict = runCli([
      'cards', 'verify', '--dir', 'docs/backlog', '--lock', 'docs/workflow-v5/cards.lock.json',
      '--state', statePath, '--git-dir', '.', '--strict',
    ]);
    expect(strict.status).toBe(1);
    expect(JSON.parse(strict.stdout).ok).toBe(false);

    const report = runCli(['cards', 'report', '--dir', 'docs/backlog', '--state', statePath, '--git-dir', '.']);
    expect(report.status).toBe(0);
    const reported = JSON.parse(report.stdout).report;
    expect(reported.counts.open).toBe(39);
    expect(reported.counts.integration_open).toBe(36);
    expect(reported.counts.overlapping_open_pairs).toBe(189);
    expect(reported.counts.overlapping_ready_ready_pairs).toBe(120);
    expect(reported.counts.max_independent_ready).toBe(14);

    // Temp backlog: lock --write works for a new lock, then refuses edits to accepted/active cards.
    const dir = tempDir('v5-cards-cli-');
    writeFileSync(path.join(dir, 'AUD-001.md'), readFileSync(path.join(ROOT, 'docs/backlog/AUD-001.md'), 'utf8'));
    writeFileSync(path.join(dir, 'AUD-045.md'), readFileSync(path.join(ROOT, 'docs/backlog/AUD-045.md'), 'utf8'));
    const lockPath = path.join(dir, 'cards.lock.json');
    const baseArgs = ['cards', 'lock', '--dir', dir, '--lock', lockPath, '--state', 'docs/workflow-v5/import-baseline.json', '--git-dir', '.'];
    const initial = runCli(baseArgs);
    expect(initial.status).toBe(0);
    expect(JSON.parse(initial.stdout).written).toBe(false);
    const written = runCli([...baseArgs, '--write']);
    expect(written.status).toBe(0);
    expect(JSON.parse(written.stdout).written).toBe(true);
    const goodLock = readFileSync(lockPath, 'utf8');

    // Edit the accepted card AUD-001: refused, lock file unchanged.
    writeFileSync(path.join(dir, 'AUD-001.md'), `${readFileSync(path.join(dir, 'AUD-001.md'), 'utf8')}\n<!-- edit -->\n`, 'utf8');
    const refused = runCli([...baseArgs, '--write']);
    expect(refused.status).toBe(1);
    const refusedBody = JSON.parse(refused.stdout);
    expect(refusedBody.ok).toBe(false);
    expect(refusedBody.frozen).toEqual([expect.objectContaining({ card_id: 'AUD-001', rule: 'ACCEPTED_IMMUTABLE' })]);
    expect(readFileSync(lockPath, 'utf8')).toBe(goodLock);
  }, 30_000);
});
