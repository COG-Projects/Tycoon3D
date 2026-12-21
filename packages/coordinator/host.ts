// Coordinator host hardening (C4): TLS required for non-loopback binds, per-source
// failed-auth backoff (10/min then 429; alert after 20; no global lockout), and
// redacted request logging. Plain HTTP is allowed on loopback only.

import { readFileSync } from 'node:fs';
import { redactSecrets } from './redact';
import { createApp } from './server';
import type { Coordinator } from './core';

export function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

export interface HostTlsConfig {
  certFile?: string;
  keyFile?: string;
  cert?: string;
  key?: string;
}

export interface HostConfig {
  host: string;
  port: number;
  tls?: HostTlsConfig;
}

export interface ValidatedHostConfig {
  host: string;
  port: number;
  tlsRequired: boolean;
  tls: boolean;
}

/** Validate the bind config. Non-loopback hosts require TLS cert and key. */
export function validateHostConfig(config: HostConfig): ValidatedHostConfig {
  if (typeof config.host !== 'string' || config.host.length === 0 || /[\s/]/.test(config.host)) {
    throw new Error('host must be a non-empty hostname or IP address');
  }
  if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) {
    throw new Error('port must be 0..65535');
  }
  const loopback = isLoopbackHost(config.host);
  const hasTlsMaterial = Boolean(
    config.tls && ((config.tls.certFile && config.tls.keyFile) || (config.tls.cert && config.tls.key)),
  );
  if (config.tls && !hasTlsMaterial) throw new Error('tls needs cert/key or certFile/keyFile');
  if (!loopback && !hasTlsMaterial) {
    throw new Error('plain HTTP is only allowed on loopback; non-loopback hosts require TLS (cert and key) or a private VPN');
  }
  return { host: config.host, port: config.port, tlsRequired: !loopback, tls: hasTlsMaterial };
}

export interface AuthBackoffOptions {
  windowMs?: number;
  maxFailures?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  alertAfter?: number;
  now?: () => number;
  onAlert?: (info: { source: string; failures: number; blocked_until: number }) => void;
}

interface SourceState {
  window_start: number;
  failures: number;
  consecutive: number;
  blocked_until: number;
  backoff_ms: number;
  alerted: boolean;
}

export type AuthCheck = { allowed: true } | { allowed: false; status: 429; retry_after_ms: number; retryAfterSec: number };

/** Per-source failed-auth limiter: 10/min then exponential 429 backoff; alert at 20. */
export class AuthBackoff {
  readonly windowMs: number;
  readonly maxFailures: number;
  readonly baseBackoffMs: number;
  readonly maxBackoffMs: number;
  readonly alertAfter: number;
  private readonly now: () => number;
  private readonly onAlert?: AuthBackoffOptions['onAlert'];
  private readonly sources = new Map<string, SourceState>();

  constructor(options: AuthBackoffOptions = {}) {
    this.windowMs = options.windowMs ?? 60_000;
    this.maxFailures = options.maxFailures ?? 10;
    this.baseBackoffMs = options.baseBackoffMs ?? 60_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 15 * 60_000;
    this.alertAfter = options.alertAfter ?? 20;
    this.now = options.now ?? (() => Date.now());
    this.onAlert = options.onAlert;
  }

  check(source: string): AuthCheck {
    const nowV = this.now();
    const state = this.sources.get(source);
    if (!state) return { allowed: true };
    if (state.blocked_until > nowV) {
      const ms = state.blocked_until - nowV;
      return { allowed: false, status: 429, retry_after_ms: ms, retryAfterSec: Math.ceil(ms / 1000) };
    }
    if (state.blocked_until !== 0) {
      // Backoff ended: start a fresh window for this source.
      state.blocked_until = 0;
      state.window_start = nowV;
      state.failures = 0;
    }
    if (nowV - state.window_start > this.windowMs) {
      state.window_start = nowV;
      state.failures = 0;
    }
    return { allowed: true };
  }

