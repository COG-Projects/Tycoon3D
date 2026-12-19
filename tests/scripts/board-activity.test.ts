import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  activityFor,
  run,
  simplifyCardTitle,
  simplifyText,
  type AgentActivity,
} from '../../packages/board/board';

const temps: string[] = [];

function cardText(id: string, title: string, writePath: string): string {
  return [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    'stage: 1',
    'lane: audio',
    'size: S',
    'planned: false',
    'deps: []',
    'write_paths:',
    `  - ${writePath}`,
    'acceptance:',
    '  - test only',
    '---',
    '',
  ].join('\n');
}

function miniBoard(cards: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-board-activity-'));
  temps.push(dir);
  const backlog = path.join(dir, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  for (const [id, text] of Object.entries(cards)) writeFileSync(path.join(backlog, `${id}.md`), text, 'utf8');
  return dir;
}

function testCards(): Record<string, string> {
  return {
    'AUD-090': cardText(
      'AUD-090',
      'Test hot-file audio card: full detail after the colon',
      'src/audio/music.ts',
    ),
    'AUD-091': cardText('AUD-091', 'Test second audio card', 'src/audio/second.ts'),
    'AUD-092': cardText('AUD-092', 'Test third audio card', 'src/audio/third.ts'),
    'AUD-093': cardText('AUD-093', 'Test fourth audio card', 'src/audio/fourth.ts'),
  };
}

interface StateView {
  activity?: Record<string, AgentActivity>;
  live?: Record<string, { note: string; since: string; at?: string; cardId?: string }>;
  tasks: Record<string, { status: string }>;
}

function readState(dir: string): StateView {
  return JSON.parse(readFileSync(path.join(dir, '.agents', 'board', 'state.json'), 'utf8')) as StateView;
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

describe('agent activity helpers', () => {
  test('simplifyText and simplifyCardTitle make short one-line descriptions', () => {
    expect(simplifyText('  one\n line   with   spaces  ')).toBe('one line with spaces');
    const long = 'This is a long description that must be cut at a word boundary instead of in the middle of a word';
    const cut = simplifyText(long, 40);
    expect(cut.length).toBeLessThanOrEqual(40);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).not.toContain('  ');
    expect(
      simplifyCardTitle(
        'Wire live fleet tick: orders, stop service, deliveries, hub transfers, movement handlers, refits and wear',
      ),
    ).toBe('Wire live fleet tick');
    expect(simplifyCardTitle('Mount rail, dock and airport build tools and dealer panels in the live HUD', 42)).toBe(
      'Mount rail, dock and airport build tools…',
    );
    expect(activityFor({}, 'worker-1')).toBeNull();
  });
});

describe('board activity tracking', () => {
  test('claim records simplified activity and card, and now --card links the live line to the card', () => {
    const dir = miniBoard(testCards());
    const t0 = Date.now() - 60_000;
    expect(quiet(() => run(dir, ['status'], { now: () => t0 }))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2'], { now: () => t0 }))).toBe(0);
    let state = readState(dir);
    const claimed = state.activity?.['worker-2'];
    expect(claimed?.kind).toBe('claimed');
    expect(claimed?.doing).toBe('Test hot-file audio card');
    expect(claimed?.cardId).toBe('AUD-090');
    expect(claimed?.cardTitle).toBe('Test hot-file audio card: full detail after the colon');

    expect(
      quiet(() =>
        run(dir, ['now', '--agent', 'worker-2', '--note', 'Writing the audio test', '--card', 'AUD-090'], {
          now: () => t0 + 1000,
        }),
      ),
    ).toBe(0);
    state = readState(dir);
    expect(state.live?.['worker-2']).toEqual({
      note: 'Writing the audio test',
      since: new Date(t0 + 1000).toISOString(),
      at: new Date(t0 + 1000).toISOString(),
      cardId: 'AUD-090',
    });
    expect(state.activity?.['worker-2']).toMatchObject({
      kind: 'live',
      doing: 'Writing the audio test',
      cardId: 'AUD-090',
      cardTitle: 'Test hot-file audio card: full detail after the colon',
    });

    const swarm = JSON.parse(capture(() => { run(dir, ['swarm', '--json'], { now: () => t0 + 2000 }); }));
    const agent = swarm.chats[2].agents.find((item: { id: string }) => item.id === 'worker-2');
    expect(agent.plainDoing).toBe('Writing the audio test');
    expect(agent.cardId).toBe('AUD-090');
    expect(agent.cardTitle).toBe('Test hot-file audio card: full detail after the colon');
    expect(agent.lastSeenAt).toBe(new Date(t0 + 1000).toISOString());
    expect(agent.activity.kind).toBe('live');
    const swarmText = capture(() => { run(dir, ['swarm'], { now: () => t0 + 2000 }); });
    expect(swarmText).toContain('Writing the audio test');
    expect(swarmText).toContain('card AUD-090');

    const status = JSON.parse(capture(() => { run(dir, ['status', '--json'], { now: () => t0 + 2000 }); }));
    expect(status.activity['worker-2'].doing).toBe('Writing the audio test');
    expect(status.live[0].cardId).toBe('AUD-090');
    const statusText = capture(() => { run(dir, ['status'], { now: () => t0 + 2000 }); });
    expect(statusText).toContain('Agent activity (last reported step):');
    expect(statusText).toContain('Writing the audio test');
    expect(() => quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Bad card', '--card', 'NOPE-999']))).toThrow(
      /Unknown task/,
    );
  });

  test('heartbeat refreshes presence and keeps the live note, or starts one from the active claim', () => {
    const dir = miniBoard(testCards());
    const t0 = Date.now() - 60_000;
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2'], { now: () => t0 }))).toBe(0);
    // No live line yet: heartbeat uses the active claim's simplified description and card.
    expect(quiet(() => run(dir, ['heartbeat', '--agent', 'worker-2'], { now: () => t0 + 1000 }))).toBe(0);
    let state = readState(dir);
    expect(state.live?.['worker-2']).toEqual({
      note: 'Test hot-file audio card',
      since: new Date(t0 + 1000).toISOString(),
      at: new Date(t0 + 1000).toISOString(),
      cardId: 'AUD-090',
    });
    expect(state.activity?.['worker-2'].kind).toBe('live');

    // A later heartbeat refreshes the update time (at) and activity.at, but keeps the start time (since) and note.
    expect(quiet(() => run(dir, ['heartbeat', '--agent', 'worker-2'], { now: () => t0 + 2000 }))).toBe(0);
    state = readState(dir);
    expect(state.live?.['worker-2'].since).toBe(new Date(t0 + 1000).toISOString());
    expect(state.live?.['worker-2'].at).toBe(new Date(t0 + 2000).toISOString());
    expect(state.live?.['worker-2'].note).toBe('Test hot-file audio card');
    expect(state.activity?.['worker-2'].at).toBe(new Date(t0 + 2000).toISOString());

    // Heartbeat with a new note updates the note and card link, keeps the start time and refreshes the update time.
    expect(
      quiet(() => run(dir, ['heartbeat', '--agent', 'worker-2', '--note', 'Running focused tests'], { now: () => t0 + 3000 })),
    ).toBe(0);
    state = readState(dir);
    expect(state.live?.['worker-2']).toMatchObject({
      note: 'Running focused tests',
      cardId: 'AUD-090',
      since: new Date(t0 + 1000).toISOString(),
      at: new Date(t0 + 3000).toISOString(),
    });
    expect(() => quiet(() => run(dir, ['heartbeat', '--agent', 'worker-3']))).toThrow(/Heartbeat needs a note/);
    // An agent that finished a card and now holds nothing must not revive the old finished note as live work.
    expect(quiet(() => run(dir, ['submit', 'AUD-090', '--agent', 'worker-2', '--note', 'bun test pass'], { now: () => t0 + 4000 }))).toBe(0);
    expect(readState(dir).live?.['worker-2']).toBeUndefined();
    expect(() => quiet(() => run(dir, ['heartbeat', '--agent', 'worker-2'], { now: () => t0 + 5000 }))).toThrow(
      /Heartbeat needs a note/,
    );
    expect(() => quiet(() => run(dir, ['heartbeat', '--agent', 'worker-nope', '--note', 'Hi']))).toThrow(/Unknown agent/);
    expect(() =>
      quiet(() => run(dir, ['heartbeat', '--agent', 'worker-3', '--note', 'x'.repeat(81)])),
    ).toThrow(/80 characters or fewer/);
  });

  test('note, park and submit record activity; old state without activity still loads', () => {
    const dir = miniBoard(testCards());
    const t0 = Date.now() - 60_000;
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2'], { now: () => t0 }))).toBe(0);
    expect(
      quiet(() => run(dir, ['note', 'AUD-090', '--agent', 'worker-2', '--note', 'Halfway through the first test'], { now: () => t0 + 1000 })),
    ).toBe(0);
    expect(readState(dir).activity?.['worker-2']).toMatchObject({
      kind: 'note',
      doing: 'Halfway through the first test',
      cardId: 'AUD-090',
    });

    // Park updates the activity to a paused line.
    expect(quiet(() => run(dir, ['park', 'AUD-090', '--agent', 'worker-2', '--note', 'waiting on AUD-091'], { now: () => t0 + 2000 }))).toBe(0);
    expect(readState(dir).activity?.['worker-2']).toMatchObject({
      kind: 'parked',
      doing: 'Paused: waiting on AUD-091',
      cardId: 'AUD-090',
    });

    // Submit records the finished card.
    expect(
      quiet(() => run(dir, ['submit', 'AUD-090', '--agent', 'worker-2', '--note', 'bun test pass'], { now: () => t0 + 3000 })),
    ).toBe(0);
    expect(readState(dir).activity?.['worker-2']).toMatchObject({
      kind: 'submitted',
      doing: 'Finished AUD-090',
      cardId: 'AUD-090',
    });

    // A check-in without a card records activity too.
    expect(quiet(() => run(dir, ['note', '--agent', 'worker-3', '--note', 'Reviewing ready cards'], { now: () => t0 + 4000 }))).toBe(0);
    expect(readState(dir).activity?.['worker-3']).toMatchObject({
      kind: 'note',
      doing: 'Reviewing ready cards',
    });
    expect(readState(dir).live?.['worker-3']).toBeUndefined();
    expect(readState(dir).live?.['worker-2']).toBeUndefined();

    // Old state without the new field loads and verifies cleanly.
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const raw = JSON.parse(readFileSync(statePath, 'utf8'));
    delete raw.activity;
    writeFileSync(statePath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    const oldStatus = JSON.parse(capture(() => { run(dir, ['status', '--json']); })) as { activity?: unknown };
    expect(oldStatus.activity).toEqual({});
    expect(readState(dir).activity).toBeUndefined();
  });

  test('park and submit end the card live line and keep a live line for another active claim', () => {
    const dir = miniBoard(testCards());
    const t0 = Date.now() - 60_000;
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2'], { now: () => t0 }))).toBe(0);
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Writing the audio test'], { now: () => t0 + 1000 }))).toBe(0);
    expect(readState(dir).live?.['worker-2']).toMatchObject({ note: 'Writing the audio test', cardId: 'AUD-090' });

    // Parking the card ends its live line; the pause note stays as the last action.
    expect(quiet(() => run(dir, ['park', 'AUD-090', '--agent', 'worker-2', '--note', 'waiting on AUD-091'], { now: () => t0 + 2000 }))).toBe(0);
    let state = readState(dir);
    expect(state.live?.['worker-2']).toBeUndefined();
    expect(state.activity?.['worker-2']).toMatchObject({ kind: 'parked', doing: 'Paused: waiting on AUD-091', cardId: 'AUD-090' });

    // One active claim plus one parked claim is allowed.
    expect(quiet(() => run(dir, ['claim', 'AUD-091', '--agent', 'worker-2'], { now: () => t0 + 3000 }))).toBe(0);
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Working on the second audio card'], { now: () => t0 + 4000 }))).toBe(0);
    expect(readState(dir).live?.['worker-2']).toMatchObject({ note: 'Working on the second audio card', cardId: 'AUD-091' });

    // Submitting the parked card keeps the live line for the active card AUD-091.
    expect(quiet(() => run(dir, ['submit', 'AUD-090', '--agent', 'worker-2', '--note', 'bun test pass'], { now: () => t0 + 5000 }))).toBe(0);
    expect(readState(dir).live?.['worker-2']).toMatchObject({ note: 'Working on the second audio card', cardId: 'AUD-091' });

    // Submitting the active card ends its live line and leaves a finished activity.
    expect(quiet(() => run(dir, ['submit', 'AUD-091', '--agent', 'worker-2', '--note', 'bun test pass'], { now: () => t0 + 6000 }))).toBe(0);
    state = readState(dir);
    expect(state.live?.['worker-2']).toBeUndefined();
    expect(state.activity?.['worker-2']).toMatchObject({ kind: 'submitted', doing: 'Finished AUD-091', cardId: 'AUD-091' });
  });

  test('release and accept end the card live line and keep a live line for another active claim', () => {
    const dir = miniBoard(testCards());
    const t0 = Date.now() - 60_000;
    // Park AUD-090, then take AUD-091 and set a live line for it.
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2'], { now: () => t0 }))).toBe(0);
    expect(quiet(() => run(dir, ['park', 'AUD-090', '--agent', 'worker-2', '--note', 'waiting'], { now: () => t0 + 1000 }))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'AUD-091', '--agent', 'worker-2'], { now: () => t0 + 2000 }))).toBe(0);
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Working on the second audio card'], { now: () => t0 + 3000 }))).toBe(0);

    // Releasing the parked card keeps the live line for the other active claim.
    expect(quiet(() => run(dir, ['release', 'AUD-090', '--agent', 'worker-2'], { now: () => t0 + 4000 }))).toBe(0);
    expect(readState(dir).live?.['worker-2']).toMatchObject({ note: 'Working on the second audio card', cardId: 'AUD-091' });

    // Releasing the active card ends its live line.
    expect(quiet(() => run(dir, ['release', 'AUD-091', '--agent', 'worker-2'], { now: () => t0 + 5000 }))).toBe(0);
    expect(readState(dir).live?.['worker-2']).toBeUndefined();

    // A taskmaster accepting a claimed card clears the claim owner's live line for it.
    expect(quiet(() => run(dir, ['claim', 'AUD-092', '--agent', 'worker-3'], { now: () => t0 + 6000 }))).toBe(0);
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-3', '--note', 'Checking the third audio card'], { now: () => t0 + 7000 }))).toBe(0);
    expect(quiet(() => run(dir, ['accept', 'AUD-092', '--agent', 'taskmaster-2', '--note', 'bun test pass'], { now: () => t0 + 8000 }))).toBe(0);
    const state = readState(dir);
    expect(state.tasks['AUD-092']?.status).toBe('accepted');
    expect(state.live?.['worker-3']).toBeUndefined();
  });

  test('swarm text shows the live note and card once for a claimed agent', () => {
    const dir = miniBoard(testCards());
    const t0 = Date.now() - 60_000;
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2'], { now: () => t0 }))).toBe(0);
    expect(
      quiet(() =>
        run(dir, ['now', '--agent', 'worker-2', '--note', 'Writing the audio test', '--card', 'AUD-090'], {
          now: () => t0 + 1000,
        }),
      ),
    ).toBe(0);
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-3', '--note', 'Checking the ready queue'], { now: () => t0 + 1000 }))).toBe(0);

    const text = capture(() => { run(dir, ['swarm'], { now: () => t0 + 2000 }); });
    const claimedLine = text.split('\n').find((row) => row.includes('worker-2')) ?? '';
    expect(claimedLine).toContain('now: Writing the audio test');
    expect(claimedLine.split('Writing the audio test').length - 1).toBe(1);
    expect(claimedLine).toContain('card AUD-090');
    expect(claimedLine).toContain('(updated 0m ago)');

    const liveLine = text.split('\n').find((row) => row.includes('worker-3')) ?? '';
    expect(liveLine).toContain('Checking the ready queue');
    expect(liveLine.split('Checking the ready queue').length - 1).toBe(1);

    const swarm = JSON.parse(capture(() => { run(dir, ['swarm', '--json'], { now: () => t0 + 2000 }); })) as {
      chats: Array<{
        agents: Array<{ id: string; status: string; doing: string; plainDoing: string | null; cardId: string | null; live: string | null }>;
      }>;
    };
    const all = swarm.chats.flatMap((group) => group.agents);
    const claimed = all.find((agent) => agent.id === 'worker-2')!;
    expect(claimed.status).toBe('working');
    expect(claimed.doing).toBe('AUD-090 Test hot-file audio card: full detail after the colon | now: Writing the audio test');
    expect(claimed.plainDoing).toBe('Writing the audio test');
    expect(claimed.cardId).toBe('AUD-090');
    expect(claimed.live).toBe('Writing the audio test');
    const liveOnly = all.find((agent) => agent.id === 'worker-3')!;
    expect(liveOnly.status).toBe('working');
    expect(liveOnly.doing).toBe('Checking the ready queue');
    expect(liveOnly.plainDoing).toBe('Checking the ready queue');
    expect(liveOnly.cardId).toBeNull();
  });

  test('live lines expire after 15 minutes without a heartbeat', () => {
    const dir = miniBoard(testCards());
    const t0 = Date.now() - 60_000;
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Checking the live board panels'], { now: () => t0 }))).toBe(0);
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-3', '--note', 'Fixing the live board panels'], { now: () => t0 }))).toBe(0);

    // 14 minutes later both lines are still fresh.
    let swarm = JSON.parse(capture(() => { run(dir, ['swarm', '--json'], { now: () => t0 + 14 * 60 * 1000 }); })) as {
      chats: Array<{ agents: Array<{ id: string; status: string; live: string | null }> }>;
    };
    let agents = swarm.chats.flatMap((group) => group.agents);
    expect(agents.find((agent) => agent.id === 'worker-2')!.status).toBe('working');
    expect(agents.find((agent) => agent.id === 'worker-3')!.status).toBe('working');

    // After 16 minutes the lines are stale: the agents are idle and the lines are pruned.
    swarm = JSON.parse(capture(() => { run(dir, ['swarm', '--json'], { now: () => t0 + 16 * 60 * 1000 }); })) as typeof swarm;
    agents = swarm.chats.flatMap((group) => group.agents);
    expect(agents.find((agent) => agent.id === 'worker-2')!.status).toBe('idle');
    expect(agents.find((agent) => agent.id === 'worker-2')!.live).toBeNull();
    expect(agents.find((agent) => agent.id === 'worker-3')!.status).toBe('idle');
    expect(readState(dir).live).toBeUndefined();

    // A heartbeat refreshes the line so long work stays visible.
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Checking the live board panels'], { now: () => t0 }))).toBe(0);
    expect(quiet(() => run(dir, ['heartbeat', '--agent', 'worker-2'], { now: () => t0 + 10 * 60 * 1000 }))).toBe(0);
    swarm = JSON.parse(capture(() => { run(dir, ['swarm', '--json'], { now: () => t0 + 20 * 60 * 1000 }); })) as typeof swarm;
    agents = swarm.chats.flatMap((group) => group.agents);
    expect(agents.find((agent) => agent.id === 'worker-2')!.status).toBe('working');
    expect(agents.find((agent) => agent.id === 'worker-2')!.live).toBe('Checking the live board panels');
  });

  test('swarm flags an un-updated lead as stalled and a heartbeat clears the stall but keeps the start time', () => {
    const dir = miniBoard(testCards());
    const t0 = Date.now() - 60_000;
    expect(quiet(() => run(dir, ['now', '--lead', '2', '--note', 'Planning the next card'], { now: () => t0 }))).toBe(0);
    type SwarmJson = {
      leads: { stalled: number };
      chats: Array<{
        lead: { status: string; stalled: boolean; quiet: boolean; since: string | null; updatedAt: string | null; age: string | null };
      }>;
    };
    let swarm = JSON.parse(capture(() => { run(dir, ['swarm', '--json'], { now: () => t0 + 12 * 60 * 1000 }); })) as SwarmJson;
    expect(swarm.chats[1].lead.status).toBe('working');
    expect(swarm.chats[1].lead.stalled).toBe(true);
    expect(swarm.chats[1].lead.quiet).toBe(true);
    expect(swarm.chats[1].lead.age).toBe('12m');
    expect(swarm.leads.stalled).toBe(1);
    expect(capture(() => { run(dir, ['swarm'], { now: () => t0 + 12 * 60 * 1000 }); })).toContain('STALLED');

    // A heartbeat refreshes updatedAt and clears the stall, but since stays the line start.
    expect(quiet(() => run(dir, ['heartbeat', '--lead', '2'], { now: () => t0 + 12 * 60 * 1000 }))).toBe(0);
    swarm = JSON.parse(capture(() => { run(dir, ['swarm', '--json'], { now: () => t0 + 13 * 60 * 1000 }); })) as SwarmJson;
    expect(swarm.chats[1].lead.stalled).toBe(false);
    expect(swarm.chats[1].lead.since).toBe(new Date(t0).toISOString());
    expect(swarm.chats[1].lead.updatedAt).toBe(new Date(t0 + 12 * 60 * 1000).toISOString());
    expect(swarm.chats[1].lead.age).toBe('1m');
    expect(swarm.leads.stalled).toBe(0);
  });

  test('board now --chat sets and clears live lines for the 4 subagents of a chat', () => {
    const dir = miniBoard(testCards());
    const t0 = Date.now() - 60_000;
    const out = capture(() => { run(dir, ['now', '--chat', '1', '--note', 'Checking the live board panels'], { now: () => t0 }); });
    expect(out).toContain('Live lines set for Taskmaster 1');
    let state = readState(dir);
    for (const id of ['taskmaster-1', 'taskmaster-2', 'taskmaster-3', 'taskmaster-4']) {
      expect(state.live?.[id]).toEqual({
        note: 'Checking the live board panels',
        since: new Date(t0).toISOString(),
        at: new Date(t0).toISOString(),
      });
      expect(state.activity?.[id]).toMatchObject({ kind: 'live', doing: 'Checking the live board panels' });
    }
    expect(state.live?.['taskmaster-5']).toBeUndefined();
    expect(state.live?.['worker-1']).toBeUndefined();

    // Chat 3 is Worker Swarm 1: worker-1..4.
    expect(quiet(() => run(dir, ['now', '--chat', '3', '--note', 'Fixing the live board panels'], { now: () => t0 + 1000 }))).toBe(0);
    state = readState(dir);
    for (const id of ['worker-1', 'worker-2', 'worker-3', 'worker-4']) {
      expect(state.live?.[id]).toMatchObject({ note: 'Fixing the live board panels' });
    }
    expect(state.live?.['taskmaster-1']).toMatchObject({ note: 'Checking the live board panels' });

    // Clear chat 3 only; chat 1 stays.
    expect(capture(() => { run(dir, ['now', '--chat', '3', '--clear'], { now: () => t0 + 2000 }); })).toContain('Live lines cleared for Worker Swarm 1');
    state = readState(dir);
    for (const id of ['worker-1', 'worker-2', 'worker-3', 'worker-4']) expect(state.live?.[id]).toBeUndefined();
    expect(state.live?.['taskmaster-1']).toMatchObject({ note: 'Checking the live board panels' });

    // Bad input writes nothing.
    expect(() => quiet(() => run(dir, ['now', '--chat', '9', '--note', 'Hello']))).toThrow(/Unknown chat/);
    expect(() => quiet(() => run(dir, ['now', '--chat', '0', '--note', 'Hello']))).toThrow(/Unknown chat/);
    expect(() => quiet(() => run(dir, ['now', '--chat', 'abc', '--note', 'Hello']))).toThrow(/Unknown chat/);
    expect(() => quiet(() => run(dir, ['now', '--chat', '1', '--agent', 'worker-1', '--note', 'Hello']))).toThrow(/not both/);
    expect(() => quiet(() => run(dir, ['now', '--chat', '1', '--card', 'AUD-090', '--note', 'Hello']))).toThrow(/--card works with --agent/);
    expect(() => quiet(() => run(dir, ['now', '--chat', '1']))).toThrow(/Usage/);
    expect(() => quiet(() => run(dir, ['now', '--chat', '1', '--note', 'x'.repeat(81)]))).toThrow(/80 characters or fewer/);
    expect(readState(dir).live?.['taskmaster-1']).toMatchObject({ note: 'Checking the live board panels' });
    expect(quiet(() => run(dir, ['now', '--chat', '2', '--clear'], { now: () => t0 + 3000 }))).toBe(0);
  });
});
