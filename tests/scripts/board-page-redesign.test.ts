import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { AGENT_IDS, CHAT_GROUPS, ROSTER_AGENTS, run } from '../../packages/board/board';
import { buildBoardPageData } from '../../packages/board/board-page';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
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

function cardText(id: string, lane: string, deps: string[] = []): string {
  return [
    '---',
    `id: ${id}`,
    `title: Test card ${id}`,
    'stage: 1',
    `lane: ${lane}`,
    'size: S',
    'planned: false',
    `deps: [${deps.join(', ')}]`,
    'write_paths:',
    `  - src/test/${id}.ts`,
    'acceptance:',
    '  - test only',
    '---',
    '',
  ].join('\n');
}

function miniBoard(cards: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-page-redesign-'));
  temps.push(dir);
  const backlog = path.join(dir, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  for (const [id, text] of Object.entries(cards)) writeFileSync(path.join(backlog, `${id}.md`), text, 'utf8');
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('live page redesign: 8-chat swarm roster', () => {
  test('roster has 32 agents in 8 named chats with 4 agents each', () => {
    expect(AGENT_IDS).toHaveLength(32);
    expect(ROSTER_AGENTS).toHaveLength(32);
    expect(CHAT_GROUPS).toHaveLength(8);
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
    expect(CHAT_GROUPS.map((group) => group.agents.length)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
    expect(CHAT_GROUPS[0].agents.map((agent) => agent.id)).toEqual([
      'taskmaster-1',
      'taskmaster-2',
      'taskmaster-3',
      'taskmaster-4',
    ]);
    expect(CHAT_GROUPS[1].agents.map((agent) => agent.id)).toEqual([
      'taskmaster-5',
      'taskmaster-6',
      'taskmaster-7',
      'taskmaster-8',
    ]);
    expect(CHAT_GROUPS[7].agents.map((agent) => agent.id)).toEqual([
      'worker-21',
      'worker-22',
      'worker-23',
      'worker-24',
    ]);
    expect(CHAT_GROUPS.slice(0, 2).every((group) => group.role === 'taskmaster')).toBe(true);
    expect(CHAT_GROUPS.slice(2).every((group) => group.role === 'worker')).toBe(true);
  });

  test('each chat has one distinct color shared by all four agents', () => {
    const chatColors = CHAT_GROUPS.map((group) => group.agents[0].color);
    expect(new Set(chatColors).size).toBe(8);
    for (const group of CHAT_GROUPS) {
      expect(group.agents.every((agent) => agent.color === group.agents[0].color)).toBe(true);
    }
  });
});

describe('live page redesign: chats and progress data', () => {
  test('buildBoardPageData exposes chats, per-category and total progress, and keeps card timestamps', () => {
    const dir = miniBoard({
      'FND-090': cardText('FND-090', 'foundation'),
      'AUD-090': cardText('AUD-090', 'audio'),
      'UI-090': cardText('UI-090', 'ui'),
      'UI-091': cardText('UI-091', 'ui'),
    });
    expect(quiet(() => run(dir, ['status']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'AUD-090', '--agent', 'worker-2']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-090', '--agent', 'worker-4']))).toBe(0);
    expect(quiet(() => run(dir, ['submit', 'UI-090', '--agent', 'worker-4', '--note', 'bun run check pass']))).toBe(0);
    expect(quiet(() => run(dir, ['claim', 'UI-091', '--agent', 'worker-4']))).toBe(0);
    expect(quiet(() => run(dir, ['park', 'UI-091', '--agent', 'worker-4', '--note', 'waiting on test']))).toBe(0);

    const data = buildBoardPageData(dir);
    expect(data.agents).toHaveLength(32);
    expect(data.chats).toHaveLength(8);
    expect(data.chats.map((chat) => chat.name)).toEqual(CHAT_GROUPS.map((group) => group.label));
    expect(data.chats.map((chat) => chat.agents.length)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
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
    for (const chat of data.chats) {
      expect(chat.lead.chat).toBe(chat.chat);
      expect(chat.agents.every((agent) => agent.chat === chat.chat)).toBe(true);
      expect(chat.agents.every((agent) => agent.chatName === chat.name)).toBe(true);
      expect(chat.role).toBe(chat.chat <= 2 ? 'taskmaster' : 'worker');
    }
    expect(data.chats[0].agents[0].id).toBe('taskmaster-1');
    expect(data.chats[7].agents[0].id).toBe('worker-21');
    expect(data.chats[2].working).toBe(1);
    for (const agent of data.agents) {
      expect(typeof agent.chatName).toBe('string');
      expect(agent.chatName.length).toBeGreaterThan(0);
    }

    // Total progress matches the board counts.
    const total = data.progress.total;
    expect(total).toEqual({
      total: 4,
      accepted: 1,
      claimed: 1,
      parked: 1,
      ready: 1,
      blocked: 0,
      percent: 25,
    });
    expect(total.total).toBe(data.counts.total);
    expect(total.accepted).toBe(data.counts.accepted);
    expect(total.claimed).toBe(data.counts.claimed);
    expect(total.parked).toBe(data.counts.parked);
    expect(total.ready).toBe(data.counts.ready);
    expect(total.blocked).toBe(data.counts.blocked);

    // Per-category progress adds up to the total and stays in lane order.
    const categories = data.progress.byCategory;
    expect(categories.map((item) => item.id)).toEqual(['foundation', 'ui', 'audio']);
    expect(categories.map((item) => item.label)).toEqual(['Foundation', 'UI and UX', 'Audio']);
    expect(categories.reduce((sum, item) => sum + item.total, 0)).toBe(total.total);
    expect(categories.reduce((sum, item) => sum + item.accepted, 0)).toBe(total.accepted);
    expect(categories.reduce((sum, item) => sum + item.claimed, 0)).toBe(total.claimed);
    expect(categories.reduce((sum, item) => sum + item.parked, 0)).toBe(total.parked);
    expect(categories.reduce((sum, item) => sum + item.ready, 0)).toBe(total.ready);
    expect(categories.reduce((sum, item) => sum + item.blocked, 0)).toBe(total.blocked);
    const ui = categories.find((item) => item.id === 'ui')!;
    expect(ui).toEqual({
      id: 'ui',
      label: 'UI and UX',
      total: 2,
      accepted: 1,
      claimed: 0,
      parked: 1,
      ready: 0,
      blocked: 0,
      percent: 50,
    });
    const audio = categories.find((item) => item.id === 'audio')!;
    expect(audio.claimed).toBe(1);
    expect(audio.percent).toBe(0);
    const foundation = categories.find((item) => item.id === 'foundation')!;
    expect(foundation.ready).toBe(1);
    expect(foundation.percent).toBe(0);

    // Accepted card keeps its owner and timestamp; the client can sort recent work.
    const done = data.cards.find((card) => card.id === 'UI-090')!;
    expect(done.status).toBe('accepted');
    expect(done.acceptedAt).not.toBeNull();
    expect(Number.isFinite(Date.parse(done.acceptedAt!))).toBe(true);
    expect(done.acceptedBy).toBe('worker-4');
    expect(done.acceptedByLabel).toBe('Worker 4');
    expect(done.lane).toBe('ui');
    expect(done.laneLabel).toBe('UI and UX');
  });

  test('chat working counts ignore stale live lines and count fresh ones', () => {
    const dir = miniBoard({ 'FND-090': cardText('FND-090', 'foundation') });
    const stale = Date.now() - 16 * 60_000;
    const fresh = Date.now() - 5 * 60_000;
    expect(quiet(() => run(dir, ['status'], { now: () => stale }))).toBe(0);
    expect(
      quiet(() => run(dir, ['now', '--agent', 'worker-1', '--note', 'Old work', '--card', 'FND-090'], { now: () => stale })),
    ).toBe(0);
    expect(quiet(() => run(dir, ['now', '--agent', 'worker-2', '--note', 'Fresh work'], { now: () => fresh }))).toBe(0);

    const data = buildBoardPageData(dir);
    expect(data.chats[2].working).toBe(1);
    expect(data.agents.find((agent) => agent.id === 'worker-1')!.status).toBe('idle');
    expect(data.agents.find((agent) => agent.id === 'worker-2')!.status).toBe('working');
  });
});

describe('live page redesign: view HTML', () => {
  test('new view exists, is self-contained, safe, and wired through board-page', async () => {
    const viewPath = path.join(ROOT, 'packages', 'board', 'board-page-view.ts');
    expect(existsSync(viewPath)).toBe(true);
    const viewMod = (await import(pathToFileURL(viewPath).href)) as { BOARD_PAGE_HTML?: string };
    const html = viewMod.BOARD_PAGE_HTML ?? '';
    expect(html.length).toBeGreaterThan(2000);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<title>Tycoon 3D - Live board</title>');
    expect((html.match(/<h1[\s>]/g) ?? []).length).toBe(1);

    // Live polling and board data.
    expect(html).toMatch(/fetch\(['"]\/api\/board['"]/);
    expect(html).toContain('setInterval(load, 5000)');
    expect(html).toContain('data.chats');
    expect(html).toContain('data.progress');
    expect(html).toContain('byCategory');
    expect(html).toContain('acceptedAt');
    expect(html).toContain('chatName');

    // Progress bars for the total and each category, with accessible values.
    expect(html).toMatch(/role['"]?\s*,\s*['"]progressbar['"]|role="progressbar"/);
    expect(html).toMatch(/aria-valuenow|aria-valuemin|aria-valuemax/);

    // Recent finished cards can be shown together or split by category.
    expect(html).toMatch(/together|all/i);
    expect(html).toMatch(/by category|bycategory|category/i);

    // Wide layout: the old 1180px cap is gone.
    expect(html).not.toContain('max-width: 1180px');

    // No old explanatory hero paragraph.
    expect(html).not.toContain('is building a 3D transport game');
    expect(html).not.toContain('baut ein 3D-Transportspiel');

    // Text-only DOM rendering; no unsafe HTML injection.
    expect(html).not.toContain('innerHTML');
    expect(html).not.toContain('insertAdjacentHTML');
    expect(html).not.toContain('document.write');

    // The page stays bilingual.
    expect(html).toContain('id="lang-en"');
    expect(html).toContain('id="lang-de"');

    // Inline script parses.
    const script = html.match(/<script>([\s\S]*)<\/script>/);
    expect(script).not.toBeNull();
    expect(() => new Function(script![1])).not.toThrow();
  });

  test('board-page re-exports the new view HTML for the server and tests', async () => {
    const viewPath = path.join(ROOT, 'packages', 'board', 'board-page-view.ts');
    expect(existsSync(viewPath)).toBe(true);
    const viewMod = (await import(pathToFileURL(viewPath).href)) as { BOARD_PAGE_HTML?: string };
    const pageMod = (await import('../../packages/board/board-page')) as { BOARD_PAGE_HTML?: string };
    expect(pageMod.BOARD_PAGE_HTML).toBe(viewMod.BOARD_PAGE_HTML);
  });
});
