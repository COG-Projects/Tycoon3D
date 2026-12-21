import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ClientConfigError,
  CoordinatorClient,
  createClientFromFile,
  loadClientConfig,
  loadClientConfigFromEnv,
  parseClientConfig,
} from '../../packages/coordinator/client';
import { startHardenedServer } from '../../packages/coordinator/host';
import { makeEnv, seedManifest, tempDir } from './helpers';

const TOKEN = `v5_${'a'.repeat(43)}`;
const OTHER_TOKEN = `v5_${'b'.repeat(43)}`;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('v5 fail-closed client (C4)', () => {
  test('client config is strict: protocol, TLS for non-loopback, no credentials in URL, v5 token', () => {
    expect(parseClientConfig({ protocol: '5.0', base_url: 'http://127.0.0.1:5185/', slot_token: TOKEN })).toEqual({
      protocol: '5.0',
      base_url: 'http://127.0.0.1:5185',
      slot_token: TOKEN,
    });
    expect(parseClientConfig({ protocol: '5.0', base_url: 'https://coord.example/v5/', slot_token: TOKEN, slot_id: 'agent-a1' })).toEqual({
      protocol: '5.0',
      base_url: 'https://coord.example/v5',
      slot_token: TOKEN,
      slot_id: 'agent-a1',
    });
    expect(parseClientConfig({ protocol: '5.0', base_url: 'http://localhost:5185', slot_token: TOKEN }).base_url).toBe('http://localhost:5185');

    const bad = (input: unknown, code: string) => {
      let error: unknown;
      try {
        parseClientConfig(input);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ClientConfigError);
      expect((error as ClientConfigError).code).toBe(code);
    };
    bad({ protocol: '4.0', base_url: 'http://127.0.0.1:5185', slot_token: TOKEN }, 'PROTOCOL_MISMATCH');
    bad({ base_url: 'http://127.0.0.1:5185', slot_token: TOKEN }, 'PROTOCOL_MISMATCH');
    bad({ protocol: '5.0', base_url: 'http://192.168.1.20:5185', slot_token: TOKEN }, 'TLS_REQUIRED');
    bad({ protocol: '5.0', base_url: 'http://0.0.0.0:5185', slot_token: TOKEN }, 'TLS_REQUIRED');
    bad({ protocol: '5.0', base_url: 'http://10.0.0.5:5185', slot_token: TOKEN }, 'TLS_REQUIRED');
    bad({ protocol: '5.0', base_url: 'https://user:pass@coord.example', slot_token: TOKEN }, 'INVALID_CONFIG');
    bad({ protocol: '5.0', base_url: 'https://coord.example?x=1', slot_token: TOKEN }, 'INVALID_CONFIG');
    bad({ protocol: '5.0', base_url: 'not a url', slot_token: TOKEN }, 'INVALID_CONFIG');
    bad({ protocol: '5.0', base_url: 'http://127.0.0.1:5185', slot_token: 'not-a-v5-token' }, 'INVALID_TOKEN');
    bad(null, 'INVALID_CONFIG');
    bad([], 'INVALID_CONFIG');
  });

  test('missing config fails closed and writes no local files (no local fallback)', () => {
    const dir = tempDir('v5-client-cfg-');
    const missing = path.join(dir, 'client.json');
    expect(() => loadClientConfig(missing)).toThrow(/no local fallback/);
    try {
      loadClientConfig(missing);
    } catch (error) {
      expect((error as ClientConfigError).code).toBe('NO_CONFIG');
    }
    expect(() => createClientFromFile(missing)).toThrow(ClientConfigError);
    expect(readdirSync(dir)).toEqual([]); // nothing created locally

    expect(() => loadClientConfigFromEnv({})).toThrow(/V5_CONFIG is not set/);
    expect(() => loadClientConfigFromEnv({ V5_CONFIG: missing })).toThrow(/not found/);
    expect(() => loadClientConfig(missing, { readFile: () => '{not json' })).toThrow(/not valid JSON/);
    expect(() =>
      loadClientConfig(missing, { readFile: () => JSON.stringify({ protocol: '4.9', base_url: 'http://127.0.0.1:5185', slot_token: TOKEN }) }),
    ).toThrow(/does not match coordinator protocol/);
  });

  test('client sends protocol, auth, and idempotency headers; mutations repeat the same key; errors are redacted', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let nextResponse: () => Response = () => jsonResponse({ ok: true, result: { ok: true } });
    const fakeFetch = async (url: string, init: RequestInit): Promise<Response> => {
      calls.push({ url, init });
      return nextResponse();
    };
    const client = new CoordinatorClient({ protocol: '5.0', base_url: 'http://127.0.0.1:5185/', slot_token: TOKEN }, { fetch: fakeFetch });
    const headersOf = (index: number) => calls[index]!.init.headers as Record<string, string>;

    await client.health();
    expect(calls[0]!.url).toBe('http://127.0.0.1:5185/v5/health');
    expect(calls[0]!.init.method).toBe('GET');
    expect(headersOf(0)['x-v5-protocol']).toBe('5.0');
    expect(headersOf(0).authorization).toBe(`Bearer ${TOKEN}`);
    expect(headersOf(0)['idempotency-key']).toBeUndefined();

    nextResponse = () => jsonResponse({ ok: true, result: { card_id: 'AUD-001', status: 'claimed' } });
    const claimed = await client.claimCard('AUD-001', 'fixed-key-1');
    expect(claimed.status).toBe('claimed');
    expect(calls[1]!.url).toBe('http://127.0.0.1:5185/v5/claims');
    expect(calls[1]!.init.method).toBe('POST');
    expect(headersOf(1)['idempotency-key']).toBe('fixed-key-1');
    expect(headersOf(1)['content-type']).toBe('application/json');
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ card_id: 'AUD-001' });

    // Without an explicit key the client still sends one (random UUID per call).
    await client.claimCard('AUD-002');
    await client.claimCard('AUD-002');
    expect(headersOf(2)['idempotency-key']).toBeTruthy();
    expect(headersOf(3)['idempotency-key']).toBeTruthy();
    expect(headersOf(2)['idempotency-key']).not.toBe(headersOf(3)['idempotency-key']);

    // Binary bundle push carries base/head headers and an idempotency key.
    nextResponse = () => jsonResponse({ ok: true, result: { quarantined: false } });
    const bundle = new Uint8Array([1, 2, 3, 4]);
    await client.pushBundle(7, { bundle, baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) }, 'push-key');
    const pushHeaders = headersOf(4);
    expect(calls[4]!.url).toBe('http://127.0.0.1:5185/v5/claims/7/push');
    expect(pushHeaders['x-base-sha']).toBe('a'.repeat(40));
    expect(pushHeaders['x-head-sha']).toBe('b'.repeat(40));
    expect(pushHeaders['idempotency-key']).toBe('push-key');
    expect(pushHeaders['content-type']).toBe('application/octet-stream');
    expect(calls[4]!.init.body).toBeInstanceOf(Uint8Array);

    // Error envelope → typed error with code; message never includes the token.
    nextResponse = () => jsonResponse({ ok: false, error: { code: 'AT_CAPACITY', message: `capacity reached; bad token ${TOKEN}` } }, 429);
    let error: unknown;
    try {
      await client.claimCard('AUD-003');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ClientConfigError);
    expect((error as ClientConfigError).code).toBe('AT_CAPACITY');
    expect((error as ClientConfigError).message).not.toContain(TOKEN);
    expect((error as ClientConfigError).message).toContain('[REDACTED]');

    // 426 without a JSON envelope maps to PROTOCOL_MISMATCH.
    nextResponse = () => new Response('nope', { status: 426 });
    try {
      await client.status();
    } catch (caught) {
      expect((caught as ClientConfigError).code).toBe('PROTOCOL_MISMATCH');
    }

    // Network failure stops the call; there is no local fallback.
    const offline = new CoordinatorClient(
      { protocol: '5.0', base_url: 'http://127.0.0.1:5185', slot_token: TOKEN },
      {
        fetch: async () => {
          throw new Error('connect ECONNREFUSED');
        },
      },
    );
    try {
      await offline.claimCard('AUD-004');
      throw new Error('expected offline call to fail');
    } catch (caught) {
      expect((caught as ClientConfigError).code).toBe('NETWORK');
      expect((caught as ClientConfigError).message).toContain('no local fallback');
    }
  });

  test('client talks to a live loopback hardened host; wrong token fails with UNAUTHORIZED', async () => {
    const env = makeEnv();
    seedManifest(env.c);
    const token = env.c.addSlot({ id: 'agent-client', role: 'worker' }).token;
    const host = startHardenedServer(env.c, { host: '127.0.0.1', port: 0 });
    try {
      const client = new CoordinatorClient({ protocol: '5.0', base_url: host.url, slot_token: token });
      const health = await client.health();
      expect(health.protocol).toBe('5.0');
      expect(health.coordinator_epoch).toBe(env.c.epoch);
      expect(health.instance_id).toBe(env.c.instanceId);
      const status = await client.status();
      expect(status.protocol).toBe('5.0');
      expect(status.coordinator_epoch).toBe(env.c.epoch);
      expect(status.instance_id).toBe(env.c.instanceId);

      const wrong = new CoordinatorClient({ protocol: '5.0', base_url: host.url, slot_token: OTHER_TOKEN });
      let error: unknown;
      try {
        await wrong.status();
      } catch (caught) {
        error = caught;
      }
      expect((error as ClientConfigError).code).toBe('UNAUTHORIZED');
      expect((error as ClientConfigError).message).not.toContain(OTHER_TOKEN);
    } finally {
      host.stop();
      env.close();
    }
  });

  test('client writes nothing to disk even when a temp directory is used for config loading', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'v5-client-nowrite-'));
    const cfg = path.join(dir, 'client.json');
    // Fail closed before any I/O side effect.
    expect(() => createClientFromFile(cfg)).toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });
});
