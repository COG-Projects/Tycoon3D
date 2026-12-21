import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Coordinator } from '../../packages/coordinator/core';
import { tempDir } from './helpers';
import {
  APP_PERMISSIONS,
  AppTokenManager,
  TOKEN_RENEW_WINDOW_MS,
  checkAppPermissions,
  generateSlotToken,
  signAppJwt,
  type AuthFetch,
  type AuthHttpRequest,
  type AuthHttpResponse,
} from '../../packages/coordinator/auth';
import { REDACTED, redactError, redactSecrets, sanitizeValue } from '../../packages/coordinator/redact';

function rsaKeyPair(): { publicKey: string; privateKey: string } {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function decodeJwt(jwt: string): { header: any; payload: any; signingInput: string; signature: Buffer } {
  const [h, p, s] = jwt.split('.');
  return {
    header: JSON.parse(Buffer.from(h!, 'base64url').toString('utf8')),
    payload: JSON.parse(Buffer.from(p!, 'base64url').toString('utf8')),
    signingInput: `${h}.${p}`,
    signature: Buffer.from(s!, 'base64url'),
  };
}

function verifies(jwt: string, publicKeyPem: string): boolean {
  const decoded = decodeJwt(jwt);
  const verifier = createVerify('RSA-SHA256');
  verifier.update(decoded.signingInput);
  verifier.end();
  return verifier.verify(publicKeyPem, decoded.signature);
}

class FakeGitHubApp {
  calls: AuthHttpRequest[] = [];
  tokens: Array<{ token: string; revoked: boolean; exp: number }> = [];
  rejectAll = false;
  failVerify = false;
  rejectSet = new Set<string>();
  delayMs = 0;
  constructor(private readonly nowMs: () => number) {}

  private res(status: number, body: unknown): AuthHttpResponse {
    return { status, json: async () => body };
  }

  private bearer(request: AuthHttpRequest): string {
    return (request.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  }

  fetch: AuthFetch = async (request) => {
    this.calls.push(request);
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (request.method === 'POST' && /\/app\/installations\/\d+\/access_tokens$/.test(request.url)) {
      const n = this.tokens.length + 1;
      const token = `ghs_test_token_${n}_${'z'.repeat(16)}`;
      const exp = this.nowMs() + 3_600_000;
      this.tokens.push({ token, revoked: false, exp });
      return this.res(201, { token, expires_at: new Date(exp).toISOString() });
    }
    if (request.method === 'GET' && request.url.includes('/installation/repositories')) {
      if (this.failVerify) return this.res(500, {});
      const entry = this.tokens.find((item) => item.token === this.bearer(request));
      if (!entry || entry.revoked) return this.res(401, {});
      return this.res(200, { total_count: 2 });
    }
    if (request.method === 'DELETE' && request.url.endsWith('/installation/token')) {
      const entry = this.tokens.find((item) => item.token === this.bearer(request));
      if (entry) entry.revoked = true;
      return this.res(204, {});
    }
    const auth = this.bearer(request);
    const entry = this.tokens.find((item) => item.token === auth);
    if (this.rejectAll || !entry || entry.revoked || this.rejectSet.has(auth)) return this.res(401, { message: 'Bad credentials' });
    return this.res(200, { ok: true, url: request.url });
  };

  apiCalls(): AuthHttpRequest[] {
    return this.calls.filter((call) => !call.url.startsWith('https://api.github.com/app/') && !call.url.includes('/installation/repositories') && !call.url.endsWith('/installation/token'));
  }
}

function makeManager(fake: FakeGitHubApp, now: () => number, privateKeyPem: string, events?: unknown[]) {
  return new AppTokenManager({
    appId: '123456',
    installationId: '195392300',
    privateKeyPem,
    fetch: fake.fetch,
    now,
    onEvent: events ? (event) => events.push(event) : undefined,
  });
}

describe('v5 App authentication and secrets (C4)', () => {
  test('App JWT uses RS256, iss, iat skew and a 9 minute exp; verifies with the public key', () => {
    const keys = rsaKeyPair();
    const now = 1_700_000_000_000;
    const jwt = signAppJwt('123456', keys.privateKey, now);
    const decoded = decodeJwt(jwt);
    expect(decoded.header).toEqual({ alg: 'RS256', typ: 'JWT' });
    const nowSec = Math.floor(now / 1000);
    expect(decoded.payload.iss).toBe('123456');
    expect(decoded.payload.iat).toBe(nowSec - 60);
    expect(decoded.payload.exp).toBe(nowSec + 9 * 60);
    expect(decoded.payload.exp - decoded.payload.iat).toBe(600);
    expect(verifies(jwt, keys.publicKey)).toBe(true);

    const other = rsaKeyPair();
    expect(verifies(jwt, other.publicKey)).toBe(false);
    expect(() => signAppJwt('1', 'not a pem', now)).toThrow();
  });

  test('App permissions drift against the exact table (no Administration, no org access)', () => {
    expect(checkAppPermissions({ ...APP_PERMISSIONS })).toEqual([]);
    expect(Object.keys(APP_PERMISSIONS).sort()).toEqual(['actions', 'checks', 'contents', 'merge_queues', 'metadata', 'pull_requests', 'workflows']);
    expect(APP_PERMISSIONS.contents).toBe('write');
    expect(APP_PERMISSIONS.merge_queues).toBe('write');
    expect(APP_PERMISSIONS.workflows).toBe('write');
    expect(APP_PERMISSIONS.actions).toBe('read');
    expect(APP_PERMISSIONS.checks).toBe('read');
    expect(APP_PERMISSIONS.metadata).toBe('read');

    const missing = { ...APP_PERMISSIONS, checks: 'none' as const };
    expect(checkAppPermissions(missing)).toEqual(['permission checks must be read (found none)']);
    const wrong = { ...APP_PERMISSIONS, contents: 'read' as const };
    expect(checkAppPermissions(wrong)).toEqual(['permission contents must be write (found read)']);
    const extra = { ...APP_PERMISSIONS, administration: 'write' };
    expect(checkAppPermissions(extra)).toEqual(['permission administration must be no access (found write)']);
    expect(checkAppPermissions({ ...APP_PERMISSIONS, members: 'read' })).toEqual(['permission members must be no access (found read)']);
  });

  test('token is cached, renewed inside the 10-minute window, verified before the old token is revoked', async () => {
    const keys = rsaKeyPair();
    let now = 1_700_000_000_000;
    const fake = new FakeGitHubApp(() => now);
    const events: any[] = [];
    const manager = makeManager(fake, () => now, keys.privateKey, events);

    const t1 = await manager.getToken();
    expect(t1).toMatch(/^ghs_/);
    expect(fake.calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      'POST /app/installations/195392300/access_tokens',
      'GET /installation/repositories',
    ]);
    // Mint used a JWT signed by the App key; verify used the new installation token.
    expect(verifies(fake.calls[0]!.headers.authorization!.replace('Bearer ', ''), keys.publicKey)).toBe(true);
    expect(fake.calls[1]!.headers.authorization).toBe(`Bearer ${t1}`);
    expect(manager.state()).toMatchObject({ has_token: true, rotations: 1, revoked_old: 0, max_active: 10 });

    // Cached: no new calls while more than 10 minutes remain.
    expect(await manager.getToken()).toBe(t1);
    now += (3_600_000 - TOKEN_RENEW_WINDOW_MS - 1_000);
    expect(await manager.getToken()).toBe(t1);
    expect(fake.tokens.length).toBe(1);

    // Inside the 10-minute window: mint -> verify -> revoke old.
    now += 2_000;
    const callsBefore = fake.calls.length;
    const t2 = await manager.getToken();
    expect(t2).not.toBe(t1);
    const renewalCalls = fake.calls.slice(callsBefore).map((call) => `${call.method} ${new URL(call.url).pathname} ${call.headers.authorization}`);
    expect(renewalCalls).toEqual([
      `POST /app/installations/195392300/access_tokens Bearer ${fake.calls[callsBefore]!.headers.authorization!.replace('Bearer ', '')}`,
      `GET /installation/repositories Bearer ${t2}`,
      `DELETE /installation/token Bearer ${t1}`,
    ]);
    expect(fake.tokens.find((item) => item.token === t1)!.revoked).toBe(true);
    expect(fake.tokens.find((item) => item.token === t2)!.revoked).toBe(false);
    expect(manager.state()).toMatchObject({ rotations: 2, revoked_old: 1 });
    // Never more than one active token after each rotation (max 10 limit is never approached).
    expect(fake.tokens.filter((item) => !item.revoked).length).toBe(1);

    // A failed verification must not replace the working token or revoke it.
    now += 3_600_000;
    fake.failVerify = true;
    await expect(manager.getToken()).rejects.toThrow(/verification failed/);
    fake.failVerify = false;
    expect(fake.tokens.filter((item) => !item.revoked).map((item) => item.token)).toEqual([t2]);
    expect(manager.state()).toMatchObject({ rotations: 2, revoked_old: 1 });
  });

  test('401 before renewal renews once, retries once with the new token, never retries the rejected token', async () => {
    const keys = rsaKeyPair();
    const now = 1_700_000_000_000;
    const fake = new FakeGitHubApp(() => now);
    const manager = makeManager(fake, () => now, keys.privateKey);
    const t1 = await manager.getToken();

    fake.rejectSet.add(t1);
    const ok = await manager.apiFetch({ url: 'https://api.github.com/repos/COG-Projects/Tycoon3D', method: 'GET' });
    expect(ok.status).toBe(200);
    const t2 = fake.tokens[1]!.token;
    expect(manager.state()).toMatchObject({ rotations: 2, revoked_old: 1 });
    expect(fake.tokens[0]!.revoked).toBe(true);
    const api = fake.apiCalls();
    expect(api.map((call) => call.headers.authorization)).toEqual([`Bearer ${t1}`, `Bearer ${t2}`]);
    expect(api[1]!.headers.authorization).not.toBe(api[0]!.headers.authorization);

    // If the new token is also rejected, the call fails after exactly one retry.
    fake.rejectAll = true;
    const apiBefore = fake.apiCalls().length;
    const again = await manager.apiFetch({ url: 'https://api.github.com/repos/COG-Projects/Tycoon3D', method: 'GET' });
    expect(again.status).toBe(401);
    expect(fake.apiCalls().length - apiBefore).toBe(2);
    expect(manager.state().rotations).toBe(3);
    expect(fake.tokens.filter((item) => !item.revoked).length).toBe(1);
  });

  test('concurrent token requests share one in-flight renewal', async () => {
    const keys = rsaKeyPair();
    const now = 1_700_000_000_000;
    const fake = new FakeGitHubApp(() => now);
    fake.delayMs = 15;
    const manager = makeManager(fake, () => now, keys.privateKey);
    const tokens = await Promise.all([manager.getToken(), manager.getToken(), manager.getToken(), manager.renew('race')]);
    expect(new Set(tokens).size).toBe(1);
    expect(fake.tokens.length).toBe(1);
    expect(fake.calls.filter((call) => call.method === 'POST').length).toBe(1);
    expect(manager.state()).toMatchObject({ rotations: 1, revoked_old: 0 });
  });

  test('key rotation signs the next renewal with the new key and retires the old token', async () => {
    const keyA = rsaKeyPair();
    const keyB = rsaKeyPair();
    const now = 1_700_000_000_000;
    const fake = new FakeGitHubApp(() => now);
    const manager = makeManager(fake, () => now, keyA.privateKey);
    await manager.getToken();
    const jwtA = fake.calls[0]!.headers.authorization!.replace('Bearer ', '');
    expect(verifies(jwtA, keyA.publicKey)).toBe(true);
    expect(verifies(jwtA, keyB.publicKey)).toBe(false);

    manager.rotateKey(keyB.privateKey);
    const t2 = await manager.renew('key-rotation');
    const mintCalls = fake.calls.filter((call) => call.method === 'POST' && call.url.endsWith('/access_tokens'));
    expect(mintCalls.length).toBe(2);
    const jwtB = mintCalls[1]!.headers.authorization!.replace('Bearer ', '');
    expect(verifies(jwtB, keyB.publicKey)).toBe(true);
    expect(verifies(jwtB, keyA.publicKey)).toBe(false);
    expect(t2).not.toBe(fake.tokens[0]!.token);
    expect(fake.tokens[0]!.revoked).toBe(true);
    expect(fake.tokens.filter((item) => !item.revoked).length).toBe(1);
    expect(() => manager.rotateKey('bad key')).toThrow();
    // The current key is still key B after the rejected rotation.
    await manager.renew('after-bad-key');
    const mintCalls2 = fake.calls.filter((call) => call.method === 'POST' && call.url.endsWith('/access_tokens'));
    expect(verifies(mintCalls2[2]!.headers.authorization!.replace('Bearer ', ''), keyB.publicKey)).toBe(true);
  });

  test('revokeCurrent retires the token; state, events, and errors never contain the token or key', async () => {
    const keys = rsaKeyPair();
    const now = 1_700_000_000_000;
    const fake = new FakeGitHubApp(() => now);
    const events: any[] = [];
    const manager = makeManager(fake, () => now, keys.privateKey, events);
    const token = await manager.getToken();
    await manager.revokeCurrent();
    expect(fake.tokens[0]!.revoked).toBe(true);
    expect(manager.state().has_token).toBe(false);
    expect(fake.calls.some((call) => call.method === 'DELETE' && call.url.endsWith('/installation/token'))).toBe(true);

    const dump = JSON.stringify({ state: manager.state(), events, error: redactError(new Error(`failed with ${token}`), [token]) });
    expect(dump).not.toContain(token);
    expect(dump).not.toContain('BEGIN PRIVATE KEY');
    expect(dump).not.toContain('ghs_');
    const fresh = await manager.getToken();
    const freshDump = JSON.stringify({ state: manager.state(), events });
    expect(freshDump).not.toContain(fresh);
    expect(freshDump).not.toContain(keys.privateKey);
  });

  test('slot-token --token-file writes the token outside the repo and omits it from stdout', () => {
    const ROOT = path.resolve(import.meta.dir, '..', '..');
    const dir = tempDir('v5-token-cli-');
    const dbPath = path.join(dir, 'coordinator.db');
    const tokenFile = path.join(dir, 'slot-token');
    const run = (args: string[]) =>
      spawnSync(process.execPath, ['packages/coordinator/cli.ts', ...args], { cwd: ROOT, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000 });

    const added = run(['slot-token', 'add', '--db', dbPath, '--slot', 'agent-file', '--role', 'worker', '--token-file', tokenFile]);
    expect(added.status).toBe(0);
    const out = JSON.parse(added.stdout);
    expect(out.ok).toBe(true);
    expect(out.token).toBeUndefined();
    expect(out.token_file).toBe(tokenFile);
    expect(added.stdout).not.toMatch(/v5_[A-Za-z0-9_-]{16,}/);
    const token = readFileSync(tokenFile, 'utf8').trim();
    expect(token).toMatch(/^v5_[A-Za-z0-9_-]{43}$/);
    const c = new Coordinator({ dbPath, instanceId: 'token-file-test' });
    try {
      expect(c.authenticate(token)?.id).toBe('agent-file');
    } finally {
      c.close();
    }

    // A token file inside the repository is refused and nothing is written.
    const inside = path.join(ROOT, 'slot-token.tmp');
    const refused = run(['slot-token', 'add', '--db', dbPath, '--slot', 'agent-bad', '--role', 'worker', '--token-file', inside]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('outside the repository');
    expect(existsSync(inside)).toBe(false);
  });

  test('slot tokens are 256-bit random and redaction strips tokens, keys, JWTs, and secrets from logs', () => {
    const a = generateSlotToken();
    const b = generateSlotToken();
    expect(a).toMatch(/^v5_[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(Buffer.from(a.slice(3), 'base64url').length).toBe(32);

    const pem = rsaKeyPair().privateKey;
    const jwt = signAppJwt('1', pem, 1_700_000_000_000);
    const sample = `Authorization: Bearer ${a}\nkey:\n${pem}\njwt=${jwt}\ntoken: ghs_${'a'.repeat(24)}\npassword: hunter2`;
    const redacted = redactSecrets(sample, [a]);
    expect(redacted).not.toContain(a);
    expect(redacted).not.toContain('BEGIN PRIVATE KEY');
    expect(redacted).not.toContain(jwt);
    expect(redacted).not.toContain(`ghs_${'a'.repeat(24)}`);
    expect(redacted).not.toContain('hunter2');
    expect(redacted).toContain(REDACTED);

    const cleaned = sanitizeValue({ authorization: `Bearer ${a}`, token: a, nested: { privateKeyPem: pem, note: `see ${a}` } }, [a]) as any;
    expect(cleaned.authorization).toBe(REDACTED);
    expect(cleaned.token).toBe(REDACTED);
    expect(cleaned.nested.privateKeyPem).toBe(REDACTED);
    expect(cleaned.nested.note).not.toContain(a);
    const err = redactError(Object.assign(new Error(`bad ${jwt}`), { code: 'UNAUTHORIZED' }), [pem]);
    expect(err.message).not.toContain(jwt);
    expect(err.code).toBe('UNAUTHORIZED');
  });
});
