import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_HANDS_NOTE_MAX,
  CLAIM_LEASE_MS,
  LIVE_NOTE_MAX,
  WORKER_LANES,
  loadCards,
  loadState,
  makeCtx,
  releaseStale,
  run,
  validate,
  withCapturedOutput,
  workerAllowedFor,
} from '../../scripts/board';
import {
  BOARD_PAGE_HTML,
  agentLabel,
  buildBoardPageData,
  extractCardSummary,
  openInBrowser,
  parseBoardPageArgs,
  runBoardPageCli,
  startBoardPageServer,
} from '../../scripts/board-page';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const temps: string[] = [];

function tempBoard(extraCards: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-board-'));
  temps.push(dir);
  const backlog = path.join(dir, 'docs', 'backlog');
  cpSync(path.join(ROOT, 'docs', 'backlog'), backlog, { recursive: true });
  for (const [id, card] of Object.entries(extraCards)) writeFileSync(path.join(backlog, `${id}.md`), card, 'utf8');
  return dir;
}

function miniBoard(cards: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-board-mini-'));
  temps.push(dir);
  const backlog = path.join(dir, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  for (const [id, card] of Object.entries(cards)) writeFileSync(path.join(backlog, `${id}.md`), card, 'utf8');
  return dir;
}

function cardText(id: string, lane: string, writePath: string): string {
  return [
    '---', `id: ${id}`, `title: Test card ${id}`, 'stage: 1', `lane: ${lane}`, 'size: S', 'planned: false', 'deps: []',
    'write_paths:', `  - ${writePath}`, 'acceptance:', '  - test only', '---', '',
  ].join('\n');
}

function testCards(): Record<string, string> {
  return {
    'FND-090': [
      '---', 'id: FND-090', 'title: Test gate card for board tests', 'stage: 0', 'lane: foundation', 'size: S', 'planned: false', 'deps: []',
      'write_paths:', '  - src/sim/testGate.ts', 'acceptance:', '  - test only', '---', '',
    ].join('\n'),
    'FND-091': [
      '---', 'id: FND-091', 'title: Test dependent on FND-090', 'stage: 0', 'lane: foundation', 'size: S', 'planned: false', 'deps: [FND-090]',
      'write_paths:', '  - tests/sim/testDep.test.ts', 'acceptance:', '  - test only', '---', '',
    ].join('\n'),
    'FND-092': [
      '---', 'id: FND-092', 'title: Test second foundation card', 'stage: 0', 'lane: foundation', 'size: S', 'planned: false', 'deps: []',
      'write_paths:', '  - src/sim/testSecond.ts', 'acceptance:', '  - test only', '---', '',
    ].join('\n'),
    'FND-093': [
      '---', 'id: FND-093', 'title: Test third foundation card', 'stage: 0', 'lane: foundation', 'size: S', 'planned: false', 'deps: []',
      'write_paths:', '  - src/sim/testThird.ts', 'acceptance:', '  - test only', '---', '',
    ].join('\n'),
    'QA-090': [
      '---', 'id: QA-090', 'title: Test qa card', 'stage: 0', 'lane: qa', 'size: S', 'planned: false', 'deps: []',
      'write_paths:', '  - tests/qa/testQa.test.ts', 'acceptance:', '  - test only', '---', '',
    ].join('\n'),
    'AUD-090': [
      '---', 'id: AUD-090', 'title: Test hot-file audio card', 'stage: 1', 'lane: audio', 'size: S', 'planned: false', 'deps: []',
      'write_paths:', '  - src/audio/music.ts', 'acceptance:', '  - test only', 'integration: true', '---', '',
    ].join('\n'),
    'UI-090': [
      '---', 'id: UI-090', 'title: Test overlapping card', 'stage: 0', 'lane: ui', 'size: S', 'planned: false', 'deps: []',
      'write_paths:', '  - src/sim/testOverlap.ts', 'acceptance:', '  - test only', 'integration: true', '---', '',
    ].join('\n'),
    'UI-091': [
      '---', 'id: UI-091', 'title: Test overlapping card two', 'stage: 0', 'lane: ui', 'size: S', 'planned: false', 'deps: []',
      'write_paths:', '  - src/sim/testOverlap.ts', 'acceptance:', '  - test only', 'integration: true', '---', '',
    ].join('\n'),
  };
}

interface StateView {
  version: number;
  tasks: Record<string, { status: string; claim: { agent: string; at: string } | null; history: Array<{ event: string; agent: string; note?: string }>; acceptedBy?: string }>;
  notes: Array<{ agent: string; note: string }>;
  live?: Record<string, { note: string; since: string }>;
  allHands?: { active: boolean; since: string; by: string; note?: string };
}

function readState(dir: string): StateView {
  return JSON.parse(readFileSync(path.join(dir, '.agents', 'board', 'state.json'), 'utf8'));
}

function quiet<T>(fn: () => T): T {
  const original = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = original;
  }
}

function capture(fn: () => void): string {
  return withCapturedOutput({}, fn);
}

