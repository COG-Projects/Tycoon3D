import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACCOUNTS,
  ACCOUNT_GROUPS,
  ACTIVE_SLOT_LEASE_MS,
  AGENT_IDS,
  CLAIM_LEASE_MS,
  LEGACY_AGENT_IDS,
  LIVE_LEASE_MS,
  LIVE_NOTE_MAX,
  ROSTER_AGENTS,
  activeSlotEntries,
  extractPrUrl,
  isKnownAgent,
  isTitleRepeatingText,
  isLeadAgent,
  isRosterAgent,
  loadCards,
  loadState,
  makeCtx,
  run,
  validate,
  withCapturedOutput,
} from '../../packages/board/board';
import { buildAccountRoster, ACCOUNTS as ROSTER_ACCOUNTS } from '../../packages/board/roster';
import { initState } from '../../packages/board/state';
import {
  BOARD_PAGE_HTML,
  DEFAULT_BOARD_PAGE_PORT,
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
const T0 = Date.parse('2026-12-19T10:00:00.000Z');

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

function miniBoard(cards: Record<string, string>, state?: unknown): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-board-mini-'));
  temps.push(dir);
  const backlog = path.join(dir, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  for (const [id, card] of Object.entries(cards)) writeFileSync(path.join(backlog, `${id}.md`), card, 'utf8');
  if (state !== undefined) {
    mkdirSync(path.join(dir, '.agents', 'board'), { recursive: true });
    writeFileSync(path.join(dir, '.agents', 'board', 'state.json'), typeof state === 'string' ? state : JSON.stringify(state, null, 2), 'utf8');
  } else {
    const ctx = makeCtx(dir);
    writeState(dir, initState(ctx, loadCards(ctx)));
  }
  return dir;
}

function tempBoard(extraCards: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-board-'));
  temps.push(dir);
  const backlog = path.join(dir, 'docs', 'backlog');
  cpSync(path.join(ROOT, 'docs', 'backlog'), backlog, { recursive: true });
  for (const [id, card] of Object.entries(extraCards)) writeFileSync(path.join(backlog, `${id}.md`), card, 'utf8');
  return dir;
}

function cardText(id: string, lane: string, writePath: string, deps: string[] = [], stage = 1, title = `Test card ${id}`): string {
  return [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    `stage: ${stage}`,
    `lane: ${lane}`,
    'size: S',
    'planned: false',
    deps.length > 0 ? `deps: [${deps.join(', ')}]` : 'deps: []',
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
    `Workers need a reliable fixture for ${id} so board behaviour tests can run without relying on the real project backlog or state files.`,
    '',
    '## Test command',
    '',
    '`bun test tests/scripts/board.test.ts`',
    '',
  ].join('\n');
}

function testCards(): Record<string, string> {
  return {
    'FND-090': cardText('FND-090', 'foundation', 'src/sim/testGate.ts', [], 0, 'Test gate card'),
    'FND-091': cardText('FND-091', 'foundation', 'tests/sim/testDep.test.ts', ['FND-090'], 0, 'Test dependent on FND-090'),
    'FND-092': cardText('FND-092', 'foundation', 'src/sim/testSecond.ts', [], 0, 'Test second foundation card'),
    'FND-093': cardText('FND-093', 'foundation', 'src/sim/testThird.ts', [], 0, 'Test third foundation card'),
    'FND-094': cardText('FND-094', 'foundation', 'src/sim/testFourth.ts', [], 0, 'Test fourth foundation card'),
    'FND-095': cardText('FND-095', 'foundation', 'src/sim/testFifth.ts', [], 0, 'Test fifth foundation card'),
  };
}

function readState(dir: string): any {
  const file = path.join(dir, '.agents', 'board', 'state.json');
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeState(dir: string, state: unknown): void {
  mkdirSync(path.join(dir, '.agents', 'board'), { recursive: true });
  const text = typeof state === 'string' ? state : JSON.stringify(state, null, 2);
  writeFileSync(path.join(dir, '.agents', 'board', 'state.json'), text, 'utf8');
}

function jsonRun(dir: string, argv: string[], now = () => T0): any {
  let out = '';
  const log = console.log;
  console.log = (...args: unknown[]) => {
    out += args.map(String).join(' ') + '\n';
  };
  try {
    run(dir, argv, { now });
  } finally {
    console.log = log;
  }
  return JSON.parse(out);
}

describe('account roster', () => {
  test('2 accounts, 7 slots each (2 taskmasters + 5 agents), max 5 active chats', () => {
    expect(ROSTER_AGENTS.length).toBe(14);
    expect(ACCOUNTS.length).toBe(2);
    expect(ACCOUNT_GROUPS.map((group) => group.account)).toEqual(['a', 'b']);
    for (const group of ACCOUNT_GROUPS) {
      expect(group.agents.length).toBe(7);
      expect(group.taskmasters.map((agent) => agent.id)).toEqual([`taskmaster-${group.account}1`, `taskmaster-${group.account}2`]);
      expect(group.agents.filter((agent) => agent.role === 'agent').map((agent) => agent.id)).toEqual([
        `agent-${group.account}1`, `agent-${group.account}2`, `agent-${group.account}3`, `agent-${group.account}4`, `agent-${group.account}5`,
      ]);
      expect(group.maxActiveChats).toBe(5);
    }
    expect(AGENT_IDS).toEqual(['agent-a1', 'agent-a2', 'agent-a3', 'agent-a4', 'agent-a5', 'agent-b1', 'agent-b2', 'agent-b3', 'agent-b4', 'agent-b5']);
    expect(ROSTER_AGENTS.every((agent) => isRosterAgent(agent.id))).toBe(true);
    expect(isRosterAgent('worker-1')).toBe(false);
    expect(isRosterAgent('taskmaster-1')).toBe(false);
    expect(isRosterAgent('lead-1')).toBe(false);
    expect(isRosterAgent('advisor')).toBe(false);
    for (const legacy of ['taskmaster-1', 'taskmaster-8', 'worker-1', 'worker-24', 'lead-1', 'lead-8', 'advisor', 'worker-systems', 'worker-audio', 'worker-industry', 'worker-graphics', 'worker-fleet']) {
      expect(LEGACY_AGENT_IDS).toContain(legacy);
      expect(isKnownAgent(legacy)).toBe(true);
      expect(isRosterAgent(legacy)).toBe(false);
    }
    expect(isLeadAgent('lead-3')).toBe(true);
    expect(isLeadAgent('agent-a1')).toBe(false);
  });

  test('future accounts are added by config only', () => {
    const built = buildAccountRoster([
      ...ROSTER_ACCOUNTS,
      { id: 'c', label: 'Account C', color: '#ff00aa', taskmasterSlots: 2, agentSlots: 5, maxActiveChats: 5 },
    ]);
    expect(built.groups.length).toBe(3);
    expect(built.agents.length).toBe(21);
    expect(built.agents.some((agent) => agent.id === 'agent-c5')).toBe(true);
    expect(built.groups[2].label).toBe('Account C');
  });

  test('roster command lists accounts, limits and legacy note', () => {
    const data = jsonRun(miniBoard(testCards()), ['roster', '--json']);
    expect(data.total).toBe(14);
    expect(data.accounts.length).toBe(2);
    expect(data.accounts[0].account).toBe('a');
    expect(data.accounts[0].taskmasters.length).toBe(2);
    expect(data.accounts[0].agents.length).toBe(5);
    expect(data.accounts[0].maxActiveChats).toBe(5);
    expect(data.limits.maxActiveChatsPerAccount).toBe(5);
    expect(data.legacy).toContain('worker-1');
    let text = '';
    const log = console.log;
    console.log = (...args: unknown[]) => { text += args.join(' ') + '\n'; };
    try { run(miniBoard(testCards()), ['roster']); } finally { console.log = log; }
    expect(text).toContain('14 slots on 2 accounts');
    expect(text).toContain('max 5 active chats per account');
    expect(text).toContain('agent-a1');
  });
});

describe('claims, submit and PR URL', () => {
  test('agent claims, submits for review with PR URL and head SHA, and only merge acceptance unblocks the dependent', () => {
    const dir = miniBoard(testCards());
    expect(quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 }))).toBe(0);
    expect(readState(dir).tasks['FND-090'].status).toBe('claimed');
    let out = '';
    const log = console.log;
    console.log = (...args: unknown[]) => { out += args.join(' ') + '\n'; };
    try {
      run(dir, ['submit', 'FND-090', '--agent', 'agent-a1', '--note', 'bun test tests/sim pass', '--pr', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/42', '--head-sha', 'abc1234'], { now: () => T0 + 60_000 });
    } finally { console.log = log; }
    let state = readState(dir);
    expect(state.tasks['FND-090'].status).toBe('in_review');
    expect(state.tasks['FND-090'].claim).toBeNull();
    expect(state.tasks['FND-090'].submittedBy).toBe('agent-a1');
    expect(state.tasks['FND-090'].headSha).toBe('abc1234');
    expect(state.tasks['FND-090'].prUrl).toBe('https://github.com/CrimsonOnGit/Tycoon3D/pull/42');
    expect(state.tasks['FND-091'].status).toBe('blocked');
    expect(out).toContain('PR: https://github.com/CrimsonOnGit/Tycoon3D/pull/42');
    expect(out).not.toContain('Chat 1');
    quiet(() => run(dir, ['accept', 'FND-090', '--agent', 'taskmaster-a1', '--note', 'reviewed', '--merge-commit', 'deadbeef', '--merged-at', new Date(T0 + 120_000).toISOString()], { now: () => T0 + 120_000 }));
    state = readState(dir);
    expect(state.tasks['FND-090'].status).toBe('accepted');
    expect(state.tasks['FND-090'].acceptedBy).toBe('taskmaster-a1');
    expect(state.tasks['FND-091'].status).toBe('ready');
  });

  test('submit requires an explicit PR URL and commit head SHA', () => {
    expect(extractPrUrl('done https://github.com/Owner/Repo/pull/1234 ok')).toBe('https://github.com/Owner/Repo/pull/1234');
    expect(extractPrUrl('no link here')).toBeNull();
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'agent-b2'], { now: () => T0 }));
    expect(() => quiet(() => run(dir, ['submit', 'FND-092', '--agent', 'agent-b2', '--note', 'tests green https://github.com/Owner/Repo/pull/7'], { now: () => T0 + 1 }))).toThrow(/--pr/);
    expect(() => quiet(() => run(dir, ['submit', 'FND-092', '--agent', 'agent-b2', '--note', 'tests green', '--pr', 'https://github.com/Owner/Repo/pull/7'], { now: () => T0 + 1 }))).toThrow(/--head-sha/);
    quiet(() => run(dir, ['submit', 'FND-092', '--agent', 'agent-b2', '--note', 'tests green', '--pr', 'https://github.com/Owner/Repo/pull/7', '--head-sha', 'abc1234'], { now: () => T0 + 1 }));
    expect(readState(dir).tasks['FND-092'].prUrl).toBe('https://github.com/Owner/Repo/pull/7');
  });

  test('old names cannot claim, set live lines, heartbeat or open slots', () => {
    const dir = miniBoard(testCards());
    for (const legacy of ['worker-1', 'worker-systems', 'taskmaster-1', 'lead-1', 'advisor']) {
      expect(() => quiet(() => run(dir, ['claim', 'FND-090', '--agent', legacy]))).toThrow(/cannot claim|old lead|legacy|history/i);
      expect(() => quiet(() => run(dir, ['now', '--agent', legacy, '--note', 'hello']))).toThrow(/old lead|legacy|history/i);
      expect(() => quiet(() => run(dir, ['heartbeat', '--agent', legacy, '--note', 'hello']))).toThrow(/old lead|legacy|history/i);
      expect(() => quiet(() => run(dir, ['open', '--agent', legacy]))).toThrow(/old lead|legacy|history/i);
    }
    expect(() => quiet(() => run(dir, ['now', '--agent', 'agent-a1', '--lead', '1', '--note', 'x']))).toThrow(/lead\/swarm commands are gone/);
    expect(() => quiet(() => run(dir, ['now', '--agent', 'agent-a1', '--chat', '1', '--note', 'x']))).toThrow(/lead\/swarm commands are gone/);
    const stateFile = path.join(dir, '.agents', 'board', 'state.json');
    if (existsSync(stateFile)) {
      const state = readState(dir);
      expect(Object.keys(state.live ?? {})).toEqual([]);
      expect(state.activeSlots).toBeUndefined();
      expect(Object.values(state.tasks ?? {}).every((task: any) => task.status !== 'claimed')).toBe(true);
    }
  });

  test('legacy history claims can still submit and unknown agents are rejected', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 }));
    const state = readState(dir);
    state.tasks['FND-090'].claim.agent = 'worker-systems';
    state.tasks['FND-090'].history.push({ at: new Date(T0).toISOString(), event: 'claimed', agent: 'worker-systems', note: '' });
    writeState(dir, state);
    quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'worker-systems', '--note', 'legacy evidence', '--pr', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/4', '--head-sha', 'abc1234'], { now: () => T0 + 1000 }));
    expect(readState(dir).tasks['FND-090'].status).toBe('in_review');
    expect(() => quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'nobody-9']))).toThrow(/Unknown agent/);
    const bad = readState(dir);
    bad.tasks['FND-091'].status = 'claimed';
    bad.tasks['FND-091'].claim = { agent: 'ghost-1', at: new Date(T0).toISOString(), parked: false };
    writeState(dir, bad);
    const ctxFresh = makeCtx(dir, undefined, () => T0 + 1000);
    const result = validate(loadCards(ctxFresh), loadState(ctxFresh));
    expect(result.errors.some((message) => /claim for .* has unknown agent/i.test(message))).toBe(true);
  });

  test('board next/status expose all 10 agent slots and unlock-first order', () => {
    const dir = miniBoard(testCards());
    const next = quiet(() => withCapturedOutput({}, () => {
      run(dir, ['next', '--agent', 'agent-b3'], { now: () => T0 });
    }));
    expect(next).toContain('claimable for agent-b3');
    const status = jsonRun(dir, ['status', '--json']);
    expect(Object.keys(status.readyByAgent).sort()).toEqual([...AGENT_IDS].sort());
    expect(status.readyByAgent['agent-b3']).toContain('FND-090');
    expect(status.ready[0]).toBe('FND-090');
    expect(status.ready.indexOf('FND-090')).toBeLessThan(status.ready.indexOf('FND-092'));
    expect(status.readyByAgent['agent-b3'].length).toBe(status.ready.length);
  });

  test('write-path lock blocks overlap, parked claim frees an active slot', () => {
    const dir = miniBoard({
      ...testCards(),
      'FND-096': cardText('FND-096', 'foundation', 'src/sim/testGate.ts', [], 0, 'Overlapping card'),
    });
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 }));
    expect(() => quiet(() => run(dir, ['claim', 'FND-096', '--agent', 'agent-a2'], { now: () => T0 + 1 }))).toThrow(/overlap|write path/i);
    quiet(() => run(dir, ['park', 'FND-090', '--agent', 'agent-a1', '--note', 'waiting on check'], { now: () => T0 + 2 }));
    expect(readState(dir).tasks['FND-090'].claim.parked).toBe(true);
    // A parked claim lets the owner take one independent active card.
    quiet(() => run(dir, ['claim', 'FND-093', '--agent', 'agent-a1'], { now: () => T0 + 3 }));
    expect(readState(dir).tasks['FND-093'].status).toBe('claimed');
    expect(readState(dir).tasks['FND-090'].claim.parked).toBe(true);
  });

  test('accept, reopen and add are taskmaster-only for current slots', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 }));
    quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'agent-a1', '--note', 'done', '--pr', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/5', '--head-sha', 'abc1234'], { now: () => T0 }));
    const mergedAt = new Date(T0).toISOString();
    const acceptArgs = ['accept', 'FND-090', '--note', 'ok', '--merge-commit', 'deadbeef', '--merged-at', mergedAt];
    expect(() => quiet(() => run(dir, [...acceptArgs, '--agent', 'agent-a1'], { now: () => T0 }))).toThrow(/not a taskmaster/i);
    expect(() => quiet(() => run(dir, [...acceptArgs, '--agent', 'taskmaster-1'], { now: () => T0 }))).toThrow(/legacy|history|old lead/i);
    expect(() => quiet(() => run(dir, [...acceptArgs, '--agent', 'advisor'], { now: () => T0 }))).toThrow(/legacy|history|old lead/i);
    expect(quiet(() => run(dir, [...acceptArgs, '--agent', 'taskmaster-a1'], { now: () => T0 }))).toBe(0);
    expect(() => quiet(() => run(dir, ['reopen', 'FND-090', '--agent', 'agent-a1', '--note', 'gap'], { now: () => T0 + 1 }))).toThrow(/not a taskmaster/i);
    expect(() => quiet(() => run(dir, ['reopen', 'FND-090', '--agent', 'taskmaster-1', '--note', 'gap'], { now: () => T0 + 1 }))).toThrow(/legacy|history|old lead/i);
    expect(quiet(() => run(dir, ['reopen', 'FND-090', '--agent', 'taskmaster-b1', '--note', 'gap'], { now: () => T0 + 2 }))).toBe(0);
    const add = ['add', '--id', 'FND-099', '--title', 'Extra card', '--stage', '0', '--lane', 'foundation', '--size', 'S', '--deps', '', '--write', 'src/extraCard.ts', '--accept', 'focused test passes', '--why', 'The gate has no card for the extra helper, so every worker rebuilds the same helper by hand and the board cannot track that work', '--test', 'bun test tests/sim/extraCard.test.ts'];
    expect(() => quiet(() => run(dir, [...add, '--agent', 'agent-a1']))).toThrow(/not a taskmaster/i);
    expect(() => quiet(() => run(dir, [...add, '--agent', 'taskmaster-1']))).toThrow(/legacy|history|old lead/i);
    expect(() => quiet(() => run(dir, [...add, '--agent', 'taskmaster-a1']))).not.toThrow();
  });

  test('notes refresh claim lease and stale claims are released', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 }));
    quiet(() => run(dir, ['note', 'FND-090', '--agent', 'agent-a1', '--note', 'halfway'], { now: () => T0 + CLAIM_LEASE_MS - 60_000 }));
    const ctxLater = makeCtx(dir, undefined, () => T0 + CLAIM_LEASE_MS + 1000);
    // The note refreshed the lease from its own time, so the claim is still held.
    expect(loadState(ctxLater).tasks['FND-090'].status).toBe('claimed');
    const muchLater = makeCtx(dir, undefined, () => T0 + CLAIM_LEASE_MS * 3);
    expect(loadState(muchLater).tasks['FND-090'].status).toBe('ready');
  });
});

