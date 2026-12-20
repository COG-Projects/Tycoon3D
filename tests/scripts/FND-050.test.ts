import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  HANDOFF_NOTE_MAX,
  REVIEW_MARKER_MS,
  loadCards,
  loadState,
  makeCtx,
  reviewMarkerState,
  run,
  validate,
} from '../../packages/board/board';
import type { BoardState, TaskCard, TaskState } from '../../packages/board/board';
import { buildBoardPageData } from '../../packages/board/board-page';
import { landCard, requestCardChanges, startCardBranch } from '../../packages/board/card-flow';
import { main as cardFlowMain } from '../../packages/board/card-flow';
import { startBoardBroker, validateCommandRequest } from '../../packages/board/board-server';
import type { CommandRunner, RunnerResult } from '../../packages/board/gh';

const T0 = Date.parse('2026-12-20T10:00:00.000Z');
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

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

async function quietAsync<T>(fn: () => Promise<T>): Promise<T> {
  const log = console.log;
  const error = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
    console.error = error;
  }
}

function capturedJson<T>(fn: () => void): T {
  let out = '';
  const log = console.log;
  console.log = (...args: unknown[]) => {
    out += args.map(String).join(' ') + '\n';
  };
  try {
    fn();
  } finally {
    console.log = log;
  }
  return JSON.parse(out) as T;
}

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function richCard(id: string, writePath: string, deps: string[] = [], title = `Card ${id}`): string {
  return [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    'stage: 4',
    'lane: foundation',
    'size: S',
    'planned: false',
    `deps: [${deps.join(', ')}]`,
    'write_paths:',
    `  - ${writePath}`,
    'acceptance:',
    '  - focused test passes',
    '---',
    '',
    '## Summary',
    '',
    `Summary for ${id}.`,
    '',
    '## Context / Why',
    '',
    'Workers need this card fixture for workflow v4 lifecycle tests so submit, review, land and reopen checks run against rich cards without real backlog drift.',
    '',
    '## Test command',
    '',
    '`bun test tests/scripts/FND-050.test.ts`',
    '',
  ].join('\n');
}

function thinCard(id: string, writePath: string): string {
  return [
    '---',
    `id: ${id}`,
    `title: Thin card ${id}`,
    'stage: 4',
    'lane: foundation',
    'size: S',
    'planned: false',
    'deps: []',
    'write_paths:',
    `  - ${writePath}`,
    'acceptance:',
    '  - focused test passes',
    '---',
    '',
  ].join('\n');
}

