import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CHECK_TEST_PARALLEL,
  FAST_STEPS,
  MAX_CHECK_TEST_PARALLEL,
  MAX_CHECK_TEST_PARALLEL_OVERRIDE,
  SLOW_TESTS,
  STEPS,
  buildTestCommand,
  parseCheckMode,
  resolveCheckTestParallel,
  stepsForMode,
} from '../../scripts/check';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runTests(cmd: string[], cwd: string): { code: number; out: string } {
  const result = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  return {
    code: result.exitCode ?? 1,
    out: result.stdout.toString() + result.stderr.toString(),
  };
}

function makeFixture(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-check-modes-'));
  temps.push(dir);
  for (const file of SLOW_TESTS) {
    const full = path.join(dir, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(
      full,
      `import { expect, test } from 'bun:test';\ntest(${JSON.stringify(`SLOW_FIXTURE:${file}`)}, () => { expect(1).toBe(2); });\n`,
      'utf8',
    );
  }
  const keep = path.join(dir, 'tests', 'fast', 'keep.test.ts');
  mkdirSync(path.dirname(keep), { recursive: true });
  writeFileSync(
    keep,
    "import { expect, test } from 'bun:test';\ntest('fast fixture keep test runs', () => { expect(1).toBe(1); });\n",
    'utf8',
  );
  return dir;
}

describe('check modes (FND-030)', () => {
  test('SLOW_TESTS is a non-empty list of unique existing test files', () => {
    expect(Array.isArray(SLOW_TESTS)).toBe(true);
    expect(SLOW_TESTS.length).toBeGreaterThan(0);
    expect(new Set(SLOW_TESTS).size).toBe(SLOW_TESTS.length);
    for (const file of SLOW_TESTS) {
      expect(file.startsWith('tests/')).toBe(true);
      expect(file.endsWith('.test.ts')).toBe(true);
      expect(existsSync(path.join(ROOT, file))).toBe(true);
    }
  });

  test('package.json exposes bun run check:fast and keeps check unchanged', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.check).toBe('bun scripts/check.ts');
    expect(pkg.scripts['check:fast']).toBe('bun scripts/check.ts --fast');
  });

  test('full mode keeps STEPS order and runs the full bun test command in parallel', () => {
    expect(STEPS.map((step) => step.name)).toEqual(['typecheck', 'build', 'board verify', 'tests']);
    expect(MAX_CHECK_TEST_PARALLEL).toBe(16);
    expect(CHECK_TEST_PARALLEL).toBe(resolveCheckTestParallel(process.env, os.availableParallelism()));
    expect(STEPS[3]?.cmd).toEqual(['bun', 'test', `--parallel=${CHECK_TEST_PARALLEL}`]);
    expect(parseCheckMode([])).toBe('full');
    expect(parseCheckMode(['--other'])).toBe('full');
    expect(stepsForMode('full')).toBe(STEPS);
    expect(buildTestCommand('full')).toEqual(['bun', 'test', `--parallel=${CHECK_TEST_PARALLEL}`]);
  });

  test('fast mode keeps STEPS order and ignores exactly SLOW_TESTS', () => {
    expect(parseCheckMode(['--fast'])).toBe('fast');
    expect(stepsForMode('fast')).toBe(FAST_STEPS);
    expect(FAST_STEPS.map((step) => step.name)).toEqual(STEPS.map((step) => step.name));
    expect(FAST_STEPS.slice(0, 3).map((step) => step.cmd)).toEqual(STEPS.slice(0, 3).map((step) => step.cmd));

    const cmd = FAST_STEPS[3]?.cmd ?? [];
    expect(cmd[0]).toBe('bun');
    expect(cmd[1]).toBe('test');
    const ignored: string[] = [];
    for (let i = 2; i < cmd.length; i += 2) {
      expect(cmd[i]).toBe('--path-ignore-patterns');
      ignored.push(cmd[i + 1] ?? '');
    }
    expect(ignored).toEqual([...SLOW_TESTS]);
  });

  test('fast test command skips every SLOW_TESTS file while full bun test discovers all', () => {
    const dir = makeFixture();

    const fast = runTests(FAST_STEPS[3]?.cmd ?? [], dir);
    expect(fast.code).toBe(0);
    expect(fast.out).toContain('fast fixture keep test runs');
    expect(fast.out).not.toContain('SLOW_FIXTURE:');

    const full = runTests(STEPS[3]?.cmd ?? [], dir);
    expect(full.code).not.toBe(0);
    expect(full.out).toContain('SLOW_FIXTURE:');
    expect(full.out).toContain('fast fixture keep test runs');
  });
});

