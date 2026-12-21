// Case-folded path helper, scope patterns, overlap check, and protected gate
// path deny list for workflow v5. One helper is shared by claims, bundles,
// scope expansion, and CI scope checks (section 5.5, 5.9).

import { createHash } from 'node:crypto';
import { GATE_MANIFEST_PROTECTED_PATHS } from './contract';

/** fold = normalize slashes, strip ./, collapse //, strip trailing /, NFC, lowercase. */
export function foldPath(raw: string): string {
  let p = String(raw ?? '').replace(/\\/g, '/').normalize('NFC');
  while (p.startsWith('./')) p = p.slice(2);
  p = p.replace(/\/+/g, '/');
  p = p
    .split('/')
    .filter((segment, index, list) => !(segment === '.' && index < list.length - 1))
    .join('/');
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p.toLowerCase();
}

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function segmentIssue(segment: string): string | null {
  if (segment.length === 0) return 'empty path segment';
  if (segment === '.' || segment === '..') return 'dot path segment';
  if (segment.toLowerCase() === '.git') return '.git path segment';
  if (/[\u0000-\u001f]/.test(segment)) return 'control character in path';
  if (segment.endsWith('.') || segment.endsWith(' ')) return 'trailing dot or space in path segment';
  const base = segment.split('.')[0] ?? segment;
  if (RESERVED_WINDOWS_NAMES.test(base)) return 'Windows reserved name';
  return null;
}

/** Validate one repository file path. Returns an error text or null when valid. */
export function validateRepoPath(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return 'empty path';
  if (raw.includes('\\')) return 'backslash in path';
  if (raw.includes(':')) return 'colon or drive letter in path';
  if (raw.startsWith('/')) return 'absolute path';
  if (/[\u0000-\u001f]/.test(raw)) return 'control character in path';
  const segments = raw.split('/');
  for (const segment of segments) {
    const issue = segmentIssue(segment);
    if (issue) return `${issue}: ${raw}`;
  }
  return null;
}

/** Validate one card scope pattern (literal path or glob with * / ** / ?). */
export function validateScopePattern(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return 'empty scope pattern';
  if (raw.includes('\\')) return 'backslash in scope pattern';
  if (raw.includes(':')) return 'colon or drive letter in scope pattern';
  if (raw.startsWith('/')) return 'absolute scope pattern';
  if (/[\u0000-\u001f]/.test(raw)) return 'control character in scope pattern';
  if (raw.includes('***')) return 'invalid *** in scope pattern';
  const segments = raw.split('/');
  for (const [index, segment] of segments.entries()) {
    if (segment === '**') {
      if (index !== segments.length - 1) return `** must be the last segment: ${raw}`;
      continue;
    }
    if (segment.length === 0) return `empty segment in scope pattern: ${raw}`;
    if (segment === '.' || segment === '..') return `dot segment in scope pattern: ${raw}`;
    if (!segment.includes('*') && !segment.includes('?')) {
      const issue = segmentIssue(segment);
      if (issue) return `${issue}: ${raw}`;
      continue;
    }
    if (/[\u0000-\u001f]/.test(segment)) return `control character in scope pattern: ${raw}`;
    if (segment.toLowerCase().replace(/[*?]/g, '') === '.git') return `.git in scope pattern: ${raw}`;
    if (segment.endsWith('.') || segment.endsWith(' ')) return `trailing dot or space in scope pattern: ${raw}`;
  }
  return null;
}

export function isGlob(pattern: string): boolean {
  return pattern.includes('*') || pattern.includes('?');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

export function globToRegExp(pattern: string): RegExp {
  const folded = foldPath(pattern);
  let out = '^';
  for (let i = 0; i < folded.length; i += 1) {
    const ch = folded[i]!;
    if (ch === '*') {
      const next = folded[i + 1];
      if (next === '*') {
        if (folded[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += escapeRegExp(ch);
    }
  }
  return new RegExp(`${out}$`);
}

/** Case-folded match of a literal path against a literal or glob pattern. */
export function pathMatches(pattern: string, path: string): boolean {
  const foldedPattern = foldPath(pattern);
  const foldedPath = foldPath(path);
  if (!isGlob(foldedPattern)) return foldedPattern === foldedPath;
  return globToRegExp(foldedPattern).test(foldedPath);
}

function staticPrefix(pattern: string): string {
  const folded = foldPath(pattern);
  const wildcard = folded.search(/[*?]/);
  if (wildcard < 0) return folded;
  const head = folded.slice(0, wildcard);
  const slash = head.lastIndexOf('/');
  return slash < 0 ? '' : head.slice(0, slash + 1);
}

/** True when two literal/glob patterns can match the same repository path. */
export function pathsOverlap(a: string, b: string): boolean {
  const fa = foldPath(a);
  const fb = foldPath(b);
  const aGlob = isGlob(fa);
  const bGlob = isGlob(fb);
  if (!aGlob && !bGlob) return fa === fb;
  if (aGlob && !bGlob) return pathMatches(fa, fb);
  if (!aGlob && bGlob) return pathMatches(fb, fa);
  const pa = staticPrefix(fa);
  const pb = staticPrefix(fb);
  if (pa.length === 0 || pb.length === 0) return true;
  return pa.startsWith(pb) || pb.startsWith(pa);
}

export function isProtectedGatePath(path: string): boolean {
  return GATE_MANIFEST_PROTECTED_PATHS.some((pattern) => pathMatches(pattern, path));
}

export function protectedGatePatternsIn(patterns: readonly string[]): string[] {
  return patterns.filter((pattern) =>
    GATE_MANIFEST_PROTECTED_PATHS.some((protectedPattern) => pathsOverlap(pattern, protectedPattern)),
  );
}

export function protectedPathsAmong(paths: readonly string[]): string[] {
  return paths.filter((path) => isProtectedGatePath(path));
}

export function sha256Hex(text: string | Uint8Array): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Stable digest of a card scope pattern list (folded, sorted). */
export function scopeDigest(patterns: readonly string[]): string {
  const folded = [...new Set(patterns.map((p) => foldPath(p)))].sort();
  return sha256Hex(folded.join('\n'));
}

/** Stable digest of a gate manifest snapshot (sorted path -> sha256). */
export function manifestDigest(files: Readonly<Record<string, string>>): string {
  const entries = Object.keys(files)
    .map((key) => [foldPath(key), String(files[key])] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return sha256Hex(JSON.stringify(entries));
}

export function scopeCoveredFiles(scope: readonly string[], trackedFiles: readonly string[]): string[] {
  const covered = new Set<string>();
  for (const file of trackedFiles) {
    if (scope.some((pattern) => pathMatches(pattern, file))) covered.add(foldPath(file));
  }
  return [...covered];
}

/** Duplicate-case check for a tracked file list (C3 CI check helper). */
export function duplicateCasePaths(paths: readonly string[]): string[][] {
  const groups = new Map<string, string[]>();
  for (const file of paths) {
    const key = foldPath(file);
    const list = groups.get(key) ?? [];
    list.push(file);
    groups.set(key, list);
  }
  return [...groups.values()].filter((list) => list.length > 1);
}
