import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AuthFetch, AuthHttpRequest, AuthHttpResponse } from '../../packages/coordinator/auth';
import type { HandlerContext } from '../../packages/coordinator/github';
import { createGitHubRuntime } from '../../packages/coordinator/runtime';
import { tempDir } from './helpers';

const ROOT = path.resolve(import.meta.dir, '..', '..');
const REPO = 'COG-Projects/Tycoon3D';
const BASE = 'https://api.github.test';
const CTX: HandlerContext = { coordinator_epoch: 1, now: 1_000, dedupe_key: 'k' };

function testKeyFile(): string {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const file = path.join(tempDir('v5-runtime-key-'), 'app.pem');
  writeFileSync(file, String(privateKey), { mode: 0o600 });
  return file;
}

function json(status: number, data: unknown): AuthHttpResponse {
  return { status, json: async () => data, text: async () => JSON.stringify(data) };
}

class FakeAppApi {
  requests: Array<{ method: string; path: string; auth: string; body: any }> = [];
  refs = new Map<string, string>();
  pulls: any[] = [];
  activeRuns = 0;
  pushCalls = 0;
  nextPr = 500;

  fetch: AuthFetch = async (request: AuthHttpRequest) => {
    const url = new URL(request.url);
    const method = (request.method ?? 'GET').toUpperCase();
    const body = request.body ? JSON.parse(request.body) : undefined;
    this.requests.push({ method, path: url.pathname + url.search, auth: String(request.headers.authorization ?? ''), body });
    if (method === 'POST' && url.pathname.endsWith('/access_tokens')) {
      if (!String(request.headers.authorization ?? '').startsWith('Bearer ')) return json(401, { message: 'missing app jwt' });
      return json(201, { token: 'ghs_runtime_token', expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: {} });
    }
    if (method === 'GET' && url.pathname === '/installation/repositories') return json(200, { repositories: [] });
    if (method === 'DELETE' && url.pathname === '/installation/token') return json(204, {});
    if (method === 'POST' && url.pathname === '/graphql') return json(200, { data: { nodes: [] } });
    if (url.pathname.endsWith('/actions/runs')) {
      return json(200, { workflow_runs: Array.from({ length: this.activeRuns }, () => ({ status: 'in_progress', event: 'pull_request' })) });
    }
    if (method === 'GET' && /\/git\/ref\/heads\//.test(url.pathname)) {
      const branch = decodeURIComponent(url.pathname.split('/git/ref/heads/')[1]!);
      const sha = this.refs.get(branch);
      return sha ? json(200, { object: { sha } }) : json(404, { message: 'Not Found' });
    }
    if (method === 'GET' && url.pathname.endsWith('/pulls')) return json(200, this.pulls);
    if (method === 'POST' && url.pathname.endsWith('/pulls')) {
      const number = this.nextPr++;
      const pr = { number, node_id: `PR_${number}`, html_url: `https://github.com/${REPO}/pull/${number}`, state: 'open', head: { ref: body.head, sha: this.refs.get(body.head) ?? null } };
      this.pulls.push(pr);
      return json(201, pr);
    }
    return json(404, { message: `unhandled ${method} ${url.pathname}` });
  };

  restCalls(): Array<{ method: string; path: string; auth: string; body: any }> {
    return this.requests.filter((r) => !r.path.startsWith('/app/') && r.path !== '/installation/repositories' && r.path !== '/installation/token');
  }
}

