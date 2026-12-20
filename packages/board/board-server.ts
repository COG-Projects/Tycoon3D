#!/usr/bin/env bun
// Local board broker:
// - Command API on 127.0.0.1:5181 (POST /command, GET /health), serialized.
// - Live page on 127.0.0.1:5180 with SSE (/api/events).
// - Optional LAN mode (`--lan [ip]`) for a second PC: token-protected command API
//   and read-only live page on this PC's LAN IPv4; join details go to ignored
//   .agents/board/join.json (token persists in ignored .agents/board/lan-token).
// - Lazy, debounced GitHub Issues mirror for changed cards (no polling/backfill).
// All board writes run through this process, so separate chat checkouts share
// one atomic board state in the canonical main checkout.
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { hostname as osHostname, networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOARD_ROOT } from './root';
import { buildBoardPageData, openInBrowser, startBoardPageServer, DEFAULT_BOARD_PAGE_PORT } from './board-page';
import { loadCards, makeCtx, type BoardState, type TaskCard, type TaskState } from './board';
import { clientConfigPath, type BoardClientConfig } from './client';
import { GitHubSyncScheduler, ensureGitHubMap, refreshOpenPrs, runGitHubSync, type GitHubSyncResult } from './github-sync';
import type { CommandRunner } from './gh';
import { isSnapshotEnabled, StateSnapshotScheduler } from './snapshot';
import {
  DEFAULT_CPU_SAMPLE_MS,
  SystemCpuSampler,
  accountIds,
  isKnownAccount,
  recordCpuSample,
  resetCpuSamples,
  validateCpuReport,
  type CpuTimes,
} from './cpu-monitor';

export const DEFAULT_BOARD_COMMAND_PORT = 5181;
export const DEFAULT_BOARD_SERVER_PORT = DEFAULT_BOARD_PAGE_PORT;

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const BOARD_SCRIPT = path.join(MODULE_DIR, 'board.ts');

/** Ignored file with the persistent LAN join token. */
export const LAN_TOKEN_FILE = 'lan-token';
/** Ignored file with the current LAN join URL, page URL and token. */
export const JOIN_FILE = 'join.json';

/** True for a dotted IPv4 address such as 192.168.1.20. */
export function isIPv4(value: string): boolean {
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) && value.split('.').every((part) => Number(part) <= 255);
}

/** Pick the LAN IPv4 address for LAN mode: an explicit address or the first non-internal IPv4. */
export function resolveLanHost(option: boolean | string): string {
  if (typeof option === 'string') {
    const host = option.trim();
    if (!isIPv4(host)) throw new Error(`Invalid --lan address "${host}". Use an IPv4 address such as 192.168.1.20.`);
    return host;
  }
  const candidates: string[] = [];
  for (const nets of Object.values(networkInterfaces())) {
    for (const net of nets ?? []) {
      if (!net.internal && (net.family === 'IPv4' || String(net.family) === '4')) candidates.push(net.address);
    }
  }
  if (candidates.length === 0) throw new Error('No LAN IPv4 address found. Connect this PC to your network or pass --lan <ip>.');
  return candidates[0];
}