function miniBoard(cards: Record<string, string>, state?: unknown): string {
  const dir = tempDir('tycoon3d-fnd050-');
  const backlog = path.join(dir, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  for (const [id, text] of Object.entries(cards)) writeFileSync(path.join(backlog, `${id}.md`), text, 'utf8');
  if (state !== undefined) {
    writeState(dir, state);
    return dir;
  }
  const tasks: Record<string, TaskState> = {};
  for (const [id, text] of Object.entries(cards)) {
    const depsLine = /^deps:\s*\[(.*)\]\s*$/m.exec(text);
    const deps = (depsLine?.[1] ?? '').split(',').map((item) => item.trim()).filter(Boolean);
    tasks[id] = { status: deps.length === 0 ? 'ready' : 'blocked', claim: null, history: [] } as TaskState;
  }
  writeState(dir, { version: 3, updatedAt: new Date(T0).toISOString(), tasks, notes: [] });
  return dir;
}

const POOL_ERROR = /^(Planned cards|Lane |Stage \d|Total cards|Missing gate task)/;

function stateErrors(dir: string, state: unknown): string[] {
  return validate(loadCards(makeCtx(dir)), state as BoardState).errors.filter((message) => !POOL_ERROR.test(message));
}

function writeState(dir: string, state: unknown): void {
  const file = path.join(dir, '.agents', 'board', 'state.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof state === 'string' ? state : `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function readState(dir: string): any {
  return JSON.parse(readFileSync(path.join(dir, '.agents', 'board', 'state.json'), 'utf8'));
}

function inReviewFields(id: string, overrides: Partial<TaskState> = {}, at = T0): Partial<TaskState> {
  return {
    status: 'in_review',
    claim: null,
    prUrl: `https://github.com/CrimsonOnGit/Tycoon3D/pull/${id.slice(-2)}`,
    submittedAt: new Date(at).toISOString(),
    submittedBy: 'agent-a1',
    headSha: 'abcdef1234567',
    headBranch: `card/${id}-agent-a1`,
    reviewRound: 0,
    history: [{ at: new Date(at).toISOString(), event: 'submitted', agent: 'agent-a1', note: 'done' }],
    ...overrides,
  };
}

describe('FND-050 lifecycle v4: submit, lock, review marker, accept, reopen guard and handoff', () => {
  test('submit keeps in_review and the write lock, never unblocks, slot can close, review marker supports set, takeover, expiry, clear', () => {
    const cards = {
      'FND-090': richCard('FND-090', 'src/a.ts'),
      'FND-091': richCard('FND-091', 'src/b.ts', ['FND-090']),
      'FND-092': richCard('FND-092', 'src/a.ts').replace(
        'acceptance:\n  - focused test passes\n---',
        'acceptance:\n  - focused test passes\nintegration: true\n---',
      ),
    };
    const dir = miniBoard(cards);
    quiet(() => run(dir, ['open', '--agent', 'agent-a1'], { now: () => T0 }));
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 + 1000 }));
    expect(() => quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'agent-a1', '--note', 'done'], { now: () => T0 + 2000 }))).toThrow(/--pr/);
    expect(() => quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'agent-a1', '--note', 'done', '--pr', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/90'], { now: () => T0 + 2000 }))).toThrow(/--head-sha/);
    expect(
      quiet(() =>
        run(dir, ['submit', 'FND-090', '--agent', 'agent-a1', '--note', 'focused tests pass', '--pr', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/90', '--head-sha', 'ABCDEF1234567', '--head-branch', 'card/FND-090-agent-a1'], { now: () => T0 + 2000 }),
      ),
    ).toBe(0);
    let state = readState(dir);
    const task = state.tasks['FND-090'];
    expect(task.status).toBe('in_review');
    expect(task.claim).toBeNull();
    expect(task.submittedAt).toBe(new Date(T0 + 2000).toISOString());
    expect(task.submittedBy).toBe('agent-a1');
    expect(task.headSha).toBe('abcdef1234567');
    expect(task.headBranch).toBe('card/FND-090-agent-a1');
    expect(task.reviewRound).toBe(0);
    expect(state.tasks['FND-091'].status).toBe('blocked');
    expect(state.tasks['FND-090'].acceptedAt).toBeUndefined();
    expect(stateErrors(dir, state)).toEqual([]);
    // The in_review card still locks its write path.
    expect(() => quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'agent-a2'], { now: () => T0 + 2500 }))).toThrow(/overlap|write path/i);
    // A slot with only in_review cards can close.
    expect(quiet(() => run(dir, ['close', '--agent', 'agent-a1'], { now: () => T0 + 2600 }))).toBe(0);
    expect(readState(dir).activeSlots).toBeUndefined();
    expect(readState(dir).tasks['FND-090'].status).toBe('in_review');

    // Review markers: set, takeover guard, takeover, expiry and closed-slot state.
    quiet(() => run(dir, ['open', '--agent', 'taskmaster-a1'], { now: () => T0 + 3000 }));
    quiet(() => run(dir, ['open', '--agent', 'taskmaster-a2'], { now: () => T0 + 3000 }));
    expect(() => quiet(() => run(dir, ['review', 'FND-090', '--agent', 'agent-b1'], { now: () => T0 + 3100 }))).toThrow(/taskmaster/i);
    expect(quiet(() => run(dir, ['review', 'FND-090', '--agent', 'taskmaster-a1'], { now: () => T0 + 3100 }))).toBe(0);
    state = readState(dir);
    expect(state.tasks['FND-090'].reviewingBy).toBe('taskmaster-a1');
    expect(state.tasks['FND-090'].reviewStartedAt).toBe(new Date(T0 + 3100).toISOString());
    expect(reviewMarkerState(state.tasks['FND-090'], state, T0 + 3100)).toBe('fresh');
    expect(() => quiet(() => run(dir, ['review', 'FND-090', '--agent', 'taskmaster-a2'], { now: () => T0 + 3200 }))).toThrow(/already being reviewed.*--takeover/);
    expect(quiet(() => run(dir, ['review', 'FND-090', '--agent', 'taskmaster-a2', '--takeover'], { now: () => T0 + 3300 }))).toBe(0);
    state = readState(dir);
    expect(state.tasks['FND-090'].reviewingBy).toBe('taskmaster-a2');
    expect(state.tasks['FND-090'].history.at(-1).event).toBe('review_takeover');
    const expiredAt = T0 + 3300 + REVIEW_MARKER_MS + 1;
    expect(reviewMarkerState(state.tasks['FND-090'], state, expiredAt)).toBe('stale');
    // Refresh the slot lease, then an expired marker no longer blocks another taskmaster from taking the review without --takeover.
    quiet(() => run(dir, ['open', '--agent', 'taskmaster-a1'], { now: () => expiredAt }));
    expect(() => quiet(() => run(dir, ['review', 'FND-090', '--agent', 'taskmaster-a1'], { now: () => expiredAt }))).not.toThrow();
    state = readState(dir);
    expect(state.tasks['FND-090'].reviewingBy).toBe('taskmaster-a1');
    expect(reviewMarkerState(state.tasks['FND-090'], state, expiredAt)).toBe('fresh');
    quiet(() => run(dir, ['close', '--agent', 'taskmaster-a1'], { now: () => expiredAt + 1000 }));
    state = readState(dir);
    expect(reviewMarkerState(state.tasks['FND-090'], state, expiredAt + 1000)).toBe('closed');

    // Board accept guards and success with merge proof.
    const mergedAt = new Date(T0 + 5000).toISOString();
    const acceptBase = ['accept', 'FND-090', '--note', 'reviewed; checks green', '--merge-commit', 'deadbeef', '--merged-at', mergedAt];
    expect(() => quiet(() => run(dir, [...acceptBase, '--agent', 'agent-a1'], { now: () => T0 + 5000 }))).toThrow(/not a taskmaster/i);
    expect(() => quiet(() => run(dir, ['accept', 'FND-090', '--agent', 'taskmaster-a1', '--note', 'ok', '--merged-at', mergedAt], { now: () => T0 + 5000 }))).toThrow(/--merge-commit/);
    expect(() => quiet(() => run(dir, ['accept', 'FND-090', '--agent', 'taskmaster-a1', '--note', 'ok', '--merge-commit', 'deadbeef'], { now: () => T0 + 5000 }))).toThrow(/--merged-at/);
    expect(() => quiet(() => run(dir, [...acceptBase, '--pr', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/91', '--agent', 'taskmaster-a1'], { now: () => T0 + 5000 }))).toThrow(/PR mismatch/i);
    expect(() => quiet(() => run(dir, [...acceptBase, '--head-sha', 'fffffff', '--agent', 'taskmaster-a1'], { now: () => T0 + 5000 }))).toThrow(/head SHA mismatch/i);
    expect(quiet(() => run(dir, [...acceptBase, '--agent', 'taskmaster-a1'], { now: () => T0 + 5000 }))).toBe(0);
    state = readState(dir);
    const accepted = state.tasks['FND-090'];
    expect(accepted.status).toBe('accepted');
    expect(accepted.acceptedBy).toBe('taskmaster-a1');
    expect(accepted.mergedAt).toBe(mergedAt);
    expect(accepted.mergeCommit).toBe('deadbeef');
    expect(accepted.legacyAccepted).toBeUndefined();
    expect(accepted.reviewingBy).toBeUndefined();
    expect(accepted.reviewStartedAt).toBeUndefined();
    expect(state.tasks['FND-091'].status).toBe('ready');
    expect(stateErrors(dir, state)).toEqual([]);
    // Lock is released after acceptance.
    expect(quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'agent-a2'], { now: () => T0 + 6000 }))).toBe(0);

    // Reopen guard: in_review dependent blocks reopen; changes clears it; reopen cascades dependents to blocked.
    quiet(() => run(dir, ['claim', 'FND-091', '--agent', 'agent-b1'], { now: () => T0 + 7000 }));
    quiet(() => run(dir, ['submit', 'FND-091', '--agent', 'agent-b1', '--note', 'done', '--pr', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/91', '--head-sha', 'abc1234'], { now: () => T0 + 8000 }));
    quiet(() => run(dir, ['review', 'FND-091', '--agent', 'taskmaster-a1'], { now: () => T0 + 8100 }));
    expect(() => quiet(() => run(dir, ['reopen', 'FND-090', '--agent', 'taskmaster-a1', '--note', 'real gap'], { now: () => T0 + 8200 }))).toThrow(/in_review dependent.*FND-091/i);
    expect(quiet(() => run(dir, ['changes', 'FND-091', '--agent', 'taskmaster-a1', '--note', 'add a regression test'], { now: () => T0 + 8300 }))).toBe(0);
    state = readState(dir);
    expect(state.tasks['FND-091'].status).toBe('ready');
    expect(state.tasks['FND-091'].reviewRound).toBe(1);
    expect(state.tasks['FND-091'].prUrl).toBeUndefined();
    expect(state.tasks['FND-091'].headSha).toBeUndefined();
    expect(state.tasks['FND-091'].submittedAt).toBeUndefined();
    expect(state.tasks['FND-091'].reviewingBy).toBeUndefined();
    expect(state.tasks['FND-091'].history.at(-1)).toMatchObject({ event: 'changes_requested', agent: 'taskmaster-a1', note: 'add a regression test' });
    expect(quiet(() => run(dir, ['reopen', 'FND-090', '--agent', 'taskmaster-a1', '--note', 'real gap'], { now: () => T0 + 8400 }))).toBe(0);
    state = readState(dir);
    expect(state.tasks['FND-090'].status).toBe('ready');
    expect(state.tasks['FND-090'].prUrl).toBeUndefined();
    expect(state.tasks['FND-090'].mergeCommit).toBeUndefined();
    expect(state.tasks['FND-091'].status).toBe('blocked');
    expect(stateErrors(dir, state)).toEqual([]);
  });

  test('changes returns an in_review card to blocked when its dependencies are unmet', () => {
    const cards = {
      'FND-090': richCard('FND-090', 'src/a.ts'),
      'FND-091': richCard('FND-091', 'src/b.ts', ['FND-090']),
    };
    const dir = miniBoard(cards, {
      version: 3,
      updatedAt: new Date(T0).toISOString(),
      tasks: {
        'FND-090': { status: 'ready', claim: null, history: [] },
        'FND-091': inReviewFields('FND-091', { submittedBy: 'agent-b1', reviewRound: 2 }),
      },
      notes: [],
    });
    expect(quiet(() => run(dir, ['changes', 'FND-091', '--agent', 'taskmaster-a1', '--note', 'rebase needed'], { now: () => T0 + 1000 }))).toBe(0);
    const state = readState(dir);
    expect(state.tasks['FND-091'].status).toBe('blocked');
    expect(state.tasks['FND-091'].reviewRound).toBe(3);
    expect(state.tasks['FND-091'].submittedAt).toBeUndefined();
    expect(state.tasks['FND-091'].claim).toBeNull();
  });

  test('board handoff stores the latest note per slot, validates it, links a card and clears cleanly', () => {
    const dir = miniBoard({ 'FND-090': richCard('FND-090', 'src/a.ts') });
    quiet(() => run(dir, ['open', '--agent', 'agent-a1'], { now: () => T0 }));
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 + 1000 }));
    expect(quiet(() => run(dir, ['handoff', '--agent', 'agent-a1', '--note', 'Tests pass; next is the docs update', '--card', 'FND-090'], { now: () => T0 + 2000 }))).toBe(0);
    let state = readState(dir);
    expect(state.handoffs['agent-a1']).toEqual({
      at: new Date(T0 + 2000).toISOString(),
      note: 'Tests pass; next is the docs update',
      cardId: 'FND-090',
    });
    expect(state.tasks['FND-090'].status).toBe('claimed');
    expect(state.tasks['FND-090'].claim.agent).toBe('agent-a1');
    expect(() => quiet(() => run(dir, ['handoff', '--agent', 'agent-a1', '--note', 'x', '--card', 'NOPE-999']))).toThrow(/Unknown task/);
    expect(() => quiet(() => run(dir, ['handoff', '--agent', 'worker-1', '--note', 'x']))).toThrow(/legacy|history|old lead/i);
    expect(() => quiet(() => run(dir, ['handoff', '--agent', 'agent-a1', '--note', 'line one\nline two']))).toThrow(/one line/i);
    expect(() => quiet(() => run(dir, ['handoff', '--agent', 'agent-a1', '--note', 'x'.repeat(HANDOFF_NOTE_MAX + 1)]))).toThrow(/or fewer/);
    expect(quiet(() => run(dir, ['handoff', '--agent', 'agent-a1', '--note', 'Short handoff'], { now: () => T0 + 3000 }))).toBe(0);
    state = readState(dir);
    expect(state.handoffs['agent-a1']).toEqual({ at: new Date(T0 + 3000).toISOString(), note: 'Short handoff' });
    expect(quiet(() => run(dir, ['handoff', '--agent', 'agent-a1', '--clear']))).toBe(0);
    expect(readState(dir).handoffs).toBeUndefined();
    expect(stateErrors(dir, readState(dir))).toEqual([]);
  });
});

