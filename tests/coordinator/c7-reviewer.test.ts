import { describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { CoordinatorClient } from '../../packages/coordinator/client';
import { FIRST_REFUSAL_MS, REVIEW_LEASE_MS, SLOT_ONLINE_MS } from '../../packages/coordinator/contract';
import type { GitHubHttp } from '../../packages/coordinator/github-api';
import { startHardenedServer } from '../../packages/coordinator/host';
import {
  createGitHubReviewReader,
  type ReviewCardDefinitionResult,
  type ReviewCheckRun,
  type ReviewDiffFile,
  type ReviewPacketReader,
} from '../../packages/coordinator/review-github';
import { ReviewerLoop, ReviewerLoopError, parseReviewerVerdict } from '../../packages/coordinator/reviewer-loop';
import { createApp } from '../../packages/coordinator/server';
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
  latestSeq,
  makeEnv,
  seedManifest,
  seedSlots,
  tempDir,
  type Env,
} from './helpers';

const ROOT = path.resolve(import.meta.dir, '..', '..');

function fakeReader(
  opts: {
    diffFiles?: ReviewDiffFile[];
    cardDef?: ReviewCardDefinitionResult;
    checkRuns?: ReviewCheckRun[];
    readDiff?: ReviewPacketReader['readDiff'];
    readCardDefinition?: ReviewPacketReader['readCardDefinition'];
    readChecks?: ReviewPacketReader['readChecks'];
  } = {},
): ReviewPacketReader {
  const diffFiles = opts.diffFiles ?? [
    {
      filename: 'src/cards/RV-PKT/file.ts',
      status: 'modified',
      additions: 1,
      deletions: 0,
      changes: 1,
      patch: `+const secret = "v5_${'A'.repeat(32)}";`,
    },
  ];
  const cardDef = opts.cardDef ?? {
    available: true,
    title: 'RV-PKT',
    acceptance: ['acceptance one'],
    write_paths: ['src/cards/RV-PKT/**'],
    body: `# RV-PKT\n\n## Acceptance criteria\n\n- acceptance one\n\nghp_${'B'.repeat(24)}`,
  };
  const checkRuns = opts.checkRuns ?? [
    { id: 2, name: 'CI gate', status: 'completed', conclusion: 'success', url: 'https://github.com/checks/2' },
  ];
  return {
    readDiff: opts.readDiff ?? (async () => ({ available: true, files: diffFiles, truncated: false })),
    readCardDefinition: opts.readCardDefinition ?? (async () => cardDef),
    readChecks: opts.readChecks ?? (async () => ({ available: true, check_runs: checkRuns })),
  };
}

