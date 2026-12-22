import { describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ClientConfigError } from '../../packages/coordinator/client';
import {
  CLAIM_WATCH_INTERVAL_MS,
  CLAIM_WATCH_MAX_MS,
  claimWatchPaths,
  readClaimWatchState,
  runClaimWatch,
  startClaimWatcher,
  stopClaimWatcher,
  type ClaimWatchClient,
} from '../../packages/coordinator/claim-watch';
import { startHardenedServer } from '../../packages/coordinator/host';
import { makeEnv, seedManifest, tempDir, type Env } from './helpers';

const ROOT = path.resolve(import.meta.dir, '..', '..');

function runCli(
  args: string[],
  timeoutMs: number,
  env: Record<string, string> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['packages/coordinator/cli.ts', ...args], {
      cwd: ROOT,
      windowsHide: true,
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`worker CLI timeout after ${timeoutMs} ms: ${stderr}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function waitFor(check: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (check()) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function git(args: string[], cwd: string): string {
  const result = spawnSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', ...args],
    { cwd, encoding: 'utf8', timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
  );
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

/** Single-flight outbox dispatcher (the real serve loop is async on an interval). */
function startDispatcher(env: Env): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void env.c
      .dispatchOutbox()
      .catch(() => {})
      .finally(() => {
        busy = false;
      });
  }, 5);
  return () => clearInterval(timer);
}

describe('v5 chat worker automatic claim lease keeper', () => {
  test('beats the session and claim lease each interval and stops when the claim ends', async () => {
    const stateDir = tempDir('v5-claim-watch-');
    const paths = claimWatchPaths('agent-a1', 7, stateDir);
    let t = 1_000;
    const calls: string[] = [];
    let claimBeats = 0;
    let stateAfterFirstBeat: number | null = null;
    const client: ClaimWatchClient = {
      slotHeartbeat: async () => {
        calls.push(`session@${t}`);
        return { slot_id: 'agent-a1' };
      },
      heartbeatClaim: async (claimId: number) => {
        claimBeats += 1;
        calls.push(`claim:${claimId}@${t}`);
        if (claimBeats > 2) throw new ClientConfigError('CARD_STATE', 'claim is not in a leasable state (card in_review)');
        return { claim_id: claimId, slot_id: 'agent-a1', lease_expires_at: t + 600_000 };
      },
    };
    try {
      const summary = await runClaimWatch({
        client,
        slotId: 'agent-a1',
        claimId: 7,
        intervalMs: 100,
        maxMs: 10_000,
        stateDir,
        now: () => t,
        sleep: async (ms) => {
          t += ms;
          if (t === 1_100) stateAfterFirstBeat = readClaimWatchState(paths.state_file)?.beats ?? null;
        },
      });
      expect(summary).toMatchObject({
        slot_id: 'agent-a1',
        claim_id: 7,
        reason: 'ended',
        beats: 2,
        lease_expires_at: 1_100 + 600_000,
        last_error: 'CARD_STATE',
      });
      expect(stateAfterFirstBeat).toBe(1);
      expect(calls).toEqual(['session@1000', 'claim:7@1000', 'session@1100', 'claim:7@1100', 'session@1200', 'claim:7@1200']);
      expect(existsSync(paths.state_file)).toBe(false);
      expect(existsSync(paths.stop_file)).toBe(false);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test('retries transient errors and ends at the max lifetime', async () => {
    const stateDir = tempDir('v5-claim-watch-');
    let t = 0;
    let attempts = 0;
    const client: ClaimWatchClient = {
      slotHeartbeat: async () => {
        attempts += 1;
        throw new ClientConfigError('NETWORK', 'coordinator unreachable; no local fallback exists');
      },
      heartbeatClaim: async () => {
        throw new Error('claim heartbeat must not run when the session heartbeat fails');
      },
    };
    try {
      const summary = await runClaimWatch({
        client,
        slotId: 'agent-a1',
        claimId: 9,
        intervalMs: 100,
        maxMs: 250,
        stateDir,
        now: () => t,
        sleep: async (ms) => {
          t += ms;
        },
      });
      expect(summary).toMatchObject({ reason: 'max_lifetime', beats: 0, last_error: 'NETWORK' });
      expect(attempts).toBe(3);
      expect(existsSync(claimWatchPaths('agent-a1', 9, stateDir).state_file)).toBe(false);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test('stop file or abort signal ends the keeper before any heartbeat', async () => {
    const stateDir = tempDir('v5-claim-watch-');
    const paths = claimWatchPaths('agent-a1', 11, stateDir);
    let calls = 0;
    const client: ClaimWatchClient = {
      slotHeartbeat: async () => {
        calls += 1;
        return {};
      },
      heartbeatClaim: async () => {
        calls += 1;
        return {};
      },
    };
    try {
      // A stop file that arrives before the keeper's first check ends it without a heartbeat.
      writeFileSync(paths.stop_file, '{"requested_at":0}\n');
      const stopped = await runClaimWatch({
        client,
        slotId: 'agent-a1',
        claimId: 11,
        stateDir,
        now: () => 0,
        sleep: async () => {},
      });
      expect(stopped).toMatchObject({ reason: 'stopped', beats: 0 });
      expect(calls).toBe(0);
      expect(existsSync(paths.stop_file)).toBe(false);
      expect(existsSync(paths.state_file)).toBe(false);

      // stopClaimWatcher asks a running keeper (state file present) and leaves no stop file when it is gone.
      expect(stopClaimWatcher('agent-a1', 13, { stateDir })).toBe(false);
      expect(existsSync(claimWatchPaths('agent-a1', 13, stateDir).stop_file)).toBe(false);
      const runningPaths = claimWatchPaths('agent-a1', 14, stateDir);
      writeFileSync(runningPaths.state_file, '{"pid":1}\n');
      expect(stopClaimWatcher('agent-a1', 14, { stateDir })).toBe(true);
      expect(existsSync(runningPaths.stop_file)).toBe(true);

      const controller = new AbortController();
      controller.abort();
      const aborted = await runClaimWatch({
        client,
        slotId: 'agent-a1',
        claimId: 12,
        stateDir,
        signal: controller.signal,
        now: () => 0,
        sleep: async () => {},
      });
      expect(aborted).toMatchObject({ reason: 'stopped', beats: 0 });
      expect(calls).toBe(0);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test('startClaimWatcher spawns a detached worker watch and stopClaimWatcher writes the stop file', () => {
    const stateDir = tempDir('v5-claim-watch-');
    const cfgDir = tempDir('v5-claim-watch-cfg-');
    const configPath = path.join(cfgDir, 'client.json');
    writeFileSync(configPath, '{}');
    const spawns: Array<{ command: string; args: readonly string[]; options: any }> = [];
    let unreffed = false;
    try {
      const paths = claimWatchPaths('agent-a1', 5, stateDir);
      const handle = startClaimWatcher({
        configPath,
        slotId: 'agent-a1',
        claimId: 5,
        cliPath: '/repo/packages/coordinator/cli.ts',
        execPath: 'bun',
        intervalMs: 1_000,
        maxMs: 5_000,
        stateDir,
        now: () => 50_000,
        spawnFn: (command, args, options) => {
          spawns.push({ command, args, options });
          return {
            pid: 4242,
            unref: () => {
              unreffed = true;
            },
          };
        },
      });
      expect(handle).toMatchObject({
        enabled: true,
        pid: 4242,
        interval_ms: 1_000,
        max_ms: 5_000,
        expires_at: 55_000,
        state_file: paths.state_file,
      });
      expect(spawns.length).toBe(1);
      expect(spawns[0]!.command).toBe('bun');
      expect(spawns[0]!.args).toEqual([
        '/repo/packages/coordinator/cli.ts',
        'worker',
        'watch',
        '--config',
        path.resolve(configPath),
        '--claim',
        '5',
        '--slot',
        'agent-a1',
        '--interval-ms',
        '1000',
        '--max-ms',
        '5000',
      ]);
      expect(spawns[0]!.options).toMatchObject({ detached: true, stdio: 'ignore', windowsHide: true });
      expect(unreffed).toBe(true);

      // The keeper writes the state file when it starts; with it present, stop writes the stop file.
      expect(stopClaimWatcher('agent-a1', 5, { stateDir })).toBe(false);
      expect(existsSync(paths.stop_file)).toBe(false);
      writeFileSync(paths.state_file, '{"pid":4242}\n');
      expect(stopClaimWatcher('agent-a1', 5, { stateDir })).toBe(true);
      expect(existsSync(paths.stop_file)).toBe(true);

      const failed = startClaimWatcher({
        configPath,
        slotId: 'agent-a1',
        claimId: 6,
        cliPath: '/repo/packages/coordinator/cli.ts',
        stateDir,
        spawnFn: () => {
          throw Object.assign(new Error('spawn failed'), { code: 'ENOENT' });
        },
      });
      expect(failed).toMatchObject({ enabled: false, pid: null, error: 'ENOENT' });
      expect(CLAIM_WATCH_INTERVAL_MS).toBe(30_000);
      expect(CLAIM_WATCH_MAX_MS).toBe(3_600_000);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
      rmSync(cfgDir, { recursive: true, force: true });
    }
  });

  test('worker claim starts the lease keeper; it renews the lease and submit and release stop it', async () => {
    const env = makeEnv({ now: () => Date.now() });
    seedManifest(env.c);
    const slot = env.c.addSlot({ id: 'agent-a1', role: 'worker', pc: 'pc1', account: 'a' });
    env.c.addCard({ id: 'WC-WATCH-1', scope: ['src/cards/WC-WATCH-1/file.ts'], title: 'Watch card' });
    env.c.addCard({ id: 'WC-WATCH-2', scope: ['src/cards/WC-WATCH-2/file.ts'], title: 'Watch card 2' });
    const host = startHardenedServer(env.c, { host: '127.0.0.1', port: 0 });
    const stopDispatcher = startDispatcher(env);
    const cfgDir = tempDir('v5-claim-watch-cli-');
    const root = tempDir('v5-claim-watch-wt-');
    const stateDir = tempDir('v5-claim-watch-state-');
    const watchEnv = { TYCOON3D_CLAIM_WATCH_DIR: stateDir };
    const claimLease = (claimId: number): number =>
      Number((env.c.db.query('SELECT lease_expires_at FROM claims WHERE id = ?').get(claimId) as { lease_expires_at: number }).lease_expires_at);
    try {
      const configFile = path.join(cfgDir, 'client.json');
      writeFileSync(configFile, JSON.stringify({ protocol: '5.0', base_url: host.url, slot_token: slot.token }));
      const baseArgs = ['--config', configFile, '--repo', env.repoDir, '--worktrees', root, '--pc', 'pc1', '--slot', 'agent-a1'];

      // Auto-watch: claim starts the detached keeper with short test timings.
      const claimRes = await runCli(
        ['worker', 'claim', ...baseArgs, '--card', 'WC-WATCH-1', '--watch-interval-ms', '50', '--watch-max-ms', '30000'],
        30_000,
        watchEnv,
      );
      expect(claimRes.code, claimRes.stderr).toBe(0);
      const claimOut = JSON.parse(claimRes.stdout);
      expect(claimOut.watch).toMatchObject({ enabled: true, interval_ms: 50, max_ms: 30_000 });
      expect(typeof claimOut.watch.pid).toBe('number');
      const paths = claimWatchPaths('agent-a1', claimOut.claim_id, stateDir);
      expect(claimOut.watch.state_file).toBe(paths.state_file);
      const initialLease = claimLease(claimOut.claim_id);
      await waitFor(
        () => (readClaimWatchState(paths.state_file)?.beats ?? 0) >= 1 && claimLease(claimOut.claim_id) > initialLease,
        15_000,
        'the detached lease keeper to renew the claim lease',
      );

      // Submit stops the keeper: commit in the worktree, submit, then both keeper files are gone.
      mkdirSync(path.join(claimOut.worktree, 'src/cards/WC-WATCH-1'), { recursive: true });
      writeFileSync(path.join(claimOut.worktree, 'src/cards/WC-WATCH-1/file.ts'), 'export const watch = 1;\n');
      git(['add', '--', 'src/cards/WC-WATCH-1/file.ts'], claimOut.worktree);
      git(['commit', '-q', '-m', 'feat(WC-WATCH-1): keeper submit'], claimOut.worktree);
      const submitRes = await runCli(
        [
          'worker',
          'submit',
          ...baseArgs,
          '--card',
          'WC-WATCH-1',
          '--claim',
          String(claimOut.claim_id),
          '--epoch',
          String(claimOut.epoch),
          '--title',
          'WC-WATCH-1 keeper submit',
          '--body',
          'Files: src/cards/WC-WATCH-1/file.ts. Tests: focused pass.',
          '--push-timeout-ms',
          '10000',
        ],
        60_000,
        watchEnv,
      );
      expect(submitRes.code, submitRes.stderr).toBe(0);
      expect(JSON.parse(submitRes.stdout)).toMatchObject({ ok: true, card_id: 'WC-WATCH-1', state: 'in_review', worktree_removed: true });
      expect(env.c.cardView('WC-WATCH-1').status).toBe('in_review');
      await waitFor(() => !existsSync(paths.state_file) && !existsSync(paths.stop_file), 10_000, 'the lease keeper to exit after submit');

      // --no-watch: no keeper starts and the claim output says so.
      const claim2Res = await runCli(['worker', 'claim', ...baseArgs, '--card', 'WC-WATCH-2', '--no-watch'], 30_000, watchEnv);
      expect(claim2Res.code, claim2Res.stderr).toBe(0);
      const claim2Out = JSON.parse(claim2Res.stdout);
      expect(claim2Out.watch).toMatchObject({ enabled: false, reason: 'no_watch' });

      // Foreground watch against a live claim: renews the lease and ends at the max lifetime.
      const initialLease2 = claimLease(claim2Out.claim_id);
      const watchRes = await runCli(
        ['worker', 'watch', '--config', configFile, '--claim', String(claim2Out.claim_id), '--slot', 'agent-a1', '--interval-ms', '40', '--max-ms', '160'],
        30_000,
        watchEnv,
      );
      expect(watchRes.code, watchRes.stderr).toBe(0);
      const watchOut = JSON.parse(watchRes.stdout);
      expect(watchOut).toMatchObject({ ok: true, slot_id: 'agent-a1', claim_id: claim2Out.claim_id, reason: 'max_lifetime' });
      expect(watchOut.beats).toBeGreaterThanOrEqual(1);
      expect(claimLease(claim2Out.claim_id)).toBeGreaterThan(initialLease2);
      const paths2 = claimWatchPaths('agent-a1', claim2Out.claim_id, stateDir);
      expect(existsSync(paths2.state_file)).toBe(false);

      // Release claim 2, then a watch on the ended claim stops with CARD_STATE (no stop file shortcut).
      const release2 = await runCli(['worker', 'release', ...baseArgs, '--claim', String(claim2Out.claim_id)], 30_000, watchEnv);
      expect(release2.code, release2.stderr).toBe(0);
      rmSync(paths2.stop_file, { force: true });
      const endedRes = await runCli(
        ['worker', 'watch', '--config', configFile, '--claim', String(claim2Out.claim_id), '--slot', 'agent-a1', '--interval-ms', '40', '--max-ms', '5000'],
        30_000,
        watchEnv,
      );
      expect(endedRes.code, endedRes.stderr).toBe(0);
      expect(JSON.parse(endedRes.stdout)).toMatchObject({ ok: true, claim_id: claim2Out.claim_id, reason: 'ended', beats: 0, last_error: 'CARD_STATE' });
    } finally {
      stopDispatcher();
      host.stop();
      env.close();
      rmSync(stateDir, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
      rmSync(cfgDir, { recursive: true, force: true });
    }
  }, 60_000);
});
