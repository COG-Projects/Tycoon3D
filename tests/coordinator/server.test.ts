import { describe, expect, test } from 'bun:test';
import { createApp } from '../../packages/coordinator/server';
import {
  REVIEWER,
  WORKER,
  cardBundle,
  driveToInReview,
  getBundleFixture,
  makeEnv,
  seedManifest,
  seedSlots,
} from './helpers';

describe('v5 coordinator HTTP API (C2)', () => {
  test('health is open; other routes need the protocol header and a valid slot token', async () => {
    const env = makeEnv();
    const tokens = seedSlots(env.c);
    seedManifest(env.c);
    const app = createApp(env.c);

    const health = await app.fetch(new Request('http://coord.local/v5/health'));
    expect(health.status).toBe(200);
    const healthBody: any = await health.json();
    expect(healthBody.ok).toBe(true);
    expect(healthBody.result.protocol).toBe('5.0');

    const noProtocol = await app.fetch(new Request('http://coord.local/v5/status', { headers: { authorization: `Bearer ${tokens.worker}` } }));
    expect(noProtocol.status).toBe(426);
    const npBody: any = await noProtocol.json();
    expect(npBody.ok).toBe(false);
    expect(npBody.error.code).toBe('PROTOCOL_MISMATCH');

    const wrongProtocol = await app.fetch(
      new Request('http://coord.local/v5/status', { headers: { 'x-v5-protocol': '4.0', authorization: `Bearer ${tokens.worker}` } }),
    );
    expect(wrongProtocol.status).toBe(426);

    const noAuth = await app.fetch(new Request('http://coord.local/v5/status', { headers: { 'x-v5-protocol': '5.0' } }));
    expect(noAuth.status).toBe(401);
    expect(((await noAuth.json()) as any).error.code).toBe('UNAUTHORIZED');

    const badToken = await app.fetch(
      new Request('http://coord.local/v5/status', { headers: { 'x-v5-protocol': '5.0', authorization: 'Bearer v5_not-a-real-token' } }),
    );
    expect(badToken.status).toBe(401);

    const okStatus = await app.fetch(
      new Request('http://coord.local/v5/status', { headers: { 'x-v5-protocol': '5.0', authorization: `Bearer ${tokens.worker}` } }),
    );
    expect(okStatus.status).toBe(200);
    const body: any = await okStatus.json();
    expect(body.ok).toBe(true);
    expect(body.result.sync_state).toBe('idle');
    expect(body.result.coordinator_epoch).toBe(env.c.epoch);
    expect(body.result.gate_manifest.paths).toBe(3);
    expect(body.result.cards.cap).toBe(20);

    const unknown = await app.fetch(
      new Request('http://coord.local/v5/nope', { headers: { 'x-v5-protocol': '5.0', authorization: `Bearer ${tokens.worker}` } }),
    );
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as any).error.code).toBe('NOT_FOUND');
    env.close();
  });

  test('claim route requires Idempotency-Key and replays the same result for the same key', async () => {
    const env = makeEnv();
    const tokens = seedSlots(env.c);
    seedManifest(env.c);
    const app = createApp(env.c);
    const base = { 'x-v5-protocol': '5.0', authorization: `Bearer ${tokens.worker}`, 'content-type': 'application/json' };
    env.c.addCard({ id: 'HTTP-1', scope: cardBundle('HTTP-1').scope });

    const missingKey = await app.fetch(new Request('http://coord.local/v5/claims', { method: 'POST', headers: base, body: JSON.stringify({ card_id: 'HTTP-1' }) }));
    expect(missingKey.status).toBe(400);
    expect(((await missingKey.json()) as any).error.code).toBe('INVALID_REQUEST');

    const headers = { ...base, 'idempotency-key': 'claim-key-1' };
    const first = await app.fetch(new Request('http://coord.local/v5/claims', { method: 'POST', headers, body: JSON.stringify({ card_id: 'HTTP-1' }) }));
    expect(first.status).toBe(200);
    const firstBody: any = await first.json();
    expect(firstBody.ok).toBe(true);
    expect(firstBody.result.state).toBe('claimed');
    expect(first.headers.get('x-idempotent-replay')).toBeNull();

    const replay = await app.fetch(new Request('http://coord.local/v5/claims', { method: 'POST', headers, body: JSON.stringify({ card_id: 'HTTP-1' }) }));
    expect(replay.status).toBe(200);
    expect(replay.headers.get('x-idempotent-replay')).toBe('1');
    const replayBody: any = await replay.json();
    expect(replayBody.result.claim_id).toBe(firstBody.result.claim_id);
    expect(env.c.cardView('HTTP-1').active_claim.claim_id).toBe(firstBody.result.claim_id);
    expect(env.c.countEvents('claim.granted')).toBe(1);

    const secondKey = await app.fetch(
      new Request('http://coord.local/v5/claims', {
        method: 'POST',
        headers: { ...base, 'idempotency-key': 'claim-key-2' },
        body: JSON.stringify({ card_id: 'HTTP-1' }),
      }),
    );
    expect(secondKey.status).toBe(409);
    const errBody: any = await secondKey.json();
    expect(errBody.ok).toBe(false);
    expect(errBody.error.code).toBe('CARD_STATE');
    env.close();
  });

  test('push, submit and double submit over HTTP: one PR, one outbox row, replay on the same key', async () => {
    const env = makeEnv();
    const tokens = seedSlots(env.c);
    seedManifest(env.c);
    const app = createApp(env.c);
    const fx = getBundleFixture();
    const cb = cardBundle('HTTP-2');
    const workerHeaders = { 'x-v5-protocol': '5.0', authorization: `Bearer ${tokens.worker}` };
    env.c.addCard({ id: 'HTTP-2', scope: cb.scope });
    const claim = env.c.claimCard(WORKER, 'HTTP-2');

    const badPush = await app.fetch(
      new Request(`http://coord.local/v5/claims/${claim.claim_id}/push`, {
        method: 'POST',
        headers: {
          ...workerHeaders,
          'idempotency-key': 'push-bad',
          'x-base-sha': fx.baseSha,
          'x-head-sha': '0'.repeat(40),
        },
        body: cb.bundle,
      }),
    );
    expect(badPush.status).toBe(409);
    expect(((await badPush.json()) as any).error.code).toBe('HEAD_MISMATCH');

    const push = await app.fetch(
      new Request(`http://coord.local/v5/claims/${claim.claim_id}/push`, {
        method: 'POST',
        headers: {
          ...workerHeaders,
          'idempotency-key': 'push-1',
          'x-base-sha': fx.baseSha,
          'x-head-sha': cb.headSha,
          'content-type': 'application/octet-stream',
        },
        body: cb.bundle,
      }),
    );
    expect(push.status).toBe(200);
    const pushBody: any = await push.json();
    expect(pushBody.result.head_sha).toBe(cb.headSha);
    expect(pushBody.result.branch).toBe('card/HTTP-2-agent-a1');
    // Same idempotency key returns the stored response.
    const pushReplay = await app.fetch(
      new Request(`http://coord.local/v5/claims/${claim.claim_id}/push`, {
        method: 'POST',
        headers: {
          ...workerHeaders,
          'idempotency-key': 'push-1',
          'x-base-sha': fx.baseSha,
          'x-head-sha': cb.headSha,
          'content-type': 'application/octet-stream',
        },
        body: cb.bundle,
      }),
    );
    expect(pushReplay.status).toBe(200);
    expect(pushReplay.headers.get('x-idempotent-replay')).toBe('1');

    await env.c.dispatchOutbox();
    const submit = (key: string) =>
      app.fetch(
        new Request(`http://coord.local/v5/claims/${claim.claim_id}/submit`, {
          method: 'POST',
          headers: { ...workerHeaders, 'idempotency-key': key, 'content-type': 'application/json' },
          body: JSON.stringify({ head_sha: cb.headSha, title: 'HTTP-2', body: 'PR body' }),
        }),
      );
    const first = await submit('submit-1');
    expect(first.status).toBe(200);
    const firstBody: any = await first.json();
    expect(firstBody.result.state).toBe('in_review');
    expect(firstBody.result.dedupe).toBe(false);
    const replay = await submit('submit-1');
    expect(replay.headers.get('x-idempotent-replay')).toBe('1');
    const replayBody: any = await replay.json();
    expect(replayBody.result.outbox_id).toBe(firstBody.result.outbox_id);
    const freshKey = await submit('submit-2');
    expect(freshKey.status).toBe(200);
    const freshBody: any = await freshKey.json();
    expect(freshBody.result.dedupe).toBe(true);
    expect(freshBody.result.pull_request_id).toBe(firstBody.result.pull_request_id);
    expect(freshBody.result.outbox_id).toBe(firstBody.result.outbox_id);
    expect(env.c.listOutbox().filter((row) => row.action === 'create_pr').length).toBe(1);
    expect(env.c.countEvents('card.in_review')).toBe(2);
    expect(env.c.listOutbox().filter((row) => row.action === 'push_branch').length).toBe(1);
    env.close();
  });

  test('review routes: claim, approve with digest checks, request changes', async () => {
    const env = makeEnv();
    const tokens = seedSlots(env.c);
    seedManifest(env.c);
    const app = createApp(env.c);
    const cb = cardBundle('HTTP-3');
    await driveToInReview(env, 'HTTP-3', { worker: WORKER });
    const card = env.c.cardView('HTTP-3');
    const reviewerHeaders = { 'x-v5-protocol': '5.0', authorization: `Bearer ${tokens.reviewer}`, 'content-type': 'application/json' };

    const claimRes = await app.fetch(
      new Request('http://coord.local/v5/reviews/claim', {
        method: 'POST',
        headers: { ...reviewerHeaders, 'idempotency-key': 'rev-claim-1' },
        body: JSON.stringify({ card_id: 'HTTP-3' }),
      }),
    );
    expect(claimRes.status).toBe(200);
    const review: any = (await claimRes.json()).result;
    expect(review.card_id).toBe('HTTP-3');
    expect(review.reviewer_slot).toBe(REVIEWER);

    const wrongManifest = await app.fetch(
      new Request(`http://coord.local/v5/reviews/${review.review_id}/approve`, {
        method: 'POST',
        headers: { ...reviewerHeaders, 'idempotency-key': 'appr-bad' },
        body: JSON.stringify({ head_sha: cb.headSha, scope_digest: card.scope_digest, manifest_digest: 'wrong' }),
      }),
    );
    expect(wrongManifest.status).toBe(409);
    expect(((await wrongManifest.json()) as any).error.code).toBe('MANIFEST_MISMATCH');

    const approve = await app.fetch(
      new Request(`http://coord.local/v5/reviews/${review.review_id}/approve`, {
        method: 'POST',
        headers: { ...reviewerHeaders, 'idempotency-key': 'appr-ok' },
        body: JSON.stringify({ head_sha: cb.headSha, scope_digest: card.scope_digest, manifest_digest: env.c.getMetaValue('gate_manifest_digest') }),
      }),
    );
    expect(approve.status).toBe(200);
    const approved: any = (await approve.json()).result;
    expect(approved.verdict).toBe('approved');
    expect(env.c.getPr('HTTP-3').approved_head_sha).toBe(cb.headSha);

    // Usage rows recorded (best effort).
    const usage = env.c.db.query('SELECT COUNT(*) AS n FROM api_usage').get() as { n: number };
    expect(Number(usage.n)).toBeGreaterThanOrEqual(3);
    env.close();
  });
});
