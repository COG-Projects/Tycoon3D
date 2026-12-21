# Workflow v5 — C4 results (coordinator host, App auth, backups, doctor/gate checks, ruleset tooling, fail-closed client)

Date: 2026-12-21. Scope: `packages/coordinator/{redact,auth,backups,settings,gate,host,client}.ts`,
CLI additions (`backup`, `check-gate`, `ruleset`, `slot-token --token-file`,
`doctor --dir`), and tests `tests/coordinator/c4-*.test.ts`. Tooling PR under
v4 protection. Live `Tycoon3D` protection, rulesets, `allow_auto_merge`, and
the merge queue were not changed. `v5-spike` was not touched.
`scripts/github-protect.ts` was not run. The App private key was **not read**.

**Result: local C4 slice PASS (all local exit tests pass); host decision recorded; remaining human-gated items open.**
121 coordinator tests in 20 files pass (82 from C2/C3, 34 from C4, 5 from the
LAN HTTPS follow-up), 0 failures; `bun run cutover:check` is 10/10. Full
`bun run check` and `E2E smoke` run in CI on the C4 PRs.

**Host decision (user, 2026-12-21):** the coordinator runs on **PC1**. It binds
loopback (`127.0.0.1:5185`) for now with plain HTTP. LAN machines use
**self-signed HTTPS** from the built-in `lan-cert` helper (no VPN, no
third-party program, no cost): one openssl call creates `coordinator-cert.pem`
and `coordinator-key.pem` outside the repo; the coordinator serves with
`--tls-cert` and `--tls-key`; each LAN PC copies the cert file and sets
`ca_file` in `client.json`. Remote helpers are deferred (no VPN or public
endpoint chosen). Tests: `tests/coordinator/c4-lan.test.ts`, including a live
TLS handshake on loopback with `ca_file` trust, and failure without the CA or
with the wrong CA. A real second LAN PC is not needed until one is switched on.

C4 exit tests that still need the user (block C7, not the code):

