#!/usr/bin/env bun
// Local admin CLI for the workflow v5 coordinator (no public endpoint):
//   v5 slot-token add|rotate|revoke [--token-file <path>]
//   v5 gate-approve --db <path> --dir <checkout> --by <name>
//   v5 doctor --db <path> [--dir <checkout>]
//   v5 check-gate --db <path> --dir <checkout> [--ref origin/main]
//   v5 backup create|restore|verify ... (see usage)
//   v5 ruleset plan|drift ...
//   v5 lan-cert --out-dir <dir> --host <lan-ip-or-name> [--san <extra,...>] [--days N] [--force]
//   v5 takeover --db <path> --instance <id>
//   v5 serve --db <path> --instance <id> [--host 127.0.0.1] [--port 5185] [--tls-cert <file> --tls-key <file>] [--takeover]
//            [--repo owner/name] [--app-id N --installation-id N --app-key-file <file>] [--dispatch-interval-ms N]
//            [--poll-interval-ms N] [--enqueue-interval-ms N]
//            [--backup-dir <dir> --backup-key-file <file>] [--backup-offhost-dir <dir>] [--backup-interval-ms N]
//   v5 import --db <path> --dir <backlog> [--state <state.json>] [--lock <lock>] [--git-dir <dir>] [--dry-run]
//   v5 breaker clear --db <path> [--by <actor>]
//   v5 cards lock|verify|report --dir <backlog> --lock <lock> [--state <state.json>] [--git-dir <dir>]
//   v5 worker wait|heartbeat|watch|claim|submit|release|reconcile|run --config <client.json> ... (see usage)
//   v5 reviewer wait|claim|heartbeat|packet|approve|request-changes|run|pool --config <client.json> ... (see usage)
// Run with: bun packages/coordinator/cli.ts <command> [flags]

import { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BACKUP_INTERVAL_MS, createBackup, parseBackupKey, restoreBackup, startBackupLoop, verifyBackupFile, type BackupLoop } from './backups';
import { importCards, loadCardDefinitions, statusesFromBoardState, verifyCardsLock, type AuthoringIssue } from './cards';
import { buildConflictReport } from './conflicts';
import { checkGateAgainstRef, protectedFilesFromDir } from './gate';
import { startHardenedServer } from './host';
import { generateLanCert } from './lan';
import { redactSecrets } from './redact';
import { LIVE_REPO, V5_RULESET, buildRulesetApplyPreview, repoSettingsDrift, rulesetDrift } from './settings';
import { COORDINATOR_STALE_MS, PROTOCOL_VERSION, WIP_STATES, errorBody } from './contract';
import { Coordinator } from './core';
import { createGitHubRuntime, type GitHubRuntime } from './runtime';
import { createClientFromFile } from './client';
import { parseRosterConfig, roleOfSlot, validateRosterConfig } from './roster';
import { WorkerWorktrees } from './worker';
import { WorkerLoop, resolveClaimBase } from './worker-loop';
import { ChatWorker, heartbeatWorker } from './worker-chat';
import {
  CLAIM_WATCH_MIN_MS,
  runClaimWatch,
  startClaimWatcher,
  stopClaimWatcher,
  type ClaimWatchHandle,
} from './claim-watch';
import { ReviewerLoop, parseReviewerVerdict } from './reviewer-loop';
import { fastForwardCanonical } from './canonical';
import { ensureSchema, getMeta, openDatabase, setMeta, tx } from './db';
import { reconcileMerged } from './reconcile';
import { QueuePoller } from './poller';
import { EnqueueDriver } from './enqueue-driver';
import { importCardsIntoDb } from './import';
import { duplicateCasePaths, manifestDigest, pathsOverlap, sha256Hex } from './paths';

interface Parsed {
  command: string;
  sub: string;
  /** Positional words after command and sub (for example `reviewer pool report`). */
  rest: string[];
  flags: Record<string, string | boolean>;
}

function parseArgv(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { command: positional[0] ?? '', sub: positional[1] ?? '', rest: positional.slice(2), flags };
}

function flag(parsed: Parsed, name: string): string | undefined {
  const value = parsed.flags[name];
  return typeof value === 'string' ? value : undefined;
}

