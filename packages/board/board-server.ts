#!/usr/bin/env bun
// Local board broker:
// - Command API on 127.0.0.1:5181 (POST /command, GET /health), serialized.
// - Live page on 127.0.0.1:5180 with SSE (/api/events).
// - Lazy, debounced GitHub Issues mirror for changed cards (no polling/backfill).
// All board writes run through this process, so separate chat checkouts share
// one atomic board state in the canonical main checkout.
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOARD_ROOT } from './root';
import { buildBoardPageData, boardPageUrl, openInBrowser, startBoardPageServer, DEFAULT_BOARD_PAGE_PORT } from './board-page';
import { loadCards, makeCtx, type BoardState, type TaskCard, type TaskState } from './board';
import { clientConfigPath, type BoardClientConfig } from './client';
import { GitHubSyncScheduler, ensureGitHubMap, runGitHubSync, type GitHubSyncResult } from './github-sync';

export const DEFAULT_BOARD_COMMAND_PORT = 5181;
export const DEFAULT_BOARD_SERVER_PORT = DEFAULT_BOARD_PAGE_PORT;

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const BOARD_SCRIPT = path.join(MODULE_DIR, 'board.ts');

const ALLOWED_COMMANDS = new Set([
  'status', 'roster', 'swarm', 'next', 'claim', 'park', 'submit', 'note', 'now', 'heartbeat',
  'accept', 'release', 'reopen', 'add', 'open', 'close', 'allhands', 'verify', 'help',
]);
const READ_ONLY_COMMANDS = new Set(['status', 'roster', 'swarm', 'next', 'verify', 'help']);
const CARD_MUTATION_COMMANDS = new Set(['claim', 'park', 'submit', 'accept', 'release', 'reopen', 'add', 'note', 'allhands']);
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
  /** Enable the lazy GitHub Issues mirror (default: on unless TYCOON_GITHUB_SYNC=off). */
  githubSync?: boolean;
  /** Test hooks. */
  syncRunner?: Parameters<typeof runGitHubSync>[0]['runner'];
  gitRunner?: Parameters<typeof runGitHubSync>[0]['gitRunner'];
  ghPath?: string | null;
  syncDebounceMs?: number;
  syncMinIntervalMs?: number;
  syncMaxCards?: number;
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
  scheduler: GitHubSyncScheduler;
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

  let notifyPage: () => void = () => {};
  const pageServer = startBoardPageServer({
    port: options.pagePort ?? DEFAULT_BOARD_PAGE_PORT,
    hostname,
    getData: () => buildBoardPageData(root),
    subscribe: (notify) => {
      notifyPage = notify;
    },
  });
  const pagePort = pageServer.port ?? options.pagePort ?? DEFAULT_BOARD_PAGE_PORT;

  const now = options.now ?? Date.now;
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

  const handleCommand = async (request: BrokerCommandRequest): Promise<BrokerCommandResponse> => {
    const result = await executeBoardCommand(request, { root });
    notifyPage();
    if (CARD_MUTATION_COMMANDS.has(request.argv[0])) scheduler.schedule();
    return result;
  };

  const commandServer = Bun.serve({
    hostname,
    port: options.port ?? DEFAULT_BOARD_COMMAND_PORT,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
        return Response.json({
          ok: true,
          pid: process.pid,
          root,
          commandUrl: `http://${hostname}:${commandServer.port}`,
          pageUrl: `http://${hostname}:${pagePort}/`,
          sync: scheduler.last ? { ok: scheduler.last.ok, skipped: scheduler.last.skipped, lastSyncAt: scheduler.last.map.lastSyncAt, pendingFailures: scheduler.last.map.failures.count, error: scheduler.last.error } : null,
        });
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
    },
  });
  const commandPort = commandServer.port ?? options.port ?? DEFAULT_BOARD_COMMAND_PORT;
  const commandUrl = `http://${hostname}:${commandPort}`;
  const pageUrl = boardPageUrl(pagePort);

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

  const notify = (): void => {
    try {
      notifyPage();
    } catch {
      // SSE broadcast must never break a command response.
    }
  };

  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    scheduler.stop();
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
    scheduler,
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
}

export function parseBrokerArgs(argv: string[]): BrokerCliArgs {
  let help = false;
  let open = true;
  let port: number | undefined;
  let pagePort: number | undefined;
  let githubSync = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--no-open') open = false;
    else if (arg === '--open') open = true;
    else if (arg === '--no-github') githubSync = false;
    else if (arg === '--port' || arg === '--page-port') {
      const next = argv[i + 1];
      if (next === undefined || !/^\d+$/.test(next.trim())) throw new Error(`Invalid ${arg}. Use a whole number from 0 to 65535.`);
      const value = Number(next.trim());
      if (value < 0 || value > 65535) throw new Error(`Invalid ${arg}. Use a whole number from 0 to 65535.`);
      if (arg === '--port') port = value; else pagePort = value;
      i++;
    } else {
      throw new Error(`Unknown option: ${arg}. Use --port <n>, --page-port <n>, --no-open, --no-github or --help.`);
    }
  }
  return { help, port, pagePort, open, githubSync };
}

const BROKER_HELP = `Tycoon 3D board server (broker + live page)

Usage:
  bun run board:server [--port 5181] [--page-port 5180] [--no-open] [--no-github]
  bun run board server [--port 5181] [--page-port 5180]

Role:
  command API  http://127.0.0.1:5181  POST /command (serialized board commands)
  live page    http://127.0.0.1:5180  account dashboard with SSE updates
  client.json  .agents/board/client.json (written for chat checkouts)
  GitHub sync  changed cards only, debounced + min interval, failure backoff

Options:
  --port <n>       Command API port (default 5181).
  --page-port <n>  Live page port (default 5180).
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
    });
    if (!options.quiet) {
      console.log(`Board command API: ${broker.commandUrl}/command`);
      console.log(`Live board page:   ${broker.pageUrl} (SSE updates)`);
      console.log(`Broker state root: ${broker.root}`);
      console.log(args.githubSync ? 'GitHub mirror:     changed cards only, debounced, with backoff.' : 'GitHub mirror:     off for this run.');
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
