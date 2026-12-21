import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Coordinator } from '../../packages/coordinator/core';
import {
  BackupMonitor,
  DEFAULT_RETENTION,
  createBackup,
  parseBackupKey,
  pruneBackups,
  restoreBackup,
  startBackupLoop,
  verifyBackupFile,
  type BackupLoopEvent,
} from '../../packages/coordinator/backups';
import { makeEnv, seedManifest, seedSlots, tempDir } from './helpers';

const ROOT = path.resolve(import.meta.dir, '..', '..');

describe('v5 encrypted backups and restore drill (C4)', () => {
  test('backup is encrypted, off-host copy is verified, and restore matches integrity, row counts, and manifest digest', () => {
    const env = makeEnv();
    const slots = seedSlots(env.c);
    const digest = seedManifest(env.c);
    env.c.addCard({ id: 'BK-1', scope: ['src/backup/one.ts'], title: 'backup card' });
    const clockNow = 1_700_000_000_000;
    const dirs = {
      work: tempDir('v5-bk-work-'),
      out: tempDir('v5-bk-out-'),
      offhost: tempDir('v5-bk-offhost-'),
      repo: tempDir('v5-bk-repo-'),
    };
    const key = 'correct horse battery staple';

    const result = createBackup({
      db: env.c.db,
      workDir: dirs.work,
      outDir: dirs.out,
      offhostDir: dirs.offhost,
      key,
      repoDir: dirs.repo,
      now: clockNow,
    });
    expect(result.ok).toBe(true);
    expect(existsSync(result.file)).toBe(true);
    expect(result.offhost_file).not.toBeNull();
    expect(existsSync(result.offhost_file!)).toBe(true);
    expect(result.offhost_sha256_verified).toBe(true);
    expect(result.tables.cards).toBe(1);
    expect(result.tables.slots).toBe(7);
    expect(result.gate_manifest_digest).toBe(digest);
    expect(readdirSync(dirs.work)).toEqual([]); // temp snapshot removed

    // Encrypted at rest: no SQLite header, no plaintext card data, no passphrase.
    const raw = readFileSync(result.file, 'utf8');
    expect(raw).not.toContain('SQLite format 3');
    expect(raw).not.toContain('BK-1');
    expect(raw).not.toContain('backup card');
    expect(raw).not.toContain(key);
    const envelope = JSON.parse(raw);
    expect(envelope.alg).toBe('aes-256-gcm');
    expect(envelope.kdf.name).toBe('scrypt');
    expect(envelope.version).toBe(1);
    expect(readFileSync(result.offhost_file!, 'utf8')).toBe(raw);

    const verified = verifyBackupFile(result.file, key);
    expect(verified.ok).toBe(true);
    expect(verified.tables).toEqual(result.tables);
    expect(verified.gate_manifest_digest).toBe(digest);

    // Tampering and wrong keys fail closed.
    const tampered = JSON.parse(raw);
    const last = tampered.data.slice(-2, -1);
    tampered.data = `${tampered.data.slice(0, -2)}${last === 'A' ? 'B' : 'A'}${tampered.data.slice(-1)}`;
    const tamperedFile = path.join(dirs.out, 'tampered.t3backup');
    writeFileSync(tamperedFile, JSON.stringify(tampered));
    expect(() => verifyBackupFile(tamperedFile, key)).toThrow();
    expect(() => verifyBackupFile(result.file, 'wrong passphrase')).toThrow();
    expect(() => restoreBackup({ backupFile: result.file, key: 'wrong passphrase', targetPath: path.join(tempDir('v5-bk-bad-'), 'x.db') })).toThrow();

    // Restore drill: rotate a slot token after the backup, then restore to a fresh DB.
    const rotated = env.c.rotateSlotToken('agent-a1');
    expect(env.c.authenticate(slots.worker)).toBeNull();
    expect(env.c.authenticate(rotated.token)?.id).toBe('agent-a1');

    const targetDir = tempDir('v5-bk-restore-');
    const target = path.join(targetDir, 'restored.db');
    const restored = restoreBackup({ backupFile: result.file, key, targetPath: target });
    expect(restored.ok).toBe(true);
    expect(restored.integrity).toBe('ok');
    expect(restored.tables).toEqual(result.tables);
    expect(restored.gate_manifest_digest).toBe(digest);

    // The restored snapshot still names the old holder; starting after a disaster uses takeover.
    const drill = new Coordinator({ dbPath: target, instanceId: 'restore-drill', takeover: true });
    try {
      expect(drill.status().gate_manifest.digest).toBe(digest);
      expect(drill.status().gate_manifest.status).toBe('ok');
      expect(drill.cardView('BK-1').status).toBe('ready');
      // Tokens created after the backup fail in the restored DB; the pre-backup token still works.
      expect(drill.authenticate(rotated.token)).toBeNull();
      expect(drill.authenticate(slots.worker)?.id).toBe('agent-a1');
      expect(drill.authenticate(slots.reviewer)?.id).toBe('taskmaster-a1');
    } finally {
      drill.close();
    }
    expect(() => restoreBackup({ backupFile: result.file, key, targetPath: target })).toThrow(/exists/);
    expect(restoreBackup({ backupFile: result.file, key, targetPath: target, overwrite: true }).ok).toBe(true);

    // Backups must never live inside the repo.
    expect(() =>
      createBackup({ db: env.c.db, workDir: dirs.work, outDir: path.join(dirs.repo, 'backups'), key, repoDir: dirs.repo }),
    ).toThrow(/never be stored in the repo/);
    env.close();
  });

  test('raw 32-byte backup keys work and a wrong raw key fails', () => {
    const env = makeEnv();
    seedManifest(env.c);
    const rawKey = Buffer.alloc(32, 7);
    const result = createBackup({
      db: env.c.db,
      workDir: tempDir('v5-bk-work-'),
      outDir: tempDir('v5-bk-out-'),
      key: rawKey,
      now: 1_700_000_000_000,
    });
    expect(JSON.parse(readFileSync(result.file, 'utf8')).kdf).toEqual({ name: 'raw' });
    expect(verifyBackupFile(result.file, Buffer.from(rawKey)).ok).toBe(true);
    expect(() => verifyBackupFile(result.file, Buffer.alloc(32, 8))).toThrow();
    expect(parseBackupKey(`${rawKey.toString('base64')}\n`)).toEqual(rawKey);
    expect(parseBackupKey('a passphrase\n')).toBe('a passphrase');
    env.close();
  });

  test('retention keeps 24 hourly + 7 daily copies and prunes older backups', () => {
    const hour = 3_600_000;
    const day = 86_400_000;
    const base = day * 20_000; // aligned to a UTC day boundary
    const hourlyDir = tempDir('v5-retain-hourly-');
    for (let i = 0; i < 30; i += 1) {
      writeFileSync(path.join(hourlyDir, `tycoon3d-${base - i * hour}-h${i}.t3backup`), 'x');
    }
    writeFileSync(path.join(hourlyDir, `tycoon3d-${base - 8 * day}-old.t3backup`), 'x');
    const removedHourly = pruneBackups([hourlyDir], { hourly: 24, daily: 7 }, base);
    expect(removedHourly.length).toBe(6); // 5 hourly outside the window plus the 8-day-old file
    expect(readdirSync(hourlyDir).length).toBe(25); // 24 hourly + previous-day newest from the 7-day retention

    const dailyDir = tempDir('v5-retain-daily-');
    for (let d = 0; d < 10; d += 1) {
      writeFileSync(path.join(dailyDir, `tycoon3d-${day * 20_000 - d * day}-d${d}.t3backup`), 'x');
    }
    const removedDaily = pruneBackups([dailyDir], { hourly: 24, daily: 7 }, day * 20_000);
    expect(removedDaily.length).toBe(3);
    expect(readdirSync(dailyDir).sort()).toEqual([0, 1, 2, 3, 4, 5, 6].map((d) => `tycoon3d-${day * 20_000 - d * day}-d${d}.t3backup`).sort());
  });

  test('missed backup monitor alerts after 3 consecutive misses and resets on success', () => {
    const monitor = new BackupMonitor();
    expect(monitor.state()).toEqual({ last_success_at: null, consecutive_misses: 0, alert: false });
    expect(monitor.recordMiss(1).alert).toBe(false);
    expect(monitor.recordMiss(2).alert).toBe(false);
    expect(monitor.recordMiss(3)).toEqual({ last_success_at: null, consecutive_misses: 3, alert: true });
    expect(monitor.recordSuccess(4)).toEqual({ last_success_at: 4, consecutive_misses: 0, alert: false });
    expect(monitor.recordMiss(5).alert).toBe(false);
  });

  test('CLI backup create, verify, and restore never print the key or token', () => {
    const dir = tempDir('v5-bk-cli-');
    const dbPath = path.join(dir, 'coordinator.db');
    const env = makeEnv({ dbPath });
    seedManifest(env.c);
    env.c.addSlot({ id: 'agent-cli', role: 'worker' });
    env.close();

    const keyFile = path.join(tempDir('v5-bk-key-'), 'backup.key');
    const passphrase = 'cli backup passphrase 123';
    writeFileSync(keyFile, `${passphrase}\n`);
    const outDir = path.join(dir, 'out');
    const offhostDir = path.join(dir, 'offhost');
    const workDir = path.join(dir, 'work');
    const run = (args: string[]) =>
      spawnSync(process.execPath, ['packages/coordinator/cli.ts', ...args], { cwd: ROOT, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });

    const created = run(['backup', 'create', '--db', dbPath, '--work-dir', workDir, '--out-dir', outDir, '--offhost', offhostDir, '--key-file', keyFile]);
    expect(created.status).toBe(0);
    const info = JSON.parse(created.stdout);
    expect(info.ok).toBe(true);
    expect(info.offhost_sha256_verified).toBe(true);
    expect(created.stdout).not.toContain(passphrase);
    expect(created.stderr).not.toContain(passphrase);

    const verified = run(['backup', 'verify', '--backup', info.file, '--key-file', keyFile]);
    expect(verified.status).toBe(0);
    expect(JSON.parse(verified.stdout).ok).toBe(true);

    const target = path.join(dir, 'restored.db');
    const restored = run(['backup', 'restore', '--backup', info.file, '--target', target, '--key-file', keyFile]);
    expect(restored.status).toBe(0);
    const restoredInfo = JSON.parse(restored.stdout);
    expect(restoredInfo.ok).toBe(true);
    expect(restoredInfo.integrity).toBe('ok');
    expect(restoredInfo.tables.cards).toBe(0);
    expect(restoredInfo.tables.slots).toBe(1);
  });

  test('default retention keeps 1 copy per day for 7 days and the backup loop backs up, verifies and alerts after 3 misses', () => {
    expect(DEFAULT_RETENTION).toEqual({ hourly: 0, daily: 7 });
    const day = 86_400_000;
    const now = 1_700_000_000_000;
    const dayStart = Math.floor(now / day) * day;
    const dir = tempDir('v5-retain-default-');
    const name = (i: number) => `tycoon3d-${dayStart - i * day + 60_000}-d${i}.t3backup`;
    for (let i = 0; i < 10; i++) writeFileSync(path.join(dir, name(i)), 'x');
    pruneBackups([dir], DEFAULT_RETENTION, now);
    expect(readdirSync(dir).length).toBe(7);
    expect(readdirSync(dir)).toContain(name(0));
    expect(readdirSync(dir)).not.toContain(name(7));

    const dbPath = path.join(tempDir('v5-loop-db-'), 'coordinator.db');
    const env = makeEnv({ dbPath });
    seedManifest(env.c);
    env.c.addCard({ id: 'BK-2', scope: ['src/backup/two.ts'], title: 'loop card' });
    const keyDir = tempDir('v5-loop-key-');
    const keyFile = path.join(keyDir, 'backup.key');
    writeFileSync(keyFile, 'correct horse battery staple');
    const outDir = path.join(tempDir('v5-loop-out-'), 'backups');
    const offhostDir = path.join(tempDir('v5-loop-offhost-'), 'backups');
    const events: BackupLoopEvent[] = [];
    const loop = startBackupLoop({
      dbPath,
      keyFile,
      outDir,
      offhostDir,
      workDir: path.join(keyDir, 'work'),
      onResult: (event) => events.push(event),
    });
    loop.runOnce();
    loop.stop();
    expect(events.length).toBe(1);
    expect(events[0]!.ok).toBe(true);
    expect(events[0]!.backup?.offhost_sha256_verified).toBe(true);
    expect(events[0]!.backup?.tables.cards).toBe(1);
    expect(events[0]!.state.consecutive_misses).toBe(0);
    expect(readdirSync(outDir).length).toBe(1);
    expect(readdirSync(offhostDir).length).toBe(1);

    const missEvents: BackupLoopEvent[] = [];
    const bad = startBackupLoop({
      dbPath,
      keyFile: path.join(keyDir, 'missing.key'),
      outDir,
      workDir: path.join(keyDir, 'work2'),
      onResult: (event) => missEvents.push(event),
    });
    bad.runOnce();
    bad.runOnce();
    bad.runOnce();
    bad.stop();
    expect(missEvents.length).toBe(3);
    expect(missEvents.every((e) => !e.ok && e.error !== null)).toBe(true);
    expect(missEvents[2]!.state.consecutive_misses).toBe(3);
    expect(missEvents[2]!.state.alert).toBe(true);
    env.c.close();
  });
});
