import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../../scripts/board';
import { buildBoardPageData } from '../../scripts/board-page';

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
});
