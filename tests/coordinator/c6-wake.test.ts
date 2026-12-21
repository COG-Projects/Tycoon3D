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

  test('the first-refusal window keeps a changes card out of wait registration until it ends', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToInReview(env, 'WK-FR', { worker: WORKER });
    const review = env.c.claimReview(REVIEWER, 'WK-FR');
    env.c.requestChangesReview(REVIEWER, review.review_id, { note: 'fix it' });

    // No waiter at change time. Inside the 5-minute window a new waiter parks.
    const during = await env.c.wait(WORKER2, { cursor: latestSeq(env.c), timeoutMs: 40 });
    expect(during.events.filter((event: any) => event.type === 'card.claimable')).toEqual([]);
    expect(during.timed_out).toBe(true);

    env.clock.advance(FIRST_REFUSAL_MS + 1);
    const after = await env.c.wait(WORKER2, { cursor: latestSeq(env.c), timeoutMs: 250 });
    const claimable = after.events.find((event: any) => event.type === 'card.claimable');
    expect(claimable?.payload.card_id).toBe('WK-FR');
    expect(claimable?.payload.exclusive).toBe(false);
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
