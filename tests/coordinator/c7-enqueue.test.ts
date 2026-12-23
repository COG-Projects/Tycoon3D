import { describe, expect, test } from 'bun:test';
import { createGitHubCheckGateReader, EnqueueDriver } from '../../packages/coordinator/enqueue-driver';
import { createGitHubHandlers, type GitHubHttpRequest, type GraphQLFn } from '../../packages/coordinator/github-api';
import { evaluateV5Scope } from '../../packages/coordinator/ci-scope';
import { parseCardDefinition } from '../../packages/coordinator/cards';
import { renderCardContent } from '../../packages/coordinator/pool';
import { ACTIONS_INTEGRATION_ID, V5_CHECK_NAME } from '../../packages/coordinator/settings';
import { TOOLING_PATHS } from '../../packages/board/policy';
import {
  REVIEWER,
  WORKER,
  approveCard,
  cardBundle,
  driveToInReview,
  expectCoordinatorError,
  makeEnv,
  seedManifest,
  seedSlots,
} from './helpers';

describe('v5 automatic enqueue driver (C7)', () => {
  test('approved card PRs wait for a green CI gate on the approved head, then enqueue once', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('EN-001');
    await driveToInReview(env, 'EN-001', { worker: WORKER });
    expect(env.c.approvedAwaitingEnqueue()).toEqual([]);
    approveCard(env, 'EN-001', REVIEWER);

    const waiting = env.c.approvedAwaitingEnqueue();
    expect(waiting.length).toBe(1);
    expect(waiting[0]).toMatchObject({ card_id: 'EN-001', head_sha: cb.headSha, epoch: 1 });
    // Manual enqueue still needs the green CI gate flag.
    expectCoordinatorError(() => env.c.requestEnqueue('EN-001', { ciGateGreen: false, ciHeadSha: cb.headSha }), 'PR_STATE');

    let gate = { available: true, green: false, head_sha: cb.headSha };
    const driver = new EnqueueDriver({ coordinator: env.c, checkGate: { readCheckGate: async () => gate } });
    const pending = await driver.runOnce();
    expect(pending).toMatchObject({ checked: 1, enqueued: 0, pending: 1, skipped: 0, errors: 0 });
    expect(env.c.cardView('EN-001').status).toBe('in_review');

    // Unavailable check gate skips without enqueue.
    gate = { available: false, green: false, head_sha: cb.headSha, error: 'HTTP 503' };
    expect(await driver.runOnce()).toMatchObject({ checked: 1, enqueued: 0, pending: 0, skipped: 1 });

    // Green on a different head is not accepted.
    gate = { available: true, green: true, head_sha: 'f'.repeat(40) };
    expect(await driver.runOnce()).toMatchObject({ checked: 1, enqueued: 0, pending: 1 });
    expect(env.c.cardView('EN-001').status).toBe('in_review');

    gate = { available: true, green: true, head_sha: cb.headSha };
    const enqueued = await driver.runOnce();
    expect(enqueued).toMatchObject({ checked: 1, enqueued: 1, errors: 0 });
    expect(env.c.cardView('EN-001').status).toBe('queued');
    expect(env.c.approvedAwaitingEnqueue()).toEqual([]);
    expect(await driver.runOnce()).toMatchObject({ checked: 0, enqueued: 0 });

    await env.c.dispatchOutbox();
    const pr = env.c.getPr('EN-001');
    expect(pr.state).toBe('queued');
    expect(pr.queue_entry_id).toBeTruthy();
    expect(env.c.listOutbox().some((row: any) => row.action === 'enqueue_pr' && row.state === 'done')).toBe(true);
    env.close();
  });

  test('driver skips paused or drifted manifests and treats a throwing reader as unavailable', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const cb = cardBundle('EN-002');
    await driveToInReview(env, 'EN-002', { worker: WORKER });
    approveCard(env, 'EN-002', REVIEWER);
    env.c.reportManifestDrift('deadbeef');
    expect(env.c.approvedAwaitingEnqueue()).toEqual([]);

    const driver = new EnqueueDriver({
      coordinator: env.c,
      checkGate: { readCheckGate: async () => ({ available: true, green: true, head_sha: cb.headSha }) },
    });
    expect(await driver.runOnce()).toEqual({ checked: 0, enqueued: 0, pending: 0, skipped: 0, errors: 0 });

    env.c.reportManifestDrift(env.c.getMetaValue('gate_manifest_digest'));
    const throwing = new EnqueueDriver({
      coordinator: env.c,
      checkGate: {
        readCheckGate: async () => {
          throw new Error('network down');
        },
      },
    });
    const skipped = await throwing.runOnce();
    expect(skipped).toMatchObject({ checked: 1, enqueued: 0, skipped: 1, errors: 0 });
    expect(env.c.cardView('EN-002').status).toBe('in_review');

    // A race: another actor enqueues first; the driver sees no remaining candidate.
    env.c.requestEnqueue('EN-002', { ciGateGreen: true, ciHeadSha: cb.headSha });
    expect(await driver.runOnce()).toMatchObject({ checked: 0, enqueued: 0 });
    env.close();
  });

  test('driver start runs a pass at once and stop ends it', async () => {
    const env = makeEnv();
    seedSlots(env.c);
    seedManifest(env.c);
    const driver = new EnqueueDriver({
      coordinator: env.c,
      checkGate: { readCheckGate: async () => ({ available: true, green: false, head_sha: null }) },
      intervalMs: 1_000,
    });
    driver.start();
    await new Promise((resolve) => setTimeout(resolve, 30));
    driver.stop();
    const state = driver.state();
    expect(state.running).toBe(false);
    expect(state.passes).toBeGreaterThanOrEqual(1);
    expect(state.last_report).toMatchObject({ checked: 0, enqueued: 0 });
    env.close();
  });

  test('GitHub check gate reader requires CI gate success from the Actions app on the exact commit', async () => {
    const sha = 'a'.repeat(40);
    const requests: string[] = [];
    const make = (check_runs: any[], status = 200) =>
      createGitHubCheckGateReader({
        repo: 'COG-Projects/Tycoon3D',
        http: async (request) => {
          requests.push(request.url);
          return { status, json: async () => ({ check_runs }) };
        },
      });
    const success = {
      name: V5_CHECK_NAME,
      head_sha: sha,
      status: 'completed',
      conclusion: 'success',
      app: { id: ACTIONS_INTEGRATION_ID },
    };
    const ok = await make([success]).readCheckGate(sha.toUpperCase());
    expect(ok).toEqual({ available: true, green: true, head_sha: sha });
    expect(requests[0]).toBe(`https://api.github.com/repos/COG-Projects/Tycoon3D/commits/${sha}/check-runs?per_page=100`);

    expect((await make([{ ...success, app: { id: 1 } }]).readCheckGate(sha)).green).toBe(false);
    expect((await make([{ ...success, head_sha: 'b'.repeat(40) }]).readCheckGate(sha)).green).toBe(false);
    expect((await make([{ ...success, name: 'PR check' }]).readCheckGate(sha)).green).toBe(false);
    expect(await make([{ ...success, status: 'in_progress', conclusion: null }]).readCheckGate(sha)).toMatchObject({
      available: true,
      green: false,
    });
    expect((await make([{ ...success, conclusion: 'failure' }]).readCheckGate(sha)).green).toBe(false);
    // A newer green CI gate run supersedes an older failure on the same head SHA.
    const retried = await make([
      { ...success, id: 3, started_at: '2026-12-22T06:14:53Z', completed_at: '2026-12-22T06:14:55Z' },
      { ...success, id: 2, conclusion: 'failure', started_at: '2026-12-22T06:00:13Z', completed_at: '2026-12-22T06:00:17Z' },
    ]).readCheckGate(sha);
    expect(retried).toEqual({ available: true, green: true, head_sha: sha });
    const regressed = await make([
      { ...success, id: 2, started_at: '2026-12-22T06:00:13Z', completed_at: '2026-12-22T06:00:17Z' },
      { ...success, id: 3, conclusion: 'failure', started_at: '2026-12-22T06:14:53Z', completed_at: '2026-12-22T06:14:55Z' },
    ]).readCheckGate(sha);
    expect(regressed.green).toBe(false);
    expect(await make([], 500).readCheckGate(sha)).toMatchObject({ available: false, green: false });
    expect(await make([success]).readCheckGate('not-a-sha')).toMatchObject({ available: false, green: false });
  });
});

