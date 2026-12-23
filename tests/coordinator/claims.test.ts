import { describe, expect, test } from 'bun:test';
import { FIRST_REFUSAL_MS, MAX_IN_FLIGHT, MAX_SCOPE_FILES } from '../../packages/coordinator/contract';
import {
  REVIEWER,
  WORKER,
  WORKER2,
  WORKER3,
  cardBundle,
  driveToChanges,
  driveToInReview,
  driveToQueued,
  expectCoordinatorError,
  getBundleFixture,
  latestSeq,
  makeEnv,
  seedManifest,
  seedSlots,
} from './helpers';

describe('v5 coordinator claims, scope locks, and leases (C2)', () => {
  test('50 racing claims produce exactly one winner per card and one lock set', () => {
    const env = makeEnv();
    seedManifest(env.c);
    for (let i = 1; i <= 10; i += 1) env.c.addSlot({ id: `w-${i}`, role: 'worker' });
    const cards = ['R-1', 'R-2', 'R-3', 'R-4', 'R-5'];
    cards.forEach((id, i) => env.c.addCard({ id, scope: [`src/race/f${i}.ts`] }));
    let wins = 0;
    const winByCard = new Map<string, string>();
    const errors: string[] = [];
    for (let round = 0; round < 10; round += 1) {
      for (const card of cards) {
        try {
          const claim = env.c.claimCard(`w-${round + 1}`, card);
          wins += 1;
          winByCard.set(card, claim.slot_id);
        } catch (error: any) {
          errors.push(error.code);
        }
      }
    }
    expect(wins).toBe(5);
    expect(errors.length).toBe(45);
    expect([...new Set(errors)]).toEqual(['CARD_STATE']);
    for (const card of cards) {
      const view = env.c.cardView(card);
      expect(view.status).toBe('claimed');
      expect(view.locks.length).toBe(1);
      expect(view.active_claim.slot_id).toBe(winByCard.get(card));
    }
    expect(env.c.activeLocks().length).toBe(5);
    expect(env.c.status().cards.wip).toBe(5);
    env.close();
  });

  test('multi-path claim is atomic; overlap is rejected with holder details; case-folded conflict', () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'A-1', scope: ['src/a/one.ts', 'src/a/two.ts'] });
    env.c.addCard({ id: 'B-1', scope: ['src/a/two.ts', 'src/a/three.ts'] });
    env.c.addCard({ id: 'C-1', scope: ['src/c/one.ts'] });
    env.c.addCard({ id: 'D-1', scope: ['SRC/C/One.ts'] });
    env.c.addCard({ id: 'E-1', scope: ['SRC/C/**'] });
    const claim = env.c.claimCard(WORKER, 'A-1');
    expect(claim.state).toBe('claimed');
    expect(env.c.cardView('A-1').locks.map((lock: any) => lock.folded_key).sort()).toEqual(['src/a/one.ts', 'src/a/two.ts']);

    const err = expectCoordinatorError(() => env.c.claimCard(WORKER2, 'B-1'), 'SCOPE_CONFLICT');
    expect(err.details.holder_card).toBe('A-1');
    expect(err.details.holder_slot).toBe(WORKER);
    expect(err.details.path).toBe('src/a/two.ts');
    expect(env.c.cardView('B-1').status).toBe('ready');
    expect(env.c.cardView('B-1').locks.length).toBe(0);

    expect(env.c.claimCard(WORKER2, 'C-1').state).toBe('claimed');
    const foldErr = expectCoordinatorError(() => env.c.claimCard(WORKER3, 'D-1'), 'SCOPE_CONFLICT');
    expect(foldErr.details.holder_card).toBe('C-1');
    const globErr = expectCoordinatorError(() => env.c.claimCard(WORKER3, 'E-1'), 'SCOPE_CONFLICT');
    expect(globErr.details.holder_card).toBe('C-1');
    env.close();
  });

  test('changes counts in WIP and changes -> claimed adds no net WIP', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToChanges(env, 'CH-1', { worker: WORKER, reviewer: REVIEWER });
    expect(env.c.cardView('CH-1').status).toBe('changes');
    expect(env.c.status().cards.wip).toBe(1);
    env.c.addSlot({ id: 'extra', role: 'worker' });
    for (let i = 2; i <= MAX_IN_FLIGHT; i += 1) {
      env.c.addCard({ id: `W-${i}`, scope: [`src/w/${i}.ts`] });
      env.c.claimCard('extra', `W-${i}`);
    }
    expect(env.c.status().cards.wip).toBe(MAX_IN_FLIGHT);
    env.c.addCard({ id: 'W-21', scope: ['src/w/21.ts'] });
    const capErr = expectCoordinatorError(() => env.c.claimCard('extra', 'W-21'), 'AT_CAPACITY');
    expect(capErr.details.cap).toBe(MAX_IN_FLIGHT);

    // changes -> claimed adds no net WIP and skips the capacity rejection.
    const claim = env.c.claimCard('extra', 'CH-1');
    expect(claim.epoch).toBe(2);
    expect(claim.lease_prior_state).toBe('changes');
    expect(env.c.status().cards.wip).toBe(MAX_IN_FLIGHT);
    expect(env.c.cardView('CH-1').status).toBe('claimed');
    env.close();
  });

  test('claim lease expiry returns only claimed/submitting; in_review and queued keep lock and state, changes holds no lock', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'L-READY', scope: cardBundle('L-READY').scope });
    const readyClaim = env.c.claimCard(WORKER, 'L-READY');
    await driveToInReview(env, 'L-REV', { worker: WORKER2 });
    await driveToQueued(env, 'L-QUE', { worker: WORKER3 });
    await driveToChanges(env, 'L-CHG', { worker: 'agent-a4', reviewer: REVIEWER });

    env.clock.advance(11 * 60 * 1000);
    const expired = env.c.expireLeases();
    expect(expired.claims).toBe(1);
    expect(env.c.claimView(readyClaim.claim_id).state).toBe('expired');
    expect(env.c.cardView('L-READY').status).toBe('ready');
    expect(env.c.cardView('L-READY').locks.length).toBe(0);
    expect(env.c.cardView('L-READY').active_claim).toBeNull();
    expect(env.c.countEvents('claim.expired')).toBe(2);

    // submit then no heartbeat for more than 10 minutes in_review: lock and state stay.
    const rev = env.c.cardView('L-REV');
    expect(rev.status).toBe('in_review');
    expect(rev.locks.length).toBe(1);
    expect(rev.active_claim.state).toBe('in_review');
    expect(rev.active_claim.lease_expires_at).toBeNull();

    const queued = env.c.cardView('L-QUE');
    expect(queued.status).toBe('queued');
    expect(queued.locks.length).toBe(1);

    const changes = env.c.cardView('L-CHG');
    expect(changes.status).toBe('changes');
    expect(changes.locks.length).toBe(0);
    env.close();
  });

  test('claim heartbeat slides the 10 minute lease', () => {
    const env = makeEnv();
    env.c.addSlot({ id: 'hb-worker', role: 'worker' });
    seedManifest(env.c);
    env.c.addCard({ id: 'HB-1', scope: ['src/hb/one.ts'] });
    const claim = env.c.claimCard('hb-worker', 'HB-1');
    env.clock.advance(9 * 60 * 1000);
    const hb = env.c.heartbeatClaim('hb-worker', claim.claim_id);
    expect(hb.lease_expires_at).toBe(claim.lease_expires_at + 9 * 60 * 1000);
    env.clock.advance(9 * 60 * 1000);
    expect(env.c.expireLeases().claims).toBe(0);
    expect(env.c.cardView('HB-1').status).toBe('claimed');
    env.clock.advance(2 * 60 * 1000);
    expect(env.c.expireLeases().claims).toBe(1);
    expect(env.c.cardView('HB-1').status).toBe('ready');
    expectCoordinatorError(() => env.c.heartbeatClaim('hb-worker', claim.claim_id), 'CARD_STATE');
    env.close();
  });

  test('release returns to the prior state: ready and changes hold no locks after release', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'RL-1', scope: ['src/rl/one.ts'] });
    const claim = env.c.claimCard(WORKER, 'RL-1');
    const released = env.c.releaseClaim(WORKER, claim.claim_id);
    expect(released.released).toBe(true);
    expect(env.c.cardView('RL-1').status).toBe('ready');
    expect(env.c.cardView('RL-1').locks.length).toBe(0);

    await driveToChanges(env, 'RL-2', { worker: WORKER, reviewer: REVIEWER });
    expect(env.c.cardView('RL-2').locks.length).toBe(0);
    const second = env.c.claimCard(WORKER, 'RL-2');
    expect(second.epoch).toBe(2);
    expect(env.c.cardView('RL-2').locks.length).toBe(1);
    const released2 = env.c.releaseClaim(WORKER, second.claim_id);
    expect(released2.released).toBe(true);
    expect(env.c.cardView('RL-2').status).toBe('changes');
    expect(env.c.cardView('RL-2').locks.length).toBe(0);
    env.close();
  });

  test('first refusal: only the online waiting old slot can claim for 5 minutes', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToInReview(env, 'FR-1', { worker: WORKER });
    const review = env.c.claimReview(REVIEWER, 'FR-1');
    const cursor = latestSeq(env.c);
    const waiting = env.c.wait(WORKER, { cursor, timeoutMs: 1000 });
    env.c.requestChangesReview(REVIEWER, review.review_id, { note: 'fix' });
    const woken = await waiting;
    const claimable = woken.events.find((event: any) => event.type === 'card.claimable');
    expect(claimable).toBeTruthy();
    expect(claimable.payload.card_id).toBe('FR-1');
    expect(claimable.payload.exclusive).toBe(true);

    // The old slot is online and waiting again: first refusal blocks other workers.
    const waitingAgain = env.c.wait(WORKER, { cursor: woken.cursor, timeoutMs: 1000 });
    void waitingAgain;
    const refused = expectCoordinatorError(() => env.c.claimCard(WORKER2, 'FR-1'), 'NOT_OWNER');
    expect(refused.details.old_slot).toBe(WORKER);
    expect(env.c.cardView('FR-1').status).toBe('changes');

    env.clock.advance(FIRST_REFUSAL_MS + 1);
    const claim = env.c.claimCard(WORKER2, 'FR-1');
    expect(claim.epoch).toBe(2);
    expect(claim.slot_id).toBe(WORKER2);
    env.close();
  });

  test('sweep claims are single-flight and the 20-file cap needs sweep', () => {
    const env = makeEnv();
    env.c.addSlot({ id: 'sweep-worker', role: 'worker' });
    env.c.addSlot({ id: 'other-worker', role: 'worker' });
    seedManifest(env.c);
    const tracked = Array.from({ length: MAX_SCOPE_FILES + 5 }, (_, i) => `src/wide/f${i}.ts`);
    const wideErr = expectCoordinatorError(
      () => env.c.addCard({ id: 'WIDE-1', scope: ['src/wide/**'], trackedFiles: tracked }),
      'SCOPE_VIOLATION',
    );
    expect(wideErr.message).toMatch(/above the 20 file cap/);
    env.c.addCard({ id: 'WIDE-2', scope: ['src/wide/**'], sweep: true, trackedFiles: tracked });
    env.c.addCard({ id: 'SWEEP-1', scope: ['src/sweep/one.ts'], sweep: true });
    env.c.addCard({ id: 'OTHER-1', scope: ['src/other/one.ts'] });
    // WIDE-2 also holds src/wide/**; release it so only SWEEP-1 is active.
    env.c.claimCard('sweep-worker', 'WIDE-2');
    env.c.releaseClaim('sweep-worker', env.c.cardView('WIDE-2').active_claim.claim_id);

    env.c.claimCard('sweep-worker', 'SWEEP-1');
    expect(env.c.getMetaValue('sweep_in_flight')).toBe('SWEEP-1');
    const blocked = expectCoordinatorError(() => env.c.claimCard('other-worker', 'OTHER-1'), 'SCOPE_CONFLICT');
    expect(blocked.details.holder_card).toBe('SWEEP-1');
    expect(blocked.details.sweep_in_flight).toBe('SWEEP-1');

    env.c.releaseClaim('sweep-worker', env.c.cardView('SWEEP-1').active_claim.claim_id);
    expect(env.c.getMetaValue('sweep_in_flight')).toBe('');
    expect(env.c.claimCard('other-worker', 'OTHER-1').state).toBe('claimed');
    env.close();
  });

  test('scope additions are rejected (SCOPE_CONFLICT for a held path, SCOPE_VIOLATION otherwise); shrinking is free', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'EX-A', scope: ['src/ex/a.ts', 'src/ex/keep.ts'] });
    env.c.addCard({ id: 'EX-B', scope: ['src/ex/b.ts'] });
    const claimA = env.c.claimCard(WORKER, 'EX-A');
    env.c.claimCard(WORKER2, 'EX-B');
    const conflict = expectCoordinatorError(
      () => env.c.expandScope(WORKER, claimA.claim_id, ['src/ex/a.ts', 'src/ex/keep.ts', 'src/ex/b.ts']),
      'SCOPE_CONFLICT',
    );
    expect(conflict.details.holder_card).toBe('EX-B');
    // A non-conflicting addition is still refused: CI compares the diff against the base card file.
    const violation = expectCoordinatorError(
      () => env.c.expandScope(WORKER, claimA.claim_id, ['src/ex/a.ts', 'src/ex/keep.ts', 'src/ex/c.ts']),
      'SCOPE_VIOLATION',
    );
    expect(violation.message).toMatch(/scope addition is not allowed/);
    expect(violation.message).toMatch(/src\/ex\/c\.ts/);
    expect(env.c.cardView('EX-A').scope).toEqual(['src/ex/a.ts', 'src/ex/keep.ts']);
    expect(env.c.cardView('EX-A').scope_digest).toBe(claimA.scope_digest);
    expect(env.c.cardView('EX-A').locks.map((lock: any) => lock.folded_key).sort()).toEqual(['src/ex/a.ts', 'src/ex/keep.ts']);

    // Shrinking stays free: the approval binding stays valid and the lock is released.
    const shrunk = env.c.expandScope(WORKER, claimA.claim_id, ['src/ex/a.ts']);
    expect(shrunk.scope).toEqual(['src/ex/a.ts']);
    expect(shrunk.voided).toBe(false);
    expect(env.c.cardView('EX-A').locks.map((lock: any) => lock.folded_key)).toEqual(['src/ex/a.ts']);
    env.close();
  });

  test('protected gate paths are rejected with GATE_PATH_PROTECTED at card creation', () => {
    const env = makeEnv();
    seedManifest(env.c);
    for (const scope of [
      ['.github/workflows/ci.yml'],
      ['scripts/check.ts'],
      ['scripts/ci-scope.ts'],
      ['package.json'],
      ['playwright.config.ts'],
      ['tests/scripts/new.test.ts'],
      ['packages/board/policy.ts'],
      ['scripts/**'],
      ['bun.lock'],
    ]) {
      const err = expectCoordinatorError(() => env.c.addCard({ id: 'GATE-1', scope }), 'GATE_PATH_PROTECTED');
      expect(err.details.patterns.length).toBeGreaterThan(0);
    }
    // Non-protected scripts path is allowed.
    env.c.addCard({ id: 'GATE-OK', scope: ['scripts/helper.ts', 'src/ok.ts'] });
    expect(env.c.cardView('GATE-OK').status).toBe('ready');
    env.close();
  });

  test('release during an in-flight push quarantines the branch, skips enqueue, and the next epoch uses a fresh branch', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('Q-1');
    const fx = getBundleFixture();
    env.c.addCard({ id: 'Q-1', scope: cb.scope });
    const claim = env.c.claimCard(WORKER, 'Q-1');
    env.c.pushBundle(WORKER, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
    const pending = env.c.releaseClaim(WORKER, claim.claim_id);
    expect(pending.released).toBe(false);
    expect(pending.pending_push).toBe(true);
    expect(pending.voided).toBe(true);

    const report = await env.c.dispatchOutbox();
    expect(report.items.map((item) => item.action)).toEqual(['push_branch']);
    const view = env.c.claimView(claim.claim_id);
    expect(view.quarantined).toBe(true);
    expect(view.state).toBe('quarantined');
    expect(env.c.cardView('Q-1').status).toBe('ready');
    expect(env.c.cardView('Q-1').needs_fresh_branch).toBe(true);
    expect(env.c.cardView('Q-1').locks.length).toBe(0);
    expect(env.c.listOutbox().filter((row) => row.action === 'enqueue_pr').length).toBe(0);
    expect(env.c.countEvents('claim.quarantined')).toBe(2);

    const next = env.c.claimCard(WORKER2, 'Q-1');
    expect(next.epoch).toBe(2);
    expect(next.branch).toBe('card/Q-1-agent-a2-q2');
    expect(next.branch).not.toBe(claim.branch);
    env.close();
  });

  test('release during a second-epoch push on a changes card closes out, cannot enqueue, and holds no locks', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToChanges(env, 'Q-2', { worker: WORKER, reviewer: REVIEWER });
    const cb = cardBundle('Q-2');
    const fx = getBundleFixture();
    const claim2 = env.c.claimCard(WORKER, 'Q-2');
    expect(claim2.epoch).toBe(2);
    env.c.pushBundle(WORKER, claim2.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
    const pending = env.c.releaseClaim(WORKER, claim2.claim_id);
    expect(pending.pending_push).toBe(true);
    await env.c.dispatchOutbox();
    expect(env.c.claimView(claim2.claim_id).quarantined).toBe(true);
    const card = env.c.cardView('Q-2');
    expect(card.status).toBe('changes');
    expect(card.locks.length).toBe(0);
    expect(card.needs_fresh_branch).toBe(true);
    expect(env.c.listOutbox().filter((row) => row.action === 'enqueue_pr').length).toBe(0);
    expectCoordinatorError(() => env.c.requestEnqueue('Q-2', { ciGateGreen: true, ciHeadSha: cb.headSha }), 'CARD_STATE');
    const claim3 = env.c.claimCard(WORKER2, 'Q-2');
    expect(claim3.branch).toBe('card/Q-2-agent-a2-q3');
    env.close();
  });

  test('push hard abort at 60 s runs on lease expiry and cancels the pending push row', () => {
    const env = makeEnv();
    env.c.addSlot({ id: 'abort-worker', role: 'worker' });
    seedManifest(env.c);
    const cb = cardBundle('Q-3');
    const fx = getBundleFixture();
    env.c.addCard({ id: 'Q-3', scope: cb.scope });
    const claim = env.c.claimCard('abort-worker', 'Q-3');
    env.c.pushBundle('abort-worker', claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
    env.clock.advance(10 * 60 * 1000 + 1);
    const expired = env.c.expireLeases();
    expect(expired.quarantined).toBe(1);
    const row = env.c.listOutboxRaw().find((entry: any) => entry.action === 'push_branch');
    expect(row.state).toBe('cancelled');
    expect(env.c.claimView(claim.claim_id).quarantined).toBe(true);
    expect(env.c.cardView('Q-3').status).toBe('ready');
    expect(env.c.cardView('Q-3').needs_fresh_branch).toBe(true);
    expect(env.c.activeLocks().length).toBe(0);
    env.close();
  });

  test('stale epoch: old claim cannot push, submit, heartbeat or release after a new epoch starts', () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('SE-1');
    const fx = getBundleFixture();
    env.c.addCard({ id: 'SE-1', scope: cb.scope });
    const stale = env.c.claimCard(WORKER, 'SE-1');
    env.c.releaseClaim(WORKER, stale.claim_id);
    const current = env.c.claimCard(WORKER2, 'SE-1');
    expect(current.epoch).toBe(2);
    expectCoordinatorError(() => env.c.pushBundle(WORKER, stale.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha }), 'STALE_EPOCH');
    expectCoordinatorError(() => env.c.submitClaim(WORKER, stale.claim_id, { headSha: cb.headSha }), 'STALE_EPOCH');
    expectCoordinatorError(() => env.c.heartbeatClaim(WORKER, stale.claim_id), 'STALE_EPOCH');
    expectCoordinatorError(() => env.c.releaseClaim(WORKER, stale.claim_id), 'STALE_EPOCH');
    env.close();
  });

  test('double submit of one epoch is idempotent: one PR row, one outbox row, one pair of events', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const { claim, bundle: cb } = await driveToInReview(env, 'DS-1', { worker: WORKER });
    const prRow = env.c.getPrByClaim(claim.claim_id);
    expect(prRow).toBeTruthy();
    // driveToInReview already submitted once; both repeat calls are idempotent.
    const first = env.c.submitClaim(WORKER, claim.claim_id, { headSha: cb.headSha, title: 'DS-1' });
    expect(first.state).toBe('in_review');
    expect(first.dedupe).toBe(true);
    const second = env.c.submitClaim(WORKER, claim.claim_id, { headSha: cb.headSha, title: 'DS-1' });
    expect(second.dedupe).toBe(true);
    expect(second.pull_request_id).toBe(first.pull_request_id);
    expect(second.outbox_id).toBe(first.outbox_id);
    expect(second.pull_request_id).toBe(prRow.id);
    const outbox = env.c.listOutbox().filter((row) => row.action === 'create_pr' && row.payload.card_id === 'DS-1');
    expect(outbox.length).toBe(1);
    expect(env.c.countEvents('card.in_review')).toBe(2);
    expectCoordinatorError(() => env.c.submitClaim(WORKER, claim.claim_id, { headSha: 'f'.repeat(40), title: 'DS-1' }), 'HEAD_MISMATCH');
    env.close();
  });
});
