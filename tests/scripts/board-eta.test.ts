import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEtaMinutes, run } from '../../packages/board/board';
import { buildBoardPageData, recentCompletionMedianMinutes } from '../../packages/board/board-page';
import { BOARD_PAGE_HTML } from '../../packages/board/board-page-view';

const T0 = Date.parse('2026-12-20T10:00:00.000Z');
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function quiet<T>(fn: () => T): T {
  const log = console.log;
  const error = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
    console.error = error;
  }
}

function cardText(id: string, writePath = 'src/sim/etaTest.ts'): string {
  return [
    '---',
    `id: ${id}`,
    `title: Test card ${id}`,
    'stage: 4',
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
    '## Summary',
    '',
    `Summary for ${id}.`,
    '',
    '## Context / Why',
    '',
    `Workers need a reliable fixture card for ${id} so claim timing, release and completion checks can run without the real project backlog.`,
    '',
    '## Test command',
    '',
    '`bun test tests/scripts/board-eta.test.ts`',
    '',
  ].join('\n');
}

function miniBoard(cards: Record<string, string>, state?: unknown): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-board-eta-'));
  temps.push(dir);
  const backlog = path.join(dir, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  for (const [id, text] of Object.entries(cards)) writeFileSync(path.join(backlog, `${id}.md`), text, 'utf8');
  if (state !== undefined) {
    mkdirSync(path.join(dir, '.agents', 'board'), { recursive: true });
    writeFileSync(path.join(dir, '.agents', 'board', 'state.json'), JSON.stringify(state, null, 2), 'utf8');
  }
  return dir;
}

function readState(dir: string): any {
  return JSON.parse(readFileSync(path.join(dir, '.agents', 'board', 'state.json'), 'utf8'));
}

function readyState(ids: string[]): any {
  const tasks: Record<string, any> = {};
  for (const id of ids) tasks[id] = { status: 'ready', claim: null, history: [] };
  return { version: 2, updatedAt: new Date(T0).toISOString(), tasks, notes: [] };
}

function captured<T>(fn: () => T): { out: string; result: T } {
  const log = console.log;
  const lines: string[] = [];
  console.log = (...args: unknown[]) => {
    lines.push(args.map((arg) => String(arg)).join(' '));
  };
  try {
    const result = fn();
    return { out: lines.join('\n'), result };
  } finally {
    console.log = log;
  }
}

function completedTask(claimedAt: number, acceptedAt: number): any {
  return {
    status: 'accepted',
    claim: null,
    acceptedAt: new Date(acceptedAt).toISOString(),
    acceptedBy: 'taskmaster-a1',
    history: [
      { at: new Date(claimedAt).toISOString(), event: 'claimed', agent: 'agent-a1' },
      { at: new Date(acceptedAt).toISOString(), event: 'accepted', agent: 'taskmaster-a1', note: 'done' },
    ],
  };
}

describe('FND-043 claim-time ETA flag and state', () => {
  test('claim --eta stores whole minutes and prints the ETA; claim without --eta stores none', () => {
    const dir = miniBoard({ 'FND-090': cardText('FND-090') }, readyState(['FND-090']));
    const { out, result } = captured(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1', '--eta', '15'], { now: () => T0 }));
    expect(result).toBe(0);
    const task = readState(dir).tasks['FND-090'];
    expect(task.status).toBe('claimed');
    expect(task.claim.agent).toBe('agent-a1');
    expect(task.claim.etaMinutes).toBe(15);
    expect(task.claim.at).toBe(new Date(T0).toISOString());
    expect(out).toContain('ETA: ~15m');

    const plain = miniBoard({ 'FND-090': cardText('FND-090') }, readyState(['FND-090']));
    const plainOut = captured(() => run(plain, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 }));
    expect(plainOut.result).toBe(0);
    expect(plainOut.out).not.toContain('ETA:');
    const plainClaim = readState(plain).tasks['FND-090'].claim;
    expect(plainClaim.agent).toBe('agent-a1');
    expect('etaMinutes' in plainClaim).toBe(false);
  });

  test('invalid --eta values fail clearly and leave state unchanged; release clears the claim and its ETA', () => {
    const dir = miniBoard({ 'FND-090': cardText('FND-090') }, readyState(['FND-090']));
    const stateFile = path.join(dir, '.agents', 'board', 'state.json');
    const before = readFileSync(stateFile, 'utf8');
    for (const bad of [['--eta', '0'], ['--eta', '-5'], ['--eta', '7.5'], ['--eta', '241'], ['--eta', 'text'], ['--eta']]) {
      expect(() =>
        quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1', ...bad], { now: () => T0 })),
      ).toThrow(/--eta must be a whole number of minutes from 1 to 240/);
      expect(readFileSync(stateFile, 'utf8')).toBe(before);
      expect(readState(dir).tasks['FND-090'].status).toBe('ready');
      expect(readState(dir).tasks['FND-090'].claim).toBeNull();
    }
    expect(parseEtaMinutes('1')).toBe(1);
    expect(parseEtaMinutes(' 240 ')).toBe(240);
    expect(parseEtaMinutes(undefined)).toBeUndefined();

    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1', '--eta', '20'], { now: () => T0 }));
    expect(readState(dir).tasks['FND-090'].claim.etaMinutes).toBe(20);
    quiet(() => run(dir, ['release', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 + 60_000 }));
    expect(readState(dir).tasks['FND-090'].claim).toBeNull();
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1', '--eta', '30'], { now: () => T0 + 120_000 }));
    expect(readState(dir).tasks['FND-090'].claim.etaMinutes).toBe(30);
  });

  test('help lists the optional --eta flag on claim', () => {
    const dir = miniBoard({ 'FND-090': cardText('FND-090') }, readyState(['FND-090']));
    const help = captured(() => run(dir, ['help']));
    expect(help.out).toContain('bun run board claim <task-id> --agent <name> [--eta <minutes>]');
  });
});