/** Load the persistent LAN join token, or create one in ignored .agents/board/lan-token. */
export function loadOrCreateLanToken(root: string): string {
  const file = path.join(root, '.agents', 'board', LAN_TOKEN_FILE);
  try {
    const existing = readFileSync(file, 'utf8').trim();
    if (/^[A-Za-z0-9_-]{16,}$/.test(existing)) return existing;
  } catch {
    // No token yet; create one below.
  }
  const token = randomBytes(24).toString('base64url');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${token}\n`, 'utf8');
  return token;
}

/** Constant-time bearer-token check for LAN command requests. */
export function isAuthorizedRequest(req: Request, token: string): boolean {
  const header = req.headers.get('authorization') ?? '';
  if (!header.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice('Bearer '.length), 'utf8');
  const expected = Buffer.from(token, 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const ALLOWED_COMMANDS = new Set([
  'status', 'roster', 'swarm', 'next', 'claim', 'park', 'submit', 'note', 'now', 'heartbeat',
  'accept', 'release', 'reopen', 'add', 'open', 'close', 'allhands', 'verify', 'help',
  'propose', 'suggest', 'dismiss', 'approve', 'decline',
]);
const READ_ONLY_COMMANDS = new Set(['status', 'roster', 'swarm', 'next', 'verify', 'help']);
const CARD_MUTATION_COMMANDS = new Set([
  'claim', 'park', 'submit', 'accept', 'release', 'reopen', 'add', 'note', 'allhands',
  'propose', 'suggest', 'dismiss', 'approve', 'decline',
]);
const MAX_BODY_BYTES = 64 * 1024;
const MAX_ARGS = 48;
const MAX_ARG_LEN = 4_000;
const COMMAND_TIMEOUT_MS = 45_000;

export interface BrokerCommandRequest {
  argv: string[];
  agent?: string;
  cwd?: string;
  env?: Record<string, string | undefined>;
}

export interface BrokerCommandResponse {
  code: number;
  stdout: string;
  stderr: string;
}

/** Read state without writing or taking the board lock (sync snapshot only). */
export function readStateSnapshot(root: string): BoardState {
  const empty: BoardState = { version: 2, updatedAt: new Date().toISOString(), tasks: {}, notes: [] };
  const file = path.join(root, '.agents', 'board', 'state.json');
  if (!existsSync(file)) return empty;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<BoardState>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    return {
      version: 2,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : empty.updatedAt,
      tasks: (parsed.tasks && typeof parsed.tasks === 'object' ? parsed.tasks : {}) as Record<string, TaskState>,
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      live: parsed.live,
      activity: parsed.activity,
      activeSlots: parsed.activeSlots,
      allHands: parsed.allHands,
    };
  } catch {
    return empty;
  }
}

export function validateCommandRequest(body: unknown): BrokerCommandRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Command body must be a JSON object.');
  const input = body as Partial<BrokerCommandRequest>;
  if (!Array.isArray(input.argv) || input.argv.length === 0) throw new Error('argv must be a non-empty string array.');
  if (input.argv.length > MAX_ARGS) throw new Error('Too many arguments.');
  const argv = input.argv.map((item) => {
    if (typeof item !== 'string') throw new Error('Every argv item must be a string.');
    if (item.length > MAX_ARG_LEN) throw new Error('Argument is too long.');
    if (/[\r\n\0]/.test(item)) throw new Error('Arguments must be single-line text.');
    return item;
  });
  if (!ALLOWED_COMMANDS.has(argv[0])) {
    throw new Error(`Command "${argv[0]}" is not allowed through the broker. Run server/page commands directly.`);
  }
  const agent = typeof input.agent === 'string' && input.agent.trim() ? input.agent.trim() : undefined;
  const cwd = typeof input.cwd === 'string' ? input.cwd : undefined;
  const env: Record<string, string | undefined> = {};
  if (input.env && typeof input.env === 'object' && !Array.isArray(input.env)) {
    for (const key of ['BOARD_AGENT', 'TYCOON_CHAT_ID', 'TYCOON_ACCOUNT'] as const) {
      const value = input.env[key];
      if (typeof value === 'string') env[key] = value;
    }
  }
  return { argv, agent, cwd, env };
}

export interface ExecuteOptions {
  root: string;
  internalScript?: string;
  spawn?: typeof Bun.spawn;
}

/** Run one board CLI command in a child process against the canonical root. */
export async function executeBoardCommand(request: BrokerCommandRequest, options: ExecuteOptions): Promise<BrokerCommandResponse> {
  const spawn = options.spawn ?? Bun.spawn;
  const env: Record<string, string | undefined> = {
    ...process.env,
    TYCOON_BOARD_INTERNAL: '1',
    TYCOON_BOARD_ROOT: options.root,
    ...request.env,
  };
  if (request.agent) env.BOARD_AGENT = request.agent;
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = spawn([process.execPath, options.internalScript ?? BOARD_SCRIPT, ...request.argv], {
      cwd: options.root,
      env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
  } catch (error) {
    return { code: 127, stdout: '', stderr: `Could not spawn board CLI: ${error instanceof Error ? error.message : String(error)}` };
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // Process already ended.
    }
  }, COMMAND_TIMEOUT_MS);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ]);
    return {
      code: timedOut ? 124 : typeof exitCode === 'number' ? exitCode : 1,
      stdout,
      stderr: timedOut ? `${stderr}Error: board command timed out.` : stderr,
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface BrokerOptions {
  root?: string;
  /** Command API port. 0 picks a free port (tests). */
  port?: number;
  /** Page/SSE port. 0 picks a free port (tests). */
  pagePort?: number;
  hostname?: string;
  /** Also serve on this PC's LAN IPv4 for a second PC (true = auto-detect, string = explicit IP). */
  lan?: boolean | string;
  /** LAN join token. Default: load or create ignored .agents/board/lan-token. */
  lanToken?: string;
  /** Enable the lazy GitHub Issues mirror (default: on unless TYCOON_GITHUB_SYNC=off). */
  githubSync?: boolean;
  /** Refresh the open-PR cache for Review & merge (default: on unless TYCOON_OPEN_PRS_SYNC=off). */
  openPrsSync?: boolean;
  /** Open-PR cache refresh interval in ms (default 60000, minimum 15000). */
  openPrsIntervalMs?: number;
  /** Account id of this PC (the broker host) for the CPU meter. Default: first account ("a"). */
  cpuAccount?: string;
  /** Local CPU sampling interval in ms (default 3000; 0 disables local sampling). Test hook. */
  cpuSampleIntervalMs?: number;
  /** CPU times reader override (tests). */
  cpuTimesReader?: () => CpuTimes;
  /** Test hooks. */
  syncRunner?: Parameters<typeof runGitHubSync>[0]['runner'];
  gitRunner?: Parameters<typeof runGitHubSync>[0]['gitRunner'];
  ghPath?: string | null;
  syncDebounceMs?: number;
  syncMinIntervalMs?: number;
  syncMaxCards?: number;
  /** Enable debounced state snapshots (default: on unless TYCOON_BOARD_SNAPSHOT=off). */
  snapshot?: boolean;
  snapshotDebounceMs?: number;
  snapshotBackoffBaseMs?: number;
  snapshotBackoffMaxMs?: number;
  snapshotRemote?: string;
  snapshotGitRunner?: CommandRunner;
  now?: () => number;
  /** Do not write client.json (tests). */
  writeClientFile?: boolean;
}

export interface BoardBroker {
  root: string;
  commandPort: number;
  pagePort: number;
  commandUrl: string;
  pageUrl: string;
  clientFile: string;
  pageServer: ReturnType<typeof Bun.serve>;
  commandServer: ReturnType<typeof Bun.serve>;
  /** Present when LAN mode is on. */
  lan?: { host: string; commandUrl: string; pageUrl: string; token: string; code: string; joinFile: string };
  scheduler: GitHubSyncScheduler;
  snapshotScheduler: StateSnapshotScheduler | null;
  notify: () => void;
  stop: () => void;
  enqueue: <T>(task: () => Promise<T> | T) => Promise<T>;
  lastSync: () => GitHubSyncResult | null;
}

export function startBoardBroker(options: BrokerOptions = {}): BoardBroker {
  const root = path.resolve(options.root ?? process.env.TYCOON_BOARD_ROOT ?? BOARD_ROOT);
  const hostname = options.hostname ?? '127.0.0.1';
  const writeClientFile = options.writeClientFile ?? true;
  const clientFile = clientConfigPath(root);
  const localCpuAccount = options.cpuAccount ?? accountIds()[0] ?? 'a';
  if (!isKnownAccount(localCpuAccount)) {
    throw new Error(`Unknown CPU account "${localCpuAccount}". Valid accounts: ${accountIds().join(', ')}.`);
  }
  // CPU samples live only in broker memory; a fresh broker starts empty.
  resetCpuSamples();

  const notifyPages: Array<() => void> = [];
  const pageServer = startBoardPageServer({
    port: options.pagePort ?? DEFAULT_BOARD_PAGE_PORT,
    hostname,
    getData: () => buildBoardPageData(root),
    subscribe: (notify) => {
      notifyPages.push(notify);
    },
  });
  const pagePort = pageServer.port ?? options.pagePort ?? DEFAULT_BOARD_PAGE_PORT;

  const now = options.now ?? Date.now;
  const snapshotOn = options.snapshot ?? isSnapshotEnabled(process.env);
  const snapshotScheduler = snapshotOn
    ? new StateSnapshotScheduler({
        root,
        debounceMs: options.snapshotDebounceMs,
        backoffBaseMs: options.snapshotBackoffBaseMs,
        backoffMaxMs: options.snapshotBackoffMaxMs,
        remote: options.snapshotRemote,
        gitRunner: options.snapshotGitRunner,
        now,
      })
    : null;
  const githubOn = options.githubSync ?? (process.env.TYCOON_GITHUB_SYNC ?? 'on') !== 'off';
  // Persist the mirror baseline now, before any card change is flushed, so the
  // first lazy sync includes cards changed after the broker started. Old
  // untouched accepted cards stay older than startedAt and are never mirrored.
  const mirrorStartedAt = new Date(now()).toISOString();
  if (githubOn) {
    try {
      ensureGitHubMap(root, mirrorStartedAt);
    } catch {
      // The mirror is optional; never block the board on its map file.
    }
  }
  const scheduler = new GitHubSyncScheduler(
    () => {
      if (!githubOn) {
        return {
          ok: true,
          synced: [],
          created: [],
          edited: [],
          skipped: 'dry-run',
          map: { version: 1, repo: '', startedAt: new Date(now()).toISOString(), cards: {}, failures: { count: 0, nextAttemptAt: null } },
        };
      }
      let cards: TaskCard[] = [];
      try {
        cards = loadCards(makeCtx(root));
      } catch {
        cards = [];
      }
      const state = readStateSnapshot(root);
      const result = runGitHubSync({
        root,
        cards,
        state,
        runner: options.syncRunner,
        gitRunner: options.gitRunner,
        ghPath: options.ghPath,
        now,
        startedAt: mirrorStartedAt,
        maxCards: options.syncMaxCards,
      });
      return result;
    },
    {
      debounceMs: options.syncDebounceMs,
      minIntervalMs: options.syncMinIntervalMs,
      now,
    },
  );

  // One command at a time across all chat checkouts.
  let chain: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(task: () => Promise<T> | T): Promise<T> => {
    const run = chain.then(task, task);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const notify = (): void => {
    for (const notifyPage of notifyPages) {
      try {
        notifyPage();
      } catch {
        // SSE broadcast must never break a command response.
      }
    }
  };

  // Local CPU sampling for this PC (Account A by default). PC 2 posts its own
  // samples to /cpu/report with the LAN join token.
  const cpuSampler = new SystemCpuSampler({ readTimes: options.cpuTimesReader });
  const cpuIntervalMs = options.cpuSampleIntervalMs ?? DEFAULT_CPU_SAMPLE_MS;
  let cpuTimer: ReturnType<typeof setInterval> | null = null;
  const sampleLocalCpu = (): void => {
    const sample = cpuSampler.sample();
    if (!sample) return;
    const stored = recordCpuSample({ account: localCpuAccount, percent: sample.percent, cores: sample.cores, host: osHostname(), source: 'local', at: now() });
    if (stored) notify();
  };
  const stopCpu = (): void => {
    if (cpuTimer) {
      clearInterval(cpuTimer);
      cpuTimer = null;
    }
  };
  if (cpuIntervalMs > 0) {
    cpuSampler.sample(); // baseline for the first computed sample
    cpuTimer = setInterval(sampleLocalCpu, Math.max(10, cpuIntervalMs));
    const timer = cpuTimer as unknown as { unref?: () => void };
    if (typeof timer.unref === 'function') timer.unref();
  }

  // Open-PR cache for the Review & merge column. One cheap `gh pr list` call per
  // interval plus a short debounce after card mutations. Failures back off.
  const openPrsOn = options.openPrsSync ?? (process.env.TYCOON_OPEN_PRS_SYNC ?? 'on') !== 'off';
  const openPrsIntervalMs = Math.max(15_000, options.openPrsIntervalMs ?? 60_000);
  let openPrsBusy = false;
  let openPrsFailures = 0;
  let openPrsNextAt = 0;
  let openPrsTimer: ReturnType<typeof setInterval> | null = null;
  let openPrsKick: ReturnType<typeof setTimeout> | null = null;
  const refreshOpenPrsNow = (): void => {
    if (!openPrsOn || openPrsBusy) return;
    const at = now();
    if (at < openPrsNextAt) return;
    openPrsBusy = true;
    try {
      const res = refreshOpenPrs({ root, now, runner: options.syncRunner, gitRunner: options.gitRunner, ghPath: options.ghPath });
      if (res.ok) {
        openPrsFailures = 0;
        openPrsNextAt = 0;
        notify();
      } else if (res.skipped === 'no-repo') {
        openPrsNextAt = at + 30 * 60_000;
      } else {
        openPrsFailures += 1;
        openPrsNextAt = at + Math.min(10, 2 ** openPrsFailures) * 60_000;
      }
    } catch {
      openPrsFailures += 1;
      openPrsNextAt = at + Math.min(10, 2 ** openPrsFailures) * 60_000;
    } finally {
      openPrsBusy = false;
    }
  };
  const scheduleOpenPrs = (): void => {
    if (!openPrsOn || openPrsKick) return;
    openPrsKick = setTimeout(() => {
      openPrsKick = null;
      refreshOpenPrsNow();
    }, 1_200);
    const kick = openPrsKick as unknown as { unref?: () => void };
    if (typeof kick.unref === 'function') kick.unref();
  };
  const stopOpenPrs = (): void => {
    if (openPrsTimer) {
      clearInterval(openPrsTimer);
      openPrsTimer = null;
    }
    if (openPrsKick) {
      clearTimeout(openPrsKick);
      openPrsKick = null;
    }
  };
  if (openPrsOn) {
    openPrsTimer = setInterval(refreshOpenPrsNow, openPrsIntervalMs);
    const timer = openPrsTimer as unknown as { unref?: () => void };
    if (typeof timer.unref === 'function') timer.unref();
    scheduleOpenPrs();
  }

  const handleCommand = async (request: BrokerCommandRequest): Promise<BrokerCommandResponse> => {
    const result = await executeBoardCommand(request, { root });
    notify();
    if (CARD_MUTATION_COMMANDS.has(request.argv[0])) {
      scheduler.schedule();
      scheduleOpenPrs();
    }
    if (snapshotScheduler && !READ_ONLY_COMMANDS.has(request.argv[0]) && result.code === 0) {
      snapshotScheduler.schedule();
    }
    return result;
  };

  interface CommandServerInfo {
    host: string;
    port: number;
    pageUrl: string;
  }

  const makeCommandFetch = (info: CommandServerInfo, requiredToken?: string) => {
    return async (req: Request): Promise<Response> => {
      if (requiredToken && !isAuthorizedRequest(req, requiredToken)) {
        return Response.json(
          {
            code: 1,
            stdout: '',
            stderr: 'Error: LAN board access needs the join code from PC 1. Run `bun run workspace join "<join code>"` in this checkout.\n',
          },
          { status: 401 },
        );
      }
      const url = new URL(req.url);
      if (url.pathname === '/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
        return Response.json({
          ok: true,
          pid: process.pid,
          root,
          commandUrl: `http://${info.host}:${info.port}`,
          pageUrl: info.pageUrl,
          sync: scheduler.last ? { ok: scheduler.last.ok, skipped: scheduler.last.skipped, lastSyncAt: scheduler.last.map.lastSyncAt, pendingFailures: scheduler.last.map.failures.count, error: scheduler.last.error } : null,
        });
      }
      if (url.pathname === '/cpu/report') {
        if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
        const contentType = req.headers.get('content-type') ?? '';
        if (!contentType.toLowerCase().includes('application/json')) {
          return Response.json({ ok: false, error: 'Use Content-Type: application/json.' }, { status: 415 });
        }
        const length = Number(req.headers.get('content-length') ?? '0');
        if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
          return Response.json({ ok: false, error: 'Request body too large.' }, { status: 413 });
        }
        try {
          const text = await req.text();
          if (text.length > MAX_BODY_BYTES) throw new Error('Request body too large.');
          const report = validateCpuReport(JSON.parse(text), localCpuAccount);
          const stored = recordCpuSample({ ...report, source: 'report', at: now() });
          if (!stored) throw new Error('CPU report could not be stored.');
          notify();
          return Response.json({ ok: true, at: new Date(stored.at).toISOString() });
        } catch (error) {
          return Response.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 400 });
        }
      }
      if (url.pathname !== '/command') return new Response('Not found', { status: 404 });
      if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
      const contentType = req.headers.get('content-type') ?? '';
      if (!contentType.toLowerCase().includes('application/json')) {
        return Response.json({ code: 1, stdout: '', stderr: '', error: 'Use Content-Type: application/json.' }, { status: 415 });
      }
      const length = Number(req.headers.get('content-length') ?? '0');
      if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
        return Response.json({ code: 1, stdout: '', stderr: '', error: 'Request body too large.' }, { status: 413 });
      }
      let request: BrokerCommandRequest;
      try {
        const text = await req.text();
        if (text.length > MAX_BODY_BYTES) throw new Error('Request body too large.');
        request = validateCommandRequest(JSON.parse(text));
      } catch (error) {
        return Response.json({ code: 1, stdout: '', stderr: '', error: error instanceof Error ? error.message : String(error) }, { status: 400 });
      }
      const result = await enqueue(() => handleCommand(request));
      return Response.json(result);
    };
  };

  const requestedCommandPort = options.port ?? DEFAULT_BOARD_COMMAND_PORT;
  const requestedPagePort = options.pagePort ?? DEFAULT_BOARD_PAGE_PORT;
  const localInfo: CommandServerInfo = { host: hostname, port: requestedCommandPort, pageUrl: `http://${hostname}:${pagePort}/` };
  const commandServer = Bun.serve({
    hostname,
    port: requestedCommandPort,
    fetch: makeCommandFetch(localInfo),
  });
  localInfo.port = commandServer.port ?? requestedCommandPort;
  const commandPort = localInfo.port;
  const commandUrl = `http://${hostname}:${commandPort}`;
  const pageUrl = localInfo.pageUrl;

  // Optional LAN mode for a second PC. Commands need the join token; the LAN
  // page is read-only. Loopback stays token-free and binds 127.0.0.1 only.
  let lanPageServer: ReturnType<typeof Bun.serve> | undefined;
  let lanCommandServer: ReturnType<typeof Bun.serve> | undefined;
  let lan: BoardBroker['lan'];
  const joinFile = path.join(root, '.agents', 'board', JOIN_FILE);
  if (options.lan) {
    try {
      const lanHost = resolveLanHost(options.lan);
      const lanToken = options.lanToken ?? loadOrCreateLanToken(root);
      lanPageServer = startBoardPageServer({
        port: requestedPagePort,
        hostname: lanHost,
        getData: () => buildBoardPageData(root),
        subscribe: (notifyPage) => {
          notifyPages.push(notifyPage);
        },
      });
      const lanPagePort = lanPageServer.port ?? requestedPagePort;
      const lanInfo: CommandServerInfo = { host: lanHost, port: requestedCommandPort, pageUrl: `http://${lanHost}:${lanPagePort}/` };
      lanCommandServer = Bun.serve({
        hostname: lanHost,
        port: requestedCommandPort,
        fetch: makeCommandFetch(lanInfo, lanToken),
      });
      lanInfo.port = lanCommandServer.port ?? requestedCommandPort;
      const lanCommandUrl = `http://${lanHost}:${lanInfo.port}`;
      lan = {
        host: lanHost,
        commandUrl: lanCommandUrl,
        pageUrl: lanInfo.pageUrl,
        token: lanToken,
        code: `${lanCommandUrl}#${lanToken}`,
        joinFile,
      };
      mkdirSync(path.dirname(joinFile), { recursive: true });
      const joinTmp = `${joinFile}.tmp-${process.pid}`;
      writeFileSync(
        joinTmp,
        `${JSON.stringify({ version: 1, url: lanCommandUrl, pageUrl: lanInfo.pageUrl, token: lanToken, code: `${lanCommandUrl}#${lanToken}`, createdAt: new Date(now()).toISOString() }, null, 2)}\n`,
        'utf8',
      );
      renameSync(joinTmp, joinFile);
    } catch (error) {
      try {
        lanCommandServer?.stop(true);
      } catch {
        // Ignore partial-start cleanup errors.
      }
      try {
        lanPageServer?.stop(true);
      } catch {
        // Ignore partial-start cleanup errors.
      }
      try {
        commandServer.stop(true);
      } catch {
        // Ignore partial-start cleanup errors.
      }
      try {
        pageServer.stop(true);
      } catch {
        // Ignore partial-start cleanup errors.
      }
      scheduler.stop();
      snapshotScheduler?.stop();
      stopOpenPrs();
      stopCpu();
      throw error;
    }
  } else {
    try {
      unlinkSync(joinFile);
    } catch {
      // No stale join file.
    }
  }

  const clientConfig: BoardClientConfig = {
    url: commandUrl,
    pageUrl,
    port: commandPort,
    pagePort,
    pid: process.pid,
    root,
    startedAt: new Date(now()).toISOString(),
  };
  if (writeClientFile) {
    mkdirSync(path.dirname(clientFile), { recursive: true });
    const tmp = `${clientFile}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(clientConfig, null, 2)}\n`, 'utf8');
    renameSync(tmp, clientFile);
  }

  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    scheduler.stop();
    snapshotScheduler?.stop();
    stopOpenPrs();
    stopCpu();
    try {
      commandServer.stop(true);
    } catch {
      // Ignore stop errors.
    }
    try {
      pageServer.stop(true);
    } catch {
      // Ignore stop errors.
    }
    try {
      lanCommandServer?.stop(true);
    } catch {
      // Ignore stop errors.
    }
    try {
      lanPageServer?.stop(true);
    } catch {
      // Ignore stop errors.
    }
    if (lan) {
      try {
        const current = JSON.parse(readFileSync(joinFile, 'utf8')) as { token?: string };
        if (current.token === lan.token) unlinkSync(joinFile);
      } catch {
        // Join file already gone.
      }
    }
    if (writeClientFile) {
      try {
        const current = JSON.parse(readFileSync(clientFile, 'utf8')) as Partial<BoardClientConfig>;
        if (current.pid === process.pid) unlinkSync(clientFile);
      } catch {
        // Client file already gone or belongs to another broker.
      }
    }
  };

  return {
    root,
    commandPort,
    pagePort,
    commandUrl,
    pageUrl,
    clientFile,
    pageServer,
    commandServer,
    ...(lan ? { lan } : {}),
    scheduler,
    snapshotScheduler,
    notify,
    stop,
    enqueue,
    lastSync: () => scheduler.last,
  };
}

