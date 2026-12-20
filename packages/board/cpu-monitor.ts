// Per-PC CPU usage for the live board (one number per account = one PC).
//
// PC 1 (the broker host, Account A by default) is sampled in-process from
// os.cpus() times every few seconds. PC 2 (Account B) runs
// `bun run board cpu-watch --account b`, which samples its own os.cpus() times
// and posts the result to the broker's token-protected LAN API (/cpu/report).
// Samples live only in broker memory: they are never written to state.json,
// client.json or GitHub issues.
import os from 'node:os';
import { readClientConfig } from './client';
import { BOARD_ROOT } from './root';
import { ACCOUNTS } from './roster';

/** How often the broker samples its own CPU, and the PC 2 reporter posts. */
export const DEFAULT_CPU_SAMPLE_MS = 3_000;
/** A sample older than this is shown as stale (about four missed posts). */
export const CPU_STALE_MS = 12_000;
export const MAX_CPU_CORES = 1024;

export interface CpuTimes {
  idle: number;
  total: number;
}

export type CpuSource = 'local' | 'report';

export interface CpuSample {
  account: string;
  /** Busy share of all CPU time in the sample window, 0-100, one decimal. */
  percent: number;
  /** Logical CPU cores on that PC. */
  cores: number;
  host: string | null;
  /** Epoch ms when the sample was stored on the broker. */
  at: number;
  source: CpuSource;
}

export interface CpuStatus {
  percent: number | null;
  cores: number | null;
  host: string | null;
  source: CpuSource | null;
  updatedAt: string | null;
  ageMs: number | null;
  fresh: boolean;
  staleAfterMs: number;
}

/** Sum the per-core CPU times reported by Node/Bun (milliseconds). */
export function readCpuTimes(cpus = os.cpus()): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const times = cpu.times;
    const idleMs = Number.isFinite(times.idle) ? times.idle : 0;
    idle += idleMs;
    total += idleMs + (times.user || 0) + (times.nice || 0) + (times.sys || 0) + (times.irq || 0);
  }
  return { idle, total };
}

/** Busy CPU share between two time snapshots, 0-100 with one decimal, or null when no time passed. */
export function cpuPercentBetween(prev: CpuTimes, next: CpuTimes): number | null {
  const totalDelta = next.total - prev.total;
  const idleDelta = next.idle - prev.idle;
  if (!Number.isFinite(totalDelta) || !Number.isFinite(idleDelta) || totalDelta <= 0) return null;
  const busy = 1 - idleDelta / totalDelta;
  const clamped = Math.min(100, Math.max(0, busy * 100));
  return Math.round(clamped * 10) / 10;
}

/** Takes two CPU time snapshots and turns them into one busy percentage. */
export class SystemCpuSampler {
  private prev: CpuTimes | null = null;
  private readonly readTimes: () => CpuTimes;
  readonly cores: number;

  constructor(options: { readTimes?: () => CpuTimes; cores?: number } = {}) {
    this.readTimes = options.readTimes ?? (() => readCpuTimes());
    this.cores = options.cores ?? Math.max(1, typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length);
  }

  /** Forget the baseline; the next sample() only primes it. */
  reset(): void {
    this.prev = null;
  }

  /** First call primes the baseline and returns null; later calls return the busy percent. */
  sample(): { percent: number; cores: number } | null {
    const next = this.readTimes();
    const prev = this.prev;
    this.prev = next;
    if (!prev) return null;
    const percent = cpuPercentBetween(prev, next);
    return percent === null ? null : { percent, cores: this.cores };
  }
}

// Broker-memory store, keyed by account id. One sample per PC.
const samples = new Map<string, CpuSample>();

export function isKnownAccount(account: string): boolean {
  return ACCOUNTS.some((item) => item.id === account);
}

export function accountIds(): string[] {
  return ACCOUNTS.map((item) => item.id);
}

/** Forget every stored CPU sample (broker start and tests). */
export function resetCpuSamples(): void {
  samples.clear();
}

/** Store a validated CPU sample for one account. Returns null for invalid input. */
export function recordCpuSample(input: {
  account: string;
  percent: number;
  cores: number;
  host?: string | null;
  source: CpuSource;
  at?: number;
}): CpuSample | null {
  if (!isKnownAccount(input.account)) return null;
  if (typeof input.percent !== 'number' || !Number.isFinite(input.percent) || input.percent < 0 || input.percent > 100) return null;
  if (!Number.isInteger(input.cores) || input.cores < 1 || input.cores > MAX_CPU_CORES) return null;
  const host = typeof input.host === 'string' && input.host.trim() ? input.host.trim().replace(/[\r\n\0]/g, ' ').slice(0, 64) : null;
  const at = typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : Date.now();
  const sample: CpuSample = {
    account: input.account,
    percent: Math.round(input.percent * 10) / 10,
    cores: input.cores,
    host,
    at,
    source: input.source,
  };
  samples.set(input.account, sample);
  return sample;
}

export function getCpuSample(account: string): CpuSample | null {
  return samples.get(account) ?? null;
}

