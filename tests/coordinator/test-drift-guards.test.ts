import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CARD_NAMED_TEST_ALLOWLIST,
  SOURCE_TEXT_READER_ALLOWLIST,
  STRUCTURAL_INVARIANT_EXCEPTIONS,
} from './test-drift-allowlists';

// QA-059 test drift guards.
//
// Freeze two test-layout drifts with checked-in allowlists:
// 1. new test files named by card ID (basename AAAA-999.test.ts);
// 2. new tests that read repo files under src/** as text for wiring assertions.
//
// Additions fail until the allowlist is changed in an explicit diff. Removals
// are allowed and never require an allowlist edit. The allowlists live in
// ./test-drift-allowlists.ts; this file holds the scanner and pure checks.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TESTS_ROOT = path.join(REPO_ROOT, 'tests');
const CARD_NAMED_TEST_RE = /^[A-Z]{2,4}-\d{3}\.test\.ts$/;

/** True when the test file basename is a card ID, for example AUD-003.test.ts. */
export function isCardNamedTest(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  return CARD_NAMED_TEST_RE.test(path.posix.basename(normalized));
}

function walkTestFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkTestFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.test.ts')) files.push(full);
  }
  return files
    .map((file) => path.relative(REPO_ROOT, file).replace(/\\/g, '/'))
    .sort();
}

export interface DriftReport {
  /** Current files missing from the allowlist. Any entry here is a failure. */
  added: string[];
  /** Allowlist entries no longer present in the tree. Removals are allowed. */
  removed: string[];
}

/** Compare the current file set with an allowlist. */
export function driftReport(current: readonly string[], allowlist: readonly string[]): DriftReport {
  const currentSet = new Set(current);
  const allowedSet = new Set(allowlist);
  return {
    added: [...currentSet].filter((file) => !allowedSet.has(file)).sort(),
    removed: [...allowedSet].filter((file) => !currentSet.has(file)).sort(),
  };
}

export function driftPasses(current: readonly string[], allowlist: readonly string[]): boolean {
  return driftReport(current, allowlist).added.length === 0;
}

/** Remove comments while keeping strings, regex literals and code. */
function stripComments(source: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' | 'regex' = 'code';
  let prevSignificant = '';
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line';
        out += '  ';
        i += 2;
      } else if (ch === '/' && next === '*') {
        state = 'block';
        out += '  ';
        i += 2;
      } else if (ch === '/' && /[(,=:[!&|?{};]/.test(prevSignificant)) {
        state = 'regex';
        out += ch;
        prevSignificant = '/';
        i += 1;
      } else {
        if (ch === "'") state = 'single';
        else if (ch === '"') state = 'double';
        else if (ch === '`') state = 'template';
        out += ch;
        if (!/\s/.test(ch)) prevSignificant = ch;
        i += 1;
      }
    } else if (state === 'line') {
      if (ch === '\n') {
        state = 'code';
        out += '\n';
      } else {
        out += ' ';
      }
      i += 1;
    } else if (state === 'block') {
      if (ch === '*' && next === '/') {
        state = 'code';
        out += '  ';
        i += 2;
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
      }
    } else if (state === 'regex') {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (ch === '/') {
        state = 'code';
        prevSignificant = '/'; // regex literal acts like a value
      }
      i += 1;
    } else {
      const quote = state === 'single' ? "'" : state === 'double' ? '"' : '`';
      if (ch === '\\') {
        out += ch + (next ?? '');
        i += 2;
      } else if (ch === quote) {
        state = 'code';
        prevSignificant = quote;
        out += ch;
        i += 1;
      } else {
        out += ch;
        i += 1;
      }
    }
  }
  return out;
}

function readApiCalls(code: string): string[] {
  const calls: string[] = [];
  const apiRe = /\b(?:readFileSync|readFile|Bun\.file)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = apiRe.exec(code))) {
    let i = match.index + match[0].length;
    let depth = 1;
    let quote: string | null = null;
    while (i < code.length && depth > 0) {
      const ch = code[i]!;
      if (quote) {
        if (ch === '\\') i += 2;
        else {
          if (ch === quote) quote = null;
          i += 1;
        }
      } else if (ch === "'" || ch === '"' || ch === '`') {
        quote = ch;
        i += 1;
      } else {
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
        i += 1;
      }
    }
    calls.push(code.slice(match.index, i));
  }
  return calls;
}