async function submitCard(
  env: Env,
  cardId: string,
  opts: { worker?: string; title?: string; body?: string } = {},
): Promise<{ claim: any; cb: ReturnType<typeof cardBundle>; submittedAt: number }> {
  const cb = cardBundle(cardId);
  const fx = getBundleFixture();
  const worker = opts.worker ?? WORKER;
  env.c.addCard({ id: cardId, scope: cb.scope, title: opts.title ?? cardId });
  const claim = env.c.claimCard(worker, cardId);
  env.c.pushBundle(worker, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
  await env.c.dispatchOutbox();
  const submittedAt = env.clock.at();
  env.c.submitClaim(worker, claim.claim_id, {
    headSha: cb.headSha,
    title: opts.title ?? cardId,
    ...(opts.body !== undefined ? { body: opts.body } : {}),
  });
  await env.c.dispatchOutbox();
  return { claim, cb, submittedAt };
}

async function resubmitCard(
  env: Env,
  cardId: string,
  worker = WORKER,
): Promise<{ claim: any; cb: ReturnType<typeof cardBundle>; submittedAt: number }> {
  const cb = cardBundle(cardId);
  const fx = getBundleFixture();
  const claim = env.c.claimCard(worker, cardId);
  env.c.pushBundle(worker, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
  await env.c.dispatchOutbox();
  const submittedAt = env.clock.at();
  env.c.submitClaim(worker, claim.claim_id, { headSha: cb.headSha, title: cardId });
  await env.c.dispatchOutbox();
  return { claim, cb, submittedAt };
}

function appClient(env: Env, token: string): CoordinatorClient {
  const app = createApp(env.c);
  return new CoordinatorClient(
    { protocol: '5.0', base_url: 'http://127.0.0.1:5185', slot_token: token },
    { fetch: async (url, init) => app.fetch(new Request(url, init)) },
  );
}

function reviewerTestClient(real: CoordinatorClient) {
  const counts = { claims: 0, packets: 0, reviewHeartbeats: 0, slotHeartbeats: 0 };
  return {
    counts,
    slotHeartbeat: () => {
      counts.slotHeartbeats += 1;
      return real.slotHeartbeat();
    },
    waitEvents: (cursor?: number, timeoutMs?: number, opts?: { claimable?: boolean; signal?: AbortSignal }) => real.waitEvents(cursor, timeoutMs, opts),
    claimReview: (input?: { card_id?: string; takeover?: boolean }) => {
      counts.claims += 1;
      return real.claimReview(input);
    },
    heartbeatReview: (reviewId: number) => {
      counts.reviewHeartbeats += 1;
      return real.heartbeatReview(reviewId);
    },
    getReviewPacket: (reviewId: number) => {
      counts.packets += 1;
      return real.getReviewPacket(reviewId);
    },
    approveReview: (reviewId: number, input: { head_sha: string; scope_digest: string; manifest_digest: string }) =>
      real.approveReview(reviewId, input),
    requestChangesReview: (reviewId: number, input: { note?: string }) => real.requestChangesReview(reviewId, input),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('v5 reviewer first refusal (C7)', () => {
  test('online waiting old reviewer gets a 5-minute re-review reservation; others get NOT_OWNER with old_slot', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      seedSlots(env.c);
      seedManifest(env.c);
      await driveToChanges(env, 'RF-1', { worker: WORKER, reviewer: REVIEWER });
      const waiting = env.c.wait(REVIEWER, { cursor: latestSeq(env.c), timeoutMs: 600 });
      const { submittedAt } = await resubmitCard(env, 'RF-1', WORKER);
      const woken = await waiting;
      const available = woken.events.find((event: any) => event.type === 'review.available');
      expect(available).toBeTruthy();
      expect(available.payload).toMatchObject({ card_id: 'RF-1', exclusive: true, first_refusal_until: submittedAt + FIRST_REFUSAL_MS });

      // The old reviewer parks again while deciding; first refusal sees it as online and waiting.
      const parked = env.c.wait(REVIEWER, { cursor: woken.cursor, timeoutMs: 120 });
      const denied = expectCoordinatorError(() => env.c.claimReview(REVIEWER2), 'NOT_OWNER');
      expect(denied.details.old_slot).toBe(REVIEWER);
      expect(denied.details.exclusive_until).toBe(submittedAt + FIRST_REFUSAL_MS);
      const deniedExplicit = expectCoordinatorError(() => env.c.claimReview(REVIEWER2, 'RF-1'), 'NOT_OWNER');
      expect(deniedExplicit.details.old_slot).toBe(REVIEWER);

      const review = env.c.claimReview(REVIEWER);
      expect(review.card_id).toBe('RF-1');
      expect(review.reviewer_slot).toBe(REVIEWER);
      expect((await parked).timed_out).toBe(true);
    } finally {
      env.close();
    }
  });

  // Real-timer test with several waits; allow headroom under full-suite load.
  test('first refusal ends after 5 minutes and is skipped when the old reviewer is offline or busy', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      seedSlots(env.c);
      seedManifest(env.c);
      await driveToChanges(env, 'RF-EXP', { worker: WORKER, reviewer: REVIEWER });
      const waiting = env.c.wait(REVIEWER, { cursor: latestSeq(env.c), timeoutMs: 600 });
      const { submittedAt } = await resubmitCard(env, 'RF-EXP', WORKER);
      const woken = await waiting;
      expect(woken.events.some((event: any) => event.type === 'review.available' && event.payload.card_id === 'RF-EXP')).toBe(true);
      const parked = env.c.wait(REVIEWER, { cursor: woken.cursor, timeoutMs: 80 });
      expectCoordinatorError(() => env.c.claimReview(REVIEWER2), 'NOT_OWNER');
      env.clock.advance(FIRST_REFUSAL_MS + 1);
      expect(env.clock.at()).toBeGreaterThan(submittedAt + FIRST_REFUSAL_MS);
      env.c.slotHeartbeat(REVIEWER2);
      const review = env.c.claimReview(REVIEWER2);
      expect(review.card_id).toBe('RF-EXP');
      expect(review.reviewer_slot).toBe(REVIEWER2);
      await parked;
    } finally {
      env.close();
    }

    // Offline (stale session heartbeat): another reviewer can claim during the window.
    const offlineEnv = makeEnv({ reviewReader: fakeReader() });
    try {
      seedSlots(offlineEnv.c);
      seedManifest(offlineEnv.c);
      await driveToChanges(offlineEnv, 'RF-OFF', { worker: WORKER, reviewer: REVIEWER });
      const parked = offlineEnv.c.wait(REVIEWER, { cursor: latestSeq(offlineEnv.c), timeoutMs: 120 });
      await resubmitCard(offlineEnv, 'RF-OFF', WORKER);
      offlineEnv.clock.advance(SLOT_ONLINE_MS + 1);
      offlineEnv.c.slotHeartbeat(REVIEWER2);
      const review = offlineEnv.c.claimReview(REVIEWER2);
      expect(review.card_id).toBe('RF-OFF');
      await parked;
    } finally {
      offlineEnv.close();
    }

    // Busy reviewer (holds another active review) and never waiting: no reservation.
    const busyEnv = makeEnv({ reviewReader: fakeReader() });
    try {
      seedSlots(busyEnv.c);
      seedManifest(busyEnv.c);
      await driveToInReview(busyEnv, 'RF-OTHER', { worker: WORKER2 });
      busyEnv.c.claimReview(REVIEWER, 'RF-OTHER');
      await driveToChanges(busyEnv, 'RF-BUSY', { worker: WORKER, reviewer: REVIEWER });
      await resubmitCard(busyEnv, 'RF-BUSY', WORKER);
      const review = busyEnv.c.claimReview(REVIEWER2);
      expect(review.card_id).toBe('RF-BUSY');
      expect(review.reviewer_slot).toBe(REVIEWER2);
    } finally {
      busyEnv.close();
    }
  }, 15000);

  test('first refusal applies only when the re-review is the oldest unleased review', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      seedSlots(env.c);
      seedManifest(env.c);
      await driveToChanges(env, 'RF-OLD', { worker: WORKER, reviewer: REVIEWER });
      await driveToInReview(env, 'RF-FIRST', { worker: WORKER2 });
      await resubmitCard(env, 'RF-OLD', WORKER);
      // RF-FIRST has waited longer, so RF-OLD has no reservation and an explicit claim succeeds.
      const review = env.c.claimReview(REVIEWER2, 'RF-OLD');
      expect(review.card_id).toBe('RF-OLD');
      expect(review.reviewer_slot).toBe(REVIEWER2);
      const next = env.c.claimReview(REVIEWER);
      expect(next.card_id).toBe('RF-FIRST');
    } finally {
      env.close();
    }
  });
});

describe('v5 reviewer wake and wait (C7)', () => {
  test('a new review wakes the oldest waiting reviewer with review.available only after create_pr completes', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      seedSlots(env.c);
      seedManifest(env.c);
      const cb = cardBundle('RW-1');
      const fx = getBundleFixture();
      env.c.addCard({ id: 'RW-1', scope: cb.scope, title: 'RW-1' });
      const claim = env.c.claimCard(WORKER, 'RW-1');
      env.c.pushBundle(WORKER, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
      await env.c.dispatchOutbox();
      env.c.submitClaim(WORKER, claim.claim_id, { headSha: cb.headSha, title: 'RW-1' });
      const cursor = latestSeq(env.c);
      const first = env.c.wait(REVIEWER, { cursor, timeoutMs: 600 });
      const second = env.c.wait(REVIEWER2, { cursor, timeoutMs: 120 });
      await env.c.dispatchOutbox();
      const woken = await first;
      const event = woken.events.find((entry: any) => entry.type === 'review.available');
      expect(event).toBeTruthy();
      expect(event.target).toBe(`slot:${REVIEWER}`);
      expect(event.payload).toMatchObject({ card_id: 'RW-1', exclusive: false, first_refusal_until: null });
      expect((await second).timed_out).toBe(true);

      // A reviewer that asks while a ready review waits gets review.available at once.
      const probe = await env.c.wait(REVIEWER3, { cursor: latestSeq(env.c), timeoutMs: 50 });
      expect(probe.events.some((entry: any) => entry.type === 'review.available' && entry.payload.card_id === 'RW-1')).toBe(true);
      const review = env.c.claimReview(REVIEWER);
      expect(review.card_id).toBe('RW-1');
      expect(review.reviewer_slot).toBe(REVIEWER);
    } finally {
      env.close();
    }
  });

  test('review lease expiry requeues the card and wakes the next waiting reviewer', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      seedSlots(env.c);
      seedManifest(env.c);
      await driveToInReview(env, 'RW-EXP', { worker: WORKER });
      const first = env.c.claimReview(REVIEWER, 'RW-EXP');
      const wait = env.c.wait(REVIEWER2, { cursor: latestSeq(env.c), timeoutMs: 600 });
      env.clock.advance(REVIEW_LEASE_MS + 1);
      env.c.slotHeartbeat(REVIEWER2);
      const expired = env.c.expireLeases();
      expect(expired.reviews).toBe(1);
      expect(env.c.getReview(first.review_id).state).toBe('expired');
      const woken = await wait;
      const available = woken.events.find((event: any) => event.type === 'review.available');
      expect(available).toBeTruthy();
      expect(available.payload).toMatchObject({ card_id: 'RW-EXP', claim_id: first.claim_id, epoch: first.epoch, exclusive: false });
      const next = env.c.claimReview(REVIEWER2);
      expect(next.card_id).toBe('RW-EXP');
      expect(next.reviewer_slot).toBe(REVIEWER2);
    } finally {
      env.close();
    }
  });
});

