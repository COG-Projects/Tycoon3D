import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_IDS,
  ALL_HANDS_NOTE_MAX,
  CHAT_GROUPS,
  CLAIM_LEASE_MS,
  LEAD_AGENTS,
  LEAD_IDS,
  LEGACY_AGENT_IDS,
  LIVE_LEASE_MS,
  LIVE_NOTE_MAX,
  ROSTER_AGENTS,
  isKnownAgent,
  isLeadAgent,
  isRosterAgent,
  loadCards,
  loadState,
  makeCtx,
  releaseStale,
  run,
  validate,
  withCapturedOutput,
} from '../../packages/board/board';
import {
  BOARD_PAGE_HTML,
  agentLabel,
  buildBoardPageData,
  extractCardSummary,
  openInBrowser,
  parseBoardPageArgs,
  runBoardPageCli,
  startBoardPageServer,
} from '../../packages/board/board-page';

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
  live?: Record<string, { note: string; since: string; at?: string }>;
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
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-1']))).toBe(0);

    let state = readState(dir);
    expect(state.version).toBe(2);
    expect(state.tasks['FND-090'].status).toBe('claimed');
    expect(state.tasks['FND-090'].claim?.agent).toBe('worker-1');

    // One worker, one claimed task: already holding FND-090 blocks another claim.
    expect(() => quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-1']))).toThrow(/already holds FND-090/);

    // Submit without evidence is refused.
    expect(() => quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-1']))).toThrow(/evidence/);

    // Submit accepts immediately, frees the worker and unblocks the dependent.
    expect(quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-1', '--note', 'bun run check pass; 120 tests']))).toBe(0);
    state = readState(dir);
    expect(state.tasks['FND-090'].status).toBe('accepted');
    expect(state.tasks['FND-090'].claim).toBeNull();
    expect(state.tasks['FND-090'].acceptedBy).toBe('worker-1');
    expect(state.tasks['FND-091'].status).toBe('ready');

    // The same worker takes the newly unblocked card at once, with no Foreman.
    expect(quiet(() => run(dir, ['claim', 'FND-091', '--agent', 'worker-1']))).toBe(0);
    expect(readState(dir).tasks['FND-091'].status).toBe('claimed');
  }, 30_000);

  test('real backlog: FND-006 claim + submit unblocks FLT-001 for worker-5', () => {
    const dir = tempBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(readState(dir).tasks['FND-006'].status).toBe('ready');
    expect(readState(dir).tasks['FLT-001'].status).toBe('blocked');
    expect(quiet(() => run(dir, ['claim', 'FND-006', '--agent', 'worker-1']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'FND-006', '--agent', 'worker-1', '--note', 'fleet types test 4 pass; check pass']))).toBe(0);
    expect(readState(dir).tasks['FLT-001'].status).toBe('ready');
    expect(quiet(() => run(dir, ['claim', 'FLT-001', '--agent', 'worker-5']))).toBe(0);
    expect(readState(dir).tasks['FLT-001'].status).toBe('claimed');
  }, 30_000);

  test('general swarm: any roster agent claims any ready card; legacy names cannot claim new cards', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    // General workers take cards from different topic lanes without lane checks.
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-2']))).toBe(0);
    expect(readState(dir).tasks['FND-090'].claim?.agent).toBe('worker-2');
    expect(quiet(() => run(dir, ['claim', 'QA-090', '--agent', 'worker-5']))).toBe(0);
    expect(readState(dir).tasks['QA-090'].claim?.agent).toBe('worker-5');
    // Taskmasters can claim normal ready cards too when there is no special task.
    expect(quiet(() => run(dir, ['claim', 'UI-090', '--agent', 'taskmaster-1']))).toBe(0);
    expect(readState(dir).tasks['UI-090'].claim?.agent).toBe('taskmaster-1');
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-4']))).toBe(0);
    expect(readState(dir).tasks['AUD-090'].claim?.agent).toBe('worker-4');
    // The second taskmaster chat and fifth worker chat are full roster members too.
    expect(quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'taskmaster-5']))).toBe(0);
    expect(readState(dir).tasks['FND-092'].claim?.agent).toBe('taskmaster-5');
    expect(quiet(() => run(dir, ['claim', 'FND-093', '--agent', 'worker-20']))).toBe(0);
    expect(readState(dir).tasks['FND-093'].claim?.agent).toBe('worker-20');

    // Legacy names are history-only for claims.
    expect(() => quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-audio']))).toThrow(/legacy history-only/);
    expect(() => quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'advisor']))).toThrow(/legacy history-only/);
    expect(() => quiet(() => run(dir, ['next', '--agent', 'worker-audio']))).toThrow(/legacy history-only/);
    expect(() => quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-99']))).toThrow(/Unknown agent/);
  }, 30_000);

  test('all-hands flag is legacy-compatible and claims stay open to every roster agent', () => {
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
    expect(status.readyByAgent['worker-5']).toEqual(['FND-090', 'FND-092', 'AUD-090']);
    expect(Object.keys(status.readyByAgent)).toHaveLength(32);

    // Only the Taskmaster legacy name can change the legacy all-hands flag, and notes stay short.
    expect(() => quiet(() => run(dir, ['allhands', 'on', '--agent', 'worker-2', '--note', 'nope']))).toThrow(/Only the Taskmaster/);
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
    expect(status.readyByAgent['worker-5']).toEqual(['FND-090', 'FND-092', 'AUD-090']);

    // `next` lists every claimable ready card for any roster agent, with no lane-ownership text.
    const workerOut = capture(() => run(dir, ['next', '--agent', 'worker-2', '--limit', '100']));
    expect(workerOut).toContain('any roster agent may claim any ready card');
    expect(workerOut).toContain('AUD-090');
    expect(workerOut).toContain('FND-090');
    expect(workerOut).not.toContain('HELP other lane');
    expect(workerOut).not.toContain('all-hands mode');
    const taskmasterOut = capture(() => run(dir, ['next', '--agent', 'taskmaster-1', '--limit', '100']));
    expect(taskmasterOut).toContain('FND-090');

    // A worker can claim and submit any lane's card, and file locks still apply.
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-5']))).toBe(0);
    state = readState(dir);
    expect(state.tasks['FND-090'].claim?.agent).toBe('worker-5');
    expect(() => quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-2']))).toThrow(/overlap/);
    expect(quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-5', '--note', 'focused test pass; check pass']))).toBe(0);
    expect(readState(dir).tasks['FND-090'].acceptedBy).toBe('worker-5');
    const ctx = makeCtx(dir);
    const cards = loadCards(ctx);
    expect(validate(cards, loadState(ctx, cards)).errors.filter((error) => error.includes('allHands'))).toEqual([]);

    // Off clears the legacy flag; claims remain open to every roster agent.
    expect(quiet(() => run(dir, ['allhands', 'off', '--agent', 'advisor']))).toBe(0);
    state = readState(dir);
    expect(state.allHands).toBeUndefined();
    expect(captureConsole(() => run(dir, ['allhands']))).toContain('All-hands mode: not set');
    expect(quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-2']))).toBe(0);

    // Verify rejects malformed all-hands state.
    const bad = loadState(ctx, cards);
    bad.allHands = { active: true, since: 'not a date', by: 'worker-2', note: 'x'.repeat(ALL_HANDS_NOTE_MAX + 1) };
    const { errors } = validate(cards, bad);
    expect(errors.some((error) => error.includes('allHands.by must be advisor'))).toBe(true);
    expect(errors.some((error) => error.includes('allHands.since has an invalid time'))).toBe(true);
    expect(errors.some((error) => error.includes('allHands.note is longer'))).toBe(true);
  });

  test('`next --agent` lists all claimable ready cards for any roster agent and hides overlapping claims', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-1']))).toBe(0);

    // worker-2 sees ready cards from every lane, but not the claimed FND-090.
    const workerOut = capture(() => run(dir, ['next', '--agent', 'worker-2', '--limit', '100']));
    expect(workerOut).toContain('AUD-009');
    expect(workerOut).toContain('AUD-090');
    expect(workerOut).toContain('FND-092');
    expect(workerOut).toContain('UI-090');
    expect(workerOut).not.toContain('FND-090');

    // worker-4 sees UI cards and foundation cards not blocked by a claim.
    const graphicsOut = capture(() => run(dir, ['next', '--agent', 'worker-4', '--limit', '100']));
    expect(graphicsOut).toContain('UI-090');
    expect(graphicsOut).toContain('FND-092');
    expect(graphicsOut).not.toContain('FND-090');
  }, 30_000);

  test('unlock-first order: next and status rank ready cards by how many blocked cards they unlock', () => {
    const card = (id: string, lane: string, writePath: string, deps: string[] = []): string => [
      '---', `id: ${id}`, `title: Test card ${id}`, 'stage: 1', `lane: ${lane}`, 'size: S', 'planned: false',
      `deps: [${deps.join(', ')}]`, 'write_paths:', `  - ${writePath}`, 'acceptance:', '  - test only', '---', '',
    ].join('\n');
    const dir = miniBoard({
      'FND-090': card('FND-090', 'foundation', 'src/sim/u1.ts'),
      'FND-091': card('FND-091', 'foundation', 'src/sim/u2.ts'),
      'AUD-090': card('AUD-090', 'audio', 'src/audio/ua.ts'),
      // FND-091 unlocks two cards. AUD-090 also unlocks two cards and loses the tie on lane order.
      'FND-092': card('FND-092', 'foundation', 'src/sim/u3.ts', ['FND-091']),
      'FND-093': card('FND-093', 'foundation', 'src/sim/u4.ts', ['FND-091']),
      'AUD-091': card('AUD-091', 'audio', 'src/audio/ub.ts', ['AUD-090']),
      'AUD-092': card('AUD-092', 'audio', 'src/audio/uc.ts', ['AUD-090']),
      // One more blocked card waits for FND-090.
      'FND-095': card('FND-095', 'foundation', 'src/sim/u5.ts', ['FND-090']),
      // A card with two unmet dependencies is not unlocked by accepting only one of them.
      'FND-096': card('FND-096', 'foundation', 'src/sim/u6.ts', ['FND-090', 'FND-091']),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);

    const nextJson = JSON.parse(capture(() => run(dir, ['next', '--json', '--limit', '8']))) as Array<{ id: string; unlocks: number }>;
    expect(nextJson.map((item) => [item.id, item.unlocks])).toEqual([
      ['FND-091', 2],
      ['AUD-090', 2],
      ['FND-090', 1],
    ]);

    const nextText = capture(() => run(dir, ['next', '--limit', '8']));
    expect(nextText).toContain('unlocks: 2 card(s) when accepted');
    expect(nextText.indexOf('FND-091')).toBeLessThan(nextText.indexOf('AUD-090'));
    expect(nextText.indexOf('AUD-090')).toBeLessThan(nextText.indexOf('FND-090'));

    const statusJson = JSON.parse(captureConsole(() => run(dir, ['status', '--json']))) as {
      ready: string[];
      readyByAgent: Record<string, string[]>;
      unlocks: Record<string, number>;
    };
    expect(statusJson.ready).toEqual(['FND-091', 'AUD-090', 'FND-090']);
    expect(statusJson.readyByAgent['worker-1']).toEqual(['FND-091', 'AUD-090', 'FND-090']);
    expect(statusJson.unlocks).toEqual({ 'FND-091': 2, 'AUD-090': 2, 'FND-090': 1 });

    const statusText = captureConsole(() => run(dir, ['status']));
    expect(statusText).toContain('unlock-first order');
    expect(statusText).toContain('FND-091 (unlocks 2), AUD-090 (unlocks 2), FND-090 (unlocks 1)');

    // After FND-091 is accepted, its dependents FND-092 and FND-093 are ready with 0 unlocks.
    // FND-090 now unlocks FND-095 and FND-096 (two cards), so it moves ahead of AUD-090 on the lane tie-break.
    expect(quiet(() => run(dir, ['claim', 'FND-091', '--agent', 'worker-1']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'FND-091', '--agent', 'worker-1', '--note', 'focused test pass']))).toBe(0);
    const after = JSON.parse(capture(() => run(dir, ['next', '--json', '--limit', '8']))) as Array<{ id: string; unlocks: number }>;
    expect(after.map((item) => item.id)).toEqual(['FND-090', 'AUD-090', 'FND-092', 'FND-093']);
    expect(after.filter((item) => item.id === 'FND-090' || item.id === 'AUD-090').every((item) => item.unlocks === 2)).toBe(true);
    expect(after.filter((item) => item.id === 'FND-092' || item.id === 'FND-093').every((item) => item.unlocks === 0)).toBe(true);
  });

  test('stale claim is auto-released after the lease; a note refreshes the lease', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-1']))).toBe(0);

    const ctx = makeCtx(dir);
    const cards = loadCards(ctx);
    const state = loadState(ctx, cards);
    expect(state.tasks['FND-090'].status).toBe('claimed');

    // Not stale yet.
    expect(releaseStale(ctx, cards, state, { quiet: true })).toBe(false);

    // A note refreshes the lease time.
    const before = state.tasks['FND-090'].claim?.at!;
    expect(quiet(() => run(dir, ['note', 'FND-090', '--agent', 'worker-1', '--note', 'checkpoint']))).toBe(0);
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
  }, 30_000);

  test('accept needs evidence and works for any agent', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-1']))).toBe(0);
    expect(() => quiet(() => run(dir, ['accept', 'FND-090', '--agent', 'worker-1']))).toThrow(/evidence/);
    expect(quiet(() => run(dir, ['accept', 'FND-090', '--agent', 'worker-1', '--note', 'typecheck pass; focused tests 2 pass']))).toBe(0);
    const state = readState(dir);
    expect(state.tasks['FND-090'].status).toBe('accepted');
    expect(state.tasks['FND-090'].claim).toBeNull();
    expect(state.tasks['FND-091'].status).toBe('ready');
  }, 30_000);

  test('reopen sends the task and its accepted dependents back to ready', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-1']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-1', '--note', 'pass']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FND-091', '--agent', 'worker-1']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'FND-091', '--agent', 'worker-1', '--note', 'pass']))).toBe(0);
    expect(readState(dir).tasks['FND-091'].status).toBe('accepted');

    expect(() => quiet(() => run(dir, ['reopen', 'FND-090', '--agent', 'advisor']))).toThrow(/reason/);
    expect(quiet(() => run(dir, ['reopen', 'FND-090', '--agent', 'advisor', '--note', 'missing coverage']))).toBe(0);
    const state = readState(dir);
    expect(state.tasks['FND-090'].status).toBe('ready');
    expect(state.tasks['FND-091'].status).toBe('ready');
    expect(state.tasks['FND-091'].history.some((h) => h.event === 'reopened')).toBe(true);
  }, 30_000);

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

    // The new card shows up for worker-2.
    const audioOut = capture(() => run(dir, ['next', '--agent', 'worker-2', '--limit', '100']));
    expect(audioOut).toContain('AUD-900');
  }, 30_000);

  test('v1 state migrates to v2 and review tasks return to ready without a claim', () => {
    const dir = tempBoard();
    mkdirSync(path.join(dir, '.agents', 'board'), { recursive: true });
    const v1 = {
      version: 1,
      updatedAt: '2026-12-17T04:00:00.000Z',
      tasks: {
        'AUD-001': { status: 'accepted', claim: null, acceptedAt: '2026-12-17T02:00:00.000Z', acceptedBy: 'seed', history: [] },
        'AUD-009': { status: 'review', claim: { agent: 'worker-2', at: '2026-12-17T04:00:00.000Z' }, history: [] },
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
  }, 30_000);

  test('claim rejects overlapping active write paths for any roster agent', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-090', '--agent', 'worker-4']))).toBe(0);
    // Same agent already holds UI-090.
    expect(() => quiet(() => run(dir, ['claim', 'UI-091', '--agent', 'worker-4']))).toThrow(/already holds UI-090/);
    // Another agent is blocked only by the write-path overlap, not by a lane rule.
    expect(() => quiet(() => run(dir, ['claim', 'UI-091', '--agent', 'worker-1']))).toThrow(/overlap/);
    // A parked claim still locks its write paths.
    expect(quiet(() => run(dir, ['park', 'UI-090', '--agent', 'worker-4', '--note', 'complete; waiting on check']))).toBe(0);
    expect(() => quiet(() => run(dir, ['claim', 'UI-091', '--agent', 'worker-4']))).toThrow(/overlap/);
  }, 30_000);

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
  }, 30_000);

  test('swarm: every worker sees the full ready queue and status JSON lists all 32 roster agents', () => {
    const dir = miniBoard({
      'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts'),
      'FND-092': cardText('FND-092', 'foundation', 'src/sim/b.ts'),
      'AUD-090': cardText('AUD-090', 'audio', 'src/audio/a.ts'),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);

    const out = capture(() => run(dir, ['next', '--agent', 'worker-5', '--limit', '100']));
    expect(out).toContain('FND-090');
    expect(out).toContain('FND-092');
    expect(out).toContain('AUD-090');
    expect(out).not.toContain('lanes');
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-5']))).toBe(0);

    const statusText = captureConsole(() => run(dir, ['status', '--json']));
    expect(statusText).not.toContain('fallbackByAgent');
    const status = JSON.parse(statusText) as { readyByAgent: Record<string, string[]> };
    expect(Object.keys(status.readyByAgent)).toEqual(AGENT_IDS);
    expect(Object.keys(status.readyByAgent)).toHaveLength(32);
    expect(status.readyByAgent['worker-2']).toEqual(status.readyByAgent['taskmaster-1']);
    expect(new Set(status.readyByAgent['worker-5'])).toEqual(new Set(['FND-092', 'AUD-090']));
  });

  test('legacy history names stay valid for notes, existing claims and submitting that claim', () => {
    const legacy = miniBoard({ 'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts') });
    expect(quiet(() => run(legacy, ['status']))).toBe(0);
    const raw = readState(legacy) as unknown as {
      tasks: Record<string, { status: string; claim: { agent: string; at: string } | null }>;
    };
    raw.tasks['FND-090'].status = 'claimed';
    raw.tasks['FND-090'].claim = { agent: 'worker-industry', at: new Date().toISOString() };
    writeFileSync(path.join(legacy, '.agents', 'board', 'state.json'), `${JSON.stringify(raw, null, 2)}\n`);
    const legacyErrors = validate(loadCards(makeCtx(legacy)), loadState(makeCtx(legacy))).errors;
    expect(legacyErrors.filter((error) => error.includes('unknown agent') || error.includes('State: agent'))).toEqual([]);
    expect(quiet(() => run(legacy, ['note', 'FND-090', '--agent', 'worker-industry', '--note', 'legacy checkpoint']))).toBe(0);
    expect(quiet(() => run(legacy, ['now', '--agent', 'advisor', '--note', 'Legacy audit line']))).toBe(0);
    expect(quiet(() => run(legacy, ['submit', 'FND-090', '--agent', 'worker-industry', '--note', 'legacy claim; check pass']))).toBe(0);
    expect(readState(legacy).tasks['FND-090'].status).toBe('accepted');
  });

  test('unknown agent names are rejected on board writes and unknown claim owners fail verify', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    const unknown = 'taskmaster-9';

    // add rejects an unknown --agent name.
    expect(() => quiet(() => run(dir, ['add', '--id', 'AUD-901', '--title', 'Agent name check', '--stage', '1', '--lane', 'audio', '--size', 'S', '--write', 'src/audio/agentNameCheck.ts', '--accept', 'Works', '--agent', unknown]))).toThrow(/Unknown agent/);

    // note (check-in and task note), park, submit, accept and release reject it too.
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-1']))).toBe(0);
    expect(() => quiet(() => run(dir, ['note', '--agent', unknown, '--note', 'typo name']))).toThrow(/Unknown agent/);
    expect(() => quiet(() => run(dir, ['note', 'FND-090', '--agent', unknown, '--note', 'typo name']))).toThrow(/Unknown agent/);
    expect(() => quiet(() => run(dir, ['park', 'FND-090', '--agent', unknown, '--note', 'typo name']))).toThrow(/Unknown agent/);
    expect(() => quiet(() => run(dir, ['submit', 'FND-090', '--agent', unknown, '--note', 'pass']))).toThrow(/Unknown agent/);
    expect(() => quiet(() => run(dir, ['accept', 'FND-090', '--agent', unknown, '--note', 'pass']))).toThrow(/Unknown agent/);
    expect(() => quiet(() => run(dir, ['release', 'FND-090', '--agent', unknown]))).toThrow(/Unknown agent/);
    expect(readState(dir).tasks['FND-090'].status).toBe('claimed');

    // A known owner submits; reopen rejects the unknown name and the card stays accepted.
    expect(quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-1', '--note', 'pass']))).toBe(0);
    expect(() => quiet(() => run(dir, ['reopen', 'FND-090', '--agent', unknown, '--note', 'why']))).toThrow(/Unknown agent/);
    expect(readState(dir).tasks['FND-090'].status).toBe('accepted');
    expect(validate(loadCards(makeCtx(dir)), loadState(makeCtx(dir))).errors).toEqual([]);

    // Legacy names still work for notes, accepts and submitting an existing legacy claim.
    const legacy = miniBoard({ 'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts') });
    expect(quiet(() => run(legacy, ['status']))).toBe(0);
    const raw = readState(legacy) as unknown as {
      tasks: Record<string, { status: string; claim: { agent: string; at: string } | null }>;
    };
    raw.tasks['FND-090'].status = 'claimed';
    raw.tasks['FND-090'].claim = { agent: 'worker-industry', at: new Date().toISOString() };
    writeFileSync(path.join(legacy, '.agents', 'board', 'state.json'), `${JSON.stringify(raw, null, 2)}\n`);
    expect(quiet(() => run(legacy, ['note', 'FND-090', '--agent', 'worker-industry', '--note', 'legacy checkpoint']))).toBe(0);
    expect(quiet(() => run(legacy, ['accept', 'FND-090', '--agent', 'advisor', '--note', 'legacy accept; check pass']))).toBe(0);
    expect(readState(legacy).tasks['FND-090'].status).toBe('accepted');

    // verify reports a claim owner that is not a known agent name.
    const bad = tempBoard(testCards());
    expect(quiet(() => run(bad, ['status']))).toBe(0);
    const badRaw = readState(bad) as unknown as {
      tasks: Record<string, { status: string; claim: { agent: string; at: string } | null }>;
    };
    badRaw.tasks['FND-090'].status = 'claimed';
    badRaw.tasks['FND-090'].claim = { agent: unknown, at: new Date().toISOString() };
    writeFileSync(path.join(bad, '.agents', 'board', 'state.json'), `${JSON.stringify(badRaw, null, 2)}\n`);
    const { errors } = validate(loadCards(makeCtx(bad)), loadState(makeCtx(bad)));
    expect(errors.some((error) => error.includes('claim for FND-090 has unknown agent taskmaster-9'))).toBe(true);
  }, 30_000);

  test('roster and swarm commands list the 32-agent structure and live state', () => {
    const dir = miniBoard({
      'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts'),
      'AUD-090': cardText('AUD-090', 'audio', 'src/audio/a.ts'),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(AGENT_IDS).toHaveLength(32);
    expect(ROSTER_AGENTS).toHaveLength(32);
    expect(CHAT_GROUPS).toHaveLength(8);
    expect(CHAT_GROUPS.map((group) => group.agents.length)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
    expect(CHAT_GROUPS.map((group) => group.label)).toEqual([
      'Taskmaster 1',
      'Taskmaster 2',
      'Worker Swarm 1',
      'Worker Swarm 2',
      'Worker Swarm 3',
      'Worker Swarm 4',
      'Worker Swarm 5',
      'Worker Swarm 6',
    ]);
    expect(CHAT_GROUPS[0].agents.map((agent) => agent.id)).toEqual(['taskmaster-1', 'taskmaster-2', 'taskmaster-3', 'taskmaster-4']);
    expect(CHAT_GROUPS[1].agents.map((agent) => agent.id)).toEqual(['taskmaster-5', 'taskmaster-6', 'taskmaster-7', 'taskmaster-8']);
    expect(CHAT_GROUPS[2].agents.map((agent) => agent.id)).toEqual(['worker-1', 'worker-2', 'worker-3', 'worker-4']);
    expect(CHAT_GROUPS[6].agents.map((agent) => agent.id)).toEqual(['worker-17', 'worker-18', 'worker-19', 'worker-20']);
    expect(CHAT_GROUPS[7].agents.map((agent) => agent.id)).toEqual(['worker-21', 'worker-22', 'worker-23', 'worker-24']);

    const rosterText = captureConsole(() => run(dir, ['roster']));
    expect(rosterText).toContain('32 agents in 8 chats');
    expect(rosterText).toContain('Chat 1: Taskmaster 1');
    expect(rosterText).toContain('Chat 2: Taskmaster 2');
    expect(rosterText).toContain('Chat 3: Worker Swarm 1');
    expect(rosterText).toContain('Chat 8: Worker Swarm 6');
    expect(rosterText).toContain('taskmaster-1');
    expect(rosterText).toContain('taskmaster-5');
    expect(rosterText).toContain('worker-20');
    expect(rosterText).toContain('worker-24');
    expect(rosterText).toContain(LEGACY_AGENT_IDS.join(', '));
    const rosterJson = JSON.parse(captureConsole(() => run(dir, ['roster', '--json']))) as { total: number; chats: Array<{ chat: number; label: string; agents: Array<{ id: string }> }>; legacy: string[] };
    expect(rosterJson.total).toBe(32);
    expect(rosterJson.chats).toHaveLength(8);
    expect(rosterJson.chats.map((group) => group.label)).toEqual(['Taskmaster 1', 'Taskmaster 2', 'Worker Swarm 1', 'Worker Swarm 2', 'Worker Swarm 3', 'Worker Swarm 4', 'Worker Swarm 5', 'Worker Swarm 6']);
    expect(rosterJson.chats[1].agents.map((agent) => agent.id)).toEqual(['taskmaster-5', 'taskmaster-6', 'taskmaster-7', 'taskmaster-8']);
    expect(rosterJson.chats[2].agents).toHaveLength(4);
    expect(rosterJson.chats[6].agents.map((agent) => agent.id)).toEqual(['worker-17', 'worker-18', 'worker-19', 'worker-20']);
    expect(rosterJson.chats[7].agents.map((agent) => agent.id)).toEqual(['worker-21', 'worker-22', 'worker-23', 'worker-24']);
    expect(rosterJson.legacy).toEqual(LEGACY_AGENT_IDS);

    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2']))).toBe(0);
    expect(quiet(() => run(dir, ['now', '--agent', 'taskmaster-1', '--note', 'Reviewing ready queue']))).toBe(0);
    expect(quiet(() => run(dir, ['now', '--agent', 'taskmaster-5', '--note', 'Checking integration queue']))).toBe(0);
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-7', '--note', 'Planning cleanup chunks']))).toBe(0);
    const swarmText = captureConsole(() => run(dir, ['swarm']));
    expect(swarmText).toContain('Swarm: 32 agents in 8 chats');
    expect(swarmText).toContain('Chat 1: Taskmaster 1');
    expect(swarmText).toContain('Chat 2: Taskmaster 2');
    expect(swarmText).toContain('Chat 3: Worker Swarm 1');
    expect(swarmText).toContain('Chat 8: Worker Swarm 6');
    expect(swarmText).toContain('AUD-090 Test card AUD-090');
    expect(swarmText).toContain('Reviewing ready queue');
    expect(swarmText).toContain('Checking integration queue');
    expect(swarmText).toContain('Planning cleanup chunks');
    const swarm = JSON.parse(captureConsole(() => run(dir, ['swarm', '--json']))) as {
      counts: { total: number; working: number; idle: number; parked: number; stalled: number };
      chats: Array<{ chat: number; agents: Array<{ id: string; status: string; card: string | null; live: string | null; stalled: boolean }> }>;
    };
    expect(swarm.counts.total).toBe(32);
    expect(swarm.counts.working).toBe(4);
    expect(swarm.counts.idle).toBe(28);
    expect(swarm.chats[2].agents.find((agent) => agent.id === 'worker-2')!.card).toBe('AUD-090');
    expect(swarm.chats[0].agents.find((agent) => agent.id === 'taskmaster-1')!.live).toBe('Reviewing ready queue');
    expect(swarm.chats[1].agents.find((agent) => agent.id === 'taskmaster-5')!.live).toBe('Checking integration queue');
    expect(swarm.chats[6].agents.find((agent) => agent.id === 'worker-20')!.status).toBe('idle');
    expect(swarm.chats[7].agents.find((agent) => agent.id === 'worker-24')!.status).toBe('idle');

    // A working agent with no new step for 10 minutes or more shows as stalled.
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-7']))).toBe(0);
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const old = new Date(Date.now() - 50 * 60 * 1000).toISOString();
    const raw2 = JSON.parse(readFileSync(statePath, 'utf8')) as {
      tasks: Record<string, { claim: { at: string } | null; history: Array<{ at: string }> }>;
    };
    raw2.tasks['FND-090'].claim!.at = old;
    for (const entry of raw2.tasks['FND-090'].history) entry.at = old;
    writeFileSync(statePath, `${JSON.stringify(raw2, null, 2)}\n`);
    const stalled = JSON.parse(captureConsole(() => run(dir, ['swarm', '--json']))) as { counts: { stalled: number } };
    expect(stalled.counts.stalled).toBe(1);
  });

  test('parked claim frees the worker for one more card and keeps its write paths locked', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-1']))).toBe(0);

    // Park needs a reason.
    expect(() => quiet(() => run(dir, ['park', 'FND-090', '--agent', 'worker-1']))).toThrow(/reason/);
    expect(quiet(() => run(dir, ['park', 'FND-090', '--agent', 'worker-1', '--note', 'check fails only in another active claim']))).toBe(0);
    let state = readState(dir) as unknown as { tasks: Record<string, { status: string; claim: { agent: string; parked?: boolean } | null }> };
    expect(state.tasks['FND-090'].status).toBe('claimed');
    expect(state.tasks['FND-090'].claim?.parked).toBe(true);

    // The parked claim does not count as the active claim: worker-1 can take one more card.
    expect(quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'worker-1']))).toBe(0);
    expect(readState(dir).tasks['FND-092'].status).toBe('claimed');
    // A third claim (one active + one parked already held) is refused.
    expect(() => quiet(() => run(dir, ['claim', 'FND-093', '--agent', 'worker-1']))).toThrow(/already holds FND-092/);
    // The parked claim still blocks overlapping write paths for other workers.
    const overlapDir = miniBoard({
      'FND-090': cardText('FND-090', 'foundation', 'src/sim/x.ts'),
      'UI-090': cardText('UI-090', 'ui', 'src/sim/x.ts'),
    });
    expect(quiet(() => run(overlapDir, ['claim', 'FND-090', '--agent', 'worker-1']))).toBe(0);
    expect(quiet(() => run(overlapDir, ['park', 'FND-090', '--agent', 'worker-1', '--note', 'held by other check']))).toBe(0);
    expect(() => quiet(() => run(overlapDir, ['claim', 'UI-090', '--agent', 'worker-4']))).toThrow(/overlap/i);

    // Board verify accepts one active plus one parked claim for the same agent.
    expect(quiet(() => run(dir, ['verify', '--json']))).toBe(0);

    // The parked claim can be submitted when check is green.
    expect(quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-1', '--note', 'bun run check pass; focused tests']))).toBe(0);
    state = readState(dir) as unknown as { tasks: Record<string, { status: string; claim: { agent: string; parked?: boolean } | null }> };
    expect(state.tasks['FND-090'].status).toBe('accepted');
    expect(state.tasks['FND-090'].claim).toBeNull();
  }, 30_000);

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
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-090', '--agent', 'worker-4']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'UI-090', '--agent', 'worker-4', '--note', 'bun run check pass']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-091', '--agent', 'worker-4']))).toBe(0);
    expect(quiet(() => run(dir, ['park', 'UI-091', '--agent', 'worker-4', '--note', 'check fails only in another active claim']))).toBe(0);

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
    expect(claimedCard.claimAgent).toBe('worker-2');
    expect(claimedCard.claimAgentLabel).toBe('Worker 2');
    const parkedCard = data.cards.find((card) => card.id === 'UI-091')!;
    expect(parkedCard.statusLabel).toBe('Parked');
    expect(parkedCard.parked).toBe(true);
    const doneCard = data.cards.find((card) => card.id === 'UI-090')!;
    expect(doneCard.statusLabel).toBe('Done');
    expect(doneCard.acceptedByLabel).toBe('Worker 4');
    // Every roster agent shares the same ready queue; lanes are topic labels only.
    expect(data.readyByAgent).toHaveLength(32);
    expect(data.readyByAgent.find((item) => item.label === 'Taskmaster 1')!.ids).toEqual(['FND-090']);
    expect(data.readyByAgent.find((item) => item.label === 'Taskmaster 5')!.ids).toEqual(['FND-090']);
    expect(data.readyByAgent.find((item) => item.label === 'Worker 16')!.ids).toEqual(['FND-090']);
    expect(data.readyByAgent.find((item) => item.label === 'Worker 20')!.ids).toEqual(['FND-090']);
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
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-1']))).toBe(0);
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
    expect(launcher).toContain('packages\\board\\board-page.ts');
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
    expect(script).toContain('packages\\board\\board-page.ts');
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

  test('live board page data matches board.ts cards, statuses, counts and the shared ready queue', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-1']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'AUD-090', '--agent', 'worker-2', '--note', 'bun run check pass']))).toBe(0);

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
    expect(page.readyByAgent.map((item) => item.label)).toEqual(ROSTER_AGENTS.map((agent) => agent.label));
    for (const item of page.readyByAgent) {
      expect(new Set(item.ids)).toEqual(new Set(readyCards.map((card) => card.id)));
    }
    const statuses = Object.values(state.tasks).map((task) => task.status);
    expect(page.counts.accepted).toBe(statuses.filter((status) => status === 'accepted').length);
    expect(page.counts.ready).toBe(statuses.filter((status) => status === 'ready').length);
    expect(page.counts.claimed).toBe(statuses.filter((status) => status === 'claimed').length);
    expect(page.counts.blocked).toBe(statuses.filter((status) => status === 'blocked').length);
    expect(page.counts.total).toBe(cards.length);
  }, 30_000);

  test('live board page exposes agents, the Taskmaster panel and recent events', () => {
    const dir = miniBoard({
      'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts'),
      'AUD-090': cardText('AUD-090', 'audio', 'tests/audio/AUD-090.test.ts'),
      'UI-090': cardText('UI-090', 'ui', 'tests/ui/UI-090.test.ts'),
      'UI-091': cardText('UI-091', 'ui', 'tests/ui/UI-091.test.ts'),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-090', '--agent', 'worker-4']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'UI-090', '--agent', 'worker-4', '--note', 'bun run check pass']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-091', '--agent', 'worker-4']))).toBe(0);
    expect(quiet(() => run(dir, ['park', 'UI-091', '--agent', 'worker-4', '--note', 'check fails only in another active claim']))).toBe(0);

    const data = buildBoardPageData(dir);
    expect(data.agents.map((agent) => agent.id)).toEqual(ROSTER_AGENTS.map((agent) => agent.id));
    expect(data.agents).toHaveLength(32);
    expect(data.agents[0].name).toBe('Taskmaster 1');
    expect(data.agents[0].chat).toBe(1);
    expect(data.agents[0].kind).toBe('taskmaster');
    expect(data.agents[0].status).toBe('idle');
    expect(data.agents[0].doing).toBeNull();
    const audio = data.agents.find((agent) => agent.id === 'worker-2')!;
    expect(audio.status).toBe('working');
    expect(audio.doing).toBe('Test card AUD-090');
    expect(audio.working.map((item) => item.id)).toEqual(['AUD-090']);
    const graphics = data.agents.find((agent) => agent.id === 'worker-4')!;
    expect(graphics.status).toBe('paused');
    expect(graphics.paused.map((item) => item.id)).toEqual(['UI-091']);
    expect(graphics.doneCount).toBe(1);
    expect(graphics.doneRecent).toBe(1);
    // Project progress counts all cards and accepted cards for every agent; lanes are not owned.
    expect(graphics.categoryTotal).toBe(4);
    expect(graphics.categoryDone).toBe(1);
    expect(audio.categoryTotal).toBe(4);
    expect(audio.categoryDone).toBe(1);
    const systems = data.agents.find((agent) => agent.id === 'worker-1')!;
    expect(systems.status).toBe('idle');
    expect(systems.readyCount).toBe(1);
    expect(systems.categoryTotal).toBe(4);
    expect(systems.categoryDone).toBe(1);
    const industry = data.agents.find((agent) => agent.id === 'worker-3')!;
    expect(industry.categoryTotal).toBe(4);
    expect(industry.categoryDone).toBe(1);
    expect(data.agents[0].categoryTotal).toBe(4);
    expect(data.agents[0].categoryDone).toBe(1);
    for (const agent of data.agents) {
      expect(['working', 'paused', 'idle', 'finished']).toContain(agent.status);
      expect(agent.color).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(data.taskmaster.now).toBeNull();
    expect(data.taskmaster.notes).toEqual([]);
    expect(data.events.some((ev) => ev.kind === 'finished' && ev.cardId === 'UI-090' && ev.agent === 'worker-4')).toBe(true);
    expect(data.events.some((ev) => ev.kind === 'claimed' && ev.cardId === 'AUD-090' && ev.agent === 'worker-2')).toBe(true);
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

    const setOut = captureConsole(() => run(dir, ['now', '--agent', 'worker-2', '--note', '  Making new music tracks and a track picker  ']));
    expect(setOut).toContain('Live line set for worker-2');
    expect(setOut).toContain('Making new music tracks and a track picker');
    let state = readState(dir);
    expect(state.live?.['worker-2'].note).toBe('Making new music tracks and a track picker');
    const since = state.live!['worker-2'].since;
    expect(Number.isFinite(Date.parse(since))).toBe(true);

    // The page shows the worker as working on the special task, not idle; Taskmaster 1 stays idle.
    let data = buildBoardPageData(dir);
    const audio = data.agents.find((agent) => agent.id === 'worker-2')!;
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
    expect(nowJson).toEqual([{ agent: 'worker-2', note: 'Making new music tracks and a track picker', since, at: since }]);
    expect(captureConsole(() => run(dir, ['status']))).toContain('Live now (special tasks):');
    const statusJson = JSON.parse(captureConsole(() => run(dir, ['status', '--json']))) as { live: Array<{ agent: string; note: string; since: string }> };
    expect(statusJson.live).toEqual([{ agent: 'worker-2', note: 'Making new music tracks and a track picker', since, at: since }]);

    // Replace the note.
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Testing the new music tracks']))).toBe(0);
    data = buildBoardPageData(dir);
    expect(data.agents.find((agent) => agent.id === 'worker-2')!.doing).toBe('Testing the new music tracks');

    // A taskmaster posts a live line through the same command.
    expect(quiet(() => run(dir, ['now', '--agent', 'taskmaster-1', '--note', 'Auditing accepted cards']))).toBe(0);
    data = buildBoardPageData(dir);
    const taskmaster = data.agents[0];
    expect(taskmaster.status).toBe('working');
    expect(taskmaster.special).toBe(true);
    expect(taskmaster.doing).toBe('Auditing accepted cards');
    expect(taskmaster.since).toBe(data.taskmaster.since);
    expect(data.taskmaster.now).toBe('Auditing accepted cards');
    expect(data.agents.filter((agent) => agent.status === 'working').length).toBe(2);

    // Clear one line; the other stays.
    expect(captureConsole(() => run(dir, ['now', '--agent', 'worker-2', '--clear']))).toContain('Live line cleared for worker-2');
    state = readState(dir);
    expect(state.live?.['worker-2']).toBeUndefined();
    expect(state.live?.['taskmaster-1']?.note).toBe('Auditing accepted cards');
    expect(quiet(() => run(dir, ['now', '--agent', 'taskmaster-1', '--clear']))).toBe(0);
    state = readState(dir);
    expect(state.live).toBeUndefined();
    data = buildBoardPageData(dir);
    expect(data.taskmaster.now).toBeNull();
    expect(data.agents[0].status).toBe('idle');
    expect(captureConsole(() => run(dir, ['now', '--agent', 'worker-2', '--clear']))).toContain('No live line was set for worker-2');
    expect(quiet(() => run(dir, ['verify', '--json']))).toBe(0);
  }, 30_000);

  test('board now validates input and writes nothing on errors', () => {
    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-nope', '--note', 'Hello']))).toThrow(/Unknown agent/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', '   ']))).toThrow(/empty/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-2']))).toThrow(/Usage/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note']))).toThrow(/Missing note text/);
    expect(() => quiet(() => run(dir, ['now', '--note', 'Hello']))).toThrow(/Missing --agent/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'x'.repeat(LIVE_NOTE_MAX + 1)]))).toThrow(/80 characters or fewer/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'line one\nline two']))).toThrow(/one line/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Hello', '--clear']))).toThrow(/not both/);
    // Failed attempts wrote no live line.
    expect(readState(dir).live).toBeUndefined();
    // The limit itself is allowed.
    const exact = 'x'.repeat(LIVE_NOTE_MAX);
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', exact]))).toBe(0);
    expect(readState(dir).live?.['worker-2'].note).toBe(exact);
    expect(quiet(() => run(dir, ['verify', '--json']))).toBe(0);
  }, 30_000);

  test('a live line wins over a card, a claim clears it, expired lines are hidden and dropped, and taskmaster.json is ignored', () => {
    const dir = tempBoard({ ...testCards(), 'AUD-091': cardText('AUD-091', 'audio', 'tests/audio/AUD-090.test.ts') });
    expect(quiet(() => run(dir, ['status']))).toBe(0);

    // Claiming a card clears the worker's live line; the row shows the card.
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Making new music tracks']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2']))).toBe(0);
    let state = readState(dir);
    expect(state.live).toBeUndefined();
    let data = buildBoardPageData(dir);
    let audio = data.agents.find((agent) => agent.id === 'worker-2')!;
    expect(audio.status).toBe('working');
    expect(audio.special).toBe(false);
    expect(audio.doing).toBe('Test hot-file audio card');
    expect(audio.since).toBeNull();

    // A live line set during a claim wins over the card on the row; the claim itself is unchanged.
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Making new music tracks']))).toBe(0);
    data = buildBoardPageData(dir);
    audio = data.agents.find((agent) => agent.id === 'worker-2')!;
    expect(audio.status).toBe('working');
    expect(audio.special).toBe(true);
    expect(audio.doing).toBe('Making new music tracks');
    expect(audio.working.map((card) => card.id)).toEqual(['AUD-090']);
    expect(readState(dir).tasks['AUD-090'].status).toBe('claimed');

    // Expiry: move the live lines back beyond the lease.
    expect(quiet(() => run(dir, ['now', '--agent', 'advisor', '--note', 'Auditing']))).toBe(0);
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const raw = JSON.parse(readFileSync(statePath, 'utf8')) as { live: Record<string, { note: string; since: string; at?: string }> };
    const old = new Date(Date.now() - LIVE_LEASE_MS - 5000).toISOString();
    for (const line of Object.values(raw.live)) {
      line.since = old;
      line.at = old;
    }
    const rawText = `${JSON.stringify(raw, null, 2)}\n`;
    writeFileSync(statePath, rawText);

    // The read-only page ignores expired lines and does not write the state file.
    data = buildBoardPageData(dir);
    audio = data.agents.find((agent) => agent.id === 'worker-2')!;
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
  }, 30_000);

  test('verify rejects a malformed live line and accepts a valid one', () => {
    const dir = tempBoard(testCards());
    const ctx = makeCtx(dir);
    const cards = loadCards(ctx);
    const state = loadState(ctx, cards);
    state.live = {
      'worker-nope': { note: 'Hello', since: new Date().toISOString() },
      'worker-2': { note: 'x'.repeat(LIVE_NOTE_MAX + 1), since: 'not a date' },
      'advisor': { note: 'two\nlines', since: new Date().toISOString() },
    };
    const { errors } = validate(cards, state);
    expect(errors.some((error) => error.includes('unknown agent worker-nope'))).toBe(true);
    expect(errors.some((error) => error.includes('longer than 80 characters'))).toBe(true);
    expect(errors.some((error) => error.includes('invalid time'))).toBe(true);
    expect(errors.some((error) => error.includes('must be one line'))).toBe(true);
    // A valid live line passes verify.
    const clean = loadState(ctx, cards);
    clean.live = { 'worker-2': { note: 'Making new music tracks', since: new Date().toISOString() } };
    expect(validate(cards, clean).errors).toEqual([]);
  });

  test('live board page HTML is human-friendly, bilingual and safe', () => {
    // One "3D" in the visible page title, no duplicate badge.
    expect(BOARD_PAGE_HTML).toContain('<title>Tycoon 3D - Live board</title>');
    expect(BOARD_PAGE_HTML).toContain('<h1>Tycoon 3D</h1>');
    expect(BOARD_PAGE_HTML).not.toContain('>3D</div>');
    expect(BOARD_PAGE_HTML).not.toContain('Tycoon 3D — Live board');
    // Accessible progress bars for total and per-category progress.
    expect(BOARD_PAGE_HTML).toContain("setAttribute('role', 'progressbar')");
    expect(BOARD_PAGE_HTML).toContain("setAttribute('aria-valuenow'");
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
    // Wide layout, 8-chat swarm strip, progress bars and recent-finished toggles.
    expect(BOARD_PAGE_HTML).not.toContain('The team');
    expect(BOARD_PAGE_HTML).not.toContain('Das Team');
    expect(BOARD_PAGE_HTML).toContain('.shell { width: 100%; max-width: none;');
    expect(BOARD_PAGE_HTML).toContain('.chat-grid { display: grid;');
    expect(BOARD_PAGE_HTML).toContain('grid-template-columns: repeat(4, minmax(0, 1fr));');
    expect(BOARD_PAGE_HTML).toContain('align-items: stretch;');
    expect(BOARD_PAGE_HTML).toContain('.overview-grid .panel-scroll');
    expect(BOARD_PAGE_HTML).toContain('class="swarm-strip"');
    expect(BOARD_PAGE_HTML).toContain('data.chats');
    expect(BOARD_PAGE_HTML).toContain('data.progress');
    expect(BOARD_PAGE_HTML).toContain('byCategory');
    expect(BOARD_PAGE_HTML).toContain("together: 'Together'");
    expect(BOARD_PAGE_HTML).toContain("byCategory: 'By category'");
    expect(BOARD_PAGE_HTML).toContain("together: 'Zusammen'");
    expect(BOARD_PAGE_HTML).toContain("byCategory: 'Nach Kategorie'");
    expect(BOARD_PAGE_HTML).toContain('function progressBar(done, total, label, color)');
    expect(BOARD_PAGE_HTML).toContain('LANE_COLORS');
    expect(BOARD_PAGE_HTML).toContain('function laneColor(lane)');
    expect(BOARD_PAGE_HTML).toContain('--cat-color');
    expect(BOARD_PAGE_HTML).toContain('--chat-color');
    expect(BOARD_PAGE_HTML).toContain('color-mix(');
    expect(BOARD_PAGE_HTML).toContain('function recentPanel(');
    expect(BOARD_PAGE_HTML).toContain('function renderAgentSheet(agentId)');
    expect(BOARD_PAGE_HTML).toContain('function openAgent(agentId)');
    expect(BOARD_PAGE_HTML).toContain('agent.recentNotes');
    expect(BOARD_PAGE_HTML).toContain("doingNow: 'Doing now:'");
    expect(BOARD_PAGE_HTML).toContain("doingNow: 'Macht gerade:'");
    expect(BOARD_PAGE_HTML).toContain("activityTitle: 'Recent activity'");
    expect(BOARD_PAGE_HTML).not.toContain('All-hands mode is ON');
    expect(BOARD_PAGE_HTML).not.toContain('allhands');
    expect(BOARD_PAGE_HTML).toContain("stalledTitle: 'Stall alert'");
    expect(BOARD_PAGE_HTML).toContain("requestsTitle: 'Card requests for review'");
    expect(BOARD_PAGE_HTML).toContain('function renderBanners()');
    expect(BOARD_PAGE_HTML).toContain('function activityFeedEl()');
    expect(BOARD_PAGE_HTML).toContain('function requestsPanel()');
    expect(BOARD_PAGE_HTML).toContain('card.parkedNote');    expect(BOARD_PAGE_HTML).not.toContain('taskmaster.json');
    // The inline script parses.
    const script = BOARD_PAGE_HTML.match(/<script>([\s\S]*)<\/script>/);
    expect(script).not.toBeNull();
    expect(() => new Function(script![1])).not.toThrow();
  });

  test('live page shows shared queue, card requests, parked reasons and stall alerts', () => {
    const dir = miniBoard({
      'FND-090': cardText('FND-090', 'foundation', 'src/sim/a.ts'),
      'AUD-090': cardText('AUD-090', 'audio', 'tests/audio/AUD-090.test.ts'),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    mkdirSync(path.join(dir, 'docs', 'agent-requests'), { recursive: true });
    writeFileSync(
      path.join(dir, 'docs', 'agent-requests', 'worker-5.md'),
      '# Card requests\n\n## 2026-12-18 03:55 UTC — Need live fleet tick\n- Type: gap\n',
      'utf8',
    );

    // Every roster agent sees the full shared ready queue; no all-hands banner is exposed.
    let data = buildBoardPageData(dir);
    expect('allHands' in data).toBe(false);
    expect(data.readyByAgent.every((item) => item.ids.length === 2)).toBe(true);
    expect(data.agents.find((agent) => agent.id === 'worker-3')!.readyCount).toBe(2);
    expect(data.requests).toEqual([
      {
        board: 'worker-5',
        boardLabel: 'Worker 5',
        at: '2026-12-18 03:55 UTC',
        title: 'Need live fleet tick',
        type: 'gap',
      },
    ]);

    // The ready queue stays shared for every roster agent.
    expect(data.readyByAgent.find((item) => item.label === 'Taskmaster 1')!.ids).toEqual(['FND-090', 'AUD-090']);
    expect(data.readyByAgent.find((item) => item.label === 'Worker 1')!.ids).toEqual(['FND-090', 'AUD-090']);
    expect(data.readyByAgent.find((item) => item.label === 'Worker 16')!.ids).toEqual(['FND-090', 'AUD-090']);

    // A parked claim carries its reason to the page.
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'worker-1']))).toBe(0);
    expect(
      quiet(() => run(dir, ['park', 'FND-090', '--agent', 'worker-1', '--note', 'waits for hot file src/sim/a.ts'])),
    ).toBe(0);
    data = buildBoardPageData(dir);
    const parkedCard = data.cards.find((card) => card.id === 'FND-090')!;
    expect(parkedCard.parked).toBe(true);
    expect(parkedCard.parkedNote).toContain('waits for hot file src/sim/a.ts');
    expect(data.agents.find((agent) => agent.id === 'worker-1')!.paused[0].note).toContain('waits for hot file');

    // A claim with no new activity for longer than the stall limit raises an alert.
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2']))).toBe(0);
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
    const audio = data.agents.find((agent) => agent.id === 'worker-2')!;
    expect(audio.status).toBe('working');
    expect(audio.startedAt).toBe(stale);
    expect(audio.stalled).toBe(true);
    expect(data.stalled.map((item) => item.agent)).toEqual(['worker-2']);
    expect(data.stalled[0].doing).toBe('Test card AUD-090');
    expect(data.agents.find((agent) => agent.id === 'worker-1')!.stalled).toBe(false);
    // The read-only page never writes state.
    expect(readFileSync(statePath, 'utf8')).toBe(rawText);

    // A live line shows what the agent is doing now, even while it holds a card.
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Writing the audio test']))).toBe(0);
    expect(quiet(() => run(dir, ['note', 'AUD-090', '--agent', 'worker-2', '--note', 'First step done']))).toBe(0);
    data = buildBoardPageData(dir);
    const liveAudio = data.agents.find((agent) => agent.id === 'worker-2')!;
    expect(liveAudio.liveNote).toBe('Writing the audio test');
    expect(liveAudio.liveSince).toBeTruthy();
    expect(liveAudio.doing).toBe('Writing the audio test');
    expect(liveAudio.working.map((card) => card.id)).toEqual(['AUD-090']);
    expect(liveAudio.recentNotes[0].note).toBe('First step done');
    expect(data.agents.find((agent) => agent.id === 'worker-1')!.recentNotes.some((note) => note.note.includes('waits for hot file'))).toBe(true);
  });
});

