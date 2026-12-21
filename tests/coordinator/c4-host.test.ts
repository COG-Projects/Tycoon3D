import { describe, expect, test } from 'bun:test';
import { AuthBackoff, createHardenedHost, isLoopbackHost, startHardenedServer, validateHostConfig } from '../../packages/coordinator/host';
import { makeEnv, seedManifest, tempDir } from './helpers';

describe('v5 coordinator host hardening: TLS, auth backoff, redacted logs (C4)', () => {
  test('host config: plain HTTP only on loopback; non-loopback binds require TLS material', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('0.0.0.0')).toBe(false);
    expect(isLoopbackHost('192.168.1.20')).toBe(false);

    expect(validateHostConfig({ host: '127.0.0.1', port: 5185 })).toEqual({ host: '127.0.0.1', port: 5185, tlsRequired: false, tls: false });
    expect(validateHostConfig({ host: 'localhost', port: 0 })).toMatchObject({ tlsRequired: false, tls: false });
    expect(() => validateHostConfig({ host: '0.0.0.0', port: 5185 })).toThrow(/non-loopback hosts require TLS/);
    expect(() => validateHostConfig({ host: '192.168.1.20', port: 5185 })).toThrow(/non-loopback hosts require TLS/);
    expect(validateHostConfig({ host: '192.168.1.20', port: 5185, tls: { cert: 'CERT', key: 'KEY' } })).toEqual({
      host: '192.168.1.20',
      port: 5185,
      tlsRequired: true,
      tls: true,
    });
    expect(validateHostConfig({ host: '0.0.0.0', port: 5185, tls: { certFile: 'cert.pem', keyFile: 'key.pem' } })).toMatchObject({ tls: true });
    expect(() => validateHostConfig({ host: '192.168.1.20', port: 5185, tls: { cert: 'CERT' } })).toThrow(/tls needs cert\/key/);
    expect(() => validateHostConfig({ host: '127.0.0.1', port: 70000 })).toThrow(/port must be 0\.\.65535/);
    expect(() => validateHostConfig({ host: 'http://x', port: 1 })).toThrow(/host must be/);
    expect(() => validateHostConfig({ host: '', port: 1 })).toThrow(/host must be/);
  });

  test('failed auth is limited per source: 10/min then 429 backoff, alert after 20, no global lockout', () => {
    let now = 1_700_000_000_000;
    const alerts: Array<{ source: string; failures: number }> = [];
    const backoff = new AuthBackoff({ now: () => now, onAlert: (info) => alerts.push({ source: info.source, failures: info.failures }) });

    for (let i = 0; i < 9; i += 1) {
      expect(backoff.recordFailure('10.0.0.7').blocked).toBe(false);
      expect(backoff.check('10.0.0.7').allowed).toBe(true);
    }
    const tenth = backoff.recordFailure('10.0.0.7');
    expect(tenth.blocked).toBe(true);
    expect(tenth.retry_after_ms).toBe(60_000);
    expect(tenth.alert).toBe(false);

    const blocked = backoff.check('10.0.0.7');
    expect(blocked).toEqual({ allowed: false, status: 429, retry_after_ms: 60_000, retryAfterSec: 60 });
    // No global lockout: another source is unaffected.
    expect(backoff.check('10.0.0.8').allowed).toBe(true);
    expect(backoff.recordFailure('10.0.0.8').blocked).toBe(false);

    // Backoff expires after 60s; the next 10 failures in the window block for 120s.
    now += 60_000;
    expect(backoff.check('10.0.0.7').allowed).toBe(true);
    let last = backoff.recordFailure('10.0.0.7');
    for (let i = 0; i < 9; i += 1) last = backoff.recordFailure('10.0.0.7');
    expect(last.blocked).toBe(true);
    expect(last.retry_after_ms).toBe(120_000);
    expect(last.alert).toBe(true);
    expect(alerts).toEqual([{ source: '10.0.0.7', failures: 20 }]);

    // The alert fires once per streak; success resets failures, streak, and backoff.
    now += 120_000;
    for (let i = 0; i < 10; i += 1) last = backoff.recordFailure('10.0.0.7');
    expect(last.alert).toBe(false);
    expect(alerts.length).toBe(1);
    backoff.recordSuccess('10.0.0.7');
    expect(backoff.state('10.0.0.7')).toMatchObject({ failures: 0, consecutive: 0, alerted: false });
    for (let i = 0; i < 9; i += 1) expect(backoff.recordFailure('10.0.0.7').blocked).toBe(false);
    expect(backoff.check('10.0.0.7').allowed).toBe(true);
  });

  test('hardened loopback host serves health, backs off failed auth with 429, and logs redacted lines', async () => {
    const env = makeEnv();
    seedManifest(env.c);
    const workerToken = env.c.addSlot({ id: 'agent-host', role: 'worker' }).token;
    const logs: string[] = [];
    const host = startHardenedServer(
      env.c,
      { host: '127.0.0.1', port: 0 },
      {
        sourceOf: (request) => request.headers.get('x-test-source') ?? 'local',
        logger: (line) => logs.push(line),
        secrets: [workerToken],
      },
    );
    try {
      expect(host.url.startsWith('http://127.0.0.1:')).toBe(true);
      const health = await fetch(`${host.url}/v5/health`);
      expect(health.status).toBe(200);

      // Protocol mismatch is not an auth failure and does not count toward backoff.
      for (let i = 0; i < 12; i += 1) {
        const res = await fetch(`${host.url}/v5/claims`, {
          method: 'POST',
          headers: { 'x-v5-protocol': '4.0', 'x-test-source': 'proto', 'idempotency-key': `p-${i}`, 'content-type': 'application/json' },
          body: JSON.stringify({ card_id: 'X-1' }),
        });
        expect(res.status).toBe(426);
      }
      expect(host.backoff.state('proto')).toBeNull();

      // 10 failed auth attempts from one source then 429 with Retry-After.
      const attempt = (source: string, token: string) =>
        fetch(`${host.url}/v5/claims`, {
          method: 'POST',
          headers: {
            'x-v5-protocol': '5.0',
            authorization: `Bearer ${token}`,
            'x-test-source': source,
            'idempotency-key': `k-${Math.random()}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ card_id: 'X-1' }),
        });
      for (let i = 0; i < 10; i += 1) {
        const res = await attempt('10.9.9.9', `v5_wrong_token_${'x'.repeat(24)}`);
        expect(res.status).toBe(401);
      }
      const limited = await attempt('10.9.9.9', workerToken);
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
      const body = await limited.json();
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe('RATE_LIMITED');

      // Another source is not locked out by the first source's failures.
      const other = await attempt('10.9.9.10', `v5_wrong_token_${'y'.repeat(24)}`);
      expect(other.status).toBe(401);

      // Successful requests with a valid token reset the source's failure streak.
      const good = await attempt('local', workerToken);
      expect(good.status).toBe(404); // valid auth reaches routing; route name is checked after auth
      expect(host.backoff.state('local')).toBeNull();

      const joined = logs.join('\n');
      expect(joined).toContain('POST /v5/claims 429');
      expect(joined).not.toContain(workerToken);
      expect(joined).not.toContain('x'.repeat(24));
    } finally {
      host.stop();
      env.close();
    }
  });

  test('createHardenedHost wraps the app directly with a 429 gate before auth', async () => {
    const env = makeEnv();
    seedManifest(env.c);
    const workerToken = env.c.addSlot({ id: 'agent-wrap', role: 'worker' }).token;
    const wrapped = createHardenedHost(env.c, { sourceOf: () => 'unit' });
    const bad = () =>
      wrapped.fetch(
        new Request('http://127.0.0.1:5185/v5/claims', {
          method: 'POST',
          headers: { 'x-v5-protocol': '5.0', authorization: `Bearer v5_bad_${'z'.repeat(24)}`, 'idempotency-key': `${Math.random()}`, 'content-type': 'application/json' },
          body: JSON.stringify({ card_id: 'X-1' }),
        }),
      );
    for (let i = 0; i < 10; i += 1) expect((await bad()).status).toBe(401);
    const blocked = await wrapped.fetch(
      new Request('http://127.0.0.1:5185/v5/health', { headers: { authorization: `Bearer ${workerToken}` } }),
    );
    expect(blocked.status).toBe(429);
    env.close();
  });
});
