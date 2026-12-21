// GitHub App outbox handlers (C5). Each handler follows the read-back rules
// in docs/workflow-v5/CONTRACT.md section 7: readBack runs before execute;
// execute is idempotent and returns done, retry (transient), or rejected
// (permanent). Push uses the git CLI with the token in an environment config
// entry (never in argv). REST and GraphQL use the App installation token via
// AppTokenManager.apiFetch in production; tests inject a fake GitHub.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ActionHandler, ExecuteOutcome, OutboxHandlers } from './github';

export interface GitHubHttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface GitHubHttpResponse {
  status: number;
  json(): Promise<any>;
  text?(): Promise<string>;
}

export type GitHubHttp = (request: GitHubHttpRequest) => Promise<GitHubHttpResponse>;

export interface GraphQLError {
  message?: string;
  type?: string;
}

export interface GraphQLResult {
  data?: any;
  errors?: GraphQLError[];
}

export type GraphQLFn = (request: { query: string; variables: Record<string, unknown> }) => Promise<GraphQLResult>;

export interface GitPushInput {
  repo: string;
  bundlePath: string;
  branch: string;
  headSha: string;
  token: string;
}

export type GitPushFn = (input: GitPushInput) => Promise<{ ok: boolean; error?: string }>;

export interface GitHubHandlersOptions {
  /** owner/name */
  repo: string;
  http: GitHubHttp;
  graphql?: GraphQLFn;
  gitPush?: GitPushFn;
  getToken?: () => Promise<string>;
  baseUrl?: string;
}

const PR_MERGE_STATE_QUERY = `query($id: ID!) {
  node(id: $id) {
    ... on PullRequest {
      id number state merged headRefOid isInMergeQueue
      mergeCommit { oid }
      mergeQueueEntry { id state headCommit { oid } }
    }
  }
}`;

const ENQUEUE_MUTATION = `mutation($input: EnqueuePullRequestInput!) {
  enqueuePullRequest(input: $input) {
    mergeQueueEntry { id state headCommit { oid } }
  }
}`;

const PR_DEQUEUE_STATE_QUERY = `query($id: ID!) {
  node(id: $id) {
    ... on PullRequest {
      id isInMergeQueue
      mergeQueueEntry { id state }
      timelineItems(last: 20, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) {
        nodes { ... on RemovedFromMergeQueueEvent { createdAt reason beforeCommit { oid } } }
      }
    }
  }
}`;

const DEQUEUE_MUTATION = `mutation($input: DequeuePullRequestInput!) {
  dequeuePullRequest(input: $input) {
    pullRequest { id isInMergeQueue }
  }
}`;

function encodeBranch(branch: string): string {
  return branch.split('/').map(encodeURIComponent).join('/');
}

function lower(value: unknown): string {
  return String(value ?? '').toLowerCase();
}

function redactToken(token: string, text: string): string {
  return token ? text.split(token).join('***') : text;
}

function retryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function restFailure(what: string, status: number, data: any): ExecuteOutcome {
  const detail = data?.message ? `: ${data.message}` : '';
  const message = `${what} failed with HTTP ${status}${detail}`;
  const rateLimited = status === 403 && /rate limit|secondary rate/i.test(String(data?.message ?? ''));
  return retryableStatus(status) || rateLimited ? { status: 'retry', error: message } : { status: 'rejected', error: message };
}

