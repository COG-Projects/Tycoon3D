import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CPU_STALE_MS,
  SystemCpuSampler,
  cpuPercentBetween,
  cpuStatusFor,
  getCpuSample,
  parseCpuWatchArgs,
  readCpuTimes,
  recordCpuSample,
  resetCpuSamples,
  runCpuWatch,
  validateCpuReport,
  type CpuTimes,
} from '../../packages/board/cpu-monitor';
import { startBoardBroker, type BoardBroker } from '../../packages/board/board-server';
import { clientConfigPath } from '../../packages/board/client';

const temps: string[] = [];
const brokers: BoardBroker[] = [];

afterEach(() => {
  for (const broker of brokers.splice(0)) {
    try {
      broker.stop();
    } catch {
      // ignore
    }
  }
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  resetCpuSamples();
});

function miniBoard(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-cpu-'));
  temps.push(dir);
  const backlog = path.join(dir, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  writeFileSync(
    path.join(backlog, 'FND-090.md'),
    ['---', 'id: FND-090', 'title: Test card FND-090', 'stage: 1', 'lane: foundation', 'size: S', 'planned: false', 'deps: []', 'write_paths:', '  - src/sim/a.ts', 'acceptance:', '  - test only', '---', ''].join('\n'),
    'utf8',
  );
  return dir;
}

describe('CPU percentage math', () => {
  test('sums per-core CPU times and computes the busy share', () => {
    const times = readCpuTimes([
      { times: { user: 10, nice: 0, sys: 5, idle: 85, irq: 0 } },
      { times: { user: 30, nice: 0, sys: 10, idle: 60, irq: 0 } },
    ] as ReturnType<typeof os.cpus>);
    expect(times).toEqual({ idle: 145, total: 200 });
    expect(cpuPercentBetween({ idle: 100, total: 200 }, { idle: 175, total: 300 })).toBe(25);
    expect(cpuPercentBetween({ idle: 0, total: 0 }, { idle: 0, total: 100 })).toBe(100);
    expect(cpuPercentBetween({ idle: 0, total: 100 }, { idle: 100, total: 200 })).toBe(0);
    expect(cpuPercentBetween({ idle: 50, total: 100 }, { idle: 50, total: 100 })).toBeNull();
    expect(cpuPercentBetween({ idle: 120, total: 200 }, { idle: 220, total: 300 })).toBe(0);
    expect(cpuPercentBetween({ idle: 0, total: 0 }, { idle: 10, total: 100 })).toBe(90);
  });

  test('sampler primes its baseline, reports the next window and resets', () => {
    const snapshots: CpuTimes[] = [
      { idle: 0, total: 0 },
      { idle: 60, total: 100 },
      { idle: 160, total: 300 },
    ];
    const sampler = new SystemCpuSampler({ readTimes: () => snapshots.shift() ?? { idle: 160, total: 300 }, cores: 12 });
    expect(sampler.cores).toBe(12);
    expect(sampler.sample()).toBeNull();
    expect(sampler.sample()).toEqual({ percent: 40, cores: 12 });
    expect(sampler.sample()).toEqual({ percent: 50, cores: 12 });
    sampler.reset();
    expect(sampler.sample()).toBeNull();
  });
});

describe('CPU sample store and page status', () => {
  test('stores one fresh sample per known account and rejects bad values', () => {
    resetCpuSamples();
    expect(recordCpuSample({ account: 'z', percent: 10, cores: 4, source: 'report' })).toBeNull();
    expect(recordCpuSample({ account: 'b', percent: -1, cores: 4, source: 'report' })).toBeNull();
    expect(recordCpuSample({ account: 'b', percent: 101, cores: 4, source: 'report' })).toBeNull();
    expect(recordCpuSample({ account: 'b', percent: 10, cores: 0, source: 'report' })).toBeNull();
    expect(recordCpuSample({ account: 'b', percent: 10, cores: 1.5, source: 'report' })).toBeNull();
    expect(getCpuSample('b')).toBeNull();
    expect(cpuStatusFor('b', 1000)).toMatchObject({ percent: null, fresh: false, updatedAt: null, ageMs: null });

    const stored = recordCpuSample({ account: 'b', percent: 23.46, cores: 16, host: '  PC-TWO  ', source: 'report', at: 10_000 });
    expect(stored).toMatchObject({ account: 'b', percent: 23.5, cores: 16, host: 'PC-TWO', source: 'report', at: 10_000 });
    expect(cpuStatusFor('b', 11_000)).toEqual({
      percent: 23.5,
      cores: 16,
      host: 'PC-TWO',
      source: 'report',
      updatedAt: new Date(10_000).toISOString(),
      ageMs: 1000,
      fresh: true,
      staleAfterMs: CPU_STALE_MS,
    });
    expect(cpuStatusFor('b', 10_000 + CPU_STALE_MS).fresh).toBe(true);
    expect(cpuStatusFor('b', 10_000 + CPU_STALE_MS + 1).fresh).toBe(false);
    expect(cpuStatusFor('a', 11_000).percent).toBeNull();
  });

  test('validates CPU report bodies from PC 2', () => {
    expect(validateCpuReport({ account: 'b', percent: 42.5, cores: 8, host: 'PC2' }, 'a')).toEqual({ account: 'b', percent: 42.5, cores: 8, host: 'PC2' });
    expect(validateCpuReport({ account: 'b', percent: 0, cores: 1 }, 'a')).toEqual({ account: 'b', percent: 0, cores: 1 });
    expect(() => validateCpuReport(null, 'a')).toThrow(/JSON object/);
    expect(() => validateCpuReport({ account: 'z', percent: 1, cores: 1 }, 'a')).toThrow(/Unknown account/);
    expect(() => validateCpuReport({ account: 'a', percent: 1, cores: 1 }, 'a')).toThrow(/broker PC/);
    expect(() => validateCpuReport({ account: 'b', percent: 101, cores: 1 }, 'a')).toThrow(/percent/);
    expect(() => validateCpuReport({ account: 'b', percent: 5, cores: 0 }, 'a')).toThrow(/cores/);
    expect(() => validateCpuReport({ account: 'b', percent: 5, cores: 2, host: 'bad\nhost' }, 'a')).toThrow(/host/);
  });
});

describe('cpu-watch reporter arguments and once mode', () => {
  test('parses arguments and rejects invalid options', () => {
    expect(parseCpuWatchArgs([])).toMatchObject({ help: false, intervalMs: 3000, once: false });
    expect(parseCpuWatchArgs(['--account', 'b', '--interval', '5', '--once'])).toMatchObject({ account: 'b', intervalMs: 5000, once: true });
    expect(parseCpuWatchArgs(['--account=B', '--interval=1.5'])).toMatchObject({ account: 'b', intervalMs: 1500 });
    expect(parseCpuWatchArgs(['--help']).help).toBe(true);
    expect(() => parseCpuWatchArgs(['--account'])).toThrow(/Missing value/);
    expect(() => parseCpuWatchArgs(['--account', 'Bad Name'])).toThrow(/Invalid account/);
    expect(() => parseCpuWatchArgs(['--interval', '0.1'])).toThrow(/Invalid --interval/);
    expect(() => parseCpuWatchArgs(['--interval', '99'])).toThrow(/Invalid --interval/);
    expect(() => parseCpuWatchArgs(['--bogus'])).toThrow(/Unknown option/);
  });

  test('--once samples this PC and posts one report with the join token', async () => {
    const snapshots: CpuTimes[] = [
      { idle: 0, total: 0 },
      { idle: 50, total: 100 },
    ];
    const posted: Array<{ url: string; token: string; report: unknown }> = [];
    const logs: string[] = [];
    const code = await runCpuWatch(['--account', 'b', '--once'], {
      readConfig: () => ({ url: 'http://192.168.1.50:5181', token: 'join-token-0123456789' }),
      readTimes: () => snapshots.shift() ?? { idle: 50, total: 100 },
      cores: 16,
      sleep: async () => {},
      post: async (url, token, report) => {
        posted.push({ url, token, report });
      },
      log: (line) => logs.push(line),
      handleSignals: false,
    });
    expect(code).toBe(0);
    expect(posted).toEqual([{ url: 'http://192.168.1.50:5181', token: 'join-token-0123456789', report: { account: 'b', percent: 50, cores: 16, host: os.hostname() } }]);
    expect(logs.join('\n')).toContain('Sent CPU 50% (16 cores) for Account B');

    await expect(runCpuWatch(['--once'], { readConfig: () => ({ url: 'http://x', token: 't' }), handleSignals: false })).rejects.toThrow(/Missing --account/);
    await expect(runCpuWatch(['--account', 'b', '--once'], { readConfig: () => null, handleSignals: false })).rejects.toThrow(/No board broker link/);
    await expect(runCpuWatch(['--account', 'b', '--once'], { readConfig: () => ({ url: 'http://x' }), handleSignals: false })).rejects.toThrow(/LAN join token/);
  });
});

describe('broker CPU meters (PC 1 and PC 2)', () => {
  test('samples the local account in the broker and shows it on the page', async () => {
    const root = miniBoard();
    const snapshots: CpuTimes[] = [
      { idle: 0, total: 0 },
      { idle: 75, total: 100 },
    ];
    const broker = startBoardBroker({
      root,
      port: 0,
      pagePort: 0,
      hostname: '127.0.0.1',
      githubSync: false,
      writeClientFile: false,
      cpuSampleIntervalMs: 15,
      cpuTimesReader: () => snapshots.shift() ?? { idle: 75, total: 100 },
    });
    brokers.push(broker);
    let accountA: { cpu?: Record<string, unknown> } | undefined;
    for (let i = 0; i < 60; i++) {
      const data = (await (await fetch(`${broker.pageUrl}api/board`)).json()) as { accounts: Array<{ account: string; cpu?: Record<string, unknown> }> };
      accountA = data.accounts.find((item) => item.account === 'a');
      if (accountA?.cpu?.percent === 25) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(accountA?.cpu).toMatchObject({ percent: 25, source: 'local', fresh: true, host: os.hostname() });
    expect(typeof accountA?.cpu?.cores).toBe('number');
    expect(typeof accountA?.cpu?.updatedAt).toBe('string');
  });

  test('accepts PC 2 CPU reports on the token-protected LAN API and rejects bad ones', async () => {
    const root = miniBoard();
    const token = 'lan-cpu-token-0123456789';
    const broker = startBoardBroker({ root, port: 0, pagePort: 0, hostname: '127.0.0.1', lan: '127.0.0.1', lanToken: token, githubSync: false, writeClientFile: false, cpuSampleIntervalMs: 0 });
    brokers.push(broker);
    const lan = broker.lan!;
    const report = (body: unknown, auth = true) =>
      fetch(`${lan.commandUrl}/cpu/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });

    expect((await report({ account: 'b', percent: 30, cores: 8 }, false)).status).toBe(401);
    expect((await report({ account: 'a', percent: 10, cores: 8 })).status).toBe(400);
    expect((await report({ account: 'b', percent: 200, cores: 8 })).status).toBe(400);
    expect((await report({ account: 'b', percent: 10, cores: 0 })).status).toBe(400);
    const ok = await report({ account: 'b', percent: 37.25, cores: 12, host: 'PC-TWO' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true });

    const data = (await (await fetch(`${broker.pageUrl}api/board`)).json()) as { accounts: Array<{ account: string; cpu?: Record<string, unknown> }> };
    const accountA = data.accounts.find((item) => item.account === 'a');
    const accountB = data.accounts.find((item) => item.account === 'b');
    expect(accountA?.cpu).toMatchObject({ percent: null, fresh: false });
    expect(accountB?.cpu).toMatchObject({ percent: 37.3, cores: 12, host: 'PC-TWO', source: 'report', fresh: true });
  });

  test('cpu-watch --once from a linked PC 2 checkout posts a real sample to the LAN broker', async () => {
    const root = miniBoard();
    const token = 'lan-watch-token-0123456789';
    const broker = startBoardBroker({ root, port: 0, pagePort: 0, hostname: '127.0.0.1', lan: '127.0.0.1', lanToken: token, githubSync: false, writeClientFile: false, cpuSampleIntervalMs: 0 });
    brokers.push(broker);
    const lan = broker.lan!;
    const checkout = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-pc2-'));
    temps.push(checkout);
    mkdirSync(path.join(checkout, '.agents', 'board'), { recursive: true });
    writeFileSync(clientConfigPath(checkout), JSON.stringify({ url: lan.commandUrl, pageUrl: lan.pageUrl, token }), 'utf8');
    const boardScript = path.resolve(import.meta.dir, '../../packages/board/board.ts');
    const proc = Bun.spawn([process.execPath, boardScript, 'cpu-watch', '--account', 'b', '--once', '--warmup-ms', '200'], {
      cwd: checkout,
      env: { ...process.env, TYCOON_BOARD_ROOT: checkout, TYCOON_BOARD_URL: '', TYCOON_BOARD_TOKEN: '', TYCOON_BOARD_INTERNAL: '' },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ]);
    expect(stderr).toBe('');
    expect(exitCode).toBe(0);
    expect(stdout).toContain('Sent CPU');
    expect(stdout).toContain('for Account B');
    const data = (await (await fetch(`${broker.pageUrl}api/board`)).json()) as { accounts: Array<{ account: string; cpu?: Record<string, unknown> }> };
    const accountB = data.accounts.find((item) => item.account === 'b');
    const cpu = accountB?.cpu as { percent: number; cores: number; host: string; source: string; fresh: boolean } | undefined;
    expect(cpu?.fresh).toBe(true);
    expect(cpu?.source).toBe('report');
    expect(cpu?.cores).toBeGreaterThanOrEqual(1);
    expect(cpu?.percent).toBeGreaterThanOrEqual(0);
    expect(cpu?.percent).toBeLessThanOrEqual(100);
    expect(typeof cpu?.host).toBe('string');
  }, 20_000);
});