/** Page view of one account's CPU: null values until a sample arrives; fresh false when stale. */
export function cpuStatusFor(account: string, nowMs: number = Date.now()): CpuStatus {
  const sample = samples.get(account);
  if (!sample) {
    return { percent: null, cores: null, host: null, source: null, updatedAt: null, ageMs: null, fresh: false, staleAfterMs: CPU_STALE_MS };
  }
  const ageMs = Math.max(0, nowMs - sample.at);
  return {
    percent: sample.percent,
    cores: sample.cores,
    host: sample.host,
    source: sample.source,
    updatedAt: new Date(sample.at).toISOString(),
    ageMs,
    fresh: ageMs <= CPU_STALE_MS,
    staleAfterMs: CPU_STALE_MS,
  };
}

export interface CpuReportInput {
  account: string;
  percent: number;
  cores: number;
  host?: string;
}

/** Validate a /cpu/report body from a second PC. The broker's own account is sampled locally. */
export function validateCpuReport(body: unknown, localAccount: string): CpuReportInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('CPU report must be a JSON object.');
  const input = body as Record<string, unknown>;
  const account = typeof input.account === 'string' ? input.account.trim() : '';
  if (!isKnownAccount(account)) {
    throw new Error(`Unknown account "${account || '(missing)'}". Valid accounts: ${accountIds().join(', ')}.`);
  }
  if (account === localAccount) {
    throw new Error(`Account ${account.toUpperCase()} is the broker PC; its CPU is sampled by the broker.`);
  }
  if (typeof input.percent !== 'number' || !Number.isFinite(input.percent) || input.percent < 0 || input.percent > 100) {
    throw new Error('percent must be a number from 0 to 100.');
  }
  if (typeof input.cores !== 'number' || !Number.isInteger(input.cores) || input.cores < 1 || input.cores > MAX_CPU_CORES) {
    throw new Error(`cores must be a whole number from 1 to ${MAX_CPU_CORES}.`);
  }
  let host: string | undefined;
  if (input.host !== undefined) {
    if (typeof input.host !== 'string' || input.host.length > 64 || /[\r\n\0]/.test(input.host)) {
      throw new Error('host must be single-line text of 64 characters or fewer.');
    }
    host = input.host.trim() || undefined;
  }
  return { account, percent: input.percent, cores: input.cores, ...(host ? { host } : {}) };
}

/** Post one CPU report to the PC 1 LAN API (/cpu/report) with the join token. */
export async function postCpuReport(
  url: string,
  token: string,
  report: CpuReportInput,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const res = await fetchImpl(`${url.replace(/\/+$/, '')}/cpu/report`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  let parsed: { ok?: unknown; error?: unknown; stderr?: unknown } | null = null;
  try {
    parsed = JSON.parse(text) as { ok?: unknown; error?: unknown; stderr?: unknown };
  } catch {
    parsed = null;
  }
  if (!res.ok || !parsed || parsed.ok !== true) {
    const detail = parsed && typeof parsed.error === 'string' && parsed.error.trim()
      ? parsed.error.trim()
      : parsed && typeof parsed.stderr === 'string' && parsed.stderr.trim()
        ? parsed.stderr.trim().replace(/^Error:\s*/, '')
        : `HTTP ${res.status}`;
    throw new Error(detail);
  }
}

export interface CpuWatchArgs {
  help: boolean;
  account?: string;
  intervalMs: number;
  once: boolean;
  warmupMs: number;
}

export const CPU_WATCH_HELP = `Report this PC's CPU usage to the live board (second PC)

Usage:
  bun run board cpu-watch --account <b> [--interval <seconds>] [--once]

Run this on PC 2 in a checkout linked with \`bun run workspace join\`. It samples
this PC's CPU and posts one number (0-100%) to the PC 1 broker every few
seconds, so the live board shows a CPU meter for Account B (PC 2). PC 1's own
CPU is sampled by the broker; no setup is needed there.

Options:
  --account <id>      Account (PC) to report, for example b.
  --interval <sec>    Seconds between reports. Default 3 (range 0.5 to 60).
  --once              Send one sample and exit (for a quick check).
  --warmup-ms <ms>    Sample window for --once. Default 350.
  --help              Show this help.

Keep the window open while PC 2 is in use. The meter turns to "—" when reports
stop for 12 seconds.`;

export function parseCpuWatchArgs(argv: string[]): CpuWatchArgs {
  let help = false;
  let account: string | undefined;
  let intervalMs = DEFAULT_CPU_SAMPLE_MS;
  let once = false;
  let warmupMs = 350;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--once') {
      once = true;
    } else if (arg === '--account' || arg.startsWith('--account=')) {
      const value = arg === '--account' ? argv[++i] : arg.slice('--account='.length);
      if (value === undefined || !value.trim()) throw new Error('Missing value for --account. Use --account b.');
      account = value.trim().toLowerCase();
      if (!/^[a-z][a-z0-9]{0,7}$/.test(account)) throw new Error(`Invalid account "${value}". Use --account b.`);
    } else if (arg === '--interval' || arg.startsWith('--interval=')) {
      const value = arg === '--interval' ? argv[++i] : arg.slice('--interval='.length);
      const seconds = value === undefined ? NaN : Number(value);
      if (!Number.isFinite(seconds) || seconds < 0.5 || seconds > 60) throw new Error('Invalid --interval. Use seconds from 0.5 to 60.');
      intervalMs = Math.round(seconds * 1000);
    } else if (arg === '--warmup-ms' || arg.startsWith('--warmup-ms=')) {
      const value = arg === '--warmup-ms' ? argv[++i] : arg.slice('--warmup-ms='.length);
      const ms = value === undefined ? NaN : Number(value);
      if (!Number.isFinite(ms) || ms < 50 || ms > 10000) throw new Error('Invalid --warmup-ms. Use a whole number from 50 to 10000.');
      warmupMs = Math.round(ms);
    } else {
      throw new Error(`Unknown option: ${arg}. Use --account <id>, --interval <seconds>, --once or --help.`);
    }
  }
  return { help, ...(account ? { account } : {}), intervalMs, once, warmupMs };
}

