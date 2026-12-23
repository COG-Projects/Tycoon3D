import { describe, expect, test } from 'bun:test';
import { QUEUE_TRANSIENT_GRACE_MS, type QueueObservation } from '../../packages/coordinator/queue';
import { reconcileMerged } from '../../packages/coordinator/reconcile';
import { REVIEWER, WORKER, cardBundle, driveToQueued, makeEnv, seedManifest, seedSlots, type Env } from './helpers';

/** Reproduce the pilot failure: an `unknown` queue removal moves a queued card to changes, then the PR actually merges. */
function applyLostMerge(env: Env, cardId: string): void {
  const pr = env.c.getPr(cardId);
  const cb = cardBundle(cardId);
  const unknown: QueueObservation = {
    pr_node_id: pr.pr_node_id,
    head_sha: cb.headSha,
    in_queue: false,
    merged: false,
    merge_commit_sha: null,
    removal_reason: 'unknown',
    removed_before_commit: null,
    pr_state: 'OPEN',
    queue_entry_id: null,
    queue_entry_state: null,
    queue_entry_head_sha: null,
  };
  expect(env.c.applyQueueObservations([unknown]).skipped).toBe(1);
  env.clock.advance(QUEUE_TRANSIENT_GRACE_MS + 1);
  expect(env.c.applyQueueObservations([unknown]).changes).toBe(1);
  expect(env.c.cardView(cardId).status).toBe('changes');
  expect(env.c.cardView(cardId).locks.length).toBe(0);
}