describe('FND-043 fallback median and page data', () => {
  test('recentCompletionMedianMinutes uses the last 80 completed cards, last claim after reopen, and needs 5 samples', () => {
    const tasks: Record<string, any> = {};
    // 5 usable samples: 5, 10, 10, 15, 20 minutes -> median 10.
    const durations = [5, 10, 10, 15, 20];
    durations.forEach((minutes, index) => {
      const accepted = T0 + index * 60_000;
      tasks[`FND-1${index}0`] = completedTask(accepted - minutes * 60_000, accepted);
    });
    expect(recentCompletionMedianMinutes(tasks)).toBe(10);
    expect(recentCompletionMedianMinutes(tasks, 5)).toBe(10);

    // Fewer than 5 usable samples (one accepted card has no claimed event) -> null.
    const few = { ...tasks };
    delete few['FND-140'];
    few['FND-150'] = {
      status: 'accepted',
      claim: null,
      acceptedAt: new Date(T0 + 600_000).toISOString(),
      acceptedBy: 'taskmaster-a1',
      history: [{ at: new Date(T0 + 600_000).toISOString(), event: 'accepted', agent: 'taskmaster-a1', note: 'seed' }],
    };
    expect(recentCompletionMedianMinutes(few)).toBeNull();

    // Reopened card uses its last claim (30 min), not the first claim (5 min).
    // Others: 10, 10, 20, 20. With 30 -> median 20; with 5 -> median 10.
    const reopened: Record<string, any> = {};
    [10, 10, 20, 20].forEach((minutes, index) => {
      const accepted = T0 + index * 60_000;
      reopened[`FND-2${index}0`] = completedTask(accepted - minutes * 60_000, accepted);
    });
    reopened['FND-290'] = {
      status: 'accepted',
      claim: null,
      acceptedAt: new Date(T0 + 3 * 3_600_000).toISOString(),
      acceptedBy: 'taskmaster-a1',
      history: [
        { at: new Date(T0).toISOString(), event: 'claimed', agent: 'agent-a1' },
        { at: new Date(T0 + 5 * 60_000).toISOString(), event: 'accepted', agent: 'taskmaster-a1', note: 'done' },
        { at: new Date(T0 + 6 * 60_000).toISOString(), event: 'reopened', agent: 'taskmaster-a1', note: 'gap' },
        { at: new Date(T0 + 3 * 3_600_000 - 30 * 60_000).toISOString(), event: 'claimed', agent: 'agent-b1' },
        { at: new Date(T0 + 3 * 3_600_000).toISOString(), event: 'accepted', agent: 'taskmaster-a1', note: 'gap fixed' },
      ],
    };
    expect(recentCompletionMedianMinutes(reopened)).toBe(20);

    // Limit: 40 newest at 100m, 40 next at 10m, 20 oldest at 1000m.
    // Last 80 -> (10 + 100) / 2 = 55; all 100 cards -> median 100.
    const many: Record<string, any> = {};
    const acceptedBase = T0;
    const groups: Array<[number, number]> = [[40, 100], [40, 10], [20, 1000]];
    let order = 0;
    for (const [count, minutes] of groups) {
      for (let i = 0; i < count; i++) {
        const accepted = acceptedBase + order * 60_000;
        many[`FND-3${String(order).padStart(2, '0')}`] = completedTask(accepted - minutes * 60_000, accepted);
        order++;
      }
    }
    expect(recentCompletionMedianMinutes(many)).toBe(55);
    expect(recentCompletionMedianMinutes(many, 200)).toBe(100);
  });

  test('buildBoardPageData exposes etaMinutes on claimed cards and etaFallbackMinutes from recent history', () => {
    const cards: Record<string, string> = {};
    for (let i = 0; i < 8; i++) cards[`FND-40${i}`] = cardText(`FND-40${i}`, `src/sim/etaFallback${i}.ts`);
    const now = Date.now();
    const tasks: Record<string, any> = {};
    [5, 10, 10, 15, 20].forEach((minutes, index) => {
      const accepted = now - index * 60_000;
      tasks[`FND-40${index}`] = completedTask(accepted - minutes * 60_000, accepted);
    });
    tasks['FND-405'] = {
      status: 'claimed',
      claim: { agent: 'agent-a1', at: new Date(now - 7 * 60_000).toISOString(), etaMinutes: 15 },
      history: [{ at: new Date(now - 7 * 60_000).toISOString(), event: 'claimed', agent: 'agent-a1' }],
    };
    tasks['FND-406'] = {
      status: 'claimed',
      claim: { agent: 'agent-a2', at: new Date(now - 4 * 60_000).toISOString() },
      history: [{ at: new Date(now - 4 * 60_000).toISOString(), event: 'claimed', agent: 'agent-a2' }],
    };
    tasks['FND-407'] = { status: 'ready', claim: null, history: [] };
    const dir = miniBoard(cards, { version: 2, updatedAt: new Date(now).toISOString(), tasks, notes: [] });
    const data = buildBoardPageData(dir);
    expect(data.etaFallbackMinutes).toBe(10);
    const withEta = data.cards.find((card) => card.id === 'FND-405')!;
    expect(withEta.status).toBe('claimed');
    expect(withEta.etaMinutes).toBe(15);
    expect(withEta.claimedAt).toBe(new Date(now - 7 * 60_000).toISOString());
    const noEta = data.cards.find((card) => card.id === 'FND-406')!;
    expect(noEta.status).toBe('claimed');
    expect(noEta.etaMinutes).toBeNull();
    expect(data.cards.find((card) => card.id === 'FND-407')!.etaMinutes).toBeNull();

    // With fewer than 5 usable completed cards the fallback is null.
    const thinTasks: Record<string, any> = { ...tasks };
    for (const index of [1, 2, 3, 4]) delete thinTasks[`FND-40${index}`];
    const thin = miniBoard(cards, { version: 2, updatedAt: new Date(now).toISOString(), tasks: thinTasks, notes: [] });
    expect(buildBoardPageData(thin).etaFallbackMinutes).toBeNull();
  });
});

