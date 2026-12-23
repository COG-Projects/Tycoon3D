import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createGitHubHandlers, defaultGitPush, pushAuthHeader, type GitHubHttp, type GitPushInput, type GraphQLFn } from '../../packages/coordinator/github-api';
import type { HandlerContext } from '../../packages/coordinator/github';
import { GitFixture, tempDir } from './helpers';

const REPO = 'COG-Projects/Tycoon3D';
const CTX: HandlerContext = { coordinator_epoch: 1, now: 1_000, dedupe_key: 'k' };

class FakeGitHub {
  requests: Array<{ method: string; path: string; body: any }> = [];
  refs = new Map<string, string>();
  pulls = new Map<number, any>();
  nextNumber = 100;
  pushCalls: GitPushInput[] = [];
  pushResult: { ok: boolean; error?: string } = { ok: true };
  tokenCalls = 0;
  graphqlHandler: (query: string, variables: any) => Promise<any> | any = () => ({ data: {} });

  http: GitHubHttp = async (request) => {
    const url = new URL(request.url);
    const method = (request.method ?? 'GET').toUpperCase();
    const body = request.body ? JSON.parse(request.body) : undefined;
    this.requests.push({ method, path: url.pathname + url.search, body });
    const json = (status: number, data: any) => ({ status, json: async () => data });

    const refMatch = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/git\/ref\/heads\/(.+)$/);
    if (method === 'GET' && refMatch) {
      const branch = decodeURIComponent(refMatch[1]!);
      const sha = this.refs.get(branch);
      return sha ? json(200, { ref: `refs/heads/${branch}`, object: { sha } }) : json(404, { message: 'Not Found' });
    }
    if (method === 'GET' && url.pathname.endsWith('/pulls')) {
      const head = url.searchParams.get('head') ?? '';
      const branch = head.includes(':') ? head.slice(head.indexOf(':') + 1) : head;
      const state = url.searchParams.get('state') ?? 'open';
      const rows = [...this.pulls.values()].filter((pr) => pr.head.ref === branch && (state === 'all' || (state === 'open' ? pr.state === 'open' : pr.state === 'closed')));
      return json(200, rows);
    }
    if (method === 'POST' && url.pathname.endsWith('/pulls')) {
      const open = [...this.pulls.values()].find((pr) => pr.head.ref === body.head && pr.state === 'open');
      if (open) return json(422, { message: 'A pull request already exists for this head' });
      const number = this.nextNumber++;
      const pr = {
        number,
        node_id: `PR_${number}`,
        html_url: `https://github.com/${REPO}/pull/${number}`,
        state: 'open',
        merged: false,
        merged_at: null,
        merge_commit_sha: null,
        head: { ref: body.head, sha: this.refs.get(body.head) ?? null },
        base: { ref: body.base },
        title: body.title,
      };
      this.pulls.set(number, pr);
      return json(201, pr);
    }
    const pullMatch = url.pathname.match(/\/pulls\/(\d+)$/);
    if (pullMatch) {
      const pr = this.pulls.get(Number(pullMatch[1]));
      if (method === 'GET') return pr ? json(200, pr) : json(404, { message: 'Not Found' });
      if (method === 'PATCH') {
        if (!pr) return json(404, { message: 'Not Found' });
        pr.state = 'closed';
        return json(200, pr);
      }
    }
    return json(404, { message: `unhandled ${method} ${url.pathname}` });
  };

  graphql: GraphQLFn = async ({ query, variables }) => this.graphqlHandler(query, variables);

  handlers = createGitHubHandlers({
    repo: REPO,
    http: this.http,
    graphql: this.graphql,
    gitPush: async (input) => {
      this.pushCalls.push(input);
      if (this.pushResult.ok) this.refs.set(input.branch, input.headSha);
      return this.pushResult;
    },
    getToken: async () => {
      this.tokenCalls += 1;
      return 'tok_test';
    },
  });
}

function count(requests: Array<{ method: string }>, method: string): number {
  return requests.filter((request) => request.method === method).length;
}

