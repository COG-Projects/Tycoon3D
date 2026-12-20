// Board CLI client: forwards commands to the local board broker when one is
// running, so every chat checkout mutates the same shared board state.
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export interface BoardClientConfig {
  url: string;
  pageUrl?: string;
  port?: number;
  pagePort?: number;
  pid?: number;
  root?: string;
  startedAt?: string;
  /** Bearer token for a broker reached over the LAN (second PC). Never commit client.json. */
  token?: string;
}

export interface ForwardResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function clientConfigPath(root: string): string {
  return path.join(root, '.agents', 'board', 'client.json');
}

// A git worktree has a `.git` file; the main checkout has a `.git` folder. A worktree
// must never write its own board state, so it needs the broker link from client.json.
function isWorktreeCheckout(root: string): boolean {
  try {
    const gitPath = path.join(root, '.git');
    return existsSync(gitPath) && statSync(gitPath).isFile();
  } catch {
    return false;
  }
}

export function readClientConfig(root: string): BoardClientConfig | null {
  const envUrl = (process.env.TYCOON_BOARD_URL ?? '').trim();
  if (envUrl) {
    const envToken = (process.env.TYCOON_BOARD_TOKEN ?? '').trim();
    return { url: envUrl.replace(/\/+$/, ''), ...(envToken ? { token: envToken } : {}) };
  }
  const file = clientConfigPath(root);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<BoardClientConfig>;
    if (typeof parsed.url !== 'string' || !/^https?:\/\//.test(parsed.url)) return null;
    const token = typeof parsed.token === 'string' && parsed.token.trim() ? parsed.token.trim() : undefined;
    return { ...parsed, url: parsed.url.replace(/\/+$/, ''), ...(token ? { token } : {}) };
  } catch {
    return null;
  }
}

const LOCAL_COMMANDS = new Set(['help', '--help', '-h', 'serve', 'client', 'cpu-watch']);

/**
 * Forward a board CLI command to the running broker. Returns null when no
 * broker is configured or the command must run locally. Throws when a broker
 * is configured but unreachable, so a chat never writes to a stale checkout
 * state by accident.
 */
export async function forwardCliToBroker(
  root: string,
  argv: string[],
  options: { agent?: string; timeoutMs?: number; internal?: boolean } = {},
): Promise<ForwardResult | null> {
  if (options.internal || process.env.TYCOON_BOARD_INTERNAL === '1') return null;
  const command = argv[0];
  if (!command || LOCAL_COMMANDS.has(command)) return null;
  const config = readClientConfig(root);
  if (!config) {
    if (isWorktreeCheckout(root)) {
      throw new Error(
        `This worktree has no board broker link (${clientConfigPath(root)}). Run \`bun run workspace link --from <main-checkout>\` so board commands reach the shared board instead of writing local state.`,
      );
    }
    return null;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 30000);
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (config.token) headers.authorization = `Bearer ${config.token}`;
    const response = await fetch(`${config.url}/command`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        argv,
        agent: options.agent ?? process.env.BOARD_AGENT ?? undefined,
        cwd: process.cwd(),
        env: {
          BOARD_AGENT: process.env.BOARD_AGENT ?? undefined,
          TYCOON_CHAT_ID: process.env.TYCOON_CHAT_ID ?? undefined,
          TYCOON_ACCOUNT: process.env.TYCOON_ACCOUNT ?? undefined,
        },
      }),
      signal: controller.signal,
    });
    const text = await response.text();
    let body: { code?: number; stdout?: string; stderr?: string; error?: string };
    try {
      body = JSON.parse(text);
    } catch {
      body = { code: 1, stderr: `Board broker returned HTTP ${response.status}: ${text.slice(0, 300)}` };
    }
    if (typeof body.error === 'string' && body.code === undefined) {
      return { code: 1, stdout: '', stderr: `Error: ${body.error}\n` };
    }
    return {
      code: typeof body.code === 'number' ? body.code : response.ok ? 0 : 1,
      stdout: typeof body.stdout === 'string' ? body.stdout : '',
      stderr: typeof body.stderr === 'string' ? body.stderr : '',
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Board broker at ${config.url} is not reachable (${reason}). On the second PC, start the broker on PC 1 with \`bun run board:server --lan\` (or \`start-cluster.cmd\`). Otherwise start it with \`bun run board:server\`. Remove .agents/board/client.json only if you really mean to use local state.`,
    );
  } finally {
    clearTimeout(timeout);
  }
}