describe('v5 runtime wiring: App handlers + pacing in serve (C5 part 3)', () => {
  test('createGitHubRuntime mints a token via the App key, sends it to REST handlers, and reuses the cached token', async () => {
    const api = new FakeAppApi();
    const logs: string[] = [];
    const runtime = createGitHubRuntime({
      repo: REPO,
      appId: 6317297,
      installationId: 195392300,
      keyFile: testKeyFile(),
      baseUrl: BASE,
      fetch: api.fetch,
      onLog: (line) => logs.push(line),
    });
    api.refs.set('card/FND-001-agent-a1', 'abc123');
    const payload = { pull_request_id: 1, card_id: 'FND-001', epoch: 1, head_branch: 'card/FND-001-agent-a1', base_branch: 'main', head_sha: 'abc123', title: 'FND-001', body: 'Body', slot_id: 'agent-a1' };
    const executed = await runtime.handlers.create_pr!.execute(payload, CTX);
    expect(executed).toEqual({ status: 'done', result: { pr_number: 500, pr_node_id: 'PR_500', url: `https://github.com/${REPO}/pull/500`, head_sha: 'abc123' } });
    // Token mint happened once (with the App JWT), verification GET happened, and both REST calls carried the installation token.
    expect(api.requests.filter((r) => r.path.endsWith('/access_tokens')).length).toBe(1);
    expect(api.requests.some((r) => r.path === '/installation/repositories?per_page=1')).toBe(true);
    const rest = api.restCalls();
    expect(rest.length).toBeGreaterThanOrEqual(1);
    expect(rest.every((r) => r.auth === 'Bearer ghs_runtime_token')).toBe(true);
    expect(rest.some((r) => r.method === 'POST' && r.path === `/repos/${REPO}/pulls`)).toBe(true);
    // Read-back adopts the open PR using the cached token (no second mint).
    const adopted = await runtime.handlers.create_pr!.readBack(payload, CTX);
    expect(adopted.status).toBe('done');
    expect(api.requests.filter((r) => r.path.endsWith('/access_tokens')).length).toBe(1);
    const state = runtime.tokenState();
    expect(state.has_token).toBe(true);
    expect(state.rotations).toBe(1);
    // The App key PEM never appears in logs.
    expect(logs.join('\n')).not.toContain('PRIVATE KEY');
  });

  test('push_branch in the runtime runs the pacing guard first (waits once, then pushes) and logs the delay', async () => {
    const api = new FakeAppApi();
    const sleeps: number[] = [];
    const logs: string[] = [];
    let pushed = 0;
    const runtime = createGitHubRuntime({
      repo: REPO,
      appId: 6317297,
      installationId: 195392300,
      keyFile: testKeyFile(),
      baseUrl: BASE,
      fetch: api.fetch,
      gitPush: async (input) => {
        pushed += 1;
        api.refs.set(input.branch, input.headSha);
        return { ok: true };
      },
      pacing: {
        pollMs: 5,
        maxWaitMs: 10,
        sleep: async (ms) => {
          sleeps.push(ms);
          api.activeRuns = 0;
        },
      },
      onLog: (line) => logs.push(line),
    });
    api.activeRuns = 5;
    const payload = { claim_id: 1, card_id: 'FND-001', epoch: 1, branch: 'card/FND-001-agent-a1', head_sha: 'abc123', base_branch: 'main', bundle_path: '/tmp/x.bundle' };
    const result = await runtime.handlers.push_branch!.execute(payload, CTX);
    expect(result).toEqual({ status: 'done', result: { sha: 'abc123', branch: 'card/FND-001-agent-a1' } });
    expect(sleeps).toEqual([5]);
    expect(pushed).toBe(1);
    // The pacing check hit the runs endpoint with the installation token before the push.
    const runsCall = api.requests.find((r) => r.path === `/repos/${REPO}/actions/runs?per_page=100`);
    expect(runsCall).toBeTruthy();
    expect(runsCall!.auth).toBe('Bearer ghs_runtime_token');
    expect(logs.some((line) => line.includes('ci pacing before push') && line.includes('delayed_ms=5'))).toBe(true);
  });

  test('serve refuses a partial GitHub handler config and the help text lists the new flags', () => {
    const dbPath = path.join(tempDir('v5-runtime-cli-'), 'coordinator.db');
    const partial = spawnSync(process.execPath, ['packages/coordinator/cli.ts', 'serve', '--db', dbPath, '--app-id', '6317297'], { cwd: ROOT, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
    expect(partial.status).toBe(1);
    expect(partial.stderr).toContain('--app-id, --installation-id and --app-key-file must be given together');
    const partialBackup = spawnSync(process.execPath, ['packages/coordinator/cli.ts', 'serve', '--db', dbPath, '--backup-dir', path.join(tempDir('v5-runtime-bk-'), 'b')], { cwd: ROOT, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
    expect(partialBackup.status).toBe(1);
    expect(partialBackup.stderr).toContain('--backup-dir and --backup-key-file must be given together');
    // GitHub App handlers need the base checkout for bundle validation; without it every submit fails.
    const missingRepoDir = spawnSync(
      process.execPath,
      ['packages/coordinator/cli.ts', 'serve', '--db', dbPath, '--app-id', '6317297', '--installation-id', '195392300', '--app-key-file', path.join(path.dirname(dbPath), 'missing.pem')],
      { cwd: ROOT, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 },
    );
    expect(missingRepoDir.status).toBe(1);
    expect(missingRepoDir.stderr).toContain('--repo-dir <checkout> is required with GitHub App handlers');
    const badRepoDir = spawnSync(
      process.execPath,
      ['packages/coordinator/cli.ts', 'serve', '--db', dbPath, '--repo-dir', path.join(path.dirname(dbPath), 'missing-checkout')],
      { cwd: ROOT, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 },
    );
    expect(badRepoDir.status).toBe(1);
    expect(badRepoDir.stderr).toContain('--repo-dir directory not found');
    const help = spawnSync(process.execPath, ['packages/coordinator/cli.ts', 'help'], { cwd: ROOT, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });
    const usageText = `${help.stdout}${help.stderr}`;
    expect(usageText).toContain('--app-key-file');
    expect(usageText).toContain('--dispatch-interval-ms');
    expect(usageText).toContain('--poll-interval-ms');
    expect(usageText).toContain('--backup-key-file');
    expect(usageText).toContain('--repo-dir');
  });

  test('runtime graphql posts the batched poll over the installation token', async () => {
    const api = new FakeAppApi();
    const runtime = createGitHubRuntime({
      repo: REPO,
      appId: 6317297,
      installationId: 195392300,
      keyFile: testKeyFile(),
      baseUrl: BASE,
      fetch: api.fetch,
    });
    const result = await runtime.graphql({ query: 'query($ids: [ID!]!) { nodes(ids: $ids) { id } }', variables: { ids: ['PR_1', 'PR_2'] } });
    expect(result).toEqual({ data: { nodes: [] } });
    const gqlCall = api.requests.find((request) => request.path === '/graphql');
    expect(gqlCall).toBeTruthy();
    expect(gqlCall!.method).toBe('POST');
    expect(gqlCall!.auth).toBe('Bearer ghs_runtime_token');
    expect(gqlCall!.body.variables).toEqual({ ids: ['PR_1', 'PR_2'] });
  });
});
