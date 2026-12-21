// Secret redaction for logs, errors, audit rows, and events (C4).
// Tokens, keys, and key material must never reach logs or error text.

export const REDACTED = '[REDACTED]';

const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, REDACTED],
  [/(authorization\s*[:=]\s*bearer\s+)[^\s"',;]+/gi, `$1${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, REDACTED],
  [/\bv5_[A-Za-z0-9_-]{16,}\b/g, REDACTED],
  [
    /(\b(?:slot[-_]token|token|password|passphrase|secret|private[_-]?key)\b\s*[:=]\s*["']?)[^\s"',;}]+/gi,
    `$1${REDACTED}`,
  ],
];

/** Redact known secret values and token/key patterns from free text. */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join(REDACTED);
  }
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

/** Deep-sanitize a value for logs, events, or audit rows. */
export function sanitizeValue(value: unknown, secrets: readonly string[] = [], depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (typeof value === 'string') return redactSecrets(value, secrets);
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, secrets, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (/^(authorization|privateKeyPem|private_key|private_key_pem|token|slot_token|password|passphrase)$/i.test(key)) {
        out[key] = REDACTED;
      } else {
        out[key] = sanitizeValue(entry, secrets, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/** Redact an error for logs or HTTP error text. Keeps name, code, and message. */
export function redactError(error: unknown, secrets: readonly string[] = []): { name: string; message: string; code?: string } {
  const name = error instanceof Error ? error.name : 'Error';
  const message = redactSecrets(error instanceof Error ? error.message : String(error), secrets);
  const rawCode = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined;
  return typeof rawCode === 'string' ? { name, message, code: rawCode } : { name, message };
}
