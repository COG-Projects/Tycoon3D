import { describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CoordinatorClient, ClientConfigError, createClientFromFile, loadClientConfig, parseClientConfig } from '../../packages/coordinator/client';
import { startHardenedServer, validateHostConfig } from '../../packages/coordinator/host';
import { LAN_CERT_FILE, LAN_KEY_FILE, findOpenssl, generateLanCert, loadLanCert, sanType } from '../../packages/coordinator/lan';
import { makeEnv, seedManifest, tempDir } from './helpers';

const ROOT = path.resolve(import.meta.dir, '..', '..');
const TOKEN = `v5_${'c'.repeat(43)}`;

function runCli(args: string[]) {
  return spawnSync(process.execPath, ['packages/coordinator/cli.ts', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: 60_000,
  });
}

describe('v5 LAN self-signed HTTPS (host decision, no VPN)', () => {
  test('generateLanCert creates a cert and key outside the repo with the right SANs and fingerprint', () => {
    expect(findOpenssl()).not.toBeNull();
    expect(sanType('192.168.1.50')).toBe('IP');
    expect(sanType('127.0.0.1')).toBe('IP');
    expect(sanType('::1')).toBe('IP');
    expect(sanType('pc1.local')).toBe('DNS');
    expect(sanType('192.168.1.999')).toBeNull();
    expect(sanType('bad host')).toBeNull();
    expect(sanType('../x')).toBeNull();
    expect(sanType('')).toBeNull();

    const outDir = tempDir('v5-lan-cert-');
    const result = generateLanCert({ outDir, host: '192.168.1.50', san: ['pc1.local', '127.0.0.1'], days: 30 });
    expect(result.ok).toBe(true);
    expect(result.cert_file).toBe(path.join(outDir, LAN_CERT_FILE));
    expect(result.key_file).toBe(path.join(outDir, LAN_KEY_FILE));
    expect(existsSync(result.cert_file)).toBe(true);
    expect(existsSync(result.key_file)).toBe(true);
    expect(result.fingerprint_sha256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    expect(result.san.join(' ')).toContain('IP Address:192.168.1.50');
    expect(result.san.join(' ')).toContain('DNS:pc1.local');
    expect(result.san.join(' ')).toContain('IP Address:127.0.0.1');

    const x509 = new X509Certificate(readFileSync(result.cert_file, 'utf8'));
    expect(x509.fingerprint256).toBe(result.fingerprint_sha256);
    expect(x509.subjectAltName).toContain('192.168.1.50');
    expect(x509.subjectAltName).toContain('pc1.local');
    // Must be a CA trust anchor: Bun 1.4.2 rejects a self-signed leaf with CA:FALSE via tls.ca.
    expect(x509.ca).toBe(true);
    const loaded = loadLanCert(result.cert_file, result.key_file);
    expect(loaded.fingerprint_sha256).toBe(result.fingerprint_sha256);
    expect(loaded.key).toContain('PRIVATE KEY');

    // Existing files are kept unless --force is set; force replaces them.
    const before = readFileSync(result.cert_file, 'utf8');
    expect(() => generateLanCert({ outDir, host: '192.168.1.50' })).toThrow(/already exists/);
    expect(readFileSync(result.cert_file, 'utf8')).toBe(before);
    const replaced = generateLanCert({ outDir, host: '192.168.1.50', force: true, days: 7 });
    expect(replaced.cert_file).toBe(result.cert_file);
    expect(replaced.fingerprint_sha256).not.toBe(result.fingerprint_sha256);

    // Validation and repo guard.
    expect(() => generateLanCert({ outDir: tempDir('v5-lan-bad-'), host: 'not a host' })).toThrow(/invalid --host/);
    expect(() => generateLanCert({ outDir: tempDir('v5-lan-bad-'), host: '192.168.1.50', san: ['bad san'] })).toThrow(/invalid SAN entry/);
    expect(() => generateLanCert({ outDir: tempDir('v5-lan-bad-'), host: '192.168.1.50', days: 0 })).toThrow(/--days must be 1\.\.3650/);
    const repo = tempDir('v5-lan-repo-');
    expect(() => generateLanCert({ outDir: path.join(repo, 'tls'), host: '192.168.1.50', repoDir: repo })).toThrow(/outside the repository/);
    expect(existsSync(path.join(repo, 'tls'))).toBe(false);
  });

  test('LAN bind accepts generated TLS material; non-loopback without TLS stays refused', () => {
    const outDir = tempDir('v5-lan-cfg-');
    const cert = generateLanCert({ outDir, host: '192.168.1.50', san: ['pc1.local'] });
    const validated = validateHostConfig({ host: '192.168.1.50', port: 5185, tls: { certFile: cert.cert_file, keyFile: cert.key_file } });
    expect(validated).toEqual({ host: '192.168.1.50', port: 5185, tlsRequired: true, tls: true });
    expect(() => validateHostConfig({ host: '192.168.1.50', port: 5185 })).toThrow(/non-loopback hosts require TLS/);
  });

  test('live TLS handshake on loopback: client with ca_file connects; missing or wrong CA fails', async () => {
    const env = makeEnv();
    seedManifest(env.c);
    const token = env.c.addSlot({ id: 'agent-lan', role: 'worker' }).token;
    const dir = tempDir('v5-lan-live-');
    const cert = generateLanCert({ outDir: dir, host: '127.0.0.1', san: ['localhost'] });
    const otherCert = generateLanCert({ outDir: tempDir('v5-lan-other-'), host: '127.0.0.1' });
    const host = startHardenedServer(env.c, {
      host: '127.0.0.1',
      port: 0,
      tls: { certFile: cert.cert_file, keyFile: cert.key_file },
    });
    try {
      expect(host.url.startsWith('https://127.0.0.1:')).toBe(true);
      const baseConfig = { protocol: '5.0', base_url: host.url, slot_token: token };

      // Config without ca_file fails closed at the TLS handshake (no silent plain-HTTP fallback).
      const untrusted = new CoordinatorClient(baseConfig);
      let untrustedError: unknown;
      try {
        await untrusted.health();
      } catch (error) {
        untrustedError = error;
      }
      expect(untrustedError).toBeInstanceOf(ClientConfigError);
      expect((untrustedError as ClientConfigError).code).toBe('NETWORK');

      // Wrong CA also fails.
      const wrongCa = new CoordinatorClient({ ...baseConfig, ca_file: otherCert.cert_file });
      await expect(wrongCa.status()).rejects.toMatchObject({ code: 'NETWORK' });

      // Trusted CA works end to end: health, status, and a real mutation.
      const client = new CoordinatorClient({ ...baseConfig, ca_file: cert.cert_file });
      const health = await client.health();
      expect(health.protocol).toBe('5.0');
      expect(health.coordinator_epoch).toBe(env.c.epoch);
      const status = await client.status();
      expect(status.coordinator_epoch).toBe(env.c.epoch);

      // Copy the cert and a client.json to a "LAN PC" folder; a relative ca_file resolves from the config file.
      const pcDir = tempDir('v5-lan-pc-');
      writeFileSync(path.join(pcDir, LAN_CERT_FILE), readFileSync(cert.cert_file));
      writeFileSync(
        path.join(pcDir, 'client.json'),
        JSON.stringify({ protocol: '5.0', base_url: host.url, slot_token: token, slot_id: 'agent-lan', ca_file: LAN_CERT_FILE }),
      );
      const loaded = loadClientConfig(path.join(pcDir, 'client.json'));
      expect(loaded.ca_file).toBe(path.join(pcDir, LAN_CERT_FILE));
      const fromFile = createClientFromFile(path.join(pcDir, 'client.json'));
      expect((await fromFile.health()).protocol).toBe('5.0');
      expect((await fromFile.status()).instance_id).toBe(env.c.instanceId);

      // Missing or invalid CA files fail closed.
      expect(() => new CoordinatorClient({ ...baseConfig, ca_file: path.join(pcDir, 'missing.pem') })).toThrow(/TLS CA file not found/);
      const badCa = path.join(pcDir, 'bad.pem');
      writeFileSync(badCa, 'not a certificate');
      expect(() => new CoordinatorClient({ ...baseConfig, ca_file: badCa })).toThrow(/not a PEM certificate/);
    } finally {
      host.stop();
      env.close();
    }
  });

  test('client config validation covers ca_file', () => {
    expect(parseClientConfig({ protocol: '5.0', base_url: 'https://192.168.1.50:5185', slot_token: TOKEN, ca_file: 'coordinator-cert.pem' }).ca_file).toBe(
      'coordinator-cert.pem',
    );
    expect(
      parseClientConfig({ protocol: '5.0', base_url: 'https://192.168.1.50:5185', slot_token: TOKEN, ca_file: 'coordinator-cert.pem' }, '/lan/pc').ca_file,
    ).toBe(path.resolve('/lan/pc', 'coordinator-cert.pem'));
    expect(() => parseClientConfig({ protocol: '5.0', base_url: 'https://192.168.1.50:5185', slot_token: TOKEN, ca_file: '' })).toThrow(/ca_file must be a non-empty path string/);
    expect(() => parseClientConfig({ protocol: '5.0', base_url: 'https://192.168.1.50:5185', slot_token: TOKEN, ca_file: 42 })).toThrow(/ca_file must be a non-empty path string/);
  });

  test('CLI lan-cert prints a safe summary, is refused inside the repo, and serve refuses plain HTTP off loopback', () => {
    const outDir = tempDir('v5-lan-cli-');
    const created = runCli(['lan-cert', '--out-dir', outDir, '--host', '192.168.1.50', '--san', 'pc1.local,127.0.0.1', '--days', '30']);
    expect(created.status).toBe(0);
    const info = JSON.parse(created.stdout);
    expect(info.ok).toBe(true);
    expect(info.cert_file).toBe(path.join(outDir, LAN_CERT_FILE));
    expect(info.key_file).toBe(path.join(outDir, LAN_KEY_FILE));
    expect(info.san.join(' ')).toContain('IP Address:192.168.1.50');
    expect(info.san.join(' ')).toContain('DNS:pc1.local');
    expect(info.usage_hint).toContain('--tls-cert');
    expect(created.stdout).not.toContain('PRIVATE KEY');
    expect(created.stdout).not.toContain(readFileSync(info.key_file, 'utf8').trim().slice(0, 40));
    expect(existsSync(info.cert_file)).toBe(true);

    // Inside the repository is refused and nothing is created.
    const inside = path.join(ROOT, 'lan-tls.tmp');
    const refused = runCli(['lan-cert', '--out-dir', inside, '--host', '192.168.1.50']);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('outside the repository');
    expect(existsSync(inside)).toBe(false);

    // serve refuses a LAN host without TLS, and refuses half a TLS pair.
    const dbPath = path.join(tempDir('v5-lan-serve-'), 'coordinator.db');
    const plain = runCli(['serve', '--db', dbPath, '--host', '192.168.1.50']);
    expect(plain.status).toBe(1);
    expect(plain.stderr).toContain('--tls-cert and --tls-key');
    const half = runCli(['serve', '--db', dbPath, '--host', '192.168.1.50', '--tls-cert', info.cert_file]);
    expect(half.status).toBe(1);
    expect(half.stderr).toContain('must be given together');
  });

  test('CLI serve stays alive after start and answers /v5/health (loopback plain HTTP)', async () => {
    const dbPath = path.join(tempDir('v5-serve-live-'), 'coordinator.db');
    const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ok') });
    const port = probe.port;
    probe.stop(true);
    const child = spawn(
      process.execPath,
      ['packages/coordinator/cli.ts', 'serve', '--db', dbPath, '--instance', 'serve-test', '--host', '127.0.0.1', '--port', String(port)],
      { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      err += String(chunk);
    });
    try {
      const deadline = Date.now() + 10_000;
      while (!out.includes('"listening"') && child.exitCode === null && Date.now() < deadline) await Bun.sleep(50);
      expect(out).toContain(`http://127.0.0.1:${port}`);
      await Bun.sleep(300);
      // The process must still be running after it prints the listening line.
      expect(child.exitCode).toBeNull();
      const health = await fetch(`http://127.0.0.1:${port}/v5/health`);
      expect(health.status).toBe(200);
      const body: any = await health.json();
      expect(body.ok).toBe(true);
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)} | stdout=${out} | stderr=${err}`);
    } finally {
      child.kill();
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), Bun.sleep(2000)]);
    }
  }, 20_000);
});
