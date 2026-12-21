import { describe, expect, test } from 'bun:test';
import {
  REVIEWER,
  WORKER,
  approveCard,
  cardBundle,
  driveToInReview,
  driveToQueued,
  expectCoordinatorError,
  makeEnv,
  seedManifest,
  seedSlots,
} from './helpers';

describe('v5 gate manifest, sync window, merge proof, enqueue void (C2)', () => {
  test('manifest drift pauses enqueues until the approved digest is confirmed again', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('MS-1');
    await driveToInReview(env, 'MS-1', { worker: WORKER });
    approveCard(env, 'MS-1', REVIEWER);
    const approved = env.c.getMetaValue('gate_manifest_digest');

    const drift = env.c.reportManifestDrift('deadbeef');
    expect(drift.status).toBe('drift');
    expect(env.c.getMetaValue('gate_manifest_status')).toBe('drift');
    const err = expectCoordinatorError(() => env.c.requestEnqueue('MS-1', { ciGateGreen: true, ciHeadSha: cb.headSha }), 'MANIFEST_MISMATCH');
    expect(err.message).toMatch(/drifted/);

    const restored = env.c.reportManifestDrift(approved);
    expect(restored.status).toBe('ok');
    const enqueued = env.c.requestEnqueue('MS-1', { ciGateGreen: true, ciHeadSha: cb.headSha });
    expect(enqueued.status).toBe('queued');
    env.close();
  });

  test('enqueue refuses missing approval, wrong CI head, and a red CI gate', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('MS-1B');
    await driveToInReview(env, 'MS-1B', { worker: WORKER });
    expectCoordinatorError(() => env.c.requestEnqueue('MS-1B', { ciGateGreen: true, ciHeadSha: cb.headSha }), 'PR_STATE');
    approveCard(env, 'MS-1B', REVIEWER);
    expectCoordinatorError(() => env.c.requestEnqueue('MS-1B', { ciGateGreen: false, ciHeadSha: cb.headSha }), 'PR_STATE');
    expectCoordinatorError(() => env.c.requestEnqueue('MS-1B', { ciGateGreen: true, ciHeadSha: 'a'.repeat(40) }), 'PR_STATE');
    expect(env.c.requestEnqueue('MS-1B', { ciGateGreen: true, ciHeadSha: cb.headSha }).status).toBe('queued');
    expectCoordinatorError(() => env.c.requestEnqueue('MS-1B', { ciGateGreen: true, ciHeadSha: cb.headSha }), 'CARD_STATE');
    env.close();
  });

  test('sync window pauses code enqueues, starts the sync PR only when the queue is empty, and resumes on merge proof', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('MS-2');
    await driveToInReview(env, 'MS-2', { worker: WORKER });
    approveCard(env, 'MS-2', REVIEWER);
    const sync = env.c.startSync({ headSha: 'b'.repeat(40), digest: 'sync-digest-1' });
    expect(sync.sync_state).toBe('pending');
    expectCoordinatorError(() => env.c.requestEnqueue('MS-2', { ciGateGreen: true, ciHeadSha: cb.headSha }), 'SYNC_PENDING');
    const report = await env.c.dispatchOutbox();
    expect(report.items.map((item) => item.action)).toEqual(['sync_pr']);
    expect(env.c.getMetaValue('sync_state')).toBe('queued');
    expect(env.c.getSyncRun(sync.sync_run_id).state).toBe('queued');
    expect(env.c.countEvents('sync.queued')).toBe(1);
    expectCoordinatorError(() => env.c.requestEnqueue('MS-2', { ciGateGreen: true, ciHeadSha: cb.headSha }), 'SYNC_PENDING');
    env.c.markSyncIdle(sync.sync_run_id, 'c'.repeat(40));
    expect(env.c.getMetaValue('sync_state')).toBe('idle');
    expect(env.c.getSyncRun(sync.sync_run_id).state).toBe('merged');
    expect(env.c.countEvents('sync.idle')).toBe(1);
    expect(env.c.requestEnqueue('MS-2', { ciGateGreen: true, ciHeadSha: cb.headSha }).status).toBe('queued');
    env.close();
  });

  test('sync PR waits while a card is queued and starts right after the queue drains', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const pr = await driveToQueued(env, 'MS-3', { worker: WORKER });
    const sync = env.c.startSync({ headSha: 'b'.repeat(40), digest: 'sync-digest-2' });
    const blocked = await env.c.dispatchOutbox();
    expect(blocked.processed).toBe(0);
    expect(env.c.listOutbox().find((row) => row.dedupe_key === sync.dedupe_key)!.state).toBe('pending');
    expect(env.c.getMetaValue('sync_state')).toBe('pending');
    env.c.observeMerge('MS-3', { mergeCommitSha: pr.expected_merge_sha });
    const drained = await env.c.dispatchOutbox();
    expect(drained.items.map((item) => item.action)).toEqual(['accept_card', 'sync_pr']);
    expect(env.c.cardView('MS-3').status).toBe('accepted');
    expect(env.c.getMetaValue('sync_state')).toBe('queued');
    env.close();
  });

  test('merge proof mismatch never accepts; the exact expected merge SHA accepts once', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const pr = await driveToQueued(env, 'MS-4', { worker: WORKER });
    const bad = env.c.observeMerge('MS-4', { mergeCommitSha: 'd'.repeat(40) });
    expect(bad).toEqual({ accepted: false, mismatch: true });
    expect(env.c.countEvents('merge.proof_mismatch')).toBe(2);
    expect(env.c.cardView('MS-4').status).toBe('queued');
    expect(env.c.listOutbox().filter((row) => row.action === 'accept_card').length).toBe(0);

    const good = env.c.observeMerge('MS-4', { mergeCommitSha: pr.expected_merge_sha });
    expect(good.mismatch).toBe(false);
    expect(good.pending).toBe(true);
    await env.c.dispatchOutbox();
    expect(env.c.cardView('MS-4').status).toBe('accepted');
    expect(env.c.activeLocks().length).toBe(0);
    expect(env.c.countEvents('card.accepted')).toBe(2);
    expect(env.c.getPr('MS-4').merged_commit_sha).toBe(pr.expected_merge_sha);
    expectCoordinatorError(() => env.c.observeMerge('MS-4', { mergeCommitSha: pr.expected_merge_sha }), 'CARD_STATE');
    env.close();
  });

  test('void during an in-flight enqueue triggers dequeue by PR node id and never accepts a stale head', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('MS-5');
    await driveToInReview(env, 'MS-5', { worker: WORKER });
    approveCard(env, 'MS-5', REVIEWER);
    const enqueued = env.c.requestEnqueue('MS-5', { ciGateGreen: true, ciHeadSha: cb.headSha });
    expect(enqueued.status).toBe('queued');
    const prNodeId = enqueued.pr_node_id;

    // Gate manifest changes while the enqueue row is still pending: approval voids, dequeue is queued.
    env.c.approveGateManifest({ 'package.json': 'sha256:manifest-v2' }, 'owner');
    expect(env.c.cardView('MS-5').status).toBe('changes');
    const rows = env.c.listOutbox().filter((row) => row.action === 'enqueue_pr' || row.action === 'dequeue_pr');
    expect(rows.map((row) => [row.action, row.state])).toEqual([
      ['enqueue_pr', 'pending'],
      ['dequeue_pr', 'pending'],
    ]);
    expect(rows[1]!.dedupe_key).toBe(`dequeue:${prNodeId}:1`);

    const report = await env.c.dispatchOutbox();
    expect(report.items.map((item) => item.action)).toEqual(['enqueue_pr', 'dequeue_pr']);
    const pr = env.c.getPr('MS-5');
    expect(pr.queue_entry_state).toBeNull();
    expect(pr.queue_entry_id).toBeNull();
    expect(pr.enqueue_inflight).toBe(0);
    expect(pr.approved_head_sha).toBeNull();
    expect(pr.voided).toBe(1);
    expect(pr.queue_attempts).toBe(1);
    expect(env.fake.queue.size).toBe(0);
    expect(env.fake.totalCalls('enqueue_pr')).toBe(1);
    expect(env.fake.totalCalls('dequeue_pr')).toBe(1);
    const dequeueCall = env.fake.calls.find((call) => call.action === 'dequeue_pr')!;
    // C1-18 fix: dequeue carries only the PR node id; no expected head oid field.
    expect(dequeueCall.payload.pr_node_id).toBe(prNodeId);
    expect('expectedHeadOid' in dequeueCall.payload).toBe(false);
    expect('expected_head_oid' in dequeueCall.payload).toBe(false);
    expect(dequeueCall.payload).not.toHaveProperty('expectedHeadOid');
    expect(env.c.countEvents('queue.enqueued')).toBe(0);
    expect(env.c.countEvents('queue.dequeued')).toBe(1);
    expect(env.c.countEvents('card.accepted')).toBe(0);
    expectCoordinatorError(() => env.c.requestEnqueue('MS-5', { ciGateGreen: true, ciHeadSha: cb.headSha }), 'CARD_STATE');
    expectCoordinatorError(() => env.c.observeMerge('MS-5', { mergeCommitSha: 'e'.repeat(40) }), 'CARD_STATE');
    expect(env.c.listOutbox().filter((row) => row.action === 'accept_card').length).toBe(0);
    env.close();
  });
});
