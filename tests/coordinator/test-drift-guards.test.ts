import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  CARD_NAMED_TEST_ALLOWLIST,
  SOURCE_TEXT_TEST_ALLOWLIST,
  STRUCTURAL_INVARIANT_SOURCE_TESTS,
} from './test-drift-allowlists';

const ROOT = path.resolve(import.meta.dir, '../..');
const CARD_NAMED_TEST_RE = /^[A-Z]{2,4}-[0-9]{3}\.test\.ts$/;

export interface TestFileSnapshot {
  /** Repo-relative path with forward slashes, for example tests/ui/UI-001.test.ts. */
  path: string;
  text: string;
}

type TokenKind = 'code' | 'string' | 'template' | 'regex';

interface Token {
  kind: TokenKind;
  value: string;
}

function canStartRegex(prev: Token | undefined): boolean {
  if (!prev) return true;
  if (prev.kind !== 'code') return false;
  if (prev.value === ')' || prev.value === ']' || prev.value === '}') return false;
  if (/^[A-Za-z_$][\w$]*$/.test(prev.value)) {
    return ['return', 'case', 'throw', 'else', 'do', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'yield', 'await'].includes(
      prev.value,
    );
  }
  return true;
}

/**
 * Small JS/TS tokenizer: skips comments and separates code from string,
 * template and regex literals. It is not a full parser, but it keeps fixture
 * strings and comments from being mistaken for real file reads.
 */
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === '/' && canStartRegex(tokens[tokens.length - 1])) {
      let j = i + 1;
      let inClass = false;
      while (j < source.length) {
        const next = source[j]!;
        if (next === '\\') {
          j += 2;
          continue;
        }
        if (next === '[') inClass = true;
        else if (next === ']') inClass = false;
        else if (next === '/' && !inClass) {
          j += 1;
          break;
        } else if (next === '\n') break;
        j += 1;
      }
      tokens.push({ kind: 'regex', value: source.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      let value = '';
      while (j < source.length) {
        const next = source[j]!;
        if (next === '\\') {
          value += source[j + 1] ?? '';
          j += 2;
          continue;
        }
        if (next === ch) {
          j += 1;
          break;
        }
        value += next;
        j += 1;
      }
      tokens.push({ kind: 'string', value });
      i = j;
      continue;
    }
    if (ch === '`') {
      let j = i + 1;
      let value = '';
      while (j < source.length) {
        const next = source[j]!;
        if (next === '\\') {
          value += source[j + 1] ?? '';
          j += 2;
          continue;
        }
        if (next === '`') {
          j += 1;
          break;
        }
        value += next;
        j += 1;
      }
      tokens.push({ kind: 'template', value });
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < source.length && /[\w$]/.test(source[j]!)) j += 1;
      tokens.push({ kind: 'code', value: source.slice(i, j) });
      i = j;
      continue;
    }
    if (/\d/.test(ch)) {
      let j = i + 1;
      while (j < source.length && /[\w.]/.test(source[j]!)) j += 1;
      tokens.push({ kind: 'code', value: source.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    tokens.push({ kind: 'code', value: ch });
    i += 1;
  }
  return tokens;
}

/** A plain path-like literal that names the `src` directory (e.g. ../../src/sim/tick.ts). */
function isPathLikeSourceLiteral(value: string): boolean {
  return value.length < 200 && !/[\s'"`;()]/.test(value) && /(?:^|[\\/])src(?:[\\/]|$)/.test(value);
}

function isRawSourceImport(value: string): boolean {
  return /\?raw(?:$|&)/.test(value) && isPathLikeSourceLiteral(value.replace(/\?.*$/, ''));
}

function toPosixPath(relPath: string): string {
  return relPath.replace(/\\/g, '/');
}

export function isCardNamedTestFile(relPath: string): boolean {
  return CARD_NAMED_TEST_RE.test(path.posix.basename(toPosixPath(relPath)));
}

/**
 * True when a test file reads source under `src/**` as text.
 *
 * Detection is deliberately conservative: the file must call a text-reading
 * file API (`readFileSync`, `readFile` or `Bun.file`) in code (not in a comment
 * or fixture string) and contain a plain path-like `src/...` literal (direct
 * path, `../../src/...`, `path.join(..., 'src', ...)` or a list of source
 * paths). It also detects `?raw` imports from `src/**`. Normal imports,
 * `existsSync` checks and reads that never mention a `src` path are not
 * source-text reads.
 */
export function readsSourceAsText(source: string): boolean {
  const tokens = tokenize(source);
  let hasReadCall = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.kind !== 'code') continue;
    if (token.value === 'from' || token.value === 'import') {
      let j = i + 1;
      if (tokens[j]?.kind === 'code' && tokens[j]!.value === '(') j += 1;
      const next = tokens[j];
      if (next && (next.kind === 'string' || next.kind === 'template') && isRawSourceImport(next.value)) return true;
    }
    if (
      (token.value === 'readFileSync' || token.value === 'readFile') &&
      tokens[i + 1]?.kind === 'code' &&
      tokens[i + 1]!.value === '('
    ) {
      hasReadCall = true;
    }
    if (
      token.value === 'Bun' &&
      tokens[i + 1]?.kind === 'code' &&
      tokens[i + 1]!.value === '.' &&
      tokens[i + 2]?.kind === 'code' &&
      tokens[i + 2]!.value === 'file' &&
      tokens[i + 3]?.kind === 'code' &&
      tokens[i + 3]!.value === '('
    ) {
      hasReadCall = true;
    }
  }
  if (!hasReadCall) return false;
  return tokens.some((token) => (token.kind === 'string' || token.kind === 'template') && isPathLikeSourceLiteral(token.value));
}

/** Return every *.test.ts file under <root>/tests as a sorted repo-relative path. */
export function walkTestFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
        out.push(toPosixPath(path.relative(root, full)));
      }
    }
  };
  visit(path.join(root, 'tests'));
  return out.sort();
}

