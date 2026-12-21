import { describe, expect, test } from 'bun:test';
import { CoordinatorClient } from '../../packages/coordinator/client';
import { FIRST_REFUSAL_MS } from '../../packages/coordinator/contract';
import { createApp } from '../../packages/coordinator/server';
import {
  REVIEWER,
  WORKER,
  WORKER2,
  WORKER3,
  driveToInReview,
  latestSeq,
  makeEnv,
  seedManifest,
  expectCoordinatorError,
  seedSlots,
} from './helpers';

describe('v5 claimable card wakes (C6 part 3)', () => {
  test('a ready card wakes the oldest waiting worker only; the next waiter stays parked', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cursor = latestSeq(env.c);
    const first = env.c.wait(WORKER, { cursor, timeoutMs: 800 });
    const second = env.c.wait(WORKER2, { cursor, timeoutMs: 60 });

    env.c.addCard({ id: 'WK-1', scope: ['src/wk/one.ts'] });
    const woken = await first;
    const claimable = woken.events.find((event: any) => event.type === 'card.claimable');
    expect(claimable).toBeTruthy();
    expect(claimable.payload.card_id).toBe('WK-1');
    expect(claimable.payload.exclusive).toBe(false);
    expect(claimable.payload.first_refusal_until).toBeNull();
    expect(woken.cursor).toBe(claimable.seq);

    const other = await second;
    expect(other.events).toEqual([]);
    expect(other.timed_out).toBe(true);
    env.close();
  });

  test('a waiting worker gets an existing ready card at once, oldest first', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'WK-2', scope: ['src/wk/two.ts'] });
    env.c.addCard({ id: 'WK-3', scope: ['src/wk/three.ts'] });
    const cursor = latestSeq(env.c);

    const first = await env.c.wait(WORKER, { cursor, timeoutMs: 250 });
    expect(first.timed_out).toBeUndefined();
    const ev = first.events.find((event: any) => event.type === 'card.claimable');
    expect(ev?.payload.card_id).toBe('WK-2');

    // Claiming the first card leaves the second one claimable for the next worker.
    const claim = env.c.claimCard(WORKER, 'WK-2');
    expect(claim.epoch).toBe(1);
    const second = await env.c.wait(WORKER2, { cursor: latestSeq(env.c), timeoutMs: 250 });
    expect(second.timed_out).toBeUndefined();
    const ev2 = second.events.find((event: any) => event.type === 'card.claimable');
    expect(ev2?.payload.card_id).toBe('WK-3');
    env.close();
  });

  test('conflicting locks are not announced; a conflict-free card wakes the waiter', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'WK-A', scope: ['src/wk/shared.ts'] });
    env.c.addCard({ id: 'WK-B', scope: ['src/wk/shared.ts'] });
    env.c.claimCard(WORKER3, 'WK-A');

    const blocked = await env.c.wait(WORKER, { cursor: latestSeq(env.c), timeoutMs: 60 });
    expect(blocked.events.filter((event: any) => event.type === 'card.claimable')).toEqual([]);
    expect(blocked.timed_out).toBe(true);

    env.c.addCard({ id: 'WK-C', scope: ['src/wk/free.ts'] });
    const woken = await env.c.wait(WORKER, { cursor: latestSeq(env.c), timeoutMs: 250 });
    expect(woken.events.find((event: any) => event.type === 'card.claimable')?.payload.card_id).toBe('WK-C');
    env.close();
  });

  test('first refusal applies only while the old slot is online and waiting', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToInReview(env, 'WK-FR', { worker: WORKER });
    const review = env.c.claimReview(REVIEWER, 'WK-FR');
    const changedAt = env.clock.now();
    env.c.requestChangesReview(REVIEWER, review.review_id, { note: 'fix it' });

    // No waiter at change time and the old slot is not waiting: any worker gets it at once.
    const during = await env.c.wait(WORKER2, { cursor: latestSeq(env.c), timeoutMs: 40 });
    const claimable = during.events.find((event: any) => event.type === 'card.claimable');
    expect(claimable?.payload.card_id).toBe('WK-FR');
    expect(claimable?.payload.exclusive).toBe(false);
    expect(claimable?.payload.first_refusal_until).toBe(changedAt + FIRST_REFUSAL_MS);
    expect(env.c.claimCard(WORKER2, 'WK-FR').epoch).toBe(2);
    env.close();
  });

  test('a parked old slot keeps first refusal and is woken for its own changes card', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToInReview(env, 'WK-FR2', { worker: WORKER });
    const review = env.c.claimReview(REVIEWER, 'WK-FR2');
    env.c.requestChangesReview(REVIEWER, review.review_id, { note: 'fix it' });
    const cursor = latestSeq(env.c);

    // The old slot parks inside its window (no immediate event); other workers park too.
    const oldSlotWaiter = env.c.wait(WORKER, { cursor, timeoutMs: 800 });
    const other = await env.c.wait(WORKER3, { cursor, timeoutMs: 60 });
    expect(other.events.filter((event: any) => event.type === 'card.claimable')).toEqual([]);
    expect(other.timed_out).toBe(true);
    expectCoordinatorError(() => env.c.claimCard(WORKER3, 'WK-FR2'), 'NOT_OWNER');

    // A later wake trigger delivers the exclusive card to the parked old slot first.
    env.c.addCard({ id: 'WK-NEW', scope: ['src/wk/new.ts'] });
    const woken = await oldSlotWaiter;
    const claimable = woken.events.find((event: any) => event.type === 'card.claimable');
    expect(claimable?.payload.card_id).toBe('WK-FR2');
    expect(claimable?.payload.exclusive).toBe(true);
    expect(env.c.claimCard(WORKER, 'WK-FR2').epoch).toBe(2);
    env.close();
  });

  test('a busy worker parks in wait and is woken after it releases its claim', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'WK-B1', scope: ['src/wk/b1.ts'] });
    env.c.addCard({ id: 'WK-B2', scope: ['src/wk/b2.ts'] });
    const claim = env.c.claimCard(WORKER, 'WK-B1');
    const cursor = latestSeq(env.c);

    // Holding a claim: wait parks instead of announcing a card at once.
    const blocked = await env.c.wait(WORKER, { cursor, timeoutMs: 40 });
    expect(blocked.events.filter((event: any) => event.type === 'card.claimable')).toEqual([]);
    expect(blocked.timed_out).toBe(true);

    const waiting = env.c.wait(WORKER, { cursor, timeoutMs: 500 });
    env.c.releaseClaim(WORKER, claim.claim_id);
    const woken = await waiting;
    const claimable = woken.events.find((event: any) => event.type === 'card.claimable');
    expect(claimable?.payload.card_id).toBe('WK-B1');
    expect(claimable?.payload.exclusive).toBe(false);
    env.close();
  });

  test('wait with claimable false parks without announcing ready cards', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    env.c.addCard({ id: 'WK-P1', scope: ['src/wk/p1.ts'] });
    const cursor = latestSeq(env.c);
    const quiet = await env.c.wait(WORKER, { cursor, timeoutMs: 40, claimable: false });
    expect(quiet.events).toEqual([]);
    expect(quiet.timed_out).toBe(true);
    const normal = await env.c.wait(WORKER, { cursor, timeoutMs: 40 });
    expect(normal.events.find((event: any) => event.type === 'card.claimable')?.payload.card_id).toBe('WK-P1');
    env.close();
  });

  test('slot heartbeat route keeps a worker online and requires an Idempotency-Key', async () => {
    const env = makeEnv();
    seedManifest(env.c);
    const token = env.c.addSlot({ id: 'agent-hb', role: 'worker' }).token;
    env.clock.advance(120_000);
    const app = createApp(env.c);
    const client = new CoordinatorClient(
      { protocol: '5.0', base_url: 'http://127.0.0.1:5185', slot_token: token },
      { fetch: async (url, init) => app.fetch(new Request(url, init)) },
    );
    const hb = await client.slotHeartbeat();
    expect(hb.slot_id).toBe('agent-hb');
    expect(hb.session_heartbeat).toBe(env.clock.now());

    const noKey = await app.fetch(
      new Request('http://coord.local/v5/slots/heartbeat', {
        method: 'POST',
        headers: { 'x-v5-protocol': '5.0', authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: '{}',
      }),
    );
    expect(noKey.status).toBe(400);
    expect(((await noKey.json()) as any).error.code).toBe('INVALID_REQUEST');
    env.close();
  });
});