describe('v5 GitHub PR body markers and sync_pr handler with files (C7)', () => {
  function syncHarness() {
    const repo = 'COG-Projects/Tycoon3D';
    const baseSha = '1'.repeat(40);
    const treeBase = '0'.repeat(40);
    const marker = 'v5-sync-run:9';
    const commitShaFor = (n: number) => n.toString(16).padStart(40, '0');
    const state = {
      branch: null as string | null,
      pulls: [] as any[],
      gate: { mode: 'pending' as 'pending' | 'green' | 'failed' },
      merged: false,
      inQueue: false,
      blobs: 0,
      trees: [] as any[],
      commits: [] as any[],
      patches: [] as any[],
      prCreates: 0,
      prCloses: [] as Array<{ number: number; body: any }>,
      closeFailures: {} as Record<number, number>,
      nextPr: 77,
      enqueues: 0,
      lastTree: null as any,
    };
    const requests: string[] = [];
    const json = (status: number, data: unknown) => ({ status, json: async () => data });
    const http = async (request: GitHubHttpRequest) => {
      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method ?? 'GET';
      requests.push(`${method} ${path}${url.search}`);
      const body = request.body ? JSON.parse(request.body) : null;
      if (method === 'GET' && path === `/repos/${repo}/git/ref/heads/main`) return json(200, { object: { sha: baseSha } });
      if (method === 'GET' && path === `/repos/${repo}/git/commits/${baseSha}`) return json(200, { tree: { sha: treeBase } });
      if (method === 'GET' && path === `/repos/${repo}/git/ref/heads/board/cards-sync`) {
        return state.branch ? json(200, { object: { sha: state.branch } }) : json(404, { message: 'Not Found' });
      }
      if (method === 'POST' && path === `/repos/${repo}/git/refs`) {
        state.branch = body.sha;
        return json(201, { ref: body.ref, object: { sha: body.sha } });
      }
      if (method === 'PATCH' && path === `/repos/${repo}/git/refs/heads/board/cards-sync`) {
        state.patches.push(body);
        state.branch = body.sha;
        return json(200, { object: { sha: body.sha } });
      }
      if (method === 'POST' && path === `/repos/${repo}/git/blobs`) {
        state.blobs += 1;
        return json(201, { sha: `blob-${state.blobs}` });
      }
      if (method === 'POST' && path === `/repos/${repo}/git/trees`) {
        state.trees.push(body);
        state.lastTree = body;
        return json(201, { sha: '2'.repeat(40) });
      }
      if (method === 'POST' && path === `/repos/${repo}/git/commits`) {
        state.commits.push(body);
        return json(201, { sha: commitShaFor(state.commits.length) });
      }
      if (method === 'GET' && path === `/repos/${repo}/pulls`) {
        const head = url.searchParams.get('head') ?? '';
        const wanted = `${repo.split('/')[0]}:board/cards-sync`;
        const onlyOpen = url.searchParams.get('state') === 'open';
        const list = head === wanted ? state.pulls.filter((pr) => (onlyOpen ? pr.state === 'open' : true)) : [];
        return json(200, list);
      }
      if (method === 'POST' && path === `/repos/${repo}/pulls`) {
        state.prCreates += 1;
        const number = state.nextPr++;
        const pr = {
          number,
          node_id: `PR_${number}`,
          html_url: `https://github.com/COG-Projects/Tycoon3D/pull/${number}`,
          state: 'open',
          merged_at: null as string | null,
          body: body.body,
          head: { ref: body.head, sha: state.branch },
        };
        state.pulls.push(pr);
        return json(201, pr);
      }
      const pullMatch = /^\/repos\/COG-Projects\/Tycoon3D\/pulls\/(\d+)$/.exec(path);
      if (method === 'PATCH' && pullMatch) {
        const number = Number(pullMatch[1]);
        state.prCloses.push({ number, body });
        const failStatus = state.closeFailures[number];
        if (failStatus) return json(failStatus, { message: 'close failed' });
        const target = state.pulls.find((pr) => pr.number === number);
        if (!target) return json(404, { message: 'Not Found' });
        target.state = 'closed';
        return json(200, { ...target, state: 'closed' });
      }
      if (method === 'GET' && pullMatch) {
        return json(200, {
          number: Number(pullMatch[1]),
          merged: state.merged,
          merge_commit_sha: state.merged ? 'h'.repeat(40) : null,
          head: { sha: state.branch },
        });
      }
      const checkMatch = /^\/repos\/COG-Projects\/Tycoon3D\/commits\/([0-9a-f]{40})\/check-runs$/.exec(path);
      if (method === 'GET' && checkMatch) {
        return json(200, {
          check_runs: [
            {
              name: V5_CHECK_NAME,
              head_sha: checkMatch[1],
              status: state.gate.mode === 'pending' ? 'in_progress' : 'completed',
              conclusion: state.gate.mode === 'green' ? 'success' : state.gate.mode === 'failed' ? 'failure' : null,
              app: { id: ACTIONS_INTEGRATION_ID },
            },
          ],
        });
      }
      throw new Error(`unexpected request ${method} ${path}`);
    };
    const graphql: GraphQLFn = async ({ query }) => {
      if (query.includes('enqueuePullRequest')) {
        state.enqueues += 1;
        state.inQueue = true;
        return {
          data: {
            enqueuePullRequest: { mergeQueueEntry: { id: `MQ_${state.enqueues}`, state: 'QUEUED', headCommit: { oid: 'g'.repeat(40) } } },
          },
        };
      }
      return {
        data: {
          node: {
            merged: state.merged,
            mergeQueueEntry: state.inQueue ? { id: `MQ_${state.enqueues}`, headCommit: { oid: 'g'.repeat(40) } } : null,
            mergeCommit: state.merged ? { oid: 'h'.repeat(40) } : null,
          },
        },
      };
    };
    const handlers = createGitHubHandlers({ repo, http, graphql });
    const payload = {
      sync_run_id: 9,
      head_branch: 'board/cards-sync',
      base_branch: 'main',
      digest: 'digest-1',
      marker,
      draft_ids: [4],
      files: [
        { path: 'docs/backlog/AA-001.md', content: '---\nid: AA-001\n---\n' },
        { path: 'docs/workflow-v5/cards.lock.json', content: '{}\n' },
      ],
    };
    const ctx = { coordinator_epoch: 1, now: 1, dedupe_key: 'sync:9' };
    return { state, requests, handlers, payload, ctx, marker, commitShaFor };
  }

  test('sync PR creates a commit through the Git Data API, opens a tooling marker PR, waits for CI, enqueues, and force-moves the branch on the next run', async () => {
    const h = syncHarness();
    const handler = h.handlers.sync_pr!;
    const firstSha = h.commitShaFor(1);
    expect(await handler.readBack(h.payload, h.ctx)).toEqual({ status: 'absent' });

    const first = await handler.execute(h.payload, h.ctx);
    expect(first).toMatchObject({ status: 'retry', retryAfterMs: 10_000 });
    expect(h.state.prCreates).toBe(1);
    expect(h.state.blobs).toBe(2);
    expect(h.state.lastTree.base_tree).toBe('0'.repeat(40));
    expect(h.state.lastTree.tree.map((entry: any) => entry.path)).toEqual(['docs/backlog/AA-001.md', 'docs/workflow-v5/cards.lock.json']);
    expect(h.state.commits[0]).toMatchObject({ tree: '2'.repeat(40), parents: ['1'.repeat(40)] });
    expect(h.state.patches).toEqual([]);
    expect(h.state.enqueues).toBe(0);

    // The PR body carries the PR scope marker and passes the v5 tooling scope check.
    const syncBody = h.state.pulls[0].body as string;
    expect(syncBody.startsWith('Workflow: tooling\n')).toBe(true);
    expect(syncBody).toContain(h.marker);
    const scope = evaluateV5Scope({
      body: syncBody,
      headRef: 'board/cards-sync',
      baseRef: 'main',
      changedFiles: ['docs/backlog/AA-001.md', 'docs/workflow-v5/cards.lock.json'],
      trackedFiles: ['docs/backlog/ZZ-999.md', 'docs/workflow-v5/cards.lock.json'],
      toolingPaths: TOOLING_PATHS,
    });
    expect(scope.errors).toEqual([]);
    expect(scope).toMatchObject({ ok: true, kind: 'tooling', auto_enqueue: false });

    // A second pass reuses the open PR and does not create another commit.
    const second = await handler.execute(h.payload, h.ctx);
    expect(second).toMatchObject({ status: 'retry' });
    expect(h.state.prCreates).toBe(1);
    expect(h.state.blobs).toBe(2);
    expect(h.state.commits.length).toBe(1);

    h.state.gate.mode = 'green';
    const done = await handler.execute(h.payload, h.ctx);
    expect(done).toEqual({
      status: 'done',
      result: {
        pr_number: 77,
        pr_node_id: 'PR_77',
        url: 'https://github.com/COG-Projects/Tycoon3D/pull/77',
        head_sha: firstSha,
        queue_entry_id: 'MQ_1',
        expected_merge_sha: 'g'.repeat(40),
        merged: false,
      },
    });
    expect(h.state.enqueues).toBe(1);

    // Read-back adopts the queued PR by branch and marker.
    expect(await handler.readBack(h.payload, h.ctx)).toMatchObject({
      status: 'done',
      result: { pr_number: 77, head_sha: firstSha, queue_entry_id: 'MQ_1', expected_merge_sha: 'g'.repeat(40), merged: false },
    });

    // Read-back adopts a merged sync PR with its merge commit.
    h.state.merged = true;
    h.state.pulls[0].merged_at = '2026-12-21T00:00:00Z';
    h.state.pulls[0].state = 'closed';
    h.state.inQueue = false;
    expect(await handler.readBack(h.payload, h.ctx)).toMatchObject({
      status: 'done',
      result: { merged: true, merge_commit_sha: 'h'.repeat(40), pr_number: 77 },
    });

    // A second sync run after the merge force-moves the branch (the old head is
    // not an ancestor of the new base after a squash merge) and opens a new PR.
    h.state.merged = false;
    h.state.inQueue = false;
    h.state.gate.mode = 'green';
    const payload2 = { ...h.payload, sync_run_id: 10, marker: 'v5-sync-run:10', digest: 'digest-2' };
    const done2 = await handler.execute(payload2, h.ctx);
    expect(done2.status).toBe('done');
    expect((done2 as any).result).toMatchObject({ pr_number: 78, pr_node_id: 'PR_78', head_sha: h.commitShaFor(2), queue_entry_id: 'MQ_2' });
    expect(h.state.patches).toEqual([{ sha: h.commitShaFor(2), force: true }]);
    expect(h.state.prCreates).toBe(2);
    expect(h.state.commits.length).toBe(2);
    expect(h.state.pulls[1].body).toContain('v5-sync-run:10');
    expect(h.state.pulls[1].body).not.toContain(h.marker);

    // Read-back selects only the PR of its own run marker.
    h.state.merged = true;
    h.state.inQueue = false;
    h.state.pulls[1].merged_at = '2026-12-21T01:00:00Z';
    h.state.pulls[1].state = 'closed';
    expect(await handler.readBack(payload2, h.ctx)).toMatchObject({ status: 'done', result: { pr_number: 78, merged: true } });
  });

  test('a failing CI gate is rejected and an unrelated open PR on the sync branch blocks the run', async () => {
    const h = syncHarness();
    const handler = h.handlers.sync_pr!;
    h.state.gate.mode = 'failed';
    const failed = await handler.execute(h.payload, h.ctx);
    expect(failed).toMatchObject({ status: 'rejected' });
    expect((failed as any).error).toMatch(/CI gate completed with failure/);
    expect(h.state.enqueues).toBe(0);

    // An open PR on the sync branch without this run marker is never touched.
    const fresh = syncHarness();
    fresh.state.pulls.push({
      number: 12,
      node_id: 'PR_12',
      html_url: 'https://github.com/COG-Projects/Tycoon3D/pull/12',
      state: 'open',
      merged_at: null,
      body: 'hand-made PR',
      head: { ref: 'board/cards-sync', sha: '9'.repeat(40) },
    });
    const blocked = await fresh.handlers.sync_pr!.execute(fresh.payload, fresh.ctx);
    expect(blocked).toMatchObject({ status: 'rejected' });
    expect((blocked as any).error).toMatch(/without this sync marker/);
    expect(fresh.state.prCreates).toBe(0);
    expect(fresh.state.commits.length).toBe(0);
  });

  function addStaleSyncPr(h: ReturnType<typeof syncHarness>, marker = 'v5-sync-run:10') {
    h.state.pulls.push({
      number: 12,
      node_id: 'PR_12',
      html_url: 'https://github.com/COG-Projects/Tycoon3D/pull/12',
      state: 'open',
      merged_at: null,
      body: `Workflow: tooling\n\nAutomated card pool sync (run ${marker.split(':')[1]}).\n\nMarker: \`${marker}\`\n\nDigest: \`x\``,
      head: { ref: 'board/cards-sync', sha: '9'.repeat(40) },
    });
  }

  test('an earlier failed coordinator sync PR is closed before the next sync run creates its PR', async () => {
    const h = syncHarness();
    addStaleSyncPr(h);
    const payload11 = { ...h.payload, sync_run_id: 11, marker: 'v5-sync-run:11', digest: 'digest-2' };
    h.state.gate.mode = 'green';
    const result = await h.handlers.sync_pr!.execute(payload11, h.ctx);
    expect(result.status).toBe('done');
    expect(h.state.prCloses).toEqual([{ number: 12, body: { state: 'closed' } }]);
    expect(h.state.pulls.find((pr) => pr.number === 12).state).toBe('closed');
    expect(h.state.prCreates).toBe(1);
    const created = h.state.pulls.find((pr) => pr.number === 77);
    expect(created.state).toBe('open');
    expect(created.body).toContain('v5-sync-run:11');
    expect(created.body).not.toContain('v5-sync-run:10');
  });

  test('stale sync PR close treats 404/410 as already gone and retries other failures', async () => {
    const payload11 = (h: ReturnType<typeof syncHarness>) => ({ ...h.payload, sync_run_id: 11, marker: 'v5-sync-run:11' });

    for (const status of [404, 410]) {
      const gone = syncHarness();
      addStaleSyncPr(gone);
      gone.state.closeFailures[12] = status;
      const goneResult = await gone.handlers.sync_pr!.execute(payload11(gone), gone.ctx);
      expect(goneResult.status).toBe('retry'); // gate pending after the PR create
      expect(gone.state.prCreates).toBe(1);
      expect(gone.state.commits.length).toBe(1);
    }

    for (const status of [403, 502]) {
      const failed = syncHarness();
      addStaleSyncPr(failed);
      failed.state.closeFailures[12] = status;
      const failedResult = await failed.handlers.sync_pr!.execute(payload11(failed), failed.ctx);
      expect(failedResult.status).toBe('retry');
      expect((failedResult as any).error).toContain('close stale sync pull request');
      expect((failedResult as any).error).toContain(`HTTP ${status}`);
      expect(failed.state.prCreates).toBe(0);
      expect(failed.state.commits.length).toBe(0);
    }
  });

  test('card PRs carry the Card marker line before the worker body and pass the v5 scope rules', async () => {
    const repo = 'COG-Projects/Tycoon3D';
    const posted: any[] = [];
    const http = async (request: GitHubHttpRequest) => {
      const url = new URL(request.url);
      const body = request.body ? JSON.parse(request.body) : null;
      if (request.method === 'POST' && url.pathname === `/repos/${repo}/pulls`) {
        posted.push(body);
        return { status: 201, json: async () => ({ number: 5, node_id: 'PR_5', html_url: 'u', head: { ref: body.head, sha: 'abc123' } }) };
      }
      if (request.method === 'GET' && url.pathname === `/repos/${repo}/pulls`) return { status: 200, json: async () => [] };
      throw new Error(`unexpected ${request.method} ${url.pathname}`);
    };
    const handlers = createGitHubHandlers({ repo, http });
    const payload = {
      pull_request_id: 1,
      card_id: 'FND-001',
      epoch: 1,
      head_branch: 'card/FND-001-agent-a1',
      base_branch: 'main',
      head_sha: 'abc123',
      title: 'Tune card',
      body: 'Files: src/a.ts\nTests: focused pass\n',
      slot_id: 'agent-a1',
    };
    const created = await handlers.create_pr.execute(payload, { coordinator_epoch: 1, now: 1, dedupe_key: 'pr:FND-001:1' });
    expect(created.status).toBe('done');
    const postedBody = 'Card: FND-001 — Tune card\n\nFiles: src/a.ts\nTests: focused pass\n';
    expect(posted[0].body).toBe(postedBody);

    const card = parseCardDefinition(
      renderCardContent({
        card_id: 'FND-001',
        title: 'Tune card',
        stage: 1,
        lane: 'core',
        size: 'S',
        write_paths: ['src/a.ts'],
        acceptance: ['checks pass'],
      }),
      'FND-001.md',
    );
    const scope = evaluateV5Scope({
      body: postedBody,
      headRef: 'card/FND-001-agent-a1',
      baseRef: 'main',
      changedFiles: ['src/a.ts'],
      card,
      trackedFiles: ['src/a.ts'],
      toolingPaths: TOOLING_PATHS,
    });
    expect(scope.errors).toEqual([]);
    expect(scope).toMatchObject({ ok: true, kind: 'card', card_id: 'FND-001', auto_enqueue: true });

    // A body that already has a Card line is left byte for byte.
    posted.length = 0;
    const withMarker = { ...payload, body: 'Card: FND-001 — Custom\n\nDetails' };
    await handlers.create_pr.execute(withMarker, { coordinator_epoch: 1, now: 1, dedupe_key: 'pr:FND-001:2' });
    expect(posted[0].body).toBe('Card: FND-001 — Custom\n\nDetails');
  });
});
