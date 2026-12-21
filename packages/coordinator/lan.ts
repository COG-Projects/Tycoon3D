// LAN self-signed HTTPS (user host decision, 2026-12-21): LAN machines reach
// the coordinator over HTTPS without a VPN or a third-party program. One
// openssl call creates a cert + key outside the repo; LAN clients copy the cert
// file and set "ca_file" in their client config. No key material is printed.

import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

export const LAN_CERT_FILE = 'coordinator-cert.pem';
export const LAN_KEY_FILE = 'coordinator-key.pem';

export interface LanCertOptions {
  outDir: string;
  /** LAN IP (for example 192.168.1.50) or hostname (for example pc1.local). */
  host: string;
  /** Extra subject alternative names (IPs or hostnames). */
  san?: string[];
  days?: number;
  force?: boolean;
  /** When set, targets inside this repo directory are refused. */
  repoDir?: string;
  /** Optional explicit openssl path or command. */
  openssl?: string;
}

export interface LanCertResult {
  ok: true;
  cert_file: string;
  key_file: string;
  fingerprint_sha256: string;
  subject: string;
  san: string[];
  not_before: string;
  not_after: string;
  days: number;
}

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6ISH = /^[0-9a-fA-F:]+$/;
const HOSTNAME = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/** Classify a SAN entry as IP, DNS, or invalid (null). */
export function sanType(entry: string): 'IP' | 'DNS' | null {
  const value = entry.trim();
  if (!value || /[\s/\\]/.test(value)) return null;
  if (IPV4.test(value)) {
    const parts = value.split('.');
    if (parts.some((part) => part.length === 0 || Number(part) > 255 || !/^\d+$/.test(part))) return null;
    return 'IP';
  }
  if (value.includes(':') && IPV6ISH.test(value)) return 'IP';
  if (value.length <= 253 && HOSTNAME.test(value) && !value.startsWith('.') && !value.endsWith('.') && !value.includes('..')) return 'DNS';
  return null;
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Find an openssl binary: explicit path, PATH, or the usual Git for Windows paths. */
export function findOpenssl(explicit?: string): string | null {
  const probe = (command: string): boolean => {
    if (path.isAbsolute(command) && !existsSync(command)) return false;
    const result = spawnSync(command, ['version'], { encoding: 'utf8', shell: false, windowsHide: true, timeout: 10_000 });
    return !result.error && result.status === 0;
  };
  const candidates: string[] = [];
  if (explicit) candidates.push(explicit);
  candidates.push('openssl');
  candidates.push('C:\\Program Files\\Git\\usr\\bin\\openssl.exe');
  candidates.push('C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe');
  candidates.push('C:\\Program Files (x86)\\Git\\usr\\bin\\openssl.exe');
  for (const candidate of candidates) {
    if (probe(candidate)) return candidate;
  }
  return null;
}

/** Create a self-signed TLS cert + key outside the repo (one openssl call). */
export function generateLanCert(options: LanCertOptions): LanCertResult {
  const host = String(options.host ?? '').trim();
  const primaryType = sanType(host);
  if (!primaryType) {
    throw new Error(`invalid --host: ${host || '(empty)'} (use a LAN IP like 192.168.1.50 or a hostname like pc1.local)`);
  }
  const days = options.days ?? 825;
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('--days must be 1..3650');
  const sanEntries = [...new Set([host, ...(options.san ?? []).map((entry) => entry.trim()).filter(Boolean)])];
  for (const entry of sanEntries) {
    if (!sanType(entry)) throw new Error(`invalid SAN entry: ${entry}`);
  }
  const outDir = path.resolve(options.outDir);
  if (options.repoDir && isInside(options.repoDir, outDir)) {
    throw new Error(`TLS certs and keys must stay outside the repository: ${outDir}`);
  }
  const openssl = findOpenssl(options.openssl);
  if (!openssl) throw new Error('openssl not found (Git for Windows includes it); install Git or pass --openssl <path>');

  mkdirSync(outDir, { recursive: true });
  const certFile = path.join(outDir, LAN_CERT_FILE);
  const keyFile = path.join(outDir, LAN_KEY_FILE);
  if ((existsSync(certFile) || existsSync(keyFile)) && options.force !== true) {
    throw new Error(`LAN certificate already exists in ${outDir}; use --force to replace it`);
  }
  const stamp = `${process.pid}-${Date.now()}`;
  const tmpKey = path.join(outDir, `.key-${stamp}.tmp`);
  const tmpCert = path.join(outDir, `.cert-${stamp}.tmp`);
  const sanValue = sanEntries.map((entry) => `${sanType(entry)}:${entry}`).join(',');
  try {
    const result = spawnSync(
      openssl,
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-sha256',
        '-days',
        String(days),
        '-nodes',
        '-keyout',
        tmpKey,
        '-out',
        tmpCert,
        '-subj',
        `/CN=${host}`,
        '-addext',
        `subjectAltName=${sanValue}`,
        // Self-signed trust anchor: clients such as Bun (BoringSSL) reject a
        // leaf with CA:FALSE passed through tls.ca; curl accepts either.
        '-addext',
        'basicConstraints=critical,CA:TRUE',
        '-addext',
        'keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign,cRLSign',
        '-addext',
        'extendedKeyUsage=serverAuth',
      ],
      { encoding: 'utf8', shell: false, windowsHide: true, timeout: 60_000 },
    );
    if (result.error || result.status !== 0) {
      throw new Error(`openssl failed: ${String(result.error?.message ?? result.stderr ?? '').trim().slice(0, 300)}`);
    }
    const certPem = readFileSync(tmpCert, 'utf8');
    const keyPem = readFileSync(tmpKey, 'utf8');
    if (!certPem.includes('BEGIN CERTIFICATE') || !keyPem.includes('BEGIN PRIVATE KEY')) {
      throw new Error('openssl produced an unexpected certificate or key');
    }
    const x509 = new X509Certificate(certPem);
    const san = String(x509.subjectAltName ?? '')
      .split(/,\s*/)
      .filter(Boolean);
    if (existsSync(certFile)) rmSync(certFile, { force: true });
    if (existsSync(keyFile)) rmSync(keyFile, { force: true });
    renameSync(tmpCert, certFile);
    renameSync(tmpKey, keyFile);
    try {
      chmodSync(keyFile, 0o600);
    } catch {
      // Windows ACLs apply when chmod is not supported.
    }
    return {
      ok: true,
      cert_file: certFile,
      key_file: keyFile,
      fingerprint_sha256: x509.fingerprint256,
      subject: x509.subject,
      san,
      not_before: x509.validFrom,
      not_after: x509.validTo,
      days,
    };
  } finally {
    rmSync(tmpKey, { force: true });
    rmSync(tmpCert, { force: true });
  }
}

/** Load a LAN cert + key for the server and return its SHA-256 fingerprint. */
export function loadLanCert(certFile: string, keyFile: string): { cert: string; key: string; fingerprint_sha256: string } {
  if (!existsSync(certFile)) throw new Error(`TLS certificate not found: ${certFile} (run: v5 lan-cert --out-dir <dir> --host <lan-ip>)`);
  if (!existsSync(keyFile)) throw new Error(`TLS key not found: ${keyFile}`);
  const cert = readFileSync(certFile, 'utf8');
  const key = readFileSync(keyFile, 'utf8');
  if (!cert.includes('BEGIN CERTIFICATE') || !key.includes('PRIVATE KEY')) {
    throw new Error('TLS cert or key file is not a PEM file');
  }
  return { cert, key, fingerprint_sha256: new X509Certificate(cert).fingerprint256 };
}