describe('v5 review packet (C7)', () => {
  test('packet endpoint binds the review, redacts untrusted evidence/diff/definition, checks scope and CI', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      const tokens = seedSlots(env.c);
      seedManifest(env.c);
      const secretTitle = `Title v5_${'C'.repeat(32)}`;
      const secretBody = `Body ghp_${'D'.repeat(24)} end`;
      const { cb, claim } = await submitCard(env, 'RV-PKT', { title: secretTitle, body: secretBody });
      const review = env.c.claimReview(REVIEWER, 'RV-PKT');
      const card = env.c.cardView('RV-PKT');
      const packet = await env.c.reviewPacket(REVIEWER, review.review_id);

      expect(packet.packet_version).toBe(1);
      expect(packet.untrusted).toBe(true);
      expect(packet.untrusted_notice).toContain('untrusted');
      expect(packet.binding).toEqual({
        card_id: 'RV-PKT',
        claim_id: claim.claim_id,
        epoch: 1,
        head_sha: review.head_sha,
        scope_digest: card.scope_digest,
        manifest_digest: env.c.getMetaValue('gate_manifest_digest'),
      });
      expect(packet.review.review_id).toBe(review.review_id);
      expect(packet.card.id).toBe('RV-PKT');
      expect(packet.card.write_paths).toEqual(packet.scope_check.write_paths);
      expect(packet.card.acceptance).toEqual(['acceptance one']);
      expect(packet.card.definition_source).toBe('github');
      expect(packet.pull_request.pr_number).toBeTruthy();
      expect(packet.worker_evidence.slot_id).toBe(WORKER);
      expect(packet.worker_evidence.body).toContain('[REDACTED]');
      expect(packet.worker_evidence.body).not.toContain(secretBody);
      expect(packet.worker_evidence.title).not.toContain(secretTitle);
      expect(packet.pr_diff.available).toBe(true);
      expect(packet.pr_diff.source).toBe('github');
      expect(packet.pr_diff.files[0].filename).toBe('src/cards/RV-PKT/file.ts');
      expect(packet.pr_diff.files[0].patch).toContain('[REDACTED]');
      expect(packet.card.definition).toContain('[REDACTED]');
      expect(packet.scope_check).toMatchObject({
        available: true,
        ok: true,
        scope_digest: card.scope_digest,
        scope_digest_matches: true,
        out_of_scope: [],
        protected_paths: [],
      });
      expect(packet.ci.available).toBe(true);
      expect(packet.ci.status).toBe('green');
      expect(packet.ci.ci_gate).toMatchObject({ name: 'CI gate', status: 'completed', conclusion: 'success' });
      expect(packet.remote_errors).toEqual([]);
      const serialized = JSON.stringify(packet);
      expect(serialized).not.toContain(`v5_${'A'.repeat(32)}`);
      expect(serialized).not.toContain(`v5_${'C'.repeat(32)}`);
      expect(serialized).not.toContain(`ghp_${'B'.repeat(24)}`);
      expect(serialized).not.toContain(`ghp_${'D'.repeat(24)}`);
      expect(serialized).not.toContain(tokens.reviewer);

      // HTTP route: protocol + reviewer token required; only the active review owner may read it.
      const app = createApp(env.c);
      const noProtocol = await app.fetch(new Request(`http://127.0.0.1:5185/v5/reviews/${review.review_id}/packet`));
      expect(noProtocol.status).toBe(426);
      const noAuth = await app.fetch(
        new Request(`http://127.0.0.1:5185/v5/reviews/${review.review_id}/packet`, {
          headers: { 'x-v5-protocol': '5.0' },
        }),
      );
      expect(noAuth.status).toBe(401);
      expect((await noAuth.json()).error.code).toBe('UNAUTHORIZED');
      const other = await app.fetch(
        new Request(`http://127.0.0.1:5185/v5/reviews/${review.review_id}/packet`, {
          headers: { 'x-v5-protocol': '5.0', authorization: `Bearer ${tokens.reviewer2}` },
        }),
      );
      expect(other.status).toBe(403);
      expect((await other.json()).error.code).toBe('NOT_OWNER');
      const allowed = await app.fetch(
        new Request(`http://127.0.0.1:5185/v5/reviews/${review.review_id}/packet`, {
          headers: { 'x-v5-protocol': '5.0', authorization: `Bearer ${tokens.reviewer}` },
        }),
      );
      expect(allowed.status).toBe(200);
      const allowedBody = await allowed.json();
      expect(allowedBody.ok).toBe(true);
      expect(allowedBody.result.binding).toEqual(packet.binding);

      const client = appClient(env, tokens.reviewer);
      const clientPacket = await client.getReviewPacket(review.review_id);
      expect(clientPacket.binding).toEqual(packet.binding);
      expect(cb.headSha).toBe(review.head_sha);
    } finally {
      env.close();
    }
  });

  test('scope check reports out-of-scope and protected files, and failing CI is not green', async () => {
    const env = makeEnv({
      reviewReader: fakeReader({
        diffFiles: [
          { filename: 'src/other/x.ts', status: 'modified', additions: 1, deletions: 0, changes: 1, patch: '+x' },
          { filename: 'package.json', status: 'modified', additions: 1, deletions: 0, changes: 1, patch: '+y' },
        ],
        cardDef: { available: true, title: 'RV-BAD', acceptance: ['must pass'], body: '# RV-BAD' },
        checkRuns: [{ id: 3, name: 'CI gate', status: 'completed', conclusion: 'failure', url: 'https://github.com/checks/3' }],
      }),
    });
    try {
      seedSlots(env.c);
      seedManifest(env.c);
      await driveToInReview(env, 'RV-BAD', { worker: WORKER });
      const review = env.c.claimReview(REVIEWER, 'RV-BAD');
      const packet = await env.c.reviewPacket(REVIEWER, review.review_id);
      expect(packet.scope_check.available).toBe(true);
      expect(packet.scope_check.ok).toBe(false);
      expect(packet.scope_check.out_of_scope).toEqual(['src/other/x.ts', 'package.json']);
      expect(packet.scope_check.protected_paths).toEqual(['package.json']);
      expect(packet.ci.available).toBe(true);
      expect(packet.ci.status).toBe('failure');
      expect(packet.ci.ci_gate.conclusion).toBe('failure');
    } finally {
      env.close();
    }
  });

  test('missing or failing GitHub reader returns a partial packet with available=false and redacted errors', async () => {
    const noReader = makeEnv();
    try {
      seedSlots(noReader.c);
      seedManifest(noReader.c);
      await driveToInReview(noReader, 'RV-NOREAD', { worker: WORKER });
      const review = noReader.c.claimReview(REVIEWER, 'RV-NOREAD');
      const packet = await noReader.c.reviewPacket(REVIEWER, review.review_id);
      expect(packet.untrusted).toBe(true);
      expect(packet.pr_diff.available).toBe(false);
      expect(packet.pr_diff.error).toContain('review reader not attached');
      expect(packet.card.definition_source).toBe('unavailable');
      expect(packet.card.definition).toBeNull();
      expect(packet.ci.available).toBe(false);
      expect(packet.ci.status).toBe('unknown');
      expect(packet.scope_check.available).toBe(false);
      expect(packet.scope_check.ok).toBe(false);
      expect(packet.remote_errors.length).toBe(3);
    } finally {
      noReader.close();
    }

    const secret = `v5_${'E'.repeat(32)}`;
    const failing = makeEnv({
      reviewReader: fakeReader({
        readDiff: async () => {
          throw new Error(`remote diff failed ${secret}`);
        },
        readCardDefinition: async () => ({ available: false, error: 'card definition not found on main' }),
        readChecks: async () => ({
          available: true,
          check_runs: [{ id: 4, name: 'CI gate', status: 'in_progress', conclusion: null, url: null }],
        }),
      }),
    });
    try {
      seedSlots(failing.c);
      seedManifest(failing.c);
      await driveToInReview(failing, 'RV-ERR', { worker: WORKER });
      const review = failing.c.claimReview(REVIEWER, 'RV-ERR');
      const packet = await failing.c.reviewPacket(REVIEWER, review.review_id);
      expect(packet.pr_diff.available).toBe(false);
      expect(packet.pr_diff.error).toContain('[REDACTED]');
      expect(packet.pr_diff.error).not.toContain(secret);
      expect(packet.card.definition_source).toBe('unavailable');
      expect(packet.card.acceptance).toEqual([]);
      expect(packet.card.definition_note).toContain('not found');
      expect(packet.ci.available).toBe(true);
      expect(packet.ci.status).toBe('pending');
      expect(packet.scope_check.available).toBe(false);
      expect(packet.remote_errors.length).toBe(2);
    } finally {
      failing.close();
    }
  });

  test('GitHub reader reads PR files, decodes the card definition, and sorts check runs newest first', async () => {
    const definition = [
      '---',
      'id: RV-1',
      'title: Reviewer packet card',
      'stage: 0',
      'lane: foundation',
      'size: S',
      'deps: []',
      'write_paths:',
      '  - src/a.ts',
      'acceptance:',
      '  - works',
      '---',
      '',
      '# RV-1',
      '',
      'Read carefully.',
      '',
    ].join('\n');
    const urls: string[] = [];
    const http: GitHubHttp = async (request) => {
      urls.push(request.url);
      const url = new URL(request.url);
      const data = (status: number, body: unknown) => ({ status, json: async () => body });
      if (url.pathname === '/repos/COG-Projects/Tycoon3D/pulls/42') {
        return data(200, { number: 42, head: { sha: 'abc123' } });
      }
      if (url.pathname === '/repos/COG-Projects/Tycoon3D/pulls/42/files') {
        expect(url.searchParams.get('per_page')).toBe('100');
        expect(url.searchParams.get('page')).toBe('1');
        return data(200, [{ filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 2, changes: 3, patch: '+x' }]);
      }
      if (url.pathname === '/repos/COG-Projects/Tycoon3D/contents/docs/backlog/RV-1.md') {
        expect(url.searchParams.get('ref')).toBe('main');
        return data(200, { encoding: 'base64', content: Buffer.from(definition).toString('base64') });
      }
      if (url.pathname === '/repos/COG-Projects/Tycoon3D/commits/abc123/check-runs') {
        return data(200, {
          check_runs: [
            { id: 10, name: 'CI gate', status: 'completed', conclusion: 'failure', details_url: 'https://checks/10' },
            { id: 11, name: 'CI gate', status: 'completed', conclusion: 'success', details_url: 'https://checks/11' },
          ],
        });
      }
      return data(404, { message: 'Not Found' });
    };
    const reader = createGitHubReviewReader({ repo: 'COG-Projects/Tycoon3D', http, baseUrl: 'https://api.github.test' });
    const diff = await reader.readDiff({ prNumber: 42, headSha: 'abc123' });
    expect(diff.available).toBe(true);
    expect(diff.truncated).toBe(false);
    expect(diff.files).toEqual([
      { filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 2, changes: 3, patch: '+x' },
    ]);
    const moved = await reader.readDiff({ prNumber: 42, headSha: 'different-head' });
    expect(moved.available).toBe(false);
    expect(moved.error).toContain('does not match the review head SHA');
    const card = await reader.readCardDefinition({ cardId: 'RV-1', baseBranch: 'main' });
    expect(card).toMatchObject({ available: true, title: 'Reviewer packet card', acceptance: ['works'], write_paths: ['src/a.ts'] });
    expect(card.body).toContain('Read carefully.');
    const checks = await reader.readChecks({ headSha: 'abc123' });
    expect(checks.available).toBe(true);
    expect(checks.truncated).toBe(false);
    expect(checks.check_runs[0]).toMatchObject({ id: 11, conclusion: 'success', url: 'https://checks/11' });
    expect(checks.check_runs[1]).toMatchObject({ id: 10, conclusion: 'failure' });
    const missing = await reader.readCardDefinition({ cardId: 'MISSING', baseBranch: 'main' });
    expect(missing.available).toBe(false);
    expect(missing.error).toContain('not found on main');
    const noPr = await reader.readDiff({ prNumber: null, headSha: 'abc123' });
    expect(noPr).toMatchObject({ available: false, files: [] });
    expect(noPr.error).toContain('not open');
    expect(urls.length).toBe(6);
    expect(urls.some((url) => url.includes('pulls/42/files'))).toBe(true);
    expect(urls.filter((url) => url.includes('pulls/42/files')).length).toBe(1);
  });
});

