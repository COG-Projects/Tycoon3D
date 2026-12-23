import { describe, expect, test } from 'bun:test';
import {
  REVIEWER,
  WORKER,
  WORKER2,
  FakeGitHub,
  approveCard,
  cardBundle,
  driveToInReview,
  driveToQueued,
  expectCoordinatorError,
  getBundleFixture,
  latestSeq,
  makeEnv,
  seedManifest,
  seedSlots,
  type Env,
} from './helpers';
import {
  BREAKER_WINDOW_MS,
  QUEUE_RETRY_COOLDOWN_MS,
  QUEUE_TRANSIENT_GRACE_MS,
  INFRA_BACKOFF_MS,
  type QueueObservation,
} from '../../packages/coordinator/queue';

function ejection(
  env: Env,
  cardId: string,
  opts: {
    reason?: string;
    before?: string | null;
    head?: string | null;
    merged?: boolean;
    mergeSha?: string | null;
    inQueue?: boolean;
    queueHead?: string | null;
    prState?: string | null;
  } = {},
): QueueObservation {
  const pr = env.c.getPr(cardId);
  const cb = cardBundle(cardId);
  return {
    pr_node_id: pr.pr_node_id,
    head_sha: opts.head === undefined ? cb.headSha : opts.head,
    in_queue: opts.inQueue ?? false,
    merged: opts.merged ?? false,
    merge_commit_sha: opts.mergeSha ?? null,
    removal_reason: opts.reason === undefined ? 'failed_checks' : opts.reason,
    removed_before_commit: opts.before ?? pr.expected_merge_sha ?? null,
    pr_state: opts.prState === undefined ? 'OPEN' : opts.prState,
    queue_entry_id: null,
    queue_entry_state: null,
    queue_entry_head_sha: opts.queueHead ?? null,
  };
}

async function setupQueued(cardId: string): Promise<Env> {
  const env = makeEnv();
  seedSlots(env.c);
  seedManifest(env.c);
  await driveToQueued(env, cardId);
  return env;
}