function requireFlag(parsed: Parsed, name: string): string {
  const value = flag(parsed, name);
  if (!value) throw new Error(`missing --${name}`);
  return value;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function openAdminDb(dbPath: string): Database {
  mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = openDatabase(dbPath);
  tx(db, () => ensureSchema(db, Date.now()));
  return db;
}

function openMemoryDb(): Database {
  const db = openDatabase(':memory:');
  tx(db, () => ensureSchema(db, Date.now()));
  return db;
}

function insideGitRepo(filePath: string): boolean {
  let dir = path.dirname(path.resolve(filePath));
  for (let i = 0; i < 40; i += 1) {
    if (existsSync(path.join(dir, '.git'))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
  return false;
}

/** Write a plaintext token to a file outside any repo; never printed to stdout. */
function storeTokenFile(parsed: Parsed, token: string): string | null {
  const tokenFile = flag(parsed, 'token-file');
  if (!tokenFile) return null;
  const target = path.resolve(tokenFile);
  if (insideGitRepo(target)) throw new Error('--token-file must be outside the repository (for example %USERPROFILE%\\.tycoon3d\\slot-token)');
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${token}\n`, { mode: 0o600 });
  return target;
}

function adminSlotToken(parsed: Parsed): number {
  const dbPath = requireFlag(parsed, 'db');
  const db = openAdminDb(dbPath);
  try {
    const slotId = flag(parsed, 'slot');
    if (parsed.sub === 'add') {
      if (!slotId) throw new Error('missing --slot');
      const role = flag(parsed, 'role') ?? 'worker';
      if (role !== 'worker' && role !== 'reviewer') throw new Error('--role must be worker or reviewer');
      const existing = db.query('SELECT id FROM slots WHERE id = ?').get(slotId);
      if (existing) throw new Error(`slot ${slotId} already exists; use rotate`);
      const token = `v5_${randomBytes(32).toString('base64url')}`;
      const tokenFile = storeTokenFile(parsed, token);
      const nowV = Date.now();
      db.query(
        'INSERT INTO slots (id, pc, account, role, token_hash, token_epoch, revoked, session_heartbeat, live_note, created_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?, NULL, ?)',
      ).run(slotId, flag(parsed, 'pc') ?? '', flag(parsed, 'account') ?? '', role, sha256Hex(token), nowV, nowV);
      db.query('INSERT INTO audit_log (at, actor, action, card_id, details) VALUES (?, ?, ?, NULL, ?)').run(
        nowV,
        'cli',
        'slot.added',
        JSON.stringify({ slot_id: slotId, role }),
      );
      printJson({ ok: true, slot_id: slotId, role, token_epoch: 1, ...(tokenFile ? { token_file: tokenFile } : { token }) });
      return 0;
    }
    if (parsed.sub === 'rotate') {
      if (!slotId) throw new Error('missing --slot');
      const slot = db.query('SELECT * FROM slots WHERE id = ?').get(slotId) as { token_epoch: number } | null;
      if (!slot) throw new Error(`slot ${slotId} not found`);
      const token = `v5_${randomBytes(32).toString('base64url')}`;
      const tokenFile = storeTokenFile(parsed, token);
      const next = Number(slot.token_epoch) + 1;
      db.query('UPDATE slots SET token_hash = ?, token_epoch = ?, revoked = 0 WHERE id = ?').run(sha256Hex(token), next, slotId);
      db.query('INSERT INTO audit_log (at, actor, action, card_id, details) VALUES (?, ?, ?, NULL, ?)').run(
        Date.now(),
        'cli',
        'slot.token_rotated',
        JSON.stringify({ slot_id: slotId, token_epoch: next }),
      );
      printJson({ ok: true, slot_id: slotId, token_epoch: next, ...(tokenFile ? { token_file: tokenFile } : { token }) });
      return 0;
    }
    if (parsed.sub === 'revoke') {
      if (!slotId) throw new Error('missing --slot');
      const slot = db.query('SELECT id FROM slots WHERE id = ?').get(slotId);
      if (!slot) throw new Error(`slot ${slotId} not found`);
      db.query('UPDATE slots SET revoked = 1 WHERE id = ?').run(slotId);
      db.query('INSERT INTO audit_log (at, actor, action, card_id, details) VALUES (?, ?, ?, NULL, ?)').run(
        Date.now(),
        'cli',
        'slot.token_revoked',
        JSON.stringify({ slot_id: slotId }),
      );
      printJson({ ok: true, slot_id: slotId, revoked: true });
      return 0;
    }
    throw new Error('usage: slot-token add|rotate|revoke --db <path> --slot <id> [--role worker|reviewer]');
  } finally {
    db.close();
  }
}

function adminGateApprove(parsed: Parsed): number {
  const dbPath = requireFlag(parsed, 'db');
  const dir = path.resolve(requireFlag(parsed, 'dir'));
  const by = flag(parsed, 'by') ?? 'owner';
  const files = protectedFilesFromDir(dir);
  if (Object.keys(files).length === 0) throw new Error(`no protected gate files found in ${dir}`);
  const db = openAdminDb(dbPath);
  try {
    const placeholders = WIP_STATES.map(() => '?').join(',');
    const active = db.query(`SELECT COUNT(*) AS n FROM cards WHERE status IN (${placeholders})`).get(...WIP_STATES) as { n: number };
    if (Number(active.n) > 0) {
      throw new Error(`gate changes need a drain window: ${active.n} card(s) are active`);
    }
    const nowV = Date.now();
    const digest = manifestDigest(files);
    tx(db, () => {
      db.query('DELETE FROM gate_manifest').run();
      const insert = db.query('INSERT INTO gate_manifest (path, sha256, approved_by, approved_at) VALUES (?, ?, ?, ?)');
      for (const key of Object.keys(files).sort()) insert.run(key, files[key]!, by, nowV);
      db.query('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('gate_manifest_digest', digest);
      db.query('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('gate_manifest_status', 'ok');
      db.query('INSERT INTO audit_log (at, actor, action, card_id, details) VALUES (?, ?, ?, NULL, ?)').run(
        nowV,
        by,
        'gate_manifest.approved',
        JSON.stringify({ digest, paths: Object.keys(files).length }),
      );
    });
    printJson({ ok: true, digest, paths: Object.keys(files).length, approved_by: by });
    return 0;
  } finally {
    db.close();
  }
}

function adminDoctor(parsed: Parsed): number {
  const dbPath = requireFlag(parsed, 'db');
  if (!existsSync(dbPath)) throw new Error(`database not found: ${dbPath}`);
  const db = new Database(dbPath, { readonly: true });
  try {
    const meta = Object.fromEntries((db.query('SELECT key, value FROM meta').all() as Array<{ key: string; value: string }>).map((row) => [row.key, row.value]));
    const counts: Record<string, number> = {};
    for (const row of db.query('SELECT status, COUNT(*) AS n FROM cards GROUP BY status').all() as any[]) counts[row.status] = Number(row.n);
    const wip = Object.entries(counts)
      .filter(([state]) => (WIP_STATES as readonly string[]).includes(state))
      .reduce((sum, [, n]) => sum + n, 0);
    const outbox: Record<string, number> = {};
    for (const row of db.query('SELECT state, COUNT(*) AS n FROM outbox GROUP BY state').all() as any[]) outbox[row.state] = Number(row.n);
    const locks = db.query('SELECT folded_key, path, card_id, epoch FROM locks ORDER BY folded_key').all() as Array<{ folded_key: string; path: string; card_id: string; epoch: number }>;
    const conflicts: Array<{ a: string; b: string }> = [];
    for (let i = 0; i < locks.length; i += 1) {
      for (let j = i + 1; j < locks.length; j += 1) {
        if (locks[i]!.card_id !== locks[j]!.card_id && pathsOverlap(locks[i]!.path, locks[j]!.path)) {
          conflicts.push({ a: `${locks[i]!.card_id}:${locks[i]!.path}`, b: `${locks[j]!.card_id}:${locks[j]!.path}` });
        }
      }
    }
    const activeClaims = (db.query('SELECT COUNT(*) AS n FROM claims WHERE ended_at IS NULL').get() as { n: number }).n;
    const activeReviews = (db.query("SELECT COUNT(*) AS n FROM reviews WHERE state = 'active'").get() as { n: number }).n;
    const manifestRows = db.query('SELECT path, sha256 FROM gate_manifest ORDER BY path').all();
    const heartbeat = Number(meta.coordinator_heartbeat ?? '0');
    const holder = meta.coordinator_instance ?? '';
    const issues: string[] = [];
    if (conflicts.length > 0) issues.push(`${conflicts.length} overlapping lock pair(s)`);
    if ((meta.gate_manifest_status ?? 'ok') !== 'ok') issues.push('gate manifest drift: enqueues are paused');
    if (holder && Date.now() - heartbeat > COORDINATOR_STALE_MS * 2) issues.push('coordinator heartbeat is stale');
    const dirFlag = flag(parsed, 'dir');
    let checkoutDigest: string | null = null;
    if (dirFlag) {
      checkoutDigest = manifestDigest(protectedFilesFromDir(path.resolve(dirFlag)));
      if (checkoutDigest !== (meta.gate_manifest_digest ?? '')) issues.push('gate manifest digest does not match the checkout');
    }
    const report = {
      protocol: PROTOCOL_VERSION,
      schema_version: meta.schema_version ?? null,
      coordinator: {
        epoch: Number(meta.coordinator_epoch ?? '0'),
        holder: holder || null,
        heartbeat_age_ms: holder ? Date.now() - heartbeat : null,
      },
      cards: { by_status: counts, wip, cap: 20 },
      claims: { active: Number(activeClaims) },
      reviews: { active: Number(activeReviews) },
      outbox,
      locks: { count: locks.length, conflicts },
      gate_manifest: {
        digest: meta.gate_manifest_digest ?? '',
        status: meta.gate_manifest_status ?? 'ok',
        paths: manifestRows.length,
        ...(checkoutDigest !== null ? { checkout_digest: checkoutDigest, checkout_matches: checkoutDigest === (meta.gate_manifest_digest ?? '') } : {}),
      },
      sync_state: meta.sync_state ?? 'idle',
      breaker_state: meta.breaker_state ?? 'closed',
      sweep_in_flight: meta.sweep_in_flight || null,
      last_audit: db.query('SELECT at, actor, action, card_id FROM audit_log ORDER BY id DESC LIMIT 5').all(),
      issues,
    };
    printJson({ ok: issues.length === 0, report });
    return issues.length === 0 ? 0 : 1;
  } finally {
    db.close();
  }
}

function adminCheckGate(parsed: Parsed): number {
  const dbPath = requireFlag(parsed, 'db');
  if (!existsSync(dbPath)) throw new Error(`database not found: ${dbPath}`);
  const dir = path.resolve(requireFlag(parsed, 'dir'));
  const ref = flag(parsed, 'ref') ?? 'origin/main';
  const db = openAdminDb(dbPath);
  try {
    const report = checkGateAgainstRef(db, dir, ref, Date.now());
    printJson({ ok: report.status === 'ok', report });
    return report.status === 'ok' ? 0 : 1;
  } finally {
    db.close();
  }
}

function adminBackup(parsed: Parsed): number {
  const keyFile = requireFlag(parsed, 'key-file');
  if (!existsSync(keyFile)) throw new Error(`key file not found: ${keyFile}`);
  const key = parseBackupKey(readFileSync(keyFile, 'utf8'));
  if (parsed.sub === 'create') {
    const dbPath = requireFlag(parsed, 'db');
    if (!existsSync(dbPath)) throw new Error(`database not found: ${dbPath}`);
    const db = openDatabase(dbPath);
    try {
      const result = createBackup({
        db,
        workDir: path.resolve(requireFlag(parsed, 'work-dir')),
        outDir: path.resolve(requireFlag(parsed, 'out-dir')),
        ...(flag(parsed, 'offhost') ? { offhostDir: path.resolve(flag(parsed, 'offhost')!) } : {}),
        ...(flag(parsed, 'repo') ? { repoDir: path.resolve(flag(parsed, 'repo')!) } : {}),
        key,
      });
      printJson(result);
      return 0;
    } finally {
      db.close();
    }
  }
  if (parsed.sub === 'verify') {
    const result = verifyBackupFile(requireFlag(parsed, 'backup'), key);
    printJson(result);
    return 0;
  }
  if (parsed.sub === 'restore') {
    const result = restoreBackup({
      backupFile: requireFlag(parsed, 'backup'),
      key,
      targetPath: path.resolve(requireFlag(parsed, 'target')),
      overwrite: parsed.flags.overwrite === true,
    });
    printJson(result);
    return 0;
  }
  throw new Error('usage: backup create --db <path> --work-dir <dir> --out-dir <dir> [--offhost <dir>] [--repo <dir>] --key-file <file> | backup verify --backup <file> --key-file <file> | backup restore --backup <file> --target <db> --key-file <file> [--overwrite]');
}

function adminRuleset(parsed: Parsed): number {
  if (parsed.sub === 'plan') {
    printJson({
      live_repo: LIVE_REPO,
      live_preview: buildRulesetApplyPreview(LIVE_REPO),
      ruleset: V5_RULESET,
      note: 'apply only at C7 cutover after the transition workflow merges; never before',
    });
    return 0;
  }
  if (parsed.sub === 'drift') {
    const currentPath = requireFlag(parsed, 'current');
    const current = JSON.parse(readFileSync(currentPath, 'utf8'));
    const drift = rulesetDrift(current);
    let settingsDrift: string[] = [];
    const settingsPath = flag(parsed, 'repo-settings');
    if (settingsPath) settingsDrift = repoSettingsDrift(JSON.parse(readFileSync(settingsPath, 'utf8')));
    const ok = drift.length === 0 && settingsDrift.length === 0;
    printJson({ ok, ruleset_drift: drift, repo_settings_drift: settingsDrift });
    return ok ? 0 : 1;
  }
  throw new Error('usage: ruleset plan | ruleset drift --current <ruleset.json> [--repo-settings <repo.json>]');
}

function adminTakeover(parsed: Parsed): number {
  const dbPath = requireFlag(parsed, 'db');
  const instance = flag(parsed, 'instance') ?? `coord-takeover-${randomBytes(4).toString('hex')}`;
  mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const coordinator = new Coordinator({ dbPath, instanceId: instance, takeover: true });
  const hb = coordinator.coordinatorHeartbeat();
  const status = coordinator.status();
  coordinator.close();
  printJson({ ok: true, instance_id: instance, epoch: hb.epoch, status });
  return 0;
}

function adminLanCert(parsed: Parsed): number {
  const outDir = path.resolve(requireFlag(parsed, 'out-dir'));
  const host = requireFlag(parsed, 'host');
  const sanFlag = flag(parsed, 'san');
  const san = sanFlag ? sanFlag.split(',').map((entry) => entry.trim()).filter(Boolean) : [];
  const daysFlag = flag(parsed, 'days');
  const days = daysFlag === undefined ? undefined : Number(daysFlag);
  if (insideGitRepo(path.join(outDir, 'coordinator-key.pem'))) {
    throw new Error('TLS certs and keys must stay outside the repository (for example %USERPROFILE%\\.tycoon3d\\tls)');
  }
  const opensslFlag = flag(parsed, 'openssl');
  const result = generateLanCert({
    outDir,
    host,
    san,
    ...(days !== undefined ? { days } : {}),
    force: parsed.flags.force === true,
    ...(opensslFlag ? { openssl: opensslFlag } : {}),
  });
  printJson({
    ...result,
    usage_hint: `serve: --host ${host} --port 5185 --tls-cert ${result.cert_file} --tls-key ${result.key_file}; LAN clients: copy the cert file and set "ca_file" in client.json`,
  });
  return 0;
}

async function adminServe(parsed: Parsed): Promise<number> {
  const dbPath = requireFlag(parsed, 'db');
  const instance = flag(parsed, 'instance') ?? `coord-${process.pid}`;
  const host = flag(parsed, 'host') ?? '127.0.0.1';
  const port = Number(flag(parsed, 'port') ?? '5185');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be 1..65535');
  const tlsCert = flag(parsed, 'tls-cert');
  const tlsKey = flag(parsed, 'tls-key');
  if ((tlsCert && !tlsKey) || (!tlsCert && tlsKey)) throw new Error('--tls-cert and --tls-key must be given together');
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (!loopback && !tlsCert) {
    throw new Error('plain HTTP is only allowed on loopback; for LAN hosts run `lan-cert` once and pass --tls-cert and --tls-key (no VPN needed)');
  }
  const appId = flag(parsed, 'app-id');
  const installationId = flag(parsed, 'installation-id');
  const keyFile = flag(parsed, 'app-key-file');
  const repo = flag(parsed, 'repo') ?? LIVE_REPO;
  const repoDirFlag = flag(parsed, 'repo-dir');
  const repoDir = repoDirFlag ? path.resolve(repoDirFlag) : null;
  if (repoDir && !existsSync(repoDir)) throw new Error(`--repo-dir directory not found: ${repoDir}`);
  const intervalFlag = flag(parsed, 'dispatch-interval-ms');
  const dispatchIntervalMs = intervalFlag === undefined ? 2_000 : Number(intervalFlag);
  if (!Number.isInteger(dispatchIntervalMs) || dispatchIntervalMs < 200) throw new Error('--dispatch-interval-ms must be 200 or more');
  const pollIntervalFlag = flag(parsed, 'poll-interval-ms');
  const pollIntervalMs = pollIntervalFlag === undefined ? 10_000 : Number(pollIntervalFlag);
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 1_000) throw new Error('--poll-interval-ms must be 1000 or more');
  const enqueueIntervalFlag = flag(parsed, 'enqueue-interval-ms');
  const enqueueIntervalMs = enqueueIntervalFlag === undefined ? 15_000 : Number(enqueueIntervalFlag);
  if (!Number.isInteger(enqueueIntervalMs) || enqueueIntervalMs < 1_000) throw new Error('--enqueue-interval-ms must be 1000 or more');
  let runtime: GitHubRuntime | null = null;
  if (appId || installationId || keyFile) {
    if (!appId || !installationId || !keyFile) {
      throw new Error('--app-id, --installation-id and --app-key-file must be given together to attach GitHub handlers');
    }
    if (!repoDir) {
      throw new Error('--repo-dir <checkout> is required with GitHub App handlers: bundle validation needs the base repository');
    }
    runtime = createGitHubRuntime({
      repo,
      appId,
      installationId,
      keyFile: path.resolve(keyFile),
      ...(repoDir ? { repoDir } : {}),
      onLog: (line) => console.error(redactSecrets(line)),
    });
  }
  mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const coordinator = new Coordinator({
    dbPath,
    instanceId: instance,
    takeover: Boolean(parsed.flags.takeover),
    ...(runtime ? { handlers: runtime.handlers, reviewReader: runtime.reviewReader } : {}),
    ...(repoDir ? { repoDir } : {}),
  });
  const backupDir = flag(parsed, 'backup-dir');
  const backupKeyFile = flag(parsed, 'backup-key-file');
  const backupOffhostDir = flag(parsed, 'backup-offhost-dir');
  const backupIntervalFlag = flag(parsed, 'backup-interval-ms');
  const backupIntervalMs = backupIntervalFlag === undefined ? BACKUP_INTERVAL_MS : Number(backupIntervalFlag);
  if (!Number.isInteger(backupIntervalMs) || backupIntervalMs < 1_000) throw new Error('--backup-interval-ms must be 1000 or more');
  let backupLoop: BackupLoop | null = null;
  if (backupDir || backupKeyFile) {
    if (!backupDir || !backupKeyFile) throw new Error('--backup-dir and --backup-key-file must be given together to run scheduled backups');
    const keyPath = path.resolve(backupKeyFile);
    if (!existsSync(keyPath)) throw new Error(`backup key file not found: ${keyPath}`);
    backupLoop = startBackupLoop({
      dbPath: path.resolve(dbPath),
      keyFile: keyPath,
      outDir: path.resolve(backupDir),
      workDir: path.join(path.dirname(path.resolve(dbPath)), 'backup-work'),
      ...(backupOffhostDir ? { offhostDir: path.resolve(backupOffhostDir) } : {}),
      ...(repoDir ? { repoDir } : {}),
      intervalMs: backupIntervalMs,
      onResult: (event) => {
        if (event.ok && event.backup) {
          console.error(
            redactSecrets(
              JSON.stringify({
                backup: {
                  ok: true,
                  file: event.backup.file,
                  bytes: event.backup.bytes,
                  duration_ms: event.backup.duration_ms,
                  offhost_verified: event.backup.offhost_sha256_verified,
                  consecutive_misses: event.state.consecutive_misses,
                },
              }),
            ),
          );
        } else {
          console.error(
            redactSecrets(
              JSON.stringify({
                backup: { ok: false, error: event.error, consecutive_misses: event.state.consecutive_misses, alert: event.state.alert },
              }),
            ),
          );
        }
      },
    });
  }
  const started = startHardenedServer(
    coordinator,
    { host, port, ...(tlsCert && tlsKey ? { tls: { certFile: path.resolve(tlsCert), keyFile: path.resolve(tlsKey) } } : {}) },
    { logger: (line) => console.error(redactSecrets(line)) },
  );
  let dispatching = false;
  // Keep the canonical checkout on origin/main: once at startup and after an
  // outbox dispatch that completed work (for example accept_card after a merge).
  const ffCanonical = (reason: string) => {
    if (!repoDir) return;
    try {
      const result = fastForwardCanonical(repoDir);
      if (result.updated || !result.ok) {
        console.error(redactSecrets(JSON.stringify({ canonical_ff: { reason, ...result } })));
      }
    } catch (error) {
      console.error(redactSecrets(`canonical fast-forward error: ${error instanceof Error ? error.message : String(error)}`));
    }
  };
  ffCanonical('startup');
  const dispatchOnce = async () => {
    if (!runtime || dispatching) return;
    dispatching = true;
    try {
      const report = await coordinator.dispatchOutbox();
      if (report.processed > 0) {
        console.error(
          redactSecrets(
            JSON.stringify({ outbox: { processed: report.processed, done: report.done, adopted: report.adopted, retried: report.retried, failed: report.failed } }),
          ),
        );
      }
      if (report.done > 0) ffCanonical('outbox');
    } catch (error) {
      console.error(redactSecrets(`outbox dispatch error: ${error instanceof Error ? error.message : String(error)}`));
    } finally {
      dispatching = false;
    }
  };
  const timer = runtime ? setInterval(() => void dispatchOnce(), dispatchIntervalMs) : null;
  if (runtime) void dispatchOnce();
  let stopped = false;
  // Local maintenance: expire leases, wake reviewers/workers, and check the
  // no-reviewer-online alert even when GitHub handlers are not attached.
  const maintenanceTimer = setInterval(() => {
    if (stopped) return;
    try {
      const tick = coordinator.maintenance();
      if (tick.review_alerts > 0) {
        console.error(redactSecrets(JSON.stringify({ review_alert: { alerts: tick.review_alerts, online_reviewers: tick.online_reviewers } })));
      }
    } catch (error) {
      if (!stopped) console.error(redactSecrets(`maintenance tick error: ${error instanceof Error ? error.message : String(error)}`));
    }
  }, 1_000);
  const poller = runtime
    ? new QueuePoller({
        coordinator,
        graphql: runtime.graphql,
        baseIntervalMs: pollIntervalMs,
        onLog: (line) => console.error(redactSecrets(line)),
        onAlert: (alert) => console.error(redactSecrets(`queue poll alert: ${JSON.stringify(alert)}`)),
      })
    : null;
  poller?.start();
  const enqueueDriver = runtime
    ? new EnqueueDriver({
        coordinator,
        checkGate: runtime.checkGate,
        intervalMs: enqueueIntervalMs,
        onLog: (line) => console.error(redactSecrets(line)),
      })
    : null;
  enqueueDriver?.start();
  console.log(
    JSON.stringify({
      ok: true,
      listening: started.url,
      instance_id: coordinator.instanceId,
      epoch: coordinator.epoch,
      tls: Boolean(tlsCert),
      github_handlers: Boolean(runtime),
      repo: runtime ? repo : null,
      dispatch_interval_ms: runtime ? dispatchIntervalMs : null,
      queue_poll_interval_ms: poller ? pollIntervalMs : null,
      enqueue_interval_ms: enqueueDriver ? enqueueIntervalMs : null,
      maintenance_interval_ms: 1_000,
      backup_interval_ms: backupLoop ? backupIntervalMs : null,
      backup_dir: backupLoop ? path.resolve(backupDir!) : null,
      backup_offhost: backupLoop && backupOffhostDir ? path.resolve(backupOffhostDir) : null,
      note: runtime
        ? 'GitHub outbox handlers attached; dispatch runs on the interval'
        : 'outbox handlers are not attached (pass --app-id, --installation-id and --app-key-file)',
    }),
  );
  // Stay alive while the server runs: main() exits the process when it resolves.
  const shutdown = () => {
    stopped = true;
    clearInterval(maintenanceTimer);
    if (timer) clearInterval(timer);
    poller?.stop();
    enqueueDriver?.stop();
    backupLoop?.stop();
    try {
      started.stop();
      coordinator.close();
    } catch {
      // Already stopped.
    }
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return new Promise<number>(() => {});
}

function trackedFilesIn(dir: string): string[] {
  const ls = spawnSync('git', ['ls-files', '-z'], { cwd: dir, encoding: 'utf8', shell: false, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (ls.status !== 0) throw new Error(`git ls-files failed in ${dir}: ${ls.stderr.trim()}`);
  return ls.stdout.split('\0').filter(Boolean);
}

/** Early circuit-breaker clear by an online reviewer (local admin action). */
function adminBreaker(parsed: Parsed): number {
  if (parsed.sub !== 'clear') throw new Error('usage: breaker clear --db <path> [--by <actor>]');
  const dbPath = requireFlag(parsed, 'db');
  const by = flag(parsed, 'by') ?? 'reviewer';
  const db = openAdminDb(dbPath);
  try {
    const nowV = Date.now();
    const wasOpen = getMeta(db, 'breaker_state') === 'open';
    tx(db, () => {
      setMeta(db, 'breaker_state', 'closed');
      setMeta(db, 'breaker_ejections', '[]');
      setMeta(db, 'breaker_failed_retries', '0');
      db.query("INSERT INTO events (target, type, payload, created_at) VALUES ('board', 'breaker.closed', ?, ?)").run(
        JSON.stringify({ reason: `cleared by ${by}`, at: nowV }),
        nowV,
      );
      db.query("INSERT INTO audit_log (at, actor, action, card_id, details) VALUES (?, ?, 'breaker.closed', NULL, ?)").run(
        nowV,
        by,
        JSON.stringify({ reason: `cleared by ${by}`, was_open: wasOpen }),
      );
    });
    printJson({ ok: true, breaker_state: 'closed', cleared: wasOpen });
    return 0;
  } finally {
    db.close();
  }
}

/** One-off repair: accept a PR that merged after a false queue ejection. */
function adminReconcileMerged(parsed: Parsed): number {
  const dbPath = requireFlag(parsed, 'db');
  const cardId = String(flag(parsed, 'card') ?? '').trim();
  const prNumber = Number(flag(parsed, 'pr') ?? '0');
  const by = flag(parsed, 'by') ?? 'reviewer';
  if (!cardId || !Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error('usage: reconcile-merged --db <path> --card <ID> --pr <n> [--by <name>] [--dry-run]');
  }
  const db = openAdminDb(dbPath);
  try {
    const report = reconcileMerged({ db, cardId, prNumber, by, dryRun: parsed.flags['dry-run'] === true });
    printJson(report);
    return report.ok ? 0 : 1;
  } finally {
    db.close();
  }
}

function statusesFromStateFlag(parsed: Parsed): Record<string, string> {
  const statePath = flag(parsed, 'state');
  if (!statePath) return {};
  if (!existsSync(statePath)) throw new Error(`state file not found: ${statePath}`);
  return statusesFromBoardState(JSON.parse(readFileSync(statePath, 'utf8')));
}

function adminCards(parsed: Parsed): number {
  const dir = path.resolve(flag(parsed, 'dir') ?? 'docs/backlog');
  const lockPath = path.resolve(flag(parsed, 'lock') ?? 'docs/workflow-v5/cards.lock.json');
  const gitDir = path.resolve(flag(parsed, 'git-dir') ?? '.');
  const statuses = statusesFromStateFlag(parsed);
  const tracked = trackedFilesIn(gitDir);
  const isOpen = (id: string): boolean => (statuses[id] ?? '') !== 'accepted';
  if (parsed.sub === 'lock') {
    const oldText = existsSync(lockPath) ? readFileSync(lockPath, 'utf8') : null;
    const result = importCards({ backlogDir: dir, trackedFiles: tracked, lockText: oldText, statuses });
    if (result.frozen.length > 0) {
      printJson({ ok: false, frozen: result.frozen, card_count: result.cards.length });
      return 1;
    }
    if (result.definition_errors.length > 0) {
      printJson({ ok: false, definition_errors: result.definition_errors, card_count: result.cards.length });
      return 1;
    }
    const write = parsed.flags.write === true;
    if (write) {
      mkdirSync(path.dirname(lockPath), { recursive: true });
      writeFileSync(lockPath, result.lock_text, 'utf8');
    }
    printJson({ ok: true, written: write, lock: lockPath, card_count: result.cards.length, diffs: result.diffs, locked_matches: verifyCardsLock(result.cards, result.lock).ok });
    return 0;
  }
  if (parsed.sub === 'verify') {
    if (!existsSync(lockPath)) throw new Error(`lock file not found: ${lockPath}; run cards lock --write first`);
    const result = importCards({ backlogDir: dir, trackedFiles: tracked, lockText: readFileSync(lockPath, 'utf8'), statuses });
    const duplicates = duplicateCasePaths(tracked);
    const allCounts: Record<string, number> = {};
    for (const issue of result.issues) allCounts[issue.code] = (allCounts[issue.code] ?? 0) + 1;
    const openIssues = result.issues.filter((issue: AuthoringIssue) => isOpen(issue.card_id));
    const group = (codes: string[]): Array<{ card_id: string; patterns: string[] }> => {
      const map = new Map<string, string[]>();
      for (const issue of openIssues) {
        if (!issue.pattern || !codes.includes(issue.code)) continue;
        const list = map.get(issue.card_id) ?? [];
        if (!list.includes(issue.pattern)) list.push(issue.pattern);
        map.set(issue.card_id, list);
      }
      return [...map.entries()].map(([card_id, patterns]) => ({ card_id, patterns })).sort((a, b) => (a.card_id < b.card_id ? -1 : 1));
    };
    const wideOpen = openIssues
      .filter((issue) => issue.code === 'NEEDS_SWEEP')
      .map((issue) => ({ card_id: issue.card_id, covered_files: issue.covered_files ?? 0 }))
      .sort((a, b) => b.covered_files - a.covered_files || (a.card_id < b.card_id ? -1 : 1));
    const strict = parsed.flags.strict === true;
    const ok = result.diffs.length === 0 && result.frozen.length === 0 && result.definition_errors.length === 0 && duplicates.length === 0 && (!strict || openIssues.length === 0);
    printJson({
      ok,
      card_count: result.cards.length,
      lock_matches: result.diffs.length === 0,
      lock_diffs: result.diffs,
      frozen: result.frozen,
      definition_errors: result.definition_errors,
      duplicate_case_tracked: duplicates,
      authoring: {
        all_counts: allCounts,
        open_issue_count: openIssues.length,
        wide_open: wideOpen,
        forbidden_globs_open: group(['TEST_GLOB', 'GLOB_ON_EXISTING_DIR', 'EXPLICIT_FILES_REQUIRED']),
        protected_scope_open: group(['GATE_PATH_PROTECTED']),
        open_issues: openIssues,
      },
    });
    return ok ? 0 : 1;
  }
  if (parsed.sub === 'report') {
    if (!flag(parsed, 'state') && statuses && Object.keys(statuses).length === 0) {
      throw new Error('cards report needs --state <state.json> (for example .agents/board/state.json)');
    }
    const cards = loadCardDefinitions(dir);
    const report = buildConflictReport(cards, statuses, tracked);
    const out = flag(parsed, 'out');
    if (out) {
      mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
      writeFileSync(path.resolve(out), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      printJson({ ok: true, out: path.resolve(out), counts: report.counts });
    } else {
      printJson({ ok: true, report });
    }
    return 0;
  }
  throw new Error('usage: cards lock|verify|report --dir <backlog> --lock <lock> [--state <state.json>] [--git-dir <dir>] [--write] [--strict] [--out <file>]');
}

function integerFlag(parsed: Parsed, name: string, min: number): number | undefined {
  const raw = flag(parsed, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) throw new Error(`--${name} must be an integer >= ${min}`);
  return value;
}

function requiredIntFlag(parsed: Parsed, name: string, min = 1): number {
  const value = integerFlag(parsed, name, min);
  if (value === undefined) throw new Error(`missing --${name}`);
  return value;
}

function chatWorkerFromFlags(
  parsed: Parsed,
  slot: string,
  worktrees: WorkerWorktrees,
  repoDir: string,
  options: { pushTimeoutMs?: number; waitTimeoutMs?: number } = {},
): ChatWorker {
  const client = createClientFromFile(path.resolve(requireFlag(parsed, 'config')));
  return new ChatWorker({
    slotId: slot,
    client,
    worktrees,
    repoDir,
    ...(options.pushTimeoutMs !== undefined ? { pushTimeoutMs: options.pushTimeoutMs } : {}),
    ...(options.waitTimeoutMs !== undefined ? { waitTimeoutMs: options.waitTimeoutMs } : {}),
    onLog: (line) => console.error(redactSecrets(line)),
  });
}

function validateWorkerRoster(parsed: Parsed, slot: string, pc: string): void {
  const rosterPath = flag(parsed, 'roster');
  if (!rosterPath) return;
  const roster = parseRosterConfig(readFileSync(path.resolve(rosterPath), 'utf8'));
  const issues = validateRosterConfig(roster);
  if (issues.length > 0) throw new Error(`invalid roster: ${issues.join('; ')}`);
  const role = roleOfSlot(roster, slot);
  if (!role) throw new Error(`slot ${slot} is not in the roster`);
  if (role.role !== 'worker') throw new Error(`slot ${slot} is a ${role.role}, not a worker`);
  if (role.pc !== pc) throw new Error(`slot ${slot} belongs to PC ${role.pc}, not ${pc}`);
}

async function adminWorker(parsed: Parsed): Promise<number> {
  if (parsed.sub === 'wait') {
    const configPath = path.resolve(requireFlag(parsed, 'config'));
    const cursor = Number(flag(parsed, 'cursor') ?? '0');
    const timeoutMs = Number(flag(parsed, 'timeout-ms') ?? '25000');
    if (!Number.isInteger(cursor) || cursor < 0) throw new Error('--cursor must be a non-negative integer');
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > 60_000) throw new Error('--timeout-ms must be 0..60000');
    const client = createClientFromFile(configPath);
    // Keep the slot online for the whole wait so the coordinator can wake it.
    await client.slotHeartbeat();
    const result = await client.waitEvents(cursor, timeoutMs);
    printJson({ ok: true, events: result?.events ?? [], cursor: result?.cursor ?? cursor, timed_out: Boolean(result?.timed_out) });
    return 0;
  }
  if (parsed.sub === 'heartbeat') {
    const configPath = path.resolve(requireFlag(parsed, 'config'));
    const claimId = integerFlag(parsed, 'claim', 1);
    const client = createClientFromFile(configPath);
    const result = await heartbeatWorker(client, claimId);
    printJson({ ok: true, ...result });
    return 0;
  }
  if (parsed.sub === 'watch') {
    const configPath = path.resolve(requireFlag(parsed, 'config'));
    const claimId = requiredIntFlag(parsed, 'claim');
    const slotId = requireFlag(parsed, 'slot');
    const intervalMs = integerFlag(parsed, 'interval-ms', CLAIM_WATCH_MIN_MS);
    const maxMs = integerFlag(parsed, 'max-ms', CLAIM_WATCH_MIN_MS);
    const client = createClientFromFile(configPath);
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      const summary = await runClaimWatch({
        client,
        slotId,
        claimId,
        signal: controller.signal,
        ...(intervalMs !== undefined ? { intervalMs } : {}),
        ...(maxMs !== undefined ? { maxMs } : {}),
        onLog: (line) => console.error(redactSecrets(line)),
      });
      printJson({ ok: true, ...summary });
      return 0;
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  }
  const repoDir = path.resolve(requireFlag(parsed, 'repo'));
  const root = path.resolve(requireFlag(parsed, 'worktrees'));
  const pc = requireFlag(parsed, 'pc');
  const slot = requireFlag(parsed, 'slot');
  const worktrees = new WorkerWorktrees({ repoDir, root, pc, slotId: slot });
  if (parsed.sub === 'reconcile') {
    const keepRaw = flag(parsed, 'keep') ?? '';
    const active = keepRaw
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [idRaw, epochRaw] = entry.split(':');
        const claimId = Number(idRaw);
        if (!Number.isInteger(claimId) || claimId < 1) throw new Error(`--keep needs <claimId>[:<epoch>], got ${entry}`);
        if (epochRaw === undefined) return { claimId };
        const epoch = Number(epochRaw);
        if (!Number.isInteger(epoch) || epoch < 1) throw new Error(`--keep epoch must be 1 or more, got ${entry}`);
        return { claimId, epoch };
      });
    const result = worktrees.reconcile(active);
    printJson({ ok: true, slot_id: worktrees.slotId, removed: result.removed });
    return 0;
  }
  if (parsed.sub === 'claim') {
    const cardId = requireFlag(parsed, 'card');
    const configPath = path.resolve(requireFlag(parsed, 'config'));
    validateWorkerRoster(parsed, slot, pc);
    const helper = chatWorkerFromFlags(parsed, slot, worktrees, repoDir);
    const baseRef = flag(parsed, 'base-ref');
    const context = await helper.claim(cardId, baseRef ? { baseRef } : {});
    const watchIntervalMs = integerFlag(parsed, 'watch-interval-ms', CLAIM_WATCH_MIN_MS);
    const watchMaxMs = integerFlag(parsed, 'watch-max-ms', CLAIM_WATCH_MIN_MS);
    const watch: ClaimWatchHandle =
      parsed.flags['no-watch'] === true
        ? { enabled: false, pid: null, interval_ms: null, max_ms: null, expires_at: null, state_file: null, reason: 'no_watch' }
        : startClaimWatcher({
            configPath,
            slotId: slot,
            claimId: context.claim_id,
            cliPath: fileURLToPath(import.meta.url),
            ...(watchIntervalMs !== undefined ? { intervalMs: watchIntervalMs } : {}),
            ...(watchMaxMs !== undefined ? { maxMs: watchMaxMs } : {}),
          });
    if (!watch.enabled) {
      const why = watch.error ?? watch.reason ?? 'disabled';
      console.error(
        `lease keeper not started (${why}); keep the lease fresh with worker heartbeat --config <client.json> --claim ${context.claim_id} every few minutes`,
      );
    }
    printJson({ ok: true, ...context, watch });
    return 0;
  }
  if (parsed.sub === 'submit') {
    const cardId = requireFlag(parsed, 'card');
    const claimId = requiredIntFlag(parsed, 'claim');
    const epoch = requiredIntFlag(parsed, 'epoch');
    const title = flag(parsed, 'title');
    const bodyFlag = flag(parsed, 'body');
    const bodyFile = flag(parsed, 'body-file');
    if (bodyFlag !== undefined && bodyFile !== undefined) throw new Error('pass --body or --body-file, not both');
    const baseRef = flag(parsed, 'base-ref');
    const baseSha = flag(parsed, 'base-sha');
    const pushMs = integerFlag(parsed, 'push-timeout-ms', 100);
    const waitMs = integerFlag(parsed, 'wait-timeout-ms', 1);
    if (waitMs !== undefined && waitMs > 60_000) throw new Error('--wait-timeout-ms must be 1..60000');
    validateWorkerRoster(parsed, slot, pc);
    const body = bodyFile !== undefined ? readFileSync(path.resolve(bodyFile), 'utf8') : bodyFlag;
    const helper = chatWorkerFromFlags(parsed, slot, worktrees, repoDir, {
      ...(pushMs !== undefined ? { pushTimeoutMs: pushMs } : {}),
      ...(waitMs !== undefined ? { waitTimeoutMs: waitMs } : {}),
    });
    const result = await helper.submit({
      claimId,
      cardId,
      epoch,
      ...(title !== undefined ? { title } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(baseRef !== undefined ? { baseRef } : {}),
      ...(baseSha !== undefined ? { baseSha } : {}),
    });
    stopClaimWatcher(slot, claimId);
    printJson({ ok: true, ...result });
    return 0;
  }
  if (parsed.sub === 'release') {
    const claimId = requiredIntFlag(parsed, 'claim');
    validateWorkerRoster(parsed, slot, pc);
    const helper = chatWorkerFromFlags(parsed, slot, worktrees, repoDir);
    const result = await helper.release(claimId);
    stopClaimWatcher(slot, claimId);
    printJson({ ok: true, ...result });
    return 0;
  }
  if (parsed.sub !== 'run') {
    throw new Error('usage: worker wait|heartbeat|watch|claim|submit|release|reconcile|run --config <client.json> ... (see usage below)');
  }
  validateWorkerRoster(parsed, slot, pc);
  const workCmd = requireFlag(parsed, 'work-cmd');
  const baseRef = flag(parsed, 'base-ref');
  const intFlag = (name: string, min: number): number | undefined => {
    const raw = flag(parsed, name);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min) throw new Error(`--${name} must be an integer >= ${min}`);
    return value;
  };
  const heartbeatMs = intFlag('heartbeat-ms', 10);
  const sessionMs = intFlag('session-heartbeat-ms', 10);
  const pushMs = intFlag('push-timeout-ms', 100);
  const maxClaims = intFlag('max-claims', 1);
  const client = createClientFromFile(path.resolve(requireFlag(parsed, 'config')));
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const loop = new WorkerLoop({
    slotId: slot,
    client,
    worktrees,
    repoDir,
    work: async ({ cardId, claim, worktree }) => {
      const env = {
        ...process.env,
        V5_SLOT: slot,
        V5_CARD_ID: cardId,
        V5_CLAIM_ID: String(claim.claim_id),
        V5_EPOCH: String(claim.epoch),
        V5_BRANCH: worktree.branch,
        V5_WORKTREE: worktree.path,
        V5_BASE_SHA: worktree.base_sha,
        V5_SCOPE: JSON.stringify(claim.scope ?? []),
      };
      // Keep stdout for the final JSON summary; work command output goes to stderr.
      const result = spawnSync(String(workCmd), { cwd: worktree.path, env, shell: true, stdio: ['inherit', process.stderr, 'inherit'] });
      if (result.error) throw new Error(`work command failed: ${result.error.message}`);
      if (result.status !== 0) throw new Error(`work command exited with code ${result.status ?? 'null'}`);
    },
    resolveBaseSha: (claim) => resolveClaimBase(repoDir, baseRef ? { ...claim, base_branch: baseRef } : claim, { fetch: true }),
    ...(heartbeatMs !== undefined ? { heartbeatIntervalMs: heartbeatMs } : {}),
    ...(sessionMs !== undefined ? { sessionHeartbeatIntervalMs: sessionMs } : {}),
    ...(pushMs !== undefined ? { pushTimeoutMs: pushMs } : {}),
    onLog: (line) => console.error(redactSecrets(line)),
  });
  try {
    const summary = await loop.run({ signal: controller.signal, ...(maxClaims !== undefined ? { maxClaims } : {}) });
    printJson({ ok: true, slot_id: slot, claims: summary.claims, submitted: summary.submitted });
    return 0;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

/** Run the review command without blocking heartbeats; abort kills the command tree. */
function runReviewCommand(command: string, opts: { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal }): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: opts.cwd,
      env: opts.env,
      shell: true,
      stdio: ['inherit', process.stderr, 'inherit'],
      windowsHide: true,
    });
    let aborted = false;
    const killTree = (): void => {
      if (aborted) return;
      aborted = true;
      if (child.pid && process.platform === 'win32') {
        try {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        } catch {
          child.kill();
        }
      } else {
        child.kill('SIGTERM');
      }
    };
    const onAbort = (): void => killTree();
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      opts.signal.removeEventListener('abort', onAbort);
      fn();
    };
    child.once('error', (error) => {
      finish(() => reject(new Error(`review command failed: ${error.message}`)));
    });
    child.once('close', (code, signal) => {
      finish(() => {
        if (aborted || opts.signal.aborted) {
          reject(new Error('review command aborted'));
        } else if (code !== 0) {
          reject(new Error(`review command exited with code ${code ?? signal ?? 'null'}`));
        } else {
          resolve();
        }
      });
    });
  });
}

async function adminReviewer(parsed: Parsed): Promise<number> {
  if (parsed.sub === 'wait') {
    const configPath = path.resolve(requireFlag(parsed, 'config'));
    const cursor = Number(flag(parsed, 'cursor') ?? '0');
    const timeoutMs = Number(flag(parsed, 'timeout-ms') ?? '25000');
    if (!Number.isInteger(cursor) || cursor < 0) throw new Error('--cursor must be a non-negative integer');
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > 60_000) throw new Error('--timeout-ms must be 0..60000');
    const client = createClientFromFile(configPath);
    // Keep the slot online for the whole wait so the coordinator can wake it with review.available.
    await client.slotHeartbeat();
    const result = await client.waitEvents(cursor, timeoutMs);
    printJson({ ok: true, events: result?.events ?? [], cursor: result?.cursor ?? cursor, timed_out: Boolean(result?.timed_out) });
    return 0;
  }
  if (parsed.sub === 'claim') {
    const configPath = path.resolve(requireFlag(parsed, 'config'));
    const cardId = flag(parsed, 'card');
    const takeover = parsed.flags['takeover'] === true;
    const client = createClientFromFile(configPath);
    // A claim starts a review session: refresh the slot session so the reviewer shows online at once.
    await client.slotHeartbeat();
    const review = await client.claimReview({
      ...(cardId ? { card_id: cardId } : {}),
      ...(takeover ? { takeover: true } : {}),
    });
    printJson({ ok: true, review });
    return 0;
  }
  if (parsed.sub === 'heartbeat') {
    const configPath = path.resolve(requireFlag(parsed, 'config'));
    const reviewId = positiveIntFlag(parsed, 'review');
    const client = createClientFromFile(configPath);
    // The review lease does not show the slot online (reviewer alerts, re-review first refusal): refresh the session too.
    await client.slotHeartbeat();
    const review = await client.heartbeatReview(reviewId);
    printJson({ ok: true, review });
    return 0;
  }
  if (parsed.sub === 'packet') {
    const configPath = path.resolve(requireFlag(parsed, 'config'));
    const reviewId = positiveIntFlag(parsed, 'review');
    const client = createClientFromFile(configPath);
    const packet = await client.getReviewPacket(reviewId);
    printJson({ ok: true, packet });
    return 0;
  }
  if (parsed.sub === 'approve') {
    const configPath = path.resolve(requireFlag(parsed, 'config'));
    const reviewId = positiveIntFlag(parsed, 'review');
    const client = createClientFromFile(configPath);
    // Bind what the reviewer actually read: the packet binding tuple, not local guesses.
    const packet = await client.getReviewPacket(reviewId);
    const binding = packet?.binding ?? {};
    const headSha = String(binding.head_sha ?? '');
    const scopeDigest = String(binding.scope_digest ?? '');
    const manifestDigest = String(binding.manifest_digest ?? '');
    if (!headSha || !scopeDigest || !manifestDigest) {
      throw new Error('review packet is missing the binding tuple (head_sha, scope_digest, manifest_digest)');
    }
    const review = await client.approveReview(reviewId, {
      head_sha: headSha,
      scope_digest: scopeDigest,
      manifest_digest: manifestDigest,
    });
    printJson({ ok: true, review });
    return 0;
  }
  if (parsed.sub === 'request-changes') {
    const configPath = path.resolve(requireFlag(parsed, 'config'));
    const reviewId = positiveIntFlag(parsed, 'review');
    const noteFile = flag(parsed, 'note-file');
    const inline = flag(parsed, 'note');
    const note = (noteFile ? readFileSync(path.resolve(noteFile), 'utf8') : inline ?? '').trim();
    if (!note) throw new Error('--note or --note-file with one consolidated gap list is required');
    const client = createClientFromFile(configPath);
    const review = await client.requestChangesReview(reviewId, { note });
    printJson({ ok: true, review });
    return 0;
  }
  if (parsed.sub === 'pool') return await adminReviewerPool(parsed);
  if (parsed.sub !== 'run') {
    throw new Error('usage: reviewer wait|claim|heartbeat|packet|approve|request-changes|run|pool --config <client.json> ... (see usage below)');
  }
  const pc = requireFlag(parsed, 'pc');
  const slot = requireFlag(parsed, 'slot');
  const rosterPath = flag(parsed, 'roster');
  if (rosterPath) {
    const roster = parseRosterConfig(readFileSync(path.resolve(rosterPath), 'utf8'));
    const issues = validateRosterConfig(roster);
    if (issues.length > 0) throw new Error(`invalid roster: ${issues.join('; ')}`);
    const role = roleOfSlot(roster, slot);
    if (!role) throw new Error(`slot ${slot} is not in the roster`);
    if (role.role !== 'reviewer') throw new Error(`slot ${slot} is a ${role.role}, not a reviewer`);
    if (role.pc !== pc) throw new Error(`slot ${slot} belongs to PC ${role.pc}, not ${pc}`);
  }
  const reviewCmd = requireFlag(parsed, 'review-cmd');
  const repoDir = path.resolve(flag(parsed, 'repo') ?? process.cwd());
  if (!existsSync(repoDir)) throw new Error(`--repo directory not found: ${repoDir}`);
  const intFlag = (name: string, min: number): number | undefined => {
    const raw = flag(parsed, name);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min) throw new Error(`--${name} must be an integer >= ${min}`);
    return value;
  };
  const heartbeatMs = intFlag('heartbeat-ms', 10);
  const sessionMs = intFlag('session-heartbeat-ms', 10);
  const maxReviews = intFlag('max-reviews', 1);
  const client = createClientFromFile(path.resolve(requireFlag(parsed, 'config')));
  const status = await client.status();
  const initialCursor = Number(status?.events_last_seq ?? 0);
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const loop = new ReviewerLoop({
    slotId: slot,
    client,
    initialCursor: Number.isFinite(initialCursor) ? initialCursor : 0,
    review: async ({ review, packet, signal }) => {
      const tempDir = mkdtempSync(path.join(os.tmpdir(), 'v5-review-'));
      try {
        const packetFile = path.join(tempDir, 'packet.json');
        const verdictFile = path.join(tempDir, 'verdict.json');
        writeFileSync(packetFile, JSON.stringify(packet, null, 2), 'utf8');
        const env = {
          ...process.env,
          V5_SLOT: slot,
          V5_REVIEW_ID: String(review.review_id),
          V5_CARD_ID: review.card_id,
          V5_CLAIM_ID: String(review.claim_id),
          V5_EPOCH: String(review.epoch),
          V5_HEAD_SHA: String(review.head_sha ?? ''),
          V5_SCOPE_DIGEST: String(review.scope_digest ?? ''),
          V5_MANIFEST_DIGEST: String(review.manifest_digest ?? ''),
          V5_PACKET_FILE: packetFile,
          V5_VERDICT_FILE: verdictFile,
        };
        // Keep stdout for the final JSON summary; review command output goes to stderr.
        // Async spawn keeps lease/session heartbeats running while the command works.
        await runReviewCommand(String(reviewCmd), { cwd: repoDir, env, signal });
        if (!existsSync(verdictFile)) throw new Error('review command did not write a verdict file');
        let raw: unknown;
        try {
          raw = JSON.parse(readFileSync(verdictFile, 'utf8'));
        } catch {
          throw new Error('review verdict file is not valid JSON');
        }
        return parseReviewerVerdict(raw);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
    ...(heartbeatMs !== undefined ? { heartbeatIntervalMs: heartbeatMs } : {}),
    ...(sessionMs !== undefined ? { sessionHeartbeatIntervalMs: sessionMs } : {}),
    onLog: (line) => console.error(redactSecrets(line)),
  });
  try {
    const summary = await loop.run({ signal: controller.signal, ...(maxReviews !== undefined ? { maxReviews } : {}) });
    printJson({ ok: true, slot_id: slot, reviews: summary.reviews, approved: summary.approved, changes: summary.changes });
    return 0;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

const REVIEWER_POOL_USAGE = [
  'usage: reviewer pool <report|drafts|show|propose|approve|reject|withdraw|split|audit|sync> --config <client.json> ...',
  '  reviewer pool report --config <client.json>',
  '  reviewer pool drafts --config <client.json> [--state proposed|approved|rejected|synced|withdrawn] [--card <ID>]',
  '  reviewer pool show --config <client.json> --draft <id>',
  '  reviewer pool propose --config <client.json> --file <card.md> [--note <text>] [--split-of <ID>] [--repo <dir>]',
  '  reviewer pool approve --config <client.json> --draft <id> [--note <text>]',
  '  reviewer pool reject --config <client.json> --draft <id> [--note <text>]',
  '  reviewer pool withdraw --config <client.json> --draft <id>',
  '  reviewer pool split --config <client.json> --card <ID> --drafts <file1,file2,...> [--note <text>] [--repo <dir>]',
  '  reviewer pool audit --config <client.json> --card <ID> --verdict ok|follow_up --note <text> [--follow-up-file <card.md>] [--repo <dir>]',
  '  reviewer pool sync --config <client.json>',
].join('\n');

/** Read a card draft file with LF line endings (card files must be LF-only). */
function readCardDraftFile(filePath: string): string {
  const resolved = path.resolve(filePath);
  if (!existsSync(resolved)) throw new Error(`draft file not found: ${resolved}`);
  return readFileSync(resolved, 'utf8').replace(/\r\n/g, '\n');
}

function positiveIntFlag(parsed: Parsed, name: string): number {
  const raw = requireFlag(parsed, name);
  if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new Error(`--${name} must be a positive integer`);
  return Number(raw);
}

async function adminReviewerPool(parsed: Parsed): Promise<number> {
  const action = parsed.rest[0] ?? '';
  if (!action) throw new Error(REVIEWER_POOL_USAGE);
  const client = createClientFromFile(path.resolve(requireFlag(parsed, 'config')));
  const repoDir = flag(parsed, 'repo');
  const tracked = repoDir ? trackedFilesIn(path.resolve(repoDir)) : undefined;
  const trackedField = tracked ? { tracked_files: tracked } : {};
  if (action === 'report') {
    printJson({ ok: true, report: await client.poolReport() });
    return 0;
  }
  if (action === 'drafts') {
    const state = flag(parsed, 'state');
    const card = flag(parsed, 'card');
    printJson({ ok: true, drafts: await client.listDrafts({ ...(state ? { state } : {}), ...(card ? { card_id: card } : {}) }) });
    return 0;
  }
  if (action === 'show') {
    printJson({ ok: true, draft: await client.getDraft(positiveIntFlag(parsed, 'draft')) });
    return 0;
  }
  if (action === 'propose') {
    const content = readCardDraftFile(requireFlag(parsed, 'file'));
    const note = flag(parsed, 'note');
    const splitOf = flag(parsed, 'split-of');
    const draft = await client.proposeCard({
      content,
      ...(note ? { note } : {}),
      ...(splitOf ? { split_of: splitOf } : {}),
      ...trackedField,
    });
    printJson({ ok: true, draft });
    return 0;
  }
  if (action === 'approve' || action === 'reject') {
    const draftId = positiveIntFlag(parsed, 'draft');
    const note = flag(parsed, 'note');
    const input = note !== undefined ? { note } : {};
    const draft = action === 'approve' ? await client.approveDraft(draftId, input) : await client.rejectDraft(draftId, input);
    printJson({ ok: true, draft });
    return 0;
  }
  if (action === 'withdraw') {
    printJson({ ok: true, draft: await client.withdrawDraft(positiveIntFlag(parsed, 'draft')) });
    return 0;
  }
  if (action === 'split') {
    const cardId = requireFlag(parsed, 'card');
    const files = requireFlag(parsed, 'drafts')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (files.length === 0) throw new Error('--drafts needs at least one card file');
    const drafts = files.map((file) => ({ content: readCardDraftFile(file), ...trackedField }));
    const note = flag(parsed, 'note');
    const result = await client.splitCard(cardId, { drafts, ...(note ? { note } : {}) });
    printJson({ ok: true, ...result });
    return 0;
  }
  if (action === 'audit') {
    const cardId = requireFlag(parsed, 'card');
    const verdict = requireFlag(parsed, 'verdict');
    if (verdict !== 'ok' && verdict !== 'follow_up') throw new Error('--verdict must be ok or follow_up');
    const note = requireFlag(parsed, 'note');
    const followUpFile = flag(parsed, 'follow-up-file');
    const followUp = followUpFile ? { content: readCardDraftFile(followUpFile), ...trackedField } : undefined;
    const audit = await client.auditAccepted({ card_id: cardId, verdict, note, ...(followUp ? { follow_up: followUp } : {}) });
    printJson({ ok: true, audit });
    return 0;
  }
  if (action === 'sync') {
    printJson({ ok: true, sync: await client.requestPoolSync() });
    return 0;
  }
  throw new Error(REVIEWER_POOL_USAGE);
}

/** Import v4 cards and statuses into an empty coordinator DB (C7 cutover step 5). */
function adminImport(parsed: Parsed): number {
  const dbPath = requireFlag(parsed, 'db');
  if (!flag(parsed, 'state')) {
    throw new Error('--state <drained v4 state.json> is required for import (without it every card would import as ready)');
  }
  const dir = path.resolve(flag(parsed, 'dir') ?? 'docs/backlog');
  const lockPath = path.resolve(flag(parsed, 'lock') ?? 'docs/workflow-v5/cards.lock.json');
  const gitDir = path.resolve(flag(parsed, 'git-dir') ?? '.');
  const statuses = statusesFromStateFlag(parsed);
  const tracked = trackedFilesIn(gitDir);
  const imported = importCards({
    backlogDir: dir,
    trackedFiles: tracked,
    lockText: existsSync(lockPath) ? readFileSync(lockPath, 'utf8') : null,
    statuses,
  });
  if (imported.definition_errors.length > 0 || imported.frozen.length > 0) {
    printJson({ ok: false, definition_errors: imported.definition_errors, frozen: imported.frozen, card_count: imported.cards.length });
    return 1;
  }
  if (imported.diffs.length > 0 && parsed.flags['allow-lock-drift'] !== true) {
    printJson({
      ok: false,
      lock_diffs: imported.diffs,
      card_count: imported.cards.length,
      hint: 'cards.lock.json does not match the card files; regenerate the lock or pass --allow-lock-drift',
    });
    return 1;
  }
  const dryRun = parsed.flags['dry-run'] === true;
  // Dry-run must not create a database file; use an in-memory schema only.
  const db = dryRun ? openMemoryDb() : openAdminDb(dbPath);
  try {
    const summary = importCardsIntoDb(db, { cards: imported.cards, statuses, trackedFiles: tracked, dryRun });
    printJson({ ...summary, db: path.resolve(dbPath), cards_dir: dir });
    return 0;
  } finally {
    db.close();
  }
}

async function main(): Promise<number> {
  const parsed = parseArgv(process.argv.slice(2));
  try {
    switch (parsed.command) {
      case 'slot-token':
        return adminSlotToken(parsed);
      case 'gate-approve':
        return adminGateApprove(parsed);
      case 'doctor':
        return adminDoctor(parsed);
      case 'takeover':
        return adminTakeover(parsed);
      case 'cards':
        return adminCards(parsed);
      case 'import':
        return adminImport(parsed);
      case 'check-gate':
        return adminCheckGate(parsed);
      case 'backup':
        return adminBackup(parsed);
      case 'ruleset':
        return adminRuleset(parsed);
      case 'lan-cert':
        return adminLanCert(parsed);
      case 'serve':
        return await adminServe(parsed);
      case 'worker':
        return await adminWorker(parsed);
      case 'reviewer':
        return await adminReviewer(parsed);
      case 'breaker':
        return adminBreaker(parsed);
      case 'reconcile-merged':
        return adminReconcileMerged(parsed);
      default:
        console.error(
          [
            'usage: bun packages/coordinator/cli.ts <command> [flags]',
            '  slot-token add|rotate|revoke --db <path> --slot <id> [--role worker|reviewer] [--token-file <path>]',
            '  gate-approve --db <path> --dir <checkout> --by <name>',
            '  doctor --db <path> [--dir <checkout>]',
            '  check-gate --db <path> --dir <checkout> [--ref origin/main]',
            '  backup create --db <path> --work-dir <dir> --out-dir <dir> [--offhost <dir>] [--repo <dir>] --key-file <file>',
            '  backup verify --backup <file> --key-file <file>',
            '  backup restore --backup <file> --target <db> --key-file <file> [--overwrite]',
            '  ruleset plan | ruleset drift --current <ruleset.json> [--repo-settings <repo.json>]',
            '  lan-cert --out-dir <dir> --host <lan-ip-or-name> [--san <extra,...>] [--days N] [--force] [--openssl <path>]',
            '  takeover --db <path> --instance <id>',
            '  cards lock|verify|report --dir <backlog> --lock <lock> [--state <state.json>] [--git-dir <dir>] [--write] [--strict] [--out <file>]',
            '  import --db <path> --dir <backlog> --state <state.json> [--lock <lock>] [--git-dir <dir>] [--dry-run] [--allow-lock-drift]',
            '  serve --db <path> --instance <id> [--host 127.0.0.1] [--port 5185] [--tls-cert <file> --tls-key <file>] [--repo-dir <checkout>] [--takeover]',
            '        [--repo owner/name] [--app-id N --installation-id N --app-key-file <file>] [--dispatch-interval-ms N]',
            '        [--poll-interval-ms N] [--enqueue-interval-ms N]',
            '        [--backup-dir <dir> --backup-key-file <file>] [--backup-offhost-dir <dir>] [--backup-interval-ms N]',
            '  breaker clear --db <path> [--by <actor>]',
            '  reconcile-merged --db <path> --card <ID> --pr <n> [--by <name>] [--dry-run]',
            '  worker wait --config <client.json> [--cursor N] [--timeout-ms N] (refreshes the slot session heartbeat first)',
            '  worker heartbeat --config <client.json> [--claim <id>]',
            '  worker watch --config <client.json> --claim <id> --slot <slot> [--interval-ms N] [--max-ms N]',
            '        (background lease keeper; worker claim starts it, worker submit/release stops it)',
            '  worker claim --config <client.json> --card <ID> --repo <dir> --worktrees <root> --pc <pc> --slot <slot>',
            '        [--roster <file>] [--base-ref <branch>] [--no-watch] [--watch-interval-ms N] [--watch-max-ms N]',
            '  worker submit --config <client.json> --repo <dir> --worktrees <root> --pc <pc> --slot <slot>',
            '        --card <ID> --claim <id> --epoch <N> [--title <text>] [--body <text> | --body-file <file>]',
            '        [--base-ref <branch>] [--base-sha <sha>] [--roster <file>] [--push-timeout-ms N] [--wait-timeout-ms N]',
            '  worker release --config <client.json> --repo <dir> --worktrees <root> --pc <pc> --slot <slot> --claim <id>',
            '        [--roster <file>]',
            '  worker reconcile --config <client.json> --repo <dir> --worktrees <root> --pc <pc> --slot <slot> [--keep <claimId[:epoch]>,...]',
            '  worker run --config <client.json> --repo <dir> --worktrees <root> --pc <pc> --slot <slot> --work-cmd <command>',
            '        [--roster <file>] [--base-ref <branch>] [--heartbeat-ms N] [--session-heartbeat-ms N] [--push-timeout-ms N] [--max-claims N]',
            '  reviewer wait --config <client.json> [--cursor N] [--timeout-ms N] (refreshes the slot session heartbeat first)',
            '  reviewer claim --config <client.json> [--card <ID>] [--takeover]',
            '  reviewer heartbeat --config <client.json> --review <id>',
            '  reviewer packet --config <client.json> --review <id>',
            '  reviewer approve --config <client.json> --review <id>',
            '  reviewer request-changes --config <client.json> --review <id> (--note <text> | --note-file <file>)',
            '  reviewer run --config <client.json> --pc <pc> --slot <slot> --review-cmd <command>',
            '        [--repo <dir>] [--roster <file>] [--heartbeat-ms N] [--session-heartbeat-ms N] [--max-reviews N]',
            REVIEWER_POOL_USAGE,
            '  reviewer pool report|drafts|show|propose|approve|reject|withdraw|split|audit|sync --config <client.json> ... (see above)',
          ].join('\n'),
        );
        return 2;
    }
  } catch (error) {
    const body = errorBody(error);
    // Coded client/loop errors (WorkerLoopError, ClientConfigError) keep their
    // code on the CLI error line instead of being flattened to INTERNAL.
    const code = body.code === 'INTERNAL' ? (error as { code?: unknown } | null)?.code : undefined;
    const surfaced = typeof code === 'string' && code.length > 0 ? { code, message: body.message } : body;
    console.error(JSON.stringify({ ok: false, error: surfaced }));
    return 1;
  }
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().then((code) => process.exit(code));
}

export { main, parseArgv };
