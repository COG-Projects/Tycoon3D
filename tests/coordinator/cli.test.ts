import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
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
  });
});
