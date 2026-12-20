import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BoardState, TaskCard, TaskState } from '../../packages/board/board';
import type { CommandRunner, RunnerResult } from '../../packages/board/gh';
import {
  GITHUB_SYNC_MAX_CARDS_PER_RUN,
  GitHubSyncScheduler,
  buildIssueBody,
  buildIssueTitle,
  cardMirrorHash,
  cardTouchedSince,
  collectSyncCandidates,
  computeBackoffMs,
  createGitHubMap,
  ensureGitHubMap,
  githubMapPath,
  loadGitHubMap,
  loadOpenPrs,
  openPrsPath,
  parseOpenPrsJson,
  refreshOpenPrs,
  runGitHubSync,
  saveGitHubMap,
} from '../../packages/board/github-sync';

const temps: string[] = [];
const T0 = Date.parse('2026-12-19T10:00:00.000Z');

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tmpDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-gh-sync-'));
  temps.push(dir);
  return dir;
}

function makeCard(id: string, title = `Card ${id}`): TaskCard {
  return {
    id,
    title,
    stage: 1,
    lane: 'foundation',
    size: 'S',
    deps: [],
    writePaths: [`src/${id.toLowerCase()}.ts`],
    acceptance: ['focused test passes'],
    integration: false,
    seed: false,
    planned: false,
    file: `${id}.md`,
    context: '',
    testCommand: '',
    outOfScope: '',
  };
}

function makeTask(status: TaskState['status'], atIso: string, extra: Partial<TaskState> = {}, event = 'added'): TaskState {
  return {
    status,
    claim: null,
    history: [{ at: atIso, event, agent: 'agent-a1', note: 'touched' }],
    ...extra,
  };
}

function makeState(tasks: Record<string, TaskState>): BoardState {
  return { version: 2, updatedAt: new Date(T0).toISOString(), tasks, notes: [] };
}

function fakeGh(handler: (args: string[]) => RunnerResult): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = [];
  const runner: CommandRunner = (_command, args) => {
    calls.push(args);
    return handler(args);
  };
  return { runner, calls };
}

function ok(stdout: string): RunnerResult {
  return { status: 0, stdout, stderr: '' };
}

