import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cardReady, cardReadyIssues, loadCards, parseCard } from '../../packages/board/cards';
import { makeCtx } from '../../packages/board/types';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tmpDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-card-ready-'));
  temps.push(dir);
  return dir;
}

const VALID_CONTEXT = 'Signals reset to green after load, so trains crash on the first tick and every route must be rebuilt before service resumes.';
const VALID_TEST = 'bun test tests/scripts/card-readiness.test.ts';

function fields(extra: Partial<{ title: string; context: string; testCommand: string }> = {}) {
  return {
    title: 'Keep rail signals in sync after a save load',
    context: VALID_CONTEXT,
    testCommand: VALID_TEST,
    ...extra,
  };
}

function cardFile(id: string, title: string, writePath: string, body: string[]): string {
  return [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    'stage: 1',
    'lane: foundation',
    'size: S',
    'planned: false',
    'deps: []',
    'write_paths:',
    `  - ${writePath}`,
    'acceptance:',
    '  - test only',
    '---',
    '',
    ...body,
    '',
  ].join('\n');
}

describe('cardReady', () => {
  test('accepts a card with real Context / Why and a focused bun Test command', () => {
    expect(cardReady(fields())).toBe(true);
    expect(cardReadyIssues(fields())).toEqual([]);
    expect(cardReady(fields({ testCommand: `bun test ${'x'.repeat(191)}` }))).toBe(true);
  });

  test('rejects missing, short, one-word or title-repeating context', () => {
    expect(cardReady(fields({ context: '' }))).toBe(false);
    expect(cardReady(fields({ context: 'Too short context for a card' }))).toBe(false);
    expect(cardReady(fields({ context: 'one two three four five six seven eight nine ten' }))).toBe(false);
    expect(cardReady(fields({ context: 'abcdefghij'.repeat(9) }))).toBe(false);
    expect(cardReady(fields({ context: 'Keep rail signals in sync after a save load' }))).toBe(false);
    expect(cardReady(fields({ context: 'Keep rail signals in sync after a save load. '.repeat(2) }))).toBe(false);
  });

  test('rejects missing, non-bun, multi-line or too-long Test command', () => {
    expect(cardReady(fields({ testCommand: '' }))).toBe(false);
    expect(cardReady(fields({ testCommand: 'node --test tests/scripts/card-readiness.test.ts' }))).toBe(false);
    expect(cardReady(fields({ testCommand: 'bunx playwright test' }))).toBe(false);
    expect(cardReady(fields({ testCommand: 'bun test tests/a.test.ts\nrm -rf tmp' }))).toBe(false);
    expect(cardReady(fields({ testCommand: `bun test ${'x'.repeat(192)}` }))).toBe(false);
  });

  test('reads legacy Why and proposal why sections as context', () => {
    const dir = tmpDir();
    const backlog = path.join(dir, 'docs', 'backlog');
    mkdirSync(backlog, { recursive: true });
    writeFileSync(
      path.join(backlog, 'FND-901.md'),
      cardFile('FND-901', 'Legacy why card', 'src/sim/legacy.ts', ['## Why', '', VALID_CONTEXT, '', '## Test command', '', `\`${VALID_TEST}\``]),
      'utf8',
    );
    writeFileSync(
      path.join(backlog, 'FND-902.md'),
      cardFile('FND-902', 'Legacy proposal card', 'src/sim/proposal.ts', ['## Proposal', '', `- Why: ${VALID_CONTEXT}`, '', '## Test command', '', `\`${VALID_TEST}\``]),
      'utf8',
    );
    const cards = loadCards(makeCtx(dir));
    expect(cards.find((card) => card.id === 'FND-901')?.context).toBe(VALID_CONTEXT);
    expect(cards.find((card) => card.id === 'FND-902')?.context).toBe(VALID_CONTEXT);
    expect(cards.every((card) => cardReady(card))).toBe(true);
    expect(parseCard(path.join(backlog, 'FND-902.md'), 'FND-902.md').testCommand).toBe(VALID_TEST);
  });
});