export function collectTestSnapshots(root: string): TestFileSnapshot[] {
  return walkTestFiles(root).map((relPath) => ({
    path: relPath,
    text: readFileSync(path.join(root, relPath), 'utf8'),
  }));
}

/** Card-named test files in the tree that are not in the frozen allowlist. */
export function newCardNamedTests(snapshots: readonly TestFileSnapshot[], allowlist: readonly string[]): string[] {
  const allowed = new Set(allowlist.map(toPosixPath));
  return snapshots
    .map((snapshot) => toPosixPath(snapshot.path))
    .filter((relPath) => isCardNamedTestFile(relPath) && !allowed.has(relPath))
    .sort();
}

/** Source-text-reading tests in the tree that are not in the frozen allowlist. */
export function newSourceTextReaders(snapshots: readonly TestFileSnapshot[], allowlist: readonly string[]): string[] {
  const allowed = new Set(allowlist.map(toPosixPath));
  return snapshots
    .filter((snapshot) => readsSourceAsText(snapshot.text) && !allowed.has(toPosixPath(snapshot.path)))
    .map((snapshot) => toPosixPath(snapshot.path))
    .sort();
}

function expectAllowlistShape(name: string, allowlist: readonly string[]): void {
  expect(Object.isFrozen(allowlist)).toBe(true);
  expect(new Set(allowlist).size, `${name} has duplicate entries`).toBe(allowlist.length);
  expect([...allowlist].sort(), `${name} must stay sorted for a clean explicit diff`).toEqual([...allowlist]);
  for (const entry of allowlist) {
    expect(entry, `${name} entry must be a normalized tests/ path`).toMatch(/^tests\/(?:[^\\*?]+\/)*[^\\*?]+\.test\.ts$/);
  }
}

