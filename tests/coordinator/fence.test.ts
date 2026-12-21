import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { COORDINATOR_STALE_MS } from '../../packages/coordinator/contract';
import { Coordinator } from '../../packages/coordinator/core';
import {
  WORKER,
  cardBundle,
  expectCoordinatorError,
  getBundleFixture,
  makeClock,
  makeEnv,
  seedManifest,
  seedSlots,
  tempDir,
} from './helpers';

describe('v5 coordinator fence and takeover (C2)', () => {
  test('a second coordinator instance is refused; close releases the lease and the next open gets a new epoch', () => {
    const clock = makeClock();
    const dir = tempDir('v5-fence-');
    const dbPath = path.join(dir, 'coordinator.db');
    const env1 = makeEnv({ dbPath, clock, instanceId: 'coord-a' });
    seedSlots(env1.c);
    seedManifest(env1.c);
    env1.c.addCard({ id: 'F-1', scope: ['src/f/one.ts'] });
    env1.c.claimCard(WORKER, 'F-1');
    const refused = expectCoordinatorError(
      () => new Coordinator({ dbPath, instanceId: 'coord-b', now: clock.now, handlers: env1.fake.handlers() }),
      'COORDINATOR_FENCED',
    );
    expect(refused.details.holder).toBe('coord-a');
    expect(env1.c.coordinatorHeartbeat().epoch).toBe(1);

    env1.close();
    const env2 = makeEnv({ dbPath, clock, instanceId: 'coord-b', fake: env1.fake });
    expect(env2.c.epoch).toBe(2);
    expect(env2.c.cardView('F-1').status).toBe('claimed');
    expect(env2.c.cardView('F-1').active_claim.slot_id).toBe(WORKER);
    env2.close();
  });

  test('takeover needs a stale heartbeat and fences old writes and dispatch; the new coordinator adopts pending rows', async () => {
    const clock = makeClock();
    const dir = tempDir('v5-fence-');
    const dbPath = path.join(dir, 'coordinator.db');
    const env1 = makeEnv({ dbPath, clock, instanceId: 'coord-a' });
    seedSlots(env1.c);
    seedManifest(env1.c);
    const cb = cardBundle('T-1');
    const fx = getBundleFixture();
    env1.c.addCard({ id: 'T-1', scope: cb.scope });
    const claim = env1.c.claimCard(WORKER, 'T-1');
    env1.c.pushBundle(WORKER, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });

    // Fresh heartbeat: takeover is refused even with --takeover.
    const refused = expectCoordinatorError(
      () => new Coordinator({ dbPath, instanceId: 'coord-b', now: clock.now, takeover: true, handlers: env1.fake.handlers() }),
      'COORDINATOR_FENCED',
    );
    expect(refused.message).toMatch(/stale heartbeat/);

    clock.advance(COORDINATOR_STALE_MS + 1000);
    const env2 = makeEnv({ dbPath, clock, instanceId: 'coord-b', takeover: true, fake: env1.fake });
    expect(env2.c.epoch).toBe(env1.c.epoch + 1);

    // Stale instance writes and outbox dispatch are fenced.
    expectCoordinatorError(() => env1.c.heartbeatClaim(WORKER, claim.claim_id), 'COORDINATOR_FENCED');
    expectCoordinatorError(() => env1.c.addCard({ id: 'T-2', scope: ['src/t/two.ts'] }), 'COORDINATOR_FENCED');
    let dispatchError: any = null;
    try {
      await env1.c.dispatchOutbox();
    } catch (error) {
      dispatchError = error;
    }
    expect(dispatchError?.code).toBe('COORDINATOR_FENCED');
    const rowBefore = env1.c.listOutboxRaw().find((row: any) => row.action === 'push_branch');
    expect(rowBefore.state).toBe('pending');
    expect(rowBefore.attempts).toBe(0);

    // New coordinator dispatches the pending push once.
    const report = await env2.c.dispatchOutbox();
    expect(report.items.map((item) => item.action)).toEqual(['push_branch']);
    expect(env2.c.listOutbox()[0]!.state).toBe('done');
    expect(env2.c.cardView('T-1').active_claim.pushed_head_sha).toBe(cb.headSha);
    expect(env2.fake.totalCalls('push_branch')).toBe(1);
    env1.close();
    env2.close();
  });
});
