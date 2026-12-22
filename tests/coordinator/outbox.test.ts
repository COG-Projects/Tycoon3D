import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { COORDINATOR_STALE_MS } from '../../packages/coordinator/contract';
import { SimulatedCrash } from '../../packages/coordinator/core';
import {
  REVIEWER,
  WORKER,
  WORKER2,
  WORKER3,
  FakeGitHub,
  approveCard,
  cardBundle,
  driveToInReview,
  driveToQueued,
  expectCoordinatorError,
  getBundleFixture,
  makeClock,
  makeEnv,
  seedManifest,
  seedSlots,
  tempDir,
  type Env,
} from './helpers';

const ACTIONS = ['push_branch', 'create_pr', 'enqueue_pr', 'dequeue_pr', 'sync_pr', 'accept_card'] as const;

async function setupAction(action: string): Promise<{ env: Env; dedupeKey: string; cardId?: string }> {
  const env = makeEnv();
  seedSlots(env.c);
  seedManifest(env.c);
  const fx = getBundleFixture();
  if (action === 'push_branch') {
    const cb = cardBundle('CM-PUSH');
    env.c.addCard({ id: 'CM-PUSH', scope: cb.scope });
    const claim = env.c.claimCard(WORKER, 'CM-PUSH');
    const res = env.c.pushBundle(WORKER, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
    return { env, dedupeKey: res.dedupe_key, cardId: 'CM-PUSH' };
  }
  if (action === 'create_pr') {
    const cb = cardBundle('CM-PR');
    env.c.addCard({ id: 'CM-PR', scope: cb.scope });
    const claim = env.c.claimCard(WORKER, 'CM-PR');
    env.c.pushBundle(WORKER, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
    await env.c.dispatchOutbox();
    const res = env.c.submitClaim(WORKER, claim.claim_id, { headSha: cb.headSha, title: 'CM-PR' });
    return { env, dedupeKey: res.dedupe_key, cardId: 'CM-PR' };
  }
  if (action === 'enqueue_pr') {
    const cardId = 'CM-ENQ';
    const cb = cardBundle(cardId);
    await driveToInReview(env, cardId, { worker: WORKER });
    approveCard(env, cardId, REVIEWER);
    const res = env.c.requestEnqueue(cardId, { ciGateGreen: true, ciHeadSha: cb.headSha });
    return { env, dedupeKey: res.dedupe_key, cardId };
  }
  if (action === 'dequeue_pr') {
    const cardId = 'CM-DEQ';
    await driveToQueued(env, cardId, { worker: WORKER });
    env.c.approveGateManifest({ 'package.json': 'sha256:changed' }, 'owner');
    const row = env.c.listOutbox().find((entry) => entry.action === 'dequeue_pr' && entry.state === 'pending');
    if (!row) throw new Error('dequeue row missing');
    return { env, dedupeKey: row.dedupe_key, cardId };
  }
  if (action === 'sync_pr') {
    const res = env.c.startSync({ headSha: 'a'.repeat(40), digest: 'digest-cm' });
    return { env, dedupeKey: res.dedupe_key };
  }
  if (action === 'accept_card') {
    const cardId = 'CM-ACC';
    const pr = await driveToQueued(env, cardId, { worker: WORKER });
    const res = env.c.observeMerge(cardId, { mergeCommitSha: pr.expected_merge_sha });
    if (!res.dedupe_key) throw new Error('accept row missing');
    return { env, dedupeKey: res.dedupe_key, cardId };
  }
  throw new Error(`unknown action ${action}`);
}

function checkApplied(env: Env, action: string, cardId?: string): void {
  switch (action) {
    case 'push_branch': {
      const card = env.c.cardView(cardId!);
      expect(card.active_claim.pushed_head_sha).toBe(cardBundle(cardId!).headSha);
      expect(card.active_claim.push_inflight).toBe(false);
      expect(env.c.countEvents('claim.pushed')).toBe(1);
      break;
    }
    case 'create_pr': {
      const pr = env.c.getPr(cardId!);
      expect(pr.state).toBe('open');
      expect(pr.pr_number).toBeGreaterThan(0);
      expect(pr.pr_node_id).toBeTruthy();
      expect(env.c.countEvents('pr.opened')).toBe(2);
      break;
    }
    case 'enqueue_pr': {
      const pr = env.c.getPr(cardId!);
      expect(pr.state).toBe('queued');
      expect(pr.queue_entry_state).toBe('queued');
      expect(pr.expected_merge_sha).toBeTruthy();
      expect(pr.queue_attempts).toBe(1);
      expect(env.c.countEvents('queue.enqueued')).toBe(1);
      break;
    }
    case 'dequeue_pr': {
      const pr = env.c.getPr(cardId!);
      expect(pr.queue_entry_state).toBeNull();
      expect(pr.enqueue_inflight).toBe(0);
      expect(env.c.cardView(cardId!).status).toBe('changes');
      expect(env.c.countEvents('queue.dequeued')).toBe(1);
      expect(env.fake.queue.size).toBe(0);
      break;
    }
    case 'sync_pr': {
      expect(env.c.getMetaValue('sync_state')).toBe('queued');
      const run = env.c.db.query('SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1').get() as any;
      expect(run.state).toBe('queued');
      expect(env.c.countEvents('sync.queued')).toBe(1);
      break;
    }
    case 'accept_card': {
      expect(env.c.cardView(cardId!).status).toBe('accepted');
      expect(env.c.activeLocks().length).toBe(0);
      expect(env.c.countEvents('card.accepted')).toBe(2);
      break;
    }
    default:
      throw new Error(`unknown action ${action}`);
  }
}

describe('v5 outbox crash matrix and read-back adoption (C2)', () => {
  for (const action of ACTIONS) {
    test(`crash before and after the GitHub effect for ${action} adopts once, no duplicate effect`, async () => {
      for (const mode of ['before', 'after'] as const) {
        const { env, dedupeKey, cardId } = await setupAction(action);
        env.setCrash({ [mode]: action });
        let crashed: unknown = null;
        try {
          await env.c.dispatchOutbox();
        } catch (error) {
          crashed = error;
        }
        expect(crashed).toBeInstanceOf(SimulatedCrash);
        const rowDuring = env.c.listOutbox().find((row) => row.dedupe_key === dedupeKey)!;
        expect(rowDuring.state).toBe('in_flight');
        expect(rowDuring.attempts).toBe(1);
        expect(env.fake.totalCalls(action)).toBe(mode === 'before' ? 0 : 1);

        env.setCrash({});
        const report = await env.c.dispatchOutbox();
        const item = report.items.find((entry) => entry.dedupe_key === dedupeKey);
        expect(item).toBeTruthy();
        expect(item!.outcome).toBe(mode === 'after' ? 'adopted' : 'done');
        if (mode === 'after') expect(report.adopted).toBe(1);
        const rowAfter = env.c.listOutbox().find((row) => row.dedupe_key === dedupeKey)!;
        expect(rowAfter.state).toBe('done');
        expect(env.fake.totalCalls(action)).toBe(1);
        checkApplied(env, action, cardId);
        env.close();
      }
    }, 30_000);
  }

  test('crash after the GitHub effect, then takeover: new coordinator adopts once, old instance fenced', async () => {
    const clock = makeClock();
    const dir = tempDir('v5-outbox-');
    const dbPath = path.join(dir, 'coordinator.db');
    const fake = new FakeGitHub();
    const env1 = makeEnv({ dbPath, clock, instanceId: 'coord-a', fake });
    seedSlots(env1.c);
    seedManifest(env1.c);
    const cb = cardBundle('CK-1');
    const fx = getBundleFixture();
    env1.c.addCard({ id: 'CK-1', scope: cb.scope });
    const claim = env1.c.claimCard(WORKER, 'CK-1');
    const res = env1.c.pushBundle(WORKER, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
    env1.setCrash({ after: 'push_branch' });
    let crashed: unknown = null;
    try {
      await env1.c.dispatchOutbox();
    } catch (error) {
      crashed = error;
    }
    expect(crashed).toBeInstanceOf(SimulatedCrash);
    expect(fake.totalCalls('push_branch')).toBe(1);
    expect(fake.pushedBranches.get(claim.branch)).toBe(cb.headSha);

    clock.advance(COORDINATOR_STALE_MS + 5000);
    env1.setCrash({});
    const env2 = makeEnv({ dbPath, clock, instanceId: 'coord-b', takeover: true, fake });
    const report = await env2.c.dispatchOutbox();
    expect(report.adopted).toBe(1);
    expect(fake.totalCalls('push_branch')).toBe(1);
    expect(env2.c.listOutbox().find((row) => row.dedupe_key === res.dedupe_key)!.state).toBe('done');
    expect(env2.c.cardView('CK-1').active_claim.pushed_head_sha).toBe(cb.headSha);
    expect(env2.c.cardView('CK-1').active_claim.push_inflight).toBe(false);
    expect(env2.c.countEvents('claim.pushed')).toBe(1);
    let fenced: any = null;
    try {
      await env1.c.dispatchOutbox();
    } catch (error) {
      fenced = error;
    }
    expect(fenced?.code).toBe('COORDINATOR_FENCED');
    env1.close();
    env2.close();
  });

  test('a failed write transaction rolls back atomically: no partial claim, lock, outbox row, or event', () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'RB-3', scope: ['src/rb/three.ts', 'src/rb/four.ts'] });
    env.c.addCard({ id: 'RB-4', scope: ['src/rb/four.ts'] });
    env.c.claimCard(WORKER2, 'RB-4');
    const snapshot = () => {
      const count = (table: string) => Number((env.c.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
      return {
        claims: count('claims'),
        locks: count('locks'),
        outbox: count('outbox'),
        events: count('events'),
        audit: count('audit_log'),
        status: env.c.cardView('RB-3').status,
      };
    };
    const before = snapshot();
    const err = expectCoordinatorError(() => env.c.claimCard(WORKER3, 'RB-3'), 'SCOPE_CONFLICT');
    expect(err.details?.holder_card).toBe('RB-4');
    // The first path (src/rb/three.ts) was free; the second conflicts, so nothing is written at all.
    expect(snapshot()).toEqual(before);
    expect(env.c.cardView('RB-3').locks.length).toBe(0);
    env.close();
  });

  test('retryable failure keeps the dedupe key pending and succeeds on the next dispatch', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('RT-1');
    const fx = getBundleFixture();
    env.c.addCard({ id: 'RT-1', scope: cb.scope });
    const claim = env.c.claimCard(WORKER, 'RT-1');
    env.c.pushBundle(WORKER, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
    env.fake.failOnce.push_branch = { status: 'retry', error: 'temporary 503', retryAfterMs: 1000 };
    const first = await env.c.dispatchOutbox();
    expect(first.retried).toBe(1);
    const row = env.c.listOutbox()[0]!;
    expect(row.state).toBe('pending');
    expect(row.last_error).toBe('temporary 503');
    expect(row.next_try_at).toBe(env.clock.at() + 1000);
    // Not due yet: nothing is dispatched.
    const early = await env.c.dispatchOutbox();
    expect(early.processed).toBe(0);
    env.clock.advance(1000);
    const second = await env.c.dispatchOutbox();
    expect(second.done).toBe(1);
    expect(env.c.listOutbox()[0]!.state).toBe('done');
    // Two handler calls: the failed attempt, then the successful retry.
    expect(env.fake.totalCalls('push_branch')).toBe(2);
    expect(env.c.cardView('RT-1').active_claim.pushed_head_sha).toBe(cb.headSha);
    env.close();
  });
});