describe('test drift guards (QA-059)', () => {
  test('allowlists are frozen, normalized and sorted so additions need an explicit diff', () => {
    expectAllowlistShape('CARD_NAMED_TEST_ALLOWLIST', CARD_NAMED_TEST_ALLOWLIST);
    expectAllowlistShape('SOURCE_TEXT_TEST_ALLOWLIST', SOURCE_TEXT_TEST_ALLOWLIST);
    expect(CARD_NAMED_TEST_ALLOWLIST.length).toBe(200);
    expect(SOURCE_TEXT_TEST_ALLOWLIST.length).toBe(121);
    expect(Object.isFrozen(STRUCTURAL_INVARIANT_SOURCE_TESTS)).toBe(true);
  });

  test('current tree adds no card-named test outside the allowlist (removals are allowed)', () => {
    const snapshots = collectTestSnapshots(ROOT);
    expect(newCardNamedTests(snapshots, CARD_NAMED_TEST_ALLOWLIST)).toEqual([]);
    const currentCardNamed = snapshots.filter((snapshot) => isCardNamedTestFile(snapshot.path));
    expect(currentCardNamed.length).toBeLessThanOrEqual(CARD_NAMED_TEST_ALLOWLIST.length);
  });

  test('current tree adds no source-text-reading test outside the allowlist (removals are allowed)', () => {
    const snapshots = collectTestSnapshots(ROOT);
    expect(newSourceTextReaders(snapshots, SOURCE_TEXT_TEST_ALLOWLIST)).toEqual([]);
    const currentReaders = snapshots.filter((snapshot) => readsSourceAsText(snapshot.text));
    expect(currentReaders.length).toBeLessThanOrEqual(SOURCE_TEXT_TEST_ALLOWLIST.length);
  });

  test('structural-invariant exceptions are explicit, documented and still read source text', () => {
    const exceptions = Object.keys(STRUCTURAL_INVARIANT_SOURCE_TESTS).sort();
    expect(exceptions).toEqual(['tests/contracts/gen-registries.test.ts', 'tests/contracts/sim-boundary.test.ts']);
    for (const file of exceptions) {
      const reason = STRUCTURAL_INVARIANT_SOURCE_TESTS[file]!;
      expect(SOURCE_TEXT_TEST_ALLOWLIST).toContain(file);
      expect(reason.trim().length).toBeGreaterThan(40);
      expect(existsSync(path.join(ROOT, file)), `${file} must exist`).toBe(true);
      expect(readsSourceAsText(readFileSync(path.join(ROOT, file), 'utf8')), `${file} must still read source text`).toBe(true);
    }
    // The boundary rule (src/sim must not import Three.js) and generated registry
    // checks stay named in the reason comments.
    expect(STRUCTURAL_INVARIANT_SOURCE_TESTS['tests/contracts/sim-boundary.test.ts']).toContain('Three.js');
    expect(STRUCTURAL_INVARIANT_SOURCE_TESTS['tests/contracts/gen-registries.test.ts']).toContain('Generated registry');
  });

  test('fixture: a new card-named test outside the allowlist fails; allowlisted and removed files pass', () => {
    const allowlist = ['tests/audio/AUD-003.test.ts', 'tests/removed/Gone-001.test.ts'];
    const snapshots: TestFileSnapshot[] = [
      { path: 'tests/audio/AUD-003.test.ts', text: '// existing allowlisted card test\n' },
      { path: 'tests/new/QA-999.test.ts', text: '// new card-named test\n' },
      // Not card-named: lower-case lane, four digits, or a helper name.
      { path: 'tests/new/qa-999.test.ts', text: '' },
      { path: 'tests/new/QA-9999.test.ts', text: '' },
      { path: 'tests/new/test-drift-extra.test.ts', text: '' },
    ];
    expect(newCardNamedTests(snapshots, allowlist)).toEqual(['tests/new/QA-999.test.ts']);
    // Removal: allowlist keeps a file that no longer exists -> no failure.
    expect(newCardNamedTests([{ path: 'tests/audio/AUD-003.test.ts', text: '' }], allowlist)).toEqual([]);
  });

  test('fixture: a new source-text-reading test outside the allowlist fails; safe code and removals pass', () => {
    const newReader = [
      "import { readFileSync } from 'node:fs';",
      "const source = readFileSync(path.join(ROOT, 'src/sim/core/tick.ts'), 'utf8');",
      "expect(source).toContain('tick');",
    ].join('\n');
    const rawImportReader = "import hud from '../../src/ui/panels/hud?raw';\nexpect(hud).toContain('hud');";
    const safeExists = "import { existsSync } from 'node:fs';\nexpect(existsSync(path.join(ROOT, 'src/sim/core/tick.ts'))).toBe(true);";
    const safeDocsRead = "import { readFileSync } from 'node:fs';\nconst doc = readFileSync('docs/ARCHITECTURE.md', 'utf8');";
    const safeCommentOnly = "// readFileSync(path.join(ROOT, 'src/sim/core/tick.ts'))\nexpect(1).toBe(1);";

    expect(readsSourceAsText(newReader)).toBe(true);
    expect(readsSourceAsText(rawImportReader)).toBe(true);
    expect(readsSourceAsText(safeExists)).toBe(false);
    expect(readsSourceAsText(safeDocsRead)).toBe(false);
    expect(readsSourceAsText(safeCommentOnly)).toBe(false);

    const allowlist = ['tests/ui/UI-001.test.ts', 'tests/removed/Gone.test.ts'];
    const snapshots: TestFileSnapshot[] = [
      { path: 'tests/ui/UI-001.test.ts', text: newReader },
      { path: 'tests/new/sourceWiring.test.ts', text: newReader },
      { path: 'tests/new/sourceWiringRaw.test.ts', text: rawImportReader },
      { path: 'tests/new/safeFiles.test.ts', text: safeExists },
      { path: 'tests/new/safeDocs.test.ts', text: safeDocsRead },
    ];
    expect(newSourceTextReaders(snapshots, allowlist)).toEqual([
      'tests/new/sourceWiring.test.ts',
      'tests/new/sourceWiringRaw.test.ts',
    ]);
    // Removal: allowlist keeps a reader file that no longer exists -> no failure.
    expect(newSourceTextReaders([{ path: 'tests/ui/UI-001.test.ts', text: newReader }], allowlist)).toEqual([]);
  });
});