describe('v5 no-reviewer-online alert (C7)', () => {
  test('alerts once after 5 minutes with zero online reviewers, keeps the card in_review, and clears on claim', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      seedSlots(env.c);
      seedManifest(env.c);
      await driveToInReview(env, 'AL-1', { worker: WORKER });
      env.clock.advance(FIRST_REFUSAL_MS - 1);
      expect(env.c.checkReviewAlerts().alerts).toBe(0);
      env.clock.advance(2);
      const tick = env.c.maintenance();
      expect(tick.review_alerts).toBe(1);
      expect(tick.online_reviewers).toBe(0);
      expect(env.c.countEvents('review.no_reviewer')).toBe(1);
      expect(env.c.listAudit('AL-1').filter((row) => row.action === 'review.no_reviewer').length).toBe(1);
      expect(env.c.cardView('AL-1').status).toBe('in_review');
      expect(env.c.cardView('AL-1').locks.length).toBe(1);
      expect(env.c.status().reviews).toMatchObject({ online_reviewers: 0, no_reviewer_alerts: 1, queued: 1 });

      // Repeated maintenance does not alert again for the same unleased review.
      expect(env.c.checkReviewAlerts().alerts).toBe(0);
      expect(env.c.countEvents('review.no_reviewer')).toBe(1);

      // A reviewer heartbeat suppresses alerts; claiming clears the alert marker.
      env.c.slotHeartbeat(REVIEWER);
      expect(env.c.checkReviewAlerts()).toMatchObject({ alerts: 0, online_reviewers: 1 });
      const review = env.c.claimReview(REVIEWER, 'AL-1');
      expect(env.c.status().reviews.no_reviewer_alerts).toBe(0);
      expect(env.c.countEvents('review.no_reviewer')).toBe(1);

      // Lease expiry requeues the review; alert timing restarts at expiry, then alerts once more.
      env.clock.advance(REVIEW_LEASE_MS + 1);
      const expired = env.c.expireLeases();
      expect(expired.reviews).toBe(1);
      expect(env.c.getReview(review.review_id).state).toBe('expired');
      expect(env.c.checkReviewAlerts().alerts).toBe(0);
      env.clock.advance(FIRST_REFUSAL_MS + 1);
      expect(env.c.checkReviewAlerts().alerts).toBe(1);
      expect(env.c.countEvents('review.no_reviewer')).toBe(2);
      expect(env.c.cardView('AL-1').status).toBe('in_review');
    } finally {
      env.close();
    }
  });

  test('no alert while at least one reviewer has a fresh session heartbeat', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      seedSlots(env.c);
      seedManifest(env.c);
      await driveToInReview(env, 'AL-2', { worker: WORKER });
      env.clock.advance(FIRST_REFUSAL_MS + 1);
      env.c.slotHeartbeat(REVIEWER2);
      const result = env.c.checkReviewAlerts();
      expect(result).toEqual({ alerts: 0, online_reviewers: 1 });
      expect(env.c.status().reviews).toMatchObject({ online_reviewers: 1, no_reviewer_alerts: 0 });
      expect(env.c.countEvents('review.no_reviewer')).toBe(0);
    } finally {
      env.close();
    }
  });
});

