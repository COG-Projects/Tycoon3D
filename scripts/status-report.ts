#!/usr/bin/env bun
// QA-063 release status report generator for Tycoon 3D.
//
// Writes docs/status.md from recorded facts: commit SHA, timestamp, latest full-check
// command and summary, E2E result, open P1 count, benchmark numbers and human gates.
// Human gates are never auto-filled: every gate starts as PENDING and only a PASS that
// a person wrote into an existing docs/status.md by hand is kept.
//
// Usage:
//   bun scripts/status-report.ts
//   bun scripts/status-report.ts --out <file> --root <dir>
//   bun scripts/status-report.ts --full-check-summary "<text>" --e2e-result "<text>" --open-p1 <n>
//   bun scripts/status-report.ts --help

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatBenchmarkStatusLines,
  runBenchmark,
  type BenchmarkStatusSource,
} from './benchmark';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const STATUS_REPORT_PATH = 'docs/status.md';
export const BUG_BASH_PATH = 'docs/qa/bug-bash.md';
export const DEFAULT_FULL_CHECK_COMMAND = 'bun run check';
export const DEFAULT_FULL_CHECK_SUMMARY =
  'not recorded in this run; run `bun run check` or read the latest CI Full check log';
export const DEFAULT_E2E_COMMAND = 'bun run test:e2e';
export const DEFAULT_E2E_SUMMARY =
  'not recorded in this run; run `bun run test:e2e` and read playwright-report/';
export const DEFAULT_BENCHMARK_COMMAND = 'bun scripts/benchmark.ts';

export interface HumanGateDefinition {
  readonly id: string;
  readonly label: string;
}

// Human gates are written by a person after doing the step. The generator only
// emits PENDING unless an existing docs/status.md already says PASS for the same gate.
export const HUMAN_GATES: readonly HumanGateDefinition[] = Object.freeze([
  { id: 'playtest', label: 'Human playtest: 15-minute script in docs/PLAYTEST.md completed' },
  {
    id: 'release-signoff',
    label: 'Human release sign-off: docs/release-checklist.md reviewed against the current tree',
  },
]);

export type HumanGateStatus = 'PENDING' | 'PASS';

export interface HumanGate {
  readonly id: string;
  readonly label: string;
  readonly status: HumanGateStatus;
}

export interface StatusReportInput {
  readonly commitSha: string;
  readonly generatedAt: string;
  readonly fullCheck: { readonly command: string; readonly summary: string };
  readonly e2e: { readonly command: string; readonly summary: string };
  readonly openP1: { readonly count: number | null; readonly source: string };
  readonly benchmark: { readonly command: string; readonly lines: readonly string[] };
}

export interface StatusReportOptions {
  readonly root?: string;
  readonly outPath?: string;
  readonly now?: Date;
  readonly commitSha?: string;
  readonly fullCheckCommand?: string;
  readonly fullCheckSummary?: string;
  readonly e2eCommand?: string;
  readonly e2eResult?: string;
  readonly openP1?: number | null;
  readonly benchmarkCommand?: string;
  readonly benchmark?: BenchmarkStatusSource;
  readonly runBenchmark?: () => BenchmarkStatusSource;
  readonly log?: (line: string) => void;
}

export interface StatusReportResult {
  readonly path: string;
  readonly content: string;
  readonly input: StatusReportInput;
  readonly benchmarkOk: boolean;
}

// Count P1 rows marked Open in the bug-bash triage table (the recorded source of truth).
export function countOpenP1Bugs(markdown: string): number {
  let count = 0;
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    if (cells.length < 4) continue;
    if (/^P1-\d+/.test(cells[1] ?? '') && cells[3] === 'Open') count += 1;
  }
  return count;
}

// Only an explicit "PASS" written by hand in the same gate line is preserved.
// Every other input resolves to PENDING, so no caller can auto-fill a gate.
export function parseHumanGateStatuses(existingStatusText: string | null | undefined): Map<string, HumanGateStatus> {
  const statuses = new Map<string, HumanGateStatus>();
  if (!existingStatusText) return statuses;
  const lines = existingStatusText.split(/\r?\n/);
  for (const gate of HUMAN_GATES) {
    const prefix = `- ${gate.label}: `;
    const line = lines.find((candidate) => candidate.startsWith(prefix));
    if (line && line.slice(prefix.length).trim() === 'PASS') statuses.set(gate.id, 'PASS');
  }
  return statuses;
}