describe('open and close slots (max 5 active chats per account)', () => {
  test('account A allows 5 open slots and rejects a 6th; account B stays independent', () => {
    const dir = miniBoard(testCards());
    const accountA = ['taskmaster-a1', 'agent-a1', 'agent-a2', 'agent-a3', 'agent-a4'];
    for (const agent of accountA) quiet(() => run(dir, ['open', '--agent', agent], { now: () => T0 }));
    expect(() => quiet(() => run(dir, ['open', '--agent', 'agent-a5'], { now: () => T0 }))).toThrow(/5\/5 active chats/);
    expect(activeSlotEntries(readState(dir), T0).length).toBe(5);
    quiet(() => run(dir, ['open', '--agent', 'agent-b1'], { now: () => T0 }));
    expect(activeSlotEntries(readState(dir), T0).map((entry) => entry.agent)).toContain('agent-b1');
    // Already open slot can refresh itself even when the account is full.
    expect(quiet(() => run(dir, ['open', '--agent', 'agent-a1'], { now: () => T0 + 1000 }))).toBe(0);
    quiet(() => run(dir, ['close', '--agent', 'agent-a2'], { now: () => T0 + 2000 }));
    expect(quiet(() => run(dir, ['open', '--agent', 'agent-a5'], { now: () => T0 + 3000 }))).toBe(0);
  });

  test('stale open slots expire after the slot lease and free the chat place', () => {
    const dir = miniBoard(testCards());
    for (const agent of ['agent-a1', 'agent-a2', 'agent-a3', 'agent-a4', 'agent-a5']) {
      quiet(() => run(dir, ['open', '--agent', agent], { now: () => T0 }));
    }
    expect(() => quiet(() => run(dir, ['open', '--agent', 'taskmaster-a1'], { now: () => T0 + 1000 }))).toThrow(/5\/5/);
    expect(quiet(() => run(dir, ['open', '--agent', 'taskmaster-a1'], { now: () => T0 + ACTIVE_SLOT_LEASE_MS + 1 }))).toBe(0);
    const slots = readState(dir).activeSlots;
    expect(Object.keys(slots)).toEqual(['taskmaster-a1']);
  });

  test('heartbeat and now refresh an open slot; close clears live and refuses an active claim', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['open', '--agent', 'agent-a1', '--note', 'Starting work'], { now: () => T0 }));
    quiet(() => run(dir, ['heartbeat', '--agent', 'agent-a1'], { now: () => T0 + 10 * 60_000 }));
    expect(readState(dir).activeSlots['agent-a1']).toBe(new Date(T0 + 10 * 60_000).toISOString());
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 + 10 * 60_000 }));
    expect(() => quiet(() => run(dir, ['close', '--agent', 'agent-a1'], { now: () => T0 + 10 * 60_000 }))).toThrow(/still holds claimed card/);
    // A taskmaster can force-close after taking over; the claim stays for release.
    quiet(() => run(dir, ['close', '--agent', 'agent-a1', '--force'], { now: () => T0 + 11 * 60_000 }));
    const state = readState(dir);
    expect(state.activeSlots).toBeUndefined();
    expect(state.live?.['agent-a1']).toBeUndefined();
    expect(state.tasks['FND-090'].status).toBe('claimed');
    quiet(() => run(dir, ['release', 'FND-090', '--agent', 'taskmaster-a1'], { now: () => T0 + 12 * 60_000 }));
    expect(readState(dir).tasks['FND-090'].status).toBe('ready');
  });

  test('verify rejects over-limit or non-roster active slots', () => {
    const dir = miniBoard(testCards());
    writeState(dir, {
      version: 3,
      updatedAt: new Date(T0).toISOString(),
      tasks: {},
      notes: [],
      activeSlots: {
        'agent-a1': new Date(T0).toISOString(),
        'agent-a2': new Date(T0).toISOString(),
        'agent-a3': new Date(T0).toISOString(),
        'agent-a4': new Date(T0).toISOString(),
        'agent-a5': new Date(T0).toISOString(),
        'taskmaster-a1': new Date(T0).toISOString(),
      },
    });
    const result = validate(loadCards(makeCtx(dir)), readState(dir));
    expect(result.errors.some((message) => /6 active slots \(max 5\)/.test(message))).toBe(true);
  });
});

