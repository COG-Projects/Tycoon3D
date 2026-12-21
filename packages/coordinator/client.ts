// Fail-closed v5 client (C4): strict config, protocol check, TLS required for
// non-loopback, and no local fallback. Missing config or a wrong protocol stops
// the client; the client never writes local files or state.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PROTOCOL_VERSION } from './contract';
import { isLoopbackHost } from './host';
import { redactSecrets } from './redact';

export class ClientConfigError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ClientConfigError';
    this.code = code;
  }
}

export interface ClientConfig {
  protocol: string;
  base_url: string;
  slot_token: string;
  slot_id?: string;
  /** PEM certificate file to trust (LAN self-signed HTTPS). */
  ca_file?: string;
}

export interface ClientConfigDeps {
  readFile?: (filePath: string) => string;
}

function normalizeBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) throw new ClientConfigError('INVALID_CONFIG', 'base_url is required');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ClientConfigError('INVALID_CONFIG', 'base_url must be a valid URL');
  }
  if (url.username || url.password) throw new ClientConfigError('INVALID_CONFIG', 'base_url must not contain credentials');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw new ClientConfigError('TLS_REQUIRED', 'base_url must use https (plain http only on loopback)');
  }
  if (url.search || url.hash) throw new ClientConfigError('INVALID_CONFIG', 'base_url must not contain a query or fragment');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** Validate a client config object. Wrong protocol fails closed. */
export function parseClientConfig(raw: unknown, baseDir?: string): ClientConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ClientConfigError('INVALID_CONFIG', 'client config must be a JSON object');
  }
  const data = raw as Record<string, unknown>;
  if (data.protocol !== PROTOCOL_VERSION) {
    throw new ClientConfigError(
      'PROTOCOL_MISMATCH',
      `client protocol ${String(data.protocol)} does not match coordinator protocol ${PROTOCOL_VERSION}`,
    );
  }
  const token = data.slot_token;
  if (typeof token !== 'string' || !/^v5_[A-Za-z0-9_-]{20,}$/.test(token)) {
    throw new ClientConfigError('INVALID_TOKEN', 'slot_token must be a v5 slot token');
  }
  const config: ClientConfig = {
    protocol: PROTOCOL_VERSION,
    base_url: normalizeBaseUrl(data.base_url),
    slot_token: token,
  };
  if (typeof data.slot_id === 'string' && data.slot_id.length > 0) config.slot_id = data.slot_id;
  if (data.ca_file !== undefined) {
    if (typeof data.ca_file !== 'string' || data.ca_file.trim().length === 0) {
      throw new ClientConfigError('INVALID_CONFIG', 'ca_file must be a non-empty path string');
    }
    config.ca_file = baseDir ? path.resolve(baseDir, data.ca_file) : data.ca_file;
  }
  return config;
}