export function resolveHumanGates(existingStatusText: string | null = null): HumanGate[] {
  const preserved = parseHumanGateStatuses(existingStatusText);
  return HUMAN_GATES.map((gate) => ({
    ...gate,
    status: preserved.get(gate.id) === 'PASS' ? 'PASS' : 'PENDING',
  }));
}

export function extractHumanGateLines(markdown: string): string[] {
  const result: string[] = [];
  let inSection = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      inSection = line.trim() === '## Human gates';
      continue;
    }
    if (inSection && line.startsWith('- ')) result.push(line.trim());
  }
  return result;
}

export function renderStatusReport(
  input: StatusReportInput,
  existingStatusText: string | null = null,
): string {
  const date = input.generatedAt.slice(0, 10);
  const gates = resolveHumanGates(existingStatusText);
  const lines: string[] = [
    '# Tycoon 3D status report',
    '',
    `Date: ${date} UTC`,
    `Timestamp: ${input.generatedAt}`,
    `Commit SHA: ${input.commitSha}`,
    'Generator: `bun scripts/status-report.ts` (writes this file from recorded facts; it does not run the full suite).',
    '',
    '## Automated checks',
    '',
    `- Latest full check command: \`${input.fullCheck.command}\``,
    `- Latest full check summary: ${input.fullCheck.summary}`,
    `- E2E command: \`${input.e2e.command}\``,
    `- E2E result: ${input.e2e.summary}`,
    `- Open P1 count: ${input.openP1.count === null ? 'unknown' : String(input.openP1.count)} (${input.openP1.source})`,
    '',
    '## Benchmark',
    '',
    `Command: \`${input.benchmark.command}\``,
    '',
  ];
  for (const line of input.benchmark.lines) lines.push(`- ${line}`);
  lines.push(
    '',
    '## Human gates',
    '',
    'A person records these gates by hand. This generator never auto-fills a gate: it writes PENDING unless an existing docs/status.md already has PASS for that gate.',
    '',
  );
  for (const gate of gates) lines.push(`- ${gate.label}: ${gate.status}`);
  lines.push('');
  return lines.join('\n');
}

export function readOpenP1(root: string): { count: number | null; source: string } {
  try {
    const text = readFileSync(path.join(root, BUG_BASH_PATH), 'utf8');
    return { count: countOpenP1Bugs(text), source: `counted from ${BUG_BASH_PATH} triage table` };
  } catch {
    return { count: null, source: `${BUG_BASH_PATH} not found` };
  }
}

export function readCommitSha(root: string): string {
  try {
    const result = spawnSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
    });
    const sha = (result.stdout ?? '').trim();
    if (result.status === 0 && /^[0-9a-f]{40}$/i.test(sha)) return sha;
  } catch {
    // Fall through to unknown.
  }
  return 'unknown';
}

export function generateStatusReport(options: StatusReportOptions = {}): StatusReportResult {
  const root = path.resolve(options.root ?? SCRIPT_ROOT);
  const outPath =
    options.outPath !== undefined
      ? path.resolve(options.outPath)
      : path.join(root, STATUS_REPORT_PATH);
  const now = options.now ?? new Date();
  const commitSha = options.commitSha ?? readCommitSha(root);

  let existingStatusText: string | null = null;
  if (existsSync(outPath)) {
    try {
      existingStatusText = readFileSync(outPath, 'utf8');
    } catch {
      existingStatusText = null;
    }
  }

  const benchmark = options.benchmark ?? (options.runBenchmark ?? runBenchmark)();
  const openP1 =
    options.openP1 !== undefined
      ? { count: options.openP1, source: 'provided on the command line' }
      : readOpenP1(root);

  const input: StatusReportInput = {
    commitSha,
    generatedAt: now.toISOString(),
    fullCheck: {
      command: options.fullCheckCommand ?? DEFAULT_FULL_CHECK_COMMAND,
      summary: options.fullCheckSummary ?? DEFAULT_FULL_CHECK_SUMMARY,
    },
    e2e: {
      command: options.e2eCommand ?? DEFAULT_E2E_COMMAND,
      summary: options.e2eResult ?? DEFAULT_E2E_SUMMARY,
    },
    openP1,
    benchmark: {
      command: options.benchmarkCommand ?? DEFAULT_BENCHMARK_COMMAND,
      lines: formatBenchmarkStatusLines(benchmark),
    },
  };

  const content = renderStatusReport(input, existingStatusText);
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, content, 'utf8');
  const log = options.log ?? ((line: string) => console.log(line));
  log(
    `Wrote ${outPath} (commit ${commitSha.slice(0, 12)}, benchmark ${benchmark.ok ? 'PASS' : 'FAIL'}).`,
  );
  return { path: outPath, content, input, benchmarkOk: benchmark.ok };
}

