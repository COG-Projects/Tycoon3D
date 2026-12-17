#!/usr/bin/env bun
// Single worker gate for Tycoon 3D (FND-002).
// Runs: typecheck, build, board verify, tests. Any failure exits non-zero.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Step {
  name: string;
  cmd: string[];
}

const STEPS: Step[] = [
  { name: 'typecheck', cmd: ['bun', 'run', 'typecheck'] },
  { name: 'build', cmd: ['bun', 'run', 'build'] },
  { name: 'board verify', cmd: ['bun', 'scripts/board.ts', 'verify'] },
  { name: 'tests', cmd: ['bun', 'test'] },
];

function runSteps(steps: Step[]): number {
  const results: Array<{ name: string; status: number; ms: number }> = [];
  for (const step of steps) {
    const start = Date.now();
    console.log(`\n==> ${step.name}: ${step.cmd.join(' ')}`);
    const result = spawnSync(step.cmd[0], step.cmd.slice(1), { cwd: ROOT, stdio: 'inherit', shell: false });
    const status = result.status ?? 1;
    results.push({ name: step.name, status, ms: Date.now() - start });
    if (status !== 0) {
      console.error(`\n==> ${step.name} FAILED (exit ${status}). Stopped.`);
      for (const r of results) console.log(`  ${r.status === 0 ? 'PASS' : 'FAIL'} ${r.name} (${r.ms} ms)`);
      return 1;
    }
  }
  console.log('\n==> check passed');
  for (const r of results) console.log(`  PASS ${r.name} (${r.ms} ms)`);
  return 0;
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  try {
    const code = runSteps(STEPS);
    process.exit(code);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Check error: ${message}`);
    process.exit(1);
  }
}

export { STEPS, runSteps };