describe('FND-050 state version 3 migration and validation', () => {
  test('v2 to v3 migration marks accepted cards legacyAccepted, removes allHands and writes version 3', () => {
    const dir = miniBoard({ 'FND-090': richCard('FND-090', 'src/a.ts'), 'FND-091': richCard('FND-091', 'src/b.ts') });
    writeState(dir, {
      version: 2,
      updatedAt: new Date(T0).toISOString(),
      tasks: {
        'FND-090': {
          status: 'accepted',
          claim: null,
          acceptedAt: new Date(T0).toISOString(),
          acceptedBy: 'taskmaster-a1',
          history: [{ at: new Date(T0).toISOString(), event: 'accepted', agent: 'taskmaster-a1', note: 'old' }],
        },
        'FND-091': { status: 'ready', claim: null, history: [] },
      },
      notes: [],
      allHands: { active: true, since: new Date(T0).toISOString(), by: 'advisor', note: 'legacy' },
      handoffs: { 'agent-a1': { at: new Date(T0).toISOString(), note: 'old handoff' } },
    });
    const ctx = makeCtx(dir, undefined, () => T0 + 1000);
    const state = loadState(ctx);
    expect(state.version).toBe(3);
    expect(state.tasks['FND-090'].legacyAccepted).toBe(true);
    expect((state as unknown as Record<string, unknown>).allHands).toBeUndefined();
    expect(state.handoffs?.['agent-a1'].note).toBe('old handoff');
    const raw = readState(dir);
    expect(raw.version).toBe(3);
    expect(raw.tasks['FND-090'].legacyAccepted).toBe(true);
    expect(raw.allHands).toBeUndefined();
    expect(stateErrors(dir, state)).toEqual([]);
  });

  test('load cleans stale submission fields from non-review tasks, including existing v3 state', () => {
    const prUrl = 'https://github.com/CrimsonOnGit/Tycoon3D/pull/174';
    const dir = miniBoard({ 'FND-090': richCard('FND-090', 'src/a.ts'), 'FND-091': richCard('FND-091', 'src/b.ts') });
    const at = new Date(T0).toISOString();
    writeState(dir, {
      version: 3,
      updatedAt: at,
      tasks: {
        'FND-090': { status: 'ready', claim: null, history: [], prUrl },
        'FND-091': {
          status: 'in_review',
          claim: null,
          history: [],
          prUrl,
          submittedAt: at,
          submittedBy: 'agent-a1',
          headSha: 'abcdef1234567',
          headBranch: 'card/FND-091-agent-a1',
          mergedAt: at,
          mergeCommit: 'deadbeef',
        },
      },
      notes: [],
    });
    const state = loadState(makeCtx(dir, undefined, () => T0 + 1000));
    expect(state.tasks['FND-090'].prUrl).toBeUndefined();
    expect(state.tasks['FND-091'].prUrl).toBe(prUrl);
    expect(state.tasks['FND-091'].headSha).toBe('abcdef1234567');
    expect(state.tasks['FND-091'].mergedAt).toBeUndefined();
    expect(state.tasks['FND-091'].mergeCommit).toBeUndefined();
    const raw = readState(dir);
    expect(raw.tasks['FND-090'].prUrl).toBeUndefined();
    expect(raw.tasks['FND-091'].prUrl).toBe(prUrl);
    expect(raw.tasks['FND-091'].mergedAt).toBeUndefined();
    expect(stateErrors(dir, state)).toEqual([]);
  });

  test('board verify rejects invalid v3 combinations', () => {
    const cards = {
      'FND-090': richCard('FND-090', 'src/a.ts'),
      'FND-091': richCard('FND-091', 'src/b.ts'),
    };
    const dir = miniBoard(cards);
    const cardList = loadCards(makeCtx(dir));
    const base: BoardState = {
      version: 3,
      updatedAt: new Date(T0).toISOString(),
      tasks: { 'FND-090': { status: 'ready', claim: null, history: [] }, 'FND-091': { status: 'ready', claim: null, history: [] } },
      notes: [],
    };
    const check = (patch: Partial<TaskState>, extra: Record<string, unknown> = {}) => {
      const state = { ...base, ...extra,       tasks: { ...base.tasks, 'FND-090': { ...base.tasks['FND-090'], ...patch } } } as BoardState;
      return validate(cardList, state).errors.filter((message) => !POOL_ERROR.test(message)).join('\n');
    };
    expect(check({ status: 'in_review', claim: null })).toMatch(/prUrl|PR link|submittedAt|headSha|headBranch/);
    expect(check(inReviewFields('FND-090', { headSha: undefined, claim: { agent: 'agent-a1', at: new Date(T0).toISOString(), parked: false } }))).toMatch(/claim|headSha/);
    expect(
      check({
        status: 'accepted',
        claim: null,
        acceptedAt: new Date(T0).toISOString(),
        acceptedBy: 'taskmaster-a1',
      }),
    ).toMatch(/submittedAt|PR link|headSha|mergedAt|mergeCommit/);
    const acceptedFields = {
      status: 'accepted' as const,
      claim: null,
      acceptedAt: new Date(T0).toISOString(),
      submittedAt: new Date(T0).toISOString(),
      submittedBy: 'agent-a1' as const,
      prUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/1',
      headSha: 'abcdef1',
      headBranch: 'card/FND-090-agent-a1',
      mergedAt: new Date(T0).toISOString(),
      mergeCommit: 'deadbeef',
    };
    expect(check({ ...acceptedFields, acceptedBy: 'agent-a1' })).toMatch(/not accepted by a taskmaster/);
    expect(check({ reviewingBy: 'taskmaster-a1', reviewStartedAt: new Date(T0).toISOString() })).toMatch(/review marker/);
    expect(check({ status: 'ready', legacyAccepted: true })).toMatch(/legacyAccepted/);
    expect(check({}, { handoffs: { 'worker-1': { at: new Date(T0).toISOString(), note: 'x' } } })).toMatch(/non-roster/);
    expect(check({}, { handoffs: { 'agent-a1': { at: new Date(T0).toISOString(), note: 'x', cardId: 'NOPE-999' } } })).toMatch(/unknown card/);
    expect(check({}, { handoffs: { 'agent-a1': { at: new Date(T0).toISOString(), note: 'x'.repeat(HANDOFF_NOTE_MAX + 1) } } })).toMatch(/longer than/);
    expect(check({}, { allHands: { active: true, by: 'advisor', since: new Date(T0).toISOString() } })).toMatch(/allHands/);
    expect(
      check({
        status: 'accepted',
        claim: null,
        acceptedAt: new Date(T0).toISOString(),
        acceptedBy: 'taskmaster-a1',
        submittedAt: new Date(T0).toISOString(),
        submittedBy: 'agent-a1',
        prUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/1',
        headSha: 'abcdef1',
        headBranch: 'card/FND-090-agent-a1',
        legacyAccepted: true,
        mergeCommit: 'not-a-sha',
      }),
    ).toMatch(/mergeCommit/);
  });
});

