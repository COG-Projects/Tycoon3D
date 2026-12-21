// Git bundle validation for the C2 push endpoint (section 5.1, 5.10, C1-12).
// Plumbing only: no checkout, no hooks, no config from the caller. Runs in a
// temporary bare repository under the OS temp dir and removes it afterwards.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUNDLE_MAX_BYTES } from './contract';
import { isProtectedGatePath, pathMatches, validateRepoPath } from './paths';

export interface BundleCheckInput {
  bundle: Uint8Array;
  baseSha: string;
  headSha: string;
  /** A git repository that contains the base commit (the coordinator mirror). */
  baseRepoDir: string;
  scope: readonly string[];
  /** Current remote head of the card branch, if the branch exists. */
  remoteHead?: string | null;
  maxBytes?: number;
}

export interface BundleChangedFile {
  path: string;
  status: 'A' | 'M' | 'D';
  mode: string | null;
}

export type BundleCheckResult =
  | {
      ok: true;
      headSha: string;
      baseSha: string;
      files: string[];
      changed: BundleChangedFile[];
      bytes: number;
    }
  | {
      ok: false;
      code: 'BUNDLE_REJECTED' | 'SCOPE_VIOLATION' | 'HEAD_MISMATCH' | 'GATE_PATH_PROTECTED';
      message: string;
    };

interface GitResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function emptyConfigFile(dir: string): string {
  const file = path.join(dir, 'gitconfig.empty');
  writeFileSync(file, '');
  return file;
}

function sanitizedEnv(configPath: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key === 'GIT_DIR' || key === 'GIT_WORK_TREE' || key === 'GIT_INDEX_FILE' || key === 'GIT_OBJECT_DIRECTORY') continue;
    env[key] = value;
  }
  env.GIT_CONFIG_GLOBAL = configPath;
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_ASKPASS = '';
  env.LC_ALL = 'C';
  return env;
}

