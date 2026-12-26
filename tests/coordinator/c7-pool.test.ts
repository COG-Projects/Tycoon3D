import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCardDefinition } from '../../packages/coordinator/cards';
import { SYNC_WINDOW_TIMEOUT_MS } from '../../packages/coordinator/contract';
import type { OutboxHandlers } from '../../packages/coordinator/github';
import { scopeDigest, sha256Hex } from '../../packages/coordinator/paths';
import { renderCardContent } from '../../packages/coordinator/pool';
import type { QueueObservation } from '../../packages/coordinator/queue';
import {
  FakeGitHub,
  REVIEWER,
  REVIEWER2,
  WORKER,
  WORKER2,
  driveToAccepted,
  driveToChanges,
  expectCoordinatorError,
  latestSeq,
  makeEnv,
  seedManifest,
  seedSlots,
  tempDir,
} from './helpers';

function draftContent(
  id: string,
  opts: { deps?: string[]; write_paths?: string[]; title?: string; sweep?: boolean; integration?: boolean } = {},
): string {
  return renderCardContent({
    card_id: id,
    title: opts.title ?? `Card ${id}`,
    stage: 1,
    lane: 'core',
    size: 'S',
    deps: opts.deps ?? [],
    write_paths: opts.write_paths ?? [`src/pool/${id}.ts`],
    acceptance: ['checks pass'],
    ...(opts.sweep ? { sweep: true } : {}),
    ...(opts.integration ? { integration: true } : {}),
  });
}

function obs(prNodeId: string, headSha: string | null, extra: Partial<QueueObservation> = {}): QueueObservation {
  return {
    pr_node_id: prNodeId,
    head_sha: headSha,
    in_queue: false,
    merged: false,
    merge_commit_sha: null,
    removal_reason: null,
    removed_before_commit: null,
    queue_entry_id: null,
    queue_entry_state: null,
    ...extra,
  };
}

interface SyncTracker {
  head_sha: string;
  calls: number;
  expected: (call: number) => string;
  rejection: string | null;
}

/** Fake sync_pr handler: files flow with a queue entry and expected merge sha. */
function syncHandlers(tracker: SyncTracker): { fake: FakeGitHub; handlers: OutboxHandlers } {
  const fake = new FakeGitHub();
  const base = fake.handlers();
  const handlers: OutboxHandlers = {
    ...base,
    sync_pr: {
      readBack: async () => ({ status: 'absent' }),
      execute: async (payload: any) => {
        if (tracker.rejection) {
          const error = tracker.rejection;
          tracker.rejection = null;
          return { status: 'rejected', error };
        }
        tracker.calls += 1;
        tracker.head_sha = sha256Hex(`${JSON.stringify(payload.files ?? [])}|${payload.marker ?? ''}`).slice(0, 40);
        const prNumber = 500 + tracker.calls;
        return {
          status: 'done',
          result: {
            pr_number: prNumber,
            pr_node_id: `PR_sync_${prNumber}`,
            url: `https://github.com/COG-Projects/Tycoon3D/pull/${prNumber}`,
            head_sha: tracker.head_sha,
            queue_entry_id: `MQ_sync_${tracker.calls}`,
            expected_merge_sha: tracker.expected(1),
            merged: false,
          },
        };
      },
    },
  };
  return { fake, handlers };
}

