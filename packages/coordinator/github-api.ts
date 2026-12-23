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
import { evaluateCheckGateRuns } from './enqueue-driver';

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
  /** Local base checkout: its heads seed the push sandbox with prerequisite commits. */
  baseRepoDir?: string;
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

/** Run marker (`v5-sync-run:<n>`) carried by a coordinator sync PR body, if any. */
function syncRunMarker(body: unknown): string | null {
  const match = /v5-sync-run:[^\s`]+/.exec(String(body ?? ''));
  return match ? match[0] : null;
}

/** True when a PR body belongs to an earlier coordinator sync run than currentMarker. */
function isEarlierSyncPull(body: unknown, currentMarker: string): boolean {
  const text = String(body ?? '');
  if (!text.includes('Workflow: tooling') || !text.includes('Automated card pool sync (run ')) return false;
  const runMarker = syncRunMarker(text);
  return runMarker !== null && runMarker !== currentMarker;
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
  // credential.helper= clears helpers from the host config: the push uses only
  // the App token Authorization header, never a second stored credential.
  return spawnSync('git', ['-c', 'core.hooksPath=', '-c', 'credential.helper=', ...args], {
    cwd,
    env: env as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: 120_000,
  });
}

/**
 * Push the accepted bundle to refs/heads/<branch> with a lease. Card branches
 * are reused across epochs, so an old epoch's commits can still sit on the
 * remote branch after a squash merge and a plain push fails with "fetch first".
 * The coordinator reads the current remote head and pushes with
 * `--force-with-lease=refs/heads/<branch>:<remote sha>`, so a concurrent push
 * by anyone else still fails. The token goes into git's environment config as
 * an Authorization header, never into argv or the remote URL, and is redacted
 * from error text.
 */
/** GitHub's git HTTP endpoint takes Basic auth with x-access-token as the user name. */
export function pushAuthHeader(token: string): string {
  const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
  return `Authorization: Basic ${basic}`;
}

export async function defaultGitPush(
  input: GitPushInput & { baseRepoDir?: string; remoteUrl?: string },
): Promise<{ ok: boolean; error?: string }> {
  const sandbox = mkdtempSync(path.join(tmpdir(), 'tycoon3d-push-'));
  const env: Record<string, string | undefined> = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: pushAuthHeader(input.token),
  };
  try {
    const init = runGit(['init', '--bare', '-q'], sandbox, env);
    if (init.status !== 0) return { ok: false, error: redactToken(input.token, `git init failed: ${init.stderr ?? ''}`) };
    // A claim bundle carries base..head only. Seed the sandbox with the base
    // checkout's heads so the prerequisite base commit exists before unbundle.
    if (input.baseRepoDir) {
      const seed = runGit(
        ['fetch', '-q', '--no-tags', path.resolve(input.baseRepoDir), '+refs/heads/*:refs/remotes/base/*'],
        sandbox,
        env,
      );
      if (seed.status !== 0) {
        return { ok: false, error: redactToken(input.token, `base fetch failed: ${(seed.stderr || seed.stdout || '').trim() || `exit ${seed.status}`}`) };
      }
    }
    const unbundle = runGit(['bundle', 'unbundle', input.bundlePath], sandbox, env);
    if (unbundle.status !== 0) {
      return { ok: false, error: redactToken(input.token, `bundle unbundle failed: ${unbundle.stderr ?? ''}`) };
    }
    const hasHead = runGit(['cat-file', '-e', `${input.headSha}^{commit}`], sandbox, env);
    if (hasHead.status !== 0) return { ok: false, error: `bundle does not contain commit ${input.headSha}` };
    const remote = input.remoteUrl ?? `https://github.com/${input.repo}.git`;
    // Learn the exact remote head for the lease. An absent branch expects "no
    // ref"; a read failure is retryable and must not fall back to a blind push.
    const ls = runGit(['ls-remote', '--heads', remote, `refs/heads/${input.branch}`], sandbox, env);
    if (ls.status !== 0) {
      const detail = (ls.stderr || ls.stdout || '').trim();
      return { ok: false, error: redactToken(input.token, `git ls-remote failed: ${detail || `exit ${ls.status}`}`) };
    }
    const remoteLine = (ls.stdout || '').trim().split(/\r?\n/)[0] ?? '';
    const remoteSha = (remoteLine.split(/\s+/)[0] ?? '').toLowerCase();
    const lease = /^[0-9a-f]{40}$/.test(remoteSha) ? `--force-with-lease=refs/heads/${input.branch}:${remoteSha}` : `--force-with-lease=refs/heads/${input.branch}:`;
    const push = runGit(['push', '-q', lease, remote, `${input.headSha}:refs/heads/${input.branch}`], sandbox, env);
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
  const gitPush: GitPushFn =
    options.gitPush ??
    ((input) => defaultGitPush({ ...input, ...(options.baseRepoDir ? { baseRepoDir: options.baseRepoDir } : {}) }));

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

  interface SyncFile {
    path: string;
    content: string;
  }

  function syncFiles(payload: Record<string, any>): SyncFile[] {
    if (!Array.isArray(payload.files)) return [];
    return payload.files.filter(
      (file: any): file is SyncFile =>
        Boolean(file) && typeof file.path === 'string' && file.path.length > 0 && typeof file.content === 'string',
    );
  }

  /** `CI gate` state on one commit (same shared rule as the enqueue driver). */
  async function syncCheckGate(headSha: string): Promise<{ state: 'green' | 'pending' | 'failed'; error?: string }> {
    const result = await rest('GET', `/repos/${repo}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100`);
    if (result.status !== 200) return { state: 'pending', error: `check runs read returned HTTP ${result.status}` };
    const outcome = evaluateCheckGateRuns(result.data?.check_runs, headSha);
    if (outcome.state === 'failed') return { state: 'failed', error: `CI gate completed with ${outcome.conclusion}` };
    return { state: outcome.state };
  }

  /** PR body for a card PR: always carry the scope marker line (`Card: <ID> — <title>`). */
  function cardPrBody(payload: Record<string, any>): string {
    const body = String(payload.body ?? '');
    const cardId = String(payload.card_id ?? '');
    if (!cardId || /^[ \t]*Card:[ \t]*(.*)$/m.test(body)) return body;
    const title = String(payload.title ?? cardId).replace(/[\r\n]+/g, ' ').trim() || cardId;
    const marker = `Card: ${cardId} — ${title}`;
    return body.length > 0 ? `${marker}\n\n${body}` : `${marker}\n`;
  }

  /**
   * Build one commit on top of the current base branch from a files list and
   * move the sync branch to it (fast-forward only). Blobs, tree, commit, ref
   * use the Git Data API so the sync PR needs no local worktree or push.
   */
  async function ensureSyncCommit(
    payload: Record<string, any>,
    branch: string,
    base: string,
    files: SyncFile[],
  ): Promise<{ ok: true; headSha: string } | { ok: false; outcome: ExecuteOutcome }> {
    const baseRef = await rest('GET', `/repos/${repo}/git/ref/heads/${encodeBranch(base)}`);
    if (baseRef.status !== 200) return { ok: false, outcome: restFailure('read base branch', baseRef.status, baseRef.data) };
    const baseSha = lower(baseRef.data?.object?.sha);
    const baseCommit = await rest('GET', `/repos/${repo}/git/commits/${baseSha}`);
    if (baseCommit.status !== 200) return { ok: false, outcome: restFailure('read base commit', baseCommit.status, baseCommit.data) };
    const baseTree = baseCommit.data?.tree?.sha;
    const blobs: Array<{ path: string; sha: string }> = [];
    for (const file of files) {
      const blob = await rest('POST', `/repos/${repo}/git/blobs`, { content: file.content, encoding: 'utf-8' });
      if (blob.status !== 201 && blob.status !== 200) return { ok: false, outcome: restFailure(`create blob ${file.path}`, blob.status, blob.data) };
      blobs.push({ path: file.path, sha: String(blob.data?.sha ?? '') });
    }
    const tree = await rest('POST', `/repos/${repo}/git/trees`, {
      base_tree: baseTree,
      tree: blobs.map((blob) => ({ path: blob.path, mode: '100644', type: 'blob', sha: blob.sha })),
    });
    if (tree.status !== 201 && tree.status !== 200) return { ok: false, outcome: restFailure('create sync tree', tree.status, tree.data) };
    const commit = await rest('POST', `/repos/${repo}/git/commits`, {
      message: `Board cards sync (run ${payload.sync_run_id ?? ''})`,
      tree: tree.data?.sha,
      parents: [baseSha],
    });
    if (commit.status !== 201 && commit.status !== 200) return { ok: false, outcome: restFailure('create sync commit', commit.status, commit.data) };
    const headSha = lower(commit.data?.sha);
    if (!headSha) return { ok: false, outcome: { status: 'retry', error: 'create sync commit returned no sha' } };
    const ref = await rest('GET', `/repos/${repo}/git/ref/heads/${encodeBranch(branch)}`);
    if (ref.status === 404) {
      const createdRef = await rest('POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: headSha });
      if (createdRef.status !== 201 && createdRef.status !== 200) {
        return { ok: false, outcome: restFailure('create sync branch', createdRef.status, createdRef.data) };
      }
    } else if (ref.status === 200) {
      if (lower(ref.data?.object?.sha) !== headSha) {
        // Force is safe here: execute only reaches this point when no open PR
        // uses the sync branch (open current-marker PRs are adopted and earlier
        // coordinator sync PRs are closed before this call; any other open PR
        // on the branch is rejected). After a squash merge
        // the old branch head is not an ancestor of the new base commit, so a
        // fast-forward-only update would fail on every later sync.
        const patched = await rest('PATCH', `/repos/${repo}/git/refs/heads/${encodeBranch(branch)}`, { sha: headSha, force: true });
        if (patched.status !== 200) return { ok: false, outcome: restFailure('update sync branch', patched.status, patched.data) };
      }
    } else {
      return { ok: false, outcome: restFailure('read sync branch', ref.status, ref.data) };
    }
    return { ok: true, headSha };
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
            body: cardPrBody(payload),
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
                // GitHub often has no merge-group head when the entry is first
                // queued; the queue poller records it once the group is built.
                expected_merge_sha: lower(entry.headCommit?.oid) || null,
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
              expected_merge_sha: lower(entry.headCommit?.oid) || null,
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
        const files = syncFiles(payload);
        if (files.length > 0) {
          const marker = String(payload.marker ?? '');
          if (!marker) return { status: 'absent' };
          try {
            const pulls = (await findPulls(branch, 'all')).filter(
              (row) => row?.head?.ref === branch && String(row?.body ?? '').includes(marker),
            );
            const pr = pulls.find((row) => row?.state === 'open') ?? pulls.find((row) => row?.merged_at);
            if (!pr) return { status: 'absent' };
            if (pr.merged_at) {
              const full = await rest('GET', `/repos/${repo}/pulls/${pr.number}`);
              const mergeSha = lower(full.data?.merge_commit_sha);
              if (full.status === 200 && mergeSha) {
                return {
                  status: 'done',
                  result: { ...prResult(pr), head_sha: lower(pr.head?.sha), merged: true, merge_commit_sha: mergeSha, expected_merge_sha: mergeSha },
                };
              }
              return { status: 'absent' };
            }
            // Open PR: adopt only when it already sits in the merge queue.
            const state = await graphql({ query: PR_MERGE_STATE_QUERY, variables: { id: pr.node_id } });
            const node = state.data?.node;
            if (!state.errors?.length && node) {
              if (node.merged === true) {
                const mergeSha = lower(node.mergeCommit?.oid);
                if (mergeSha) {
                  return { status: 'done', result: { ...prResult(pr), merged: true, merge_commit_sha: mergeSha, expected_merge_sha: mergeSha } };
                }
              }
              const entry = node.mergeQueueEntry;
              if (entry && typeof entry === 'object') {
                return {
                  status: 'done',
                  result: {
                    ...prResult(pr),
                    head_sha: lower(pr.head?.sha),
                    queue_entry_id: entry.id ?? null,
                    expected_merge_sha: lower(entry.headCommit?.oid) || null,
                    merged: false,
                  },
                };
              }
            }
          } catch {
            // Execute retries; duplicate sync PRs are answered by marker read-back.
          }
          return { status: 'absent' };
        }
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
        const base = String(payload.base_branch ?? 'main');
        const digest = String(payload.digest ?? '');
        const files = syncFiles(payload);
        if (files.length > 0) {
          const marker = String(payload.marker ?? '');
          if (!marker) return { status: 'rejected', error: 'sync_pr files payload missing marker' };
          try {
            const branchPulls = (await findPulls(branch, 'all')).filter((row) => row?.head?.ref === branch);
            const openPulls = branchPulls.filter((row) => row?.state === 'open');
            const adopted = openPulls.find((row) => String(row?.body ?? '').includes(marker)) ?? null;
            // Earlier coordinator sync PRs (same signature, an older run marker)
            // are failed sync runs that cannot merge; close them so they do not
            // block the next run. Unknown open PRs stay untouched and block.
            const stale = openPulls.filter((row) => row !== adopted && isEarlierSyncPull(row?.body, marker));
            if (openPulls.some((row) => row !== adopted && !stale.includes(row))) {
              return { status: 'rejected', error: `an open pull request already uses branch ${branch} without this sync marker` };
            }
            for (const row of stale) {
              const closed = await rest('PATCH', `/repos/${repo}/pulls/${row.number}`, { state: 'closed' });
              if (closed.status === 200 || closed.status === 404 || closed.status === 410) continue;
              const detail = closed.data?.message ? `: ${closed.data.message}` : '';
              return { status: 'retry', error: `close stale sync pull request failed with HTTP ${closed.status}${detail}` };
            }
            let pr: any = adopted;
            let headSha = lower(pr?.head?.sha);
            if (!pr) {
              const ensured = await ensureSyncCommit(payload, branch, base, files);
              if (!ensured.ok) return ensured.outcome;
              headSha = ensured.headSha;
              const created = await rest('POST', `/repos/${repo}/pulls`, {
                title: `Board cards sync (run ${payload.sync_run_id ?? ''})`,
                // `Workflow: tooling` is required by the PR scope gate; the
                // sync files (docs/backlog/<ID>.md, docs/workflow-v5/cards.lock.json)
                // are in TOOLING_PATHS and the marker below binds this run.
                body: `Workflow: tooling\n\nAutomated card pool sync (run ${payload.sync_run_id ?? ''}).\n\nMarker: \`${marker}\`\n\nDigest: \`${digest}\`\n\nFiles:\n${files.map((file) => `- \`${file.path}\``).join('\n')}`,
                head: branch,
                base,
              });
              if (created.status === 201 || created.status === 200) {
                pr = created.data;
              } else if (created.status === 422) {
                const reused = (await findPulls(branch, 'open')).find(
                  (row) => row?.head?.ref === branch && String(row?.body ?? '').includes(marker),
                );
                if (!reused) return { status: 'retry', error: 'sync PR create returned 422; marker read-back adopts an existing PR' };
                pr = reused;
              } else {
                return restFailure('create sync pull request', created.status, created.data);
              }
              if (!headSha) headSha = lower(pr?.head?.sha);
            }
            if (!pr || !pr.node_id) return { status: 'retry', error: 'sync pull request is missing a node id' };
            if (!headSha) return { status: 'retry', error: 'sync pull request head SHA is missing' };
            const full = await rest('GET', `/repos/${repo}/pulls/${pr.number}`);
            if (full.status === 200 && full.data?.merged === true) {
              const mergeSha = lower(full.data?.merge_commit_sha);
              if (mergeSha) {
                return { status: 'done', result: { ...prResult(pr), head_sha: headSha, merged: true, merge_commit_sha: mergeSha, expected_merge_sha: mergeSha } };
              }
              return { status: 'retry', error: 'merged sync PR has no merge commit yet' };
            }
            const gate = await syncCheckGate(headSha);
            if (gate.state === 'failed') return { status: 'rejected', error: `sync PR CI gate failed: ${gate.error ?? 'unknown'}` };
            if (gate.state !== 'green') {
              return { status: 'retry', error: gate.error ?? 'CI gate is not green on the sync PR head yet', retryAfterMs: 10_000 };
            }
            const enqueued = await graphql({ query: ENQUEUE_MUTATION, variables: { input: { pullRequestId: pr.node_id } } });
            if (enqueued.errors?.length) return gqlFailure('enqueuePullRequest', enqueued.errors);
            const entry = enqueued.data?.enqueuePullRequest?.mergeQueueEntry;
            if (!entry || typeof entry !== 'object') return { status: 'retry', error: 'enqueuePullRequest returned no merge queue entry' };
            return {
              status: 'done',
              result: {
                ...prResult(pr),
                head_sha: headSha,
                queue_entry_id: entry.id ?? null,
                expected_merge_sha: lower(entry.headCommit?.oid) || null,
                merged: false,
              },
            };
          } catch (error) {
            return { status: 'retry', error: errorText(error) };
          }
        }
        // Legacy single-commit sync (no files list): create the PR only; the
        // branch head is pushed by the caller (C5 tests and old callers).
        const head = lower(payload.head_sha);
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