  recordFailure(source: string): { failures: number; blocked: boolean; retry_after_ms: number; alert: boolean } {
    const nowV = this.now();
    let state = this.sources.get(source);
    if (!state) {
      state = {
        window_start: nowV,
        failures: 0,
        consecutive: 0,
        blocked_until: 0,
        backoff_ms: this.baseBackoffMs,
        alerted: false,
      };
      this.sources.set(source, state);
    }
    if (nowV - state.window_start > this.windowMs) {
      state.window_start = nowV;
      state.failures = 0;
    }
    state.failures += 1;
    state.consecutive += 1;
    let blocked = false;
    let retry = 0;
    if (state.failures >= this.maxFailures) {
      state.blocked_until = nowV + state.backoff_ms;
      retry = state.backoff_ms;
      state.backoff_ms = Math.min(this.maxBackoffMs, state.backoff_ms * 2);
      state.window_start = nowV;
      state.failures = 0;
      blocked = true;
    }
    let alert = false;
    if (state.consecutive >= this.alertAfter && !state.alerted) {
      state.alerted = true;
      alert = true;
      try {
        this.onAlert?.({ source, failures: state.consecutive, blocked_until: state.blocked_until });
      } catch {
        // Alert callbacks must not break request handling.
      }
    }
    return { failures: state.failures, blocked, retry_after_ms: retry, alert };
  }

  recordSuccess(source: string): void {
    const state = this.sources.get(source);
    if (!state) return;
    state.failures = 0;
    state.consecutive = 0;
    state.backoff_ms = this.baseBackoffMs;
    state.alerted = false;
    state.blocked_until = 0;
    state.window_start = this.now();
  }

  state(source: string): { failures: number; consecutive: number; blocked_until: number; alerted: boolean } | null {
    const state = this.sources.get(source);
    if (!state) return null;
    return { failures: state.failures, consecutive: state.consecutive, blocked_until: state.blocked_until, alerted: state.alerted };
  }
}

export interface HardenedHostOptions {
  sourceOf?: (request: Request) => string;
  backoff?: AuthBackoff;
  logger?: (line: string) => void;
  secrets?: readonly string[];
}

export interface HardenedHost {
  fetch: (request: Request) => Promise<Response>;
  backoff: AuthBackoff;
}

/** Wrap the coordinator app with per-source auth backoff and redacted logs. */
export function createHardenedHost(coordinator: Coordinator, options: HardenedHostOptions = {}): HardenedHost {
  const app = createApp(coordinator);
  const backoff = options.backoff ?? new AuthBackoff();
  const logger = options.logger;
  const secrets = options.secrets ?? [];

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const source = options.sourceOf ? options.sourceOf(request) : 'local';
    const gate = backoff.check(source);
    if (!gate.allowed) {
      logger?.(redactSecrets(`${request.method} ${url.pathname} 429 source=${source}`, secrets));
      return new Response(
        JSON.stringify({ ok: false, error: { code: 'RATE_LIMITED', message: 'too many failed auth attempts', retry_after_ms: gate.retry_after_ms } }),
        {
          status: 429,
          headers: { 'content-type': 'application/json; charset=utf-8', 'retry-after': String(gate.retryAfterSec) },
        },
      );
    }
    const response = await app.fetch(request);
    if (response.status === 401) backoff.recordFailure(source);
    else if (response.status < 400) backoff.recordSuccess(source);
    logger?.(redactSecrets(`${request.method} ${url.pathname} ${response.status} source=${source}`, secrets));
    return response;
  }

  return { fetch: handle, backoff };
}

export interface StartedHost {
  url: string;
  port: number;
  stop: () => void;
  backoff: AuthBackoff;
}

/** Start the hardened host. Loopback may use plain HTTP; other binds need TLS. */
export function startHardenedServer(coordinator: Coordinator, config: HostConfig, options: HardenedHostOptions = {}): StartedHost {
  const validated = validateHostConfig(config);
  const host = createHardenedHost(coordinator, options);
  let tls: { cert: string | Buffer; key: string | Buffer } | undefined;
  if (validated.tls && config.tls) {
    const t = config.tls;
    tls = {
      cert: t.cert ?? readFileSync(t.certFile!),
      key: t.key ?? readFileSync(t.keyFile!),
    };
  }
  const server = Bun.serve({
    hostname: validated.host,
    port: validated.port,
    fetch: host.fetch,
    // Long-poll /v5/wait requests can be held for 25 s; Bun's default 10 s
    // idle timeout would cut them off and clients would report NETWORK.
    idleTimeout: 60,
    ...(tls ? { tls } : {}),
  });
  const scheme = validated.tls ? 'https' : 'http';
  return {
    url: `${scheme}://${validated.host}:${server.port}`,
    port: server.port ?? validated.port,
    stop: () => server.stop(true),
    backoff: host.backoff,
  };
}