export interface StatusReportCliArgs {
  readonly root: string;
  readonly outPath: string | null;
  readonly fullCheckSummary: string | null;
  readonly e2eResult: string | null;
  readonly openP1: number | null;
  readonly commitSha: string | null;
  readonly help: boolean;
  readonly error: string | null;
}

export function parseArgs(argv: readonly string[]): StatusReportCliArgs {
  let root = SCRIPT_ROOT;
  let outPath: string | null = null;
  let fullCheckSummary: string | null = null;
  let e2eResult: string | null = null;
  let openP1: number | null = null;
  let commitSha: string | null = null;
  let help = false;
  let error: string | null = null;

  const valueAfter = (index: number, flag: string): { value: string; next: number } | null => {
    const value = argv[index + 1];
    if (value === undefined || value.length === 0) {
      error = `Missing value for ${flag}.`;
      return null;
    }
    return { value, next: index + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--root' || arg === '--out' || arg === '--full-check-summary' || arg === '--e2e-result' || arg === '--open-p1' || arg === '--commit') {
      const parsed = valueAfter(i, arg);
      if (!parsed) break;
      i = parsed.next;
      if (arg === '--root') root = path.resolve(parsed.value);
      else if (arg === '--out') outPath = path.resolve(parsed.value);
      else if (arg === '--full-check-summary') fullCheckSummary = parsed.value;
      else if (arg === '--e2e-result') e2eResult = parsed.value;
      else if (arg === '--commit') commitSha = parsed.value;
      else if (arg === '--open-p1') {
        const count = Number(parsed.value);
        if (!Number.isInteger(count) || count < 0) {
          error = `Invalid --open-p1 value: ${parsed.value}`;
          break;
        }
        openP1 = count;
      }
    } else {
      error = `Unknown option: ${arg}`;
      break;
    }
  }
  return { root, outPath, fullCheckSummary, e2eResult, openP1, commitSha, help, error };
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const args = parseArgs(argv);
  if (args.error) {
    console.error(args.error);
    return 1;
  }
  if (args.help) {
    console.log(
      [
        'Usage: bun scripts/status-report.ts [options]',
        '  --out <file>               write the report to another file (default: docs/status.md)',
        '  --root <dir>               repository root for git SHA and docs/qa/bug-bash.md',
        '  --full-check-summary <t>   recorded summary of the latest `bun run check`',
        '  --e2e-result <t>           recorded result of the E2E run',
        '  --open-p1 <n>              override the open P1 count counted from docs/qa/bug-bash.md',
        '  --commit <sha>             override the commit SHA read from git',
        '  --help                     show this help',
        'Human gates in the report are never auto-filled: they are PENDING unless a person wrote PASS by hand.',
      ].join('\n'),
    );
    return 0;
  }
  try {
    generateStatusReport({
      root: args.root,
      outPath: args.outPath ?? undefined,
      fullCheckSummary: args.fullCheckSummary ?? undefined,
      e2eResult: args.e2eResult ?? undefined,
      openP1: args.openP1 !== null ? args.openP1 : undefined,
      commitSha: args.commitSha ?? undefined,
    });
    return 0;
  } catch (error) {
    console.error(`Status report error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const isCli =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  process.exit(main());
}