export interface BrokerCliArgs {
  help: boolean;
  port?: number;
  pagePort?: number;
  open: boolean;
  githubSync: boolean;
  lan?: boolean | string;
}

export function parseBrokerArgs(argv: string[]): BrokerCliArgs {
  let help = false;
  let open = true;
  let port: number | undefined;
  let pagePort: number | undefined;
  let githubSync = true;
  let lan: boolean | string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--no-open') open = false;
    else if (arg === '--open') open = true;
    else if (arg === '--no-github') githubSync = false;
    else if (arg === '--lan') {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        if (!isIPv4(next.trim())) throw new Error(`Invalid --lan address "${next}". Use an IPv4 address such as 192.168.1.20.`);
        lan = next.trim();
        i++;
      } else {
        lan = true;
      }
    } else if (arg.startsWith('--lan=')) {
      const value = arg.slice('--lan='.length).trim();
      if (!value) lan = true;
      else if (!isIPv4(value)) throw new Error(`Invalid --lan address "${value}". Use an IPv4 address such as 192.168.1.20.`);
      else lan = value;
    } else if (arg === '--port' || arg === '--page-port') {
      const next = argv[i + 1];
      if (next === undefined || !/^\d+$/.test(next.trim())) throw new Error(`Invalid ${arg}. Use a whole number from 0 to 65535.`);
      const value = Number(next.trim());
      if (value < 0 || value > 65535) throw new Error(`Invalid ${arg}. Use a whole number from 0 to 65535.`);
      if (arg === '--port') port = value; else pagePort = value;
      i++;
    } else {
      throw new Error(`Unknown option: ${arg}. Use --port <n>, --page-port <n>, --lan [ip], --no-open, --no-github or --help.`);
    }
  }
  return { help, port, pagePort, open, githubSync, lan };
}