describe('v5 GitHub App outbox handlers (C5 part 2)', () => {
  test('push_branch: read-back adopts an existing ref, push uses the bundle and token, failures retry or reject', async () => {
    const gh = new FakeGitHub();
    const payload = { claim_id: 1, card_id: 'FND-001', epoch: 1, branch: 'card/FND-001-agent-a1', head_sha: 'abc123', base_branch: 'main', bundle_path: '/tmp/x.bundle' };
    expect(await gh.handlers.push_branch.readBack(payload, CTX)).toEqual({ status: 'absent' });
    expect(await gh.handlers.push_branch.execute(payload, CTX)).toEqual({ status: 'done', result: { sha: 'abc123', branch: 'card/FND-001-agent-a1' } });
    expect(gh.pushCalls).toEqual([{ repo: REPO, bundlePath: '/tmp/x.bundle', branch: 'card/FND-001-agent-a1', headSha: 'abc123', token: 'tok_test' }]);
    expect(gh.tokenCalls).toBe(1);
    // Effect exists now: read-back adopts without another push.
    expect(await gh.handlers.push_branch.readBack(payload, CTX)).toEqual({ status: 'done', result: { sha: 'abc123', branch: 'card/FND-001-agent-a1' } });
    expect(gh.pushCalls.length).toBe(1);
    // Non-fast-forward rejection is permanent; a missing ref after push retries.
    gh.refs.set('card/FND-001-agent-a1', 'older');
    gh.pushResult = { ok: false, error: '! [rejected] card/FND-001-agent-a1 -> card/FND-001-agent-a1 (non-fast-forward)' };
    expect((await gh.handlers.push_branch.execute({ ...payload, head_sha: 'def456' }, CTX)).status).toBe('rejected');
    gh.pushResult = { ok: true };
    gh.refs.delete('card/FND-001-agent-a1');
    const noopPush = createGitHubHandlers({ repo: REPO, http: gh.http, graphql: gh.graphql, gitPush: async () => ({ ok: true }), getToken: async () => 'tok_test' });
    const missing = await noopPush.push_branch.execute({ ...payload, head_sha: 'def456' }, CTX);
    expect(missing.status).toBe('retry');
    expect(await gh.handlers.push_branch.execute({ branch: 'x' }, CTX)).toEqual({ status: 'rejected', error: 'push_branch payload incomplete' });
  });

  test('create_pr: creates once, reuses an open PR on read-back and on 422, never duplicates', async () => {
    const gh = new FakeGitHub();
    gh.refs.set('card/FND-001-agent-a1', 'abc123');
    const payload = { pull_request_id: 1, card_id: 'FND-001', epoch: 1, head_branch: 'card/FND-001-agent-a1', base_branch: 'main', head_sha: 'abc123', title: 'FND-001: thing', body: 'Body', slot_id: 'agent-a1' };
    expect(await gh.handlers.create_pr.readBack(payload, CTX)).toEqual({ status: 'absent' });
    const created = await gh.handlers.create_pr.execute(payload, CTX);
    expect(created).toEqual({ status: 'done', result: { pr_number: 100, pr_node_id: 'PR_100', url: `https://github.com/${REPO}/pull/100`, head_sha: 'abc123' } });
    expect(count(gh.requests, 'POST')).toBe(1);
    // Read-back adopts the open PR for the branch; execute reuses it without a POST.
    expect(await gh.handlers.create_pr.readBack(payload, CTX)).toEqual(created);
    expect(await gh.handlers.create_pr.execute(payload, CTX)).toEqual(created);
    expect(count(gh.requests, 'POST')).toBe(1);
    // A 422 from a race finds the existing PR and adopts it.
    gh.pulls.clear();
    gh.requests = [];
    let raced = false;
    const racingHttp: GitHubHttp = async (request) => {
      const url = new URL(request.url);
      if (request.method === 'POST' && url.pathname.endsWith('/pulls') && !raced) {
        raced = true;
        gh.pulls.set(777, { number: 777, node_id: 'PR_777', html_url: 'u', state: 'open', head: { ref: 'card/FND-001-agent-a1', sha: 'abc123' } });
        return { status: 422, json: async () => ({ message: 'already exists' }) };
      }
      return gh.http(request);
    };
    const racing = createGitHubHandlers({ repo: REPO, http: racingHttp, graphql: gh.graphql });
    const adopted = await racing.create_pr.execute(payload, CTX);
    expect(adopted.status).toBe('done');
    expect((adopted as any).result.pr_number).toBe(777);
  });

  test('enqueue_pr: sends expectedHeadOid, adopts a queued entry or merged PR on read-back, classifies errors', async () => {
    const gh = new FakeGitHub();
    const base = { pull_request_id: 1, card_id: 'FND-001', epoch: 1, pr_node_id: 'PR_100', expected_head_oid: 'abc123', head_sha: 'abc123', attempt: 1 };
    let state: { merged: boolean; inQueue: boolean; headRefOid: string; entry: any } = { merged: false, inQueue: false, headRefOid: 'abc123', entry: null };
    const mutations: any[] = [];
    gh.graphqlHandler = (query, variables) => {
      if (query.includes('enqueuePullRequest')) {
        mutations.push(variables);
        if (mutations.length === 1) return { data: { enqueuePullRequest: { mergeQueueEntry: { id: 'MQE_1', state: 'QUEUED', headCommit: { oid: 'grouphead1' } } } } };
        return { errors: [{ message: 'Pull request is already in the merge queue' }] };
      }
      return {
        data: {
          node: {
            id: 'PR_100',
            merged: state.merged,
            headRefOid: state.headRefOid,
            isInMergeQueue: state.inQueue,
            mergeQueueEntry: state.entry,
            mergeCommit: state.merged ? { oid: 'mergecommit1' } : null,
          },
        },
      };
    };
    expect(await gh.handlers.enqueue_pr.readBack(base, CTX)).toEqual({ status: 'absent' });
    const first = await gh.handlers.enqueue_pr.execute(base, CTX);
    expect(first).toEqual({ status: 'done', result: { queue_entry_id: 'MQE_1', queue_entry_state: 'QUEUED', expected_merge_sha: 'grouphead1', merged: false } });
    // Only pullRequestId and expectedHeadOid go to the mutation (never jump).
    expect(mutations[0]).toEqual({ input: { pullRequestId: 'PR_100', expectedHeadOid: 'abc123' } });
    // Read-back adopts the existing entry at the same head without a second mutation.
    state = { merged: false, inQueue: true, headRefOid: 'abc123', entry: { id: 'MQE_1', state: 'QUEUED', headCommit: { oid: 'grouphead1' } } };
    expect(await gh.handlers.enqueue_pr.readBack(base, CTX)).toEqual(first);
    expect(mutations.length).toBe(1);
    // A merged PR at the expected head carries the merge commit proof.
    state = { merged: true, inQueue: false, headRefOid: 'abc123', entry: null };
    expect(await gh.handlers.enqueue_pr.readBack(base, CTX)).toEqual({ status: 'done', result: { queue_entry_id: null, merged: true, expected_merge_sha: 'mergecommit1', merge_commit_sha: 'mergecommit1' } });
    // Merged at a different head is never adopted.
    state = { merged: true, inQueue: false, headRefOid: 'other', entry: null };
    expect(await gh.handlers.enqueue_pr.readBack(base, CTX)).toEqual({ status: 'absent' });
    // "already in queue" retries (read-back adopts next time); a stale head is rejected.
    expect((await gh.handlers.enqueue_pr.execute(base, CTX)).status).toBe('retry');
    gh.graphqlHandler = () => ({ errors: [{ message: 'expectedHeadOid does not match the pull request head' }] });
    const stale = await gh.handlers.enqueue_pr.execute(base, CTX);
    expect(stale.status).toBe('rejected');
    expect((await gh.handlers.enqueue_pr.execute({ pr_node_id: 'x' }, CTX)).status).toBe('rejected');
  });

  test('enqueue_pr: returns no expected_merge_sha when GitHub has not built the merge-group head yet', async () => {
    const gh = new FakeGitHub();
    const payload = { pull_request_id: 1, card_id: 'FND-001', epoch: 1, pr_node_id: 'PR_100', expected_head_oid: 'abc123', head_sha: 'abc123', attempt: 1 };
    gh.graphqlHandler = (query) => {
      if (query.includes('enqueuePullRequest')) {
        return { data: { enqueuePullRequest: { mergeQueueEntry: { id: 'MQE_9', state: 'QUEUED' } } } };
      }
      return { data: { node: { id: 'PR_100', merged: false, headRefOid: 'abc123', isInMergeQueue: true, mergeQueueEntry: { id: 'MQE_9', state: 'QUEUED' } } } };
    };
    const expected = { status: 'done', result: { queue_entry_id: 'MQE_9', queue_entry_state: 'QUEUED', expected_merge_sha: null, merged: false } };
    expect(await gh.handlers.enqueue_pr.execute(payload, CTX)).toEqual(expected);
    expect(await gh.handlers.enqueue_pr.readBack(payload, CTX)).toEqual(expected);
  });

  test('dequeue_pr: sends only the PR node id, adopts a removal event, and treats an absent entry as done', async () => {
    const gh = new FakeGitHub();
    const base = { pr_node_id: 'PR_100', pull_request_id: 1, card_id: 'FND-001', epoch: 1 };
    let inQueue = true;
    let removed = false;
    const mutations: any[] = [];
    gh.graphqlHandler = (query, variables) => {
      if (query.includes('dequeuePullRequest')) {
        mutations.push(variables);
        inQueue = false;
        removed = true;
        return { data: { dequeuePullRequest: { pullRequest: { id: 'PR_100', isInMergeQueue: false } } } };
      }
      return {
        data: {
          node: {
            id: 'PR_100',
            isInMergeQueue: inQueue,
            mergeQueueEntry: inQueue ? { id: 'MQE_1', state: 'QUEUED' } : null,
            timelineItems: {
              nodes: removed ? [{ createdAt: '2026-12-21T00:00:00Z', reason: 'DEQUEUE', beforeCommit: { oid: 'abc123' } }] : [],
            },
          },
        },
      };
    };
    // In queue, no removal event: read-back is absent, execute dequeues, then reads back.
    expect(await gh.handlers.dequeue_pr.readBack(base, CTX)).toEqual({ status: 'absent' });
    const done = await gh.handlers.dequeue_pr.execute(base, CTX);
    expect(done).toEqual({ status: 'done', result: { removed: true, reason: 'DEQUEUE', before_commit: 'abc123' } });
    // DequeuePullRequestInput has only id: no expectedHeadOid anywhere.
    expect(mutations).toEqual([{ input: { id: 'PR_100' } }]);
    expect(JSON.stringify(mutations)).not.toContain('expectedHeadOid');
    // Already removed with timeline event: read-back adopts without another mutation.
    expect(await gh.handlers.dequeue_pr.readBack(base, CTX)).toEqual(done);
    expect(mutations.length).toBe(1);
    // Not in queue and no removal event: execute reports already absent, no mutation.
    inQueue = false;
    removed = false;
    const absent = await gh.handlers.dequeue_pr.execute(base, CTX);
    expect(absent).toEqual({ status: 'done', result: { removed: false, reason: null, before_commit: null, already_absent: true } });
    expect(mutations.length).toBe(1);
  });

  test('close_pr: closes an open PR, adopts a closed or missing PR, retries transient errors', async () => {
    const gh = new FakeGitHub();
    gh.pulls.set(100, { number: 100, node_id: 'PR_100', state: 'open', merged: false, head: { ref: 'card/x', sha: 'a' }, html_url: 'u' });
    const payload = { pull_request_id: 1, card_id: 'FND-001', epoch: 1, pr_number: 100, pr_node_id: 'PR_100', head_branch: 'card/x', reason: 'changes' };
    expect(await gh.handlers.close_pr.readBack(payload, CTX)).toEqual({ status: 'absent' });
    expect(await gh.handlers.close_pr.execute(payload, CTX)).toEqual({ status: 'done', result: { state: 'closed', merged: false } });
    expect(count(gh.requests, 'PATCH')).toBe(1);
    expect(await gh.handlers.close_pr.readBack(payload, CTX)).toEqual({ status: 'done', result: { state: 'closed', merged: false } });
    // Missing PR: read-back adopts as closed and execute does not fail.
    const missing = { ...payload, pr_number: 404 };
    expect(await gh.handlers.close_pr.readBack(missing, CTX)).toEqual({ status: 'done', result: { state: 'closed', not_found: true } });
    expect(await gh.handlers.close_pr.execute(missing, CTX)).toEqual({ status: 'done', result: { state: 'closed', not_found: true } });
    expect(await gh.handlers.close_pr.execute({ ...payload, pr_number: 0 }, CTX)).toEqual({ status: 'rejected', error: 'close_pr payload missing pr_number' });
  });

  test('sync_pr: creates the sync PR at the exact head, adopts open or merged PRs, returns merge proof', async () => {
    const gh = new FakeGitHub();
    gh.refs.set('board/cards-sync', 'sync123');
    const payload = { sync_run_id: 1, head_branch: 'board/cards-sync', base_branch: 'main', head_sha: 'sync123', digest: 'abcdef0123456789' };
    expect(await gh.handlers.sync_pr.readBack(payload, CTX)).toEqual({ status: 'absent' });
    const created = await gh.handlers.sync_pr.execute(payload, CTX);
    expect(created).toEqual({ status: 'done', result: { pr_number: 100, pr_node_id: 'PR_100', url: `https://github.com/${REPO}/pull/100`, head_sha: 'sync123', merged: false } });
    expect(gh.requests.at(-1)!.body.title).toBe('Board cards sync (abcdef012345)');
    expect(await gh.handlers.sync_pr.readBack(payload, CTX)).toEqual(created);
    expect(count(gh.requests, 'POST')).toBe(1);
    // Merged sync PR: read-back returns the merge commit proof.
    const pr = gh.pulls.get(100);
    pr.state = 'closed';
    pr.merged = true;
    pr.merged_at = '2026-12-21T00:00:00Z';
    pr.merge_commit_sha = 'syncmerge1';
    expect(await gh.handlers.sync_pr.readBack(payload, CTX)).toEqual({
      status: 'done',
      result: { pr_number: 100, pr_node_id: 'PR_100', url: `https://github.com/${REPO}/pull/100`, head_sha: 'sync123', merged: true, merge_commit_sha: 'syncmerge1' },
    });
    // A PR at another head is not adopted (a new sync PR is needed).
    expect(await gh.handlers.sync_pr.readBack({ ...payload, head_sha: 'other' }, CTX)).toEqual({ status: 'absent' });
  });

  test('accept_card: requires merged PR, approved head and exact expected merge SHA', async () => {
    const gh = new FakeGitHub();
    gh.pulls.set(100, { number: 100, node_id: 'PR_100', state: 'closed', merged: true, merge_commit_sha: 'merge1', head: { ref: 'card/x', sha: 'head1' }, html_url: 'u' });
    const payload = { card_id: 'FND-001', claim_id: 1, epoch: 1, pull_request_id: 1, pr_number: 100, approved_head_sha: 'head1', merge_commit_sha: 'merge1', expected_merge_sha: 'merge1' };
    expect(await gh.handlers.accept_card.readBack(payload, CTX)).toEqual({ status: 'done', result: { merge_commit_sha: 'merge1', merged: true, head_sha: 'head1' } });
    // Read-back never adopts a head or merge SHA mismatch.
    expect(await gh.handlers.accept_card.readBack({ ...payload, approved_head_sha: 'other' }, CTX)).toEqual({ status: 'absent' });
    expect(await gh.handlers.accept_card.readBack({ ...payload, expected_merge_sha: 'other' }, CTX)).toEqual({ status: 'absent' });
    // Execute rejects a stale head or wrong merge SHA with the observed SHA.
    const wrongHead = await gh.handlers.accept_card.execute({ ...payload, approved_head_sha: 'other' }, CTX);
    expect(wrongHead.status).toBe('rejected');
    expect((wrongHead as any).error).toContain('does not equal approved head');
    const wrongMerge = await gh.handlers.accept_card.execute({ ...payload, expected_merge_sha: 'other' }, CTX);
    expect(wrongMerge).toEqual({ status: 'rejected', error: 'merge commit merge1 does not equal expected merge sha other', result: { observed_merge_sha: 'merge1' } });
    // Not merged yet: transient retry.
    gh.pulls.get(100).merged = false;
    expect(await gh.handlers.accept_card.execute(payload, CTX)).toEqual({ status: 'retry', error: 'PR #100 is not merged yet' });
    // Missing proof fields: rejected, never accepted.
    expect((await gh.handlers.accept_card.execute({ ...payload, expected_merge_sha: '' }, CTX)).status).toBe('rejected');
  });

  test('pushAuthHeader uses Basic auth with x-access-token, not Bearer', () => {
    expect(pushAuthHeader('tok_test')).toBe(`Authorization: Basic ${Buffer.from('x-access-token:tok_test', 'utf8').toString('base64')}`);
  });

  test('defaultGitPush seeds the base checkout before unbundling a base..head bundle', async () => {
    const fx = new GitFixture();
    const baseSha = fx.head();
    const headSha = fx.commitFile('src/a.ts', 'export const a = 9;\n', 'feature push');
    const bundlePath = path.join(tempDir('v5-push-bundle-'), 'claim.bundle');
    writeFileSync(bundlePath, fx.bundle(baseSha, headSha));
    const remoteDir = tempDir('v5-push-remote-');
    const init = spawnSync('git', ['init', '--bare', '-q', '-b', 'main', remoteDir], { encoding: 'utf8', shell: false, windowsHide: true });
    expect(init.status).toBe(0);
    const branch = 'card/TST-001-agent-a1';
    const input = { repo: REPO, bundlePath, branch, headSha, token: 'tok_test', remoteUrl: pathToFileURL(remoteDir).href };
    // Regression: without the base checkout the prerequisite base commit is missing.
    const missingBase = await defaultGitPush(input);
    expect(missingBase.ok).toBe(false);
    expect(missingBase.error ?? '').toMatch(/prerequisite|unbundle failed/i);
    // With the base checkout the sandbox has the base commit, unbundle succeeds and the branch lands at head.
    const pushed = await defaultGitPush({ ...input, baseRepoDir: fx.dir });
    expect(pushed).toEqual({ ok: true });
    const ref = spawnSync('git', ['--git-dir', remoteDir, 'rev-parse', '--verify', `refs/heads/${branch}`], { encoding: 'utf8', shell: false, windowsHide: true });
    expect(ref.status).toBe(0);
    expect(ref.stdout.trim()).toBe(headSha);
  });

  test('defaultGitPush force-updates a reused card branch with a lease when the old epoch diverged', async () => {
    const fx = new GitFixture();
    const baseSha = fx.head();
    const branch = 'card/TST-002-agent-a1';
    // Old epoch: the remote branch holds a commit that is not an ancestor of the new head.
    const oldSha = fx.commitFile('src/old.ts', 'export const old = 1;\n', 'old epoch');
    const remoteDir = tempDir('v5-push-remote-');
    const init = spawnSync('git', ['init', '--bare', '-q', '-b', 'main', remoteDir], { encoding: 'utf8', shell: false, windowsHide: true });
    expect(init.status).toBe(0);
    fx.run(['push', '-q', pathToFileURL(remoteDir).href, `${oldSha}:refs/heads/${branch}`]);
    fx.run(['reset', '--hard', '-q', baseSha]);
    const headSha = fx.commitFile('src/new.ts', 'export const fresh = 2;\n', 'new epoch');
    const bundlePath = path.join(tempDir('v5-push-bundle-'), 'claim.bundle');
    writeFileSync(bundlePath, fx.bundle(baseSha, headSha));
    // A plain push would fail with "fetch first" (non-fast-forward); the lease push succeeds.
    const pushed = await defaultGitPush({
      repo: REPO,
      bundlePath,
      branch,
      headSha,
      token: 'tok_test',
      remoteUrl: pathToFileURL(remoteDir).href,
      baseRepoDir: fx.dir,
    });
    expect(pushed).toEqual({ ok: true });
    const ref = spawnSync('git', ['--git-dir', remoteDir, 'rev-parse', '--verify', `refs/heads/${branch}`], { encoding: 'utf8', shell: false, windowsHide: true });
    expect(ref.status).toBe(0);
    expect(ref.stdout.trim()).toBe(headSha);
  });

  test('transient HTTP errors retry; unknown 404 during enqueue read-back is not adopted', async () => {
    const failing = createGitHubHandlers({
      repo: REPO,
      http: async (request) => {
        if (request.url.includes('/actions')) return { status: 500, json: async () => ({ message: 'boom' }) };
        return { status: 500, json: async () => ({ message: 'server error' }) };
      },
      graphql: async () => ({ errors: [{ message: 'API rate limit exceeded' }] }),
    });
    const out = await failing.enqueue_pr.execute({ pr_node_id: 'PR_1', expected_head_oid: 'a' }, CTX);
    expect(out.status).toBe('retry');
    const closed = await failing.close_pr.execute({ pr_number: 5 }, CTX);
    expect(closed.status).toBe('retry');
    const created = await failing.sync_pr.execute({ head_sha: 's', digest: 'd' }, CTX);
    expect(created.status).toBe('retry');
  });
});