describe('v5 queue logic: ejection/retry, merge read-back, stale-head dequeue (C5 part 4)', () => {
  test('first failed_checks ejection retries once after 60s with the same epoch and approval; second ejection moves to changes with an owner event', async () => {
    const env = await setupQueued('Q-1');
    const cb = cardBundle('Q-1');
    const before = env.c.getPr('Q-1');
    const firstObs = ejection(env, 'Q-1');
    const first = env.c.applyQueueObservations([firstObs]);
    expect(first).toMatchObject({ applied: 1, merged: 0, retried: 1, changes: 0, skipped: 0, pausing: 'none' });

    let card = env.c.cardView('Q-1');
    expect(card.status).toBe('queued');
    const claim = card.active_claim;
    expect(claim.epoch).toBe(1);
    let pr = env.c.getPr('Q-1');
    expect(pr.code_retries).toBe(1);
    expect(pr.queue_entry_state).toBeNull();
    expect(pr.enqueue_inflight).toBe(1);
    expect(pr.retry_of_entry).toBe(before.expected_merge_sha);
    expect(pr.next_retry_at).toBe(env.clock.at() + QUEUE_RETRY_COOLDOWN_MS);
    expect(pr.last_ejection_reason).toBe('failed_checks');
    expect(pr.approved_head_sha).toBe(cb.headSha);
    expect(card.locks.length).toBeGreaterThan(0);

    const retryRow = env.c.listOutbox().find((row) => row.action === 'enqueue_pr' && row.state === 'pending')!;
    expect(retryRow.payload.attempt).toBe(2);
    expect(retryRow.payload.expected_head_oid).toBe(cb.headSha);
    expect(retryRow.payload.epoch).toBe(1);
    expect(retryRow.dedupe_key).toBe(`enqueue:${pr.pr_node_id}:1:${cb.headSha}:2`);
    expect(retryRow.next_try_at).toBe(env.clock.at() + QUEUE_RETRY_COOLDOWN_MS);
    expect(env.c.countEvents('queue.ejected')).toBe(1);
    expect(env.c.countEvents('queue.retry_scheduled')).toBe(1);

    // The retry is at the tail after the cooldown, not before.
    expect((await env.c.dispatchOutbox()).processed).toBe(0);
    env.clock.advance(QUEUE_RETRY_COOLDOWN_MS);
    env.fake.queue.delete(before.pr_node_id); // ejected on GitHub
    const dispatched = await env.c.dispatchOutbox();
    expect(dispatched.done).toBe(1);
    pr = env.c.getPr('Q-1');
    expect(pr.queue_attempts).toBe(2);
    expect(pr.queue_entry_state).toBe('queued');
    expect(pr.enqueue_inflight).toBe(0);
    expect(pr.expected_merge_sha).toBeTruthy();
    expect(env.c.cardView('Q-1').status).toBe('queued');
    expect(env.c.cardView('Q-1').active_claim.epoch).toBe(1);

    // Second failure for the same (card, epoch, head): changes, approval cleared, owner event, locks released.
    const secondObs = ejection(env, 'Q-1');
    const second = env.c.applyQueueObservations([secondObs]);
    expect(second).toMatchObject({ applied: 1, retried: 0, changes: 1 });
    card = env.c.cardView('Q-1');
    expect(card.status).toBe('changes');
    expect(card.changes_since).toBe(env.clock.at());
    expect(card.locks.length).toBe(0);
    expect(card.active_claim.state).toBe('changes');
    pr = env.c.getPr('Q-1');
    expect(pr.approved_head_sha).toBeNull();
    expect(pr.voided).toBe(1);
    const ownerEvent = env.c.eventsFor(WORKER).filter((event: any) => event.target === `slot:${WORKER}` && event.type === 'card.changes');
    expect(ownerEvent.length).toBe(1);
    expect(ownerEvent[0]!.payload).toMatchObject({ card_id: 'Q-1', ejection_reason: 'failed_checks', retry_count: 1 });
    expect(env.c.countEvents('queue.ejected')).toBe(2);
    expect(env.c.listOutbox().filter((row) => row.action === 'enqueue_pr' && row.state === 'pending').length).toBe(0);
    env.close();
  });

  test('infra ejection (checks_timed_out) keeps queued, backs off 60s then 5m then 10m, never charges code retries, and 3 in 10 min pause new enqueues', async () => {
    const env = await setupQueued('INF-1');
    await driveToInReview(env, 'INF-2');
    approveCard(env, 'INF-2');

    const expected = [INFRA_BACKOFF_MS[0], INFRA_BACKOFF_MS[1], INFRA_BACKOFF_MS[2]];
    for (let i = 0; i < expected.length; i += 1) {
      const prBefore = env.c.getPr('INF-1');
      const obs = ejection(env, 'INF-1', { reason: 'checks_timed_out' });
      const result = env.c.applyQueueObservations([obs]);
      expect(result).toMatchObject({ applied: 1, retried: 1, changes: 0 });
      const pr = env.c.getPr('INF-1');
      expect(pr.code_retries).toBe(0);
      expect(pr.queue_entry_state).toBeNull();
      expect(pr.next_retry_at).toBe(env.clock.at() + expected[i]!);
      const row = env.c.listOutbox().find((entry) => entry.action === 'enqueue_pr' && entry.state === 'pending')!;
      expect(row.next_try_at).toBe(env.clock.at() + expected[i]!);
      expect(row.payload.attempt).toBe(i + 2);
      expect(env.c.cardView('INF-1').status).toBe('queued');
      if (i < expected.length - 1) {
        env.clock.advance(expected[i]!);
        env.fake.queue.delete(prBefore.pr_node_id);
        await env.c.dispatchOutbox();
        expect(env.c.getPr('INF-1').queue_entry_state).toBe('queued');
      }
    }
    expect(env.c.getPr('INF-1').code_retries).toBe(0);
    // 3 infra failures in 10 min (at 0s, 60s, 360s) set an infra hold and pause new enqueues.
    expect(env.c.countEvents('infra.hold')).toBe(1);
    const cb2 = cardBundle('INF-2');
    const err = expectCoordinatorError(
      () => env.c.requestEnqueue('INF-2', { ciGateGreen: true, ciHeadSha: cb2.headSha }),
      'INFRA_HOLD',
    );
    expect(err.details?.until).toBeGreaterThan(env.clock.at());
    // After the 10-minute hold expires, enqueues resume.
    env.clock.advance(BREAKER_WINDOW_MS);
    expect(env.c.requestEnqueue('INF-2', { ciGateGreen: true, ciHeadSha: cb2.headSha }).status).toBe('queued');
    env.close();
  });

  test('manual ejection goes straight to changes without auto-retry and wakes the waiting old slot', async () => {
    const env = await setupQueued('Q-WAKE');
    const pr = env.c.getPr('Q-WAKE');
    const pending = env.c.wait(WORKER, { cursor: latestSeq(env.c), timeoutMs: 5_000 });
    const result = env.c.applyQueueObservations([ejection(env, 'Q-WAKE', { reason: 'manual' })]);
    expect(result).toMatchObject({ applied: 1, retried: 0, changes: 1 });
    const card = env.c.cardView('Q-WAKE');
    expect(card.status).toBe('changes');
    expect(card.locks.length).toBe(0);
    expect(card.active_claim.state).toBe('changes');
    expect(env.c.getPr('Q-WAKE').approved_head_sha).toBeNull();
    expect(env.c.listOutbox().filter((row) => row.action === 'enqueue_pr' && row.state === 'pending').length).toBe(0);
    const waited = await pending;
    const types = waited.events.map((event: any) => event.type);
    expect(types).toContain('card.changes');
    expect(types).toContain('card.claimable');
    const claimable = waited.events.find((event: any) => event.type === 'card.claimable');
    expect(claimable.payload).toMatchObject({ card_id: 'Q-WAKE', exclusive: true });
    expect(pr.pr_node_id).toBeTruthy();
    env.close();
  });

  test('merge from read-back: enqueue_pr read-back adopts a merged PR and queues accept_card once', async () => {
    const fake = new FakeGitHub();
    const base = fake.handlers();
    let merged = false;
    const handlers = {
      ...base,
      enqueue_pr: {
        readBack: async () =>
          merged
            ? { status: 'done' as const, result: { queue_entry_id: null, merged: true, expected_merge_sha: 'merge-readback-1', merge_commit_sha: 'merge-readback-1' } }
            : { status: 'absent' as const },
        execute: base.enqueue_pr!.execute,
      },
    };
    const env = makeEnv({ fake, handlers });
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('Q-MR');
    await driveToInReview(env, 'Q-MR');
    approveCard(env, 'Q-MR');
    env.c.requestEnqueue('Q-MR', { ciGateGreen: true, ciHeadSha: cb.headSha });
    merged = true;
    const first = await env.c.dispatchOutbox();
    expect(first.adopted).toBe(1);
    expect(fake.totalCalls('enqueue_pr')).toBe(0);
    expect(fake.totalCalls('accept_card')).toBe(1);
    const card = env.c.cardView('Q-MR');
    expect(card.status).toBe('accepted');
    const pr = env.c.getPr('Q-MR');
    expect(pr.state).toBe('merged');
    expect(pr.merge_commit_sha).toBe('merge-readback-1');
    expect(pr.expected_merge_sha).toBe('merge-readback-1');
    expect(pr.queue_attempts).toBe(1);
    const acceptRow = env.c.listOutbox().find((row) => row.action === 'accept_card')!;
    expect(acceptRow.state).toBe('done');
    expect(acceptRow.dedupe_key).toBe(`accept:Q-MR:1:${cb.headSha}`);
    expect(acceptRow.payload.expected_merge_sha).toBe('merge-readback-1');
    expect(env.c.activeLocks().length).toBe(0);
    expect(env.c.countEvents('merge.observed')).toBe(1);
    expect(env.c.countEvents('card.accepted')).toBe(2);
    expect(env.c.listOutbox().filter((row) => row.action === 'accept_card').length).toBe(1);
    env.close();
  });

  test('poller merge before the enqueue record exists is accepted once; proof mismatch never accepts and alerts once', async () => {
    const env = await setupQueued('Q-M2');
    const cb = cardBundle('Q-M2');
    env.c.db.query("UPDATE pull_requests SET expected_merge_sha = NULL WHERE card_id = 'Q-M2'").run();
    const obs = ejection(env, 'Q-M2', { merged: true, mergeSha: 'merge-2', head: cb.headSha, inQueue: false });
    expect(env.c.applyQueueObservations([obs])).toMatchObject({ applied: 1, merged: 1, changes: 0 });
    const pr = env.c.getPr('Q-M2');
    expect(pr.expected_merge_sha).toBe('merge-2');
    expect(pr.state).toBe('merged');
    expect(env.c.cardView('Q-M2').status).toBe('landing');
    expect(env.c.countEvents('queue.merge_readback')).toBe(1);
    const accept = env.c.listOutbox().filter((row) => row.action === 'accept_card');
    expect(accept.length).toBe(1);
    // Re-observing the same merged PR is skipped: no second accept row or event.
    expect(env.c.applyQueueObservations([obs])).toMatchObject({ applied: 0, skipped: 1 });
    expect(env.c.listOutbox().filter((row) => row.action === 'accept_card').length).toBe(1);
    await env.c.dispatchOutbox();
    expect(env.c.cardView('Q-M2').status).toBe('accepted');
    env.close();
  });

  test('merge proof mismatch never accepts and emits one board alert', async () => {
    const env = await setupQueued('Q-MM');
    const obs = ejection(env, 'Q-MM', { merged: true, mergeSha: 'wrong-merge', inQueue: false });
    const result = env.c.applyQueueObservations([obs]);
    expect(result).toMatchObject({ applied: 0, merged: 0, skipped: 1 });
    expect(env.c.cardView('Q-MM').status).toBe('queued');
    expect(env.c.getPr('Q-MM').state).toBe('queued');
    expect(env.c.listOutbox().filter((row) => row.action === 'accept_card').length).toBe(0);
    expect(env.c.countEvents('merge.proof_mismatch')).toBe(2); // board + owner slot
    // Same mismatch is not re-alerted on the next poll.
    env.c.applyQueueObservations([obs]);
    expect(env.c.countEvents('merge.proof_mismatch')).toBe(2);
    // A merged PR whose head differs from the approved head is also rejected.
    const badHead = ejection(env, 'Q-MM', { merged: true, mergeSha: env.c.getPr('Q-MM').expected_merge_sha, head: 'f'.repeat(40) });
    env.c.applyQueueObservations([badHead]);
    expect(env.c.cardView('Q-MM').status).toBe('queued');
    env.close();
  });

  test('merge proof tracks the merge-group head observed while queued and accepts a squash commit that equals it', async () => {
    const env = await setupQueued('Q-GH');
    const group = 'a'.repeat(40);
    // Real enqueue can return before GitHub builds the group head.
    env.c.db.query("UPDATE pull_requests SET expected_merge_sha = NULL, group_head_sha = NULL WHERE card_id = 'Q-GH'").run();
    const queued = ejection(env, 'Q-GH', { inQueue: true, queueHead: group });
    env.c.applyQueueObservations([queued]);
    let pr = env.c.getPr('Q-GH');
    expect(pr.group_head_sha).toBe(group);
    expect(pr.expected_merge_sha).toBe(group);
    expect(env.c.cardView('Q-GH').status).toBe('queued');

    const merged = ejection(env, 'Q-GH', { merged: true, mergeSha: group, before: group });
    expect(env.c.applyQueueObservations([merged])).toMatchObject({ applied: 1, merged: 1 });
    pr = env.c.getPr('Q-GH');
    expect(pr.state).toBe('merged');
    expect(pr.merge_commit_sha).toBe(group);
    expect(env.c.cardView('Q-GH').status).toBe('landing');
    const accept = env.c.listOutbox().find((row) => row.action === 'accept_card')!;
    expect(accept.payload.expected_merge_sha).toBe(group);
    env.close();
  });

  test('merge proof accepts the old PR-head fallback only when the removal event shows the group head landed', async () => {
    const env = await setupQueued('Q-LEG');
    const cb = cardBundle('Q-LEG');
    env.c.db.query('UPDATE pull_requests SET expected_merge_sha = ? WHERE card_id = ?').run(cb.headSha, 'Q-LEG');
    const group = 'b'.repeat(40);
    // A different group head than the merge commit is still a mismatch.
    const wrongGroup = ejection(env, 'Q-LEG', { merged: true, mergeSha: group, before: 'c'.repeat(40) });
    expect(env.c.applyQueueObservations([wrongGroup])).toMatchObject({ applied: 0, merged: 0, skipped: 1 });
    expect(env.c.cardView('Q-LEG').status).toBe('queued');
    // With the removal event proving the group head, the stale PR-head fallback is replaced.
    const merged = ejection(env, 'Q-LEG', { merged: true, mergeSha: group, before: group });
    expect(env.c.applyQueueObservations([merged])).toMatchObject({ applied: 1, merged: 1 });
    const pr = env.c.getPr('Q-LEG');
    expect(pr.expected_merge_sha).toBe(group);
    expect(pr.state).toBe('merged');
    expect(env.c.cardView('Q-LEG').status).toBe('landing');
    env.close();
  });

  test('stale head while queued voids approval, adds dequeue_pr by node id (no expectedHeadOid), and moves to changes', async () => {
    const env = await setupQueued('Q-STALE');
    const pr = env.c.getPr('Q-STALE');
    const obs = ejection(env, 'Q-STALE', { inQueue: true, head: 'f'.repeat(40) });
    const result = env.c.applyQueueObservations([obs]);
    expect(result).toMatchObject({ applied: 1, changes: 1 });
    const card = env.c.cardView('Q-STALE');
    expect(card.status).toBe('changes');
    expect(card.active_claim.state).toBe('changes');
    expect(card.locks.length).toBe(0);
    expect(env.c.getPr('Q-STALE').approved_head_sha).toBeNull();
    const ownerEvent = env.c.eventsFor(WORKER).filter((event: any) => event.target === `slot:${WORKER}` && event.type === 'card.changes');
    expect(ownerEvent.length).toBe(1);
    expect(ownerEvent[0]!.payload).toMatchObject({ card_id: 'Q-STALE', ejection_reason: 'head_changed' });
    const dequeue = env.c.listOutbox().find((row) => row.action === 'dequeue_pr')!;
    expect(dequeue.state).toBe('pending');
    expect(dequeue.payload).toMatchObject({ pr_node_id: pr.pr_node_id, pull_request_id: pr.id, card_id: 'Q-STALE', epoch: 1 });
    expect(JSON.stringify(dequeue.payload)).not.toContain('expectedHeadOid');
    expect(JSON.stringify(dequeue.payload)).not.toContain('expected_head_oid');
    await env.c.dispatchOutbox();
    expect(env.fake.queue.size).toBe(0);
    expect(env.c.countEvents('queue.dequeued')).toBe(1);
    env.close();
  });

  test('gate-maintenance PR (Gate-Change marker in the PR body) is never auto-enqueued', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('Q-GATE');
    const fx = getBundleFixture();
    env.c.addCard({ id: 'Q-GATE', scope: cb.scope });
    const claim = env.c.claimCard(WORKER, 'Q-GATE');
    env.c.pushBundle(WORKER, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
    await env.c.dispatchOutbox();
    env.c.submitClaim(WORKER, claim.claim_id, { headSha: cb.headSha, title: 'Gate change', body: 'Gate-Change: raise CI timeout' });
    await env.c.dispatchOutbox();
    approveCard(env, 'Q-GATE');
    const err = expectCoordinatorError(
      () => env.c.requestEnqueue('Q-GATE', { ciGateGreen: true, ciHeadSha: cb.headSha }),
      'PR_STATE',
    );
    expect(err.message).toContain('gate-maintenance');
    expect(env.c.cardView('Q-GATE').status).toBe('in_review');

    // An explicit flag is also refused, even when the PR body has no marker.
    await driveToInReview(env, 'Q-NORM');
    approveCard(env, 'Q-NORM');
    const cb2 = cardBundle('Q-NORM');
    const err2 = expectCoordinatorError(
      () => env.c.requestEnqueue('Q-NORM', { ciGateGreen: true, ciHeadSha: cb2.headSha, gateMaintenance: true }),
      'PR_STATE',
    );
    expect(err2.message).toContain('gate-maintenance');
    env.close();
  });

  test('a rejected enqueue_pr (initial or retry) moves the card to changes with an owner event and never wedges it in queued', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('Q-REJ');
    await driveToInReview(env, 'Q-REJ');
    approveCard(env, 'Q-REJ');
    env.c.requestEnqueue('Q-REJ', { ciGateGreen: true, ciHeadSha: cb.headSha });
    env.fake.failOnce.enqueue_pr = { status: 'rejected', error: 'expectedHeadOid does not match the pull request head' };
    const report = await env.c.dispatchOutbox();
    expect(report.failed).toBe(1);
    expect(env.c.cardView('Q-REJ').status).toBe('changes');
    expect(env.c.cardView('Q-REJ').locks.length).toBe(0);
    expect(env.c.getPr('Q-REJ').approved_head_sha).toBeNull();
    expect(env.c.getPr('Q-REJ').enqueue_inflight).toBe(0);
    expect(env.c.listOutbox().find((row) => row.action === 'enqueue_pr')!.state).toBe('failed');
    expect(env.c.countEvents('queue.enqueue_failed')).toBe(1);
    const ownerEvent = env.c.eventsFor(WORKER).filter((event: any) => event.target === `slot:${WORKER}` && event.type === 'card.changes');
    expect(ownerEvent.length).toBe(1);
    expect(ownerEvent[0]!.payload).toMatchObject({ card_id: 'Q-REJ', ejection_reason: 'enqueue_rejected' });
    // No pending enqueue row is left behind.
    expect(env.c.listOutbox().filter((row) => row.action === 'enqueue_pr' && row.state === 'pending').length).toBe(0);

    // A rejected automatic retry also ends in changes (no third try).
    await driveToQueued(env, 'Q-REJ2');
    expect(env.c.applyQueueObservations([ejection(env, 'Q-REJ2')]).retried).toBe(1);
    env.clock.advance(QUEUE_RETRY_COOLDOWN_MS);
    const pr2 = env.c.getPr('Q-REJ2');
    env.fake.queue.delete(pr2.pr_node_id);
    env.fake.failOnce.enqueue_pr = { status: 'rejected', error: 'stale head on retry' };
    const second = await env.c.dispatchOutbox();
    expect(second.failed).toBe(1);
    expect(env.c.cardView('Q-REJ2').status).toBe('changes');
    expect(env.c.getPr('Q-REJ2').code_retries).toBe(1);
    expect(env.c.listOutbox().filter((row) => row.action === 'enqueue_pr' && row.state === 'pending').length).toBe(0);
    env.close();
  });

  test('circuit breaker trips at 3 failed_checks ejections in 10 min, blocks new enqueues, auto-clears after 10 min, and reviewer clear works early', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    for (const id of ['B-1', 'B-2', 'B-3']) await driveToQueued(env, id);
    await driveToInReview(env, 'B-NEXT');
    approveCard(env, 'B-NEXT');
    const nextBundle = cardBundle('B-NEXT');

    for (const id of ['B-1', 'B-2', 'B-3']) {
      env.c.applyQueueObservations([ejection(env, id)]);
      env.clock.advance(1_000);
    }
    expect(env.c.getMetaValue('breaker_state')).toBe('open');
    expect(env.c.countEvents('breaker.tripped')).toBe(1);
    const blocked = expectCoordinatorError(
      () => env.c.requestEnqueue('B-NEXT', { ciGateGreen: true, ciHeadSha: nextBundle.headSha }),
      'BREAKER_OPEN',
    );
    expect(blocked.details?.breaker_since).toBeGreaterThan(0);

    // Auto-clear: 10 min since the last failed_checks ejection with no new ejection.
    env.clock.advance(BREAKER_WINDOW_MS);
    const cleared = env.c.checkBreaker();
    expect(cleared).toEqual({ state: 'closed', cleared: true });
    expect(env.c.countEvents('breaker.closed')).toBe(1);
    expect(env.c.requestEnqueue('B-NEXT', { ciGateGreen: true, ciHeadSha: nextBundle.headSha }).status).toBe('queued');

    // Trip again, then early clear by an online reviewer.
    for (const id of ['B-4', 'B-5', 'B-6']) await driveToQueued(env, id);
    await driveToInReview(env, 'B-NEXT2');
    approveCard(env, 'B-NEXT2');
    const next2 = cardBundle('B-NEXT2');
    for (const id of ['B-4', 'B-5', 'B-6']) env.c.applyQueueObservations([ejection(env, id)]);
    expect(env.c.getMetaValue('breaker_state')).toBe('open');
    expectCoordinatorError(
      () => env.c.requestEnqueue('B-NEXT2', { ciGateGreen: true, ciHeadSha: next2.headSha }),
      'BREAKER_OPEN',
    );
    const early = env.c.clearBreaker(REVIEWER);
    expect(early).toEqual({ state: 'closed', cleared: true });
    expect(env.c.countEvents('breaker.closed')).toBe(2);
    expect(env.c.requestEnqueue('B-NEXT2', { ciGateGreen: true, ciHeadSha: next2.headSha }).status).toBe('queued');
    env.close();
  }, 30_000);

  test('a failed auto-retry moves the card to changes, is counted, and the third failed_checks ejection trips the breaker', async () => {
    const env = await setupQueued('R-1');
    await driveToQueued(env, 'R-2');
    for (const id of ['R-1', 'R-2']) {
      const pr = env.c.getPr(id);
      // First failed_checks ejection: schedules the one retry.
      expect(env.c.applyQueueObservations([ejection(env, id)]).retried).toBe(1);
      env.clock.advance(QUEUE_RETRY_COOLDOWN_MS);
      env.fake.queue.delete(pr.pr_node_id);
      await env.c.dispatchOutbox();
      expect(env.c.getPr(id).code_retries).toBe(1);
    }
    expect(env.c.getMetaValue('breaker_state')).toBe('closed');
    // Failed auto-retry R-1 -> changes, consecutive count 1, and this is the 3rd
    // failed_checks ejection in 10 min so the breaker trips.
    expect(env.c.applyQueueObservations([ejection(env, 'R-1')]).changes).toBe(1);
    expect(env.c.cardView('R-1').status).toBe('changes');
    expect(env.c.getMetaValue('breaker_failed_retries')).toBe('1');
    expect(env.c.getMetaValue('breaker_state')).toBe('open');
    expect(env.c.countEvents('breaker.tripped')).toBe(1);
    // Failed auto-retry R-2 -> changes too; consecutive count reaches 2.
    expect(env.c.applyQueueObservations([ejection(env, 'R-2')]).changes).toBe(1);
    expect(env.c.cardView('R-2').status).toBe('changes');
    expect(env.c.getMetaValue('breaker_failed_retries')).toBe('2');
    expect(env.c.countEvents('breaker.tripped')).toBe(1);
    env.close();
  });

  test('unknown ejection is transient: held for the grace window, then the merge is accepted without card.changes', async () => {
    const env = await setupQueued('Q-TR');
    const pr = env.c.getPr('Q-TR');
    const cursor = latestSeq(env.c);
    const waiting = env.c.wait(WORKER, { cursor, timeoutMs: 1_000 });
    const first = env.c.applyQueueObservations([ejection(env, 'Q-TR', { reason: 'unknown' })]);
    expect(first).toMatchObject({ applied: 0, merged: 0, changes: 0, skipped: 1 });
    expect(env.c.cardView('Q-TR').status).toBe('queued');
    expect(env.c.cardView('Q-TR').locks.length).toBe(1);
    expect(env.c.getPr('Q-TR').voided).toBe(0);
    expect(env.c.getPr('Q-TR').approved_head_sha).toBe(cardBundle('Q-TR').headSha);
    expect(env.c.countEvents('queue.ejected')).toBe(0);
    expect(env.c.countEvents('card.changes')).toBe(0);
    expect(env.c.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'queue.removal_recheck'").get()).toMatchObject({ n: 1 });

    // Still removed on the next poll inside the grace window: no ejection yet.
    env.clock.advance(5_000);
    expect(env.c.applyQueueObservations([ejection(env, 'Q-TR', { reason: null })]).skipped).toBe(1);
    expect(env.c.cardView('Q-TR').status).toBe('queued');

    // The PR merged after all: accept the merge, keep the locks until accept_card.
    const merged = env.c.applyQueueObservations([
      ejection(env, 'Q-TR', { reason: 'unknown', merged: true, mergeSha: pr.expected_merge_sha }),
    ]);
    expect(merged).toMatchObject({ applied: 1, merged: 1, changes: 0 });
    expect(env.c.cardView('Q-TR').status).toBe('landing');
    expect(env.c.countEvents('card.changes')).toBe(0);
    expect(env.c.db.query("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'queue_transient:%'").get()).toMatchObject({ n: 0 });
    await env.c.dispatchOutbox();
    expect(env.c.cardView('Q-TR').status).toBe('accepted');
    expect(env.c.activeLocks().length).toBe(0);
    const waited = await waiting;
    const types = waited.events.map((event: any) => event.type);
    expect(types).not.toContain('card.changes');
    expect(types).not.toContain('card.claimable');
    env.close();
  });

  test('unknown ejection that persists past the grace window moves the card to changes and releases locks', async () => {
    const env = await setupQueued('Q-TR2');
    expect(env.c.applyQueueObservations([ejection(env, 'Q-TR2', { reason: 'unknown' })]).skipped).toBe(1);
    expect(env.c.cardView('Q-TR2').status).toBe('queued');
    env.clock.advance(QUEUE_TRANSIENT_GRACE_MS + 1);
    const result = env.c.applyQueueObservations([ejection(env, 'Q-TR2', { reason: 'unknown' })]);
    expect(result).toMatchObject({ applied: 1, changes: 1 });
    const card = env.c.cardView('Q-TR2');
    expect(card.status).toBe('changes');
    expect(card.locks.length).toBe(0);
    expect(card.active_claim.state).toBe('changes');
    expect(env.c.getPr('Q-TR2').approved_head_sha).toBeNull();
    expect(env.c.countEvents('queue.ejected')).toBe(1);
    expect(env.c.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'queue.removal_recheck'").get()).toMatchObject({ n: 1 });
    env.close();
  });

  test('a closed PR with an unknown removal reason is ejected at once without the grace window', async () => {
    const env = await setupQueued('Q-TR3');
    const result = env.c.applyQueueObservations([ejection(env, 'Q-TR3', { reason: 'unknown', prState: 'CLOSED' })]);
    expect(result).toMatchObject({ applied: 1, changes: 1 });
    expect(env.c.cardView('Q-TR3').status).toBe('changes');
    expect(env.c.cardView('Q-TR3').locks.length).toBe(0);
    expect(env.c.countEvents('queue.ejected')).toBe(1);
    expect(env.c.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'queue.removal_recheck'").get()).toMatchObject({ n: 0 });
    env.close();
  });
});