describe('FND-043 live board HTML markers', () => {
  test('renders ETA, elapsed time, calm running-long note and typical fallback with no red', () => {
    for (const marker of [
      '.card-eta { margin-top: 3px;',
      '.card-eta.typical { font-weight: 600; color: var(--dim); }',
      '.card-eta.over { color: #fcd34d; }',
      'function fmtElapsedMinutes(iso)',
      'function etaLine(card, colId)',
      "etaFallbackMinutes",
      "etaMinutes",
      "'ETA ' + eta + 'm · ' + elapsed + 'm elapsed'",
      "elapsed + 'm elapsed · ' + eta + 'm ETA · running long'",
      "'~' + fallback + 'm typical'",
      "'~' + fallback + 'm typical · ' + elapsed + 'm elapsed'",
      "el('div', 'card-eta' + (eta.cls ? ' ' + eta.cls : ''), eta.text)",
      'c.etaMinutes === null || c.etaMinutes === undefined',
    ]) {
      expect(BOARD_PAGE_HTML).toContain(marker);
    }
    expect(BOARD_PAGE_HTML).not.toMatch(/\.card-eta[^{]*\{[^}]*var\(--red\)/);
    expect(BOARD_PAGE_HTML).not.toMatch(/card-eta-over/);
  });
});