/** Load client config from disk. A missing file stops the client (no local fallback). */
export function loadClientConfig(filePath: string, deps: ClientConfigDeps = {}): ClientConfig {
  if (!filePath) throw new ClientConfigError('NO_CONFIG', 'client config path is required; no local fallback exists');
  const read = deps.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  let text: string;
  try {
    text = read(filePath);
  } catch {
    throw new ClientConfigError('NO_CONFIG', `client config not found: ${filePath}; join the coordinator first (no local fallback)`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ClientConfigError('INVALID_CONFIG', 'client config is not valid JSON');
  }
  return parseClientConfig(parsed, path.dirname(path.resolve(filePath)));
}

/** Load client config from V5_CONFIG (fail closed when unset). */
export function loadClientConfigFromEnv(env: Record<string, string | undefined> = process.env, deps: ClientConfigDeps = {}): ClientConfig {
  const filePath = env.V5_CONFIG;
  if (!filePath) throw new ClientConfigError('NO_CONFIG', 'V5_CONFIG is not set; no local fallback exists');
  return loadClientConfig(filePath, deps);
}

export type ClientRequestInit = RequestInit & { tls?: { ca?: string } };

export interface ClientDeps {
  fetch?: (url: string, init: ClientRequestInit) => Promise<Response>;
}

export interface RequestOptions {
  body?: unknown;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export interface PushBundleInput {
  bundle: Uint8Array;
  baseSha: string;
  headSha: string;
}

/** Coordinator API client. Every mutation carries the protocol header, the slot token, and an Idempotency-Key. */
export class CoordinatorClient {
  readonly config: ClientConfig;
  private readonly fetchImpl: (url: string, init: ClientRequestInit) => Promise<Response>;
  private readonly caPem: string | null;

  constructor(config: unknown, deps: ClientDeps = {}) {
    const parsed = parseClientConfig(config);
    this.config = parsed;
    this.fetchImpl = deps.fetch ?? ((url, init) => fetch(url, init));
    if (parsed.ca_file) {
      let caPem: string;
      try {
        caPem = readFileSync(path.resolve(parsed.ca_file), 'utf8');
      } catch {
        throw new ClientConfigError('CA_NOT_FOUND', `TLS CA file not found: ${parsed.ca_file}`);
      }
      if (!caPem.includes('BEGIN CERTIFICATE')) {
        throw new ClientConfigError('CA_INVALID', `TLS CA file is not a PEM certificate: ${parsed.ca_file}`);
      }
      this.caPem = caPem;
    } else {
      this.caPem = null;
    }
  }

  private async request(method: string, route: string, options: RequestOptions = {}): Promise<any> {
    const headers: Record<string, string> = {
      'x-v5-protocol': this.config.protocol,
      authorization: `Bearer ${this.config.slot_token}`,
      accept: 'application/json',
      ...options.headers,
    };
    let body: BodyInit | undefined;
    if (options.body instanceof Uint8Array) {
      headers['content-type'] = 'application/octet-stream';
      body = options.body as unknown as BodyInit;
    } else if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    if (method !== 'GET' && method !== 'HEAD') {
      headers['idempotency-key'] = options.idempotencyKey ?? randomUUID();
    }
    const init: ClientRequestInit = { method, headers, body };
    if (options.signal) init.signal = options.signal;
    if (this.caPem) init.tls = { ca: this.caPem };
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.base_url}${route}`, init);
    } catch {
      if (options.signal?.aborted) throw new ClientConfigError('ABORTED', 'request aborted');
      throw new ClientConfigError('NETWORK', 'coordinator unreachable; no local fallback exists');
    }
    let parsed: any = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    if (!response.ok || !parsed || parsed.ok !== true) {
      const fallbackCode = response.status === 426 ? 'PROTOCOL_MISMATCH' : 'HTTP_ERROR';
      const code = String(parsed?.error?.code ?? fallbackCode);
      const message = redactSecrets(String(parsed?.error?.message ?? `coordinator returned HTTP ${response.status}`), [this.config.slot_token]);
      throw new ClientConfigError(code, message);
    }
    return parsed.result;
  }

  async health(): Promise<any> {
    return this.request('GET', '/v5/health');
  }

  async status(): Promise<any> {
    return this.request('GET', '/v5/status');
  }

  async slotHeartbeat(idempotencyKey?: string): Promise<any> {
    return this.request('POST', '/v5/slots/heartbeat', { body: {}, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async waitEvents(cursor = 0, timeoutMs = 25_000, opts: { claimable?: boolean; signal?: AbortSignal } = {}): Promise<any> {
    const claimable = opts.claimable === false ? '&claimable=0' : '';
    return this.request('GET', `/v5/wait?cursor=${encodeURIComponent(String(cursor))}&timeout_ms=${encodeURIComponent(String(timeoutMs))}${claimable}`, {
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  }

  async claimCard(cardId: string, idempotencyKey?: string): Promise<any> {
    return this.request('POST', '/v5/claims', { body: { card_id: cardId }, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async heartbeatClaim(claimId: number, idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/claims/${claimId}/heartbeat`, { body: {}, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async releaseClaim(claimId: number, idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/claims/${claimId}/release`, { body: {}, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async expandScope(claimId: number, scope: string[], idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/claims/${claimId}/scope`, { body: { scope }, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async pushBundle(claimId: number, input: PushBundleInput, idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/claims/${claimId}/push`, {
      body: input.bundle,
      headers: { 'x-base-sha': input.baseSha, 'x-head-sha': input.headSha },
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  async submitClaim(claimId: number, input: { head_sha: string; title?: string; body?: string; base_branch?: string }, idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/claims/${claimId}/submit`, { body: input, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async claimReview(input: { card_id?: string; takeover?: boolean } = {}, idempotencyKey?: string): Promise<any> {
    return this.request('POST', '/v5/reviews/claim', { body: input, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async getReviewPacket(reviewId: number): Promise<any> {
    return this.request('GET', `/v5/reviews/${reviewId}/packet`);
  }

  async heartbeatReview(reviewId: number, idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/reviews/${reviewId}/heartbeat`, { body: {}, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async approveReview(reviewId: number, input: { head_sha: string; scope_digest: string; manifest_digest: string }, idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/reviews/${reviewId}/approve`, { body: input, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async requestChangesReview(reviewId: number, input: { note?: string }, idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/reviews/${reviewId}/request-changes`, { body: input, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  // Reviewer pool work (reviewer slots only).
  async poolReport(): Promise<any> {
    return this.request('GET', '/v5/pool/report');
  }

  async listDrafts(opts: { state?: string; card_id?: string } = {}): Promise<any> {
    const query = new URLSearchParams();
    if (opts.state) query.set('state', opts.state);
    if (opts.card_id) query.set('card_id', opts.card_id);
    const suffix = query.toString();
    return this.request('GET', `/v5/pool/drafts${suffix ? `?${suffix}` : ''}`);
  }

  async getDraft(draftId: number): Promise<any> {
    return this.request('GET', `/v5/pool/drafts/${draftId}`);
  }

  async proposeCard(input: Record<string, unknown>, idempotencyKey?: string): Promise<any> {
    return this.request('POST', '/v5/pool/drafts/propose', { body: input, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async approveDraft(draftId: number, input: { note?: string } = {}, idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/pool/drafts/${draftId}/approve`, { body: input, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async rejectDraft(draftId: number, input: { note?: string } = {}, idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/pool/drafts/${draftId}/reject`, { body: input, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async withdrawDraft(draftId: number, idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/pool/drafts/${draftId}/withdraw`, { body: {}, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async splitCard(cardId: string, input: { drafts: unknown[]; note?: string }, idempotencyKey?: string): Promise<any> {
    return this.request('POST', `/v5/pool/cards/${encodeURIComponent(cardId)}/split`, { body: input, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async auditAccepted(input: { card_id: string; verdict: string; note: string; follow_up?: Record<string, unknown> }, idempotencyKey?: string): Promise<any> {
    return this.request('POST', '/v5/pool/audits', { body: input, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async requestPoolSync(idempotencyKey?: string): Promise<any> {
    return this.request('POST', '/v5/pool/sync', { body: {}, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }
}

/** Build a client from a config file. Fails closed when the file is missing. */
export function createClientFromFile(filePath: string, deps: ClientConfigDeps & ClientDeps = {}): CoordinatorClient {
  return new CoordinatorClient(loadClientConfig(filePath, deps), deps);
}
