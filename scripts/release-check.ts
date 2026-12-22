#!/usr/bin/env bun
// QA-010 release checklist runner for Tycoon 3D.
//
// Verifies the release checklist and the evidence for saves, browsers, accessibility,
// performance and the release status report, then runs the full `bun run check` gate
// (typecheck, build, board verify and tests). Exits 0 only when every check passes and
// non-zero when any check fails. Human gate boxes are recorded by a person only: this
// checker reads evidence and never ticks, edits or auto-checks human boxes.
//
// Usage:
//   bun scripts/release-check.ts                 full release check
//   bun scripts/release-check.ts --evidence      checklist and evidence files only (fast)
//   bun scripts/release-check.ts --root <dir>    run against another checkout
//   bun scripts/release-check.ts --help

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const RELEASE_CHECKLIST_PATH = 'docs/release-checklist.md';
export const STATUS_REPORT_PATH = 'docs/status.md';

export interface EvidenceRule {
  readonly label: string;
  readonly path: string;
  readonly mustContain?: readonly string[];
}

// Checklist sections and markers that the release checklist must keep. Human gates are
// recorded by a person only, so the evidence rules never require them to be ticked.
export const CHECKLIST_REQUIRED_TOKENS: readonly string[] = Object.freeze([
  '## Build and tests',
  '## Board verify',
  '## Saves',
  '## Browsers',
  '## Accessibility',
  '## Performance',
  '## Release sign-off',
  '## Human gates',
  'Signed off:',
  'scripts/status-report.ts',
  'never auto-checked',
]);

export const CHECKLIST_RULES: readonly EvidenceRule[] = Object.freeze([
  {
    label: 'release checklist',
    path: RELEASE_CHECKLIST_PATH,
    mustContain: CHECKLIST_REQUIRED_TOKENS,
  },
]);

export const SAVE_RULES: readonly EvidenceRule[] = Object.freeze([
  { label: 'save migration tests', path: 'tests/save/FND-015.test.ts' },
  { label: 'save fuzz tests', path: 'tests/save/QA-007.test.ts' },
  { label: 'save export/import and autosave UI', path: 'src/ui/panels/saveUi.ts' },
]);

export const BROWSER_RULES: readonly EvidenceRule[] = Object.freeze([
  {
    label: 'browser matrix',
    path: 'docs/qa/browser-matrix.md',
    mustContain: ['Chromium', 'Firefox', 'WebKit', 'Known issues', 'P0/P1 issues: none'],
  },
  { label: 'browser matrix tests', path: 'tests/browser/QA-008.test.ts' },
]);

export const ACCESSIBILITY_RULES: readonly EvidenceRule[] = Object.freeze([
  {
    label: 'accessibility audit',
    path: 'docs/qa/accessibility.md',
    mustContain: ['Sign-off', 'P0 issues: 0', 'P1 issues: 0'],
  },
  { label: 'accessibility tests', path: 'tests/a11y/QA-009.test.ts' },
]);

export const PERFORMANCE_RULES: readonly EvidenceRule[] = Object.freeze([
  { label: 'benchmark script', path: 'scripts/benchmark.ts', mustContain: ['DEFAULT_BENCHMARK_BUDGETS'] },
  { label: 'benchmark tests', path: 'tests/perf/QA-006.test.ts' },
]);

export const STATUS_RULES: readonly EvidenceRule[] = Object.freeze([
  {
    label: 'status report generator',
    path: 'scripts/status-report.ts',
    mustContain: ['STATUS_REPORT_PATH', 'formatBenchmarkStatusLines', 'HUMAN_GATES', 'never auto-fill'],
  },
  {
    label: 'release status report',
    path: STATUS_REPORT_PATH,
    mustContain: ['## Automated checks', '## Benchmark', '## Human gates', 'Commit SHA:'],
  },
  {
    label: '15-minute playtest script',
    path: 'docs/PLAYTEST.md',
    mustContain: ['15-minute', 'What felt confusing?'],
  },
  {
    label: 'browser performance spec',
    path: 'tests/e2e/perf.spec.ts',
    mustContain: ['IS_PLAYWRIGHT_RUN', 'requestAnimationFrame', 'software'],
  },
]);

export const DEFAULT_RELEASE_COMMAND: readonly string[] = Object.freeze(['bun', 'run', 'check']);

export interface ReleaseCommandInfo {
  readonly cwd: string;
  readonly timeoutMs: number;
}

export interface ReleaseCommandResult {
  readonly status: number | null;
  readonly error?: string;
}

export type ReleaseCommandRunner = (
  command: readonly string[],
  info: ReleaseCommandInfo,
) => ReleaseCommandResult;

export interface ReleaseCheckOptions {
  readonly cwd?: string;
  readonly evidenceOnly?: boolean;
  readonly command?: readonly string[];
  readonly timeoutMs?: number;
  readonly runCommand?: ReleaseCommandRunner;
  readonly exists?: (absPath: string) => boolean;
  readonly readTextFile?: (absPath: string) => string | null;
  readonly isFile?: (absPath: string) => boolean;
  readonly log?: (line: string) => void;
}

