// Runtime wiring for the coordinator process (C5 part 3): builds the real
// GitHub App handlers from the App key file and the installation token
// manager, and wraps push_branch with the CI pacing guard (PLAN 5.7).

import { readFileSync } from 'node:fs';
import { AppTokenManager, GITHUB_API_BASE, type AppTokenState, type AuthFetch } from './auth';
import type { OutboxHandlers } from './github';
import { createGitHubHandlers, type GitHubHttp, type GitPushFn, type GraphQLFn } from './github-api';
import { paceBeforePush, type PacingOptions } from './pacing';
import { createGitHubReviewReader, type ReviewPacketReader } from './review-github';
import { createGitHubCheckGateReader, type CheckGateReader } from './enqueue-driver';

export interface GitHubRuntimeOptions {
  /** owner/name */
  repo: string;
  appId: string | number;
  installationId: string | number;
  /** Path to the App private key PEM (outside the repo; contents never logged). */
  keyFile: string;
  /** Local base checkout; seeds the push sandbox with prerequisite commits. */
  repoDir?: string;
  baseUrl?: string;
  /** Test seam: replaces the network fetch used for all GitHub calls. */
  fetch?: AuthFetch;
  /** Test seam: replaces the git push implementation. */
  gitPush?: GitPushFn;
  /** Pacing guard overrides (limit, pollMs, maxWaitMs, sleep, enabled). */
  pacing?: Partial<Omit<PacingOptions, 'api' | 'repo'>>;
  onLog?: (line: string) => void;
}

export interface GitHubRuntime {
  handlers: OutboxHandlers;
  tokenManager: AppTokenManager;
  tokenState: () => AppTokenState;
  /** Batched GraphQL caller for the queue poller (installation token via the token manager). */
  graphql: GraphQLFn;
  /** Read-only GitHub reader for reviewer packets. */
  reviewReader: ReviewPacketReader;
  /** Read-only `CI gate` check reader for the automatic enqueue driver. */
  checkGate: CheckGateReader;
}

export function createGitHubRuntime(options: GitHubRuntimeOptions): GitHubRuntime {
  const privateKeyPem = readFileSync(options.keyFile, 'utf8');
  const baseUrl = (options.baseUrl ?? GITHUB_API_BASE).replace(/\/+$/, '');
  const tokenManager = new AppTokenManager({
    appId: options.appId,
    installationId: options.installationId,
    privateKeyPem,
    baseUrl,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const http: GitHubHttp = (request) =>
    tokenManager.apiFetch({
      url: request.url,
      method: request.method ?? 'GET',
      headers: request.headers ?? {},
      ...(request.body !== undefined ? { body: request.body } : {}),
    });
  const graphql: GraphQLFn = async ({ query, variables }) => {
    const response = await http({
      url: `${baseUrl}/graphql`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    const data: any = await response.json().catch(() => null);
    if (response.status < 200 || response.status >= 300) throw new Error(`graphql failed with HTTP ${response.status}`);
    return data ?? {};
  };
  const baseHandlers = createGitHubHandlers({
    repo: options.repo,
    http,
    graphql,
    baseUrl,
    getToken: () => tokenManager.getToken(),
    ...(options.gitPush ? { gitPush: options.gitPush } : {}),
    ...(options.repoDir ? { baseRepoDir: options.repoDir } : {}),
  });
  const pushInner = baseHandlers.push_branch;
  const log = options.onLog ?? (() => {});
  const pacingApi = async (apiPath: string) => {
    const response = await http({ url: `${baseUrl}${apiPath}`, method: 'GET' });
    return { status: response.status, json: () => response.json() };
  };
  const handlers: OutboxHandlers = {
    ...baseHandlers,
    push_branch: {
      readBack: (payload, ctx) => pushInner.readBack(payload, ctx),
      execute: async (payload, ctx) => {
        const paced = await paceBeforePush({
          ...(options.pacing ?? {}),
          api: pacingApi,
          repo: options.repo,
          onAlert:
            options.pacing?.onAlert ??
            ((alert) => log(`ci pacing timeout: active=${alert.active} limit=${alert.limit} waited_ms=${alert.waited_ms}`)),
        });
        if (paced.delayed_ms > 0 || paced.alerts > 0 || paced.skipped === 'api_error') {
          log(
            `ci pacing before push branch=${String(payload.branch ?? '')}: delayed_ms=${paced.delayed_ms} checks=${paced.checks} alerts=${paced.alerts} skipped=${paced.skipped ?? 'none'}`,
          );
        }
        return pushInner.execute(payload, ctx);
      },
    },
  };
  const reviewReader = createGitHubReviewReader({ repo: options.repo, http, baseUrl });
  const checkGate = createGitHubCheckGateReader({ repo: options.repo, http, baseUrl });
  return {
    handlers,
    tokenManager,
    tokenState: () => tokenManager.state(),
    graphql,
    reviewReader,
    checkGate,
  };
}
