import { describe, expect, test } from 'bun:test';
import {
  REVIEWER,
  REVIEWER2,
  WORKER,
  WORKER2,
  WORKER3,
  WORKER4,
  driveToInReview,
  latestSeq,
  makeEnv,
  seedManifest,
  seedSlots,
} from './helpers';

describe('v5 events and FIFO wait wake (C2)', () => {
  test('wait times out with no events, then delivers card.claimable after request changes', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const empty = await env.c.wait(WORKER, { cursor: 0, timeoutMs: 25 });
    expect(empty.events).toEqual([]);
    expect(empty.timed_out).toBe(true);

    await driveToInReview(env, 'WT-1', { worker: WORKER2 });
    const review = env.c.claimReview(REVIEWER, 'WT-1');
    const cursor = latestSeq(env.c);
    const waiting = env.c.wait(WORKER, { cursor, timeoutMs: 800 });
    env.c.requestChangesReview(REVIEWER, review.review_id, { note: 'fix' });
    const woken = await waiting;
    const claimable = woken.events.find((event: any) => event.type === 'card.claimable');
    expect(claimable).toBeTruthy();
    expect(claimable.payload.card_id).toBe('WT-1');
    expect(claimable.payload.exclusive).toBe(false);
    expect(woken.cursor).toBe(claimable.seq);

    // Same cursor: the event is replayed from the persisted log.
    const replay = await env.c.wait(WORKER, { cursor, timeoutMs: 25 });
    expect(replay.events.some((event: any) => event.type === 'card.claimable')).toBe(true);
    // The non-exclusive card can be claimed; with nothing new and nothing
    // claimable, a newer cursor times out.
    expect(env.c.claimCard(WORKER, 'WT-1').epoch).toBe(2);
    const quiet = await env.c.wait(WORKER, { cursor: latestSeq(env.c), timeoutMs: 25 });
    expect(quiet.events).toEqual([]);
    expect(quiet.timed_out).toBe(true);
    env.close();
  });

  test('two waiting workers are woken in FIFO order, one card each', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToInReview(env, 'WF-A', { worker: WORKER3 });
    await driveToInReview(env, 'WF-B', { worker: WORKER4 });
    const reviewA = env.c.claimReview(REVIEWER, 'WF-A');
    const reviewB = env.c.claimReview(REVIEWER2, 'WF-B');
    const cursor = latestSeq(env.c);
    const p1 = env.c.wait(WORKER, { cursor, timeoutMs: 800 });
    const p2 = env.c.wait(WORKER2, { cursor, timeoutMs: 800 });
    env.c.requestChangesReview(REVIEWER, reviewA.review_id, { note: 'a' });
    env.c.requestChangesReview(REVIEWER2, reviewB.review_id, { note: 'b' });
    const [r1, r2] = await Promise.all([p1, p2]);
    const e1 = r1.events.find((event: any) => event.type === 'card.claimable');
    const e2 = r2.events.find((event: any) => event.type === 'card.claimable');
    expect(e1).toBeTruthy();
    expect(e2).toBeTruthy();
    expect(e1.payload.card_id).toBe('WF-A');
    expect(e2.payload.card_id).toBe('WF-B');
    expect(e1.payload.exclusive).toBe(false);
    expect(e2.payload.exclusive).toBe(false);
    env.close();
  });

  test('a wait on an unknown slot is refused', async () => {
    const env = makeEnv();
    let error: any = null;
    try {
      await env.c.wait('ghost-slot', { cursor: 0, timeoutMs: 10 });
    } catch (caught) {
      error = caught;
    }
    expect(error?.code).toBe('NOT_FOUND');
    env.close();
  });
});