describe('v5 reviewer loop (C7)', () => {
  test('approves a review after reading the packet and heartbeating the review lease', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      const tokens = seedSlots(env.c);
      seedManifest(env.c);
      await driveToInReview(env, 'RL-1', { worker: WORKER });
      const cb = cardBundle('RL-1');
      const client = reviewerTestClient(appClient(env, tokens.reviewer));
      let sawPacket: any = null;
      let sawSignal = false;
      const loop = new ReviewerLoop({
        slotId: REVIEWER,
        client,
        waitTimeoutMs: 200,
        heartbeatIntervalMs: 15,
        sessionHeartbeatIntervalMs: 20,
        review: async ({ review, packet, signal }) => {
          expect(review.card_id).toBe('RL-1');
          expect(packet.binding.card_id).toBe('RL-1');
          sawPacket = packet;
          await sleep(70);
          sawSignal = !signal.aborted;
          return { verdict: 'approve' };
        },
      });
      const summary = await loop.run({ maxReviews: 1 });
      expect(summary).toEqual({ reviews: 1, approved: 1, changes: 0 });
      expect(sawPacket.binding.head_sha).toBe(cb.headSha);
      expect(sawSignal).toBe(true);
      expect(client.counts.claims).toBe(1);
      expect(client.counts.packets).toBe(1);
      expect(client.counts.reviewHeartbeats).toBeGreaterThanOrEqual(2);
      expect(client.counts.slotHeartbeats).toBeGreaterThanOrEqual(1);
      const pr = env.c.getPr('RL-1');
      expect(pr.approved_head_sha).toBe(cb.headSha);
      expect(pr.approved_by).toBe(REVIEWER);
      const review = env.c.db.query("SELECT * FROM reviews WHERE card_id = 'RL-1'").get() as any;
      expect(review.state).toBe('done');
      expect(review.verdict).toBe('approved');
      expect(env.c.cardView('RL-1').status).toBe('in_review');
      expect(env.c.listAudit('RL-1').some((row) => row.action === 'review.approved' && row.actor === REVIEWER)).toBe(true);
    } finally {
      env.close();
    }
  });

  test('requests changes with a consolidated note and moves the card to changes', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      const tokens = seedSlots(env.c);
      seedManifest(env.c);
      await driveToInReview(env, 'RL-2', { worker: WORKER });
      const client = reviewerTestClient(appClient(env, tokens.reviewer));
      const loop = new ReviewerLoop({
        slotId: REVIEWER,
        client,
        waitTimeoutMs: 200,
        heartbeatIntervalMs: 50,
        sessionHeartbeatIntervalMs: 50,
        review: async () => ({ verdict: 'changes', note: '- fix the failing test' }),
      });
      const summary = await loop.run({ maxReviews: 1 });
      expect(summary).toEqual({ reviews: 1, approved: 0, changes: 1 });
      const card = env.c.cardView('RL-2');
      expect(card.status).toBe('changes');
      expect(card.review_round).toBe(1);
      const review = env.c.db.query("SELECT * FROM reviews WHERE card_id = 'RL-2'").get() as any;
      expect(review.state).toBe('done');
      expect(review.verdict).toBe('changes_requested');
      expect(review.note).toBe('- fix the failing test');
      expect(env.c.getPr('RL-2').voided).toBe(1);
    } finally {
      env.close();
    }
  });

  test('review lease heartbeat failure aborts the callback and fails with LEASE_LOST without a verdict', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      const tokens = seedSlots(env.c);
      seedManifest(env.c);
      await driveToInReview(env, 'RL-3', { worker: WORKER });
      const base = reviewerTestClient(appClient(env, tokens.reviewer));
      let aborted = false;
      const client = {
        ...base,
        heartbeatReview: async () => {
          throw Object.assign(new Error('review lease expired'), { code: 'LEASE_EXPIRED' });
        },
      };
      const loop = new ReviewerLoop({
        slotId: REVIEWER,
        client,
        waitTimeoutMs: 200,
        heartbeatIntervalMs: 10,
        sessionHeartbeatIntervalMs: 1_000,
        review: async ({ signal }) => {
          const started = Date.now();
          while (!signal.aborted && Date.now() - started < 1000) await sleep(5);
          aborted = signal.aborted;
          return { verdict: 'approve' };
        },
      });
      let caught: unknown = null;
      try {
        await loop.run({ maxReviews: 1 });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ReviewerLoopError);
      expect((caught as ReviewerLoopError).code).toBe('LEASE_LOST');
      expect(aborted).toBe(true);
      expect(env.c.getPr('RL-3').approved_head_sha).toBeNull();
      const review = env.c.db.query("SELECT * FROM reviews WHERE card_id = 'RL-3'").get() as any;
      expect(review.state).toBe('active');
      expect(env.c.cardView('RL-3').status).toBe('in_review');
    } finally {
      env.close();
    }
  });

  test('session heartbeat failure aborts the review and fails with SESSION_LOST', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      const tokens = seedSlots(env.c);
      seedManifest(env.c);
      await driveToInReview(env, 'RL-4', { worker: WORKER });
      const base = reviewerTestClient(appClient(env, tokens.reviewer));
      let sessionCalls = 0;
      let aborted = false;
      const client = {
        ...base,
        slotHeartbeat: () => {
          sessionCalls += 1;
          if (sessionCalls > 1) return Promise.reject(Object.assign(new Error('slot session rejected'), { code: 'UNAVAILABLE' }));
          return base.slotHeartbeat();
        },
      };
      const loop = new ReviewerLoop({
        slotId: REVIEWER,
        client,
        waitTimeoutMs: 200,
        heartbeatIntervalMs: 1_000,
        sessionHeartbeatIntervalMs: 10,
        review: async ({ signal }) => {
          const started = Date.now();
          while (!signal.aborted && Date.now() - started < 1000) await sleep(5);
          aborted = signal.aborted;
          return { verdict: 'approve' };
        },
      });
      let caught: unknown = null;
      try {
        await loop.run({ maxReviews: 1 });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ReviewerLoopError);
      expect((caught as ReviewerLoopError).code).toBe('SESSION_LOST');
      expect(aborted).toBe(true);
      expect(env.c.getPr('RL-4').approved_head_sha).toBeNull();
      expect((env.c.db.query("SELECT * FROM reviews WHERE card_id = 'RL-4'").get() as any).state).toBe('active');
    } finally {
      env.close();
    }
  });

  test('does not claim before the PR opens; dispatch wakes it and the packet has the open PR', async () => {
    const env = makeEnv({
      reviewReader: fakeReader({
        diffFiles: [
          { filename: 'src/cards/RL-OPEN/file.ts', status: 'modified', additions: 1, deletions: 0, changes: 1, patch: '+x' },
        ],
      }),
    });
    try {
      const tokens = seedSlots(env.c);
      seedManifest(env.c);
      const cb = cardBundle('RL-OPEN');
      const fx = getBundleFixture();
      env.c.addCard({ id: 'RL-OPEN', scope: cb.scope, title: 'RL-OPEN' });
      const claim = env.c.claimCard(WORKER, 'RL-OPEN');
      env.c.pushBundle(WORKER, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
      await env.c.dispatchOutbox();
      env.c.submitClaim(WORKER, claim.claim_id, { headSha: cb.headSha, title: 'RL-OPEN' });
      expect(env.c.getPr('RL-OPEN').state).toBe('opening');
      expectCoordinatorError(() => env.c.claimReview(REVIEWER), 'CARD_STATE');
      expectCoordinatorError(() => env.c.claimReview(REVIEWER, 'RL-OPEN'), 'CARD_STATE');
      const client = reviewerTestClient(appClient(env, tokens.reviewer));
      let sawOpen = false;
      const loop = new ReviewerLoop({
        slotId: REVIEWER,
        client,
        waitTimeoutMs: 500,
        heartbeatIntervalMs: 1_000,
        sessionHeartbeatIntervalMs: 1_000,
        review: async ({ packet }) => {
          sawOpen =
            packet.pull_request?.state === 'open' &&
            packet.pull_request?.pr_number != null &&
            packet.pr_diff.available === true;
          return { verdict: 'approve' };
        },
      });
      const running = loop.run({ maxReviews: 1 });
      await sleep(80);
      expect(client.counts.claims).toBe(0);
      expect((env.c.db.query("SELECT COUNT(*) AS n FROM reviews WHERE card_id = 'RL-OPEN'").get() as { n: number }).n).toBe(0);
      await env.c.dispatchOutbox();
      const summary = await running;
      expect(summary).toEqual({ reviews: 1, approved: 1, changes: 0 });
      expect(sawOpen).toBe(true);
      expect(client.counts.packets).toBe(1);
    } finally {
      env.close();
    }
  });

  test('wrong-role NOT_OWNER fails closed instead of parking forever', async () => {
    const env = makeEnv({ reviewReader: fakeReader() });
    try {
      const tokens = seedSlots(env.c);
      seedManifest(env.c);
      await driveToInReview(env, 'RL-ROLE', { worker: WORKER });
      const client = reviewerTestClient(appClient(env, tokens.worker));
      let reviewed = false;
      const loop = new ReviewerLoop({
        slotId: WORKER,
        client,
        waitTimeoutMs: 60,
        heartbeatIntervalMs: 1_000,
        sessionHeartbeatIntervalMs: 1_000,
        review: async () => {
          reviewed = true;
          return { verdict: 'approve' };
        },
      });
      let caught: any = null;
      try {
        await loop.run({ maxReviews: 1 });
      } catch (error) {
        caught = error;
      }
      expect(caught?.code).toBe('NOT_OWNER');
      expect(reviewed).toBe(false);
      expect(client.counts.packets).toBe(0);
      expect((env.c.db.query("SELECT COUNT(*) AS n FROM reviews WHERE card_id = 'RL-ROLE'").get() as { n: number }).n).toBe(0);
    } finally {
      env.close();
    }
  });

  test('reviewer loop starts at the status event tail and does not replay old events', async () => {
    const cursors: number[] = [];
    let claims = 0;
    const controller = new AbortController();
    const client = {
      slotHeartbeat: async () => ({}),
      waitEvents: async (cursor?: number) => {
        cursors.push(Number(cursor ?? 0));
        controller.abort();
        return {
          events: [{ seq: 1, target: `slot:${REVIEWER}`, type: 'review.available', payload: {}, created_at: 1 }],
          cursor: Number(cursor ?? 0),
        };
      },
      claimReview: async () => {
        claims += 1;
        throw Object.assign(new Error('none'), { code: 'NOT_FOUND' });
      },
      heartbeatReview: async () => ({}),
      getReviewPacket: async () => ({}),
      approveReview: async () => ({}),
      requestChangesReview: async () => ({}),
    };
    const loop = new ReviewerLoop({
      slotId: REVIEWER,
      client: client as any,
      initialCursor: 42,
      waitTimeoutMs: 50,
      review: async () => ({ verdict: 'approve' }),
    });
    const summary = await loop.run({ signal: controller.signal, maxReviews: 1 });
    expect(cursors).toEqual([42]);
    expect(claims).toBe(0);
    expect(summary).toEqual({ reviews: 0, approved: 0, changes: 0 });
  });

  test('verdict parser accepts approve and changes-with-note only', () => {
    expect(parseReviewerVerdict({ verdict: 'approve' })).toEqual({ verdict: 'approve' });
    expect(parseReviewerVerdict({ verdict: 'changes', note: '- fix' })).toEqual({ verdict: 'changes', note: '- fix' });
    for (const bad of [null, {}, { verdict: 'merge' }, { verdict: 'changes' }, { verdict: 'changes', note: '  ' }]) {
      expect(() => parseReviewerVerdict(bad)).toThrow(ReviewerLoopError);
    }
  });
});