describe('live lines and swarm', () => {
  test('now, heartbeat, clear and expiry work for roster slots', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['now', '--agent', 'agent-b1', '--note', 'Working on a special task'], { now: () => T0 }));
    expect(readState(dir).live['agent-b1'].note).toBe('Working on a special task');
    quiet(() => run(dir, ['heartbeat', '--agent', 'agent-b1', '--note', 'Still going'], { now: () => T0 + 1000 }));
    expect(readState(dir).live['agent-b1']).toMatchObject({ note: 'Still going', since: new Date(T0).toISOString(), at: new Date(T0 + 1000).toISOString() });
    quiet(() => run(dir, ['now', '--agent', 'agent-b1', '--clear'], { now: () => T0 + 2000 }));
    expect(readState(dir).live?.['agent-b1']).toBeUndefined();
    quiet(() => run(dir, ['now', '--agent', 'agent-b1', '--note', 'temp'], { now: () => T0 }));
    const list = jsonRun(miniBoard(testCards()), ['now', '--json']);
    expect(Array.isArray(list)).toBe(true);
    const ctxLater = makeCtx(dir, undefined, () => T0 + LIVE_LEASE_MS + 1);
    expect(loadState(ctxLater).live?.['agent-b1']).toBeUndefined();
    expect(() => quiet(() => run(dir, ['now', '--agent', 'agent-a1', '--note', 'x'.repeat(LIVE_NOTE_MAX + 1)]))).toThrow(/80 characters or fewer/);
  });

  test('swarm JSON lists accounts, slots, open flags and live state', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['open', '--agent', 'agent-a1'], { now: () => T0 }));
    quiet(() => run(dir, ['now', '--agent', 'agent-a1', '--note', 'Doing the thing'], { now: () => T0 }));
    quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'agent-b1'], { now: () => T0 }));
    const swarm = jsonRun(dir, ['swarm', '--json'], () => T0 + 1000);
    expect(swarm.accounts.length).toBe(2);
    expect(swarm.counts.total).toBe(14);
    expect(swarm.counts.open).toBe(1);
    expect(swarm.counts.openLimit).toBe(10);
    const a1 = swarm.accounts[0].agents.find((agent: { id: string }) => agent.id === 'agent-a1');
    expect(a1.open).toBe(true);
    expect(a1.status).toBe('working');
    expect(a1.live).toBe('Doing the thing');
    expect(a1.account).toBe('a');
    expect(a1.slot).toBe('agent1');
    expect(swarm.chats).toBeUndefined();
    const b1 = swarm.accounts[1].agents.find((agent: { id: string }) => agent.id === 'agent-b1');
    expect(b1.card).toBe('FND-092');
    expect(b1.status).toBe('working');
  });

  test('legacy --lead and --chat flags are rejected and old lead names do not appear in roster', () => {
    const dir = miniBoard(testCards());
    expect(() => quiet(() => run(dir, ['now', '--lead', '1', '--note', 'x']))).toThrow(/lead\/swarm commands are gone/);
    expect(() => quiet(() => run(dir, ['heartbeat', '--lead', '1', '--note', 'x']))).toThrow(/lead\/swarm commands are gone/);
    expect(ROSTER_AGENTS.some((agent) => agent.id.startsWith('lead-'))).toBe(false);
  });

  test('allhands is removed and state.allHands is rejected in state version 3', () => {
    const dir = miniBoard(testCards());
    expect(() => quiet(() => run(dir, ['allhands', 'status']))).toThrow(/Unknown command/);
    writeState(dir, {
      version: 3,
      updatedAt: new Date(T0).toISOString(),
      tasks: {},
      notes: [],
      allHands: { active: true, by: 'advisor', since: new Date(T0).toISOString() },
    });
    const result = validate(loadCards(makeCtx(dir)), readState(dir));
    expect(result.errors.some((message) => /allHands/.test(message))).toBe(true);
  });
});

