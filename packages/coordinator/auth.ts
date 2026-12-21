// App authentication (C4): RS256 App JWT, installation token cache, renew
// before expiry, verify-then-revoke, 401 renew-once rule, key rotation, slot
// token helpers. The token lives in memory only; no event/state/log carries it.

import { createPrivateKey, createSign, randomBytes } from 'node:crypto';
import { sanitizeValue } from './redact';

/** Exact App permissions (PLAN 5.2). Everything not listed here is no access. */
export const APP_PERMISSIONS: Readonly<Record<string, 'read' | 'write'>> = Object.freeze({
  actions: 'read',
  checks: 'read',
  contents: 'write',
  merge_queues: 'write',
  metadata: 'read',
  pull_requests: 'write',
  workflows: 'write',
});

export const JWT_LIFETIME_SEC = 9 * 60;
export const JWT_IAT_SKEW_SEC = 60;
export const TOKEN_RENEW_WINDOW_MS = 10 * 60 * 1000;
export const TOKEN_MAX_ACTIVE = 10;
export const SLOT_TOKEN_BYTES = 32;
export const GITHUB_API_BASE = 'https://api.github.com';

export function generateSlotToken(): string {
  return `v5_${randomBytes(SLOT_TOKEN_BYTES).toString('base64url')}`;
}

/** Compare actual App permissions with the exact table. Returns drift lines. */
export function checkAppPermissions(actual: Readonly<Record<string, string | null | undefined>>): string[] {
  const drift: string[] = [];
  for (const [key, expected] of Object.entries(APP_PERMISSIONS)) {
    const value = actual[key] ?? 'none';
    if (value !== expected) drift.push(`permission ${key} must be ${expected} (found ${value})`);
  }
  for (const [key, value] of Object.entries(actual)) {
    if (!(key in APP_PERMISSIONS) && value && value !== 'none') {
      drift.push(`permission ${key} must be no access (found ${value})`);
    }
  }
  return drift;
}

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