export interface CpuWatchOptions {
  root?: string;
  readConfig?: typeof readClientConfig;
  readTimes?: () => CpuTimes;
  cores?: number;
  post?: (url: string, token: string, report: CpuReportInput) => Promise<void>;
  log?: (line: string) => void;
  error?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  handleSignals?: boolean;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Second-PC reporter: sample this PC's CPU and post it to the PC 1 LAN API. */
export async function runCpuWatch(argv: string[], options: CpuWatchOptions = {}): Promise<number> {
  const args = parseCpuWatchArgs(argv);
  const log = options.log ?? ((line: string) => console.log(line));
  const error = options.error ?? ((line: string) => console.error(line));
  if (args.help) {
    log(CPU_WATCH_HELP);
    return 0;
  }
  if (!args.account) throw new Error('Missing --account. Run on PC 2: bun run board cpu-watch --account b');
  if (!isKnownAccount(args.account)) throw new Error(`Unknown account "${args.account}". Valid accounts: ${accountIds().join(', ')}.`);
  const root = options.root ?? BOARD_ROOT;
  const config = (options.readConfig ?? readClientConfig)(root);
  if (!config) {
    throw new Error('No board broker link (.agents/board/client.json). On PC 2, run `bun run workspace join "<join code>" --account b` first.');
  }
  if (!config.token) {
    throw new Error('cpu-watch needs the PC 1 LAN join token in .agents/board/client.json. Run it on PC 2 after `bun run workspace join "<join code>" --account b`.');
  }
  const account = args.account;
  const label = account.toUpperCase();
  const token = config.token;
  const host = os.hostname();
  const post = options.post ?? postCpuReport;
  const sleep = options.sleep ?? defaultSleep;
  const sampler = new SystemCpuSampler({ readTimes: options.readTimes, cores: options.cores });
  sampler.sample(); // baseline

  if (args.once) {
    await sleep(args.warmupMs);
    const sample = sampler.sample();
    if (!sample) throw new Error('Could not read CPU times for this PC.');
    await post(config.url, token, { account, percent: sample.percent, cores: sample.cores, host });
    log(`Sent CPU ${sample.percent}% (${sample.cores} cores) for Account ${label} to ${config.url}.`);
    return 0;
  }

  log(`Reporting CPU for Account ${label} (PC 2) to ${config.url} every ${(args.intervalMs / 1000).toFixed(args.intervalMs % 1000 === 0 ? 0 : 1)} s. Keep this window open; Ctrl+C stops it.`);
  let stopping = false;
  const stop = (): void => {
    stopping = true;
  };
  const useSignals = options.handleSignals !== false;
  if (useSignals) {
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
  try {
    while (!stopping) {
      for (let waited = 0; waited < args.warmupMs && !stopping; waited += 100) await sleep(Math.min(100, args.warmupMs - waited));
      if (stopping) break;
      const sample = sampler.sample();
      if (!sample) {
        for (let waited = 0; waited < args.intervalMs && !stopping; waited += 100) await sleep(Math.min(100, args.intervalMs - waited));
        continue;
      }
      try {
        await post(config.url, token, { account, percent: sample.percent, cores: sample.cores, host });
        log(`Sent CPU ${sample.percent}% (${sample.cores} cores) for Account ${label}.`);
      } catch (err) {
        error(`CPU report failed: ${err instanceof Error ? err.message : String(err)}. Retrying in ${args.intervalMs / 1000} s.`);
      }
      for (let waited = 0; waited < args.intervalMs && !stopping; waited += 100) await sleep(Math.min(100, args.intervalMs - waited));
    }
  } finally {
    if (useSignals) {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  }
  return 0;
}

export async function runCpuWatchCli(argv: string[] = process.argv.slice(2), options: CpuWatchOptions = {}): Promise<number> {
  const root = options.root ?? ((process.env.TYCOON_BOARD_ROOT ?? '').trim() || BOARD_ROOT);
  try {
    return await runCpuWatch(argv, { ...options, root });
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