describe('v5 reviewer CLI (C7)', () => {
  test(
    'wait, packet, and run work against a live coordinator; roster rejects a worker slot',
    async () => {
    const env = makeEnv({
      reviewReader: fakeReader({
        diffFiles: [
          {
            filename: 'src/cards/RV-CLI/file.ts',
            status: 'modified',
            additions: 1,
            deletions: 0,
            changes: 1,
            patch: `+const secret = "v5_${'A'.repeat(32)}";`,
          },
        ],
      }),
    });
    const host = startHardenedServer(env.c, { host: '127.0.0.1', port: 0 });
    const cfgDir = tempDir('v5-c7-cli-');
    try {
      const tokens = seedSlots(env.c);
      seedManifest(env.c);
      const configFile = path.join(cfgDir, 'client.json');
      writeFileSync(configFile, JSON.stringify({ protocol: '5.0', base_url: host.url, slot_token: tokens.reviewer }));
      await driveToInReview(env, 'RV-CLI', { worker: WORKER });
      const cb = cardBundle('RV-CLI');

      // wait: an unleased ready review returns review.available at once.
      const waitRes = await runCliAsync(
        ['reviewer', 'wait', '--config', configFile, '--cursor', String(latestSeq(env.c)), '--timeout-ms', '100'],
        30_000,
      );
      expect(waitRes.code).toBe(0);
      const waitOut = JSON.parse(waitRes.stdout);
      expect(waitOut.events.some((event: any) => event.type === 'review.available' && event.payload.card_id === 'RV-CLI')).toBe(true);

      // packet: claim as the reviewer, then read the packet through the CLI.
      const review = env.c.claimReview(REVIEWER, 'RV-CLI');
      const packetRes = await runCliAsync(
        ['reviewer', 'packet', '--config', configFile, '--review', String(review.review_id)],
        30_000,
      );
      expect(packetRes.code).toBe(0);
      const packetOut = JSON.parse(packetRes.stdout);
      expect(packetOut).toMatchObject({ ok: true });
      expect(packetOut.packet.binding.card_id).toBe('RV-CLI');
      expect(packetOut.packet.binding.head_sha).toBe(cb.headSha);
      env.c.requestChangesReview(REVIEWER, review.review_id, { note: 'reset for CLI run' });
      await env.c.dispatchOutbox();
      env.c.claimCard(WORKER, 'RV-CLI');
      const fx = getBundleFixture();
      const second = env.c.cardView('RV-CLI').active_claim;
      env.c.pushBundle(WORKER, second.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
      await env.c.dispatchOutbox();
      env.c.submitClaim(WORKER, second.claim_id, { headSha: cb.headSha, title: 'RV-CLI' });
      await env.c.dispatchOutbox();

      // run: review command gets packet/env paths and writes an approve verdict file.
      const reviewScript = path.join(cfgDir, 'review.ts');
      writeFileSync(
        reviewScript,
        [
          "import { readFileSync, writeFileSync } from 'node:fs';",
          "const packet = JSON.parse(readFileSync(String(process.env.V5_PACKET_FILE), 'utf8'));",
          "if (!packet.untrusted || packet.binding.card_id !== 'RV-CLI' || packet.scope_check.ok !== true) process.exit(3);",
          "if (process.env.V5_REVIEW_ID !== String(packet.review.review_id)) process.exit(4);",
          "if (!process.env.V5_VERDICT_FILE || !process.env.V5_SLOT || !process.env.V5_HEAD_SHA) process.exit(5);",
          "await new Promise((resolve) => setTimeout(resolve, 180));",
          "writeFileSync(String(process.env.V5_VERDICT_FILE), JSON.stringify({ verdict: 'approve' }));",
          "console.log('review script ran');",
        ].join('\n'),
      );
      const rosterFile = path.join(cfgDir, 'roster.json');
      writeFileSync(
        rosterFile,
        JSON.stringify({
          pcs: [{ id: 'pc1', account: 'a', host: '127.0.0.1', coordinator: true, workers: ['agent-a1'], reviewers: ['taskmaster-a1'], max_open: 5 }],
        }),
      );
      const bunPath = process.execPath.replace(/\\/g, '/');
      const scriptPath = reviewScript.replace(/\\/g, '/');
      const runResult = await runCliAsync(
        [
          'reviewer',
          'run',
          '--config',
          configFile,
          '--repo',
          cfgDir,
          '--pc',
          'pc1',
          '--slot',
          'taskmaster-a1',
          '--roster',
          rosterFile,
          '--review-cmd',
          `"${bunPath}" "${scriptPath}"`,
          '--heartbeat-ms',
          '50',
          '--session-heartbeat-ms',
          '50',
          '--max-reviews',
          '1',
        ],
        60_000,
      );
      expect(runResult.code).toBe(0);
      expect(JSON.parse(runResult.stdout)).toEqual({
        ok: true,
        slot_id: 'taskmaster-a1',
        reviews: 1,
        approved: 1,
        changes: 0,
      });
      expect(runResult.stderr).toContain('review script ran');
      const pr = env.c.getPr('RV-CLI');
      expect(pr.approved_head_sha).toBe(cb.headSha);
      expect(pr.approved_by).toBe(REVIEWER);
      // The async review command keeps running while lease/session heartbeats fire.
      const reviewHeartbeats = env.c.db
        .query("SELECT COUNT(*) AS n FROM api_usage WHERE method = 'POST' AND path GLOB '/v5/reviews/*/heartbeat'")
        .get() as { n: number };
      expect(Number(reviewHeartbeats.n)).toBeGreaterThanOrEqual(2);
      const sessionHeartbeats = env.c.db
        .query("SELECT COUNT(*) AS n FROM api_usage WHERE method = 'POST' AND path = '/v5/slots/heartbeat'")
        .get() as { n: number };
      expect(Number(sessionHeartbeats.n)).toBeGreaterThanOrEqual(2);

      // Roster validation: a worker slot cannot run as a reviewer.
      const badRoster = await runCliAsync(
        [
          'reviewer',
          'run',
          '--config',
          configFile,
          '--pc',
          'pc1',
          '--slot',
          'agent-a1',
          '--roster',
          rosterFile,
          '--review-cmd',
          'echo hi',
        ],
        30_000,
      );
      expect(badRoster.code).toBe(1);
      expect(badRoster.stderr).toContain('not a reviewer');
    } finally {
      host.stop();
      env.close();
    }
  },
    60_000,
  );

  test(
    'claim, heartbeat, request-changes and approve commands work against a live coordinator; wait refreshes the slot heartbeat',
    async () => {
      const env = makeEnv({ reviewReader: fakeReader() });
      const host = startHardenedServer(env.c, { host: '127.0.0.1', port: 0 });
      const cfgDir = tempDir('v5-c7-cli-verdict-');
      try {
        const tokens = seedSlots(env.c);
        seedManifest(env.c);
        const configFile = path.join(cfgDir, 'client.json');
        writeFileSync(configFile, JSON.stringify({ protocol: '5.0', base_url: host.url, slot_token: tokens.reviewer }));
        const heartbeatCount = (): number =>
          Number(
            (
              env.c.db
                .query("SELECT COUNT(*) AS n FROM api_usage WHERE method = 'POST' AND path = '/v5/slots/heartbeat'")
                .get() as { n: number }
            ).n,
          );

        // wait: refreshes the slot session heartbeat before it parks.
        const beforeWait = heartbeatCount();
        const waitRes = await runCliAsync(
          ['reviewer', 'wait', '--config', configFile, '--cursor', String(latestSeq(env.c)), '--timeout-ms', '50'],
          30_000,
        );
        expect(waitRes.code).toBe(0);
        expect(heartbeatCount()).toBeGreaterThan(beforeWait);

        // claim by card id, heartbeat the lease (and the slot session), then request changes with one gap list.
        await driveToInReview(env, 'RV-CLI-A', { worker: WORKER });
        const beforeClaim = heartbeatCount();
        const claimRes = await runCliAsync(['reviewer', 'claim', '--config', configFile, '--card', 'RV-CLI-A'], 30_000);
        expect(claimRes.code).toBe(0);
        expect(heartbeatCount()).toBeGreaterThan(beforeClaim);
        const claimed = JSON.parse(claimRes.stdout);
        expect(claimed.review.card_id).toBe('RV-CLI-A');
        const reviewA = Number(claimed.review.review_id);

        const beforeLeaseHeartbeat = heartbeatCount();
        const hbRes = await runCliAsync(['reviewer', 'heartbeat', '--config', configFile, '--review', String(reviewA)], 30_000);
        expect(hbRes.code).toBe(0);
        expect(JSON.parse(hbRes.stdout)).toMatchObject({ ok: true });
        expect(heartbeatCount()).toBeGreaterThan(beforeLeaseHeartbeat);

        const noNote = await runCliAsync(
          ['reviewer', 'request-changes', '--config', configFile, '--review', String(reviewA)],
          30_000,
        );
        expect(noNote.code).toBe(1);
        expect(noNote.stderr).toContain('consolidated gap list');

        const noteFile = path.join(cfgDir, 'gaps.md');
        writeFileSync(noteFile, '- gap one\n- gap two\n');
        const changesRes = await runCliAsync(
          ['reviewer', 'request-changes', '--config', configFile, '--review', String(reviewA), '--note-file', noteFile],
          30_000,
        );
        expect(changesRes.code).toBe(0);
        const changed = JSON.parse(changesRes.stdout);
        expect(changed.review).toMatchObject({ card_id: 'RV-CLI-A', status: 'changes', review_round: 1 });
        expect(env.c.cardView('RV-CLI-A').status).toBe('changes');
        expect((env.c.db.query('SELECT note FROM reviews WHERE id = ?').get(reviewA) as { note: string }).note).toContain('gap one');

        // approve: binds the packet tuple (head, scope digest, manifest digest) for a second review.
        await driveToInReview(env, 'RV-CLI-B', { worker: WORKER });
        const claimB = await runCliAsync(['reviewer', 'claim', '--config', configFile, '--card', 'RV-CLI-B'], 30_000);
        expect(claimB.code).toBe(0);
        const reviewB = Number(JSON.parse(claimB.stdout).review.review_id);
        const approveRes = await runCliAsync(['reviewer', 'approve', '--config', configFile, '--review', String(reviewB)], 30_000);
        expect(approveRes.code).toBe(0);
        expect(JSON.parse(approveRes.stdout)).toMatchObject({ ok: true });
        const pr = env.c.getPr('RV-CLI-B');
        expect(pr.approved_head_sha).toBe(cardBundle('RV-CLI-B').headSha);
        expect(pr.approved_by).toBe(REVIEWER);
      } finally {
        host.stop();
        env.close();
      }
    },
    60_000,
  );
});

function runCliAsync(args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['packages/coordinator/cli.ts', ...args], { cwd: ROOT, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`reviewer CLI timeout after ${timeoutMs} ms: ${stderr}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