describe('chat lead names', () => {
  test('lead-1..lead-8 exist as live-line names only and never claim cards', () => {
    expect(LEAD_IDS).toEqual(['lead-1', 'lead-2', 'lead-3', 'lead-4', 'lead-5', 'lead-6', 'lead-7', 'lead-8']);
    expect(LEAD_AGENTS.map((lead) => lead.label)).toEqual([
      'Taskmaster 1 (lead)',
      'Taskmaster 2 (lead)',
      'Worker Swarm 1 (lead)',
      'Worker Swarm 2 (lead)',
      'Worker Swarm 3 (lead)',
      'Worker Swarm 4 (lead)',
      'Worker Swarm 5 (lead)',
      'Worker Swarm 6 (lead)',
    ]);
    expect(AGENT_IDS).toHaveLength(32);
    expect(ROSTER_AGENTS).toHaveLength(32);
    for (const lead of LEAD_AGENTS) {
      expect(isLeadAgent(lead.id)).toBe(true);
      expect(isKnownAgent(lead.id)).toBe(true);
      expect(isRosterAgent(lead.id)).toBe(false);
      expect(lead.chat).toBeGreaterThanOrEqual(1);
      expect(lead.chat).toBeLessThanOrEqual(8);
      expect(lead.color).toBe(CHAT_GROUPS.find((group) => group.chat === lead.chat)!.agents[0].color);
      expect(agentLabel(lead.id)).toBe(lead.label);
    }
    expect(isLeadAgent('worker-1')).toBe(false);
    expect(isKnownAgent('lead-9')).toBe(false);

    const dir = tempBoard(testCards());
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    const rosterText = captureConsole(() => run(dir, ['roster']));
    expect(rosterText).toContain('32 agents in 8 chats');
    expect(rosterText).toContain('Chat leads (live lines and activity only, no card claims)');
    expect(rosterText).toContain('lead-1');
    expect(rosterText).toContain('lead-8');
    expect(rosterText).toContain('Taskmaster 2 (lead)');
    const rosterJson = JSON.parse(captureConsole(() => run(dir, ['roster', '--json']))) as {
      total: number;
      leads: Array<{ id: string; label: string }>;
    };
    expect(rosterJson.total).toBe(32);
    expect(rosterJson.leads.map((lead) => lead.id)).toEqual(LEAD_IDS);

    // A lead name cannot claim a card or use next as if it could.
    expect(() => quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'lead-2']))).toThrow(/chat lead name and cannot claim cards/);
    expect(() => quiet(() => run(dir, ['next', '--agent', 'lead-2']))).toThrow(/chat lead name and cannot claim cards/);
    expect(readState(dir).tasks['FND-090'].status).toBe('ready');
  }, 30_000);

  test('board now --lead sets and clears a lead live line and records activity', () => {
    const dir = tempBoard(testCards());
    const t0 = Date.now() - 60_000;
    expect(quiet(() => run(dir, ['status'], { now: () => t0 }))).toBe(0);

    const out = captureConsole(() => {
      run(dir, ['now', '--lead', '2', '--note', 'Talking to the user about the board'], { now: () => t0 });
    });
    expect(out).toContain('Live line set for lead-2: Talking to the user about the board');
    expect(out).toContain('bun run board now --lead 2 --clear');
    type ExtraState = StateView & { activity?: Record<string, { at: string; kind: string; doing: string; cardId?: string }> };
    let state = readState(dir) as ExtraState;
    expect(state.live?.['lead-2']).toMatchObject({ note: 'Talking to the user about the board' });
    expect(state.activity?.['lead-2']).toMatchObject({ kind: 'live', doing: 'Talking to the user about the board' });

    // --card links a card to the lead line.
    expect(quiet(() => run(dir, ['now', '--lead', '2', '--note', 'Coordinating FND-090', '--card', 'FND-090'], { now: () => t0 + 1000 }))).toBe(0);
    expect(readState(dir).live?.['lead-2']).toMatchObject({ note: 'Coordinating FND-090', cardId: 'FND-090' });

    // The snapshot command and --json list lead lines too.
    const listed = JSON.parse(captureConsole(() => run(dir, ['now', '--json'], { now: () => t0 + 2000 }))) as Array<{ agent: string; note: string; cardId?: string }>;
    expect(listed.find((entry) => entry.agent === 'lead-2')).toMatchObject({ note: 'Coordinating FND-090', cardId: 'FND-090' });
    const listedText = captureConsole(() => run(dir, ['now'], { now: () => t0 + 2000 }));
    expect(listedText).toContain('lead-2');
    expect(listedText).toContain('Coordinating FND-090');

    // heartbeat --lead refreshes the update time and keeps the line start; --agent lead-3 works the same way.
    expect(quiet(() => run(dir, ['heartbeat', '--lead', '2'], { now: () => t0 + 3000 }))).toBe(0);
    state = readState(dir) as ExtraState;
    expect(state.live?.['lead-2'].since).toBe(new Date(t0 + 1000).toISOString());
    expect(state.live?.['lead-2'].at).toBe(new Date(t0 + 3000).toISOString());
    expect(state.activity?.['lead-2'].at).toBe(new Date(t0 + 3000).toISOString());
    expect(quiet(() => run(dir, ['heartbeat', '--lead', '2', '--note', 'Reviewing the patch'], { now: () => t0 + 4000 }))).toBe(0);
    expect(readState(dir).live?.['lead-2'].note).toBe('Reviewing the patch');
    expect(quiet(() => run(dir, ['now', '--agent', 'lead-3', '--note', 'Adding cards'], { now: () => t0 + 5000 }))).toBe(0);
    expect(readState(dir).live?.['lead-3'].note).toBe('Adding cards');

    // --lead is exclusive with --agent and --chat, and the chat number must be 1..8.
    expect(() => quiet(() => run(dir, ['now', '--lead', '2', '--agent', 'worker-1', '--note', 'x']))).toThrow(/not both/);
    expect(() => quiet(() => run(dir, ['now', '--lead', '2', '--chat', '2', '--note', 'x']))).toThrow(/not both/);
    expect(() => quiet(() => run(dir, ['now', '--lead', '9', '--note', 'x']))).toThrow(/Use a chat number from 1 to 8/);
    expect(() => quiet(() => run(dir, ['now', '--lead', 'foo', '--note', 'x']))).toThrow(/Use a chat number from 1 to 8/);
    expect(() => quiet(() => run(dir, ['now', '--lead', '2']))).toThrow(/Usage/);
    expect(() => quiet(() => run(dir, ['heartbeat', '--lead', '2', '--agent', 'worker-1']))).toThrow(/not both/);

    // Clear removes only that lead line.
    const cleared = captureConsole(() => run(dir, ['now', '--lead', '2', '--clear'], { now: () => t0 + 6000 }));
    expect(cleared).toContain('Live line cleared for lead-2.');
    expect(readState(dir).live?.['lead-2']).toBeUndefined();
    expect(readState(dir).live?.['lead-3'].note).toBe('Adding cards');
    expect(captureConsole(() => run(dir, ['now', '--lead', '2', '--clear']))).toContain('No live line was set for lead-2.');
    expect(quiet(() => run(dir, ['verify', '--json']))).toBe(0);
  }, 30_000);

  test('lead live lines expire after 15 minutes, show in swarm, and verify flags a lead claim', () => {
    const dir = tempBoard(testCards());
    const t0 = Date.now() - 60 * 60 * 1000;
    expect(quiet(() => run(dir, ['status'], { now: () => t0 }))).toBe(0);
    expect(quiet(() => run(dir, ['now', '--lead', '2', '--note', 'Planning the cards'], { now: () => t0 }))).toBe(0);

    type SwarmJson = {
      counts: { total: number; working: number };
      leads: { working: number; idle: number };
      chats: Array<{
        chat: number;
        lead: { id: string; label: string; status: string; stalled: boolean; live: string | null; plainDoing: string | null; since: string | null; age: string | null; lastSeenAt: string | null };
      }>;
    };
    const working = JSON.parse(captureConsole(() => run(dir, ['swarm', '--json'], { now: () => t0 + 5 * 60 * 1000 }))) as SwarmJson;
    expect(working.chats[1].lead).toMatchObject({
      id: 'lead-2',
      label: 'Taskmaster 2 (lead)',
      status: 'working',
      stalled: false,
      live: 'Planning the cards',
      plainDoing: 'Planning the cards',
      age: '5m',
    });
    expect(working.chats[1].lead.since).toBe(new Date(t0).toISOString());
    expect(working.leads).toEqual({ working: 1, idle: 7, stalled: 0 });
    expect(working.counts.total).toBe(32);
    expect(working.counts.working).toBe(0);
    const workingText = captureConsole(() => run(dir, ['swarm'], { now: () => t0 + 5 * 60 * 1000 }));
    expect(workingText).toContain('Swarm: 32 agents in 8 chats');
    expect(workingText).toContain('leads working 1');
    expect(workingText).toContain('Lead');
    expect(workingText).toContain('lead-2');
    expect(workingText).toContain('Planning the cards');

    // After 15 minutes the line is stale: idle with last seen, and the next load drops it.
    const stale = JSON.parse(captureConsole(() => run(dir, ['swarm', '--json'], { now: () => t0 + 16 * 60 * 1000 }))) as SwarmJson;
    expect(stale.chats[1].lead.status).toBe('idle');
    expect(stale.chats[1].lead.live).toBeNull();
    expect(stale.chats[1].lead.plainDoing).toBe('Planning the cards');
    expect(stale.chats[1].lead.lastSeenAt).toBe(new Date(t0).toISOString());
    expect(stale.chats[1].lead.age).toBe('16m');
    expect(stale.leads).toEqual({ working: 0, idle: 8, stalled: 0 });
    expect(readState(dir).live).toBeUndefined();
    expect(quiet(() => run(dir, ['verify', '--json'], { now: () => t0 + 17 * 60 * 1000 }))).toBe(0);

    // A claim owned by a lead name fails verify.
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const rawState = JSON.parse(readFileSync(statePath, 'utf8')) as {
      tasks: Record<string, { status: string; claim: { agent: string; at: string } | null }>;
    };
    rawState.tasks['FND-090'].status = 'claimed';
    rawState.tasks['FND-090'].claim = { agent: 'lead-2', at: new Date().toISOString() };
    writeFileSync(statePath, `${JSON.stringify(rawState, null, 2)}\n`);
    const { errors } = validate(loadCards(makeCtx(dir)), loadState(makeCtx(dir)));
    expect(errors.some((error) => error.includes('has chat lead name lead-2'))).toBe(true);
  }, 30_000);
});
