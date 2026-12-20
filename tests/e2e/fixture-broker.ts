import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeCtx } from '../../packages/board/board';
import { runBoardBrokerCli } from '../../packages/board/board-server';
import { writeState } from '../../packages/board/state';
import type { BoardState, TaskState } from '../../packages/board/types';

const root = (process.env.FIXTURE_ROOT ?? '').trim();
if (!root) {
  console.error('FIXTURE_ROOT is required for the E2E board fixture broker.');
  process.exit(2);
}

const NOW = Date.now();
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const SHA_091 = '91a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4';
const SHA_094 = '94a2b3c4d5e6f708192a3b4c5d6e7f8094a2b3c4';
const SHA_095 = '95a2b3c4d5e6f708192a3b4c5d6e7f8095a2b3c4';
const SHA_097 = '97a2b3c4d5e6f708192a3b4c5d6e7f8097a2b3c4';
const MERGE_091 = 'abc1234'.padEnd(40, '0');
const MERGE_097 = 'def5678'.padEnd(40, '0');

function cardText(id: string, title: string, options: { deps?: string[]; thin?: boolean } = {}): string {
  const deps = options.deps ?? [];
  const lines = [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    'stage: 4',
    'lane: foundation',
    'size: S',
    'planned: false',
    `deps: [${deps.join(', ')}]`,
    'write_paths:',
    `  - src/sim/fixture-${id.toLowerCase()}.ts`,
    'acceptance:',
    '  - fixture card renders on the live board',
    '---',
    '',
    `# ${id} — ${title}`,
    '',
    '## Summary',
    '',
    `Fixture card ${id} for the live board browser smoke.`,
    '',
  ];
  if (!options.thin) {
    lines.push(
      '## Context / Why',
      '',
      'Fixture card context for the workflow v4 browser smoke so the live board renders lifecycle states without backlog drift.',
      '',
      '## Test command',
      '',
      '`bun test tests/e2e/board.spec.ts`',
      '',
    );
  }
  return lines.join('\n');
}

function seedFixture(): void {
  const backlog = path.join(root, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  const cards: Array<{ id: string; title: string; deps?: string[]; thin?: boolean }> = [
    { id: 'FND-090', title: 'Fixture claimed card' },
    { id: 'FND-091', title: 'Fixture landed card' },
    { id: 'FND-092', title: 'Fixture blocked card', deps: ['FND-090'] },
    { id: 'FND-093', title: 'Fixture ready card' },
    { id: 'FND-094', title: 'Fixture older review card' },
    { id: 'FND-095', title: 'Fixture newer review card' },
    { id: 'FND-096', title: 'Fixture legacy completed card' },
    { id: 'FND-097', title: 'Fixture recent landed card' },
    { id: 'FND-098', title: 'Fixture thin blocked card', thin: true },
  ];
  for (const card of cards) {
    writeFileSync(path.join(backlog, `${card.id}.md`), cardText(card.id, card.title, card), 'utf8');
  }

  const tasks: Record<string, TaskState> = {
    'FND-090': {
      status: 'claimed',
      claim: { agent: 'agent-a1', at: ago(10 * MIN) },
      history: [{ at: ago(10 * MIN), event: 'claimed', agent: 'agent-a1', note: 'claimed fixture card' }],
    },
    'FND-091': {
      status: 'accepted',
      claim: null,
      submittedAt: ago(5 * HOUR),
      submittedBy: 'agent-b1',
      prUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/91',
      headSha: SHA_091,
      headBranch: 'card/FND-091-agent-b1',
      mergedAt: ago(2 * HOUR),
      mergeCommit: MERGE_091,
      acceptedAt: ago(2 * HOUR),
      acceptedBy: 'taskmaster-a1',
      history: [
        { at: ago(5 * HOUR), event: 'submitted', agent: 'agent-b1', note: 'fixture submitted' },
        { at: ago(2 * HOUR), event: 'accepted', agent: 'taskmaster-a1', note: 'landed' },
      ],
    },
    'FND-092': { status: 'blocked', claim: null, history: [] },
    'FND-093': { status: 'ready', claim: null, history: [] },
    'FND-094': {
      status: 'in_review',
      claim: null,
      submittedAt: ago(30 * MIN),
      submittedBy: 'agent-a1',
      prUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/94',
      headSha: SHA_094,
      headBranch: 'card/FND-094-agent-a1',
      reviewRound: 0,
      history: [{ at: ago(30 * MIN), event: 'submitted', agent: 'agent-a1', note: 'older review fixture' }],
    },
    'FND-095': {
      status: 'in_review',
      claim: null,
      submittedAt: ago(8 * MIN),
      submittedBy: 'agent-b1',
      prUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/95',
      headSha: SHA_095,
      headBranch: 'card/FND-095-agent-b1',
      reviewRound: 1,
      reviewingBy: 'taskmaster-a1',
      reviewStartedAt: ago(2 * MIN),
      history: [
        { at: ago(8 * MIN), event: 'submitted', agent: 'agent-b1', note: 'newer review fixture' },
        { at: ago(2 * MIN), event: 'review_started', agent: 'taskmaster-a1' },
      ],
    },
    'FND-096': {
      status: 'accepted',
      claim: null,
      acceptedAt: ago(3 * DAY),
      acceptedBy: 'taskmaster-a1',
      prUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/96',
      legacyAccepted: true,
      history: [{ at: ago(3 * DAY), event: 'accepted', agent: 'taskmaster-a1', note: 'completed before v4' }],
    },
    'FND-097': {
      status: 'accepted',
      claim: null,
      submittedAt: ago(4 * HOUR),
      submittedBy: 'agent-a1',
      prUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/pull/97',
      headSha: SHA_097,
      headBranch: 'card/FND-097-agent-a1',
      mergedAt: ago(1 * HOUR),
      mergeCommit: MERGE_097,
      acceptedAt: ago(1 * HOUR),
      acceptedBy: 'taskmaster-a1',
      history: [
        { at: ago(4 * HOUR), event: 'submitted', agent: 'agent-a1', note: 'fixture submitted' },
        { at: ago(1 * HOUR), event: 'accepted', agent: 'taskmaster-a1', note: 'landed' },
      ],
    },
    'FND-098': { status: 'blocked', claim: null, history: [] },
  };

  const state: BoardState = {
    version: 3,
    updatedAt: ago(0),
    tasks,
    notes: [],
    live: {
      'agent-a1': { note: 'Building fixture card', since: ago(10 * MIN), at: ago(2 * MIN), cardId: 'FND-090' },
    },
    activeSlots: {
      'taskmaster-a1': ago(1 * MIN),
      'agent-a1': ago(5 * MIN),
      'agent-b1': ago(5 * MIN),
    },
    handoffs: {
      'agent-a2': { at: ago(15 * MIN), note: 'Keep the v4 fixture fresh for the next chat', cardId: 'FND-094' },
    },
  };
  writeState(makeCtx(root), state);
}

seedFixture();
const code = await runBoardBrokerCli(process.argv.slice(2), { root });
if (code !== 0) process.exit(code);