export function runGit(args: string[], cwd: string, configPath: string, input?: Uint8Array): GitResult {
  const result = spawnSync('git', ['-c', 'core.hooksPath=', '-c', 'advice.detachedHead=false', ...args], {
    cwd,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    env: sanitizedEnv(configPath),
    maxBuffer: 32 * 1024 * 1024,
    input,
  });
  if (result.error) return { status: 1, stdout: result.stdout ?? '', stderr: result.error.message };
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function fail(code: Extract<BundleCheckResult, { ok: false }>['code'], message: string): BundleCheckResult {
  return { ok: false, code, message };
}

function parseLsTree(output: string): Map<string, { mode: string; type: string }> {
  const entries = new Map<string, { mode: string; type: string }>();
  for (const record of output.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const meta = record.slice(0, tab).trim().split(/\s+/);
    const file = record.slice(tab + 1);
    if (meta.length < 3) continue;
    entries.set(file, { mode: meta[0]!, type: meta[1]! });
  }
  return entries;
}

/** Validate a git bundle before the App pushes the card branch. */
export function validateBundle(input: BundleCheckInput): BundleCheckResult {
  const maxBytes = input.maxBytes ?? BUNDLE_MAX_BYTES;
  if (!(input.bundle instanceof Uint8Array)) return fail('BUNDLE_REJECTED', 'bundle bytes are missing');
  if (input.bundle.byteLength === 0) return fail('BUNDLE_REJECTED', 'bundle is empty');
  if (input.bundle.byteLength > maxBytes) {
    return fail('BUNDLE_REJECTED', `bundle is ${input.bundle.byteLength} bytes, above the ${maxBytes} byte limit`);
  }
  if (!/^[0-9a-f]{40}$/i.test(input.baseSha)) return fail('HEAD_MISMATCH', 'base SHA must be a 40-character commit SHA');
  if (!/^[0-9a-f]{40}$/i.test(input.headSha)) return fail('HEAD_MISMATCH', 'head SHA must be a 40-character commit SHA');

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'v5-bundle-'));
  try {
    const configPath = emptyConfigFile(tmpRoot);
    const bundlePath = path.join(tmpRoot, 'upload.bundle');
    writeFileSync(bundlePath, input.bundle);
    const repoDir = path.join(tmpRoot, 'repo.git');
    const init = runGit(['init', '--bare', '-q', repoDir], tmpRoot, configPath);
    if (init.status !== 0) return fail('BUNDLE_REJECTED', `git init failed: ${init.stderr.trim()}`);

    const fetch = runGit(
      ['fetch', '-q', '--no-tags', path.resolve(input.baseRepoDir), '+refs/heads/*:refs/remotes/base/*'],
      repoDir,
      configPath,
    );
    if (fetch.status !== 0) {
      return fail('BUNDLE_REJECTED', `cannot read base repository objects: ${fetch.stderr.trim() || fetch.stdout.trim()}`);
    }

    const verify = runGit(['bundle', 'verify', bundlePath], repoDir, configPath);
    if (verify.status !== 0) {
      const text = `${verify.stderr} ${verify.stdout}`.trim();
      const hint = /prerequisite/i.test(text) ? 'missing prerequisite objects' : 'invalid or incompatible bundle';
      return fail('BUNDLE_REJECTED', `git bundle verify failed (${hint})`);
    }

    const unbundle = runGit(['bundle', 'unbundle', bundlePath], repoDir, configPath);
    if (unbundle.status !== 0) return fail('BUNDLE_REJECTED', `git bundle unbundle failed: ${unbundle.stderr.trim()}`);
    const refs = unbundle.stdout
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .filter((parts) => parts.length >= 2 && /^[0-9a-f]{40}$/i.test(parts[0]!));
    const headLower = input.headSha.toLowerCase();
    const headRef = refs.find((parts) => parts[0]!.toLowerCase() === headLower);
    if (!headRef) {
      return fail('HEAD_MISMATCH', `bundle head does not match expected head SHA ${input.headSha}`);
    }
    const baseLower = input.baseSha.toLowerCase();
    const hasHead = runGit(['cat-file', '-e', `${headLower}^{commit}`], repoDir, configPath);
    if (hasHead.status !== 0) return fail('HEAD_MISMATCH', 'bundle head is not a commit');
    const hasBase = runGit(['cat-file', '-e', `${baseLower}^{commit}`], repoDir, configPath);
    if (hasBase.status !== 0) return fail('BUNDLE_REJECTED', `base commit ${input.baseSha} is not known`);

    const descends = runGit(['merge-base', '--is-ancestor', baseLower, headLower], repoDir, configPath);
    if (descends.status !== 0) {
      return fail('BUNDLE_REJECTED', `head ${input.headSha} does not descend from base ${input.baseSha}`);
    }

    if (input.remoteHead && input.remoteHead.toLowerCase() !== headLower) {
      const remoteLower = input.remoteHead.toLowerCase();
      const hasRemote = runGit(['cat-file', '-e', `${remoteLower}^{commit}`], repoDir, configPath);
      if (hasRemote.status !== 0) {
        return fail('BUNDLE_REJECTED', `remote head ${input.remoteHead} is not an ancestor of the bundle head (non-fast-forward)`);
      }
      const ff = runGit(['merge-base', '--is-ancestor', remoteLower, headLower], repoDir, configPath);
      if (ff.status !== 0) {
        return fail('BUNDLE_REJECTED', `non-fast-forward: remote head ${input.remoteHead} is not an ancestor of ${input.headSha}`);
      }
    }

    const diff = runGit(['diff-tree', '-r', '--name-only', '-z', '--no-renames', baseLower, headLower], repoDir, configPath);
    if (diff.status !== 0) return fail('BUNDLE_REJECTED', `cannot list changed files: ${diff.stderr.trim()}`);
    const files = diff.stdout.split('\0').filter((entry) => entry.length > 0);

    const tree = runGit(['ls-tree', '-r', '-z', headLower], repoDir, configPath);
    if (tree.status !== 0) return fail('BUNDLE_REJECTED', `cannot read bundle tree: ${tree.stderr.trim()}`);
    const entries = parseLsTree(tree.stdout);

    const changed: BundleChangedFile[] = [];
    for (const file of files) {
      const invalid = validateRepoPath(file);
      if (invalid) return fail('BUNDLE_REJECTED', `invalid path in bundle: ${invalid}`);
      const entry = entries.get(file) ?? entries.get(file.normalize('NFC'));
      if (!entry) {
        changed.push({ path: file, status: 'D', mode: null });
        continue;
      }
      if (entry.mode === '120000') return fail('BUNDLE_REJECTED', `symlink not allowed in bundle: ${file}`);
      if (entry.mode === '160000' || entry.type === 'commit') return fail('BUNDLE_REJECTED', `submodule not allowed in bundle: ${file}`);
      changed.push({ path: file, status: 'M', mode: entry.mode });
    }

    // Any symlink or submodule in the bundle head tree is rejected, even when
    // unchanged, because the coordinator only pushes ordinary files.
    for (const [file, entry] of entries) {
      if (entry.mode === '120000') return fail('BUNDLE_REJECTED', `symlink not allowed in bundle: ${file}`);
      if (entry.mode === '160000' || entry.type === 'commit') return fail('BUNDLE_REJECTED', `submodule not allowed in bundle: ${file}`);
    }

    for (const file of files) {
      if (isProtectedGatePath(file)) {
        return fail('GATE_PATH_PROTECTED', `protected gate path in bundle: ${file}`);
      }
    }

    const scope = input.scope ?? [];
    const outOfScope = files.filter((file) => !scope.some((pattern) => pathMatches(pattern, file)));
    if (outOfScope.length > 0) {
      return fail('SCOPE_VIOLATION', `out-of-scope files in bundle: ${outOfScope.join(', ')}`);
    }

    return { ok: true, headSha: headLower, baseSha: baseLower, files: [...files].sort(), changed, bytes: input.bundle.byteLength };
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

/** Small helper for tests and fixtures: parse the changed file list only. */
export function bundleChangedFiles(bundle: Uint8Array, baseSha: string, headSha: string, baseRepoDir: string): string[] {
  const result = validateBundle({ bundle, baseSha, headSha, baseRepoDir, scope: ['**'], remoteHead: null });
  return result.ok ? result.files : [];
}