const BROKER_HELP = `Tycoon 3D board server (broker + live page)

Usage:
  bun run board:server [--port 5181] [--page-port 5180] [--lan [ip]] [--no-open] [--no-github]
  bun run board server [--port 5181] [--page-port 5180]

Role:
  command API  http://127.0.0.1:5181  POST /command (serialized board commands)
  live page    http://127.0.0.1:5180  account dashboard with SSE updates
  client.json  .agents/board/client.json (written for chat checkouts)
  GitHub sync  changed cards only, debounced + min interval, failure backoff

Options:
  --port <n>       Command API port (default 5181).
  --page-port <n>  Live page port (default 5180).
  --lan [ip]       Also serve on this PC's LAN IPv4 so a second PC can join
                   (auto-detects the IP, or takes one such as 192.168.1.20).
                   LAN commands need the join token; join code goes to
                   .agents/board/join.json. Use only on a trusted local network.
  CPU meters       PC 1 (Account A) is sampled by the broker. On PC 2 keep
                   running: bun run board cpu-watch --account b
  --no-open        Do not open the page in a browser.
  --no-github      Disable the GitHub Issues mirror this run.
  --help           Show this help.`;

export async function runBoardBrokerCli(argv: string[] = process.argv.slice(2), options: { root?: string; quiet?: boolean; openUrl?: (url: string) => unknown } = {}): Promise<number> {
  let args: BrokerCliArgs;
  try {
    args = parseBrokerArgs(argv);
  } catch (error) {
    if (!options.quiet) console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (args.help) {
    if (!options.quiet) console.log(BROKER_HELP);
    return 0;
  }
  try {
    const broker = startBoardBroker({
      root: options.root ?? BOARD_ROOT,
      port: args.port,
      pagePort: args.pagePort,
      githubSync: args.githubSync,
      lan: args.lan,
    });
    if (!options.quiet) {
      console.log(`Board command API: ${broker.commandUrl}/command`);
      console.log(`Live board page:   ${broker.pageUrl} (SSE updates)`);
      console.log(`Broker state root: ${broker.root}`);
      console.log(args.githubSync ? 'GitHub mirror:     changed cards only, debounced, with backoff.' : 'GitHub mirror:     off for this run.');
      if (broker.lan) {
        console.log(`LAN sharing:       ON (trusted local network only)`);
        console.log(`LAN live page:     ${broker.lan.pageUrl}`);
        console.log(`Join code:         ${broker.lan.code}`);
        console.log(`PC 2 setup:        bun run workspace join "${broker.lan.code}" --account b`);
        console.log(`PC 2 CPU meter:    on PC 2 keep running: bun run board cpu-watch --account b`);
        console.log(`Join file:         ${broker.lan.joinFile}`);
      } else {
        console.log('LAN sharing:       off (local only). Add --lan to connect a second PC.');
      }
      console.log('Press Ctrl+C to stop.');
    }
    if (args.open) {
      const open = options.openUrl ?? openInBrowser;
      const opened = await open(broker.pageUrl);
      if (opened === false && !options.quiet) console.log(`Could not open a browser. Open this address by hand: ${broker.pageUrl}`);
    }
    const shutdown = (): void => {
      broker.stop();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    process.on('exit', () => broker.stop());
    return 0;
  } catch (error) {
    if (!options.quiet) console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const isBrokerCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isBrokerCli) {
  const code = await runBoardBrokerCli();
  if (code !== 0) process.exit(code);
}
