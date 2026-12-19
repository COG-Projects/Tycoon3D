import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../../packages/board/board';
import { buildBoardPageData } from '../../packages/board/board-page';

const temps: string[] = [];

function quiet<T>(fn: () => T): T {
  const original = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = original;
  }
}

function cardText(id: string, title: string, lane: string): string {
  return [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    'stage: 4',
    `lane: ${lane}`,
    'size: M',
    'planned: false',
    'deps: []',
    'write_paths:',
    `  - src/test/${id}.ts`,
    'acceptance:',
    '  - test only',
    '---',
    '',
  ].join('\n');
}

function miniBoard(cards: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-page-activity-'));
  temps.push(dir);
  const backlog = path.join(dir, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  for (const [id, text] of Object.entries(cards)) writeFileSync(path.join(backlog, `${id}.md`), text, 'utf8');
  return dir;
}

const FLEET_TITLE = 'Wire live fleet tick: orders, stop service, deliveries, hub transfers, movement handlers, refits and wear';
const UI_TITLE = 'Mount rail, dock and airport build tools and dealer panels in the live HUD';

function activityBoard(): string {
  return miniBoard({
    'FLT-090': cardText('FLT-090', FLEET_TITLE, 'fleet'),
    'UI-090': cardText('UI-090', UI_TITLE, 'ui'),
    'AUD-090': cardText('AUD-090', 'Test card AUD-090', 'audio'),
  });
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('live page agent activity and current card', () => {
  test('a claimed card shows a simplified description, current card, and unchanged full doing title', () => {
    const dir = activityBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FLT-090', '--agent', 'worker-1']))).toBe(0);

    const data = buildBoardPageData(dir);
    const worker = data.agents.find((agent) => agent.id === 'worker-1')!;
    expect(worker.status).toBe('working');
    expect(worker.doing).toBe(FLEET_TITLE);
    expect(worker.plainDoing).toBe('Wire live fleet tick');
    expect(worker.currentCard).toEqual({ id: 'FLT-090', title: FLEET_TITLE });
    expect(worker.lastSeenAt).toBeTruthy();
    expect(worker.lastActionKind).toBe('claimed');
    expect(worker.lastActionText).toBe('Wire live fleet tick');

    const neverSeen = data.agents.find((agent) => agent.id === 'worker-5')!;
    expect(neverSeen.lastSeenAt).toBeNull();
    expect(neverSeen.lastActionKind).toBeNull();
    expect(neverSeen.lastActionText).toBeNull();
  });

  test('a live line with --card exposes the plain doing line and the current card', () => {
    const dir = activityBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(
      quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Building a simple button bar', '--card', 'UI-090'])),
    ).toBe(0);

    const data = buildBoardPageData(dir);
    const worker = data.agents.find((agent) => agent.id === 'worker-2')!;
    expect(worker.status).toBe('working');
    expect(worker.special).toBe(true);
    expect(worker.doing).toBe('Building a simple button bar');
    expect(worker.plainDoing).toBe('Building a simple button bar');
    expect(worker.currentCard).toEqual({ id: 'UI-090', title: UI_TITLE });
    expect(worker.lastSeenAt).toBeTruthy();
    expect(worker.lastActionKind).toBe('live');
    expect(worker.lastActionText).toBe('Building a simple button bar');
  });

  test('after submit the agent goes idle but keeps the last action, text and time', () => {
    const dir = activityBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FLT-090', '--agent', 'worker-1']))).toBe(0);
    // A live line set during the claim must not keep the agent looking busy after submit.
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-1', '--note', 'Wiring the live fleet tick', '--card', 'FLT-090']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'FLT-090', '--agent', 'worker-1', '--note', 'bun test pass']))).toBe(0);

    const data = buildBoardPageData(dir);
    const worker = data.agents.find((agent) => agent.id === 'worker-1')!;
    expect(worker.status).toBe('idle');
    expect(worker.special).toBe(false);
    expect(worker.liveNote).toBeNull();
    expect(worker.plainDoing).toBeNull();
    expect(worker.currentCard).toBeNull();
    expect(worker.lastSeenAt).toBeTruthy();
    expect(worker.lastActionKind).toBe('submitted');
    expect(worker.lastActionText).toBe('Finished FLT-090');
  });

  test('an old state file without activity data still loads and falls back to claim time and title', () => {
    const dir = activityBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-090', '--agent', 'worker-3']))).toBe(0);
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const raw = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>;
    delete raw.activity;
    writeFileSync(statePath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');

    const data = buildBoardPageData(dir);
    const worker = data.agents.find((agent) => agent.id === 'worker-3')!;
    expect(worker.status).toBe('working');
    expect(worker.doing).toBe(UI_TITLE);
    expect(worker.plainDoing).toBe('Mount rail, dock and airport build tools and dealer panels in the live…');
    expect(worker.currentCard).toEqual({ id: 'UI-090', title: UI_TITLE });
    expect(worker.lastSeenAt).toBeTruthy();
    expect(worker.lastActionKind).toBe('claimed');
    expect(worker.lastActionText).toBe(worker.plainDoing);
  });

  test('every one of the 32 agents in 8 chats carries the plain doing, card and last seen fields, with no dead online field', () => {
    const dir = activityBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    const data = buildBoardPageData(dir);
    expect(data.agents).toHaveLength(32);
    expect(data.chats).toHaveLength(8);
    expect(data.chats.map((chat) => chat.agents.length)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
    for (const agent of data.agents) {
      expect(Object.prototype.hasOwnProperty.call(agent, 'plainDoing')).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(agent, 'currentCard')).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(agent, 'lastSeenAt')).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(agent, 'online')).toBe(false);
      expect(agent.plainDoing).toBeNull();
      expect(agent.currentCard).toBeNull();
      expect(agent.lastSeenAt).toBeNull();
    }
    const json = JSON.parse(JSON.stringify(data)) as { agents: Array<Record<string, unknown>> };
    expect(json.agents.some((agent) => 'online' in agent)).toBe(false);
  });

  test('a parked card shows its plain topic and card, with the pause note kept as the last action', () => {
    const dir = activityBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FLT-090', '--agent', 'worker-4']))).toBe(0);
    expect(quiet(() => run(dir, ['park', 'FLT-090', '--agent', 'worker-4', '--note', 'waiting on FLT-091']))).toBe(0);

    const data = buildBoardPageData(dir);
    const worker = data.agents.find((agent) => agent.id === 'worker-4')!;
    expect(worker.status).toBe('paused');
    expect(worker.doing).toBe(FLEET_TITLE);
    expect(worker.plainDoing).toBe('Wire live fleet tick');
    expect(worker.currentCard).toEqual({ id: 'FLT-090', title: FLEET_TITLE });
    expect(worker.paused).toEqual([{ id: 'FLT-090', title: FLEET_TITLE, note: 'waiting on FLT-091' }]);
    expect(worker.lastSeenAt).toBeTruthy();
    expect(worker.lastActionKind).toBe('parked');
    expect(worker.lastActionText).toBe('Paused: waiting on FLT-091');
    expect(worker.plainDoing).not.toContain('Paused');
  });

  test('a live line older than 15 minutes is stale: the agent shows idle with last seen, not working', () => {
    const dir = activityBoard();
    const t0 = Date.now() - 16 * 60_000;
    expect(quiet(() => run(dir, ['status'], { now: () => t0 }))).toBe(0);
    expect(
      quiet(() =>
        run(dir, ['now', '--agent', 'worker-1', '--note', 'Checking live board status display', '--card', 'FLT-090'], {
          now: () => t0,
        }),
      ),
    ).toBe(0);

    const data = buildBoardPageData(dir);
    const worker = data.agents.find((agent) => agent.id === 'worker-1')!;
    expect(worker.status).toBe('idle');
    expect(worker.special).toBe(false);
    expect(worker.liveNote).toBeNull();
    expect(worker.liveSince).toBeNull();
    expect(worker.plainDoing).toBeNull();
    expect(worker.currentCard).toBeNull();
    expect(worker.stalled).toBe(false);
    expect(worker.lastSeenAt).toBe(new Date(t0).toISOString());
    expect(worker.lastActionKind).toBe('live');
    expect(worker.lastActionText).toBe('Checking live board status display');
    expect(data.chats[2].working).toBe(0);
    expect(data.stalled).toEqual([]);
  });

  test('a live line within 15 minutes still shows the agent working with its card', () => {
    const dir = activityBoard();
    const t0 = Date.now() - 14 * 60_000;
    expect(quiet(() => run(dir, ['status'], { now: () => t0 }))).toBe(0);
    expect(
      quiet(() =>
        run(dir, ['now', '--agent', 'worker-2', '--note', 'Building a simple button bar', '--card', 'UI-090'], {
          now: () => t0,
        }),
      ),
    ).toBe(0);

    const data = buildBoardPageData(dir);
    const worker = data.agents.find((agent) => agent.id === 'worker-2')!;
    expect(worker.status).toBe('working');
    expect(worker.special).toBe(true);
    expect(worker.plainDoing).toBe('Building a simple button bar');
    expect(worker.currentCard).toEqual({ id: 'UI-090', title: UI_TITLE });
    expect(data.chats[2].working).toBe(1);
  });

  test('stale live lines do not count as active in the chat working count', () => {
    const dir = activityBoard();
    const stale = Date.now() - 16 * 60_000;
    const fresh = Date.now() - 5 * 60_000;
    expect(quiet(() => run(dir, ['status'], { now: () => stale }))).toBe(0);
    expect(
      quiet(() =>
        run(dir, ['now', '--agent', 'worker-1', '--note', 'Checking live board status display', '--card', 'FLT-090'], {
          now: () => stale,
        }),
      ),
    ).toBe(0);
    expect(
      quiet(() => run(dir, ['now', '--agent', 'worker-4', '--note', 'Finishing live status docs cleanup'], { now: () => stale })),
    ).toBe(0);
    expect(
      quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Building a simple button bar'], { now: () => fresh })),
    ).toBe(0);

    const data = buildBoardPageData(dir);
    const byId = new Map(data.agents.map((agent) => [agent.id, agent]));
    expect(byId.get('worker-1')!.status).toBe('idle');
    expect(byId.get('worker-4')!.status).toBe('idle');
    expect(byId.get('worker-2')!.status).toBe('working');
    expect(data.chats[2].working).toBe(1);
    expect(data.stalled).toEqual([]);
  });

  test('a claimed card with no new step for 46 minutes still shows working and stalled', () => {
    const dir = activityBoard();
    const t0 = Date.now() - 46 * 60_000;
    expect(quiet(() => run(dir, ['status'], { now: () => t0 }))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'FLT-090', '--agent', 'worker-1'], { now: () => t0 }))).toBe(0);

    const data = buildBoardPageData(dir);
    const worker = data.agents.find((agent) => agent.id === 'worker-1')!;
    expect(worker.status).toBe('working');
    expect(worker.stalled).toBe(true);
    expect(worker.currentCard).toEqual({ id: 'FLT-090', title: FLEET_TITLE });
    expect(data.stalled.map((item) => item.agent)).toEqual(['worker-1']);
  });

  test('a chat lead live line shows the lead working above its subagents', () => {
    const dir = activityBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const raw = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>;
    const t0 = new Date(Date.now() - 2 * 60_000).toISOString();
    raw.live = { 'lead-2': { note: 'Talking to the user about the board', since: t0, cardId: 'UI-090' } };
    raw.activity = {
      'lead-2': { at: t0, kind: 'live', doing: 'Talking to the user about the board', cardId: 'UI-090', cardTitle: UI_TITLE },
    };
    writeFileSync(statePath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');

    const data = buildBoardPageData(dir);
    const lead = data.chats[1].lead;
    expect(lead.id).toBe('lead-2');
    expect(lead.name).toBe('Taskmaster 2 (lead)');
    expect(lead.chat).toBe(2);
    expect(lead.chatName).toBe('Taskmaster 2');
    expect(lead.status).toBe('working');
    expect(lead.doing).toBe('Talking to the user about the board');
    expect(lead.plainDoing).toBe('Talking to the user about the board');
    expect(lead.since).toBe(t0);
    expect(lead.liveNote).toBe('Talking to the user about the board');
    expect(lead.liveSince).toBe(t0);
    expect(lead.lastSeenAt).toBe(t0);
    expect(lead.lastActionKind).toBe('live');
    expect(lead.currentCard).toEqual({ id: 'UI-090', title: UI_TITLE });
    expect(data.agentLabels['lead-2']).toBe('Taskmaster 2 (lead)');
    expect(data.agentColors['lead-2']).toBe(data.chats[1].agents[0].color);
    expect(data.agents).toHaveLength(32);
    expect(data.chats[1].agents).toHaveLength(4);
    expect(data.chats[1].working).toBe(0);
  });

  test('a lead live line older than 15 minutes shows the lead idle with last seen, not working', () => {
    const dir = activityBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const raw = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>;
    const stale = new Date(Date.now() - 16 * 60_000).toISOString();
    raw.live = { 'lead-2': { note: 'Planning the chat work', since: stale } };
    raw.activity = { 'lead-2': { at: stale, kind: 'live', doing: 'Planning the chat work' } };
    writeFileSync(statePath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');

    const data = buildBoardPageData(dir);
    const lead = data.chats[1].lead;
    expect(lead.status).toBe('idle');
    expect(lead.doing).toBeNull();
    expect(lead.plainDoing).toBeNull();
    expect(lead.liveNote).toBeNull();
    expect(lead.liveSince).toBeNull();
    expect(lead.currentCard).toBeNull();
    expect(lead.lastSeenAt).toBe(stale);
    expect(lead.lastActionKind).toBe('live');
    expect(lead.lastActionText).toBe('Planning the chat work');
  });

  test('a lead with only activity shows idle with last seen and a never-seen lead has none', () => {
    const dir = activityBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const raw = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>;
    const at = new Date(Date.now() - 4 * 60_000).toISOString();
    raw.activity = { 'lead-1': { at, kind: 'note', doing: 'Adding cards for the chat' } };
    writeFileSync(statePath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');

    const data = buildBoardPageData(dir);
    const lead = data.chats[0].lead;
    expect(lead.status).toBe('idle');
    expect(lead.plainDoing).toBeNull();
    expect(lead.lastSeenAt).toBe(at);
    expect(lead.lastActionKind).toBe('note');
    expect(lead.lastActionText).toBe('Adding cards for the chat');
    const never = data.chats[2].lead;
    expect(never.status).toBe('idle');
    expect(never.lastSeenAt).toBeNull();
    expect(never.lastActionKind).toBeNull();
    expect(never.lastActionText).toBeNull();
  });

  test('every chat has its own lead row with the chat name and lead id', () => {
    const dir = activityBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    const data = buildBoardPageData(dir);
    expect(data.chats.map((chat) => chat.lead.id)).toEqual([
      'lead-1',
      'lead-2',
      'lead-3',
      'lead-4',
      'lead-5',
      'lead-6',
      'lead-7',
      'lead-8',
    ]);
    expect(data.chats.map((chat) => chat.lead.name)).toEqual([
      'Taskmaster 1 (lead)',
      'Taskmaster 2 (lead)',
      'Worker Swarm 1 (lead)',
      'Worker Swarm 2 (lead)',
      'Worker Swarm 3 (lead)',
      'Worker Swarm 4 (lead)',
      'Worker Swarm 5 (lead)',
      'Worker Swarm 6 (lead)',
    ]);
    for (const chat of data.chats) {
      expect(chat.lead.chat).toBe(chat.chat);
      expect(chat.lead.chatName).toBe(chat.name);
      expect(chat.lead.color).toBe(chat.agents[0].color);
      expect(chat.lead.status).toBe('idle');
      expect(chat.lead.recentNotes).toEqual([]);
    }
  });

  test('lead recentNotes keeps the newest 5 notes for that lead only, newest first', () => {
    const dir = activityBoard();
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    const statePath = path.join(dir, '.agents', 'board', 'state.json');
    const raw = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>;
    const t0 = Date.parse('2026-12-18T20:00:00.000Z');
    raw.notes = [
      { at: new Date(t0 + 1000).toISOString(), agent: 'lead-2', note: 'First lead note' },
      { at: new Date(t0 + 2000).toISOString(), agent: 'taskmaster-5', note: 'Subagent note' },
      { at: new Date(t0 + 3000).toISOString(), agent: 'lead-2', note: 'Second lead note' },
      { at: new Date(t0 + 4000).toISOString(), agent: 'lead-2', note: '   ' },
      { at: new Date(t0 + 5000).toISOString(), agent: 'lead-2', note: 'Third lead note' },
      { at: new Date(t0 + 6000).toISOString(), agent: 'lead-2', note: 'Fourth lead note' },
      { at: new Date(t0 + 7000).toISOString(), agent: 'lead-2', note: 'Fifth lead note' },
      { at: new Date(t0 + 8000).toISOString(), agent: 'lead-2', note: 'Sixth lead note' },
      { at: 'not-a-date', agent: 'lead-2', note: 'Bad date note' },
      { at: new Date(t0 + 9500).toISOString(), agent: 'lead-2', note: 42 },
      { at: new Date(t0 + 9000).toISOString(), agent: 'lead-3', note: 'Other lead note' },
    ];
    writeFileSync(statePath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');

    const data = buildBoardPageData(dir);
    const lead = data.chats[1].lead;
    expect(lead.recentNotes).toEqual([
      { at: new Date(t0 + 8000).toISOString(), note: 'Sixth lead note' },
      { at: new Date(t0 + 7000).toISOString(), note: 'Fifth lead note' },
      { at: new Date(t0 + 6000).toISOString(), note: 'Fourth lead note' },
      { at: new Date(t0 + 5000).toISOString(), note: 'Third lead note' },
      { at: new Date(t0 + 3000).toISOString(), note: 'Second lead note' },
    ]);
    expect(data.chats[0].lead.recentNotes).toEqual([]);
    expect(data.chats[2].lead.recentNotes).toEqual([
      { at: new Date(t0 + 9000).toISOString(), note: 'Other lead note' },
    ]);
    expect(data.agents).toHaveLength(32);
    expect(data.chats[1].agents).toHaveLength(4);
  });

  test('a heartbeat keeps the start time and refreshes the update time; no update for 10 minutes marks agents and leads stalled', () => {
    const dir = activityBoard();
    const now = Date.now();
    const t0 = now - 20 * 60_000;
    expect(quiet(() => run(dir, ['status'], { now: () => t0 }))).toBe(0);
    expect(
      quiet(() =>
        run(dir, ['now', '--agent', 'worker-1', '--note', 'Running the full check', '--card', 'FLT-090'], { now: () => t0 }),
      ),
    ).toBe(0);
    // Two heartbeats: the line started 20 minutes ago but was updated 2 minutes ago.
    expect(quiet(() => run(dir, ['heartbeat', '--agent', 'worker-1'], { now: () => t0 + 8 * 60_000 }))).toBe(0);
    expect(quiet(() => run(dir, ['heartbeat', '--agent', 'worker-1'], { now: () => t0 + 18 * 60_000 }))).toBe(0);
    // worker-2 and lead-2 set their lines 12 minutes ago and never updated them.
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Waiting on a test run'], { now: () => now - 12 * 60_000 }))).toBe(0);
    expect(quiet(() => run(dir, ['now', '--lead', '2', '--note', 'Planning the next card'], { now: () => now - 12 * 60_000 }))).toBe(0);

    const data = buildBoardPageData(dir);
    const byId = new Map(data.agents.map((agent) => [agent.id, agent]));
    const fresh = byId.get('worker-1')!;
    expect(fresh.status).toBe('working');
    expect(fresh.since).toBe(new Date(t0).toISOString());
    expect(fresh.startedAt).toBe(new Date(t0).toISOString());
    expect(fresh.updatedAt).toBe(new Date(t0 + 18 * 60_000).toISOString());
    expect(fresh.quiet).toBe(false);
    expect(fresh.stalled).toBe(false);

    const quietWorker = byId.get('worker-2')!;
    expect(quietWorker.status).toBe('working');
    expect(quietWorker.quiet).toBe(true);
    expect(quietWorker.stalled).toBe(true);
    expect(quietWorker.updatedAt).toBe(new Date(now - 12 * 60_000).toISOString());

    const lead = data.chats[1].lead;
    expect(lead.status).toBe('working');
    expect(lead.since).toBe(new Date(now - 12 * 60_000).toISOString());
    expect(lead.updatedAt).toBe(new Date(now - 12 * 60_000).toISOString());
    expect(lead.quiet).toBe(true);
    expect(lead.stalled).toBe(true);
    expect(data.stalled.map((item) => item.agent).sort()).toEqual(['lead-2', 'worker-2']);
    expect(data.stalled.every((item) => item.updatedAt !== null)).toBe(true);
  });
});