- ~~Backup retention, key custody, and RTO~~ **decided 2026-12-21** by the
  user: 1 backup per day kept 7 days (no hourly copies; newest copy kept);
  RTO ≤30 min manual restore; key at `%USERPROFILE%\.tycoon3d\backup.key`
  with a copy on PC2; off-host target `E:\Freebuff Project Backups\tycoon3d\`
  plus a copy on PC2. The clean-host restore drill **passed 2026-12-21** on
  PC2 in 14 s (see below). PC2 copy is **manual** (user decision 2026-12-21:
  both PCs are at home next to the user; no shared folder and no automatic
  sync; copy the newest backup now and then, and before risky steps).
- ~~Real App installation token check with the real key~~ **done 2026-12-21**
  (App 6317297, installation 195392300): token minted, 7 permissions matched
  `APP_PERMISSIONS`, both repos returned 200, token revoked. The check script
  read the key file; the key and token were never printed.
- Live ruleset apply, classic-protection removal, and saved-protection rollback
  rehearsal happen at C7 only.

## Artifacts

| Item | Value |
|---|---|
| Secret redaction | `packages/coordinator/redact.ts` — `redactSecrets`, `sanitizeValue`, `redactError` (Bearer/auth, `v5_` tokens, `ghs_`/`ghp_`/PAT, JWTs, PEM blocks, key=value secrets) |
| App auth | `packages/coordinator/auth.ts` — RS256 App JWT (iss, iat −60s, 9 min exp), exact permission table + drift check, `AppTokenManager` (cache, renew at ≤10 min, verify-new-then-revoke-old, 401 renew-once retry, single-flight, key rotation, `revokeCurrent`, safe `state()`), `generateSlotToken` |
| Backups | `packages/coordinator/backups.ts` — `VACUUM INTO` snapshot, `PRAGMA integrity_check`, SHA-256, AES-256-GCM envelope (scrypt passphrase or raw 32-byte key), off-host copy + checksum verify, retention (user-decided 2026-12-21: 1 per day for 7 days, no hourly copies; newest copy kept), `startBackupLoop` (scheduled 60 s backups for `serve`), `BackupMonitor` (alert after 3 misses), `verifyBackupFile`, `restoreBackup` (decrypt, hash, integrity, row counts, manifest digest) |
| Ruleset/queue tooling | `packages/coordinator/settings.ts` — `V5_RULESET` (PLAN 8.2), `rulesetDrift`, `repoSettingsDrift`, `buildRulesetApplyPreview`, `applyRuleset`, `captureProtectionPayloads`, `deleteClassicProtection`, `restoreProtectionPayloads` (all live-repo writes refused unless explicit `allowLive`, CLI exposes plan/drift only) |
| Gate manifest checks | `packages/coordinator/gate.ts` — `protectedFilesFromGit` (ref, default `origin/main`), `protectedFilesFromDir`, `reportGateDrift`, `checkGateAgainstRef`, `evaluateGateFiles`, `startGateWatch` (boot + 60s poll) |
| LAN HTTPS | `packages/coordinator/lan.ts` — `generateLanCert` (openssl once: cert + key outside the repo, SANs for IPs/hostnames, SHA-256 fingerprint via `X509Certificate`, `--force` replace), `loadLanCert`, `findOpenssl`, `sanType`; `startHardenedServer` serves TLS; client `ca_file` trusts the cert through Bun `tls.ca` |
| Host hardening | `packages/coordinator/host.ts` — `validateHostConfig` (plain HTTP loopback only; non-loopback needs TLS cert/key), `AuthBackoff` (10 failures/min per source → 429 with `Retry-After` and exponential backoff; alert at 20; no global lockout), `createHardenedHost` (backoff gate + redacted request log), `startHardenedServer` |
| Fail-closed client | `packages/coordinator/client.ts` — `parseClientConfig` / `loadClientConfig` / `loadClientConfigFromEnv` (strict protocol 5.0, TLS for non-loopback, optional `ca_file` for LAN self-signed HTTPS resolved from the config file, no URL credentials, v5 token), `CoordinatorClient` (protocol + auth + `Idempotency-Key` headers, typed error codes, redacted errors, no local fallback), `createClientFromFile` |
| CLI additions | `lan-cert --out-dir <dir> --host <lan-ip-or-name> [--san <extra,...>] [--days N] [--force]` (cert + key outside the repo; prints cert path, fingerprint, hint; never the key); `serve ... [--tls-cert <file> --tls-key <file>]` (LAN bind needs TLS; loopback plain HTTP allowed); `slot-token add\|rotate\|revoke [--token-file <path>]` (token file outside the repo, mode 0600, token omitted from stdout); `doctor --db <path> [--dir <checkout>]`; `check-gate --db <path> --dir <checkout> [--ref origin/main]`; `backup create\|verify\|restore`; `ruleset plan\|drift` |
| Tests | `c4-auth.test.ts` (8), `c4-backups.test.ts` (5), `c4-settings.test.ts` (6), `c4-host.test.ts` (4), `c4-client.test.ts` (5), `c4-trust.test.ts` (5), `c4-lan.test.ts` (5), plus `cli`/C2/C3 suites unchanged (39 new tests since C2/C3) |
| C4 PRs | Tooling PRs `Workflow: tooling`: #237 on `workflow/c4-host` (C4 modules, CLI, tests, docs) and the LAN HTTPS follow-up PR (this doc, `lan.ts`, `lan-cert`, client `ca_file`, tests) |

## Exit-test matrix (PLAN.md section 10, slice C4)

| # | Exit test | Result | Evidence |
|---|---|---|---|
| 1 | Clean-host restore within chosen RTO (≤30 min, decided 2026-12-21) | **PASS 2026-12-21 live clean-host drill on PC2** (TM B1, account b), 14 seconds (target ≤30 min) | Unit test: `c4-backups > backup is encrypted, off-host copy is verified, and restore matches integrity, row counts, and manifest digest`. Live drill: newest backup `tycoon3d-1797847960814-c0ecc59b.t3backup` (229,941 bytes) copied to PC2 and verified (`ok: true`, sha256 `c0d51ad9…`), restored to a fresh DB (`integrity: ok`, tables match, slots 2, cards 0, manifest digest empty), coordinator started on the restored DB (loopback, `--takeover`, instance `pc2-drill`), health 200 with protocol 5.0 and cards `{}`. Start 11:16:55, end 11:17:09 (+01:00) = 14 s. Epoch after takeover was 5 (the restored DB keeps its prior epoch; the prompt's expected 1 was wrong, not the code). Drill server stopped, drill DB and folder deleted, secrets not printed. |
| 2 | Old tokens fail | PASS | Restored DB rejects a slot token rotated after the backup and accepts the pre-backup token; live C2 CLI test covers add → rotate (old token fails, new works) → revoke (fails); `c4-auth` `--token-file` test authenticates the file token and refuses paths inside the repo |
| 3 | No local write path when config is missing or protocol is wrong | PASS | `c4-client > missing config fails closed and writes no local files`, `client writes nothing to disk even when a temp directory is used for config loading`, wrong-protocol config throws `PROTOCOL_MISMATCH`, `TLS_REQUIRED` for non-loopback HTTP, network failure throws `NETWORK` with "no local fallback" |
| 4 | Key rotation works | PASS | `c4-auth > key rotation signs the next renewal with the new key and retires the old token` (JWT verifies with new public key, not old; old token revoked; invalid new key rejected and current key kept); slot token rotation covered by CLI test |
| 5 | Slot token rotation/revocation works | PASS | `cli > slot-token add, rotate, revoke; hashes only in the DB; Coordinator authenticates`; `c4-auth > slot-token --token-file writes the token outside the repo and omits it from stdout` |
| 6 | Backup integrity and off-host copy verified | PASS | `c4-backups` tests: AES-256-GCM envelope, no SQLite header/plaintext/passphrase in the file, off-host checksum verified, tamper and wrong key fail, retention keeps 24 hourly + 7 daily when asked and the default keeps 1 per day for 7 days, scheduled loop backs up + verifies and alerts after 3 misses; CLI create/verify/restore prints no key or passphrase |
| 7 | Token hashes only, no secrets in logs/errors/audit rows | PASS | `c4-auth > state, events, and errors never contain the token or key`; `c4-auth > slot tokens are 256-bit random and redaction strips...`; `c4-host` log lines contain no token; `c4-trust > prompt-injection ...` audit/events/status contain no slot token or key; existing CLI test checks DB stores only `sha256(token)` |
| 8 | TLS/fail-closed and auth backoff pass | PASS (config + backoff + live TLS handshake on loopback with a generated cert); real LAN PC client waits for a second PC | `c4-host > host config: plain HTTP only on loopback...`; `failed auth is limited per source: 10/min then 429 backoff, alert after 20, no global lockout`; live loopback hardened host test; `createHardenedHost` 429 gate test; `c4-lan > live TLS handshake on loopback: client with ca_file connects; missing or wrong CA fails` and `client config validation covers ca_file`; `CLI lan-cert ...` and `LAN bind accepts generated TLS material; non-loopback without TLS stays refused` |
| 9 | Gate-manifest drift pauses enqueues | PASS | `c4-trust > gate manifest drift pauses enqueues until the manifest is approved again` (`MANIFEST_MISMATCH`, card stays `in_review`, no enqueue outbox row; re-approve → queued); `protected gate digest comes from the git ref; CLI check-gate reports ok then drift...` (digest drift, DB `gate_manifest_status = drift`, board event + audit row, `doctor` exits 1 with the drift issue) |
| 10 | Prompt-injection fixture cannot change scope/approve or print secrets | PASS | `c4-trust > prompt-injection fixture cannot change scope, forge an approval, or leak secrets`: injected title/PR body text is stored as data only; scope stays byte-identical; scope expansion fails; protected card scope rejected; forged scope/manifest/head approvals rejected (`SCOPE_VIOLATION`, `MANIFEST_MISMATCH`, `HEAD_MISMATCH`); exact-tuple approval binds; audit/events/status carry no token or PEM |
| 11 | No key files tracked | PASS | `c4-trust > no key files are tracked in the repo and .gitignore covers keys and secrets` (`git ls-files` has no `*.pem`/`*.key`/`.agents/secrets/`/`.env*` except example; `.gitignore` covers `*.pem`, `*.key`, `.agents/secrets/`, v4 `client.json`, `lan-token`) |

## Commands run

- `bun test tests/coordinator/` → 116 pass, 0 fail, 19 files.
- `bun run cutover:check` → 10 of 10 checks OK.
- Focused c4 run before the full suite → 33 pass, 0 fail (6 files).
- Full `bun run check` and `E2E smoke` run in CI on the C4 PR (see PLAN handoff log).

## Deviations and notes

1. **Client location.** The fail-closed client is `packages/coordinator/client.ts`.
   Live v4 `packages/board/client.ts` is untouched because v4 runs on it until
   C7; rewiring/retiring the v4 board client stays C7 (PLAN 13).
2. **Ruleset apply guard.** `applyRuleset`, `deleteClassicProtection`, and
   `restoreProtectionPayloads` refuse `COG-Projects/Tycoon3D` unless an
   explicit `allowLive: true` is passed; the CLI exposes only read-only
   `ruleset plan` and `ruleset drift`. Live apply is C7 cutover work.
   `captureProtectionPayloads` is read-only and safe for the C7 rollback
   capture.
3. **Restore needs takeover.** A backup taken while a coordinator was running
   records that holder in `meta`; after a disaster the restored coordinator
   starts with `takeover: true` (or `v5 takeover`), which fences the dead
   instance. The drill test starts the restored coordinator that way.
4. **Backup key formats.** `createBackup`/`restoreBackup` accept a 32-byte raw
   key buffer or a passphrase (scrypt with a random 16-byte salt stored in the
   envelope, AES-256-GCM). Proposed defaults for the user decision: 32-byte
   random key in `%USERPROFILE%\.tycoon3d\backup.key` (outside the repo and
   DB), off-host copy to a user-chosen folder (cloud sync or USB), retention
   1 per day for 7 days (decided 2026-12-21; no hourly copies), RTO ≤30 min
   manual restore. Passphrases work too.
5. **Unverified new App token is revoked.** If verification of a freshly
   minted installation token fails, the manager revokes that token (without
   counting it as a replacement) and keeps using the working token, so at most
   one active token remains.
6. **App key rotation.** `rotateKey(newPem)` validates and swaps the key; the
   next `renew()` signs with the new key, verifies the new token, and revokes
   the old token. Tests use generated RSA key pairs; no real key was read.
7. **LAN TLS (host decision).** `lan-cert` runs openssl once (found on PATH
   or Git for Windows paths) to create a self-signed cert + key with SANs for
   the LAN IP/hostname; `serve --host <lan-ip> --tls-cert ... --tls-key ...`
   starts the hardened server with TLS; LAN clients copy the cert file and set
   `ca_file` in `client.json` (relative paths resolve from the config file).
   The live TLS handshake is tested on loopback with a generated cert; a real
   second LAN PC has not connected yet. Trust is per cert file; rotating the
   cert (`lan-cert --force` or a new `--host`) means copying the new cert to
   clients. Tailscale or any public endpoint is not used or needed.
8. **Source identity.** `createHardenedHost` takes `sourceOf(request)` for the
   per-source limiter (default `'local'`). The host setup (C7 / user host
   choice) wires the real client address; behind a private VPN/proxy the
   source must be set to the forwarded client identity.
9. **`doctor --dir`** compares the approved manifest digest with the checkout
   working tree; `v5 check-gate` compares against a git ref (`origin/main` by
   default) and records drift in the DB.
10. **`serve` keep-alive fix (2026-12-21).** CLI `main()` always called
    `process.exit(code)` after the command returned, so `serve` printed the
    listening line and exited at once. `adminServe` now stays pending while
    the server runs and stops the server and DB on SIGINT/SIGTERM. Regression
    test in `c4-lan.test.ts`: spawns `cli.ts serve` on loopback, waits for the
    listening line, checks the child is still alive, and gets `/v5/health`
    200 ok.
11. **LAN cert CA flag (real second-PC test, 2026-12-21).** Bun 1.4.2 on PC2
    rejected the self-signed cert with "unable to verify the first
    certificate" (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`) because it had
    `basicConstraints=critical,CA:FALSE`; curl `--cacert` accepted it
    (health 200; authenticated status 200, protocol 5.0). `lan-cert` now
    creates a self-signed cert with `basicConstraints=critical,CA:TRUE` and
    `keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign,cRLSign`
    (same `serverAuth` EKU and SANs). Certs made before this fix must be
    regenerated with `lan-cert --force`; clients then copy the new cert.
    Tests assert `X509Certificate.ca === true`.