describe('v5 reviewer pool work and card sync (C7)', () => {
  test('unlock-first ordering picks the card with the most non-accepted dependents; ties stay oldest first', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'ORD-OLD', scope: ['src/ord/old.ts'] });
    env.clock.advance(10);
    env.c.addCard({ id: 'ORD-HUB', scope: ['src/ord/hub.ts'] });
    env.clock.advance(10);
    env.c.addCard({ id: 'ORD-USER1', scope: ['src/ord/u1.ts'], deps: ['ORD-HUB'] });
    env.clock.advance(10);
    env.c.addCard({ id: 'ORD-USER2', scope: ['src/ord/u2.ts'], deps: ['ORD-HUB'], status: 'blocked' });
    env.clock.advance(10);
    env.c.addCard({ id: 'ORD-OTHER', scope: ['src/ord/other.ts'] });
    env.clock.advance(10);
    // An accepted dependent must not count toward unlock weight.
    env.c.addCard({ id: 'ORD-ACC', scope: ['src/ord/acc.ts'], deps: ['ORD-OTHER'], status: 'accepted' });

    const report = env.c.poolReport(REVIEWER);
    const ordered = report.ready.map((row: any) => row.card_id);
    // Unlock count first, then creation time, then card ID (same as the claim path).
    expect(ordered).toEqual(['ORD-HUB', 'ORD-OLD', 'ORD-OTHER', 'ORD-USER1']);
    expect(report.ready[0].unlock_count).toBe(2);
    expect(report.ready[1].unlock_count).toBe(0);
    expect(report.ready[2].unlock_count).toBe(0);
    expect(report.ready.every((row: any) => row.claimable_now)).toBe(true);

    const first = await env.c.wait(WORKER, { cursor: latestSeq(env.c), timeoutMs: 250 });
    expect(first.events.find((event: any) => event.type === 'card.claimable')?.payload.card_id).toBe('ORD-HUB');
    env.c.claimCard(WORKER, 'ORD-HUB');
    const second = await env.c.wait(WORKER2, { cursor: latestSeq(env.c), timeoutMs: 250 });
    expect(second.events.find((event: any) => event.type === 'card.claimable')?.payload.card_id).toBe('ORD-OLD');
    expectCoordinatorError(() => env.c.poolReport(WORKER), 'NOT_OWNER');
    env.close();
  });

  test('pool sync lock derives existing-card digests from docs/backlog files, not drifted DB rows', () => {
    const repoDir = tempDir('v5-sync-repo-');
    const content = draftContent('POOL-001', { title: 'Pool one' });
    mkdirSync(join(repoDir, 'docs', 'backlog'), { recursive: true });
    writeFileSync(join(repoDir, 'docs', 'backlog', 'POOL-001.md'), content, 'utf8');
    const env = makeEnv({ repoDir });
    seedSlots(env.c);
    seedManifest(env.c);
    // A legacy scope expansion left the DB row's scope_digest out of date.
    env.c.addCard({
      id: 'POOL-001',
      scope: ['src/pool/POOL-001.ts', 'src/pool/legacy-extra.ts'],
      hash: sha256Hex('stale db hash'),
    });
    const draft = env.c.proposeCard(REVIEWER, { content: draftContent('POOL-002') });
    env.c.approveDraft(REVIEWER, draft.draft_id);
    const sync = env.c.requestPoolSync(REVIEWER);
    const row = env.c.listOutbox().find((entry: any) => entry.dedupe_key === `sync:${sync.sync_run_id}`);
    const files = row!.payload.files as Array<{ path: string; content: string }>;
    const lock = JSON.parse(files.find((file) => file.path === 'docs/workflow-v5/cards.lock.json')!.content);
    const parsed = parseCardDefinition(content, 'POOL-001.md');
    expect(lock.card_count).toBe(2);
    expect(lock.cards['POOL-001']).toEqual({ sha256: parsed.sha256, scope_digest: scopeDigest(parsed.writePaths) });
    expect(lock.cards['POOL-001']).not.toEqual({
      sha256: sha256Hex('stale db hash'),
      scope_digest: env.c.cardView('POOL-001').scope_digest,
    });
    expect(lock.cards['POOL-002']).toEqual({ sha256: draft.sha256, scope_digest: draft.scope_digest });
    env.close();
  });

  test('pool approve rejects a non-integration draft that overlaps a non-integration board card in any status', () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cases = [
      { card: 'OVR-001', draft: 'DRF-101', status: 'ready', path: 'src/pool/ready-overlap.ts' },
      { card: 'OVR-002', draft: 'DRF-102', status: 'blocked', path: 'src/pool/blocked-overlap.ts' },
      { card: 'OVR-003', draft: 'DRF-103', status: 'accepted', path: 'src/pool/accepted-overlap.ts' },
    ] as const;
    for (const entry of cases) {
      env.c.addCard({ id: entry.card, scope: [entry.path], status: entry.status });
      const draft = env.c.proposeCard(REVIEWER, { content: draftContent(entry.draft, { write_paths: [entry.path] }) });
      const error = expectCoordinatorError(() => env.c.approveDraft(REVIEWER, draft.draft_id), 'SCOPE_VIOLATION');
      expect(error.message).toContain(entry.card);
      expect(error.message).toContain(entry.path);
      expect(env.c.getDraft(REVIEWER, draft.draft_id).state).toBe('proposed');
    }
    env.close();
  });

  test('pool approve rejects literal parent/child write-path coverage in both directions', () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'OVR-401', scope: ['src/pool/dir'] });
    const child = env.c.proposeCard(REVIEWER, { content: draftContent('DRF-501', { write_paths: ['src/pool/dir/file.ts'] }) });
    const childError = expectCoordinatorError(() => env.c.approveDraft(REVIEWER, child.draft_id), 'SCOPE_VIOLATION');
    expect(childError.message).toContain('OVR-401');
    expect(childError.message).toContain('src/pool/dir/file.ts');

    env.c.addCard({ id: 'OVR-402', scope: ['src/pool/tree/file.ts'] });
    const parent = env.c.proposeCard(REVIEWER, { content: draftContent('DRF-502', { write_paths: ['src/pool/tree'] }) });
    const parentError = expectCoordinatorError(() => env.c.approveDraft(REVIEWER, parent.draft_id), 'SCOPE_VIOLATION');
    expect(parentError.message).toContain('OVR-402');
    expect(parentError.message).toContain('src/pool/tree/file.ts');

    const draftParent = env.c.proposeCard(REVIEWER, { content: draftContent('DRF-503', { write_paths: ['src/pool/drafts-dir'] }) });
    const draftChild = env.c.proposeCard(REVIEWER, { content: draftContent('DRF-504', { write_paths: ['src/pool/drafts-dir/child.ts'] }) });
    const draftError = expectCoordinatorError(() => env.c.approveDraft(REVIEWER, draftChild.draft_id), 'SCOPE_VIOLATION');
    expect(draftError.message).toContain('DRF-503');
    expect(draftError.message).toContain('src/pool/drafts-dir/child.ts');
    expect(env.c.getDraft(REVIEWER, draftParent.draft_id).state).toBe('proposed');
    expect(env.c.getDraft(REVIEWER, draftChild.draft_id).state).toBe('proposed');
    env.close();
  });

  test('pool approve rejects a non-integration draft that overlaps a proposed or approved draft', () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const proposed = env.c.proposeCard(REVIEWER, { content: draftContent('DRF-201', { write_paths: ['src/pool/proposed-shared.ts'] }) });
    const overlapping = env.c.proposeCard(REVIEWER, { content: draftContent('DRF-202', { write_paths: ['src/pool/proposed-shared.ts'] }) });
    const proposedError = expectCoordinatorError(() => env.c.approveDraft(REVIEWER, overlapping.draft_id), 'SCOPE_VIOLATION');
    expect(proposedError.message).toContain('DRF-201');
    expect(proposedError.message).toContain(`draft ${proposed.draft_id}`);
    expect(proposedError.message).toContain('src/pool/proposed-shared.ts');
    expect(env.c.getDraft(REVIEWER, overlapping.draft_id).state).toBe('proposed');

    const approved = env.c.proposeCard(REVIEWER, { content: draftContent('DRF-203', { write_paths: ['src/pool/approved-shared.ts'] }) });
    expect(env.c.approveDraft(REVIEWER, approved.draft_id).state).toBe('approved');
    const later = env.c.proposeCard(REVIEWER, { content: draftContent('DRF-204', { write_paths: ['src/pool/approved-shared.ts'] }) });
    const approvedError = expectCoordinatorError(() => env.c.approveDraft(REVIEWER, later.draft_id), 'SCOPE_VIOLATION');
    expect(approvedError.message).toContain('DRF-203');
    expect(approvedError.message).toContain(`draft ${approved.draft_id}`);
    expect(approvedError.message).toContain('src/pool/approved-shared.ts');
    expect(env.c.getDraft(REVIEWER, later.draft_id).state).toBe('proposed');
    env.close();
  });

  test('pool approve allows overlapping drafts with integration: true and non-overlapping drafts', () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'OVR-301', scope: ['src/pool/card-shared.ts'] });
    const cardDraft = env.c.proposeCard(REVIEWER, { content: draftContent('DRF-301', { write_paths: ['src/pool/card-shared.ts'] }) });
    expectCoordinatorError(() => env.c.approveDraft(REVIEWER, cardDraft.draft_id), 'SCOPE_VIOLATION');
    const integrationDraft = env.c.proposeCard(REVIEWER, {
      content: draftContent('DRF-302', { write_paths: ['src/pool/card-shared.ts'], integration: true }),
    });
    expect(env.c.approveDraft(REVIEWER, integrationDraft.draft_id).state).toBe('approved');

    const openDraft = env.c.proposeCard(REVIEWER, { content: draftContent('DRF-303', { write_paths: ['src/pool/draft-shared.ts'] }) });
    const integrationOverDraft = env.c.proposeCard(REVIEWER, {
      content: draftContent('DRF-304', { write_paths: ['src/pool/draft-shared.ts'], integration: true }),
    });
    expect(env.c.approveDraft(REVIEWER, integrationOverDraft.draft_id).state).toBe('approved');
    expect(env.c.getDraft(REVIEWER, openDraft.draft_id).state).toBe('proposed');

    const freeDraft = env.c.proposeCard(REVIEWER, { content: draftContent('DRF-305', { write_paths: ['src/pool/free.ts'] }) });
    expect(env.c.approveDraft(REVIEWER, freeDraft.draft_id).state).toBe('approved');

    // A board card whose card file says integration: true does not block an overlapping draft.
    const repoDir = tempDir('v5-integration-repo-');
    mkdirSync(join(repoDir, 'docs', 'backlog'), { recursive: true });
    writeFileSync(
      join(repoDir, 'docs', 'backlog', 'INT-001.md'),
      draftContent('INT-001', { integration: true, write_paths: ['src/pool/integrated.ts'] }),
      'utf8',
    );
    const env2 = makeEnv({ repoDir });
    seedSlots(env2.c);
    seedManifest(env2.c);
    env2.c.addCard({ id: 'INT-001', scope: ['src/pool/integrated.ts'] });
    env2.c.addCard({ id: 'INT-002', scope: ['src/main.ts'] });
    const overIntegration = env2.c.proposeCard(REVIEWER, { content: draftContent('DRF-401', { write_paths: ['src/pool/integrated.ts'] }) });
    expect(env2.c.approveDraft(REVIEWER, overIntegration.draft_id).state).toBe('approved');
    // A hot-path card without a card file (tests) is inferred integration as well.
    const overHot = env2.c.proposeCard(REVIEWER, { content: draftContent('DRF-402', { write_paths: ['src/main.ts'] }) });
    expect(env2.c.approveDraft(REVIEWER, overHot.draft_id).state).toBe('approved');
    env2.close();
    env.close();
  });

  test('split can create integration: true drafts that share src/main.ts with each other and their source card', () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'SPL-201', scope: ['src/main.ts'] });
    const split = env.c.splitCard(REVIEWER, 'SPL-201', {
      drafts: [
        { content: draftContent('SPL-202', { write_paths: ['src/main.ts'], integration: true }) },
        { content: draftContent('SPL-203', { write_paths: ['src/main.ts', 'src/pool/part.ts'], integration: true }) },
      ],
    });
    expect(env.c.approveDraft(REVIEWER, split.drafts[0].draft_id).state).toBe('approved');
    expect(env.c.approveDraft(REVIEWER, split.drafts[1].draft_id).state).toBe('approved');
    env.close();
  });

  test('reviewer drafts: propose, approve, reject and sync create ready cards through the sync PR lifecycle', async () => {
    const tracker: SyncTracker = {
      head_sha: '',
      calls: 0,
      expected: () => 'e'.repeat(40),
      rejection: null,
    };
    const { fake, handlers } = syncHandlers(tracker);
    const env = makeEnv({ fake, handlers });
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'POOL-001', scope: ['src/pool/base.ts'], hash: sha256Hex('POOL-001 file') });

    // Workers cannot do pool work.
    expectCoordinatorError(() => env.c.proposeCard(WORKER, { content: draftContent('POOL-002') }), 'NOT_OWNER');
    expectCoordinatorError(() => env.c.auditAccepted(WORKER, { card_id: 'POOL-001', verdict: 'ok', note: 'x' }), 'NOT_OWNER');

    // Authoring errors are refused at proposal time.
    expectCoordinatorError(
      () => env.c.proposeCard(REVIEWER, { content: draftContent('POOL-003', { write_paths: ['.github/workflows/ci.yml'] }) }),
      'GATE_PATH_PROTECTED',
    );
    expectCoordinatorError(
      () => env.c.proposeCard(REVIEWER, { content: draftContent('POOL-004', { write_paths: ['src/pool/*.ts'] }) }),
      'SCOPE_VIOLATION',
    );
    expectCoordinatorError(
      () => env.c.proposeCard(REVIEWER, { content: draftContent('POOL-005', { deps: ['POOL-099'] }) }),
      'INVALID_REQUEST',
    );
    expectCoordinatorError(
      () => env.c.proposeCard(REVIEWER, { content: draftContent('POOL-001', { write_paths: ['src/pool/base.ts'] }) }),
      'CARD_STATE',
    );

    const draft = env.c.proposeCard(REVIEWER, { content: draftContent('POOL-002'), note: 'split from POOL-001' });
    expect(draft.state).toBe('proposed');
    expect(draft.author_slot).toBe(REVIEWER);
    expect(env.c.listDrafts(REVIEWER, { state: 'proposed' }).length).toBe(1);
    expectCoordinatorError(() => env.c.proposeCard(REVIEWER2, { content: draftContent('POOL-002') }), 'CARD_STATE');
    expectCoordinatorError(() => env.c.withdrawDraft(REVIEWER2, draft.draft_id), 'NOT_OWNER');
    expectCoordinatorError(() => env.c.requestPoolSync(REVIEWER), 'CARD_STATE');

    const approved = env.c.approveDraft(REVIEWER, draft.draft_id, { note: 'looks good' });
    expect(approved.state).toBe('approved');
    expect(env.c.countEvents('pool.draft.approved')).toBe(1);

    const sync = env.c.requestPoolSync(REVIEWER);
    expect(sync.sync_state).toBe('pending');
    expect(sync.lock_updated).toBe(true);
    expect(sync.files).toEqual(['docs/backlog/POOL-002.md', 'docs/workflow-v5/cards.lock.json']);
    expect(env.c.getMetaValue('sync_state')).toBe('pending');
    expectCoordinatorError(() => env.c.requestPoolSync(REVIEWER), 'SYNC_PENDING');
    expectCoordinatorError(() => env.c.rejectDraft(REVIEWER, draft.draft_id), 'SYNC_PENDING');
    expectCoordinatorError(() => env.c.withdrawDraft(REVIEWER, draft.draft_id), 'CARD_STATE');

    const outboxRow = env.c.listOutbox().find((row: any) => row.dedupe_key === `sync:${sync.sync_run_id}`);
    expect(outboxRow).toBeTruthy();
    const files = outboxRow!.payload.files as Array<{ path: string; content: string }>;
    expect(files.map((file) => file.path)).toEqual(['docs/backlog/POOL-002.md', 'docs/workflow-v5/cards.lock.json']);
    expect(files[0]!.content).toBe(draft.content);
    const lock = JSON.parse(files[1]!.content);
    expect(lock.version).toBe(1);
    expect(lock.card_count).toBe(2);
    expect(lock.cards['POOL-001']).toEqual({ sha256: sha256Hex('POOL-001 file'), scope_digest: env.c.cardView('POOL-001').scope_digest });
    expect(lock.cards['POOL-002']).toEqual({ sha256: draft.sha256, scope_digest: draft.scope_digest });

    expect(env.c.queuePrNodeIds()).toEqual([]);
    const dispatched = await env.c.dispatchOutbox();
    expect(dispatched.items.map((item: any) => item.action)).toEqual(['sync_pr']);
    expect(tracker.calls).toBe(1);
    expect(env.c.getMetaValue('sync_state')).toBe('queued');
    expect(env.c.queuePrNodeIds()).toEqual(['PR_sync_501']);
    expect(env.c.status().sync_pr).toMatchObject({ pr_number: 501, draft_ids: [draft.draft_id] });
    // The sync PR node id stays in the poller input while the sync is queued.
    expect(env.c.queuePrNodeIds()).toContain('PR_sync_501');

    // A merge proof on the wrong head or wrong merge SHA never completes the sync.
    const badHead = env.c.applyQueueObservations([
      obs('PR_sync_501', 'b'.repeat(40), { merged: true, merge_commit_sha: 'e'.repeat(40) }),
    ]);
    expect(badHead.skipped).toBe(1);
    const badMerge = env.c.applyQueueObservations([
      obs('PR_sync_501', tracker.head_sha, { merged: true, merge_commit_sha: '1'.repeat(40) }),
    ]);
    expect(badMerge.skipped).toBe(1);
    expect(env.c.getMetaValue('sync_state')).toBe('queued');
    expect(env.c.countEvents('sync.proof_mismatch')).toBe(2);
    expect(env.c.cardRow('POOL-002')).toBeNull();

    // Correct merge proof creates the ready card and returns to idle.
    const merged = env.c.applyQueueObservations([
      obs('PR_sync_501', tracker.head_sha, { merged: true, merge_commit_sha: 'e'.repeat(40) }),
    ]);
    expect(merged.merged).toBe(1);
    expect(env.c.getMetaValue('sync_state')).toBe('idle');
    expect(env.c.queuePrNodeIds()).toEqual([]);
    expect(env.c.status().sync_pr).toBeNull();
    const row = env.c.db.query("SELECT status, deps, scope, hash, redefinition_required FROM cards WHERE id = 'POOL-002'").get() as any;
    expect(row.status).toBe('ready');
    expect(JSON.parse(row.deps)).toEqual([]);
    expect(JSON.parse(row.scope)).toEqual(['src/pool/POOL-002.ts']);
    expect(row.hash).toBe(draft.sha256);
    expect(row.redefinition_required).toBe(0);
    expect(env.c.listDrafts(REVIEWER, { state: 'synced' }).length).toBe(1);
    expect(env.c.activeLocks().length).toBe(0);
    expect(env.c.getSyncRun(sync.sync_run_id).state).toBe('merged');
    expect(env.c.claimCard(WORKER, 'POOL-002').epoch).toBe(1);

    // A second sync merges straight from the outbox (adopted merge read-back).
    const draft2 = env.c.proposeCard(REVIEWER, { content: draftContent('POOL-007', { deps: ['POOL-002'] }) });
    env.c.approveDraft(REVIEWER, draft2.draft_id);
    const sync2 = env.c.requestPoolSync(REVIEWER);
    tracker.expected = () => 'f'.repeat(40);
    tracker.head_sha = '';
    const h = (handlers.sync_pr as any).execute;
    (handlers.sync_pr as any).execute = async (payload: any) => {
      const result = await h(payload, { coordinator_epoch: 1, now: env.clock.now(), dedupe_key: `sync:${sync2.sync_run_id}` });
      if (result.status === 'done') result.result = { ...result.result, merged: true, merge_commit_sha: 'f'.repeat(40) };
      return result;
    };
    await env.c.dispatchOutbox();
    expect(env.c.getMetaValue('sync_state')).toBe('idle');
    expect((env.c.db.query("SELECT status FROM cards WHERE id = 'POOL-007'").get() as any).status).toBe('ready');
    env.close();
  });

  test('split blocks wide cards, withdraw/reject close drafts, accepted audits add follow-up drafts', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'SPL-001', title: 'wide card', scope: ['src/spl/**'] });

    const split = env.c.splitCard(REVIEWER, 'SPL-001', {
      drafts: [
        { content: draftContent('SPL-002', { write_paths: ['src/spl/a.ts'] }) },
        { content: draftContent('SPL-003', { write_paths: ['src/spl/b.ts'], deps: ['SPL-002'] }) },
      ],
      note: 'too wide',
    });
    expect(split.status).toBe('blocked');
    expect(split.redefinition_required).toBe(true);
    expect(split.drafts.length).toBe(2);
    expect(split.drafts[0].split_of).toBe('SPL-001');
    expect(split.drafts[1].split_of).toBe('SPL-001');
    const blockedRow = env.c.db.query("SELECT status, redefinition_required FROM cards WHERE id = 'SPL-001'").get() as any;
    expect(blockedRow.status).toBe('blocked');
    expect(blockedRow.redefinition_required).toBe(1);
    expect(env.c.countEvents('card.blocked')).toBe(1);
    expectCoordinatorError(() => env.c.claimCard(WORKER, 'SPL-001'), 'CARD_STATE');
    const report = env.c.poolReport(REVIEWER);
    expect(report.redefined_blocked.map((row: any) => row.card_id)).toEqual(['SPL-001']);
    expect(report.drafts.counts.proposed).toBe(2);
    expect(report.drafts.proposed.map((row: any) => row.card_id)).toEqual(['SPL-002', 'SPL-003']);

    const withdrawn = env.c.withdrawDraft(REVIEWER, split.drafts[1].draft_id);
    expect(withdrawn.state).toBe('withdrawn');
    // The withdrawn card ID is free again; the first draft still approves.
    const approved = env.c.approveDraft(REVIEWER, split.drafts[0].draft_id);
    expect(approved.state).toBe('approved');
    const rejected = env.c.rejectDraft(REVIEWER, split.drafts[0].draft_id, { note: 'no longer needed' });
    expect(rejected.state).toBe('rejected');
    expect(env.c.listDrafts(REVIEWER).length).toBe(2);
    expect(env.c.getDraft(REVIEWER, split.drafts[0].draft_id).state).toBe('rejected');

    // Accepted cards are immutable: no split, audit records verdicts and optional follow-up drafts.
    await driveToAccepted(env, 'SPL-100');
    expectCoordinatorError(
      () => env.c.splitCard(REVIEWER, 'SPL-100', { drafts: [{ content: draftContent('SPL-101') }] }),
      'CARD_STATE',
    );
    const audit = env.c.auditAccepted(REVIEWER, {
      card_id: 'SPL-100',
      verdict: 'follow_up',
      note: 'hardening needed',
      follow_up: { content: draftContent('SPL-102', { write_paths: ['tests/coordinator/c7-followup.test.ts'] }) },
    });
    expect(audit.verdict).toBe('follow_up');
    expect(audit.follow_up_card_id).toBe('SPL-102');
    expect(audit.follow_up_draft_id).toBeGreaterThan(0);
    const audits = env.c.poolReport(REVIEWER).audits;
    expect(audits[0]).toMatchObject({ card_id: 'SPL-100', verdict: 'follow_up', follow_up_card_id: 'SPL-102' });
    expectCoordinatorError(() => env.c.auditAccepted(REVIEWER, { card_id: 'SPL-100', verdict: 'other', note: 'x' }), 'INVALID_REQUEST');
    expectCoordinatorError(() => env.c.auditAccepted(REVIEWER, { card_id: 'SPL-100', verdict: 'ok', note: ' ' }), 'INVALID_REQUEST');
    expectCoordinatorError(() => env.c.auditAccepted(REVIEWER, { card_id: 'SPL-002', verdict: 'ok', note: 'x' }), 'NOT_FOUND');
    env.close();
  });

  test('split rewrites a changes card: ends the active claim and releases locks', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToChanges(env, 'CHS-001', { worker: WORKER, reviewer: REVIEWER });
    const before = env.c.cardView('CHS-001');
    expect(before.status).toBe('changes');
    expect(before.locks.length).toBe(0);
    expect(before.active_claim.state).toBe('changes');
    const oldClaimId = before.active_claim.claim_id;
    const split = env.c.splitCard(REVIEWER, 'CHS-001', {
      drafts: [{ content: draftContent('CHS-002', { write_paths: ['src/chs/new.ts'] }) }],
      note: 'definition gap after changes',
    });
    expect(split.status).toBe('blocked');
    expect(split.redefinition_required).toBe(true);
    expect(split.drafts.length).toBe(1);
    expect(split.drafts[0].split_of).toBe('CHS-001');
    const view = env.c.cardView('CHS-001');
    expect(view.status).toBe('blocked');
    expect(view.locks.length).toBe(0);
    expect(view.active_claim).toBeNull();
    const oldClaim = env.c.claimView(oldClaimId);
    expect(oldClaim.state).toBe('redefine');
    expect(oldClaim.ended_at).toBeTruthy();
    expect(env.c.countEvents('card.blocked')).toBe(1);
    expect(env.c.activeLocks().length).toBe(0);
    env.close();
  });

  test('sync PR ejection with an unknown reason is held for the grace window, then a merge completes the sync', async () => {
    const tracker: SyncTracker = { head_sha: '', calls: 0, expected: () => 'e'.repeat(40), rejection: null };
    const { fake, handlers } = syncHandlers(tracker);
    const env = makeEnv({ fake, handlers });
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'TR-001', scope: ['src/tr/base.ts'], hash: 'a'.repeat(64) });
    const draft = env.c.proposeCard(REVIEWER, { content: draftContent('TR-002') });
    env.c.approveDraft(REVIEWER, draft.draft_id);
    env.c.requestPoolSync(REVIEWER);
    await env.c.dispatchOutbox();
    expect(env.c.getMetaValue('sync_state')).toBe('queued');
    const unknown = obs('PR_sync_501', tracker.head_sha, { removal_reason: 'unknown', pr_state: 'OPEN' });
    expect(env.c.applyQueueObservations([unknown]).skipped).toBe(1);
    expect(env.c.getMetaValue('sync_state')).toBe('queued');
    expect(env.c.countEvents('sync.ejected')).toBe(0);
    expect(env.c.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'sync.removal_recheck'").get()).toMatchObject({ n: 1 });
    env.clock.advance(5_000);
    expect(env.c.applyQueueObservations([unknown]).skipped).toBe(1);
    expect(env.c.getMetaValue('sync_state')).toBe('queued');
    const merged = env.c.applyQueueObservations([
      obs('PR_sync_501', tracker.head_sha, { merged: true, merge_commit_sha: 'e'.repeat(40) }),
    ]);
    expect(merged.merged).toBe(1);
    expect(env.c.getMetaValue('sync_state')).toBe('idle');
    expect((env.c.db.query("SELECT status FROM cards WHERE id = 'TR-002'").get() as any).status).toBe('ready');
    env.close();
  });

  test('sync PR ejection with an unknown reason past the grace window blocks the sync window', async () => {
    const tracker: SyncTracker = { head_sha: '', calls: 0, expected: () => 'e'.repeat(40), rejection: null };
    const { fake, handlers } = syncHandlers(tracker);
    const env = makeEnv({ fake, handlers });
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'TR-101', scope: ['src/tr/base.ts'], hash: 'a'.repeat(64) });
    const draft = env.c.proposeCard(REVIEWER, { content: draftContent('TR-102') });
    env.c.approveDraft(REVIEWER, draft.draft_id);
    env.c.requestPoolSync(REVIEWER);
    await env.c.dispatchOutbox();
    const unknown = obs('PR_sync_501', tracker.head_sha, { removal_reason: 'unknown', pr_state: 'OPEN' });
    expect(env.c.applyQueueObservations([unknown]).skipped).toBe(1);
    env.clock.advance(30_001);
    expect(env.c.applyQueueObservations([unknown]).skipped).toBe(1);
    expect(env.c.getMetaValue('sync_state')).toBe('blocked');
    expect(env.c.countEvents('sync.ejected')).toBe(1);
    expect(env.c.countEvents('sync.blocked')).toBe(1);
    expect(env.c.cardRow('TR-102')).toBeNull();
    env.close();
  });

  test('sync PR ejection retries once, blocks on the second ejection, and a revised draft can sync again', async () => {
    const tracker: SyncTracker = {
      head_sha: '',
      calls: 0,
      expected: (call) => (call === 1 ? 'e' : 'f').repeat(40),
      rejection: null,
    };
    const { fake, handlers } = syncHandlers(tracker);
    const env = makeEnv({ fake, handlers });
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'EJ-001', scope: ['src/ej/base.ts'], hash: 'a'.repeat(64) });
    const draft = env.c.proposeCard(REVIEWER, { content: draftContent('EJ-002') });
    env.c.approveDraft(REVIEWER, draft.draft_id);
    const sync1 = env.c.requestPoolSync(REVIEWER);
    await env.c.dispatchOutbox();
    expect(env.c.getMetaValue('sync_state')).toBe('queued');
    expect(env.c.queuePrNodeIds()).toEqual(['PR_sync_501']);

    // First failed_checks ejection: retry once after the cooldown, same drafts.
    const first = env.c.applyQueueObservations([
      obs('PR_sync_501', tracker.head_sha, { removal_reason: 'failed_checks', removed_before_commit: 'e'.repeat(40) }),
    ]);
    expect(first.retried).toBe(1);
    expect(env.c.getMetaValue('sync_state')).toBe('pending');
    expect(env.c.countEvents('sync.ejected')).toBe(1);
    expect(env.c.countEvents('sync.retry_scheduled')).toBe(1);
    const keys = env.c
      .listOutbox()
      .filter((row: any) => row.action === 'sync_pr')
      .map((row: any) => `${row.dedupe_key}:${row.state}`);
    expect(keys).toContain(`sync:${sync1.sync_run_id}:done`);
    const retryRow = env.c.listOutbox().find((row: any) => row.dedupe_key === `sync:${sync1.sync_run_id}:retry:1`);
    expect(retryRow).toBeTruthy();
    env.clock.advance(120_000);
    const retried = await env.c.dispatchOutbox();
    expect(retried.items.map((item: any) => item.action)).toEqual(['sync_pr']);
    expect(tracker.calls).toBe(2);
    expect(env.c.getMetaValue('sync_state')).toBe('queued');
    expect(env.c.queuePrNodeIds()).toEqual(['PR_sync_502']);

    // Second failed_checks ejection: blocked, queued outbox rows cancelled.
    const second = env.c.applyQueueObservations([
      obs('PR_sync_502', tracker.head_sha, { removal_reason: 'failed_checks', removed_before_commit: 'f'.repeat(40) }),
    ]);
    expect(second.skipped).toBe(1);
    expect(env.c.getMetaValue('sync_state')).toBe('blocked');
    expect(env.c.countEvents('sync.blocked')).toBe(1);
    expect(
      env.c.listOutbox().filter((row: any) => row.action === 'sync_pr' && ['pending', 'in_flight'].includes(row.state)).length,
    ).toBe(0);
    expect(env.c.getSyncRun(sync1.sync_run_id).state).toBe('blocked');
    expect(env.c.poolReport(REVIEWER).sync).toMatchObject({ state: 'blocked' });
    expect(env.c.cardRow('EJ-002')).toBeNull();
    expect(env.c.listDrafts(REVIEWER, { state: 'approved' }).length).toBe(1);

    // Reviewer replaces the bad draft, then a new sync run starts from blocked.
    env.c.rejectDraft(REVIEWER, draft.draft_id, { note: 'CI failed; narrower scope' });
    const fixed = env.c.proposeCard(REVIEWER, {
      content: draftContent('EJ-003', { write_paths: ['src/ej/narrow.ts'] }),
    });
    env.c.approveDraft(REVIEWER, fixed.draft_id);
    const sync2 = env.c.requestPoolSync(REVIEWER);
    expect(sync2.sync_state).toBe('pending');
    expect(sync2.sync_run_id).not.toBe(sync1.sync_run_id);
    // The blocked queued PR leaves the queue through its own dequeue_pr row first.
    const next = await env.c.dispatchOutbox();
    expect(next.items.map((item: any) => item.action)).toEqual(['dequeue_pr', 'sync_pr']);
    expect(env.c.getMetaValue('sync_state')).toBe('queued');
    expect(env.c.queuePrNodeIds()).toEqual(['PR_sync_503']);
    env.close();
  });

  test('timeout while the sync PR is queued blocks the window and dequeues the sync PR', async () => {
    const tracker: SyncTracker = { head_sha: '', calls: 0, expected: () => 'e'.repeat(40), rejection: null };
    const { fake, handlers } = syncHandlers(tracker);
    const env = makeEnv({ fake, handlers });
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'TQ-001', scope: ['src/tq/base.ts'], hash: 'a'.repeat(64) });
    const draft = env.c.proposeCard(REVIEWER, { content: draftContent('TQ-002') });
    env.c.approveDraft(REVIEWER, draft.draft_id);
    env.c.requestPoolSync(REVIEWER);
    await env.c.dispatchOutbox();
    expect(env.c.getMetaValue('sync_state')).toBe('queued');
    expect(env.c.queuePrNodeIds()).toEqual(['PR_sync_501']);

    env.clock.advance(SYNC_WINDOW_TIMEOUT_MS + 1);
    env.c.maintenance();
    expect(env.c.getMetaValue('sync_state')).toBe('blocked');
    expect(env.c.queuePrNodeIds()).toEqual([]);
    const dequeueRow = env.c.listOutbox().find((row: any) => row.action === 'dequeue_pr' && row.payload.sync_run_id != null);
    expect(dequeueRow).toBeTruthy();
    expect(dequeueRow!.payload.pr_node_id).toBe('PR_sync_501');
    expect(dequeueRow!.state).toBe('pending');
    expect(
      env.c.listOutbox().filter((row: any) => row.action === 'sync_pr' && ['pending', 'in_flight'].includes(row.state)).length,
    ).toBe(0);
    // A blocked sync never dispatches another sync_pr call.
    env.clock.advance(120_000);
    await env.c.dispatchOutbox();
    expect(tracker.calls).toBe(1);
    expect(env.c.listOutbox().find((row: any) => row.action === 'dequeue_pr' && row.payload.sync_run_id != null)!.state).toBe('done');
    env.close();
  });

  test('sync window timeout and rejected sync PR block the window and cancel pending sync outbox rows', async () => {
    const fake = new FakeGitHub();
    const handlers: OutboxHandlers = {
      ...fake.handlers(),
      sync_pr: {
        readBack: async () => ({ status: 'absent' }),
        execute: async () => ({ status: 'rejected', error: 'sync PR CI gate failed: CI gate completed with failure' }),
      },
    };
    const env = makeEnv({ fake, handlers });
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'TO-001', scope: ['src/to/base.ts'], hash: 'a'.repeat(64) });
    const draft = env.c.proposeCard(REVIEWER, { content: draftContent('TO-002') });
    env.c.approveDraft(REVIEWER, draft.draft_id);
    const sync = env.c.requestPoolSync(REVIEWER);
    await env.c.dispatchOutbox();
    expect(env.c.getMetaValue('sync_state')).toBe('blocked');
    expect(env.c.countEvents('sync.blocked')).toBe(1);
    expect(env.c.status().sync_pr).toMatchObject({ sync_run_id: sync.sync_run_id });
    expect(env.c.status().sync_pr.blocked_reason).toMatch(/CI gate failed/);
    expect(env.c.listDrafts(REVIEWER, { state: 'approved' }).length).toBe(1);

    // A second run left pending (no dispatch) times out through maintenance().
    const sync2 = env.c.requestPoolSync(REVIEWER);
    expect(sync2.sync_state).toBe('pending');
    env.clock.advance(SYNC_WINDOW_TIMEOUT_MS + 1);
    const tick = env.c.maintenance();
    expect(tick.online_reviewers).toBe(0);
    expect(env.c.getMetaValue('sync_state')).toBe('blocked');
    expect(env.c.status().sync_pr.blocked_reason).toMatch(/timed out/);
    expect(env.c.countEvents('sync.blocked')).toBe(2);
    expect(
      env.c.listOutbox().filter((row: any) => row.action === 'sync_pr' && ['pending', 'in_flight'].includes(row.state)).length,
    ).toBe(0);
    env.close();
  });
});