function captureConsole(fn: () => void): string {
  const original = console.log;
  const lines: string[] = [];
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  try {
    fn();
  } finally {
    console.log = original;
  }
  return lines.join('\n');
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('board v2 flow', () => {
  test('worker claims, submits with evidence, self-accepts, frees itself and can claim again', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-systems']))).toBe(0);

    let state = readState(dir);
    expect(state.version).toBe(2);
    expect(state.tasks['FND-090'].status).toBe('claimed');
    expect(state.tasks['FND-090'].claim?.agent).toBe('worker-systems');

    // One worker, one claimed task: already holding FND-090 blocks another claim.
    expect(() => quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-systems']))).toThrow(/already holds FND-090/);

    // Submit without evidence is refused.
    expect(() => quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-systems']))).toThrow(/evidence/);

    // Submit accepts immediately, frees the worker and unblocks the dependent.
    expect(quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-systems', '--note', 'bun run check pass; 120 tests']))).toBe(0);
    state = readState(dir);
    expect(state.tasks['FND-090'].status).toBe('accepted');
    expect(state.tasks['FND-090'].claim).toBeNull();
    expect(state.tasks['FND-090'].acceptedBy).toBe('worker-systems');
    expect(state.tasks['FND-091'].status).toBe('ready');

    // The same worker takes the newly unblocked card at once, with no Foreman.
    expect(quiet(() => run(dir, ['claim', 'FND-091', '--agent', 'worker-systems']))).toBe(0);
    expect(readState(dir).tasks['FND-091'].status).toBe('claimed');
  });

  test('real backlog: FND-006 claim + submit unblocks FLT-001 for worker-fleet', () => {
    const dir = tempBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(readState(dir).tasks['FND-006'].status).toBe('ready');
    expect(readState(dir).tasks['FLT-001'].status).toBe('blocked');
    expect(quiet(() => run(dir, ['claim', 'FND-006', '--agent', 'worker-systems']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'FND-006', '--agent', 'worker-systems', '--note', 'fleet types test 4 pass; check pass']))).toBe(0);
    expect(readState(dir).tasks['FLT-001'].status).toBe('ready');
    expect(quiet(() => run(dir, ['claim', 'FLT-001', '--agent', 'worker-fleet']))).toBe(0);
    expect(readState(dir).tasks['FLT-001'].status).toBe('claimed');
  });

  test('strict lanes: workers claim only their own lanes; integration and qa cards follow lane ownership', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    // FND-090 is a foundation card. worker-audio and worker-fleet must not claim it.
    expect(() => quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-audio']))).toThrow(/not in worker-audio's lanes/);
    expect(() => quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-fleet']))).toThrow(/not in worker-fleet's lanes/);
    // worker-systems owns foundation and qa.
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-systems']))).toBe(0);
    expect(() => quiet(() => run(dir, ['claim', 'QA-090', '--agent', 'worker-graphics']))).toThrow(/not in worker-graphics's lanes/);

    // A ready integration card in the ui lane belongs to worker-graphics only.
    expect(() => quiet(() => run(dir, ['claim', 'UI-090', '--agent', 'worker-fleet']))).toThrow(/not in worker-fleet's lanes/);
    expect(quiet(() => run(dir, ['claim', 'UI-090', '--agent', 'worker-graphics']))).toBe(0);
    expect(readState(dir).tasks['UI-090'].status).toBe('claimed');

    // A hot-file audio card belongs to worker-audio only.
    expect(() => quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-fleet']))).toThrow(/not in worker-fleet's lanes/);
  });

  test('all-hands mode lets any worker claim, lists own lanes first, keeps file locks and turns off cleanly', () => {
    const dir = miniBoard({
      'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts'),
      'FND-092': cardText('FND-092', 'foundation', 'src/sim/a.ts'),
      'AUD-090': cardText('AUD-090', 'audio', 'src/audio/a.ts'),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    let status = JSON.parse(captureConsole(() => run(dir, ['status', '--json']))) as {
      allHands: { active: boolean; by: string; note?: string } | null;
      readyByAgent: Record<string, string[]>;
    };
    expect(status.allHands).toBeNull();
    expect(status.readyByAgent['worker-fleet']).toEqual([]);

    // Only the Taskmaster can change all-hands mode, and the note stays short and one line.
    expect(() => quiet(() => run(dir, ['allhands', 'on', '--agent', 'worker-audio', '--note', 'nope']))).toThrow(/Only the Taskmaster/);
    expect(() => quiet(() => run(dir, ['allhands', 'on']))).toThrow(/Missing --agent/);
    expect(() => quiet(() => run(dir, ['allhands', 'on', '--agent', 'advisor', '--note', 'x'.repeat(ALL_HANDS_NOTE_MAX + 1)]))).toThrow(/characters or fewer/);
    expect(() => quiet(() => run(dir, ['allhands', 'on', '--agent', 'advisor', '--note', 'line one\nline two']))).toThrow(/one line/);
    expect(readState(dir).allHands).toBeUndefined();

    expect(quiet(() => run(dir, ['allhands', 'on', '--agent', 'advisor', '--note', 'Final push']))).toBe(0);
    let state = readState(dir);
    expect(state.allHands?.active).toBe(true);
    expect(state.allHands?.by).toBe('advisor');
    expect(state.allHands?.note).toBe('Final push');
    expect(captureConsole(() => run(dir, ['allhands']))).toContain('All-hands mode: ON');
    status = JSON.parse(captureConsole(() => run(dir, ['status', '--json']))) as typeof status;
    expect(status.allHands?.active).toBe(true);
    expect(status.readyByAgent['worker-fleet']).toEqual(['FND-090', 'FND-092', 'AUD-090']);

    // `next` puts the worker's own lanes first, then cards from other lanes marked HELP.
    const audioOut = capture(() => run(dir, ['next', '--agent', 'worker-audio', '--limit', '100']));
    expect(audioOut).toContain('all-hands mode');
    expect(audioOut).toContain('AUD-090');
    expect(audioOut).toContain('FND-090');
    expect(audioOut.indexOf('AUD-090')).toBeLessThan(audioOut.indexOf('FND-090'));
    const fleetOut = capture(() => run(dir, ['next', '--agent', 'worker-fleet', '--limit', '100']));
    expect(fleetOut).toContain('FND-090');
    expect(fleetOut).toContain('HELP other lane');

    // A helper can claim and submit another lane's card.
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-fleet']))).toBe(0);
    state = readState(dir);
    expect(state.tasks['FND-090'].claim?.agent).toBe('worker-fleet');
    // File locks still apply to helpers.
    expect(() => quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-audio']))).toThrow(/overlap/);
    expect(quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-fleet', '--note', 'focused test pass; check pass']))).toBe(0);
    expect(readState(dir).tasks['FND-090'].acceptedBy).toBe('worker-fleet');
    const ctx = makeCtx(dir);
    const cards = loadCards(ctx);
    expect(validate(cards, loadState(ctx, cards)).errors.filter((error) => error.includes('allHands'))).toEqual([]);

    // Off restores strict lanes and clears the state field.
    expect(quiet(() => run(dir, ['allhands', 'off', '--agent', 'advisor']))).toBe(0);
    state = readState(dir);
    expect(state.allHands).toBeUndefined();
    expect(captureConsole(() => run(dir, ['allhands']))).toContain('All-hands mode: OFF');
    expect(() => quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-audio']))).toThrow(/not in worker-audio's lanes/);
    expect(quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-systems']))).toBe(0);

    // Verify rejects malformed all-hands state.
    const bad = loadState(ctx, cards);
    bad.allHands = { active: true, since: 'not a date', by: 'worker-audio', note: 'x'.repeat(ALL_HANDS_NOTE_MAX + 1) };
    const { errors } = validate(cards, bad);
    expect(errors.some((error) => error.includes('allHands.by must be advisor'))).toBe(true);
    expect(errors.some((error) => error.includes('allHands.since has an invalid time'))).toBe(true);
    expect(errors.some((error) => error.includes('allHands.note is longer'))).toBe(true);
  });

  test('`next --agent` shows only ready cards for that worker and hides overlapping claims', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-systems']))).toBe(0);

    // worker-audio sees only its own audio cards, not foundation or ui cards.
    const audioOut = capture(() => run(dir, ['next', '--agent', 'worker-audio', '--limit', '100']));
    expect(audioOut).toContain('AUD-009');
    expect(audioOut).toContain('AUD-090');
    expect(audioOut).not.toContain('FND-090');
    expect(audioOut).not.toContain('FND-092');
    expect(audioOut).not.toContain('UI-090');

    // worker-graphics sees the UI integration cards and not foundation cards.
    const graphicsOut = capture(() => run(dir, ['next', '--agent', 'worker-graphics', '--limit', '100']));
    expect(graphicsOut).toContain('UI-090');
    expect(graphicsOut).not.toContain('FND-090');
  });

  test('stale claim is auto-released after the lease; a note refreshes the lease', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-systems']))).toBe(0);

    const ctx = makeCtx(dir);
    const cards = loadCards(ctx);
    const state = loadState(ctx, cards);
    expect(state.tasks['FND-090'].status).toBe('claimed');

    // Not stale yet.
    expect(releaseStale(ctx, cards, state, { quiet: true })).toBe(false);

    // A note refreshes the lease time.
    const before = state.tasks['FND-090'].claim?.at!;
    expect(quiet(() => run(dir, ['note', 'FND-090', '--agent', 'worker-systems', '--note', 'checkpoint']))).toBe(0);
    const after = readState(dir);
    expect(after.tasks['FND-090'].claim!.at >= before).toBe(true);
    expect(after.tasks['FND-090'].status).toBe('claimed');

    // Move the claim and last note back beyond the lease -> auto-release.
    const leaseAgo = new Date(Date.now() - CLAIM_LEASE_MS - 5000).toISOString();
    const raw = readState(dir) as unknown as { tasks: Record<string, { claim: { at: string } | null; history: Array<{ at: string }> }> };
    raw.tasks['FND-090'].claim!.at = leaseAgo;
    for (const entry of raw.tasks['FND-090'].history) entry.at = leaseAgo;
    writeFileSync(path.join(dir, '.agents', 'board', 'state.json'), `${JSON.stringify(raw, null, 2)}\n`);

    const ctx2 = makeCtx(dir);
    const cards2 = loadCards(ctx2);
    const state2 = loadState(ctx2, cards2);
    expect(state2.tasks['FND-090'].status).toBe('ready');
    expect(state2.tasks['FND-090'].claim).toBeNull();
    expect(state2.tasks['FND-090'].history.some((h) => h.event === 'released' && h.agent === 'board')).toBe(true);
  });

  test('accept needs evidence and works for any agent', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-systems']))).toBe(0);
    expect(() => quiet(() => run(dir, ['accept', 'FND-090', '--agent', 'worker-systems']))).toThrow(/evidence/);
    expect(quiet(() => run(dir, ['accept', 'FND-090', '--agent', 'worker-systems', '--note', 'typecheck pass; focused tests 2 pass']))).toBe(0);
    const state = readState(dir);
    expect(state.tasks['FND-090'].status).toBe('accepted');
    expect(state.tasks['FND-090'].claim).toBeNull();
    expect(state.tasks['FND-091'].status).toBe('ready');
  });

  test('reopen sends the task and its accepted dependents back to ready', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-systems']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-systems', '--note', 'pass']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FND-091', '--agent', 'worker-systems']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'FND-091', '--agent', 'worker-systems', '--note', 'pass']))).toBe(0);
    expect(readState(dir).tasks['FND-091'].status).toBe('accepted');

    expect(() => quiet(() => run(dir, ['reopen', 'FND-090', '--agent', 'advisor']))).toThrow(/reason/);
    expect(quiet(() => run(dir, ['reopen', 'FND-090', '--agent', 'advisor', '--note', 'missing coverage']))).toBe(0);
    const state = readState(dir);
    expect(state.tasks['FND-090'].status).toBe('ready');
    expect(state.tasks['FND-091'].status).toBe('ready');
    expect(state.tasks['FND-091'].history.some((h) => h.event === 'reopened')).toBe(true);
  });

  test('board add validates input, blocks overlaps and creates a ready card', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);

    // Lane/prefix mismatch is rejected.
    expect(() => quiet(() => run(dir, ['add', '--id', 'FND-099', '--title', 'Bad prefix', '--stage', '1', '--lane', 'audio', '--size', 'S', '--write', 'src/audio/x.ts', '--accept', 'Works']))).toThrow(/prefix/);
    // Glob in a non-integration card is rejected.
    expect(() => quiet(() => run(dir, ['add', '--id', 'AUD-900', '--title', 'Glob', '--stage', '1', '--lane', 'audio', '--size', 'S', '--write', 'src/audio/*.ts', '--accept', 'Works']))).toThrow(/glob/);
    // Overlap with an existing non-integration card is rejected.
    expect(() => quiet(() => run(dir, ['add', '--id', 'AUD-900', '--title', 'Overlap', '--stage', '1', '--lane', 'audio', '--size', 'S', '--write', 'src/sim/testGate.ts', '--accept', 'Works']))).toThrow(/overlap/i);
    // Overlap between two integration cards is rejected only when both would
    // be active; the board verify check enforces the non-integration rule.
    // Shared file in a non-integration card is rejected.
    expect(() => quiet(() => run(dir, ['add', '--id', 'AUD-900', '--title', 'Shared', '--stage', '1', '--lane', 'audio', '--size', 'S', '--write', 'src/main.ts', '--accept', 'Works']))).toThrow(/integration/);

    // A valid card is created and becomes ready (deps empty).
    expect(quiet(() => run(dir, ['add', '--id', 'AUD-900', '--title', 'Add audio ambience test', '--stage', '1', '--lane', 'audio', '--size', 'S', '--write', 'src/audio/ambienceTest.ts,tests/audio/AUD-900.test.ts', '--accept', 'Ambience test passes|No Three.js import']))).toBe(0);
    const state = readState(dir);
    expect(state.tasks['AUD-900'].status).toBe('ready');
    const cardText = readFileSync(path.join(dir, 'docs', 'backlog', 'AUD-900.md'), 'utf8');
    expect(cardText).toContain('id: AUD-900');
    expect(cardText).toContain('planned: false');
    expect(quiet(() => run(dir, ['verify', '--json']))).toBe(0);

    // The new card shows up for worker-audio.
    const audioOut = capture(() => run(dir, ['next', '--agent', 'worker-audio', '--limit', '100']));
    expect(audioOut).toContain('AUD-900');
  });

  test('v1 state migrates to v2 and review tasks return to ready without a claim', () => {
    const dir = tempBoard();
    mkdirSync(path.join(dir, '.agents', 'board'), { recursive: true });
    const v1 = {
      version: 1,
      updatedAt: '2026-12-17T04:00:00.000Z',
      tasks: {
        'AUD-001': { status: 'accepted', claim: null, acceptedAt: '2026-12-17T02:00:00.000Z', acceptedBy: 'seed', history: [] },
        'AUD-009': { status: 'review', claim: { agent: 'worker-audio', at: '2026-12-17T04:00:00.000Z' }, history: [] },
        'FND-008': { status: 'blocked', claim: null, history: [] },
      },
      notes: [],
    };
    writeFileSync(path.join(dir, '.agents', 'board', 'state.json'), `${JSON.stringify(v1, null, 2)}\n`);
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    const state = readState(dir);
    expect(state.version).toBe(2);
    expect(state.tasks['AUD-009'].status).toBe('ready');
    expect(state.tasks['AUD-009'].claim).toBeNull();
    expect(state.tasks['FND-008'].status).toBe('ready');
  });

  test('claim rejects overlapping active write paths and cards outside the worker lanes', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-090', '--agent', 'worker-graphics']))).toBe(0);
    // Same worker already holds UI-090. Another worker cannot claim a ui card at all.
    expect(() => quiet(() => run(dir, ['claim', 'UI-091', '--agent', 'worker-graphics']))).toThrow(/already holds UI-090/);
    expect(() => quiet(() => run(dir, ['claim', 'UI-091', '--agent', 'worker-systems']))).toThrow(/not in worker-systems's lanes/);
    // A parked claim still locks its write paths.
    expect(quiet(() => run(dir, ['park', 'UI-090', '--agent', 'worker-graphics', '--note', 'complete; waiting on check']))).toBe(0);
    expect(() => quiet(() => run(dir, ['claim', 'UI-091', '--agent', 'worker-graphics']))).toThrow(/overlap/);
  });

  test('integration cards for hot files or non-integration overlaps do not warn; unrelated integration cards warn', () => {
    const dir = tempBoard({
      'AUD-090': [
        '---', 'id: AUD-090', 'title: Test integration hot-file card', 'stage: 1', 'lane: audio', 'size: S', 'planned: false', 'deps: []',
        'write_paths:', '  - src/audio/music.ts', 'acceptance:', '  - test only', 'integration: true', '---', '',
      ].join('\n'),
      'AUD-091': [
        '---', 'id: AUD-091', 'title: Test integration card with unrelated path', 'stage: 1', 'lane: audio', 'size: S', 'planned: false', 'deps: []',
        'write_paths:', '  - src/audio/onlyTest.ts', 'acceptance:', '  - test only', 'integration: true', '---', '',
      ].join('\n'),
    });
    const ctx = makeCtx(dir);
    const cards = loadCards(ctx);
    const state = loadState(ctx, cards);
    const { errors, warnings } = validate(cards, state);
    expect(errors).toEqual([]);
    expect(warnings).toEqual(['AUD-091: integration task does not list a shared file or area']);
  });

  test('strict lanes: a worker with no ready lane card sees no cards and cannot claim another lane', () => {
    const dir = miniBoard({
      'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts'),
      'FND-092': cardText('FND-092', 'foundation', 'src/sim/b.ts'),
      'AUD-090': cardText('AUD-090', 'audio', 'src/audio/a.ts'),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);

    // worker-fleet has no card in vehicles/fleet/economy: next shows nothing and offers no other lane.
    const out = capture(() => run(dir, ['next', '--agent', 'worker-fleet', '--limit', '100']));
    expect(out).toContain("No ready card in worker-fleet's lanes");
    expect(out).not.toContain('FND-090');
    expect(out).not.toContain('AUD-090');
    expect(() => quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-fleet']))).toThrow(/not in worker-fleet's lanes/);

    // worker-audio sees only its own ready card and cannot take a foundation card.
    const audioOut = capture(() => run(dir, ['next', '--agent', 'worker-audio', '--limit', '100']));
    expect(audioOut).toContain('AUD-090');
    expect(audioOut).not.toContain('FND-092');
    expect(audioOut).not.toContain('fallback');
    expect(() => quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-audio']))).toThrow(/not in worker-audio's lanes/);

    // Status JSON lists own-lane ready cards only and has no fallback list.
    const statusText = captureConsole(() => run(dir, ['status', '--json']));
    expect(statusText).not.toContain('fallbackByAgent');
    const status = JSON.parse(statusText) as { readyByAgent: Record<string, string[]> };
    expect(status.readyByAgent['worker-fleet']).toEqual([]);
    expect(status.readyByAgent['worker-audio']).toEqual(['AUD-090']);
  });

  test('qa lane belongs to worker-systems; a legacy cross-lane claim can still be submitted by its owner', () => {
    const dir = miniBoard({
      'QA-090': cardText('QA-090', 'qa', 'tests/qa/testQa.test.ts'),
      'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts'),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(capture(() => run(dir, ['next', '--agent', 'worker-systems', '--limit', '100']))).toContain('QA-090');
    expect(quiet(() => run(dir, ['claim', 'QA-090', '--agent', 'worker-systems']))).toBe(0);
    expect(readState(dir).tasks['QA-090'].claim?.agent).toBe('worker-systems');

    // A card claimed under the old cross-lane rule can still be submitted by its claim owner.
    const legacy = miniBoard({ 'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts') });
    expect(quiet(() => run(legacy, ['status']))).toBe(0);
    const raw = readState(legacy) as unknown as {
      tasks: Record<string, { status: string; claim: { agent: string; at: string } | null }>;
    };
    raw.tasks['FND-090'].status = 'claimed';
    raw.tasks['FND-090'].claim = { agent: 'worker-industry', at: new Date().toISOString() };
    writeFileSync(path.join(legacy, '.agents', 'board', 'state.json'), `${JSON.stringify(raw, null, 2)}\n`);
    expect(quiet(() => run(legacy, ['submit', 'FND-090', '--agent', 'worker-industry', '--note', 'legacy claim; check pass']))).toBe(0);
    expect(readState(legacy).tasks['FND-090'].status).toBe('accepted');
  });

  test('parked claim frees the worker for one more card and keeps its write paths locked', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-systems']))).toBe(0);

    // Park needs a reason.
    expect(() => quiet(() => run(dir, ['park', 'FND-090', '--agent', 'worker-systems']))).toThrow(/reason/);
    expect(quiet(() => run(dir, ['park', 'FND-090', '--agent', 'worker-systems', '--note', 'check fails only in another active claim']))).toBe(0);
    let state = readState(dir) as unknown as { tasks: Record<string, { status: string; claim: { agent: string; parked?: boolean } | null }> };
    expect(state.tasks['FND-090'].status).toBe('claimed');
    expect(state.tasks['FND-090'].claim?.parked).toBe(true);

    // The parked claim does not count as the active claim: worker-systems can take one more card.
    expect(quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-systems']))).toBe(0);
    expect(readState(dir).tasks['FND-092'].status).toBe('claimed');
    // A third claim (one active + one parked already held) is refused.
    expect(() => quiet(() => run(dir, ['claim', 'FND-093', '--agent', 'worker-systems']))).toThrow(/already holds FND-092/);
    // The parked claim still blocks overlapping write paths for other workers.
    const overlapDir = miniBoard({
      'FND-090': cardText('FND-090', 'foundation', 'src/sim/x.ts'),
      'UI-090': cardText('UI-090', 'ui', 'src/sim/x.ts'),
    });
    expect(quiet(() => run(overlapDir, ['claim', 'FND-090', '--agent', 'worker-systems']))).toBe(0);
    expect(quiet(() => run(overlapDir, ['park', 'FND-090', '--agent', 'worker-systems', '--note', 'held by other check']))).toBe(0);
    expect(() => quiet(() => run(overlapDir, ['claim', 'UI-090', '--agent', 'worker-graphics']))).toThrow(/overlap/i);

    // Board verify accepts one active plus one parked claim for the same agent.
    expect(quiet(() => run(dir, ['verify', '--json']))).toBe(0);

    // The parked claim can be submitted when check is green.
    expect(quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-systems', '--note', 'bun run check pass; focused tests']))).toBe(0);
    state = readState(dir) as unknown as { tasks: Record<string, { status: string; claim: { agent: string; parked?: boolean } | null }> };
    expect(state.tasks['FND-090'].status).toBe('accepted');
    expect(state.tasks['FND-090'].claim).toBeNull();
  });

  test('live board page data shows summaries, statuses, owners, blockers and ready lanes', () => {
    const withSummary = (id: string, lane: string, extra: string[], deps: string, summary: string) =>
      [
        '---', `id: ${id}`, `title: Test card ${id}`, 'stage: 0', `lane: ${lane}`, 'size: S', 'planned: false', `deps: [${deps}]`,
        'write_paths:', ...extra.map((item) => `  - ${item}`), 'acceptance:', '  - test only', '---', '',
        `# ${id} — Test card ${id}`, '', '## Summary', '', summary, '', '## Scope', '', '- Stage: 0', '',
      ].join('\n');
    const dir = miniBoard({
      'FND-090': withSummary('FND-090', 'foundation', ['src/sim/a.ts'], '', 'A short description for the live page.'),
      'FND-091': withSummary('FND-091', 'foundation', ['src/sim/b.ts'], 'FND-090', 'Waits for the first card.'),
      'AUD-090': cardText('AUD-090', 'audio', 'tests/audio/AUD-090.test.ts'),
      'UI-090': cardText('UI-090', 'ui', 'tests/ui/UI-090.test.ts'),
      'UI-091': cardText('UI-091', 'ui', 'tests/ui/UI-091.test.ts'),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-audio']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-090', '--agent', 'worker-graphics']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'UI-090', '--agent', 'worker-graphics', '--note', 'bun run check pass']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-091', '--agent', 'worker-graphics']))).toBe(0);
    expect(quiet(() => run(dir, ['park', 'UI-091', '--agent', 'worker-graphics', '--note', 'check fails only in another active claim']))).toBe(0);

    const data = buildBoardPageData(dir);
    expect(data.counts).toEqual({ total: 5, planned: 0, added: 5, accepted: 1, claimed: 1, parked: 1, ready: 1, blocked: 1 });
    const readyCard = data.cards.find((card) => card.id === 'FND-090')!;
    expect(readyCard.summary).toBe('A short description for the live page.');
    expect(readyCard.statusLabel).toBe('Ready');
    expect(readyCard.blockingDeps).toEqual([]);
    const blockedCard = data.cards.find((card) => card.id === 'FND-091')!;
    expect(blockedCard.statusLabel).toBe('Blocked');
    expect(blockedCard.blockingDeps).toEqual(['FND-090']);
    const claimedCard = data.cards.find((card) => card.id === 'AUD-090')!;
    expect(claimedCard.statusLabel).toBe('Claimed');
    expect(claimedCard.claimAgent).toBe('worker-audio');
    expect(claimedCard.claimAgentLabel).toBe('Agent 3 Sound');
    const parkedCard = data.cards.find((card) => card.id === 'UI-091')!;
    expect(parkedCard.statusLabel).toBe('Parked');
    expect(parkedCard.parked).toBe(true);
    const doneCard = data.cards.find((card) => card.id === 'UI-090')!;
    expect(doneCard.statusLabel).toBe('Done');
    expect(doneCard.acceptedByLabel).toBe('Agent 5 Graphics');
    expect(data.readyByAgent.find((item) => item.label === 'Agent 2 Systems')!.ids).toContain('FND-090');
    expect(data.readyByAgent.find((item) => item.label === 'Agent 3 Sound')!.ids).not.toContain('AUD-090');
    expect(data.readyByAgent.find((item) => item.label === 'Agent 5 Graphics')!.ids).not.toContain('UI-091');
  });

  test('live board page snapshot never writes state when state is missing or corrupt, and releases an expired claim in memory', () => {
    const missing = miniBoard({ 'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts') });
    const missingState = path.join(missing, '.agents', 'board', 'state.json');
    expect(existsSync(missingState)).toBe(false);
    const missingData = buildBoardPageData(missing);
    expect(existsSync(missingState)).toBe(false);
    expect(missingData.counts.total).toBe(1);
    expect(missingData.cards[0].statusLabel).toBe('Ready');

    const corrupt = miniBoard({ 'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts') });
    mkdirSync(path.join(corrupt, '.agents', 'board'), { recursive: true });
    const corruptState = path.join(corrupt, '.agents', 'board', 'state.json');
    writeFileSync(corruptState, '{not json', 'utf8');
    const corruptData = buildBoardPageData(corrupt);
    expect(readFileSync(corruptState, 'utf8')).toBe('{not json');
    expect(corruptData.counts.total).toBe(1);

    const dir = miniBoard({ 'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts') });
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-systems']))).toBe(0);
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const raw = JSON.parse(readFileSync(statePath, 'utf8')) as {
      tasks: Record<string, { claim: { at: string } | null; history: Array<{ at: string }> }>;
    };
    const leaseAgo = new Date(Date.now() - CLAIM_LEASE_MS - 5000).toISOString();
    raw.tasks['FND-090'].claim!.at = leaseAgo;
    for (const entry of raw.tasks['FND-090'].history) entry.at = leaseAgo;
    const rawText = `${JSON.stringify(raw, null, 2)}\n`;
    writeFileSync(statePath, rawText);
    const expired = buildBoardPageData(dir);
    expect(expired.cards[0].statusLabel).toBe('Ready');
    expect(expired.counts.claimed).toBe(0);
    expect(expired.counts.ready).toBe(1);
    expect(readFileSync(statePath, 'utf8')).toBe(rawText);
  });

  test('card summary extraction reads the Summary section, strips inline markdown and falls back to the title', () => {
    expect(extractCardSummary('# X\n\n## Summary\n\nShort text.\n\n## Scope\n\nMore.', 'Fallback')).toBe('Short text.');
    expect(extractCardSummary('# X\n\n## Summary\n\nFirst line\nsecond line.\n\n## Scope', 'Fallback')).toBe('First line second line.');
    expect(extractCardSummary('# X\n\n## Summary\n\nUse `AUD-014` and **bold** text.', 'Fallback')).toBe('Use AUD-014 and bold text.');
    expect(extractCardSummary('# X\n\n## Scope\n\nNo summary.', 'Fallback')).toBe('Fallback');
  });

  test('serve rejects a missing or invalid port without starting a server', () => {
    const dir = miniBoard({ 'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts') });
    expect(() => quiet(() => run(dir, ['serve', '--port']))).toThrow(/Invalid --port/);
    expect(() => quiet(() => run(dir, ['serve', '--port', 'abc']))).toThrow(/Invalid --port/);
    expect(() => quiet(() => run(dir, ['serve', '--port', '70000']))).toThrow(/Invalid --port/);
  });

  test('live board page server serves the page and JSON snapshot, and stops cleanly', async () => {
    const dir = miniBoard({ 'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts') });
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(BOARD_PAGE_HTML).toContain('Tycoon 3D - Live board');
    expect(BOARD_PAGE_HTML).toContain('/api/board');
    expect(BOARD_PAGE_HTML).toContain('In progress');
    expect(BOARD_PAGE_HTML).toContain('Completed');
    expect(BOARD_PAGE_HTML).toContain('Not started');
    expect(BOARD_PAGE_HTML).toContain('setInterval(load, 5000)');
    expect(BOARD_PAGE_HTML).toContain('Updates automatically every 5 seconds.');
    expect(BOARD_PAGE_HTML).toContain('Aktualisiert sich automatisch alle 5 Sekunden.');
    expect(BOARD_PAGE_HTML).not.toContain('Refresh now');
    expect(BOARD_PAGE_HTML).not.toContain('>Lane<');
    expect(BOARD_PAGE_HTML).not.toContain('>Stage<');
    expect(BOARD_PAGE_HTML).toContain('normText(summary) !== normText(card.title || \'\')');
    expect(BOARD_PAGE_HTML).toContain("card.parked");
    const inlineScript = BOARD_PAGE_HTML.match(/<script>([\s\S]*?)<\/script>/);
    expect(inlineScript).not.toBeNull();
    expect(() => new Function(inlineScript![1])).not.toThrow();
    const server = startBoardPageServer({ port: 0, getData: () => buildBoardPageData(dir) });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const htmlRes = await fetch(`${base}/`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('content-type')).toContain('text/html');
      const html = await htmlRes.text();
      expect(html).toContain('Tycoon 3D - Live board');
      const apiRes = await fetch(`${base}/api/board`);
      expect(apiRes.status).toBe(200);
      expect(apiRes.headers.get('cache-control')).toBe('no-store');
      const data = (await apiRes.json()) as { counts: { total: number; ready: number }; cards: Array<{ id: string; statusLabel: string }> };
      expect(data.counts.total).toBe(1);
      expect(data.counts.ready).toBe(1);
      expect(data.cards[0].id).toBe('FND-090');
      expect(data.cards[0].statusLabel).toBe('Ready');
      const missing = await fetch(`${base}/nope`);
      expect(missing.status).toBe(404);
      const post = await fetch(`${base}/api/board`, { method: 'POST' });
      expect(post.status).toBe(405);
      expect(post.headers.get('allow')).toBe('GET, HEAD');
      const head = await fetch(`${base}/api/board`, { method: 'HEAD' });
      expect(head.status).toBe(200);
    } finally {
      await server.stop(true);
    }
  });

  test('single-file page CLI parses arguments, starts a server and reuses an existing page', async () => {
    expect(parseBoardPageArgs(['--no-open'])).toEqual({ help: false, port: undefined, explicitPort: false, open: false });
    expect(parseBoardPageArgs(['--port', '5190', '--no-open'])).toEqual({ help: false, port: 5190, explicitPort: true, open: false });
    expect(parseBoardPageArgs(['--port=5191'])).toEqual({ help: false, port: 5191, explicitPort: true, open: true });
    expect(() => parseBoardPageArgs(['--port'])).toThrow(/Invalid --port/);
    expect(() => parseBoardPageArgs(['--port', 'abc'])).toThrow(/Invalid --port/);
    expect(() => parseBoardPageArgs(['--bogus'])).toThrow(/Unknown option/);
    expect(await runBoardPageCli(['--help'], { quiet: true })).toBe(0);
    expect(await runBoardPageCli(['--port', 'bad'], { quiet: true })).toBe(1);

    const dir = miniBoard({ 'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts') });
    let server: ReturnType<typeof Bun.serve> | undefined;
    const started = await runBoardPageCli(['--port', '0', '--no-open'], {
      root: dir,
      quiet: true,
      onServer: (value) => { server = value; },
    });
    expect(started).toBe(0);
    expect(server).toBeDefined();
    try {
      const port = server!.port;
      const api = await fetch(`http://127.0.0.1:${port}/api/board`);
      expect(api.status).toBe(200);
      const data = (await api.json()) as { counts: { total: number } };
      expect(data.counts.total).toBe(1);

      // A second launch on the same port reuses the running page instead of starting another server.
      let secondServer: ReturnType<typeof Bun.serve> | undefined;
      const reused = await runBoardPageCli(['--port', String(port), '--no-open'], {
        root: dir,
        quiet: true,
        onServer: (value) => { secondServer = value; },
      });
      expect(reused).toBe(0);
      expect(secondServer).toBeUndefined();

      // Reusing a running page opens it in the browser when --no-open is not set.
      const openedOnReuse: string[] = [];
      const reusedWithOpen = await runBoardPageCli(['--port', String(port)], {
        root: dir,
        quiet: true,
        openUrl: (url) => { openedOnReuse.push(url); },
      });
      expect(reusedWithOpen).toBe(0);
      expect(openedOnReuse).toEqual([`http://127.0.0.1:${port}/`]);

      // A fresh server also opens the page and waits for the opener to finish.
      let serverWithOpen: ReturnType<typeof Bun.serve> | undefined;
      const openedOnStart: string[] = [];
      const startedWithOpen = await runBoardPageCli(['--port', '0'], {
        root: dir,
        quiet: true,
        openUrl: (url) => { openedOnStart.push(url); },
        onServer: (value) => { serverWithOpen = value; },
      });
      expect(startedWithOpen).toBe(0);
      expect(serverWithOpen).toBeDefined();
      expect(openedOnStart).toEqual([`http://127.0.0.1:${serverWithOpen!.port}/`]);
      await serverWithOpen!.stop(true);

      // With --no-open on reuse, the message must not claim it opened a browser.
      const originalLog = console.log;
      const lines: string[] = [];
      console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
      try {
        const reusedQuietOpen = await runBoardPageCli(['--port', String(port), '--no-open'], { root: dir });
        expect(reusedQuietOpen).toBe(0);
      } finally {
        console.log = originalLog;
      }
      const reuseText = lines.join('\n');
      expect(reuseText).toContain('already running');
      expect(reuseText).not.toContain('Opening it in your browser');

      // If the browser cannot open, print the address so the user can open it by hand.
      const originalLogForFail = console.log;
      const failLines: string[] = [];
      console.log = (...args: unknown[]) => { failLines.push(args.map(String).join(' ')); };
      try {
        const reusedNoBrowser = await runBoardPageCli(['--port', String(port)], { root: dir, openUrl: () => false });
        expect(reusedNoBrowser).toBe(0);
      } finally {
        console.log = originalLogForFail;
      }
      expect(failLines.join('\n')).toContain(`Could not open a browser. Open this address by hand: http://127.0.0.1:${port}/`);
    } finally {
      await server!.stop(true);
    }
  });

  test('browser opener waits for the command, respects exit codes and has a timeout', async () => {
    let seen: string[] = [];
    const ok = await openInBrowser('http://127.0.0.1:5180/', {
      platform: 'win32',
      spawn: (cmd) => { seen = cmd; return { exited: Promise.resolve(0) }; },
    });
    expect(ok).toBe(true);
    expect(seen).toEqual(['cmd', '/c', 'start', '', 'http://127.0.0.1:5180/']);

    // The opener must wait for the process to exit; exiting early broke browser open on Windows.
    let release: (code: number | null) => void = () => {};
    const exit = new Promise<number | null>((resolve) => { release = resolve; });
    let settled = false;
    const pending = openInBrowser('http://example.test/', {
      platform: 'darwin',
      spawn: () => ({ exited: exit }),
    }).then((value) => { settled = true; return value; });
    await Promise.resolve();
    expect(settled).toBe(false);
    release(0);
    expect(await pending).toBe(true);

    const linuxCmds: string[][] = [];
    const failed = await openInBrowser('http://example.test/', {
      platform: 'linux',
      spawn: (cmd) => { linuxCmds.push(cmd); return { exited: Promise.resolve(1) }; },
    });
    expect(failed).toBe(false);
    expect(linuxCmds).toEqual([['xdg-open', 'http://example.test/']]);
    expect(await openInBrowser('http://example.test/', {
      platform: 'linux',
      spawn: () => { throw new Error('no opener'); },
    })).toBe(false);
    expect(await openInBrowser('http://example.test/', {
      platform: 'linux',
      spawn: () => ({ exited: new Promise<number>(() => {}) }),
      timeoutMs: 20,
    })).toBe(true);
  });

  test('Windows launcher uses CRLF line endings and finds Bun without PATH', () => {
    const launcher = readFileSync(path.join(ROOT, 'live-board.cmd'), 'utf8');
    expect(launcher).toContain('\r\n');
    expect(launcher.replace(/\r\n/g, '')).not.toContain('\n');
    expect(launcher).toContain('%USERPROFILE%\\.bun\\bin\\bun.exe');
    expect(launcher).toContain('scripts\\board-page.ts');
  });

  test('Windows share launcher is one double-click that starts the page, opens a public tunnel and opens the page', () => {
    const launcher = readFileSync(path.join(ROOT, 'share-board.cmd'), 'utf8');
    expect(launcher).toContain('\r\n');
    expect(launcher.replace(/\r\n/g, '')).not.toContain('\n');
    expect(launcher).toContain('powershell.exe -NoProfile -ExecutionPolicy Bypass');
    expect(launcher).toContain('scripts\\share-board.ps1');
    expect(launcher).not.toContain('git ');

    const script = readFileSync(path.join(ROOT, 'scripts', 'share-board.ps1'), 'utf8');
    expect(script).toContain('\r\n');
    expect(script.replace(/\r\n/g, '')).not.toContain('\n');
    expect(script).toContain('.bun\\bin\\bun.exe');
    expect(script).toContain('scripts\\board-page.ts');
    expect(script).toContain('/api/board');
    expect(script).toContain('serveo.net');
    expect(script).toContain('.ssh\\id_ed25519');
    expect(script).toContain('IdentitiesOnly=yes');
    expect(script).toContain('tycoon3d-live-2026');
    expect(script).toContain('serveousercontent.com');
    // The public link opens in the browser after the tunnel answers.
    expect(script).toContain('Open-Page $publicUrl');
    expect(script).toContain('Start-Process $url');
    // Closing the window stops the tunnel, so the script waits on ssh.
    expect(script).toContain('Wait-Process -Id $sshProc.Id');
    // A name that is already live from an earlier window is reused and opened.
    expect(script).toContain('The live board link is already running');
    // A failed name is cleaned up before the next one is tried.
    expect(script).toContain('Stop-Process -Id $sshProc.Id');
  });

  test('live board page data matches board.ts cards, statuses, counts and worker lanes', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-systems']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-audio']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'AUD-090', '--agent', 'worker-audio', '--note', 'bun run check pass']))).toBe(0);

    const ctx = makeCtx(dir);
    const cards = loadCards(ctx);
    const state = loadState(ctx, cards);
    const page = buildBoardPageData(dir);
    expect(page.cards.length).toBe(cards.length);
    for (const card of cards) {
      const pageCard = page.cards.find((item) => item.id === card.id)!;
      expect(pageCard).toBeDefined();
      expect(pageCard.title).toBe(card.title);
      expect(pageCard.stage).toBe(card.stage);
      expect(pageCard.lane).toBe(card.lane);
      expect(pageCard.size).toBe(card.size);
      expect(pageCard.deps).toEqual(card.deps);
      expect(pageCard.integration).toBe(card.integration);
      expect(pageCard.status).toBe(state.tasks[card.id].status);
    }
    const readyCards = cards.filter((card) => state.tasks[card.id]?.status === 'ready');
    const expectedReadyByAgent = Object.keys(WORKER_LANES).map((agent) => ({
      label: agentLabel(agent),
      ids: readyCards.filter((card) => workerAllowedFor(agent, card)).map((card) => card.id),
    }));
    expect(page.readyByAgent).toEqual(expectedReadyByAgent);
    const statuses = Object.values(state.tasks).map((task) => task.status);
    expect(page.counts.accepted).toBe(statuses.filter((status) => status === 'accepted').length);
    expect(page.counts.ready).toBe(statuses.filter((status) => status === 'ready').length);
    expect(page.counts.claimed).toBe(statuses.filter((status) => status === 'claimed').length);
    expect(page.counts.blocked).toBe(statuses.filter((status) => status === 'blocked').length);
    expect(page.counts.total).toBe(cards.length);
  });

  test('live board page exposes agents, the Taskmaster panel and recent events', () => {
    const dir = miniBoard({
      'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts'),
      'AUD-090': cardText('AUD-090', 'audio', 'tests/audio/AUD-090.test.ts'),
      'UI-090': cardText('UI-090', 'ui', 'tests/ui/UI-090.test.ts'),
      'UI-091': cardText('UI-091', 'ui', 'tests/ui/UI-091.test.ts'),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-audio']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-090', '--agent', 'worker-graphics']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'UI-090', '--agent', 'worker-graphics', '--note', 'bun run check pass']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-091', '--agent', 'worker-graphics']))).toBe(0);
    expect(quiet(() => run(dir, ['park', 'UI-091', '--agent', 'worker-graphics', '--note', 'check fails only in another active claim']))).toBe(0);

    const data = buildBoardPageData(dir);
    expect(data.agents.map((agent) => agent.id)).toEqual([
      'advisor', 'worker-systems', 'worker-audio', 'worker-industry', 'worker-graphics', 'worker-fleet',
    ]);
    expect(data.agents[0].name).toBe('Taskmaster');
    expect(data.agents[0].status).toBe('idle');
    expect(data.agents[0].doing).toBeNull();
    const audio = data.agents.find((agent) => agent.id === 'worker-audio')!;
    expect(audio.status).toBe('working');
    expect(audio.doing).toBe('Test card AUD-090');
    expect(audio.working.map((item) => item.id)).toEqual(['AUD-090']);
    const graphics = data.agents.find((agent) => agent.id === 'worker-graphics')!;
    expect(graphics.status).toBe('paused');
    expect(graphics.paused.map((item) => item.id)).toEqual(['UI-091']);
    expect(graphics.doneCount).toBe(1);
    expect(graphics.doneRecent).toBe(1);
    // Category progress counts every card in the agent's lanes.
    expect(graphics.categoryTotal).toBe(2);
    expect(graphics.categoryDone).toBe(1);
    expect(audio.categoryTotal).toBe(1);
    expect(audio.categoryDone).toBe(0);
    const systems = data.agents.find((agent) => agent.id === 'worker-systems')!;
    expect(systems.status).toBe('idle');
    expect(systems.readyCount).toBe(1);
    expect(systems.categoryTotal).toBe(1);
    expect(systems.categoryDone).toBe(0);
    const industry = data.agents.find((agent) => agent.id === 'worker-industry')!;
    expect(industry.categoryTotal).toBe(0);
    expect(industry.categoryDone).toBe(0);
    expect(data.agents[0].categoryTotal).toBe(0);
    expect(data.agents[0].categoryDone).toBe(0);
    for (const agent of data.agents) {
      expect(['working', 'paused', 'idle', 'finished']).toContain(agent.status);
      expect(agent.color).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(data.taskmaster.now).toBeNull();
    expect(data.taskmaster.notes).toEqual([]);
    expect(data.events.some((ev) => ev.kind === 'finished' && ev.cardId === 'UI-090' && ev.agent === 'worker-graphics')).toBe(true);
    expect(data.events.some((ev) => ev.kind === 'claimed' && ev.cardId === 'AUD-090' && ev.agent === 'worker-audio')).toBe(true);
    expect(data.events.some((ev) => ev.kind === 'paused' && ev.cardId === 'UI-091')).toBe(true);
    expect(data.events.length).toBeLessThanOrEqual(8);

    // No live lines yet: every agent has special=false and no start time; the Taskmaster is idle.
    for (const agent of data.agents) {
      expect(agent.special).toBe(false);
      expect(agent.since).toBeNull();
    }
    expect(data.agents[0].status).toBe('idle');
  });

  test('board now sets, lists, replaces and clears a live line; the live page shows it as a special task', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);

    const setOut = captureConsole(() => run(dir, ['now', '--agent', 'worker-audio', '--note', '  Making new music tracks and a track picker  ']));
    expect(setOut).toContain('Live line set for worker-audio');
    expect(setOut).toContain('Making new music tracks and a track picker');
    let state = readState(dir);
    expect(state.live?.['worker-audio'].note).toBe('Making new music tracks and a track picker');
    const since = state.live!['worker-audio'].since;
    expect(Number.isFinite(Date.parse(since))).toBe(true);

    // The page shows the worker as working on the special task, not idle; the Taskmaster stays idle.
    let data = buildBoardPageData(dir);
    const audio = data.agents.find((agent) => agent.id === 'worker-audio')!;
    expect(audio.status).toBe('working');
    expect(audio.special).toBe(true);
    expect(audio.doing).toBe('Making new music tracks and a track picker');
    expect(audio.since).toBe(since);
    expect(data.agents.filter((agent) => agent.status === 'working').length).toBe(1);
    expect(data.agents[0].status).toBe('idle');
    expect(data.taskmaster.now).toBeNull();

    // List mode, status text and JSON include the live line.
    expect(captureConsole(() => run(dir, ['now']))).toContain('Making new music tracks and a track picker');
    const nowJson = JSON.parse(captureConsole(() => run(dir, ['now', '--json']))) as Array<{ agent: string; note: string; since: string }>;
    expect(nowJson).toEqual([{ agent: 'worker-audio', note: 'Making new music tracks and a track picker', since }]);
    expect(captureConsole(() => run(dir, ['status']))).toContain('Live now (special tasks):');
    const statusJson = JSON.parse(captureConsole(() => run(dir, ['status', '--json']))) as { live: Array<{ agent: string; note: string; since: string }> };
    expect(statusJson.live).toEqual([{ agent: 'worker-audio', note: 'Making new music tracks and a track picker', since }]);

    // Replace the note.
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-audio', '--note', 'Testing the new music tracks']))).toBe(0);
    data = buildBoardPageData(dir);
    expect(data.agents.find((agent) => agent.id === 'worker-audio')!.doing).toBe('Testing the new music tracks');

    // The Taskmaster posts a live line through the same command.
    expect(quiet(() => run(dir, ['now', '--agent', 'advisor', '--note', 'Auditing accepted cards']))).toBe(0);
    data = buildBoardPageData(dir);
    const advisor = data.agents[0];
    expect(advisor.status).toBe('working');
    expect(advisor.special).toBe(true);
    expect(advisor.doing).toBe('Auditing accepted cards');
    expect(advisor.since).toBe(data.taskmaster.since);
    expect(data.taskmaster.now).toBe('Auditing accepted cards');
    expect(data.agents.filter((agent) => agent.status === 'working').length).toBe(2);

    // Clear one line; the other stays.
    expect(captureConsole(() => run(dir, ['now', '--agent', 'worker-audio', '--clear']))).toContain('Live line cleared for worker-audio');
    state = readState(dir);
    expect(state.live?.['worker-audio']).toBeUndefined();
    expect(state.live?.['advisor']?.note).toBe('Auditing accepted cards');
    expect(quiet(() => run(dir, ['now', '--agent', 'advisor', '--clear']))).toBe(0);
    state = readState(dir);
    expect(state.live).toBeUndefined();
    data = buildBoardPageData(dir);
    expect(data.taskmaster.now).toBeNull();
    expect(data.agents[0].status).toBe('idle');
    expect(captureConsole(() => run(dir, ['now', '--agent', 'worker-audio', '--clear']))).toContain('No live line was set for worker-audio');
    expect(quiet(() => run(dir, ['verify', '--json']))).toBe(0);
  });

  test('board now validates input and writes nothing on errors', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-nope', '--note', 'Hello']))).toThrow(/Unknown agent/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-audio', '--note', '   ']))).toThrow(/empty/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-audio']))).toThrow(/Usage/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-audio', '--note']))).toThrow(/Missing note text/);
    expect(() => quiet(() => run(dir, ['now', '--note', 'Hello']))).toThrow(/Missing --agent/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-audio', '--note', 'x'.repeat(LIVE_NOTE_MAX + 1)]))).toThrow(/80 characters or fewer/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-audio', '--note', 'line one\nline two']))).toThrow(/one line/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-audio', '--note', 'Hello', '--clear']))).toThrow(/not both/);
    // Failed attempts wrote no live line.
    expect(readState(dir).live).toBeUndefined();
    // The limit itself is allowed.
    const exact = 'x'.repeat(LIVE_NOTE_MAX);
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-audio', '--note', exact]))).toBe(0);
    expect(readState(dir).live?.['worker-audio'].note).toBe(exact);
    expect(quiet(() => run(dir, ['verify', '--json']))).toBe(0);
  });

  test('a live line wins over a card, a claim clears it, expired lines are hidden and dropped, and taskmaster.json is ignored', () => {
    const dir = tempBoard({ ...testCards(), 'AUD-091': cardText('AUD-091', 'audio', 'tests/audio/AUD-090.test.ts') });
    expect(quiet(() => run(dir, ['status']))).toBe(0);

    // Claiming a card clears the worker's live line; the row shows the card.
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-audio', '--note', 'Making new music tracks']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-audio']))).toBe(0);
    let state = readState(dir);
    expect(state.live).toBeUndefined();
    let data = buildBoardPageData(dir);
    let audio = data.agents.find((agent) => agent.id === 'worker-audio')!;
    expect(audio.status).toBe('working');
    expect(audio.special).toBe(false);
    expect(audio.doing).toBe('Test hot-file audio card');
    expect(audio.since).toBeNull();

    // A live line set during a claim wins over the card on the row; the claim itself is unchanged.
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-audio', '--note', 'Making new music tracks']))).toBe(0);
    data = buildBoardPageData(dir);
    audio = data.agents.find((agent) => agent.id === 'worker-audio')!;
    expect(audio.status).toBe('working');
    expect(audio.special).toBe(true);
    expect(audio.doing).toBe('Making new music tracks');
    expect(audio.working.map((card) => card.id)).toEqual(['AUD-090']);
    expect(readState(dir).tasks['AUD-090'].status).toBe('claimed');

    // Expiry: move the live lines back beyond the lease.
    expect(quiet(() => run(dir, ['now', '--agent', 'advisor', '--note', 'Auditing']))).toBe(0);
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const raw = JSON.parse(readFileSync(statePath, 'utf8')) as { live: Record<string, { note: string; since: string }> };
    const old = new Date(Date.now() - CLAIM_LEASE_MS - 5000).toISOString();
    for (const line of Object.values(raw.live)) line.since = old;
    const rawText = `${JSON.stringify(raw, null, 2)}\n`;
    writeFileSync(statePath, rawText);

    // The read-only page ignores expired lines and does not write the state file.
    data = buildBoardPageData(dir);
    audio = data.agents.find((agent) => agent.id === 'worker-audio')!;
    expect(audio.status).toBe('working');
    expect(audio.special).toBe(false);
    expect(audio.doing).toBe('Test hot-file audio card');
    expect(data.agents[0].status).toBe('idle');
    expect(data.taskmaster.now).toBeNull();
    expect(readFileSync(statePath, 'utf8')).toBe(rawText);

    // The tool drops expired lines on load.
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    state = readState(dir);
    expect(state.live).toBeUndefined();

    // A leftover taskmaster.json from the old mechanism is ignored.
    writeFileSync(path.join(dir, '.agents', 'board', 'taskmaster.json'), JSON.stringify({ now: 'Old Taskmaster line', since: new Date().toISOString() }), 'utf8');
    data = buildBoardPageData(dir);
    expect(data.taskmaster.now).toBeNull();
    expect(data.agents[0].status).toBe('idle');
  });

  test('verify rejects a malformed live line and accepts a valid one', () => {
    const dir = tempBoard(testCards());
    const ctx = makeCtx(dir);
    const cards = loadCards(ctx);
    const state = loadState(ctx, cards);
    state.live = {
      'worker-nope': { note: 'Hello', since: new Date().toISOString() },
      'worker-audio': { note: 'x'.repeat(LIVE_NOTE_MAX + 1), since: 'not a date' },
      'advisor': { note: 'two\nlines', since: new Date().toISOString() },
    };
    const { errors } = validate(cards, state);
    expect(errors.some((error) => error.includes('unknown agent worker-nope'))).toBe(true);
    expect(errors.some((error) => error.includes('longer than 80 characters'))).toBe(true);
    expect(errors.some((error) => error.includes('invalid time'))).toBe(true);
    expect(errors.some((error) => error.includes('must be one line'))).toBe(true);
    // A valid live line passes verify.
    const clean = loadState(ctx, cards);
    clean.live = { 'worker-audio': { note: 'Making new music tracks', since: new Date().toISOString() } };
    expect(validate(cards, clean).errors).toEqual([]);
  });

  test('live board page HTML is human-friendly, bilingual and safe', () => {
    // One "3D" in the visible page title, no duplicate badge.
    expect(BOARD_PAGE_HTML).toContain('<title>Tycoon 3D - Live board</title>');
    expect(BOARD_PAGE_HTML).toContain('<h1>Tycoon 3D</h1>');
    expect(BOARD_PAGE_HTML).not.toContain('>3D</div>');
    expect(BOARD_PAGE_HTML).not.toContain('Tycoon 3D — Live board');
    // No progress bar.
    expect(BOARD_PAGE_HTML).not.toContain('progress-bar');
    expect(BOARD_PAGE_HTML).not.toContain('<progress');
    // Language switch and German strings.
    expect(BOARD_PAGE_HTML).toContain('id="lang-en"');
    expect(BOARD_PAGE_HTML).toContain('id="lang-de"');
    expect(BOARD_PAGE_HTML).toContain('Live-Board');
    expect(BOARD_PAGE_HTML).toContain('In Arbeit');
    expect(BOARD_PAGE_HTML).toContain('Erledigt');
    expect(BOARD_PAGE_HTML).toContain('Aufgabentexte bleiben auf Englisch.');
    // Board data is rendered with textContent only.
    expect(BOARD_PAGE_HTML).not.toContain('innerHTML');
    expect(BOARD_PAGE_HTML).not.toContain('insertAdjacentHTML');
    expect(BOARD_PAGE_HTML).not.toContain('document.write');
    // The panel is called "Agents", and both Now panels share the same width.
    expect(BOARD_PAGE_HTML).toContain("agents: 'Agents'");
    expect(BOARD_PAGE_HTML).toContain("agents: 'Agenten'");
    expect(BOARD_PAGE_HTML).not.toContain('The team');
    expect(BOARD_PAGE_HTML).not.toContain('Das Team');
    expect(BOARD_PAGE_HTML).toMatch(/\.now-grid \{[^}]*repeat\(2, minmax\(0, 1fr\)\)/);
    expect(BOARD_PAGE_HTML).toContain('.now-grid:has(.finished-list.expanded) { align-items: start; }');
    expect(BOARD_PAGE_HTML).toContain("addEventListener('pointerdown'");
    // Each agent shows how far it is with its category of cards; card names wrap to two lines.
    expect(BOARD_PAGE_HTML).toContain('agent.categoryTotal');
    expect(BOARD_PAGE_HTML).toContain('agent.categoryDone');
    expect(BOARD_PAGE_HTML).toContain('t(\'catOf\')');
    expect(BOARD_PAGE_HTML).toContain("'of ' + total + ' done'");
    expect(BOARD_PAGE_HTML).toContain("'von ' + total + ' erledigt'");
    expect(BOARD_PAGE_HTML).toMatch(/\.finished-title \{[^}]*-webkit-line-clamp: 2/);
    expect(BOARD_PAGE_HTML).toMatch(/\.agent-status \{[^}]*-webkit-line-clamp: 2/);
    expect((BOARD_PAGE_HTML.match(/\.title = card\.title/g) ?? []).length).toBe(2);
    // Live lines for special tasks: workers get "Special task:" and the started hint; the Taskmaster keeps "Now:".
    expect(BOARD_PAGE_HTML).toContain("specialTask: 'Special task:'");
    expect(BOARD_PAGE_HTML).toContain("specialTask: 'Sonderaufgabe:'");
    expect(BOARD_PAGE_HTML).toContain("agentsNote: 'What each agent is doing now'");
    expect(BOARD_PAGE_HTML).toContain("agentsNote: 'Was jeder Agent gerade macht'");
    expect(BOARD_PAGE_HTML).toContain("t('startedAgo')(fmtAgo(started))");
    expect(BOARD_PAGE_HTML).toContain("? t('doingNow')");
    // Clickable agents open a detail sheet; card names show on the row and in a Ready now list.
    expect(BOARD_PAGE_HTML).toContain("doingNow: 'Doing now:'");
    expect(BOARD_PAGE_HTML).toContain("doingNow: 'Macht gerade:'");
    expect(BOARD_PAGE_HTML).toContain('function openAgent(agentId)');
    expect(BOARD_PAGE_HTML).toContain('function renderAgentSheet(agentId)');
    expect(BOARD_PAGE_HTML).toContain('function readyPanel()');
    expect(BOARD_PAGE_HTML).toContain('function filterBar(cards, kind)');
    expect(BOARD_PAGE_HTML).toContain('function cardLinkEl(card)');
    expect(BOARD_PAGE_HTML).toContain('agent.recentNotes');
    expect(BOARD_PAGE_HTML).toContain("t('waitsFor')");
    expect(BOARD_PAGE_HTML).toContain("readyNow: 'Ready now'");
    expect(BOARD_PAGE_HTML).toContain("allAgents: 'All agents'");
    // All-hands banner, stall alert, activity feed, parked reasons and card requests.
    expect(BOARD_PAGE_HTML).toContain("allHandsTitle: 'All-hands mode is ON'");
    expect(BOARD_PAGE_HTML).toContain("stalledTitle: 'Stall alert'");
    expect(BOARD_PAGE_HTML).toContain("feedTitle: 'Recent activity'");
    expect(BOARD_PAGE_HTML).toContain("requestsTitle: 'Card requests for review'");
    expect(BOARD_PAGE_HTML).toContain('function allHandsBanner()');
    expect(BOARD_PAGE_HTML).toContain('function stallBanner()');
    expect(BOARD_PAGE_HTML).toContain('function activityFeedEl()');
    expect(BOARD_PAGE_HTML).toContain('function requestsPanel()');
    expect(BOARD_PAGE_HTML).toContain('card.parkedNote');
    expect(BOARD_PAGE_HTML).not.toContain('taskmaster.json');
    // The inline script parses.
    const script = BOARD_PAGE_HTML.match(/<script>([\s\S]*)<\/script>/);
    expect(script).not.toBeNull();
    expect(() => new Function(script![1])).not.toThrow();
  });

  test('live page shows all-hands mode, shared queue, card requests, parked reasons and stall alerts', () => {
    const dir = miniBoard({
      'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts'),
      'AUD-090': cardText('AUD-090', 'audio', 'tests/audio/AUD-090.test.ts'),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['allhands', 'on', '--agent', 'advisor', '--note', 'Final push']))).toBe(0);
    mkdirSync(path.join(dir, 'docs', 'agent-requests'), { recursive: true });
    writeFileSync(
      path.join(dir, 'docs', 'agent-requests', 'worker-fleet.md'),
      '# Card requests\n\n## 2026-12-18 03:55 UTC — Need live fleet tick\n- Type: gap\n',
      'utf8',
    );

    // All-hands is on: every worker sees the full shared ready queue.
    let data = buildBoardPageData(dir);
    expect(data.allHands.active).toBe(true);
    expect(data.allHands.by).toBe('advisor');
    expect(data.allHands.note).toBe('Final push');
    expect(data.readyByAgent.every((item) => item.ids.length === 2)).toBe(true);
    expect(data.agents.find((agent) => agent.id === 'worker-industry')!.readyCount).toBe(2);
    expect(data.requests).toEqual([
      {
        board: 'worker-fleet',
        boardLabel: 'Agent 6 Vehicles',
        at: '2026-12-18 03:55 UTC',
        title: 'Need live fleet tick',
        type: 'gap',
      },
    ]);

    // All-hands off: the queue returns to lanes and the banner is inactive.
    expect(quiet(() => run(dir, ['allhands', 'off', '--agent', 'advisor']))).toBe(0);
    data = buildBoardPageData(dir);
    expect(data.allHands.active).toBe(false);
    expect(data.readyByAgent.find((item) => item.label === 'Agent 2 Systems')!.ids).toEqual(['FND-090']);
    expect(data.readyByAgent.find((item) => item.label === 'Agent 3 Sound')!.ids).toEqual(['AUD-090']);

    // A parked claim carries its reason to the page.
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-systems']))).toBe(0);
    expect(
      quiet(() => run(dir, ['park', 'FND-090', '--agent', 'worker-systems', '--note', 'waits for hot file src/sim/a.ts'])),
    ).toBe(0);
    data = buildBoardPageData(dir);
    const parkedCard = data.cards.find((card) => card.id === 'FND-090')!;
    expect(parkedCard.parked).toBe(true);
    expect(parkedCard.parkedNote).toContain('waits for hot file src/sim/a.ts');
    expect(data.agents.find((agent) => agent.id === 'worker-systems')!.paused[0].note).toContain('waits for hot file');

    // A claim with no new activity for longer than the stall limit raises an alert.
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-audio']))).toBe(0);
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const raw = JSON.parse(readFileSync(statePath, 'utf8')) as {
      tasks: Record<string, { claim: { at: string } | null; history: Array<{ at?: string }> }>;
    };
    const stale = new Date(Date.now() - 50 * 60 * 1000).toISOString();
    raw.tasks['AUD-090'].claim!.at = stale;
    for (const entry of raw.tasks['AUD-090'].history) entry.at = stale;
    const rawText = `${JSON.stringify(raw, null, 2)}\n`;
    writeFileSync(statePath, rawText);
    data = buildBoardPageData(dir);
    const audio = data.agents.find((agent) => agent.id === 'worker-audio')!;
    expect(audio.status).toBe('working');
    expect(audio.startedAt).toBe(stale);
    expect(audio.stalled).toBe(true);
    expect(data.stalled.map((item) => item.agent)).toEqual(['worker-audio']);
    expect(data.stalled[0].doing).toBe('Test card AUD-090');
    expect(data.agents.find((agent) => agent.id === 'worker-systems')!.stalled).toBe(false);
    // The read-only page never writes state.
    expect(readFileSync(statePath, 'utf8')).toBe(rawText);

    // A live line shows what the agent is doing now, even while it holds a card.
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-audio', '--note', 'Writing the audio test']))).toBe(0);
    expect(quiet(() => run(dir, ['note', 'AUD-090', '--agent', 'worker-audio', '--note', 'First step done']))).toBe(0);
    data = buildBoardPageData(dir);
    const liveAudio = data.agents.find((agent) => agent.id === 'worker-audio')!;
    expect(liveAudio.liveNote).toBe('Writing the audio test');
    expect(liveAudio.liveSince).toBeTruthy();
    expect(liveAudio.doing).toBe('Writing the audio test');
    expect(liveAudio.working.map((card) => card.id)).toEqual(['AUD-090']);
    expect(liveAudio.recentNotes[0].note).toBe('First step done');
    expect(data.agents.find((agent) => agent.id === 'worker-systems')!.recentNotes.some((note) => note.note.includes('waits for hot file'))).toBe(true);
  });
});