describe('live board page data and server', () => {
  test('buildBoardPageData is read-only, handles missing/corrupt state, shows accounts and slots', () => {
    const dir = miniBoard(testCards());
    rmSync(path.join(dir, '.agents', 'board', 'state.json'), { force: true });
    const missing = buildBoardPageData(dir);
    expect(missing.accounts.length).toBe(2);
    expect(missing.accounts[0].slots.length).toBe(7);
    expect(missing.accounts[0].taskmasters.length).toBe(2);
    expect(missing.accounts[0].agents.length).toBe(5);
    expect(missing.activeSlots).toEqual({ open: 0, limit: 10, perAccount: 5 });
    expect(existsSync(path.join(dir, '.agents', 'board', 'state.json'))).toBe(false);

    writeState(dir, '{not json');
    const corrupt = buildBoardPageData(dir);
    expect(corrupt.counts.total).toBe(6);
    expect(readFileSync(path.join(dir, '.agents', 'board', 'state.json'), 'utf8')).toBe('{not json');

    const good = miniBoard(testCards());
    const baseNow = Date.now();
    quiet(() => run(good, ['open', '--agent', 'taskmaster-a1'], { now: () => baseNow }));
    quiet(() => run(good, ['open', '--agent', 'agent-a1'], { now: () => baseNow }));
    quiet(() => run(good, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => baseNow }));
    quiet(() => run(good, ['now', '--agent', 'agent-a1', '--note', 'Building the gate'], { now: () => baseNow + 1000 }));
    quiet(() => run(good, ['claim', 'FND-092', '--agent', 'agent-b2'], { now: () => baseNow }));
    quiet(() => run(good, ['submit', 'FND-092', '--agent', 'agent-b2', '--note', 'tests pass', '--pr', 'https://github.com/CrimsonOnGit/Tycoon3D/pull/9', '--head-sha', 'abc1234'], { now: () => baseNow + 2000 }));
    const data = buildBoardPageData(good);
    expect(data.counts.claimed).toBe(1);
    expect(data.counts.accepted).toBe(0);
    expect(data.counts.inReview).toBe(1);
    expect(data.counts.ready).toBeGreaterThan(0);
    expect(data.accounts[0].openCount).toBe(2);
    expect(data.accounts[0].taskmasters[0].open).toBe(true);
    const a1 = data.accounts[0].slots.find((slot) => slot.id === 'agent-a1')!;
    expect(a1.open).toBe(true);
    expect(a1.status).toBe('working');
    expect(a1.cardId).toBe('FND-090');
    expect(a1.lastLane).toBe('foundation');
    expect(a1.live).toBe('Building the gate');
    const b2 = data.accounts[1].slots.find((slot) => slot.id === 'agent-b2')!;
    expect(b2.lastLane).toBe('foundation');
    const tmA1 = data.accounts[0].taskmasters.find((slot) => slot.id === 'taskmaster-a1')!;
    expect(tmA1.lastLane).toBeNull();
    expect(data.taskmasterQueue[0].id).toBe('FND-092');
    expect(data.taskmasterQueue[0].prUrl).toBe('https://github.com/CrimsonOnGit/Tycoon3D/pull/9');
    expect(data.taskmasterQueue[0].submittedBy).toBe('agent-b2');
    expect(data.taskmasterQueue[0].headSha).toBe('abc1234');
    expect((data as unknown as Record<string, unknown>).openPrs).toBeUndefined();
    expect(data.events.some((event) => event.cardId === 'FND-092')).toBe(true);
    expect(data.readyByAgent['agent-a3'].length).toBe(data.ready.length);
    expect(data.agentLabels['worker-1']).toContain('legacy');
    expect(agentLabel('worker-1')).toContain('legacy');
    expect(agentLabel('agent-a1')).toBe('Account A · Agent 1');
    const fnd090 = data.cards.find((card) => card.id === 'FND-090')!;
    expect(fnd090.summary).toBe('Summary for FND-090.');
    expect(fnd090.issueUrl).toBeNull();
    expect(fnd090.history.some((entry) => entry.event === 'claimed' && entry.agent === 'agent-a1')).toBe(true);
    expect(data.github.repoUrl).toBeNull();

    const mapDir = path.join(good, '.agents', 'board');
    mkdirSync(mapDir, { recursive: true });
    writeFileSync(
      path.join(mapDir, 'github-map.json'),
      JSON.stringify({ version: 1, repo: 'CrimsonOnGit/Tycoon3D', cards: { 'FND-090': { issueUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/issues/12' } } }),
    );
    const withMap = buildBoardPageData(good);
    expect(withMap.github.repoUrl).toBe('https://github.com/CrimsonOnGit/Tycoon3D');
    expect(withMap.cards.find((card) => card.id === 'FND-090')!.issueUrl).toBe('https://github.com/CrimsonOnGit/Tycoon3D/issues/12');
    expect((withMap as unknown as Record<string, unknown>).openPrs).toBeUndefined();
    expect(withMap.cards.find((card) => card.id === 'FND-092')!.lastEvent).toBe('submitted');
    // An open-prs.json file from old runs must not affect the state-driven queue.
    writeFileSync(
      path.join(mapDir, 'open-prs.json'),
      JSON.stringify({ version: 1, repo: 'CrimsonOnGit/Tycoon3D', updatedAt: new Date(baseNow + 5000).toISOString(), prs: [] }),
    );
    expect(buildBoardPageData(good).taskmasterQueue.map((item) => item.id)).toEqual(['FND-092']);
  });

  test('live page snapshot releases an expired claim in memory without writing state', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 }));
    quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'agent-a2'], { now: () => T0 }));
    const state = readState(dir);
    state.tasks['FND-090'].claim.at = new Date(T0 - CLAIM_LEASE_MS - 60_000).toISOString();
    state.tasks['FND-090'].history.push({ at: state.tasks['FND-090'].claim.at, event: 'claimed', agent: 'agent-a1', note: '' });
    writeState(dir, state);
    const before = readFileSync(path.join(dir, '.agents', 'board', 'state.json'), 'utf8');
    const data = buildBoardPageData(dir);
    const card = data.cards.find((item) => item.id === 'FND-090')!;
    expect(card.status).not.toBe('claimed');
    expect(card.claimAgent).toBeNull();
    expect(readFileSync(path.join(dir, '.agents', 'board', 'state.json'), 'utf8')).toBe(before);
  });

  test('page server serves HTML, JSON, SSE updates and stops cleanly', async () => {
    const dir = miniBoard(testCards());
    const server = startBoardPageServer({ port: 0, getData: () => buildBoardPageData(dir), heartbeatMs: 50 });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const html = await (await fetch(`${base}/`)).text();
      expect(html).toContain('Tycoon 3D · Live Board');
      expect(html).toContain('EventSource');
      expect(html).toContain('prefers-reduced-motion');
      const json = (await (await fetch(`${base}/api/board`)).json()) as { accounts: unknown[] };
      expect(json.accounts.length).toBe(2);
      const res = await fetch(`${base}/api/events`);
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      const first = decoder.decode((await reader.read()).value);
      expect(first).toContain('event: hello');
      (server as unknown as { notifyBoard: () => void }).notifyBoard();
      const second = decoder.decode((await reader.read()).value);
      expect(second).toContain('event: update');
      await reader.cancel();
    } finally {
      server.stop(true);
    }
  });

  test('HTML is self-contained, safe and single-language', () => {
    const html = BOARD_PAGE_HTML;
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('Tycoon 3D');
    expect(html).toContain('accounts');
    expect(html).toContain('slot-meter');
    expect(html).toContain('tab-library');
    expect(html).toContain('drawer');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).not.toContain('de: {');
    expect(html).toContain('prefers-reduced-motion');
    expect(html).toContain('Escape');
    expect(html).toContain('textContent');
    expect(html).not.toContain('innerHTML');
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
    expect(html).not.toContain('worker-1');
  });

  test('card summary extraction strips markdown and falls back to title', () => {
    const md = '# FND-001 — Title\n\n## Summary\n\n**Bold** and `code` with [a link](https://example.com).\n\nSecond line.\n\n## Scope\n\n- item\n';
    expect(extractCardSummary(md, 'Fallback')).toBe('Bold and code with a link. Second line.');
    expect(extractCardSummary('# No summary\n\n## Scope\n', 'Fallback')).toBe('Fallback');
  });

  test('serve CLI parses args, serves on a free port and handles help', async () => {
    expect(parseBoardPageArgs(['--port', '5180', '--no-open'])).toEqual({ help: false, port: 5180, explicitPort: true, open: false });
    expect(parseBoardPageArgs(['--port=0'])).toMatchObject({ port: 0, explicitPort: true });
    expect(() => parseBoardPageArgs(['--port', 'nope'])).toThrow(/Invalid --port/);
    expect(() => parseBoardPageArgs(['--bogus'])).toThrow(/Unknown option/);
    expect(DEFAULT_BOARD_PAGE_PORT).toBe(5180);
    let opened = '';
    let server: ReturnType<typeof Bun.serve> | null = null;
    const code = await runBoardPageCli(['--port', '0', '--no-open'], {
      root: miniBoard(testCards()),
      quiet: true,
      onServer: (started) => { server = started; },
      openUrl: (url) => { opened = url; return true; },
    });
    expect(code).toBe(0);
    expect(opened).toBe('');
    expect(server).not.toBeNull();
    const res = await fetch(`http://127.0.0.1:${server!.port}/api/board`);
    expect(res.ok).toBe(true);
    server!.stop(true);
  });

  test('browser opener waits, respects exit codes and times out', async () => {
    expect(await openInBrowser('http://x', { platform: 'linux', spawn: () => ({ exited: Promise.resolve(0) }) })).toBe(true);
    expect(await openInBrowser('http://x', { platform: 'linux', spawn: () => ({ exited: Promise.resolve(1) }) })).toBe(false);
    expect(await openInBrowser('http://x', { platform: 'linux', spawn: () => { throw new Error('no opener'); } })).toBe(false);
    expect(await openInBrowser('http://x', { platform: 'linux', spawn: () => ({ exited: new Promise<number | null>(() => {}) }), timeoutMs: 10 })).toBe(true);
  });

  test('page data matches backlog counts and the shared ready queue', () => {
    const dir = tempBoard();
    const data = buildBoardPageData(dir);
    const cards = loadCards(makeCtx(dir));
    expect(data.counts.total).toBe(cards.length);
    expect(data.counts.total).toBeGreaterThanOrEqual(data.counts.planned);
    expect(data.counts.planned).toBe(160);
    expect(data.accounts.length).toBe(2);
    expect(data.accounts.every((account) => account.slots.length === 7)).toBe(true);
  });
});