describe('GitHub mirror candidate selection', () => {
  test('ignores untouched legacy cards, picks new and changed cards, and sorts newest first', () => {
    const cards = [makeCard('FND-001'), makeCard('FND-002'), makeCard('FND-003'), makeCard('FND-004')];
    const map = createGitHubMap(new Date(T0).toISOString(), 'CrimsonOnGit/Tycoon3D');
    const state = makeState({
      'FND-001': makeTask('accepted', new Date(T0 - 86_400_000).toISOString()),
      'FND-002': makeTask('claimed', new Date(T0 + 2000).toISOString(), { claim: { agent: 'agent-a1', at: new Date(T0 + 2000).toISOString(), parked: false } }),
      'FND-003': makeTask('ready', new Date(T0 + 1000).toISOString(), {}, 'reopened'),
      'FND-004': makeTask('accepted', new Date(T0 - 1000).toISOString()),
    });
    const candidates = collectSyncCandidates(cards, state, map);
    expect(candidates.map((candidate) => candidate.card.id)).toEqual(['FND-002', 'FND-003']);
    expect(candidates[0].reason).toBe('new');

    // Mirror FND-002 and FND-003, then only real changes are returned.
    map.cards['FND-002'] = { issueNumber: 2, issueUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/issues/2', hash: cardMirrorHash(cards[1], state.tasks['FND-002']), closed: false, updatedAt: new Date(T0).toISOString() };
    map.cards['FND-003'] = { issueNumber: 3, issueUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/issues/3', hash: cardMirrorHash(cards[2], state.tasks['FND-003']), closed: false, updatedAt: new Date(T0).toISOString() };
    expect(collectSyncCandidates(cards, state, map)).toEqual([]);
    state.tasks['FND-002'].status = 'accepted';
    state.tasks['FND-002'].acceptedAt = new Date(T0 + 3000).toISOString();
    const changed = collectSyncCandidates(cards, state, map);
    expect(changed.map((candidate) => candidate.card.id)).toEqual(['FND-002']);
    expect(changed[0].reason).toBe('changed');
    expect(changed[0].existing?.issueNumber).toBe(2);
  });

  test('skips proposed and declined cards and mirrors an approved card as new', () => {
    const card = makeCard('FND-060', 'Proposed card');
    const map = createGitHubMap(new Date(T0).toISOString(), 'CrimsonOnGit/Tycoon3D');
    const proposedState = makeState({
      'FND-060': makeTask('blocked', new Date(T0 + 1000).toISOString(), { proposal: { by: 'agent-a1', at: new Date(T0 + 1000).toISOString(), why: 'Gap' } }, 'proposed'),
    });
    expect(collectSyncCandidates([card], proposedState, map)).toEqual([]);
    const declinedState = makeState({
      'FND-060': makeTask('blocked', new Date(T0 + 2000).toISOString(), {
        proposal: { by: 'agent-a1', at: new Date(T0 + 1000).toISOString(), why: 'Gap' },
        decline: { by: 'taskmaster-a1', at: new Date(T0 + 2000).toISOString(), note: 'No' },
      }, 'declined'),
    });
    expect(collectSyncCandidates([card], declinedState, map)).toEqual([]);
    // No Issue can be created for either proposed or declined cards.
    const root = tmpDir();
    saveGitHubMap(root, map);
    const gh = fakeGh((args) => (args[0] === 'issue' && args[1] === 'create' ? ok('https://github.com/CrimsonOnGit/Tycoon3D/issues/600') : ok('')));
    const proposedRun = runGitHubSync({ root, cards: [card], state: proposedState, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 4000 });
    expect(proposedRun.skipped).toBe('nothing');
    expect(gh.calls).toEqual([]);
    const declinedRun = runGitHubSync({ root, cards: [card], state: declinedState, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 4500 });
    expect(declinedRun.skipped).toBe('nothing');
    expect(gh.calls).toEqual([]);
    // An approved card has no proposal flag and mirrors as new.
    const approvedState = makeState({
      'FND-060': makeTask('ready', new Date(T0 + 5000).toISOString(), {
        history: [
          { at: new Date(T0 + 1000).toISOString(), event: 'proposed', agent: 'agent-a1', note: 'Gap' },
          { at: new Date(T0 + 5000).toISOString(), event: 'approved', agent: 'taskmaster-a1', note: 'Approved proposal from agent-a1' },
        ],
      }, 'approved'),
    });
    const approved = collectSyncCandidates([card], approvedState, map);
    expect(approved.map((candidate) => candidate.card.id)).toEqual(['FND-060']);
    expect(approved[0].reason).toBe('new');
    const approvedRun = runGitHubSync({ root, cards: [card], state: approvedState, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 6000 });
    expect(approvedRun.created).toEqual(['FND-060']);
    expect(gh.calls.map((call) => `${call[0]} ${call[1]}`)).toEqual(['issue create']);
  });

  test('caps cards per run and respects a custom cutoff', () => {
    const cards = ['FND-010', 'FND-011', 'FND-012', 'FND-013'].map((id) => makeCard(id));
    const tasks: Record<string, TaskState> = {};
    cards.forEach((card, index) => {
      tasks[card.id] = makeTask('ready', new Date(T0 + index * 1000).toISOString());
    });
    const map = createGitHubMap(new Date(T0).toISOString());
    const capped = collectSyncCandidates(cards, makeState(tasks), map);
    expect(capped.length).toBe(GITHUB_SYNC_MAX_CARDS_PER_RUN);
    expect(capped.map((candidate) => candidate.card.id)).toEqual(['FND-013', 'FND-012']);
    expect(collectSyncCandidates(cards, makeState(tasks), map, { since: new Date(T0 + 3500).toISOString() })).toEqual([]);
    expect(cardTouchedSince(tasks['FND-010'], new Date(T0 + 500).toISOString())).toBe(false);
    expect(cardTouchedSince(tasks['FND-010'], new Date(T0).toISOString())).toBe(true);
  });

  test('issue body mirrors only metadata and never notes, evidence, context, acceptance or history', () => {
    const card: TaskCard = {
      ...makeCard('FND-020', 'A useful card'),
      writePaths: ['src/private-path.ts'],
      acceptance: ['ACCEPTANCE_SECRET_SHOULD_NOT_APPEAR'],
      context: 'CONTEXT_SECRET_SHOULD_NOT_APPEAR',
      testCommand: 'TEST_COMMAND_SECRET',
      outOfScope: 'OUT_OF_SCOPE_SECRET',
      integration: true,
    };
    const task: TaskState = {
      status: 'claimed',
      claim: { agent: 'agent-a1', at: new Date(T0).toISOString(), parked: true },
      history: [
        { at: new Date(T0).toISOString(), event: 'claimed', agent: 'agent-a1', note: 'CLAIM_NOTE_SECRET' },
        { at: new Date(T0 + 1000).toISOString(), event: 'note', agent: 'agent-a1', note: 'NOTE_SECRET_SHOULD_NOT_APPEAR' },
        { at: new Date(T0 + 2000).toISOString(), event: 'accepted', agent: 'agent-a1', note: 'EVIDENCE_SECRET_SHOULD_NOT_APPEAR' },
      ],
    };
    expect(buildIssueTitle(card, task)).toBe('[claimed] FND-020: A useful card');
    const body = buildIssueBody(card, task);
    expect(body).toContain('<!-- tycoon-card:FND-020 -->');
    expect(body).toContain('Card: FND-020 — A useful card');
    expect(body).toContain('Status: **claimed**');
    expect(body).toContain('Stage: 1 | Lane: foundation | Size: S | integration');
    expect(body).not.toContain('http');
    for (const forbidden of [
      'ACCEPTANCE_SECRET_SHOULD_NOT_APPEAR',
      'CONTEXT_SECRET_SHOULD_NOT_APPEAR',
      'TEST_COMMAND_SECRET',
      'OUT_OF_SCOPE_SECRET',
      'CLAIM_NOTE_SECRET',
      'NOTE_SECRET_SHOULD_NOT_APPEAR',
      'EVIDENCE_SECRET_SHOULD_NOT_APPEAR',
      'src/private-path.ts',
      '#fnd-020.ts',
      'agent-a1',
      'Account A',
      'Claim:',
      'parked',
      'Write paths',
      '## Acceptance checks',
      '## Recent board notes',
    ]) {
      expect(body).not.toContain(forbidden);
    }
    // Notes and claim details never change the mirrored hash.
    const withExtraNote: TaskState = {
      ...task,
      history: [...task.history, { at: new Date(T0 + 3000).toISOString(), event: 'note', agent: 'agent-a1', note: 'ANOTHER_NOTE_SECRET' }],
    };
    expect(cardMirrorHash(card, withExtraNote)).toBe(cardMirrorHash(card, task));

    const acceptedTask: TaskState = {
      ...task,
      status: 'accepted',
      claim: null,
      acceptedAt: new Date(T0 + 3000).toISOString(),
      acceptedBy: 'agent-a1',
      prUrl: 'https://github.com/Owner/Repo/pull/5',
      history: [...task.history, { at: new Date(T0 + 3000).toISOString(), event: 'accepted', agent: 'agent-a1', note: 'ACCEPTED_EVIDENCE_SECRET' }],
    };
    const acceptedBody = buildIssueBody(card, acceptedTask);
    expect(acceptedBody).toContain('PR: https://github.com/Owner/Repo/pull/5');
    expect(acceptedBody).toContain('Status: **completed**');
    expect(acceptedBody).not.toContain('ACCEPTED_EVIDENCE_SECRET');
    expect(acceptedBody).not.toContain('agent-a1');
    expect(buildIssueTitle(card, acceptedTask)).toStartWith('[completed]');
    const plainBody = buildIssueBody({ ...card, integration: false }, task);
    expect(plainBody).toContain('Stage: 1 | Lane: foundation | Size: S\n');
    expect(plainBody).not.toContain('| integration');
  });

  test('a card with notes and evidence mirrors cleanly without leaking them', () => {
    const root = tmpDir();
    saveGitHubMap(root, createGitHubMap(new Date(T0).toISOString(), 'CrimsonOnGit/Tycoon3D'));
    const card: TaskCard = {
      ...makeCard('FND-021', 'Card with history'),
      acceptance: ['ACCEPTANCE_SECRET'],
      context: 'CONTEXT_SECRET',
      integration: true,
    };
    const state = makeState({
      'FND-021': makeTask('ready', new Date(T0 + 1500).toISOString(), {
        history: [
          { at: new Date(T0).toISOString(), event: 'added', agent: 'taskmaster-a1', note: 'NOTE_SECRET' },
          { at: new Date(T0 + 1000).toISOString(), event: 'note', agent: 'agent-a1', note: 'EVIDENCE_SECRET' },
          { at: new Date(T0 + 1500).toISOString(), event: 'reopened', agent: 'taskmaster-a1', note: 'REOPEN_CONTEXT_SECRET' },
        ],
      }),
    });
    const gh = fakeGh((args) => {
      if (args[0] === 'issue' && args[1] === 'create') return ok('https://github.com/CrimsonOnGit/Tycoon3D/issues/21\n');
      return ok('');
    });
    const result = runGitHubSync({ root, cards: [card], state, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 5000 });
    expect(result.ok).toBe(true);
    expect(result.created).toEqual(['FND-021']);
    expect(gh.calls.length).toBe(1);
    const call = gh.calls[0];
    expect(call.slice(0, 3)).toEqual(['issue', 'create', '--repo']);
    const bodyIndex = call.indexOf('--body');
    expect(bodyIndex).toBeGreaterThan(-1);
    const mirrored = call[bodyIndex + 1];
    expect(mirrored).toContain('<!-- tycoon-card:FND-021 -->');
    expect(mirrored).toContain('Card: FND-021 — Card with history');
    expect(mirrored).toContain('Status: **ready**');
    expect(mirrored).toContain('Stage: 1 | Lane: foundation | Size: S | integration');
    for (const secret of ['NOTE_SECRET', 'EVIDENCE_SECRET', 'CONTEXT_SECRET', 'ACCEPTANCE_SECRET', 'REOPEN_CONTEXT_SECRET']) {
      expect(mirrored).not.toContain(secret);
    }
  });
});

describe('runGitHubSync with an injected runner', () => {
  function setup() {
    const root = tmpDir();
    const cards = [makeCard('FND-030', 'New card'), makeCard('FND-031', 'Old card')];
    const state = makeState({
      'FND-030': makeTask('claimed', new Date(T0 + 1000).toISOString(), { claim: { agent: 'agent-a1', at: new Date(T0 + 1000).toISOString(), parked: false } }),
      'FND-031': makeTask('accepted', new Date(T0 - 86_400_000).toISOString()),
    });
    const map = createGitHubMap(new Date(T0).toISOString(), 'CrimsonOnGit/Tycoon3D');
    saveGitHubMap(root, map);
    return { root, cards, state };
  }

  test('does nothing without a repo or candidates (no API calls, no backfill)', () => {
    const { cards, state } = setup();
    const root = tmpDir();
    saveGitHubMap(root, createGitHubMap(new Date(T0).toISOString()));
    const noRepo = fakeGh(() => ok(''));
    const result = runGitHubSync({
      root, cards, state,
      runner: noRepo.runner,
      gitRunner: () => ({ status: 1, stdout: '', stderr: 'no remote' }),
      now: () => T0 + 5000,
    });
    expect(result.ok).toBe(true);
    expect(result.skipped).toBe('no-repo');
    expect(noRepo.calls).toEqual([]);

    const cleanRoot = tmpDir();
    const cleanCards = [makeCard('FND-040')];
    const cleanState = makeState({ 'FND-040': makeTask('accepted', new Date(T0 - 1000).toISOString()) });
    const gh = fakeGh(() => ok(''));
    const clean = runGitHubSync({ root: cleanRoot, cards: cleanCards, state: cleanState, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 });
    expect(clean.skipped).toBe('nothing');
    expect(gh.calls).toEqual([]);
    // A no-op run persists the baseline map so the first real change is never missed.
    expect(existsSync(githubMapPath(cleanRoot))).toBe(true);
    expect(loadGitHubMap(cleanRoot).startedAt).toBe(new Date(T0).toISOString());
  });

  test('fresh checkout baseline: ensureGitHubMap persists startedAt and the first flush mirrors cards changed after it', () => {
    const root = tmpDir();
    const startedAt = new Date(T0).toISOString();
    const baseline = ensureGitHubMap(root, startedAt);
    expect(baseline.startedAt).toBe(startedAt);
    expect(existsSync(githubMapPath(root))).toBe(true);

    const cards = [makeCard('FND-050', 'Changed after start'), makeCard('FND-051', 'Old untouched')];
    const state = makeState({
      'FND-050': makeTask('claimed', new Date(T0 + 2000).toISOString(), { claim: { agent: 'agent-a1', at: new Date(T0 + 2000).toISOString(), parked: false } }),
      'FND-051': makeTask('accepted', new Date(T0 - 86_400_000).toISOString()),
    });
    const gh = fakeGh((args) => {
      if (args[0] === 'issue' && args[1] === 'create') return ok('https://github.com/CrimsonOnGit/Tycoon3D/issues/501\n');
      return ok('');
    });
    const result = runGitHubSync({ root, cards, state, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 9000, startedAt });
    expect(result.created).toEqual(['FND-050']);
    expect(gh.calls.length).toBe(1);
    expect(loadGitHubMap(root).cards['FND-050'].issueNumber).toBe(501);
    expect(loadGitHubMap(root).cards['FND-051']).toBeUndefined();
  });

  test('runGitHubSync with no saved map uses the provided startedAt baseline and saves the map', () => {
    const root = tmpDir();
    const startedAt = new Date(T0).toISOString();
    const cards = [makeCard('FND-052')];
    const state = makeState({ 'FND-052': makeTask('ready', new Date(T0 + 500).toISOString(), {}, 'reopened') });
    const gh = fakeGh((args) => {
      if (args[0] === 'issue' && args[1] === 'create') return ok('https://github.com/CrimsonOnGit/Tycoon3D/issues/502');
      return ok('');
    });
    const result = runGitHubSync({ root, cards, state, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 5000, startedAt });
    expect(result.created).toEqual(['FND-052']);
    expect(existsSync(githubMapPath(root))).toBe(true);
    expect(loadGitHubMap(root).startedAt).toBe(startedAt);
  });

  test('creates one Issue for a changed card and caches it so the next run makes no calls', () => {
    const { root, cards, state } = setup();
    const gh = fakeGh((args) => {
      if (args[0] === 'issue' && args[1] === 'create') return ok('https://github.com/CrimsonOnGit/Tycoon3D/issues/101\n');
      return ok('');
    });
    const first = runGitHubSync({ root, cards, state, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 5000 });
    expect(first.ok).toBe(true);
    expect(first.created).toEqual(['FND-030']);
    expect(gh.calls.length).toBe(1);
    expect(gh.calls[0].slice(0, 3)).toEqual(['issue', 'create', '--repo']);
    expect(gh.calls[0]).toContain('CrimsonOnGit/Tycoon3D');
    const map = loadGitHubMap(root);
    expect(map.cards['FND-030']).toMatchObject({ issueNumber: 101, issueUrl: 'https://github.com/CrimsonOnGit/Tycoon3D/issues/101', closed: false });
    expect(map.cards['FND-031']).toBeUndefined();
    expect(map.lastSyncAt).toBe(new Date(T0 + 5000).toISOString());

    const second = runGitHubSync({ root, cards, state, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 6000 });
    expect(second.skipped).toBe('nothing');
    expect(gh.calls.length).toBe(1);

    // A real state change edits the existing Issue instead of creating another.
    const changedState = structuredClone(state);
    changedState.tasks['FND-030'].status = 'accepted';
    changedState.tasks['FND-030'].acceptedAt = new Date(T0 + 7000).toISOString();
    changedState.tasks['FND-030'].acceptedBy = 'agent-a1';
    changedState.tasks['FND-030'].claim = null;
    changedState.tasks['FND-030'].prUrl = 'https://github.com/CrimsonOnGit/Tycoon3D/pull/12';
    const third = runGitHubSync({ root, cards, state: changedState, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 8000 });
    expect(third.edited).toEqual(['FND-030']);
    expect(gh.calls.map((call) => `${call[0]} ${call[1]}`)).toEqual(['issue create', 'issue edit', 'issue close']);
    expect(loadGitHubMap(root).cards['FND-030'].closed).toBe(true);
  });

  test('reopens an Issue when an accepted card is reopened', () => {
    const { root, cards, state } = setup();
    state.tasks['FND-030'].status = 'accepted';
    state.tasks['FND-030'].acceptedAt = new Date(T0 + 1000).toISOString();
    state.tasks['FND-030'].claim = null;
    const gh = fakeGh(() => ok('https://github.com/CrimsonOnGit/Tycoon3D/issues/7'));
    runGitHubSync({ root, cards, state, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 5000 });
    expect(loadGitHubMap(root).cards['FND-030'].closed).toBe(true);
    gh.calls.length = 0;
    const reopened = structuredClone(state);
    reopened.tasks['FND-030'].status = 'ready';
    delete reopened.tasks['FND-030'].acceptedAt;
    reopened.tasks['FND-030'].history.push({ at: new Date(T0 + 9000).toISOString(), event: 'reopened', agent: 'taskmaster-a1', note: 'gap' });
    const result = runGitHubSync({ root, cards, state: reopened, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 10_000 });
    expect(result.ok).toBe(true);
    expect(result.edited).toEqual(['FND-030']);
    expect(gh.calls.map((call) => `${call[0]} ${call[1]}`)).toEqual(['issue edit', 'issue reopen']);
    expect(loadGitHubMap(root).cards['FND-030'].closed).toBe(false);
  });

  test('a failure sets exponential backoff and the next run skips without API calls', () => {
    const { root, cards, state } = setup();
    const gh = fakeGh(() => ({ status: 1, stdout: '', stderr: 'HTTP 403: API rate limit exceeded' }));
    const failed = runGitHubSync({ root, cards, state, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 5000 });
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('rate limit');
    expect(failed.nextAttemptAt).toBe(new Date(T0 + 5000 + 60_000).toISOString());
    expect(gh.calls.length).toBe(1);
    const map = loadGitHubMap(root);
    expect(map.failures.count).toBe(1);
    expect(map.failures.nextAttemptAt).toBeTruthy();
    expect(computeBackoffMs(1)).toBe(60_000);
    expect(computeBackoffMs(2)).toBe(120_000);
    expect(computeBackoffMs(8)).toBe(30 * 60_000);

    gh.calls.length = 0;
    const skipped = runGitHubSync({ root, cards, state, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 20_000 });
    expect(skipped.skipped).toBe('backoff');
    expect(gh.calls).toEqual([]);

    // After the backoff window a success resets failures and saves the Issue.
    const gh2 = fakeGh((args) => {
      if (args[0] === 'issue' && args[1] === 'create') return ok('https://github.com/CrimsonOnGit/Tycoon3D/issues/55');
      return ok('');
    });
    const root2 = tmpDir();
    saveGitHubMap(root2, createGitHubMap(new Date(T0).toISOString()));
    const ghFail = fakeGh(() => ({ status: 1, stdout: '', stderr: 'temporary 502' }));
    runGitHubSync({ root: root2, cards, state, repo: 'CrimsonOnGit/Tycoon3D', runner: ghFail.runner, now: () => T0 + 5000 });
    const retried = runGitHubSync({ root: root2, cards, state, repo: 'CrimsonOnGit/Tycoon3D', runner: gh2.runner, now: () => T0 + 5000 + 61_000 });
    expect(retried.ok).toBe(true);
    expect(retried.created).toEqual(['FND-030']);
    expect(loadGitHubMap(root2).failures.count).toBe(0);
    expect(loadGitHubMap(root2).failures.nextAttemptAt).toBeNull();
  });

  test('dry run reports what would sync without calling gh', () => {
    const { root, cards, state } = setup();
    const gh = fakeGh(() => ok(''));
    const result = runGitHubSync({ root, cards, state, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 + 5000, dryRun: true });
    expect(result.skipped).toBe('dry-run');
    expect(result.synced).toEqual(['FND-030']);
    expect(gh.calls).toEqual([]);
  });

  test('corrupt map is backed up and does not crash the board', () => {
    const root = tmpDir();
    saveGitHubMap(root, createGitHubMap(new Date(T0).toISOString()));
    writeFileSyncRaw(githubMapPath(root), '{broken');
    const map = loadGitHubMap(root, new Date(T0 + 1000).toISOString());
    expect(map.cards).toEqual({});
    expect(map.startedAt).toBe(new Date(T0 + 1000).toISOString());
  });
});

function writeFileSyncRaw(file: string, text: string): void {
  // Imported lazily to keep the top import list small and clear.
  require('node:fs').writeFileSync(file, text, 'utf8');
}

describe('GitHubSyncScheduler', () => {
  test('coalesces bursts into one debounced run and reruns once when work arrives during a run', async () => {
    let runs = 0;
    let release: (() => void) | null = null;
    const scheduler = new GitHubSyncScheduler(
      async () => {
        runs++;
        if (runs === 1) {
          await new Promise<void>((resolve) => { release = resolve; });
        }
        return { ok: true, synced: [], created: [], edited: [], skipped: 'nothing', map: createGitHubMap(new Date().toISOString()) };
      },
      { debounceMs: 5, minIntervalMs: 0 },
    );
    scheduler.schedule();
    scheduler.schedule();
    scheduler.schedule();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(runs).toBe(1);
    scheduler.schedule();
    scheduler.schedule();
    release!();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(runs).toBe(2);
    expect(scheduler.last?.skipped).toBe('nothing');
    scheduler.stop();
  });

  test('respects the minimum interval between runs', async () => {
    let runs = 0;
    const scheduler = new GitHubSyncScheduler(
      () => {
        runs++;
        return { ok: true, synced: [], created: [], edited: [], skipped: 'nothing', map: createGitHubMap(new Date().toISOString()) };
      },
      { debounceMs: 1, minIntervalMs: 60 },
    );
    await scheduler.flush();
    expect(runs).toBe(1);
    scheduler.schedule();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(runs).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(runs).toBe(2);
    scheduler.stop();
  });

  test('a throwing task is captured and stop cancels a pending run', async () => {
    const scheduler = new GitHubSyncScheduler(
      () => { throw new Error('boom'); },
      { debounceMs: 5, minIntervalMs: 0 },
    );
    const result = await scheduler.flush();
    expect(result?.ok).toBe(false);
    expect(result?.error).toBe('boom');
    let ran = false;
    const stopped = new GitHubSyncScheduler(
      () => { ran = true; return { ok: true, synced: [], created: [], edited: [], skipped: 'nothing', map: createGitHubMap(new Date().toISOString()) }; },
      { debounceMs: 10, minIntervalMs: 0 },
    );
    stopped.schedule();
    stopped.stop();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(ran).toBe(false);
  });
});

describe('open PR cache for Review & merge', () => {
  test('one gh pr list call fills the cache and failures keep the old cache', () => {
    const dir = tmpDir();
    const gh = fakeGh(() =>
      ok(JSON.stringify([
        { number: 111, title: 'FND-038: boundary', headRefName: 'card/FND-038-agent-a3' },
        { number: '110', title: 'FLT-032' },
        { title: 'no number' },
      ])),
    );
    const res = refreshOpenPrs({ root: dir, repo: 'CrimsonOnGit/Tycoon3D', runner: gh.runner, now: () => T0 });
    expect(res.ok).toBe(true);
    expect(res.count).toBe(2);
    expect(gh.calls.length).toBe(1);
    expect(gh.calls[0].slice(0, 4)).toEqual(['pr', 'list', '--repo', 'CrimsonOnGit/Tycoon3D']);
    const cached = loadOpenPrs(dir);
    expect(existsSync(openPrsPath(dir))).toBe(true);
    expect(cached?.updatedAt).toBe(new Date(T0).toISOString());
    expect(cached?.prs.map((pr) => pr.number)).toEqual([111, 110]);

    const failed = refreshOpenPrs({
      root: dir,
      repo: 'CrimsonOnGit/Tycoon3D',
      runner: () => ({ status: 1, stdout: '', stderr: 'rate limited' }),
      now: () => T0 + 60_000,
    });
    expect(failed.ok).toBe(false);
    expect(failed.skipped).toBe('error');
    expect(loadOpenPrs(dir)?.updatedAt).toBe(new Date(T0).toISOString());
    expect(parseOpenPrsJson('not json')).toBeNull();
  });

  test('skips without a repo and never calls gh', () => {
    const dir = tmpDir();
    const gh = fakeGh(() => ok('[]'));
    const res = refreshOpenPrs({
      root: dir,
      runner: gh.runner,
      gitRunner: () => ({ status: 1, stdout: '', stderr: 'no remote' }),
      now: () => T0,
    });
    expect(res.ok).toBe(false);
    expect(res.skipped).toBe('no-repo');
    expect(gh.calls.length).toBe(0);
  });
});