export interface ReleaseCheckEntry {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface ReleaseCheckReport {
  readonly ok: boolean;
  readonly cwd: string;
  readonly evidenceOnly: boolean;
  readonly results: readonly ReleaseCheckEntry[];
}

function defaultReadTextFile(absPath: string): string | null {
  try {
    return readFileSync(absPath, 'utf8');
  } catch {
    return null;
  }
}

function defaultIsFile(absPath: string): boolean {
  try {
    return statSync(absPath).isFile();
  } catch {
    return false;
  }
}

function defaultRunCommand(command: readonly string[], info: ReleaseCommandInfo): ReleaseCommandResult {
  if (command.length === 0) return { status: 1, error: 'No command given.' };
  try {
    const result = spawnSync(command[0]!, command.slice(1), {
      cwd: info.cwd,
      stdio: 'inherit',
      shell: false,
      timeout: info.timeoutMs,
    });
    if (result.error) return { status: result.status ?? 1, error: result.error.message };
    return { status: result.status };
  } catch (error) {
    return { status: 1, error: error instanceof Error ? error.message : String(error) };
  }
}

// Check one evidence rule: the file must exist, be non-empty and hold required tokens.
export function checkEvidenceRules(
  rules: readonly EvidenceRule[],
  cwd: string,
  options: Pick<ReleaseCheckOptions, 'exists' | 'isFile' | 'readTextFile'> = {},
): { ok: boolean; missing: string[] } {
  const exists = options.exists ?? existsSync;
  const isFile = options.isFile ?? defaultIsFile;
  const readTextFile = options.readTextFile ?? defaultReadTextFile;
  const missing: string[] = [];
  for (const rule of rules) {
    const abs = path.join(cwd, rule.path);
    if (!exists(abs) || !isFile(abs)) {
      missing.push(`${rule.label}: missing ${rule.path}`);
      continue;
    }
    const text = readTextFile(abs);
    if (text === null || text.trim().length === 0) {
      missing.push(`${rule.label}: ${rule.path} is empty or unreadable`);
      continue;
    }
    for (const token of rule.mustContain ?? []) {
      if (!text.includes(token)) missing.push(`${rule.label}: ${rule.path} is missing "${token}"`);
    }
  }
  return { ok: missing.length === 0, missing };
}

// Run the full release check: checklist and evidence first, then the release gate command.
export function runReleaseCheck(options: ReleaseCheckOptions = {}): ReleaseCheckReport {
  const cwd = options.cwd ?? SCRIPT_ROOT;
  const evidenceOnly = options.evidenceOnly === true;
  const timeoutMs = options.timeoutMs ?? 15 * 60_000;
  const command = options.command ?? DEFAULT_RELEASE_COMMAND;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const log = options.log ?? ((line: string) => console.log(line));
  const results: ReleaseCheckEntry[] = [];

  const evidenceGroups: Array<{ name: string; rules: readonly EvidenceRule[] }> = [
    { name: 'checklist', rules: CHECKLIST_RULES },
    { name: 'saves', rules: SAVE_RULES },
    { name: 'browsers', rules: BROWSER_RULES },
    { name: 'accessibility', rules: ACCESSIBILITY_RULES },
    { name: 'performance', rules: PERFORMANCE_RULES },
    { name: 'status', rules: STATUS_RULES },
  ];
  for (const group of evidenceGroups) {
    const outcome = checkEvidenceRules(group.rules, cwd, options);
    results.push({
      name: `evidence:${group.name}`,
      ok: outcome.ok,
      detail: outcome.ok
        ? `${group.rules.length} evidence rule${group.rules.length === 1 ? '' : 's'} present`
        : outcome.missing.join('; '),
    });
  }

  if (!evidenceOnly) {
    const name = `command:${command.join(' ')}`;
    let result: ReleaseCommandResult;
    try {
      result = runCommand(command, { cwd, timeoutMs });
    } catch (error) {
      result = { status: 1, error: error instanceof Error ? error.message : String(error) };
    }
    const ok = result.status === 0;
    results.push({
      name,
      ok,
      detail: ok
        ? 'exit 0'
        : result.error
          ? `exit ${result.status ?? 'null'}: ${result.error}`
          : `exit ${result.status ?? 'null'}`,
    });
  }

  for (const entry of results) {
    log(`${entry.ok ? 'PASS' : 'FAIL'} ${entry.name} — ${entry.detail}`);
  }
  const ok = results.length > 0 && results.every((entry) => entry.ok);
  log(ok ? 'Release check passed.' : 'Release check failed.');
  return { ok, cwd, evidenceOnly, results };
}

export interface CliArgs {
  readonly evidenceOnly: boolean;
  readonly root: string;
  readonly help: boolean;
}

export function parseArgs(argv: readonly string[]): CliArgs {
  let evidenceOnly = false;
  let root = SCRIPT_ROOT;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--evidence') evidenceOnly = true;
    else if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--root') {
      const next = argv[i + 1];
      if (next !== undefined && next.length > 0) {
        root = path.resolve(next);
        i += 1;
      }
    }
  }
  return { evidenceOnly, root, help };
}

export function main(argv: readonly string[] = process.argv.slice(2), options: ReleaseCheckOptions = {}): number {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(
      [
        'Usage: bun scripts/release-check.ts [options]',
        '  --evidence      check the checklist and evidence files only',
        '  --root <dir>    run against another checkout (default: this repository)',
        '  --help          show this help',
        'Default run checks the evidence, then runs `bun run check` (typecheck, build, board verify, tests).',
      ].join('\n'),
    );
    return 0;
  }
  const report = runReleaseCheck({ ...options, cwd: args.root, evidenceOnly: args.evidenceOnly });
  return report.ok ? 0 : 1;
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  try {
    process.exit(main());
  } catch (error) {
    console.error(`Release check error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
