// GitHub CLI resolver and runner. Keeps every `gh` call testable and avoids
// shell quoting issues on Windows.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export interface RunnerResult {
  status: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: { cwd?: string; env?: Record<string, string | undefined>; timeoutMs?: number },
) => RunnerResult;

export const defaultRunner: CommandRunner = (command, args, options = {}) => {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 30_000,
    windowsHide: true,
  });
  if (result.error) {
    return { status: 127, stdout: result.stdout ?? '', stderr: result.error.message };
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};

const WINDOWS_GH_CANDIDATES = [
  'C:\\Program Files\\GitHub CLI\\gh.exe',
  'C:\\Program Files (x86)\\GitHub CLI\\gh.exe',
];

/** Find `gh` on PATH, or in its standard Windows install folder. */
export function resolveGhPath(
  env: Record<string, string | undefined> = process.env,
  options: { platform?: string; exists?: (file: string) => boolean } = {},
): string | null {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const explicit = (env.GH_PATH ?? '').trim();
  if (explicit && exists(explicit)) return explicit;
  if (platform === 'win32') {
    for (const candidate of WINDOWS_GH_CANDIDATES) {
      if (exists(candidate)) return candidate;
    }
  }
  // On Unix and on Windows PATH, return the plain name and let the OS resolve it.
  if (platform !== 'win32') return 'gh';
  // Windows: check PATH entries for gh.exe / gh.cmd.
  const pathValue = env.PATH ?? env.Path ?? '';
  for (const dir of pathValue.split(';')) {
    const trimmed = dir.trim().replace(/^"|"$/g, '');
    if (!trimmed) continue;
    for (const name of ['gh.exe', 'gh.cmd', 'gh.bat']) {
      const candidate = `${trimmed.replace(/[\\/]+$/, '')}\\${name}`;
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

export function runGh(
  args: string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; runner?: CommandRunner; ghPath?: string | null } = {},
): RunnerResult {
  const runner = options.runner ?? defaultRunner;
  const gh = options.ghPath !== undefined ? options.ghPath : resolveGhPath(process.env);
  if (!gh) {
    return {
      status: 127,
      stdout: '',
      stderr: 'GitHub CLI (gh) was not found. Install it from https://cli.github.com/ and run `gh auth login`.',
    };
  }
  return runner(gh, args, { cwd: options.cwd, env: options.env });
}

export interface GitHubRepoInfo {
  owner: string;
  name: string;
  slug: string;
}

/** Parse owner/name from an HTTPS, SSH or shorthand remote. */
export function parseRepoSlug(remoteUrl: string): GitHubRepoInfo | null {
  const text = remoteUrl.trim();
  if (!text) return null;
  const shorthand = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(text);
  if (shorthand && !text.includes(':') && !text.includes('/'.repeat(2))) {
    const owner = shorthand[1];
    const name = shorthand[2].replace(/\.git$/, '');
    return { owner, name, slug: `${owner}/${name}` };
  }
  const patterns = [
    /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
    /^git@[^:]+:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const owner = match[1];
    const name = match[2].replace(/\.git$/, '');
    if (owner && name) return { owner, name, slug: `${owner}/${name}` };
  }
  return null;
}

/** Ask gh for the current repo slug (one API-free call). */
export function detectRepo(
  cwd: string,
  options: { runner?: CommandRunner; ghPath?: string | null } = {},
): GitHubRepoInfo | null {
  const result = runGh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], {
    cwd,
    runner: options.runner,
    ghPath: options.ghPath,
  });
  if (result.status === 0) {
    const parsed = parseRepoSlug(result.stdout.trim());
    if (parsed) return parsed;
  }
  const remote = (options.runner ?? defaultRunner)('git', ['remote', 'get-url', 'origin'], { cwd });
  if (remote.status === 0) return parseRepoSlug(remote.stdout);
  return null;
}