/** Build a GitHub App JWT (RS256, iss = App ID, iat = now - 60s, exp = now + 9 min). */
export function signAppJwt(appId: string | number, privateKeyPem: string, nowMs: number): string {
  createPrivateKey(privateKeyPem); // validate the key early; it never leaves this function
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const iat = Math.floor(nowMs / 1000) - JWT_IAT_SKEW_SEC;
  const payload = base64url(JSON.stringify({ iat, exp: iat + JWT_IAT_SKEW_SEC + JWT_LIFETIME_SEC, iss: String(appId) }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  return `${header}.${payload}.${signer.sign(privateKeyPem).toString('base64url')}`;
}

export interface AuthHttpRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export interface AuthHttpResponse {
  status: number;
  json: () => Promise<any>;
  text?: () => Promise<string>;
}

export type AuthFetch = (request: AuthHttpRequest) => Promise<AuthHttpResponse>;

export function defaultAuthFetch(): AuthFetch {
  return async (request) => {
    const response = await fetch(request.url, { method: request.method, headers: request.headers, body: request.body });
    return {
      status: response.status,
      json: () => response.json().catch(() => null),
      text: () => response.text(),
    };
  };
}

export interface AppAuthOptions {
  appId: string | number;
  installationId: string | number;
  privateKeyPem: string;
  fetch?: AuthFetch;
  now?: () => number;
  baseUrl?: string;
  /** Receives sanitized events only (never the token or key). */
  onEvent?: (event: Record<string, unknown>) => void;
}

export interface AppTokenState {
  has_token: boolean;
  expires_at: number;
  expires_in_ms: number;
  rotations: number;
  revoked_old: number;
  max_active: number;
}

export class AppTokenManager {
  private readonly appId: string | number;
  private readonly installationId: string | number;
  private privateKeyPem: string;
  private readonly fetchImpl: AuthFetch;
  private readonly now: () => number;
  private readonly baseUrl: string;
  private readonly onEvent?: (event: Record<string, unknown>) => void;
  private token: string | null = null;
  private expiresAt = 0;
  private inflight: Promise<string> | null = null;
  private rotations = 0;
  private revokedOld = 0;

  constructor(options: AppAuthOptions) {
    createPrivateKey(options.privateKeyPem);
    this.appId = options.appId;
    this.installationId = options.installationId;
    this.privateKeyPem = options.privateKeyPem;
    this.fetchImpl = options.fetch ?? defaultAuthFetch();
    this.now = options.now ?? (() => Date.now());
    this.baseUrl = options.baseUrl ?? GITHUB_API_BASE;
    this.onEvent = options.onEvent;
  }

  private emit(event: Record<string, unknown>): void {
    if (!this.onEvent) return;
    try {
      this.onEvent(sanitizeValue(event) as Record<string, unknown>);
    } catch {
      // Logging must never break token handling.
    }
  }

  private jwtHeaders(jwt: string): Record<string, string> {
    return { authorization: `Bearer ${jwt}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  }

  private tokenHeaders(token: string): Record<string, string> {
    return { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  }

  /** Return a cached token, or renew when missing or within the 10-minute window. */
  getToken(): Promise<string> {
    const nowV = this.now();
    if (this.token && this.expiresAt - nowV > TOKEN_RENEW_WINDOW_MS) return Promise.resolve(this.token);
    return this.renew(this.token ? 'expiring' : 'initial');
  }

  /** Mint a new token (single-flight), verify it, then revoke the old one. */
  renew(reason: string): Promise<string> {
    if (this.inflight) return this.inflight;
    const run = this.doRenew(reason).finally(() => {
      this.inflight = null;
    });
    this.inflight = run;
    return run;
  }

  private async doRenew(reason: string): Promise<string> {
    const old = this.token;
    const jwt = signAppJwt(this.appId, this.privateKeyPem, this.now());
    const minted = await this.fetchImpl({
      url: `${this.baseUrl}/app/installations/${this.installationId}/access_tokens`,
      method: 'POST',
      headers: this.jwtHeaders(jwt),
    });
    if (minted.status !== 201 && minted.status !== 200) {
      throw new Error(`installation token mint failed with status ${minted.status}`);
    }
    const data = await minted.json();
    const token = typeof data?.token === 'string' ? data.token : '';
    const expMs = Date.parse(String(data?.expires_at ?? ''));
    if (!token || !Number.isFinite(expMs)) throw new Error('installation token response missing token or expires_at');

    // Verify the new token works before the old one is revoked.
    const verify = await this.fetchImpl({
      url: `${this.baseUrl}/installation/repositories?per_page=1`,
      method: 'GET',
      headers: this.tokenHeaders(token),
    });
    if (verify.status < 200 || verify.status >= 300) {
      // Do not leave an unverified token active; the working token stays in use.
      await this.revokeToken(token, 'unverified', false);
      throw new Error(`new installation token verification failed with status ${verify.status}`);
    }

    this.token = token;
    this.expiresAt = expMs;
    this.rotations += 1;
    if (old && old !== token) await this.revokeToken(old, 'replaced');
    this.emit({ type: 'app_token.renewed', reason, rotations: this.rotations, expires_at: this.expiresAt });
    return token;
  }

  private async revokeToken(token: string, reason: string, countAsReplacement = true): Promise<void> {
    try {
      const res = await this.fetchImpl({
        url: `${this.baseUrl}/installation/token`,
        method: 'DELETE',
        headers: this.tokenHeaders(token),
      });
      if (res.status === 200 || res.status === 204 || res.status === 404) {
        if (countAsReplacement) this.revokedOld += 1;
        this.emit({ type: 'app_token.revoked', reason, status: res.status });
      } else {
        this.emit({ type: 'app_token.revoke_failed', reason, status: res.status });
      }
    } catch {
      this.emit({ type: 'app_token.revoke_failed', reason, status: 0 });
    }
  }

  /**
   * Call the GitHub API with the installation token. On a 401, renew once,
   * retry the request once with the new token, then revoke the old one. Never
   * retry with the same rejected token.
   */
  async apiFetch(request: { url: string; method?: string; headers?: Record<string, string>; body?: string }): Promise<AuthHttpResponse> {
    const method = request.method ?? 'GET';
    const token = await this.getToken();
    const first = await this.fetchImpl({
      url: request.url,
      method,
      headers: { ...request.headers, ...this.tokenHeaders(token) },
      ...(request.body !== undefined ? { body: request.body } : {}),
    });
    if (first.status !== 401) return first;
    const fresh = await this.renew('unauthorized');
    if (fresh === token) throw new Error('installation token renewal returned the rejected token');
    return this.fetchImpl({
      url: request.url,
      method,
      headers: { ...request.headers, ...this.tokenHeaders(fresh) },
      ...(request.body !== undefined ? { body: request.body } : {}),
    });
  }

  /** Replace the App private key; the next renewal signs with the new key. */
  rotateKey(newPrivateKeyPem: string): { rotated: true } {
    createPrivateKey(newPrivateKeyPem);
    this.privateKeyPem = newPrivateKeyPem;
    this.emit({ type: 'app_key.rotated' });
    return { rotated: true };
  }

  /** Revoke the current token (shutdown / credential retirement). */
  async revokeCurrent(): Promise<void> {
    const current = this.token;
    this.token = null;
    this.expiresAt = 0;
    if (current) await this.revokeToken(current, 'retired');
  }

  /** Safe state summary; never includes the token or key. */
  state(): AppTokenState {
    return {
      has_token: Boolean(this.token),
      expires_at: this.expiresAt,
      expires_in_ms: Math.max(0, this.expiresAt - this.now()),
      rotations: this.rotations,
      revoked_old: this.revokedOld,
      max_active: TOKEN_MAX_ACTIVE,
    };
  }
}
