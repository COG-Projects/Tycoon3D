import { describe, expect, test } from 'bun:test';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECK_TEST_PARALLEL, STEPS } from '../../scripts/check';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('FND-002 bun run check', () => {
  test('package.json keeps existing scripts and adds check', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts.check).toBe('bun scripts/check.ts');
    expect(pkg.scripts['check:fast']).toBe('bun scripts/check.ts --fast');
    for (const name of ['dev', 'build', 'typecheck', 'preview', 'board']) {
      expect(typeof pkg.scripts[name]).toBe('string');
    }
  });

  test('scripts/check.ts runs typecheck, build, board verify and tests in order', () => {
    expect(existsSync(path.join(ROOT, 'scripts', 'check.ts'))).toBe(true);
    const names = STEPS.map((step) => step.name);
    expect(names).toEqual(['typecheck', 'build', 'board verify', 'tests']);
    expect(STEPS[3]?.cmd).toEqual(['bun', 'test', `--parallel=${CHECK_TEST_PARALLEL}`]);
  });

  test('check stops on the first failing step and exits non-zero', () => {
    // Use a tiny child process with a failing first step to prove fail-fast.
    const result = Bun.spawnSync(
      [
        'bun',
        '-e',
        `const { runSteps } = await import(${JSON.stringify(path.join(ROOT, 'scripts', 'check.ts').replace(/\\/g, '/'))}); const code = runSteps([{ name: 'fail', cmd: ['bun', '-e', 'process.exit(3)'] }, { name: 'after', cmd: ['bun', '-e', 'console.log("SHOULD NOT RUN")'] }]); process.exit(code);`,
      ],
      { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
    );
    const out = result.stdout.toString() + result.stderr.toString();
    expect(result.exitCode).not.toBe(0);
    expect(out).not.toContain('SHOULD NOT RUN');
  });
});