function gqlFailure(what: string, errors: GraphQLError[]): ExecuteOutcome {
  const message = `${what} failed: ${errors.map((error) => error.message ?? 'unknown error').join('; ')}`;
  const text = errors.map((error) => `${error.type ?? ''} ${error.message ?? ''}`).join(' ');
  if (/already|mergeable|rate limit|try again|timed? ?out|temporar|internal/i.test(text)) return { status: 'retry', error: message };
  return { status: 'rejected', error: message };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGit(args: string[], cwd: string, env: Record<string, string | undefined>) {
  return spawnSync('git', ['-c', 'core.hooksPath=', ...args], {
    cwd,
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: 120_000,
  });
}

/**
 * Push the accepted bundle to refs/heads/<branch> without force. The token
 * goes into git's environment config as an Authorization header, never into
 * argv or the remote URL, and is redacted from error text.
 */
export async function defaultGitPush(input: GitPushInput): Promise<{ ok: boolean; error?: string }> {
  const sandbox = mkdtempSync(path.join(tmpdir(), 'tycoon3d-push-'));
  const env: Record<string, string | undefined> = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: `Authorization: Bearer ${input.token}`,
  };
  try {
    const init = runGit(['init', '--bare', '-q'], sandbox, env);
    if (init.status !== 0) return { ok: false, error: redactToken(input.token, `git init failed: ${init.stderr ?? ''}`) };
    const unbundle = runGit(['bundle', 'unbundle', input.bundlePath], sandbox, env);
    if (unbundle.status !== 0) {
      return { ok: false, error: redactToken(input.token, `bundle unbundle failed: ${unbundle.stderr ?? ''}`) };
    }
    const hasHead = runGit(['cat-file', '-e', `${input.headSha}^{commit}`], sandbox, env);
    if (hasHead.status !== 0) return { ok: false, error: `bundle does not contain commit ${input.headSha}` };
    const push = runGit(
      ['push', '-q', `https://github.com/${input.repo}.git`, `${input.headSha}:refs/heads/${input.branch}`],
      sandbox,
      env,
    );
    if (push.status !== 0) {
      const detail = (push.stderr || push.stdout || '').trim();
      return { ok: false, error: redactToken(input.token, `git push failed: ${detail || `exit ${push.status}`}`) };
    }
    return { ok: true };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

export function createGitHubHandlers(options: GitHubHandlersOptions): Record<keyof OutboxHandlers, ActionHandler> {
  const repo = options.repo;
  const owner = repo.split('/')[0]!;
  const baseUrl = (options.baseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const http = options.http;
  const gitPush = options.gitPush ?? defaultGitPush;

  const graphql: GraphQLFn =
    options.graphql ??
    (async ({ query, variables }) => {
      const response = await http({
        url: `${baseUrl}/graphql`,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query, variables }),
      });
      const data = await response.json().catch(() => null);
      if (response.status < 200 || response.status >= 300) throw new Error(`graphql failed with HTTP ${response.status}`);
      return data ?? {};
    });

  async function rest(method: string, apiPath: string, body?: unknown): Promise<{ status: number; data: any }> {
    const response = await http({
      url: `${baseUrl}${apiPath}`,
      method,
      ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    let data: any = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    return { status: response.status, data };
  }

  async function getBranchHead(branch: string): Promise<{ status: number; sha: string | null }> {
    const result = await rest('GET', `/repos/${repo}/git/ref/heads/${encodeBranch(branch)}`);
    return { status: result.status, sha: result.status === 200 ? lower(result.data?.object?.sha) || null : null };
  }

  async function findPulls(branch: string, state: 'open' | 'closed' | 'all'): Promise<any[]> {
    const head = encodeURIComponent(`${owner}:${branch}`);
    const result = await rest('GET', `/repos/${repo}/pulls?head=${head}&state=${state}&per_page=10`);
    return result.status === 200 && Array.isArray(result.data) ? result.data : [];
  }

  function prResult(pr: any, fallbackHead?: unknown): Record<string, any> {
    return {
      pr_number: pr?.number ?? null,
      pr_node_id: pr?.node_id ?? null,
      url: pr?.html_url ?? null,
      head_sha: lower(pr?.head?.sha) || lower(fallbackHead) || null,
    };
  }

  async function readDequeueState(nodeId: string): Promise<{ inQueue: boolean | null; removed: boolean; reason: string | null; before_commit: string | null }> {
    const result = await graphql({ query: PR_DEQUEUE_STATE_QUERY, variables: { id: nodeId } });
    if (result.errors?.length) throw new Error(result.errors.map((error) => error.message ?? 'graphql error').join('; '));
    const pr = result.data?.node;
    if (!pr) return { inQueue: null, removed: false, reason: null, before_commit: null };
    const nodes: any[] = Array.isArray(pr.timelineItems?.nodes) ? pr.timelineItems.nodes : [];
    const removal = nodes.find((node) => node && typeof node === 'object') ?? null;
    return {
      inQueue: typeof pr.isInMergeQueue === 'boolean' ? pr.isInMergeQueue : null,
      removed: removal !== null,
      reason: removal?.reason ?? null,
      before_commit: lower(removal?.beforeCommit?.oid) || null,
    };
  }

  function verifyMerge(payload: Record<string, any>, pr: any): { ok: boolean; transient: boolean; error?: string; mergeSha?: string } {
    if (pr?.merged !== true) return { ok: false, transient: true, error: `PR #${payload.pr_number ?? '?'} is not merged yet` };
    const approved = lower(payload.approved_head_sha);
    const headSha = lower(pr?.head?.sha);
    const expected = lower(payload.expected_merge_sha);
    const mergeSha = lower(pr?.merge_commit_sha);
    if (!approved || headSha !== approved) {
      return { ok: false, transient: false, error: `merged PR head ${headSha || 'unknown'} does not equal approved head ${approved || 'missing'}` };
    }
    if (!expected || mergeSha !== expected) {
      return { ok: false, transient: false, error: `merge commit ${mergeSha || 'unknown'} does not equal expected merge sha ${expected || 'missing'}` };
    }
    return { ok: true, transient: false, mergeSha };
  }

  const handlers: Record<keyof OutboxHandlers, ActionHandler> = {
    push_branch: {
      readBack: async (payload) => {
        const branch = String(payload.branch ?? '');
        const head = lower(payload.head_sha);
        if (!branch || !head) return { status: 'absent' };
        try {
          const ref = await getBranchHead(branch);
          if (ref.status === 200 && ref.sha === head) return { status: 'done', result: { sha: head, branch } };
        } catch {
          // Fall through: an unreadable remote is treated as absent, execute re-checks.
        }
        return { status: 'absent' };
      },
      execute: async (payload) => {
        const branch = String(payload.branch ?? '');
        const head = lower(payload.head_sha);
        const bundlePath = String(payload.bundle_path ?? '');
        if (!branch || !head || !bundlePath) return { status: 'rejected', error: 'push_branch payload incomplete' };
        try {
          const token = options.getToken ? await options.getToken() : '';
          const pushed = await gitPush({ repo, bundlePath, branch, headSha: head, token });
          if (!pushed.ok) {
            const error = pushed.error ?? 'git push failed';
            return /non-fast-forward|fetch first|protected branch|\[rejected\]/i.test(error)
              ? { status: 'rejected', error }
              : { status: 'retry', error };
          }
          const ref = await getBranchHead(branch);
          if (ref.status === 200 && ref.sha === head) return { status: 'done', result: { sha: head, branch } };
          return { status: 'retry', error: `remote branch ${branch} is not at ${head} after push` };
        } catch (error) {
          return { status: 'retry', error: errorText(error) };
        }
      },
    },

    create_pr: {
      readBack: async (payload) => {
        const branch = String(payload.head_branch ?? '');
        if (!branch) return { status: 'absent' };
        try {
          const pulls = await findPulls(branch, 'open');
          const pr = pulls.find((row) => row?.head?.ref === branch);
          if (pr) return { status: 'done', result: prResult(pr) };
        } catch {
          // Treat unreadable as absent; execute re-checks before creating.
        }
        return { status: 'absent' };
      },
      execute: async (payload) => {
        const branch = String(payload.head_branch ?? '');
        const base = String(payload.base_branch ?? 'main');
        if (!branch) return { status: 'rejected', error: 'create_pr payload missing head_branch' };
        try {
          const existing = (await findPulls(branch, 'open')).find((row) => row?.head?.ref === branch);
          if (existing) return { status: 'done', result: prResult(existing, payload.head_sha) };
          const created = await rest('POST', `/repos/${repo}/pulls`, {
            title: payload.title ?? payload.card_id ?? branch,
            body: payload.body ?? '',
            head: branch,
            base,
          });
          if (created.status === 201 || created.status === 200) return { status: 'done', result: prResult(created.data, payload.head_sha) };
          if (created.status === 422) {
            const reused = (await findPulls(branch, 'open')).find((row) => row?.head?.ref === branch);
            if (reused) return { status: 'done', result: prResult(reused, payload.head_sha) };
          }
          return restFailure('create pull request', created.status, created.data);
        } catch (error) {
          return { status: 'retry', error: errorText(error) };
        }
      },
    },

    enqueue_pr: {
      readBack: async (payload) => {
        const nodeId = String(payload.pr_node_id ?? '');
        const expected = lower(payload.expected_head_oid);
        if (!nodeId || !expected) return { status: 'absent' };
        try {
          const result = await graphql({ query: PR_MERGE_STATE_QUERY, variables: { id: nodeId } });
          const pr = result.data?.node;
          if (!pr || result.errors?.length) return { status: 'absent' };
          if (pr.merged === true) {
            const mergeSha = lower(pr.mergeCommit?.oid);
            if (lower(pr.headRefOid) === expected && mergeSha) {
              return { status: 'done', result: { queue_entry_id: null, merged: true, expected_merge_sha: mergeSha, merge_commit_sha: mergeSha } };
            }
            return { status: 'absent' };
          }
          const entry = pr.mergeQueueEntry;
          if (pr.isInMergeQueue === true && entry && lower(pr.headRefOid) === expected) {
            return {
              status: 'done',
              result: {
                queue_entry_id: entry.id ?? null,
                queue_entry_state: entry.state ?? 'QUEUED',
                expected_merge_sha: lower(entry.headCommit?.oid) || expected,
                merged: false,
              },
            };
          }
        } catch {
          // Unreadable state: execute retries; a duplicate enqueue is rejected by GitHub.
        }
        return { status: 'absent' };
      },
      execute: async (payload) => {
        const nodeId = String(payload.pr_node_id ?? '');
        const expected = lower(payload.expected_head_oid);
        if (!nodeId || !expected) return { status: 'rejected', error: 'enqueue_pr payload missing pr_node_id or expected_head_oid' };
        try {
          const result = await graphql({
            query: ENQUEUE_MUTATION,
            variables: { input: { pullRequestId: nodeId, expectedHeadOid: expected } },
          });
          if (result.errors?.length) return gqlFailure('enqueuePullRequest', result.errors);
          const entry = result.data?.enqueuePullRequest?.mergeQueueEntry;
          if (!entry) return { status: 'retry', error: 'enqueuePullRequest returned no merge queue entry' };
          return {
            status: 'done',
            result: {
              queue_entry_id: entry.id ?? null,
              queue_entry_state: entry.state ?? 'QUEUED',
              expected_merge_sha: lower(entry.headCommit?.oid) || expected,
              merged: false,
            },
          };
        } catch (error) {
          return { status: 'retry', error: errorText(error) };
        }
      },
    },

    dequeue_pr: {
      readBack: async (payload) => {
        const nodeId = String(payload.pr_node_id ?? '');
        if (!nodeId) return { status: 'absent' };
        try {
          const state = await readDequeueState(nodeId);
          if (state.inQueue === false && state.removed) {
            return { status: 'done', result: { removed: true, reason: state.reason, before_commit: state.before_commit } };
          }
        } catch {
          // Unreadable state: execute re-reads before any mutation.
        }
        return { status: 'absent' };
      },
      execute: async (payload) => {
        const nodeId = String(payload.pr_node_id ?? '');
        if (!nodeId) return { status: 'rejected', error: 'dequeue_pr payload missing pr_node_id' };
        try {
          const before = await readDequeueState(nodeId);
          if (before.inQueue === false) {
            return {
              status: 'done',
              result: { removed: before.removed, reason: before.reason, before_commit: before.before_commit, already_absent: true },
            };
          }
          // DequeuePullRequestInput has only `id`; never send expectedHeadOid here.
          const result = await graphql({ query: DEQUEUE_MUTATION, variables: { input: { id: nodeId } } });
          if (result.errors?.length) return gqlFailure('dequeuePullRequest', result.errors);
          const after = await readDequeueState(nodeId);
          if (after.inQueue === false) {
            return { status: 'done', result: { removed: true, reason: after.reason, before_commit: after.before_commit } };
          }
          return { status: 'retry', error: `pull request ${nodeId} is still in the merge queue after dequeuePullRequest` };
        } catch (error) {
          return { status: 'retry', error: errorText(error) };
        }
      },
    },

    close_pr: {
      readBack: async (payload) => {
        const number = Number(payload.pr_number ?? 0);
        if (!number) return { status: 'absent' };
        try {
          const result = await rest('GET', `/repos/${repo}/pulls/${number}`);
          if (result.status === 404) return { status: 'done', result: { state: 'closed', not_found: true } };
          if (result.status === 200 && result.data?.state === 'closed') {
            return { status: 'done', result: { state: 'closed', merged: result.data?.merged === true } };
          }
        } catch {
          // Execute retries the close.
        }
        return { status: 'absent' };
      },
      execute: async (payload) => {
        const number = Number(payload.pr_number ?? 0);
        if (!number) return { status: 'rejected', error: 'close_pr payload missing pr_number' };
        try {
          const result = await rest('PATCH', `/repos/${repo}/pulls/${number}`, { state: 'closed' });
          if (result.status === 200) return { status: 'done', result: { state: 'closed', merged: result.data?.merged === true } };
          if (result.status === 404 || result.status === 410) return { status: 'done', result: { state: 'closed', not_found: true } };
          return restFailure('close pull request', result.status, result.data);
        } catch (error) {
          return { status: 'retry', error: errorText(error) };
        }
      },
    },

    sync_pr: {
      readBack: async (payload) => {
        const branch = String(payload.head_branch ?? 'board/cards-sync');
        const head = lower(payload.head_sha);
        if (!head) return { status: 'absent' };
        try {
          const pulls = await findPulls(branch, 'all');
          const pr = pulls.find((row) => row?.head?.ref === branch && lower(row?.head?.sha) === head);
          if (!pr) return { status: 'absent' };
          if (pr.state === 'open') {
            return { status: 'done', result: { ...prResult(pr, head), merged: false } };
          }
          if (pr.merged_at) {
            const full = await rest('GET', `/repos/${repo}/pulls/${pr.number}`);
            const mergeSha = lower(full.data?.merge_commit_sha);
            if (full.status === 200 && mergeSha) {
              return { status: 'done', result: { pr_number: pr.number, pr_node_id: pr.node_id, url: pr.html_url, head_sha: head, merged: true, merge_commit_sha: mergeSha } };
            }
          }
        } catch {
          // Execute retries; a duplicate sync PR create is answered by read-back.
        }
        return { status: 'absent' };
      },
      execute: async (payload) => {
        const branch = String(payload.head_branch ?? 'board/cards-sync');
        const head = lower(payload.head_sha);
        const base = String(payload.base_branch ?? 'main');
        const digest = String(payload.digest ?? '');
        if (!head) return { status: 'rejected', error: 'sync_pr payload missing head_sha' };
        try {
          const created = await rest('POST', `/repos/${repo}/pulls`, {
            title: `Board cards sync (${digest.slice(0, 12)})`,
            body: `Automated board sync run ${payload.sync_run_id ?? ''}.\n\nDigest: \`${digest}\``,
            head: branch,
            base,
          });
          if (created.status === 201 || created.status === 200) {
            return { status: 'done', result: { ...prResult(created.data, head), merged: false } };
          }
          if (created.status === 422) return { status: 'retry', error: 'sync PR create returned 422; read-back adopts an existing PR' };
          return restFailure('create sync pull request', created.status, created.data);
        } catch (error) {
          return { status: 'retry', error: errorText(error) };
        }
      },
    },

    accept_card: {
      readBack: async (payload) => {
        const number = Number(payload.pr_number ?? 0);
        if (!number || !payload.approved_head_sha || !payload.expected_merge_sha) return { status: 'absent' };
        try {
          const result = await rest('GET', `/repos/${repo}/pulls/${number}`);
          if (result.status !== 200) return { status: 'absent' };
          const proof = verifyMerge(payload, result.data);
          if (proof.ok) {
            return { status: 'done', result: { merge_commit_sha: proof.mergeSha, merged: true, head_sha: lower(result.data?.head?.sha) } };
          }
        } catch {
          // Execute re-reads and verifies the proof before accepting.
        }
        return { status: 'absent' };
      },
      execute: async (payload) => {
        const number = Number(payload.pr_number ?? 0);
        if (!number || !payload.approved_head_sha || !payload.expected_merge_sha) {
          return { status: 'rejected', error: 'accept_card payload missing pr_number, approved_head_sha or expected_merge_sha' };
        }
        try {
          const result = await rest('GET', `/repos/${repo}/pulls/${number}`);
          if (result.status === 404) return { status: 'retry', error: `PR #${number} not found for merge proof read-back` };
          if (result.status !== 200) return restFailure('read pull request for merge proof', result.status, result.data);
          const proof = verifyMerge(payload, result.data);
          if (proof.ok) {
            return { status: 'done', result: { merge_commit_sha: proof.mergeSha, merged: true, head_sha: lower(result.data?.head?.sha) } };
          }
          return proof.transient
            ? { status: 'retry', error: proof.error ?? 'pull request is not merged yet' }
            : { status: 'rejected', error: proof.error ?? 'merge proof mismatch', result: { observed_merge_sha: lower(result.data?.merge_commit_sha) || null } };
        } catch (error) {
          return { status: 'retry', error: errorText(error) };
        }
      },
    },
  };

  return handlers;
}
