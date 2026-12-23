import { describe, expect, test } from 'bun:test';
import { QueuePoller } from '../../packages/coordinator/poller';
import { QUEUE_POLL_QUERY, classifyEjection, parseQueuePollResult, type QueueObservation } from '../../packages/coordinator/queue';
import type { GraphQLFn, GraphQLResult } from '../../packages/coordinator/github-api';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { approveCard, cardBundle, driveToInReview, driveToQueued, makeEnv, seedManifest, seedSlots } from './helpers';

const ROOT = path.resolve(import.meta.dir, '..', '..');

function node(overrides: Record<string, any> = {}) {
  return {
    id: 'PR_100',
    number: 100,
    state: 'OPEN',
    merged: false,
    headRefOid: 'a'.repeat(40),
    mergeCommit: null,
    isInMergeQueue: true,
    mergeQueueEntry: { id: 'MQE_1', state: 'QUEUED', headCommit: { oid: 'e'.repeat(40) } },
    timelineItems: { nodes: [] },
    ...overrides,
  };
}

describe('v5 batched GraphQL queue poller and breaker wiring (C5 part 5)', () => {
  test('classifyEjection separates code, infra, transient and other reasons', () => {
    expect(classifyEjection('failed_checks')).toBe('code');
    expect(classifyEjection('FAILED_CHECKS')).toBe('code');
    expect(classifyEjection('checks_timed_out')).toBe('infra');
    expect(classifyEjection('timed_out')).toBe('infra');
    expect(classifyEjection('manual')).toBe('other');
    expect(classifyEjection('base_conflict')).toBe('other');
    expect(classifyEjection(null)).toBe('transient');
    expect(classifyEjection('')).toBe('transient');
    expect(classifyEjection('unknown')).toBe('transient');
    expect(classifyEjection('UNKNOWN')).toBe('transient');
  });

  test('parseQueuePollResult reads batched nodes, merged proof, queue entry and the latest removal event', () => {
    const result: GraphQLResult = {
      data: {
        nodes: [
          node({ id: 'PR_1', headRefOid: 'ABC', mergeQueueEntry: { id: 'MQE_9', state: 'AWAITING_CHECKS', headCommit: { oid: 'x' } } }),
          node({
            id: 'PR_2',
            isInMergeQueue: false,
            merged: false,
            timelineItems: {
              nodes: [
                { reason: 'checks_timed_out', beforeCommit: { oid: 'old' } },
                { reason: 'failed_checks', beforeCommit: { oid: 'DEF' } },
              ],
            },
          }),
          node({ id: 'PR_3', merged: true, isInMergeQueue: false, mergeCommit: { oid: 'MERGE3' } }),
          null,
        ],
      },
    };
    const observations = parseQueuePollResult(result);
    expect(observations.length).toBe(3);
    expect(observations[0]).toMatchObject({
      pr_node_id: 'PR_1',
      head_sha: 'abc',
      in_queue: true,
      merged: false,
      queue_entry_id: 'MQE_9',
      queue_entry_state: 'AWAITING_CHECKS',
      queue_entry_head_sha: 'x',
    });
    expect(observations[1]).toMatchObject({ pr_node_id: 'PR_2', in_queue: false, removal_reason: 'failed_checks', removed_before_commit: 'def' });
    expect(observations[2]).toMatchObject({ pr_node_id: 'PR_3', merged: true, merge_commit_sha: 'merge3' });
    expect(QUEUE_POLL_QUERY).toContain('nodes(ids: $ids)');
    expect(QUEUE_POLL_QUERY).toContain('RemovedFromMergeQueueEvent');
  });

  test('one global batched query covers all queued/landing PRs and applies read-back once', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToQueued(env, 'P-1');
    await driveToQueued(env, 'P-2');
    const pr1 = env.c.getPr('P-1');
    const pr2 = env.c.getPr('P-2');
    const cb1 = cardBundle('P-1');
    const cb2 = cardBundle('P-2');
    const calls: Array<{ query: string; variables: Record<string, unknown> }> = [];
    const graphql: GraphQLFn = async (request) => {
      calls.push(request);
      return {
        data: {
          nodes: [
            node({ id: pr1.pr_node_id, headRefOid: cb1.headSha, isInMergeQueue: false, merged: true, mergeCommit: { oid: pr1.expected_merge_sha } }),
            node({ id: pr2.pr_node_id, headRefOid: cb2.headSha, isInMergeQueue: false, merged: false, timelineItems: { nodes: [{ reason: 'failed_checks', beforeCommit: { oid: pr2.expected_merge_sha } }] } }),
          ],
        },
      };
    };
    const logs: string[] = [];
    const poller = new QueuePoller({ coordinator: env.c, graphql, now: env.clock.now, onLog: (line) => logs.push(line) });
    const report = await poller.pollOnce();
    expect(calls.length).toBe(1);
    expect(calls[0]!.query).toBe(QUEUE_POLL_QUERY);
    expect((calls[0]!.variables.ids as string[]).sort()).toEqual([pr1.pr_node_id, pr2.pr_node_id].sort());
    expect(report).toMatchObject({ polled: true, nodes: 2, applied: 2, merged: 1, retried: 1, changes: 0, pace: 'normal', next_interval_ms: 10_000, error: null });
    expect(env.c.cardView('P-1').status).toBe('landing');
    expect(env.c.getPr('P-1').state).toBe('merged');
    expect(env.c.getPr('P-2').code_retries).toBe(1);
    expect(env.c.cardView('P-2').status).toBe('queued');
    expect(logs.some((line) => line.includes('queue poll: nodes=2'))).toBe(true);
    env.close();
  });

  test('poller cadence: idle makes no call, active review waits 30s, queue work polls every 10s', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    let calls = 0;
    const graphql: GraphQLFn = async () => {
      calls += 1;
      return { data: { nodes: [] } };
    };
    const poller = new QueuePoller({ coordinator: env.c, graphql, now: env.clock.now });
    const idle = await poller.pollOnce();
    expect(calls).toBe(0);
    expect(idle).toMatchObject({ polled: false, next_interval_ms: 60_000 });
    await driveToInReview(env, 'P-REV');
    const active = await poller.pollOnce();
    expect(calls).toBe(0);
    expect(active).toMatchObject({ polled: false, next_interval_ms: 30_000 });
    approveCard(env, 'P-REV');
    const cb = cardBundle('P-REV');
    env.c.requestEnqueue('P-REV', { ciGateGreen: true, ciHeadSha: cb.headSha });
    env.fake.queue.set(env.c.getPr('P-REV').pr_node_id, {
      entry_id: 'MQE_TEST',
      head_sha: cb.headSha,
      expected_merge_sha: 'merge-rev',
    });
    await env.c.dispatchOutbox();
    const queued = await poller.pollOnce();
    expect(calls).toBe(1);
    expect(queued).toMatchObject({ polled: true, nodes: 1, next_interval_ms: 10_000 });
    env.close();
  });

  test('self-cap pacing: 60% slows polls to 20s, 80% pauses new enqueues with one alert, 100% stops polling', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToQueued(env, 'P-CAP');
    await driveToInReview(env, 'P-NEXT');
    approveCard(env, 'P-NEXT');
    const nextBundle = cardBundle('P-NEXT');
    let calls = 0;
    const graphql: GraphQLFn = async () => {
      calls += 1;
      return { data: { nodes: [] } };
    };
    const alerts: string[] = [];
    const poller = new QueuePoller({
      coordinator: env.c,
      graphql,
      now: env.clock.now,
      selfCapPoints: 10,
      onAlert: (alert) => alerts.push(alert.type),
    });
    const paces: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      env.clock.advance(1_000);
      const report = await poller.pollOnce();
      paces.push(report.pace);
      if (report.pace === 'slow') expect(report.next_interval_ms).toBe(20_000);
    }
    // Polls 1..5 normal (points 0..4 before query), poll 6 hits 6/10 = 60% -> slow,
    // poll 8 hits 8/10 = 80% -> paused, polls 9..10 stay paused with 10 points and stop querying.
    expect(paces.slice(0, 5)).toEqual(['normal', 'normal', 'normal', 'normal', 'normal']);
    expect(paces[5]).toBe('slow');
    expect(paces[7]).toBe('paused');
    expect(calls).toBe(10);
    expect(alerts).toEqual(['rate_limit_paused']);
    expect(env.c.getMetaValue('rate_limit_state')).toBe('paused');
    expect(env.c.getMetaValue('mutations_paused')).toBe('1');
    expect(env.c.countEvents('rate_limit.paused')).toBe(1);
    const err = (() => {
      try {
        env.c.requestEnqueue('P-NEXT', { ciGateGreen: true, ciHeadSha: nextBundle.headSha });
        return null;
      } catch (error: any) {
        return error;
      }
    })();
    expect(err?.code).toBe('RATE_PAUSED');

    // At the self-cap (10/10) the next poll skips GitHub entirely.
    env.clock.advance(1_000);
    const capped = await poller.pollOnce();
    expect(capped.polled).toBe(false);
    expect(calls).toBe(10);
    expect(capped.pace).toBe('paused');
    // Point timestamps persist in meta, so a restarted poller keeps the same count.
    const restarted = new QueuePoller({ coordinator: env.c, graphql, now: env.clock.now, selfCapPoints: 10 });
    expect(restarted.state().points_last_hour).toBe(10);
    const restartedPoll = await restarted.pollOnce();
    expect(restartedPoll.polled).toBe(false);
    expect(calls).toBe(10);

    // After an hour the window clears: normal state, notifications resume.
    env.clock.advance(3_600_000);
    const resumed = await poller.pollOnce();
    expect(resumed.pace).toBe('normal');
    expect(resumed.polled).toBe(true);
    expect(env.c.getMetaValue('rate_limit_state')).toBe('normal');
    expect(env.c.getMetaValue('mutations_paused')).toBe('0');
    expect(env.c.countEvents('rate_limit.resumed')).toBe(1);
    expect(env.c.requestEnqueue('P-NEXT', { ciGateGreen: true, ciHeadSha: nextBundle.headSha }).status).toBe('queued');
    env.close();
  });

  test('poll tick also auto-clears the breaker; GraphQL errors are reported without stopping the loop', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToQueued(env, 'P-ERR');
    const pr = env.c.getPr('P-ERR');
    const cb = cardBundle('P-ERR');
    const obs = (reason: string): QueueObservation => ({
      pr_node_id: pr.pr_node_id,
      head_sha: cb.headSha,
      in_queue: false,
      merged: false,
      merge_commit_sha: null,
      removal_reason: reason,
      removed_before_commit: pr.expected_merge_sha,
      queue_entry_id: null,
      queue_entry_state: null,
    });
    for (const id of ['E-1', 'E-2', 'E-3']) {
      if (id !== 'P-ERR') await driveToQueued(env, id);
      env.c.applyQueueObservations([
        { ...obs('failed_checks'), pr_node_id: env.c.getPr(id).pr_node_id, head_sha: cardBundle(id).headSha, removed_before_commit: env.c.getPr(id).expected_merge_sha },
      ]);
    }
    expect(env.c.getMetaValue('breaker_state')).toBe('open');
    env.clock.advance(10 * 60 * 1000 + 1);
    const errors: string[] = [];
    const graphql: GraphQLFn = async () => ({ errors: [{ message: 'API rate limit exceeded' }] });
    const poller = new QueuePoller({ coordinator: env.c, graphql, now: env.clock.now, onLog: (line) => errors.push(line) });
    const report = await poller.pollOnce();
    expect(report.error).toContain('rate limit');
    expect(errors.some((line) => line.includes('queue poll error'))).toBe(true);
    expect(env.c.getMetaValue('breaker_state')).toBe('closed');
    expect(env.c.countEvents('breaker.closed')).toBe(1);
    env.close();
  });

  test('while mutations are paused the outbox does not dispatch enqueue_pr rows (dequeue and accept still run)', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToInReview(env, 'P-SKIP');
    approveCard(env, 'P-SKIP');
    const cb = cardBundle('P-SKIP');
    env.c.requestEnqueue('P-SKIP', { ciGateGreen: true, ciHeadSha: cb.headSha });
    env.c.setRateLimitState('paused');
    const blocked = await env.c.dispatchOutbox();
    expect(blocked.processed).toBe(0);
    expect(env.c.listOutbox().filter((row) => row.action === 'enqueue_pr' && row.state === 'pending').length).toBe(1);
    expect(env.c.cardView('P-SKIP').status).toBe('queued');
    expect(env.fake.totalCalls('enqueue_pr')).toBe(0);
    env.c.setRateLimitState('normal');
    const resumed = await env.c.dispatchOutbox();
    expect(resumed.done).toBe(1);
    expect(env.c.getPr('P-SKIP').queue_entry_state).toBe('queued');
    expect(env.fake.totalCalls('enqueue_pr')).toBe(1);
    env.close();
  });

  test('start/stop runs the loop on timers and state() exposes counters', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    await driveToQueued(env, 'P-LOOP');
    let calls = 0;
    const graphql: GraphQLFn = async () => {
      calls += 1;
      return { data: { nodes: [] } };
    };
    const poller = new QueuePoller({ coordinator: env.c, graphql, now: env.clock.now, baseIntervalMs: 15, idleIntervalMs: 15, slowIntervalMs: 15 });
    poller.start();
    await new Promise((resolve) => setTimeout(resolve, 120));
    poller.stop();
    const state = poller.state();
    expect(state.running).toBe(false);
    expect(state.polls).toBeGreaterThanOrEqual(2);
    expect(calls).toBe(state.polls);
    expect(state.last_poll_at).toBe(env.clock.at());
    expect(state.self_cap).toBe(3_000);
    const settled = state.polls;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(poller.state().polls).toBe(settled);
    env.close();
  });

  test('CLI serve help lists the poller flag and breaker clear closes an open breaker', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    for (const id of ['CLI-B1', 'CLI-B2', 'CLI-B3']) await driveToQueued(env, id);
    for (const id of ['CLI-B1', 'CLI-B2', 'CLI-B3']) {
      const pr = env.c.getPr(id);
      const cb = cardBundle(id);
      env.c.applyQueueObservations([
        {
          pr_node_id: pr.pr_node_id,
          head_sha: cb.headSha,
          in_queue: false,
          merged: false,
          merge_commit_sha: null,
          removal_reason: 'failed_checks',
          removed_before_commit: pr.expected_merge_sha,
          queue_entry_id: null,
          queue_entry_state: null,
        },
      ]);
    }
    expect(env.c.getMetaValue('breaker_state')).toBe('open');
    env.c.close();
    const cleared = spawnSync(process.execPath, ['packages/coordinator/cli.ts', 'breaker', 'clear', '--db', env.dbPath, '--by', 'taskmaster-a1'], {
      cwd: ROOT,
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: 30_000,
    });
    expect(cleared.status).toBe(0);
    const parsed = JSON.parse(cleared.stdout);
    expect(parsed).toMatchObject({ ok: true, breaker_state: 'closed', cleared: true });
    const env2 = makeEnv({ dbPath: env.dbPath, instanceId: 'after-clear' });
    expect(env2.c.getMetaValue('breaker_state')).toBe('closed');
    env2.close();
    const help = spawnSync(process.execPath, ['packages/coordinator/cli.ts', 'help'], { cwd: ROOT, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
    const usageText = `${help.stdout}${help.stderr}`;
    expect(usageText).toContain('--poll-interval-ms');
    expect(usageText).toContain('breaker clear');
  });
});