describe('per-PC CHECK_TEST_PARALLEL override (FND-042)', () => {
  test('resolver keeps the default capped by available CPUs when the variable is unset or empty', () => {
    expect(resolveCheckTestParallel({}, 4)).toBe(4);
    expect(resolveCheckTestParallel({}, 8)).toBe(8);
    expect(resolveCheckTestParallel({}, 16)).toBe(16);
    expect(resolveCheckTestParallel({}, 32)).toBe(16);
    expect(resolveCheckTestParallel({ CHECK_TEST_PARALLEL: '' }, 12)).toBe(12);
    expect(resolveCheckTestParallel({ CHECK_TEST_PARALLEL: '   ' }, 6)).toBe(6);
    expect(resolveCheckTestParallel({}, 0)).toBe(1);
  });

  test('resolver accepts a whole number from 1 to 64 and ignores the CPU default', () => {
    expect(MAX_CHECK_TEST_PARALLEL_OVERRIDE).toBe(64);
    expect(resolveCheckTestParallel({ CHECK_TEST_PARALLEL: '1' }, 16)).toBe(1);
    expect(resolveCheckTestParallel({ CHECK_TEST_PARALLEL: '8' }, 16)).toBe(8);
    expect(resolveCheckTestParallel({ CHECK_TEST_PARALLEL: ' 10 ' }, 4)).toBe(10);
    expect(resolveCheckTestParallel({ CHECK_TEST_PARALLEL: '64' }, 4)).toBe(64);
  });

  test('resolver rejects invalid values with a clear error naming the variable and range', () => {
    for (const bad of ['abc', '2.5', '0', '-1', '65', '1e2', '8 9']) {
      expect(() => resolveCheckTestParallel({ CHECK_TEST_PARALLEL: bad }, 8)).toThrow(/CHECK_TEST_PARALLEL/);
      expect(() => resolveCheckTestParallel({ CHECK_TEST_PARALLEL: bad }, 8)).toThrow(/whole number from 1 to 64/);
    }
  });

  test('full test command follows the override from the environment', () => {
    const scriptUrl = pathToFileURL(path.join(ROOT, 'scripts', 'check.ts')).href;
    const probe = Bun.spawnSync(
      ['bun', '-e', `import { buildTestCommand } from ${JSON.stringify(scriptUrl)}; console.log(buildTestCommand('full').join(' '));`],
      { cwd: ROOT, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, CHECK_TEST_PARALLEL: '7' } },
    );
    expect(probe.exitCode).toBe(0);
    expect(probe.stdout.toString().trim()).toBe('bun test --parallel=7');
  });

  test('the check CLI rejects an invalid override before it starts any step', () => {
    const probe = Bun.spawnSync(['bun', 'scripts/check.ts'], {
      cwd: ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, CHECK_TEST_PARALLEL: 'lots' },
    });
    const out = probe.stdout.toString() + probe.stderr.toString();
    expect(probe.exitCode).not.toBe(0);
    expect(out).toContain('CHECK_TEST_PARALLEL');
    expect(out).toContain('whole number from 1 to 64');
    expect(out).not.toContain('==> typecheck');
    expect(out).not.toContain('Waiting for another check');
  });
});