describe('FND-050 card-flow: base-ref guard, submit head SHA, landmarks and changes', () => {
  interface RepoFixture {
    rootDir: string;
    remote: string;
    canonical: string;
    work: string;
    merger: string;
    branch: string;
    prUrl: string;
    headSha: string;
    initialHead: string;
    mergeCalls: number;
    accepts: string[][];
    ghCalls: string[][];
    ghRunner: CommandRunner;
    overrides: {
      state?: string;
      url?: string;
      baseRefName?: string;
      headRefOid?: string;
      headRefName?: string;
      mergeable?: string;
      reviewDecision?: string;
      rollup?: Array<Record<string, unknown>>;
      doMerge?: boolean;
    };
  }

  function makeFixture(options: { files?: Record<string, string>; cardFile?: string; canonicalDirty?: boolean } = {}): RepoFixture {
    const rootDir = tempDir('tycoon3d-fnd050-repo-');
    const remote = path.join(rootDir, 'remote.git');
    const canonical = path.join(rootDir, 'canonical');
    const work = path.join(rootDir, 'work');
    const merger = path.join(rootDir, 'merger');
    mkdirSync(remote, { recursive: true });
    git(remote, ['init', '--bare', '-b', 'main']);
    mkdirSync(canonical, { recursive: true });
    git(canonical, ['init', '-b', 'main']);
    git(canonical, ['config', 'user.email', 'test@example.com']);
    git(canonical, ['config', 'user.name', 'Test']);
    mkdirSync(path.join(canonical, 'docs', 'backlog'), { recursive: true });
    mkdirSync(path.join(canonical, 'src'), { recursive: true });
    writeFileSync(path.join(canonical, 'docs', 'backlog', 'FND-998.md'), options.cardFile ?? richCard('FND-998', 'src/card.ts'), 'utf8');
    writeFileSync(path.join(canonical, 'docs', 'backlog', 'FND-997.md'), richCard('FND-997', 'src/dependent.ts', ['FND-998']), 'utf8');
    writeFileSync(path.join(canonical, 'src', 'card.ts'), 'export const value = 1;\n', 'utf8');
    writeFileSync(path.join(canonical, 'src', 'dependent.ts'), 'export const dep = 1;\n', 'utf8');
    git(canonical, ['add', '-A']);
    git(canonical, ['commit', '-m', 'chore: initial main']);
    git(canonical, ['remote', 'add', 'origin', remote]);
    git(canonical, ['push', '-u', 'origin', 'main']);
    const initialHead = git(canonical, ['rev-parse', 'HEAD']);
    git(rootDir, ['clone', remote, work]);
    git(work, ['config', 'user.email', 'test@example.com']);
    git(work, ['config', 'user.name', 'Test']);
    git(rootDir, ['clone', remote, merger]);
    git(merger, ['config', 'user.email', 'test@example.com']);
    git(merger, ['config', 'user.name', 'Test']);
    const branch = 'card/FND-998-agent-a1';
    git(work, ['switch', '-c', branch]);
    const files = options.files ?? { 'src/card.ts': 'export const value = 2;\n' };
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
      writeFileSync(path.join(work, file), content, 'utf8');
    }
    git(work, ['add', '-A']);
    git(work, ['commit', '-m', 'feat(FND-998): change value']);
    git(work, ['push', '-u', 'origin', branch]);
    const headSha = git(work, ['rev-parse', 'HEAD']);
    if (options.canonicalDirty) writeFileSync(path.join(canonical, 'dirty.txt'), 'dirty\n', 'utf8');
    const prUrl = 'https://github.com/CrimsonOnGit/Tycoon3D/pull/150';
    const fixture: RepoFixture = {
      rootDir,
      remote,
      canonical,
      work,
      merger,
      branch,
      prUrl,
      headSha,
      initialHead,
      mergeCalls: 0,
      accepts: [],
      ghCalls: [],
      overrides: { baseRefName: 'main', mergeable: 'MERGEABLE', reviewDecision: 'APPROVED', doMerge: true },
      ghRunner: () => ({ status: 1, stdout: '', stderr: 'unset' }),
    };
    writeState(work, {
      version: 3,
      updatedAt: new Date(T0).toISOString(),
      tasks: {
        'FND-998': inReviewFields('FND-998', {
          prUrl,
          headSha,
          headBranch: branch,
          submittedBy: 'agent-a1',
          submittedAt: new Date(T0).toISOString(),
        }),
        'FND-997': { status: 'blocked', claim: null, history: [] },
      },
      notes: [],
    });
    let merged = false;
    let mergeCommit = '';
    let mergedAt = '';
    const timestamp = new Date(T0 + 60_000).toISOString();
    fixture.ghRunner = (_command, args): RunnerResult => {
      fixture.ghCalls.push(args);
      if (args[0] === 'pr' && args[1] === 'view') {
        const o = fixture.overrides;
        const body = {
          state: o.state ?? (merged ? 'MERGED' : 'OPEN'),
          url: o.url ?? prUrl,
          headRefOid: o.headRefOid ?? headSha,
          headRefName: o.headRefName ?? branch,
          baseRefName: o.baseRefName ?? 'main',
          mergeable: o.mergeable ?? (merged ? 'UNKNOWN' : 'MERGEABLE'),
          reviewDecision: o.reviewDecision ?? 'APPROVED',
          statusCheckRollup:
            o.rollup ??
            (merged
              ? []
              : [
                  { name: 'PR check', status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: timestamp },
                  { name: 'E2E smoke', status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: timestamp },
                ]),
          mergeCommit: merged ? { oid: mergeCommit } : null,
          mergedAt: merged ? mergedAt : null,
        };
        return { status: 0, stdout: JSON.stringify(body), stderr: '' };
      }
      if (args[0] === 'pr' && args[1] === 'merge') {
        fixture.mergeCalls += 1;
        if (fixture.overrides.doMerge === false) return { status: 1, stdout: '', stderr: 'merge refused' };
        if (!merged) {
          git(fixture.merger, ['fetch', 'origin', 'main']);
          git(fixture.merger, ['fetch', 'origin', branch]);
          git(fixture.merger, ['reset', '--hard', 'origin/main']);
          git(fixture.merger, ['merge', '--squash', 'FETCH_HEAD']);
          git(fixture.merger, ['commit', '-m', 'FND-998: squash merge']);
          git(fixture.merger, ['push', 'origin', 'main']);
          mergeCommit = git(fixture.merger, ['rev-parse', 'HEAD']);
          mergedAt = new Date(T0 + 70_000).toISOString();
          merged = true;
        }
        return { status: 0, stdout: `Merged pull request #150 (${mergeCommit})\n`, stderr: '' };
      }
      if (args[0] === 'pr' && args[1] === 'close') {
        return { status: 0, stdout: 'Closed pull request #150\n', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: `unexpected gh call: ${args.join(' ')}` };
    };
    return fixture;
  }

  test('card:start requires the card file on the base ref', () => {
    const dir = tempDir('tycoon3d-fnd050-start-');
    mkdirSync(path.join(dir, 'src'), { recursive: true });
    git(dir, ['init', '-b', 'main']);
    git(dir, ['config', 'user.email', 'test@example.com']);
    git(dir, ['config', 'user.name', 'Test']);
    writeFileSync(path.join(dir, 'src', 'card.ts'), 'export const value = 1;\n', 'utf8');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'chore: initial without card']);
    expect(() => startCardBranch('FND-998', 'agent-a1', { root: dir })).toThrow(/missing from main.*docs\/backlog\/FND-998\.md/i);
    mkdirSync(path.join(dir, 'docs', 'backlog'), { recursive: true });
    writeFileSync(path.join(dir, 'docs', 'backlog', 'FND-998.md'), richCard('FND-998', 'src/card.ts'), 'utf8');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'chore: add card']);
    const started = startCardBranch('FND-998', 'agent-a1', { root: dir });
    expect(started.created).toBe(true);
    expect(git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('card/FND-998-agent-a1');
  });

  test('card:submit passes the PR URL, pushed head SHA and branch to the board', async () => {
    const fixture = makeFixture();
    fixture.overrides.doMerge = false;
    const calls: string[][] = [];
    const boardCli = (argv: string[]) => {
      calls.push(argv);
      return { status: 0, stdout: 'Submitted FND-998 for review.\n', stderr: '' };
    };
    const ghRunner: CommandRunner = (_command, args) => {
      fixture.ghCalls.push(args);
      if (args[0] === 'pr' && args[1] === 'list') return { status: 0, stdout: '[]', stderr: '' };
      if (args[0] === 'pr' && args[1] === 'create') return { status: 0, stdout: `${fixture.prUrl}\n`, stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected gh call' };
    };
    const code = await quietAsync(() =>
      cardFlowMain(['submit', 'FND-998', '--agent', 'agent-a1', '--note', 'focused tests pass'], {
        root: fixture.work,
        ghRunner,
        ghPath: 'gh',
        boardCli,
      }),
    );
    expect(code).toBe(0);
    expect(fixture.ghCalls.some((call) => call[0] === 'pr' && call[1] === 'create')).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0].slice(0, 1)).toEqual(['submit']);
    expect(calls[0]).toContain('--pr');
    expect(calls[0]).toContain('--head-sha');
    expect(calls[0][calls[0].indexOf('--head-sha') + 1]).toBe(fixture.headSha);
    expect(calls[0][calls[0].indexOf('--head-branch') + 1]).toBe(fixture.branch);
  });

  test('card:land happy path merges, proves the merge commit, fast-forwards the canonical checkout, accepts and promotes a rich dependent', async () => {
    const fixture = makeFixture();
    const result = await quietAsync(() =>
      landCard({ cardId: 'FND-998', agent: 'taskmaster-a1', note: 'reviewed; PR check and E2E smoke green', root: fixture.work, canonicalRoot: fixture.canonical, ghRunner: fixture.ghRunner, ghPath: 'gh' }),
    );
    expect(result.dryRun).toBe(false);
    expect(result.resumed).toBe(false);
    expect(result.merged).toBe(true);
    expect(result.alreadyAccepted).toBe(false);
    expect(fixture.mergeCalls).toBe(1);
    const mergeCall = fixture.ghCalls.find((call) => call[0] === 'pr' && call[1] === 'merge')!;
    expect(mergeCall).toContain('--squash');
    expect(mergeCall).toContain(fixture.prUrl);
    const remoteHead = git(fixture.remote, ['rev-parse', 'main']);
    expect(result.mergeCommit).toBe(remoteHead);
    expect(git(fixture.canonical, ['rev-parse', 'HEAD'])).toBe(remoteHead);
    expect(git(fixture.canonical, ['status', '--porcelain'])).toBe('');
    const state = readState(fixture.work);
    const task = state.tasks['FND-998'];
    expect(task.status).toBe('accepted');
    expect(task.mergeCommit).toBe(remoteHead);
    expect(task.acceptedBy).toBe('taskmaster-a1');
    expect(task.mergedAt).toBe(result.mergedAt);
    expect(task.reviewingBy).toBeUndefined();
    expect(task.legacyAccepted).toBeUndefined();
    expect(state.tasks['FND-997'].status).toBe('ready');
    expect(stateErrors(fixture.work, state)).toEqual([]);
    // Idempotent once accepted: no more PR calls or merges.
    const callsBefore = fixture.ghCalls.length;
    const again = await quietAsync(() =>
      landCard({ cardId: 'FND-998', agent: 'taskmaster-a1', note: 'repeat', root: fixture.work, canonicalRoot: fixture.canonical, ghRunner: fixture.ghRunner, ghPath: 'gh' }),
    );
    expect(again.alreadyAccepted).toBe(true);
    expect(fixture.ghCalls.length).toBe(callsBefore);
    expect(fixture.mergeCalls).toBe(1);
  });

  test('card:land --dry-run validates guards without merging, fast-forwarding or accepting', async () => {
    const fixture = makeFixture();
    const result = await quietAsync(() =>
      landCard({ cardId: 'FND-998', agent: 'taskmaster-a1', note: 'dry run', dryRun: true, root: fixture.work, canonicalRoot: fixture.canonical, ghRunner: fixture.ghRunner, ghPath: 'gh' }),
    );
    expect(result.dryRun).toBe(true);
    expect(result.merged).toBe(false);
    expect(result.checks).toEqual(['PR check=SUCCESS', 'E2E smoke=SUCCESS']);
    expect(fixture.mergeCalls).toBe(0);
    expect(git(fixture.canonical, ['rev-parse', 'HEAD'])).toBe(fixture.initialHead);
    expect(readState(fixture.work).tasks['FND-998'].status).toBe('in_review');
  });

  test('card:land guards reject non-taskmaster, wrong status, PR mismatch/base/head, conflicts, changes requested, missing checks, closed PR and out-of-scope files', async () => {
    const fixture = makeFixture();
    const land = () =>
      landCard({ cardId: 'FND-998', agent: 'taskmaster-a1', note: 'reviewed', root: fixture.work, canonicalRoot: fixture.canonical, ghRunner: fixture.ghRunner, ghPath: 'gh' });
    const state = readState(fixture.work);
    const originalTask = state.tasks['FND-998'];

    expect(() =>
      quiet(() =>
        loadState(makeCtx(fixture.work)),
      ),
    ).not.toThrow();
    await expect(
      quietAsync(() =>
        landCard({ cardId: 'FND-998', agent: 'agent-a1', note: 'reviewed', root: fixture.work, canonicalRoot: fixture.canonical, ghRunner: fixture.ghRunner, ghPath: 'gh' }),
      ),
    ).rejects.toThrow(/taskmaster/i);
    await expect(quietAsync(() => landCard({ cardId: 'FND-999', agent: 'taskmaster-a1', note: 'reviewed', root: fixture.work, canonicalRoot: fixture.canonical, ghRunner: fixture.ghRunner, ghPath: 'gh' }))).rejects.toThrow(/Unknown task|no entry/);

    // Wrong status: ready cards cannot be landed.
    state.tasks['FND-998'] = { ...originalTask, status: 'ready', prUrl: undefined, submittedAt: undefined, submittedBy: undefined, headSha: undefined, headBranch: undefined };
    writeState(fixture.work, state);
    await expect(land()).rejects.toThrow(/not in_review/);
    writeState(fixture.work, { ...state, tasks: { ...state.tasks, 'FND-998': originalTask } });

    const guards: Array<{ patch: Partial<RepoFixture['overrides']>; error: RegExp }> = [
      { patch: { url: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/999' }, error: /PR mismatch/ },
      { patch: { baseRefName: 'develop' }, error: /expected main/ },
      { patch: { headRefOid: 'fffffffffffff' }, error: /does not match submitted head/ },
      { patch: { headRefName: 'card/FND-998-agent-b2' }, error: /head branch/ },
      { patch: { mergeable: 'CONFLICTING' }, error: /not mergeable/ },
      { patch: { reviewDecision: 'CHANGES_REQUESTED' }, error: /CHANGES_REQUESTED/ },
      { patch: { rollup: [{ name: 'PR check', status: 'COMPLETED', conclusion: 'SUCCESS' }] }, error: /Required checks.*E2E smoke/ },
      { patch: { rollup: [{ name: 'PR check', status: 'COMPLETED', conclusion: 'FAILURE' }, { name: 'E2E smoke', status: 'COMPLETED', conclusion: 'SUCCESS' }] }, error: /PR check/ },
      { patch: { state: 'CLOSED' }, error: /not open or merged/ },
    ];
    for (const guard of guards) {
      fixture.overrides = { baseRefName: 'main', mergeable: 'MERGEABLE', reviewDecision: 'APPROVED', doMerge: true, ...guard.patch };
      await expect(land()).rejects.toThrow(guard.error);
      expect(fixture.mergeCalls).toBe(0);
      expect(readState(fixture.work).tasks['FND-998'].status).toBe('in_review');
    }
    fixture.overrides = { baseRefName: 'main', mergeable: 'MERGEABLE', reviewDecision: 'APPROVED', doMerge: true };

    // Out-of-scope change: the diff touches a file outside the card write_paths.
    const scopeFixture = makeFixture({ files: { 'src/card.ts': 'export const value = 2;\n', 'src/outOfScope.ts': 'export const bad = 1;\n' } });
    await expect(
      quietAsync(() =>
        landCard({ cardId: 'FND-998', agent: 'taskmaster-a1', note: 'reviewed', root: scopeFixture.work, canonicalRoot: scopeFixture.canonical, ghRunner: scopeFixture.ghRunner, ghPath: 'gh' }),
      ),
    ).rejects.toThrow(/Out-of-scope.*src\/outOfScope\.ts/);
    expect(scopeFixture.mergeCalls).toBe(0);
    expect(readState(scopeFixture.work).tasks['FND-998'].status).toBe('in_review');

    // Dirty canonical checkout blocks before the merge.
    const dirtyFixture = makeFixture({ canonicalDirty: true });
    await expect(
      quietAsync(() =>
        landCard({ cardId: 'FND-998', agent: 'taskmaster-a1', note: 'reviewed', root: dirtyFixture.work, canonicalRoot: dirtyFixture.canonical, ghRunner: dirtyFixture.ghRunner, ghPath: 'gh' }),
      ),
    ).rejects.toThrow(/Canonical checkout.*uncommitted changes/);
    expect(dirtyFixture.mergeCalls).toBe(0);
    expect(readState(dirtyFixture.work).tasks['FND-998'].status).toBe('in_review');
  });

  test('card:land resumes after a board accept failure once the PR is already merged and fast-forwarded', async () => {
    const fixture = makeFixture();
    const stateRoot = fixture.work;
    let acceptCalls = 0;
    const boardCli = (argv: string[]): RunnerResult => {
      acceptCalls += 1;
      if (acceptCalls === 1) return { status: 1, stdout: '', stderr: 'Error: broker unavailable\n' };
      const code = run(stateRoot, argv, { agent: 'taskmaster-a1' });
      return { status: code, stdout: '', stderr: '' };
    };
    const options = { cardId: 'FND-998', agent: 'taskmaster-a1', note: 'reviewed', root: fixture.work, canonicalRoot: fixture.canonical, ghRunner: fixture.ghRunner, ghPath: 'gh', boardCli };
    await expect(quietAsync(() => landCard(options))).rejects.toThrow(/board accept failed.*Re-run card:land FND-998/i);
    expect(fixture.mergeCalls).toBe(1);
    const mergeCommit = git(fixture.remote, ['rev-parse', 'main']);
    expect(git(fixture.canonical, ['rev-parse', 'HEAD'])).toBe(mergeCommit);
    expect(readState(fixture.work).tasks['FND-998'].status).toBe('in_review');

    const resumed = await quietAsync(() => landCard(options));
    expect(resumed.resumed).toBe(true);
    expect(resumed.merged).toBe(false);
    expect(resumed.mergeCommit).toBe(mergeCommit);
    expect(acceptCalls).toBe(2);
    expect(fixture.mergeCalls).toBe(1);
    const state = readState(fixture.work);
    expect(state.tasks['FND-998'].status).toBe('accepted');
    expect(state.tasks['FND-998'].mergeCommit).toBe(mergeCommit);
    expect(state.tasks['FND-997'].status).toBe('ready');
    expect(stateErrors(fixture.work, state)).toEqual([]);
  });

  test('card:changes closes the PR with the note, clears review markers, bumps reviewRound and archival fields', async () => {
    const fixture = makeFixture();
    const state = readState(fixture.work);
    state.tasks['FND-998'] = {
      ...state.tasks['FND-998'],
      reviewRound: 1,
      reviewingBy: 'taskmaster-a1',
      reviewStartedAt: new Date(T0).toISOString(),
    };
    writeState(fixture.work, state);
    const result = await quietAsync(() =>
      requestCardChanges({ cardId: 'FND-998', agent: 'taskmaster-a1', note: 'Please add a regression test', root: fixture.work, canonicalRoot: fixture.canonical, ghRunner: fixture.ghRunner, ghPath: 'gh' }),
    );
    expect(result).toEqual({ cardId: 'FND-998', prUrl: fixture.prUrl, closed: true });
    const closeCall = fixture.ghCalls.find((call) => call[0] === 'pr' && call[1] === 'close')!;
    expect(closeCall).toContain(fixture.prUrl);
    expect(closeCall).toContain('--comment');
    expect(closeCall[closeCall.indexOf('--comment') + 1]).toBe('Please add a regression test');
    const after = readState(fixture.work);
    const task = after.tasks['FND-998'];
    expect(task.status).toBe('ready');
    expect(task.reviewRound).toBe(2);
    expect(task.prUrl).toBeUndefined();
    expect(task.submittedAt).toBeUndefined();
    expect(task.submittedBy).toBeUndefined();
    expect(task.headSha).toBeUndefined();
    expect(task.headBranch).toBeUndefined();
    expect(task.reviewingBy).toBeUndefined();
    expect(task.reviewStartedAt).toBeUndefined();
    expect(task.claim).toBeNull();
    expect(task.history.at(-1)).toMatchObject({ event: 'changes_requested', agent: 'taskmaster-a1', note: 'Please add a regression test' });
    expect(stateErrors(fixture.work, after)).toEqual([]);
  });
});