## What C4 did not check (needs user or later slices)

- Real GitHub write calls through `createGitHubHandlers` (C5); the real-key
  token check (mint, permission match, both repos, revoke) passed 2026-12-21.
- ~~A real second LAN PC passing the v5 client check~~ **done 2026-12-21**:
  PC2 (192.168.178.114, Bun 1.4.2, slot `taskmaster-b1`) reached PC1 over
  https://192.168.178.101:5185 with the regenerated `CA:TRUE` cert
  (fingerprint `8D:8B:DF:4A:…:9A:E5:DF:45`): `pc2-check.ts` returned
  `tls_trusted: true`, health 200, authenticated status 200, protocol 5.0,
  instance `pc1-host`, epoch 3. The earlier failure was the `CA:FALSE` cert
  (Bun rejected it, curl accepted it).
- ~~Clean-host restore timing (RTO measurement, target ≤30 min)~~ **done
  2026-12-21**: 14 s on PC2 against the newest backup and the key copy on
  PC2. Automatic copy to PC2: decided not needed (manual copy, user
  2026-12-21).
- Live ruleset apply, classic-protection removal, and the saved-protection
  rollback rehearsal (`v5-spike` or live; C7 only).
- GitHub write handlers and worker loop: bundle promote, PR create/reuse, CI
  gate workflow + transition, enqueue, polling, merge proof, ejection, sync PR,
  CI pacing guard, and the base-checkout scope step (C5).
- Worktrees, wait-loop prompts, PC config, load/deadlock tests (C6); cutover,
  pilot, docs/prompts rewrite (C7); v4 `packages/board/client.ts` retirement
  (C7).