function callArg(call: string): string {
  const start = call.indexOf('(') + 1;
  const end = call.lastIndexOf(')');
  return call.slice(start, end < 0 ? undefined : end);
}

const SRC_PATH_RE = /(?:^|['"`(=,\s])(?:\.\.\/)*src\/[\w./-]+/;

/**
 * True when a test source reads repo files under src/** as text. Covers direct
 * read calls, read helper calls, loops over literal src paths, and directory
 * walks of src trees. Pure function so fixture strings can be tested without
 * creating files.
 */
export function isSourceTextReader(source: string): boolean {
  const code = stripComments(source);
  const hasApi = /\b(?:readFileSync|readFile|Bun\.file)\b/.test(code);
  if (!hasApi) return false;
  const calls = readApiCalls(code);
  // 1. Direct read call whose argument names a src path.
  if (calls.some((call) => SRC_PATH_RE.test(callArg(call)) || /['"]src['"]/.test(callArg(call)))) return true;
  // 2. Read helper called with a literal src path, for example readSource('src/main.ts').
  if (/\b(?:read\w*|load\w*|source\w*|text\w*)\s*\(\s*['"`](?:[^'"`\n]*\/)?src\//.test(code)) return true;
  // 3. Loop over an array literal of src paths that reads each item.
  const loopRe = /for\s*\(\s*const\s+(\w+)\s+of\s+\[([\s\S]*?)\]\s*\)/g;
  let loop: RegExpExecArray | null;
  while ((loop = loopRe.exec(code))) {
    const variable = loop[1]!;
    const array = loop[2]!;
    if (!/['"`](?:\.\.\/)*[^'"`\n]*src\/[^'"`\n]*['"`]/.test(array)) continue;
    const after = code.slice(loop.index + loop[0].length, loop.index + loop[0].length + 800);
    const argUsesVariable = calls.some((call) => new RegExp(`\\b${variable}\\b`).test(callArg(call)));
    if (argUsesVariable || new RegExp(`\\bread\\w*\\s*\\(\\s*${variable}\\b`).test(after)) return true;
  }
  // 4. Directory walk of src files: collectSourceFiles(join(ROOT, 'src', 'ui')).
  if (/\breaddirSync\b/.test(code)) {
    if (/(?:path\.)?join\([^)]*['"]src['"]/.test(code) || /['"]src['"]\s*,\s*['"][\w/.-]+['"]/.test(code)) return true;
  }
  return false;
}

function sortedUnique(list: readonly string[]): boolean {
  return list.every((entry, index) => index === 0 || list[index - 1]! < entry);
}

describe('QA-059 test drift guards', () => {
  test('card-named test allowlist covers every current card-named test file', () => {
    const currentCardNamed = walkTestFiles(TESTS_ROOT).filter(isCardNamedTest);
    const report = driftReport(currentCardNamed, CARD_NAMED_TEST_ALLOWLIST);
    expect(report.added).toEqual([]);
    expect(CARD_NAMED_TEST_ALLOWLIST.length).toBeGreaterThan(0);
  });

  test('source-text reader allowlist covers every current test that reads src/** as text', () => {
    const currentReaders = walkTestFiles(TESTS_ROOT).filter((rel) =>
      isSourceTextReader(readFileSync(path.join(REPO_ROOT, rel), 'utf8')),
    );
    const report = driftReport(currentReaders, SOURCE_TEXT_READER_ALLOWLIST);
    expect(report.added).toEqual([]);
    expect(SOURCE_TEXT_READER_ALLOWLIST.length).toBeGreaterThan(0);
  });

  test('allowlists are sorted, unique, and match their file rules', () => {
    expect(sortedUnique(CARD_NAMED_TEST_ALLOWLIST)).toBe(true);
    expect(sortedUnique(SOURCE_TEXT_READER_ALLOWLIST)).toBe(true);
    for (const entry of CARD_NAMED_TEST_ALLOWLIST) {
      expect(isCardNamedTest(entry)).toBe(true);
    }
    for (const entry of SOURCE_TEXT_READER_ALLOWLIST) {
      expect(entry).toMatch(/^tests\/.+\.test\.ts$/);
    }
    // The guard test itself is neither card-named nor a source-text reader.
    expect(isCardNamedTest('tests/coordinator/test-drift-guards.test.ts')).toBe(false);
    expect(isNamedReaderFile()).toBe(false);
  });

  function isNamedReaderFile(): boolean {
    return isSourceTextReader(readFileSync(fileURLToPath(import.meta.url), 'utf8'));
  }

  test('structural-invariant exceptions are documented and explicitly allowlisted', () => {
    expect(STRUCTURAL_INVARIANT_EXCEPTIONS.length).toBe(2);
    const paths = STRUCTURAL_INVARIANT_EXCEPTIONS.map((exception) => exception.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toContain('tests/contracts/sim-boundary.test.ts');
    expect(paths).toContain('tests/contracts/gen-registries.test.ts');
    for (const exception of STRUCTURAL_INVARIANT_EXCEPTIONS) {
      expect(exception.reason.trim().length).toBeGreaterThan(20);
      expect(exception.reason).toMatch(/Three\.js|src\/sim|generated/);
      expect(SOURCE_TEXT_READER_ALLOWLIST).toContain(exception.path);
      expect(isSourceTextReader(readFileSync(path.join(REPO_ROOT, exception.path), 'utf8'))).toBe(true);
    }
  });

  test('a new card-named test file outside the allowlist fails; removals are allowed', () => {
    const allowlist = ['tests/audio/AUD-001.test.ts', 'tests/audio/AUD-002.test.ts'];
    const newFile = ['tests', 'cargo', 'QA-999.test.ts'].join('/');
    expect(isCardNamedTest(newFile)).toBe(true);
    expect(isCardNamedTest('tests/cargo/newFeature.test.ts')).toBe(false);

    const withAddition = ['tests/audio/AUD-001.test.ts', 'tests/audio/AUD-002.test.ts', newFile];
    const additionReport = driftReport(withAddition, allowlist);
    expect(additionReport.added).toEqual([newFile]);
    expect(additionReport.removed).toEqual([]);
    expect(driftPasses(withAddition, allowlist)).toBe(false);

    // Removing a test is allowed and does not fail or require an allowlist edit.
    const afterRemoval = ['tests/audio/AUD-002.test.ts'];
    const removalReport = driftReport(afterRemoval, allowlist);
    expect(removalReport.added).toEqual([]);
    expect(removalReport.removed).toEqual(['tests/audio/AUD-001.test.ts']);
    expect(driftPasses(afterRemoval, allowlist)).toBe(true);
  });

  test('source-text reader fixtures prove both failure modes without creating files', () => {
    // Build fixture text in pieces so this guard file does not look like a source reader.
    const readApi = ['read', 'FileSync'].join('');
    const srcFixture = ['src', 'sim', 'fixture.ts'].join('/');
    const directFixture = [
      "import { " + readApi + " } from 'node:fs';",
      'export const readWiring = (): string => ' + readApi + "('" + srcFixture + "', 'utf8');",
    ].join('\n');
    expect(isSourceTextReader(directFixture)).toBe(true);

    const helperApi = ['read', 'Source'].join('');
    const mainFixture = ['src', 'main.ts'].join('/');
    const helperFixture = [
      "import { " + readApi + " } from 'node:fs';",
      'function ' + helperApi + "(rel: string): string { return " + readApi + "(rel, 'utf8'); }",
      'export const wiring = ' + helperApi + "('" + mainFixture + "');",
    ].join('\n');
    expect(isSourceTextReader(helperFixture)).toBe(true);

    // A test that reads a doc file is not a source-text reader.
    const docsFixture = [
      "import { " + readApi + " } from 'node:fs';",
      "export const doc = " + readApi + "('" + ['docs', 'ARCHITECTURE.md'].join('/') + "', 'utf8');",
    ].join('\n');
    expect(isSourceTextReader(docsFixture)).toBe(false);

    const allowlist = ['tests/audio/AUD-001.test.ts'];
    const newReader = ['tests', 'cargo', 'QA-999.test.ts'].join('/');
    const withNewReader = ['tests/audio/AUD-001.test.ts', newReader];
    expect(driftReport(withNewReader, allowlist).added).toEqual([newReader]);
    expect(driftPasses(withNewReader, allowlist)).toBe(false);
    expect(driftPasses(allowlist, allowlist)).toBe(true);
  });
});
