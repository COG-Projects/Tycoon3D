// Card parsing, loading and write-path matching.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { SHARED_FILES, SHARED_AREAS, INTEGRATION_QUEUE_FILES } from './policy';
import type { Ctx, LaneId, TaskCard } from './types';

export function stripQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export function parseScalar(raw: string): string | number | boolean {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  return stripQuotes(value);
}

export function parseInlineArray(raw: string): string[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ',') {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts.filter((part) => part.length > 0);
}

export function parseCard(filePath: string, file: string): TaskCard {
  const text = readFileSync(filePath, 'utf8');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error(`${file}: missing frontmatter block`);

  const data: Record<string, unknown> = {};
  let listKey: string | null = null;
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) {
      (data[listKey] as unknown[]).push(parseScalar(item[1]));
      continue;
    }
    const kv = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
    if (!kv) throw new Error(`${file}: cannot parse frontmatter line: ${line}`);
    const key = kv[1];
    const value = kv[2].trim();
    if (value === '') {
      data[key] = [];
      listKey = key;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      data[key] = parseInlineArray(value);
      listKey = null;
    } else {
      data[key] = parseScalar(value);
      listKey = null;
    }
  }

  const asStringArray = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.map((v) => String(v));
    if (typeof value === 'string' && value.length > 0) return [value];
    return [];
  };

  const sections = cardSections(text);
  let context = firstCardSection(sections, /^(context(\s*\/\s*(why|problem))?|why|problem(\s*\/\s*why)?)$/i);
  if (!context) {
    // FND-040 proposals keep the reason in a Proposal section: "- Why: ...".
    const proposal = sections.get('proposal') ?? '';
    const whyLine = proposal.match(/^\s*-\s*Why:\s*(.+)$/mi);
    if (whyLine) context = whyLine[1].trim();
  }
  const rawTest = firstCardSection(sections, /^test command(s)?$/i);
  const testCommand = rawTest
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/```$/, '')
    .split(/\r?\n/)[0]
    .replace(/`/g, '')
    .trim();
  const outOfScope = firstCardSection(sections, /^out of scope/i);

  const stageRaw = data.stage;
  const stage = typeof stageRaw === 'number' ? stageRaw : Number(stageRaw);

  return {
    id: String(data.id ?? ''),
    title: String(data.title ?? ''),
    stage,
    lane: String(data.lane ?? '') as LaneId,
    size: String(data.size ?? '') as 'S' | 'M' | 'L',
    deps: asStringArray(data.deps),
    writePaths: asStringArray(data.write_paths),
    acceptance: asStringArray(data.acceptance),
    integration: data.integration === true,
    seed: data.seed === true,
    planned: data.planned === true,
    file,
    context,
    testCommand,
    outOfScope,
  };
}

export const TITLE_STOP_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'for', 'of', 'to', 'in', 'on', 'with', 'via', 'from', 'by', 'at', 'new']);

export function titleTokens(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && !TITLE_STOP_WORDS.has(token));
}

/** Word overlap score (Jaccard) between two titles, 0..1. */
export function titleSimilarity(a: string, b: string): number {
  const ta = new Set(titleTokens(a));
  const tb = new Set(titleTokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const token of ta) if (tb.has(token)) common++;
  return common / (ta.size + tb.size - common);
}

/** True when two titles are the same or nearly the same (shared words, not spelling). */
export function titlesNearlySame(a: string, b: string): boolean {
  const na = a.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const nb = b.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!na || !nb) return false;
  if (na === nb) return true;
  return titleSimilarity(a, b) >= 0.6;
}

/** True when context text is empty or only repeats the card title (no real reason). */
export function isTitleRepeatingText(text: string, title: string): boolean {
  const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const t = norm(text);
  const h = norm(title);
  if (!t) return true;
  if (t === h) return true;
  const titleTokens = new Set(h.split(' ').filter(Boolean));
  const textTokens = t.split(' ').filter(Boolean);
  if (textTokens.length > 0 && textTokens.every((token) => titleTokens.has(token) || TITLE_STOP_WORDS.has(token))) return true;
  return titlesNearlySame(text, title) && titleSimilarity(text, title) >= 0.85;
}

export const MIN_CONTEXT_CHARS = 80;
export const MIN_CONTEXT_WORDS = 10;
export const MAX_TEST_COMMAND_CHARS = 200;

export function contextWordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0;
}

export function contextProblem(context: string, title: string): string | null {
  const text = (context ?? '').trim();
  if (!text) return 'Context / Why is missing';
  if (isTitleRepeatingText(text, title)) return 'Context / Why only repeats the title';
  const words = contextWordCount(text);
  if (text.length < MIN_CONTEXT_CHARS || words < MIN_CONTEXT_WORDS) {
    return `Context / Why is too short (${text.length} characters, ${words} words; need at least ${MIN_CONTEXT_CHARS} characters and ${MIN_CONTEXT_WORDS} words)`;
  }
  return null;
}