describe('proposals, suggestions and declines', () => {
  test('any roster slot can propose a blocked card with a proposal flag in state and docs/backlog', () => {
    const dir = miniBoard(testCards());
    const before = jsonRun(dir, ['status', '--json']);
    const weatherWhy = 'OpenTTD has changing seasons and weather that affects vehicle speed, so routes need a weather system to react to rain and snow';
    quiet(() => run(dir, ['propose', '--agent', 'agent-a1', '--title', 'Add a weather system to the world', '--lane', 'world', '--why', weatherWhy, '--test', 'bun test tests/sim/weather.test.ts', '--stage', '2', '--size', 'M', '--write', 'src/sim/weather.ts', '--accept', 'focused test passes|check passes'], { now: () => T0 }));
    const state = readState(dir);
    const task = state.tasks['WLD-001'];
    expect(task.status).toBe('blocked');
    expect(task.proposal).toEqual({ by: 'agent-a1', at: new Date(T0).toISOString(), why: weatherWhy });
    expect(task.claim).toBeNull();
    expect(task.history[0].event).toBe('proposed');
    const file = readFileSync(path.join(dir, 'docs', 'backlog', 'WLD-001.md'), 'utf8');
    expect(file).toContain('## Context / Why');
    expect(file).toContain(weatherWhy);
    expect(file).toContain('## Test command');
    expect(file).toContain('bun test tests/sim/weather.test.ts');
    expect(file).toContain('Proposed by agent-a1');
    expect(file).toContain('src/sim/weather.ts');
    const card = loadCards(makeCtx(dir)).find((item) => item.id === 'WLD-001')!;
    expect(card.lane).toBe('world');
    expect(card.stage).toBe(2);
    expect(card.writePaths).toEqual(['src/sim/weather.ts']);
    expect(card.acceptance).toEqual(['focused test passes', 'check passes']);

    // Proposed cards stay out of next, ready and blocked counts, cannot be claimed and add no unlocks.
    const status = jsonRun(dir, ['status', '--json']);
    expect(status.proposed).toBe(1);
    expect(status.declined).toBe(0);
    expect(status.ready).not.toContain('WLD-001');
    expect(status.ready.length).toBe(before.ready.length);
    expect(status.counts.blocked).toBe(before.counts.blocked);
    expect(status.counts.ready).toBe(before.counts.ready);
    expect(status.byLane.world.blocked).toBe(0);
    const nextOut = withCapturedOutput({}, () => { run(dir, ['next', '--json']); });
    const next = JSON.parse(nextOut) as Array<{ id: string }>;
    expect(next.some((item) => item.id === 'WLD-001')).toBe(false);
    expect(() => quiet(() => run(dir, ['claim', 'WLD-001', '--agent', 'agent-a2'], { now: () => T0 + 1 }))).toThrow(/pending proposal/i);
    expect(() => quiet(() => run(dir, ['propose', '--agent', 'worker-1', '--title', 'Legacy name proposal', '--lane', 'world', '--why', 'x'], { now: () => T0 }))).toThrow(/legacy|history|old lead/i);
    expect(() => quiet(() => run(dir, ['propose', '--agent', 'agent-a1', '--title', 'No reason given', '--lane', 'world'], { now: () => T0 }))).toThrow(/--why/i);
    const result = validate(loadCards(makeCtx(dir)), readState(dir));
    expect(result.errors.some((message) => /WLD-001|proposal|decline|suggestion/i.test(message))).toBe(false);
  });

  test('proposed cards do not lock write paths of other cards', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['propose', '--agent', 'agent-a1', '--title', 'Unique idea for lock check', '--lane', 'foundation', '--why', 'A shared idea lock keeps two agents from editing one helper at the same time and prevents conflicting changes during review', '--test', 'bun test tests/sim/sharedIdea.test.ts', '--write', 'src/sim/sharedIdea.ts'], { now: () => T0 }));
    // Another card now covers the same path and is integration; it can still be claimed.
    const other = cardText('FND-092', 'foundation', 'src/sim/sharedIdea.ts', [], 0, 'Another card on the same path').replace(/\n---\n/, '\nintegration: true\n---\n');
    writeFileSync(path.join(dir, 'docs', 'backlog', 'FND-092.md'), other, 'utf8');
    quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'agent-a2'], { now: () => T0 + 1 }));
    expect(readState(dir).tasks['FND-092'].status).toBe('claimed');
    expect(readState(dir).tasks['FND-096'].status).toBe('blocked');
  });

  test('propose rejects duplicate write paths, ID and nearly same title and offers suggest', () => {
    const dir = miniBoard(testCards());
    expect(() => quiet(() => run(dir, ['propose', '--agent', 'agent-a1', '--title', 'A completely new thing', '--lane', 'foundation', '--why', 'Workers need a new gate helper for the tests because the current gate logic is copied in several places', '--test', 'bun test tests/sim/gate.test.ts', '--write', 'src/sim/testGate.ts'], { now: () => T0 }))).toThrow(/suggest FND-090 --agent agent-a1 --note/);
    expect(() => quiet(() => run(dir, ['propose', '--agent', 'agent-a2', '--title', 'Test gate card', '--lane', 'foundation', '--why', 'Workers need a gate helper with another path for the dedicated test helper module to avoid duplicate code', '--test', 'bun test tests/sim/gate.test.ts', '--write', 'src/sim/somethingElse.ts'], { now: () => T0 }))).toThrow(/suggest FND-090 --agent agent-a2 --note/);
    expect(() => quiet(() => run(dir, ['propose', '--agent', 'agent-a2', '--title', 'Another unique title here', '--lane', 'foundation', '--why', 'Workers need a unique helper for the duplicate ID check so the card pool keeps distinct identifiers for every job', '--test', 'bun test tests/sim/unique.test.ts', '--id', 'FND-090', '--write', 'src/sim/unique.ts'], { now: () => T0 }))).toThrow(/suggest FND-090 --agent agent-a2 --note/);
    // Nothing was created by a rejected propose.
    expect(loadCards(makeCtx(dir)).length).toBe(6);
    expect(Object.keys(readState(dir).tasks).sort()).toEqual(['FND-090', 'FND-091', 'FND-092', 'FND-093', 'FND-094', 'FND-095']);
    // Pending proposals are part of the duplicate pool too.
    quiet(() => run(dir, ['propose', '--agent', 'agent-a1', '--title', 'Unique proposal for the pool', '--lane', 'foundation', '--why', 'Workers need a pool helper so proposals can share paths without blocking each other during review and merge work', '--test', 'bun test tests/sim/pool.test.ts', '--write', 'src/sim/uniqueProposal.ts'], { now: () => T0 }));
    expect(() => quiet(() => run(dir, ['propose', '--agent', 'agent-a2', '--title', 'Another thing entirely', '--lane', 'foundation', '--why', 'Workers need the same pool helper for a different job so duplicate coverage is rejected before new cards are created', '--test', 'bun test tests/sim/pool.test.ts', '--write', 'src/sim/uniqueProposal.ts'], { now: () => T0 + 1 }))).toThrow(/suggest FND-096 --agent agent-a2 --note/);
    expect(loadCards(makeCtx(dir)).length).toBe(7);
  });

  test('suggest saves author and time without changing status; taskmaster can dismiss', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 }));
    quiet(() => run(dir, ['suggest', 'FND-090', '--agent', 'agent-b2', '--note', 'Also cover the empty path'], { now: () => T0 + 1000 }));
    let state = readState(dir);
    expect(state.tasks['FND-090'].status).toBe('claimed');
    expect(state.tasks['FND-090'].suggestions.length).toBe(1);
    expect(state.tasks['FND-090'].suggestions[0]).toMatchObject({ agent: 'agent-b2', at: new Date(T0 + 1000).toISOString(), note: 'Also cover the empty path' });
    // Suggestions also work on ready cards and never change their status.
    quiet(() => run(dir, ['suggest', 'FND-092', '--agent', 'taskmaster-a1', '--note', 'Add a test case'], { now: () => T0 + 2000 }));
    expect(readState(dir).tasks['FND-092'].status).toBe('ready');
    expect(() => quiet(() => run(dir, ['suggest', 'FND-092', '--agent', 'worker-1', '--note', 'x'], { now: () => T0 + 2000 }))).toThrow(/legacy|history|old lead/i);
    expect(() => quiet(() => run(dir, ['suggest', 'FND-092', '--agent', 'agent-a1', '--note', '  '], { now: () => T0 + 2000 }))).toThrow(/--note/);
    // Completed cards reject suggestions.
    quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'agent-a1', '--note', 'done', '--pr', 'https://github.com/Owner/Repo/pull/1', '--head-sha', 'abc1234'], { now: () => T0 + 3000 }));
    quiet(() => run(dir, ['accept', 'FND-090', '--agent', 'taskmaster-a1', '--note', 'landed', '--merge-commit', 'deadbeef', '--merged-at', new Date(T0 + 3500).toISOString()], { now: () => T0 + 3500 }));
    expect(() => quiet(() => run(dir, ['suggest', 'FND-090', '--agent', 'agent-b2', '--note', 'late'], { now: () => T0 + 3600 }))).toThrow(/completed/i);
    // Dismiss is taskmaster-only.
    expect(() => quiet(() => run(dir, ['dismiss', 'FND-092', '--agent', 'agent-b2'], { now: () => T0 + 4000 }))).toThrow(/not a taskmaster/i);
    expect(() => quiet(() => run(dir, ['dismiss', 'FND-092', '--agent', 'taskmaster-1'], { now: () => T0 + 4000 }))).toThrow(/legacy|history|old lead/i);
    quiet(() => run(dir, ['dismiss', 'FND-092', '--agent', 'taskmaster-a1', '--note', 'Out of scope'], { now: () => T0 + 4000 }));
    state = readState(dir);
    expect(state.tasks['FND-092'].suggestions[0]).toMatchObject({ dismissedBy: 'taskmaster-a1', dismissedAt: new Date(T0 + 4000).toISOString(), dismissNote: 'Out of scope' });
    expect(state.tasks['FND-092'].status).toBe('ready');
    expect(() => quiet(() => run(dir, ['dismiss', 'FND-092', '--agent', 'taskmaster-a1'], { now: () => T0 + 4000 }))).toThrow(/no open suggestions/i);
    const result = validate(loadCards(makeCtx(dir)), readState(dir));
    expect(result.errors.some((message) => /FND-092|suggestion|dismiss/i.test(message))).toBe(false);
  });

  test('approve is taskmaster-only, checks lane prefix, deps and overlap, clears the flag and makes the card claimable', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['propose', '--agent', 'agent-a1', '--title', 'Unique new foundation card', '--lane', 'foundation', '--why', 'Workers need a new area helper before other cards can use it, because the shared helper does not exist yet', '--test', 'bun test tests/sim/newArea.test.ts', '--write', 'src/sim/newArea.ts'], { now: () => T0 }));
    expect(() => quiet(() => run(dir, ['approve', 'FND-096', '--agent', 'agent-a1']))).toThrow(/not a taskmaster/i);
    expect(() => quiet(() => run(dir, ['approve', 'FND-096', '--agent', 'taskmaster-1']))).toThrow(/legacy|history|old lead/i);
    const file = path.join(dir, 'docs', 'backlog', 'FND-096.md');
    const original = readFileSync(file, 'utf8');
    const secondFile = path.join(dir, 'docs', 'backlog', 'FND-092.md');
    const originalSecond = readFileSync(secondFile, 'utf8');
    // Lane prefix check.
    writeFileSync(file, original.replace('lane: foundation', 'lane: roads'), 'utf8');
    expect(() => quiet(() => run(dir, ['approve', 'FND-096', '--agent', 'taskmaster-a1'], { now: () => T0 + 1 }))).toThrow(/prefix RD-/);
    writeFileSync(file, original, 'utf8');
    // Unknown dependency check.
    writeFileSync(file, original.replace('deps: []', 'deps: [WLD-999]'), 'utf8');
    expect(() => quiet(() => run(dir, ['approve', 'FND-096', '--agent', 'taskmaster-a1'], { now: () => T0 + 2 }))).toThrow(/unknown dependency/i);
    // Later-stage dependency check.
    writeFileSync(file, original.replace('deps: []', 'deps: [FND-092]').replace('stage: 4', 'stage: 0'), 'utf8');
    writeFileSync(secondFile, cardText('FND-092', 'foundation', 'src/sim/testSecond.ts', [], 1, 'Test second foundation card'), 'utf8');
    expect(() => quiet(() => run(dir, ['approve', 'FND-096', '--agent', 'taskmaster-a1'], { now: () => T0 + 2 }))).toThrow(/later stage/i);
    writeFileSync(file, original, 'utf8');
    writeFileSync(secondFile, originalSecond, 'utf8');
    // Active write-path overlap check.
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a2'], { now: () => T0 + 3 }));
    writeFileSync(file, original.replace('src/sim/newArea.ts', 'src/sim/testGate.ts'), 'utf8');
    expect(() => quiet(() => run(dir, ['approve', 'FND-096', '--agent', 'taskmaster-a1'], { now: () => T0 + 4 }))).toThrow(/overlap with active task FND-090/i);
    expect(readState(dir).tasks['FND-096'].proposal).toBeDefined();
    writeFileSync(file, original, 'utf8');
    // A taskmaster approves: proposal flag is cleared, history recorded, card becomes claimable.
    quiet(() => run(dir, ['approve', 'FND-096', '--agent', 'taskmaster-b1'], { now: () => T0 + 5 }));
    let state = readState(dir);
    expect(state.tasks['FND-096'].proposal).toBeUndefined();
    expect(state.tasks['FND-096'].status).toBe('ready');
    expect(state.tasks['FND-096'].history.some((entry: any) => entry.event === 'approved' && entry.agent === 'taskmaster-b1')).toBe(true);
    const status = jsonRun(dir, ['status', '--json']);
    expect(status.proposed).toBe(0);
    expect(status.ready).toContain('FND-096');
    quiet(() => run(dir, ['claim', 'FND-096', '--agent', 'agent-a3'], { now: () => T0 + 6 }));
    expect(readState(dir).tasks['FND-096'].status).toBe('claimed');
    // Approved card with unmet deps goes to blocked, not ready.
    quiet(() => run(dir, ['propose', '--agent', 'agent-a1', '--title', 'Second unique proposal', '--lane', 'foundation', '--why', 'Workers need a second area helper with unmet dependencies so the approval path can test blocked cards properly', '--test', 'bun test tests/sim/secondNew.test.ts', '--write', 'src/sim/secondNew.ts'], { now: () => T0 + 7 }));
    const file2 = path.join(dir, 'docs', 'backlog', 'FND-097.md');
    writeFileSync(file2, readFileSync(file2, 'utf8').replace('deps: []', 'deps: [FND-091]'), 'utf8');
    quiet(() => run(dir, ['approve', 'FND-097', '--agent', 'taskmaster-a1'], { now: () => T0 + 8 }));
    state = readState(dir);
    expect(state.tasks['FND-097'].proposal).toBeUndefined();
    expect(state.tasks['FND-097'].status).toBe('blocked');
  });

  test('decline is taskmaster-only and removes the proposal from counts, claim and approve', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, ['propose', '--agent', 'agent-a1', '--title', 'Idea to decline', '--lane', 'foundation', '--why', 'This low value idea is described only so a taskmaster may decline it during the proposal workflow test', '--test', 'bun test tests/sim/decline.test.ts', '--write', 'src/sim/declineMe.ts'], { now: () => T0 }));
    expect(() => quiet(() => run(dir, ['decline', 'FND-096', '--agent', 'agent-a1', '--note', 'no'], { now: () => T0 + 1 }))).toThrow(/not a taskmaster/i);
    expect(() => quiet(() => run(dir, ['decline', 'FND-096', '--agent', 'taskmaster-a1'], { now: () => T0 + 1 }))).toThrow(/reason/i);
    quiet(() => run(dir, ['decline', 'FND-096', '--agent', 'taskmaster-a1', '--note', 'Not needed now'], { now: () => T0 + 2 }));
    const state = readState(dir);
    expect(state.tasks['FND-096'].status).toBe('blocked');
    expect(state.tasks['FND-096'].decline).toMatchObject({ by: 'taskmaster-a1', at: new Date(T0 + 2).toISOString(), note: 'Not needed now' });
    expect(state.tasks['FND-096'].history.some((entry: any) => entry.event === 'declined' && entry.note === 'Not needed now')).toBe(true);
    const status = jsonRun(dir, ['status', '--json']);
    expect(status.proposed).toBe(0);
    expect(status.declined).toBe(1);
    expect(status.counts.blocked).toBe(1);
    expect(status.counts.ready).toBe(5);
    expect(status.ready).not.toContain('FND-096');
    expect(() => quiet(() => run(dir, ['claim', 'FND-096', '--agent', 'agent-a2'], { now: () => T0 + 3 }))).toThrow(/declined/i);
    expect(() => quiet(() => run(dir, ['approve', 'FND-096', '--agent', 'taskmaster-a1'], { now: () => T0 + 3 }))).toThrow(/declined/i);
    expect(() => quiet(() => run(dir, ['decline', 'FND-096', '--agent', 'taskmaster-a1', '--note', 'again'], { now: () => T0 + 3 }))).toThrow(/already declined/i);
    const result = validate(loadCards(makeCtx(dir)), readState(dir));
    expect(result.errors.some((message) => /FND-096|proposal|decline/i.test(message))).toBe(false);
    const counts = jsonRun(dir, ['status', '--json']).counts;
    expect(counts.blocked).toBe(1);
  });

  test('board help lists propose, suggest, dismiss, approve and decline', () => {
    let out = '';
    const log = console.log;
    console.log = (...args: unknown[]) => { out += args.join(' ') + '\n'; };
    try { run(miniBoard(testCards()), ['help']); } finally { console.log = log; }
    for (const command of ['bun run board propose', 'bun run board suggest', 'bun run board dismiss', 'bun run board approve', 'bun run board decline']) {
      expect(out).toContain(command);
    }
  });

  test('live board page data keeps proposals separate with proposer, why, timestamp and suggestions', () => {
    const dir = miniBoard(testCards());
    const pageWhy = 'Found on the live page and needs a panel helper so proposals stay visible with their reason, author and timestamp';
    quiet(() => run(dir, ['propose', '--agent', 'agent-a1', '--title', 'Unique proposal for the page', '--lane', 'foundation', '--why', pageWhy, '--test', 'bun test tests/ui/pageArea.test.ts', '--write', 'src/sim/pageArea.ts'], { now: () => T0 }));
    quiet(() => run(dir, ['suggest', 'FND-092', '--agent', 'agent-b2', '--note', 'Cover the empty route'], { now: () => T0 + 1000 }));
    const data = buildBoardPageData(dir);
    expect(data.counts.proposed).toBe(1);
    expect(data.counts.ready).toBe(5);
    expect(data.counts.blocked).toBe(1);
    expect(data.proposed.length).toBe(1);
    expect(data.proposed[0]).toMatchObject({
      id: 'FND-096',
      title: 'Unique proposal for the page',
      by: 'agent-a1',
      why: pageWhy,
      at: new Date(T0).toISOString(),
    });
    expect(data.proposed[0].byLabel).toContain('Account A');
    expect(data.ready).not.toContain('FND-096');
    expect(data.readyByAgent['agent-a1']).not.toContain('FND-096');
    const prop = data.cards.find((card) => card.id === 'FND-096')!;
    expect(prop.proposed).toBe(true);
    expect(prop.declined).toBeNull();
    expect(prop.status).toBe('blocked');
    expect(prop.proposal?.why).toBe(pageWhy);
    const withSuggestion = data.cards.find((card) => card.id === 'FND-092')!;
    expect(withSuggestion.suggestions.length).toBe(1);
    expect(withSuggestion.suggestions[0]).toMatchObject({ agent: 'agent-b2', note: 'Cover the empty route', dismissed: false });
    expect(withSuggestion.suggestions[0].agentLabel).toContain('Account B');
    // Declined cards stay out of counts and ready too.
    quiet(() => run(dir, ['decline', 'FND-096', '--agent', 'taskmaster-a1', '--note', 'No'], { now: () => T0 + 2000 }));
    const after = buildBoardPageData(dir);
    expect(after.counts.proposed).toBe(0);
    expect(after.counts.declined).toBe(1);
    expect(after.counts.blocked).toBe(1);
    expect(after.proposed.length).toBe(0);
    const declined = after.cards.find((card) => card.id === 'FND-096')!;
    expect(declined.proposed).toBe(false);
    expect(declined.declined).toMatchObject({ by: 'taskmaster-a1', note: 'No' });
  });
});