describe('reconcile-merged admin repair', () => {
  test('restores a lost merge, the coordinator verifies it, and blocked dependents are promoted', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'QA-BLOCKED', scope: ['src/qa/x.test.ts'], deps: ['RC-1'], status: 'blocked' });
    env.c.addCard({ id: 'QA-REDEF', scope: ['src/qa/y.test.ts'], deps: ['RC-1'], status: 'blocked' });
    env.c.db.query("UPDATE cards SET redefinition_required = 1 WHERE id = 'QA-REDEF'").run();
    const cb = cardBundle('RC-1');
    const queuedPr = await driveToQueued(env, 'RC-1', { worker: WORKER, reviewer: REVIEWER });
    applyLostMerge(env, 'RC-1');
    const voidedPr = env.c.getPr('RC-1');
    expect(voidedPr.voided).toBe(1);
    expect(voidedPr.approved_head_sha).toBeNull();
    expect(env.c.listOutbox().filter((row) => row.action === 'accept_card').length).toBe(0);

    // Dry run validates the proofs and writes nothing.
    const dry = reconcileMerged({ db: env.c.db, cardId: 'RC-1', prNumber: queuedPr.pr_number, by: REVIEWER, dryRun: true, now: env.clock.at() });
    expect(dry.ok).toBe(true);
    expect(dry.approved_head_sha).toBe(cb.headSha);
    expect(dry.expected_merge_sha).toBe(queuedPr.expected_merge_sha);
    expect(dry.outbox_state ?? '').toMatch(/would be created/);
    expect(env.c.cardView('RC-1').status).toBe('changes');
    expect(env.c.listOutbox().filter((row) => row.action === 'accept_card').length).toBe(0);

    // Wrong PR number and missing card are refused.
    expect(reconcileMerged({ db: env.c.db, cardId: 'RC-1', prNumber: 9999, by: REVIEWER, now: env.clock.at() }).ok).toBe(false);
    expect(reconcileMerged({ db: env.c.db, cardId: 'NOPE', prNumber: queuedPr.pr_number, by: REVIEWER, now: env.clock.at() }).ok).toBe(false);

    // Real repair: card landing, locks free, PR merge proof restored, one accept_card row queued.
    const fixed = reconcileMerged({ db: env.c.db, cardId: 'RC-1', prNumber: queuedPr.pr_number, by: REVIEWER, now: env.clock.at() });
    expect(fixed.ok).toBe(true);
    expect(fixed.outbox_state).toBe('pending');
    expect(fixed.outbox_dedupe_key).toBe(`accept:RC-1:1:${cb.headSha}`);
    const restored = env.c.getPr('RC-1');
    expect(restored.state).toBe('merged');
    expect(restored.voided).toBe(0);
    expect(restored.approved_head_sha).toBe(cb.headSha);
    expect(restored.approved_epoch).toBe(1);
    expect(restored.approved_scope_digest).toBe(env.c.cardView('RC-1').scope_digest);
    expect(restored.approved_manifest_digest).toBe(env.c.getMetaValue('gate_manifest_digest'));
    expect(restored.expected_merge_sha).toBe(queuedPr.expected_merge_sha);
    expect(restored.merged_commit_sha).toBe(queuedPr.expected_merge_sha);
    expect(env.c.cardView('RC-1').status).toBe('landing');
    expect(env.c.cardView('RC-1').locks.length).toBe(0);
    expect(env.c.countEvents('card.merge_reconciled')).toBe(1);
    // A second run is refused (card is no longer in changes) and does not duplicate the outbox row.
    expect(reconcileMerged({ db: env.c.db, cardId: 'RC-1', prNumber: queuedPr.pr_number, by: REVIEWER, now: env.clock.at() }).ok).toBe(false);
    expect(env.c.listOutbox().filter((row) => row.action === 'accept_card').length).toBe(1);

    // The running coordinator verifies the merge proof before accepting; dependents are promoted.
    const dispatched = await env.c.dispatchOutbox();
    expect(dispatched.done).toBeGreaterThanOrEqual(1);
    expect(env.c.cardView('RC-1').status).toBe('accepted');
    const claim = env.c.db.query("SELECT state, ended_at FROM claims WHERE card_id = 'RC-1' AND epoch = 1").get() as { state: string; ended_at: number | null };
    expect(claim.state).toBe('accepted');
    expect(claim.ended_at).toBeTruthy();
    expect(env.c.activeLocks().length).toBe(0);
    expect(env.c.cardView('QA-BLOCKED').status).toBe('ready');
    expect(env.c.countEvents('card.ready')).toBe(1);
    expect(env.c.db.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'card.promoted'").get()).toMatchObject({ n: 1 });
    expect(env.c.cardView('QA-REDEF').status).toBe('blocked');
    env.close();
  });

  test('refuses a card whose approved review is missing or whose manifest is stale', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const queuedPr = await driveToQueued(env, 'RC-2', { worker: WORKER, reviewer: REVIEWER });
    applyLostMerge(env, 'RC-2');

    env.c.db.query("UPDATE reviews SET verdict = 'changes_requested' WHERE card_id = 'RC-2'").run();
    const noApproval = reconcileMerged({ db: env.c.db, cardId: 'RC-2', prNumber: queuedPr.pr_number, by: REVIEWER, now: env.clock.at() });
    expect(noApproval.ok).toBe(false);
    expect(noApproval.error ?? '').toMatch(/approved review/);

    env.c.db.query("UPDATE reviews SET verdict = 'approved' WHERE card_id = 'RC-2'").run();
    env.c.db.query("UPDATE meta SET value = ? WHERE key = 'gate_manifest_digest'").run('f'.repeat(64));
    const staleManifest = reconcileMerged({ db: env.c.db, cardId: 'RC-2', prNumber: queuedPr.pr_number, by: REVIEWER, now: env.clock.at() });
    expect(staleManifest.ok).toBe(false);
    expect(staleManifest.error ?? '').toMatch(/manifest/);
    expect(env.c.cardView('RC-2').status).toBe('changes');
    expect(env.c.db.query("SELECT COUNT(*) AS n FROM outbox WHERE action = 'accept_card'").get()).toMatchObject({ n: 0 });
    env.close();
  });
});
