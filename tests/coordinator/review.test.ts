import { describe, expect, test } from 'bun:test';
import { REVIEW_LEASE_MS, REVIEW_MAX_HOLD_MS } from '../../packages/coordinator/contract';
import {
  REVIEWER,
  REVIEWER2,
  REVIEWER3,
  WORKER,
  WORKER2,
  cardBundle,
  driveToChanges,
  driveToInReview,
  expectCoordinatorError,
  getBundleFixture,
  makeEnv,
  seedManifest,
  seedSlots,
} from './helpers';

describe('v5 review leases, FIFO, takeover, approval binding (C2)', () => {
  test('review lease is FIFO by submit order, exclusive, and takeover supersedes the old lease', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToInReview(env, 'RV-1', { worker: WORKER });
    await driveToInReview(env, 'RV-2', { worker: WORKER2 });
    const r1 = env.c.claimReview(REVIEWER);
    expect(r1.card_id).toBe('RV-1');
    const same = env.c.claimReview(REVIEWER, 'RV-1');
    expect(same.review_id).toBe(r1.review_id);
    const r2 = env.c.claimReview(REVIEWER2);
    expect(r2.card_id).toBe('RV-2');
    expectCoordinatorError(() => env.c.claimReview(REVIEWER3), 'NOT_FOUND');

    const denied = expectCoordinatorError(() => env.c.claimReview(REVIEWER2, 'RV-1'), 'NOT_OWNER');
    expect(denied.details.holder_slot).toBe(REVIEWER);
    const taken = env.c.claimReview(REVIEWER2, 'RV-1', { takeover: true });
    expect(taken.review_id).not.toBe(r1.review_id);
    expect(taken.reviewer_slot).toBe(REVIEWER2);
    expect(env.c.getReview(r1.review_id).state).toBe('taken_over');
    expectCoordinatorError(() => env.c.heartbeatReview(REVIEWER, r1.review_id), 'CARD_STATE');
    expect(env.c.heartbeatReview(REVIEWER2, taken.review_id).state).toBe('active');
    expect(env.c.status().reviews.active).toBe(2);
    env.close();
  });

  test('review lease expiry re-queues the card at the front of the unleased queue', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToInReview(env, 'EX-1', { worker: WORKER });
    await driveToInReview(env, 'EX-2', { worker: WORKER2 });
    const r1 = env.c.claimReview(REVIEWER, 'EX-1');
    expect(env.c.status().reviews.queued).toBe(1);
    env.clock.advance(REVIEW_LEASE_MS + 1);
    const expired = env.c.expireLeases();
    expect(expired.reviews).toBe(1);
    expect(env.c.getReview(r1.review_id).state).toBe('expired');
    expectCoordinatorError(() => env.c.heartbeatReview(REVIEWER, r1.review_id), 'CARD_STATE');
    // EX-1 (expired) moves to the front even though EX-2 was submitted earlier than the expiry.
    const next = env.c.claimReview(REVIEWER3);
    expect(next.card_id).toBe('EX-1');
    const after = env.c.claimReview(REVIEWER2);
    expect(after.card_id).toBe('EX-2');
    env.close();
  });

  test('review lease slides 15 minutes with heartbeat but is force-released at the 60 minute max hold', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToInReview(env, 'MH-1', { worker: WORKER });
    const review = env.c.claimReview(REVIEWER, 'MH-1');
    env.clock.advance(14 * 60 * 1000);
    const hb1 = env.c.heartbeatReview(REVIEWER, review.review_id);
    expect(hb1.lease_expires_at).toBe(review.lease_started_at + 29 * 60 * 1000);
    // Heartbeat every 14 minutes while alive: the lease slides but stops at the 60 minute max hold.
    for (let i = 0; i < 3; i += 1) {
      env.clock.advance(14 * 60 * 1000);
      env.c.heartbeatReview(REVIEWER, review.review_id);
    }
    expect(env.c.getReview(review.review_id).lease_expires_at).toBe(review.lease_started_at + REVIEW_MAX_HOLD_MS);
    env.clock.advance(5 * 60 * 1000);
    expectCoordinatorError(() => env.c.heartbeatReview(REVIEWER, review.review_id), 'LEASE_EXPIRED');
    expect(env.c.getReview(review.review_id).state).toBe('expired');
    expect(env.c.cardView('MH-1').status).toBe('in_review');
    expect(env.c.cardView('MH-1').locks.length).toBe(1);
    env.close();
  });

  test('approval binds head, scope digest and manifest digest; manifest change and scope change void it', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('AB-1');
    await driveToInReview(env, 'AB-1', { worker: WORKER });
    const card = env.c.cardView('AB-1');
    const manifest = env.c.getMetaValue('gate_manifest_digest');
    const review = env.c.claimReview(REVIEWER, 'AB-1');
    expect(review.scope_digest).toBe(card.scope_digest);
    expect(review.manifest_digest).toBe(manifest);

    expectCoordinatorError(
      () => env.c.approveReview(REVIEWER, review.review_id, { headSha: '0'.repeat(40), scopeDigest: card.scope_digest, manifestDigest: manifest }),
      'HEAD_MISMATCH',
    );
    expectCoordinatorError(
      () => env.c.approveReview(REVIEWER, review.review_id, { headSha: cb.headSha, scopeDigest: 'bad', manifestDigest: manifest }),
      'SCOPE_VIOLATION',
    );
    expectCoordinatorError(
      () => env.c.approveReview(REVIEWER, review.review_id, { headSha: cb.headSha, scopeDigest: card.scope_digest, manifestDigest: 'bad' }),
      'MANIFEST_MISMATCH',
    );
    const ok = env.c.approveReview(REVIEWER, review.review_id, {
      headSha: cb.headSha,
      scopeDigest: card.scope_digest,
      manifestDigest: manifest,
    });
    expect(ok.verdict).toBe('approved');
    // An approved claim leaves the unleased review queue until the approval is voided.
    expect(env.c.status().reviews.queued).toBe(0);
    expectCoordinatorError(() => env.c.claimReview(REVIEWER2), 'NOT_FOUND');
    let pr = env.c.getPr('AB-1');
    expect(pr.approved_head_sha).toBe(cb.headSha);
    expect(pr.approved_epoch).toBe(1);
    expect(pr.voided).toBe(0);

    // Manifest change voids the approval.
    const manifest2 = seedManifest(env.c, 'sha256:manifest-v2');
    expect(manifest2).not.toBe(manifest);
    pr = env.c.getPr('AB-1');
    expect(pr.voided).toBe(1);
    expect(pr.approved_head_sha).toBeNull();
    expect(env.c.countEvents('approval.voided')).toBeGreaterThan(0);
    expect(env.c.status().reviews.queued).toBe(1);
    expectCoordinatorError(() => env.c.requestEnqueue('AB-1', { ciGateGreen: true, ciHeadSha: cb.headSha }), 'PR_STATE');

    // Approve again against the new manifest. Scope changes are rejected while in_review,
    // so an approval can never survive a scope change; request changes voids it.
    const review2 = env.c.claimReview(REVIEWER, 'AB-1');
    const card2 = env.c.cardView('AB-1');
    env.c.approveReview(REVIEWER, review2.review_id, {
      headSha: cb.headSha,
      scopeDigest: card2.scope_digest,
      manifestDigest: manifest2,
    });
    expectCoordinatorError(
      () => env.c.expandScope(WORKER, card2.active_claim.claim_id, [cb.scope[0]!, 'src/extra/ab.ts']),
      'CARD_STATE',
    );
    pr = env.c.getPr('AB-1');
    expect(pr.approved_manifest_digest).toBe(manifest2);
    // A second manifest change voids the second approval too (voided is a flag).
    const v3 = seedManifest(env.c, 'sha256:manifest-v3');
    pr = env.c.getPr('AB-1');
    expect(v3).not.toBe(manifest2);
    expect(pr.voided).toBe(1);
    expect(pr.approved_scope_digest).toBeNull();
    expect(pr.approved_manifest_digest).toBeNull();
    expectCoordinatorError(() => env.c.requestEnqueue('AB-1', { ciGateGreen: true, ciHeadSha: cb.headSha }), 'PR_STATE');
    env.close();
  });

  test('request changes moves to changes (lock kept); the third round moves to blocked and releases the lock', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const fx = getBundleFixture();
    const cb = cardBundle('RD-1');
    await driveToChanges(env, 'RD-1', { worker: WORKER, reviewer: REVIEWER });
    let card = env.c.cardView('RD-1');
    expect(card.status).toBe('changes');
    expect(card.review_round).toBe(1);
    expect(card.locks.length).toBe(1);
    expect(card.active_claim.state).toBe('changes');

    for (const round of [2, 3]) {
      const claim = env.c.claimCard(WORKER, 'RD-1');
      expect(claim.epoch).toBe(round);
      env.c.pushBundle(WORKER, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
      await env.c.dispatchOutbox();
      env.c.submitClaim(WORKER, claim.claim_id, { headSha: cb.headSha, title: 'RD-1' });
      await env.c.dispatchOutbox();
      const review = env.c.claimReview(REVIEWER, 'RD-1');
      env.c.requestChangesReview(REVIEWER, review.review_id, { note: `round ${round}` });
      await env.c.dispatchOutbox();
      card = env.c.cardView('RD-1');
      if (round === 2) {
        expect(card.status).toBe('changes');
        expect(card.review_round).toBe(2);
        expect(card.locks.length).toBe(1);
      } else {
        expect(card.status).toBe('blocked');
        expect(card.review_round).toBe(3);
        expect(card.redefinition_required).toBe(true);
        expect(card.locks.length).toBe(0);
        expect(card.active_claim).toBeNull();
        expect(env.c.activeLocks().length).toBe(0);
      }
    }
    env.close();
  });
});
