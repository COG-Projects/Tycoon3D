#!/usr/bin/env bun
// Local admin CLI for the workflow v5 coordinator (no public endpoint):
//   v5 slot-token add|rotate|revoke
//   v5 gate-approve --db <path> --dir <checkout> --by <name>
//   v5 doctor --db <path>
//   v5 takeover --db <path> --instance <id>
//   v5 serve --db <path> --instance <id> [--host 127.0.0.1] [--port 5185] [--takeover]
// Run with: bun packages/coordinator/cli.ts <command> [flags]

import { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { COORDINATOR_STALE_MS, PROTOCOL_VERSION, WIP_STATES, errorBody } from './contract';
import { Coordinator } from './core';
import { ensureSchema, openDatabase, tx } from './db';
import { isProtectedGatePath, manifestDigest, pathsOverlap, sha256Hex } from './paths';
import { createApp } from './server';

interface Parsed {
  command: string;
  sub: string;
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
  return { command: positional[0] ?? '', sub: positional[1] ?? '', flags };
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
      printJson({ ok: true, slot_id: slotId, role, token, token_epoch: 1 });
      return 0;
    }
    if (parsed.sub === 'rotate') {
      if (!slotId) throw new Error('missing --slot');
      const slot = db.query('SELECT * FROM slots WHERE id = ?').get(slotId) as { token_epoch: number } | null;
      if (!slot) throw new Error(`slot ${slotId} not found`);
      const token = `v5_${randomBytes(32).toString('base64url')}`;
      const next = Number(slot.token_epoch) + 1;
      db.query('UPDATE slots SET token_hash = ?, token_epoch = ?, revoked = 0 WHERE id = ?').run(sha256Hex(token), next, slotId);
      db.query('INSERT INTO audit_log (at, actor, action, card_id, details) VALUES (?, ?, ?, NULL, ?)').run(
        Date.now(),
        'cli',
        'slot.token_rotated',
        JSON.stringify({ slot_id: slotId, token_epoch: next }),
      );
      printJson({ ok: true, slot_id: slotId, token, token_epoch: next });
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

function protectedFilesIn(dir: string): Record<string, string> {
  const ls = spawnSync('git', ['ls-files', '-z'], { cwd: dir, encoding: 'utf8', shell: false, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (ls.status !== 0) throw new Error(`git ls-files failed in ${dir}: ${ls.stderr.trim()}`);
  const files: Record<string, string> = {};
  for (const rel of ls.stdout.split('\0').filter(Boolean)) {
    if (!isProtectedGatePath(rel)) continue;
    const full = path.join(dir, rel);
    if (!existsSync(full)) continue;
    files[rel] = sha256Hex(readFileSync(full));
  }
  return files;
}

function adminGateApprove(parsed: Parsed): number {
  const dbPath = requireFlag(parsed, 'db');
  const dir = path.resolve(requireFlag(parsed, 'dir'));
  const by = flag(parsed, 'by') ?? 'owner';
  const files = protectedFilesIn(dir);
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

async function adminServe(parsed: Parsed): Promise<number> {
  const dbPath = requireFlag(parsed, 'db');
  const instance = flag(parsed, 'instance') ?? `coord-${process.pid}`;
  const host = flag(parsed, 'host') ?? '127.0.0.1';
  const port = Number(flag(parsed, 'port') ?? '5185');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port must be 1..65535');
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error('plain HTTP is only allowed on loopback; TLS or a private VPN is required for non-loopback hosts (C4)');
  }
  mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const coordinator = new Coordinator({ dbPath, instanceId: instance, takeover: Boolean(parsed.flags.takeover) });
  const app = createApp(coordinator);
  const server = Bun.serve({ hostname: host, port, fetch: (request) => app.fetch(request) });
  console.log(JSON.stringify({ ok: true, listening: `http://${host}:${server.port}`, instance_id: coordinator.instanceId, epoch: coordinator.epoch, note: 'outbox handlers are not attached in C2; dispatch runs in tests/C4' }));
  return 0;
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
      case 'serve':
        return await adminServe(parsed);
      default:
        console.error(
          [
            'usage: bun packages/coordinator/cli.ts <command> [flags]',
            '  slot-token add|rotate|revoke --db <path> --slot <id> [--role worker|reviewer]',
            '  gate-approve --db <path> --dir <checkout> --by <name>',
            '  doctor --db <path>',
            '  takeover --db <path> --instance <id>',
            '  serve --db <path> --instance <id> [--host 127.0.0.1] [--port 5185] [--takeover]',
          ].join('\n'),
        );
        return 2;
    }
  } catch (error) {
    const body = errorBody(error);
    console.error(JSON.stringify({ ok: false, error: body }));
    return 1;
  }
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().then((code) => process.exit(code));
}

export { main, parseArgv };