export function testCommandProblem(testCommand: string): string | null {
  const raw = testCommand ?? '';
  const trimmed = raw.trim();
  if (!trimmed) return 'Test command is missing';
  if (/[\r\n]/.test(raw)) return 'Test command must be on one line';
  if (!/^bun(\s|$)/.test(trimmed)) return 'Test command must start with bun';
  if (trimmed.length > MAX_TEST_COMMAND_CHARS) return `Test command is longer than ${MAX_TEST_COMMAND_CHARS} characters`;
  return null;
}

/** Why a card is not ready (empty list means ready). */
export function cardReadyIssues(card: Pick<TaskCard, 'title' | 'context' | 'testCommand'>): string[] {
  const issues: string[] = [];
  const context = contextProblem(card.context ?? '', card.title ?? '');
  if (context) issues.push(context);
  const test = testCommandProblem(card.testCommand ?? '');
  if (test) issues.push(test);
  return issues;
}

/** A card is ready only with real Context / Why and a focused bun Test command. */
export function cardReady(card: Pick<TaskCard, 'title' | 'context' | 'testCommand'>): boolean {
  return cardReadyIssues(card).length === 0;
}

/** Split a card markdown body into sections keyed by their lower-case ## heading. */
export function cardSections(text: string): Map<string, string> {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
  const sections = new Map<string, string>();
  let key: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (key !== null) sections.set(key, buf.join('\n').trim());
  };
  for (const line of body.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      flush();
      key = heading[1].trim().toLowerCase();
      buf = [];
    } else if (key !== null) {
      buf.push(line);
    }
  }
  flush();
  return sections;
}

export function firstCardSection(sections: Map<string, string>, names: RegExp): string {
  for (const [key, value] of sections) {
    if (names.test(key) && value.trim()) return value.trim();
  }
  return '';
}

export function loadCards(ctx: Ctx): TaskCard[] {
  if (!existsSync(ctx.backlogDir)) throw new Error(`Backlog folder not found: ${ctx.backlogDir}`);
  const files = readdirSync(ctx.backlogDir)
    .filter((file) => file.endsWith('.md'))
    .sort();
  return files.map((file) => parseCard(path.join(ctx.backlogDir, file), file));
}

export function normalizePath(value: string): string {
  return value
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/')
    .replace(/\/+$/, '');
}

export function hasGlob(value: string): boolean {
  return /[*?[\]{}]/.test(value);
}

export function globToRegExp(glob: string): RegExp {
  let out = '^';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        out += '.*';
        i++;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$+.|()[]{}'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out);
}

export function staticPrefix(glob: string): string {
  const index = glob.search(/[*?[\]{}]/);
  const prefix = index === -1 ? glob : glob.slice(0, index);
  return prefix.replace(/\/+$/, '');
}

export function pathCovers(pattern: string, file: string): boolean {
  const p = normalizePath(pattern);
  const f = normalizePath(file);
  if (!hasGlob(p)) return f === p || f.startsWith(`${p}/`);
  return globToRegExp(p).test(f);
}

export function pathsOverlap(a: string, b: string): boolean {
  const pa = normalizePath(a);
  const pb = normalizePath(b);
  if (pa === pb) return true;
  const ga = hasGlob(pa);
  const gb = hasGlob(pb);
  if (!ga && !gb) return pa.startsWith(`${pb}/`) || pb.startsWith(`${pa}/`);
  if (ga && !gb) {
    if (pathCovers(pa, pb)) return true;
    const sa = staticPrefix(pa);
    return sa === pb || sa.startsWith(`${pb}/`);
  }
  if (!ga && gb) {
    if (pathCovers(pb, pa)) return true;
    const sb = staticPrefix(pb);
    return sb === pa || sb.startsWith(`${pa}/`);
  }
  const sa = staticPrefix(pa);
  const sb = staticPrefix(pb);
  if (sa === sb) return true;
  if (sa.startsWith(`${sb}/`) || sb.startsWith(`${sa}/`)) return true;
  return pathCovers(pa, sb) || pathCovers(pb, sa);
}

export function coversSharedFile(writePath: string): string | null {
  for (const shared of SHARED_FILES) {
    if (pathCovers(writePath, shared)) return shared;
  }
  return null;
}

export function coversSharedArea(writePath: string): string | null {
  const normalized = normalizePath(writePath);
  for (const area of SHARED_AREAS) {
    if (normalized === area || normalized.startsWith(`${area}/`) || pathCovers(writePath, `${area}/x`)) return area;
  }
  return null;
}

export function coversShared(writePath: string): string | null {
  return coversSharedFile(writePath) ?? coversSharedArea(writePath);
}

export function coversIntegrationQueue(writePath: string): string | null {
  for (const hot of INTEGRATION_QUEUE_FILES) {
    if (pathCovers(writePath, hot.path)) return hot.path;
  }
  return null;
}

export function isIntegrationCard(card: TaskCard): boolean {
  if (card.integration) return true;
  return card.writePaths.some((writePath) => coversShared(writePath) !== null || coversIntegrationQueue(writePath) !== null);
}