describe('FND-050 live board page data v4 contract and open-PR polling removal', () => {
  test('queue is state-driven FIFO with reviewer states, merge metadata, legacyAccepted, needsRefinement and handoffs', () => {
    const cards = {
      'FND-090': richCard('FND-090', 'src/a.ts'),
      'FND-091': richCard('FND-091', 'src/b.ts'),
      'FND-092': richCard('FND-092', 'src/c.ts'),
      'FND-093': thinCard('FND-093', 'src/d.ts'),
      'FND-094': richCard('FND-094', 'src/e.ts'),
      'FND-095': richCard('FND-095', 'src/f.ts'),
      'FND-096': richCard('FND-096', 'src/g.ts'),
      'FND-097': richCard('FND-097', 'src/h.ts'),
      'FND-098': richCard('FND-098', 'src/i.ts'),
    };
    const dir = miniBoard(cards);
    const now = Date.now();
    const at = (msAgo: number) => new Date(now - msAgo).toISOString();
    const pr = (n: number) => `https://github.com/CrimsonOnGit/Tycoon3D/pull/${n}`;
    const tasks: Record<string, TaskState> = {
      'FND-090': {
        status: 'in_review',
        claim: null,
        prUrl: pr(90),
        submittedAt: at(30_000),
        submittedBy: 'agent-a1',
        headSha: 'aaaaaaa',
        headBranch: 'card/FND-090-agent-a1',
        reviewRound: 0,
        history: [{ at: at(30_000), event: 'submitted', agent: 'agent-a1', note: 'done' }],
      } as TaskState,
      'FND-091': {
        status: 'in_review',
        claim: null,
        prUrl: pr(91),
        submittedAt: at(60_000),
        submittedBy: 'agent-b1',
        headSha: 'bbbbbbb',
        headBranch: 'card/FND-091-agent-b1',
        reviewRound: 2,
        reviewingBy: 'taskmaster-a1',
        reviewStartedAt: at(60_000),
        history: [{ at: at(60_000), event: 'submitted', agent: 'agent-b1', note: 'done' }],
      } as TaskState,
      'FND-092': {
        status: 'in_review',
        claim: null,
        prUrl: pr(92),
        submittedAt: at(20_000),
        submittedBy: 'agent-a2',
        headSha: 'ccccccc',
        headBranch: 'card/FND-092-agent-a2',
        reviewRound: 0,
        reviewingBy: 'taskmaster-a2',
        reviewStartedAt: at(REVIEW_MARKER_MS + 60_000),
        history: [{ at: at(20_000), event: 'submitted', agent: 'agent-a2', note: 'done' }],
      } as TaskState,
      'FND-093': { status: 'blocked', claim: null, history: [] } as TaskState,
      'FND-094': {
        status: 'accepted',
        claim: null,
        acceptedAt: at(120_000),
        acceptedBy: 'taskmaster-a1',
        legacyAccepted: true,
        history: [{ at: at(120_000), event: 'accepted', agent: 'taskmaster-a1', note: 'old' }],
      } as TaskState,
      'FND-095': {
        status: 'accepted',
        claim: null,
        prUrl: pr(95),
        submittedAt: at(200_000),
        submittedBy: 'agent-a1',
        headSha: 'ddddddd',
        headBranch: 'card/FND-095-agent-a1',
        reviewRound: 0,
        acceptedAt: at(90_000),
        acceptedBy: 'taskmaster-a1',
        mergedAt: at(90_000),
        mergeCommit: 'feedface',
        history: [{ at: at(90_000), event: 'accepted', agent: 'taskmaster-a1', note: 'landed' }],
      } as TaskState,
      'FND-096': {
        status: 'in_review',
        claim: null,
        prUrl: pr(96),
        submittedAt: at(10_000),
        submittedBy: 'agent-b2',
        headSha: 'eeeeeee',
        headBranch: 'card/FND-096-agent-b2',
        reviewRound: 0,
        reviewingBy: 'taskmaster-b1',
        reviewStartedAt: at(60_000),
        history: [{ at: at(10_000), event: 'submitted', agent: 'agent-b2', note: 'done' }],
      } as TaskState,
      'FND-097': {
        status: 'blocked',
        claim: null,
        proposal: { by: 'agent-a1', at: at(50_000), why: 'Proposed work must stay out of ordinary Blocked columns and counts.' },
        history: [],
      } as TaskState,
      'FND-098': {
        status: 'blocked',
        claim: null,
        decline: { by: 'taskmaster-a1', at: at(40_000), note: 'Declined work also stays out of Blocked.' },
        history: [],
      } as TaskState,
    };
    writeState(dir, {
      version: 3,
      updatedAt: at(1000),
      tasks,
      notes: [],
      activeSlots: { 'taskmaster-a1': at(1000) },
      handoffs: {
        'agent-a1': { at: at(15_000), note: 'Picked up FND-090 tests', cardId: 'FND-090' },
        'taskmaster-a1': { at: at(5_000), note: 'Review queue next' },
      },
    });
    // An old open-prs.json must be ignored by the state-driven page.
    writeFileSync(path.join(dir, '.agents', 'board', 'open-prs.json'), JSON.stringify({ version: 1, repo: 'CrimsonOnGit/Tycoon3D', updatedAt: at(1000), prs: [] }));
    const data = buildBoardPageData(dir);
    expect((data as unknown as Record<string, unknown>).openPrs).toBeUndefined();
    expect(data.taskmasterQueue.map((item) => item.id)).toEqual(['FND-091', 'FND-090', 'FND-092', 'FND-096']);
    const qBy = new Map(data.taskmasterQueue.map((item) => [item.id, item]));
    expect(Object.keys(qBy.get('FND-090') as unknown as Record<string, unknown>)).not.toContain('kind');
    expect(qBy.get('FND-090')?.submittedBy).toBe('agent-a1');
    expect(qBy.get('FND-090')?.headSha).toBe('aaaaaaa');
    expect(qBy.get('FND-090')?.reviewState).toBe('none');
    expect(qBy.get('FND-091')?.reviewState).toBe('fresh');
    expect(qBy.get('FND-091')?.reviewingBy).toBe('taskmaster-a1');
    expect(qBy.get('FND-091')?.reviewRound).toBe(2);
    expect(qBy.get('FND-092')?.reviewState).toBe('stale');
    expect(qBy.get('FND-096')?.reviewState).toBe('closed');
    expect(qBy.get('FND-096')?.reviewStartedAt).toBeTruthy();
    const cardBy = new Map(data.cards.map((card) => [card.id, card]));
    expect(cardBy.get('FND-091')?.reviewingBy).toBe('taskmaster-a1');
    expect(cardBy.get('FND-091')?.reviewingByLabel).toContain('Account A');
    expect(cardBy.get('FND-091')?.reviewStartedAt).toBeTruthy();
    expect(cardBy.get('FND-090')?.submittedAt).toBeTruthy();
    expect(cardBy.get('FND-090')?.headBranch).toBe('card/FND-090-agent-a1');
    expect(cardBy.get('FND-095')).toMatchObject({ acceptedBy: 'taskmaster-a1', mergeCommit: 'feedface', legacyAccepted: false });
    expect(cardBy.get('FND-095')?.mergedAt).toBeTruthy();
    expect(cardBy.get('FND-094')?.legacyAccepted).toBe(true);
    expect(cardBy.get('FND-094')?.mergeCommit).toBeNull();
    expect(cardBy.get('FND-094')?.mergedAt).toBeNull();
    expect(cardBy.get('FND-093')?.status).toBe('blocked');
    expect(cardBy.get('FND-093')?.needsRefinement).toBe(true);
    expect(data.needsRefinement).toEqual(['FND-093']);
    expect(data.counts.blocked).toBe(0);
    expect(data.counts.inReview).toBe(4);
    expect(cardBy.get('FND-097')?.proposed).toBe(true);
    expect(cardBy.get('FND-098')?.declined).toBeTruthy();
    expect(data.handoffs.map((handoff) => handoff.agent).sort()).toEqual(['agent-a1', 'taskmaster-a1']);
    expect(data.handoffs.find((handoff) => handoff.agent === 'agent-a1')).toMatchObject({ note: 'Picked up FND-090 tests', cardId: 'FND-090', cardTitle: 'Card FND-090' });
    const a1 = data.accounts[0].slots.find((slot) => slot.id === 'agent-a1')!;
    expect(a1.handoff).toMatchObject({ note: 'Picked up FND-090 tests', cardId: 'FND-090' });
    expect(data.events.some((event) => event.kind === 'handoff' && event.agent === 'agent-a1' && event.text.includes('Picked up FND-090 tests'))).toBe(true);
  });

  test('broker accepts v4 commands, rejects allhands and never polls open PRs', async () => {
    expect(() => validateCommandRequest({ argv: ['review', 'FND-090', '--agent', 'taskmaster-a1'] })).not.toThrow();
    expect(() => validateCommandRequest({ argv: ['handoff', '--agent', 'agent-a1', '--note', 'x'] })).not.toThrow();
    expect(() => validateCommandRequest({ argv: ['changes', 'FND-090', '--agent', 'taskmaster-a1', '--note', 'x'] })).not.toThrow();
    expect(() => validateCommandRequest({ argv: ['allhands', 'status'] })).toThrow(/not allowed/);
    const dir = miniBoard({ 'FND-090': richCard('FND-090', 'src/a.ts') }, { version: 3, updatedAt: new Date(T0).toISOString(), tasks: { 'FND-090': { status: 'ready', claim: null, history: [] } }, notes: [] });
    const calls: string[][] = [];
    const ghRunner: CommandRunner = (_command, args) => {
      calls.push(args);
      return { status: 0, stdout: '[]', stderr: '' };
    };
    const broker = startBoardBroker({
      root: dir,
      port: 0,
      pagePort: 0,
      hostname: '127.0.0.1',
      githubSync: false,
      cpuSampleIntervalMs: 0,
      writeClientFile: false,
      snapshot: false,
      syncRunner: ghRunner,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 1400));
      expect(calls.filter((args) => args[0] === 'pr' && args[1] === 'list')).toEqual([]);
    } finally {
      broker.stop();
    }
    const source = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'packages', 'board', 'board-server.ts'), 'utf8');
    expect(source).not.toContain('refreshOpenPrs');
    expect(source).not.toContain('openPrsSync');
    expect(source).not.toContain('scheduleOpenPrs');
    expect(source).not.toContain('openPrsIntervalMs');
  });
});