describe('card descriptions: context, test command and acceptance checks', () => {
  const addBase = [
    'add', '--agent', 'taskmaster-a1', '--id', 'FND-097',
    '--title', 'Keep rail signals in sync after a save load',
    '--stage', '1', '--lane', 'foundation', '--size', 'S', '--deps', '',
    '--write', 'src/sim/bodyCard.ts', '--accept', 'focused test passes|board verify passes',
  ];
  const realWhy = 'Signals reset to green after load, so trains crash on the first tick and every route must be rebuilt before service resumes';
  const realTest = 'bun test tests/sim/bodyCard.test.ts';

  test('board add rejects missing, too short or title-repeating context and a missing test command', () => {
    const dir = miniBoard(testCards());
    expect(() => quiet(() => run(dir, addBase))).toThrow(/--why is required/);
    expect(() => quiet(() => run(dir, [...addBase, '--why', 'gap']))).toThrow(/too short/);
    expect(() => quiet(() => run(dir, [...addBase, '--why', 'x'.repeat(90)]))).toThrow(/too short/);
    expect(() => quiet(() => run(dir, [...addBase, '--why', 'Keep rail signals in sync after a save load']))).toThrow(/only repeats the title/);
    expect(() => quiet(() => run(dir, [...addBase, '--why', realWhy]))).toThrow(/--test is required/);
    expect(() => quiet(() => run(dir, [...addBase, '--why', realWhy, '--test', '  ']))).toThrow(/--test is required/);
    expect(() => quiet(() => run(dir, [...addBase, '--why', realWhy, '--test', 'node --test tests/sim/bodyCard.test.ts']))).toThrow(/start with bun/);
    expect(() => quiet(() => run(dir, [...addBase, '--why', realWhy, '--test', `bun test ${'x'.repeat(200)}`]))).toThrow(/too long/);
    expect(() => quiet(() => run(dir, [...addBase, '--why', `${realWhy}\nsecond line`, '--test', realTest]))).toThrow(/one line/);
    expect(() => quiet(() => run(dir, [...addBase, '--why', realWhy, '--test', `${realTest}\nsecond line`]))).toThrow(/one line/);
    expect(loadCards(makeCtx(dir)).some((card) => card.id === 'FND-097')).toBe(false);
    expect(isTitleRepeatingText('Keep rail signals in sync after a save load.', 'Keep rail signals in sync after a save load')).toBe(true);
    expect(isTitleRepeatingText('Signals reset to green after load, so trains crash', 'Keep rail signals in sync after a save load')).toBe(false);
  });

  test('board propose rejects a title-repeating reason and a missing test command', () => {
    const dir = miniBoard(testCards());
    const base = ['propose', '--agent', 'agent-a1', '--title', 'Add a weather system to the world', '--lane', 'world', '--stage', '2', '--write', 'src/sim/weather.ts', '--accept', 'focused test passes'];
    const weatherWhy = 'OpenTTD has changing seasons and weather that affects vehicle speed, so routes need a weather system to react to rain and snow';
    expect(() => quiet(() => run(dir, [...base, '--why', 'Add a weather system to the world', '--test', 'bun test tests/sim/weather.test.ts']))).toThrow(/only repeats the title/);
    expect(() => quiet(() => run(dir, [...base, '--why', 'Too short reason']))).toThrow(/too short/);
    expect(() => quiet(() => run(dir, [...base, '--why', weatherWhy]))).toThrow(/--test is required/);
    expect(() => quiet(() => run(dir, [...base, '--why', weatherWhy, '--test', 'node --test tests/sim/weather.test.ts']))).toThrow(/start with bun/);
    expect(() => quiet(() => run(dir, [...base, '--why', weatherWhy, '--test', `bun test ${'x'.repeat(200)}`]))).toThrow(/too long/);
    expect(loadCards(makeCtx(dir)).some((card) => card.id === 'WLD-001')).toBe(false);
    quiet(() => run(dir, [...base, '--why', weatherWhy, '--test', 'bun test tests/sim/weather.test.ts'], { now: () => T0 }));
    const card = loadCards(makeCtx(dir)).find((item) => item.id === 'WLD-001')!;
    expect(card.context).toBe(weatherWhy);
    expect(card.testCommand).toBe('bun test tests/sim/weather.test.ts');
  });

  test('a new card gets Summary, Context / Why, Scope, Acceptance checks, Test command, Out of scope and Notes', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, [...addBase, '--why', realWhy, '--test', realTest, '--summary', 'Keep rail signals in sync after a save load', '--out-of-scope', 'No new weather effects'], { now: () => T0 }));
    const file = readFileSync(path.join(dir, 'docs', 'backlog', 'FND-097.md'), 'utf8');
    for (const heading of ['## Summary', '## Context / Why', '## Scope', '## Acceptance checks', '## Test command', '## Out of scope', '## Notes']) {
      expect(file).toContain(heading);
    }
    expect(file).toContain(realWhy);
    expect(file).toContain('`' + realTest + '`');
    expect(file).toContain('No new weather effects');
    const card = loadCards(makeCtx(dir)).find((item) => item.id === 'FND-097')!;
    expect(card.context).toBe(realWhy);
    expect(card.testCommand).toBe(realTest);
    expect(card.outOfScope).toBe('No new weather effects');
    expect(card.acceptance).toEqual(['focused test passes', 'board verify passes']);
  });

  test('board next and its shared formatter show compact context and acceptance checks; JSON adds context and test_command', () => {
    const dir = miniBoard(testCards());
    quiet(() => run(dir, [...addBase, '--why', realWhy, '--test', realTest], { now: () => T0 }));
    const text = withCapturedOutput({}, () => { run(dir, ['next', '--agent', 'agent-a1', '--limit', '8'], { now: () => T0 }); });
    expect(text).toContain('context: ' + realWhy);
    expect(text).toContain('acceptance: focused test passes | board verify passes');
    expect(text).not.toContain('FND-096');
    const json = JSON.parse(withCapturedOutput({}, () => { run(dir, ['next', '--json', '--limit', '8'], { now: () => T0 }); })) as Array<Record<string, unknown>>;
    const row = json.find((item) => item.id === 'FND-097')!;
    expect(row.context).toBe(realWhy);
    expect(row.test_command).toBe(realTest);
    expect(row.acceptance).toEqual(['focused test passes', 'board verify passes']);
    expect(row.write_paths).toEqual(['src/sim/bodyCard.ts']);
    expect(row.id).toBe('FND-097');
  });

  test('a thin blocked card with met dependencies stays blocked under needs refinement; enriching promotes it', () => {
    const thinText = cardText('FND-096', 'foundation', 'src/sim/thinGate.ts', [], 0, 'Thin gate card')
      .replace(/## Context \/ Why\n\n[^\n]+\n/, '')
      .replace(/## Test command\n\n[^\n]+\n/, '');
    const dir = miniBoard({ ...testCards(), 'FND-096': thinText });
    const seed = readState(dir);
    seed.tasks['FND-096'] = { status: 'blocked', claim: null, history: [] };
    writeState(dir, seed);
    const loaded = loadState(makeCtx(dir));
    expect(loaded.tasks['FND-096'].status).toBe('blocked');
    const status = jsonRun(dir, ['status', '--json']);
    expect(status.needsRefinement).toContain('FND-096');
    expect(status.ready).not.toContain('FND-096');
    const nextOut = withCapturedOutput({}, () => { run(dir, ['next', '--agent', 'agent-a1', '--limit', '20'], { now: () => T0 }); });
    expect(nextOut).not.toContain('FND-096');
    expect(() => quiet(() => run(dir, ['claim', 'FND-096', '--agent', 'agent-a1'], { now: () => T0 }))).toThrow(/needs refinement/i);
    const result = validate(loadCards(makeCtx(dir)), readState(dir));
    expect(result.errors.some((message) => /FND-096/.test(message))).toBe(false);
    expect(result.needsRefinement).toContain('FND-096');
    expect(result.warnings.some((warning) => /needs refinement/i.test(warning) && /FND-096/.test(warning))).toBe(true);
    const verify = jsonRun(dir, ['verify', '--json']) as { ok: boolean; errors: string[]; warnings: string[]; needsRefinement: string[] };
    expect(verify.errors.some((message) => /FND-096|needs refinement/i.test(message))).toBe(false);
    expect(verify.needsRefinement).toContain('FND-096');
    expect(verify.warnings.some((warning) => /needs refinement/i.test(warning))).toBe(true);
    let statusText = '';
    const log = console.log;
    console.log = (...args: unknown[]) => { statusText += args.map(String).join(' ') + '\n'; };
    try { run(dir, ['status'], { now: () => T0 }); } finally { console.log = log; }
    expect(statusText).toMatch(/Needs refinement \(1\): FND-096/);

    writeFileSync(path.join(dir, 'docs', 'backlog', 'FND-096.md'), cardText('FND-096', 'foundation', 'src/sim/thinGate.ts', [], 0, 'Thin gate card'), 'utf8');
    expect(loadState(makeCtx(dir)).tasks['FND-096'].status).toBe('ready');
    expect(jsonRun(dir, ['status', '--json']).needsRefinement).not.toContain('FND-096');
    process.exitCode = 0;
  });

  test('thin ready cards are verify errors and never appear in next', () => {
    const thinText = ['---', 'id: FND-098', 'title: Thin ready card', 'stage: 0', 'lane: foundation', 'size: S', 'planned: false', 'deps: []', 'write_paths:', '  - src/sim/thinReady.ts', 'acceptance:', '  - test only', '---', ''].join('\n');
    const dir = miniBoard({ ...testCards(), 'FND-098': thinText });
    const ctx = makeCtx(dir);
    const seeded = initState(ctx, loadCards(ctx));
    seeded.tasks['FND-098'] = { status: 'ready', claim: null, history: [] };
    writeState(dir, seeded);
    const loaded = loadState(makeCtx(dir));
    expect(loaded.tasks['FND-098'].status).toBe('ready');
    const result = validate(loadCards(makeCtx(dir)), loaded);
    expect(result.errors.some((message) => /FND-098/.test(message) && /needs refinement/i.test(message))).toBe(true);
    const nextOut = withCapturedOutput({}, () => { run(dir, ['next', '--agent', 'agent-a1', '--limit', '20'], { now: () => T0 }); });
    expect(nextOut).not.toContain('FND-098');
    const nextJson = JSON.parse(withCapturedOutput({}, () => { run(dir, ['next', '--json', '--limit', '20'], { now: () => T0 }); })) as Array<{ id: string }>;
    expect(nextJson.some((row) => row.id === 'FND-098')).toBe(false);
    const verify = jsonRun(dir, ['verify', '--json']) as { ok: boolean; errors: string[] };
    expect(verify.ok).toBe(false);
    expect(verify.errors.some((message) => /FND-098/.test(message))).toBe(true);
    process.exitCode = 0;
  });

  test('submitting or accepting a dependency does not promote a thin dependent', () => {
    const stripSections = (text: string): string => text
      .replace(/## Context \/ Why\n\n[^\n]+\n/, '')
      .replace(/## Test command\n\n[^\n]+\n/, '');
    const thinDep = stripSections(cardText('FND-096', 'foundation', 'src/sim/thinDep.ts', ['FND-090'], 0, 'Thin dependent card'));
    const thinAcceptDep = stripSections(cardText('FND-097', 'foundation', 'src/sim/thinAcceptDep.ts', ['FND-092'], 0, 'Thin accept dependent'));
    const dir = miniBoard({ ...testCards(), 'FND-096': thinDep, 'FND-097': thinAcceptDep });
    quiet(() => run(dir, ['claim', 'FND-090', '--agent', 'agent-a1'], { now: () => T0 }));
    quiet(() => run(dir, ['submit', 'FND-090', '--agent', 'agent-a1', '--note', 'done', '--pr', 'https://github.com/Owner/Repo/pull/11', '--head-sha', 'abc1234'], { now: () => T0 + 1000 }));
    expect(readState(dir).tasks['FND-096'].status).toBe('blocked');
    const afterSubmit = jsonRun(dir, ['status', '--json']);
    expect(afterSubmit.ready).not.toContain('FND-096');
    const accepted = readState(dir);
    accepted.tasks['FND-090'].status = 'accepted';
    accepted.tasks['FND-096'].status = 'blocked';
    writeState(dir, accepted);
    quiet(() => run(dir, ['claim', 'FND-092', '--agent', 'agent-a2'], { now: () => T0 + 1500 }));
    quiet(() => run(dir, ['submit', 'FND-092', '--agent', 'agent-a2', '--note', 'done', '--pr', 'https://github.com/Owner/Repo/pull/12', '--head-sha', 'abc1234'], { now: () => T0 + 1600 }));
    quiet(() => run(dir, ['accept', 'FND-092', '--agent', 'taskmaster-a1', '--note', 'ok', '--merge-commit', 'deadbeef', '--merged-at', new Date(T0 + 2000).toISOString()], { now: () => T0 + 2000 }));
    expect(readState(dir).tasks['FND-097'].status).toBe('blocked');
    const afterAccept = jsonRun(dir, ['status', '--json']);
    expect(afterAccept.needsRefinement).toContain('FND-097');
    expect(afterAccept.needsRefinement).toContain('FND-096');
    process.exitCode = 0;
  });

  test('proposed and declined cards stay out of next and ready counts with the new context rules', () => {
    const dir = miniBoard(testCards());
    const base = ['propose', '--agent', 'agent-a1', '--title', 'Add a weather system to the world', '--lane', 'world', '--stage', '2', '--write', 'src/sim/weather.ts', '--accept', 'focused test passes', '--why', 'OpenTTD has changing seasons and weather that affects vehicle speed, so routes need a weather system to react to rain and snow', '--test', 'bun test tests/sim/weather.test.ts'];
    quiet(() => run(dir, base, { now: () => T0 }));
    let next = withCapturedOutput({}, () => { run(dir, ['next']); });
    expect(next).not.toContain('WLD-001');
    let status = jsonRun(dir, ['status', '--json']);
    expect(status.ready).not.toContain('WLD-001');
    expect(status.proposed).toBe(1);
    quiet(() => run(dir, ['decline', 'WLD-001', '--agent', 'taskmaster-a1', '--note', 'Not now'], { now: () => T0 + 1 }));
    next = withCapturedOutput({}, () => { run(dir, ['next']); });
    expect(next).not.toContain('WLD-001');
    status = jsonRun(dir, ['status', '--json']);
    expect(status.ready).not.toContain('WLD-001');
    expect(status.counts.ready).toBe(5);
    expect(status.counts.blocked).toBe(1);
    expect(status.proposed).toBe(0);
    expect(status.declined).toBe(1);
  });
});
