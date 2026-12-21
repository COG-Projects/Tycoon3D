# Workflow v5 — C4 results (coordinator host, App auth, backups, doctor/gate checks, ruleset tooling, fail-closed client)

Date: 2026-12-21. Scope: `packages/coordinator/{redact,auth,backups,settings,gate,host,client}.ts`,
CLI additions (`backup`, `check-gate`, `ruleset`, `slot-token --token-file`,
`doctor --dir`), and tests `tests/coordinator/c4-*.test.ts`. Tooling PR under
v4 protection. Live `Tycoon3D` protection, rulesets, `allow_auto_merge`, and
the merge queue were not changed. `v5-spike` was not touched.
`scripts/github-protect.ts` was not run. The App private key was **not read**.

**Result: local C4 slice PASS (all local exit tests pass); human-gated items open.**
116 coordinator tests in 19 files pass (82 from C2/C3 plus 34 new C4 tests),
0 failures; `bun run cutover:check` is 10/10. Full `bun run check` and
`E2E smoke` run in CI on the C4 PR.

C4 exit tests that need the user's decisions (open decisions in PLAN 12) remain
open and block C7, not the code:

- Coordinator host choice (which PC, always-on, TLS/VPN, LAN bind).
- Backup off-host target, encryption key custody, and RTO (default proposal
  below; the clean-host restore drill against the real off-host target runs
  after the user decides).
- Real App installation token check with the real key (fake HTTP handlers and
  generated test RSA keys are used; the key file was never opened).
- Live ruleset apply, classic-protection removal, and saved-protection rollback
  rehearsal happen at C7 only.

## Artifacts

| Item | Value |
|---|---|
| Secret redaction | `packages/coordinator/redact.ts` — `redactSecrets`, `sanitizeValue`, `redactError` (Bearer/auth, `v5_` tokens, `ghs_`/`ghp_`/PAT, JWTs, PEM blocks, key=value secrets) |
| App auth | `packages/coordinator/auth.ts` — RS256 App JWT (iss, iat −60s, 9 min exp), exact permission table + drift check, `AppTokenManager` (cache, renew at ≤10 min, verify-new-then-revoke-old, 401 renew-once retry, single-flight, key rotation, `revokeCurrent`, safe `state()`), `generateSlotToken` |
| Backups | `packages/coordinator/backups.ts` — `VACUUM INTO` snapshot, `PRAGMA integrity_check`, SHA-256, AES-256-GCM envelope (scrypt passphrase or raw 32-byte key), off-host copy + checksum verify, retention (24 hourly + 7 daily), `BackupMonitor` (alert after 3 misses), `verifyBackupFile`, `restoreBackup` (decrypt, hash, integrity, row counts, manifest digest) |
| Ruleset/queue tooling | `packages/coordinator/settings.ts` — `V5_RULESET` (PLAN 8.2), `rulesetDrift`, `repoSettingsDrift`, `buildRulesetApplyPreview`, `applyRuleset`, `captureProtectionPayloads`, `deleteClassicProtection`, `restoreProtectionPayloads` (all live-repo writes refused unless explicit `allowLive`, CLI exposes plan/drift only) |
| Gate manifest checks | `packages/coordinator/gate.ts` — `protectedFilesFromGit` (ref, default `origin/main`), `protectedFilesFromDir`, `reportGateDrift`, `checkGateAgainstRef`, `evaluateGateFiles`, `startGateWatch` (boot + 60s poll) |
| Host hardening | `packages/coordinator/host.ts` — `validateHostConfig` (plain HTTP loopback only; non-loopback needs TLS cert/key), `AuthBackoff` (10 failures/min per source → 429 with `Retry-After` and exponential backoff; alert at 20; no global lockout), `createHardenedHost` (backoff gate + redacted request log), `startHardenedServer` |
| Fail-closed client | `packages/coordinator/client.ts` — `parseClientConfig` / `loadClientConfig` / `loadClientConfigFromEnv` (strict protocol 5.0, TLS for non-loopback, no URL credentials, v5 token), `CoordinatorClient` (protocol + auth + `Idempotency-Key` headers, typed error codes, redacted errors, no local fallback), `createClientFromFile` |
| CLI additions | `slot-token add\|rotate\|revoke [--token-file <path>]` (token file outside the repo, mode 0600, token omitted from stdout); `doctor --db <path> [--dir <checkout>]` (checkout digest match); `check-gate --db <path> --dir <checkout> [--ref origin/main]`; `backup create\|verify\|restore`; `ruleset plan\|drift` |
| Tests | `c4-auth.test.ts` (8), `c4-backups.test.ts` (5), `c4-settings.test.ts` (6), `c4-host.test.ts` (4), `c4-client.test.ts` (5), `c4-trust.test.ts` (5), plus `cli`/C2/C3 suites unchanged (34 new tests) |
| C4 PR | Tooling PR `Workflow: tooling` on `workflow/c4-host` (this doc, modules, CLI, tests, PLAN/CONTRACT updates) |

## Exit-test matrix (PLAN.md section 10, slice C4)

| # | Exit test | Result | Evidence |
|---|---|---|---|
| 1 | Clean-host restore within chosen RTO (default ≤30 min) | PASS locally; live drill pending user target/key | `c4-backups > backup is encrypted, off-host copy is verified, and restore matches integrity, row counts, and manifest digest`: fresh DB restore, `integrity_check = ok`, tables/slots/cards match, manifest digest matches, restored coordinator starts (takeover) and serves card state; temp snapshot removed. Real clean-host timing with the user's off-host target waits on the open decision. |
| 2 | Old tokens fail | PASS | Restored DB rejects a slot token rotated after the backup and accepts the pre-backup token; live C2 CLI test covers add → rotate (old token fails, new works) → revoke (fails); `c4-auth` `--token-file` test authenticates the file token and refuses paths inside the repo |
| 3 | No local write path when config is missing or protocol is wrong | PASS | `c4-client > missing config fails closed and writes no local files`, `client writes nothing to disk even when a temp directory is used for config loading`, wrong-protocol config throws `PROTOCOL_MISMATCH`, `TLS_REQUIRED` for non-loopback HTTP, network failure throws `NETWORK` with "no local fallback" |
| 4 | Key rotation works | PASS | `c4-auth > key rotation signs the next renewal with the new key and retires the old token` (JWT verifies with new public key, not old; old token revoked; invalid new key rejected and current key kept); slot token rotation covered by CLI test |
| 5 | Slot token rotation/revocation works | PASS | `cli > slot-token add, rotate, revoke; hashes only in the DB; Coordinator authenticates`; `c4-auth > slot-token --token-file writes the token outside the repo and omits it from stdout` |
| 6 | Backup integrity and off-host copy verified | PASS | `c4-backups` tests: AES-256-GCM envelope, no SQLite header/plaintext/passphrase in the file, off-host checksum verified, tamper and wrong key fail, retention keeps 24 hourly + 7 daily and prunes older copies, monitor alerts after 3 misses; CLI create/verify/restore prints no key or passphrase |
| 7 | Token hashes only, no secrets in logs/errors/audit rows | PASS | `c4-auth > state, events, and errors never contain the token or key`; `c4-auth > slot tokens are 256-bit random and redaction strips...`; `c4-host` log lines contain no token; `c4-trust > prompt-injection ...` audit/events/status contain no slot token or key; existing CLI test checks DB stores only `sha256(token)` |
| 8 | TLS/fail-closed and auth backoff pass | PASS (config + backoff + loopback); real TLS handshake not tested | `c4-host > host config: plain HTTP only on loopback...`; `failed auth is limited per source: 10/min then 429 backoff, alert after 20, no global lockout`; live loopback hardened host test: 10 × 401 then 429 + `Retry-After`, other source unaffected, protocol mismatches (426) do not count, valid token resets the streak; `createHardenedHost` 429 gate test |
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
   24 hourly + 7 daily, RTO ≤30 min manual restore. Passphrases work too.
5. **Unverified new App token is revoked.** If verification of a freshly
   minted installation token fails, the manager revokes that token (without
   counting it as a replacement) and keeps using the working token, so at most
   one active token remains.
6. **App key rotation.** `rotateKey(newPem)` validates and swaps the key; the
   next `renew()` signs with the new key, verifies the new token, and revokes
   the old token. Tests use generated RSA key pairs; no real key was read.
7. **TLS.** Non-loopback binds require cert/key material (files or PEM strings)
   and `startHardenedServer` passes it to `Bun.serve`. The config validation
   and loopback server are tested; a real TLS handshake needs a cert (planned
   at host setup with the user's host/TLS decision).
8. **Source identity.** `createHardenedHost` takes `sourceOf(request)` for the
   per-source limiter (default `'local'`). The host setup (C7 / user host
   choice) wires the real client address; behind a private VPN/proxy the
   source must be set to the forwarded client identity.
9. **`doctor --dir`** compares the approved manifest digest with the checkout
   working tree; `v5 check-gate` compares against a git ref (`origin/main` by
   default) and records drift in the DB.

## What C4 did not check (needs user or later slices)

- Real App installation token create/verify/revoke against GitHub with the real
  private key (key file deliberately not opened; fake HTTP handlers and test
  keys only).
- Real TLS certificate handshake on a LAN bind and the final coordinator host
  choice (PC, service manager, TLS/VPN, LAN bind).
- Clean-host restore timing (RTO measurement) against the real off-host target
  and the user's encryption key custody.
- Live ruleset apply, classic-protection removal, and the saved-protection
  rollback rehearsal (`v5-spike` or live; C7 only).
- GitHub write handlers and worker loop: bundle promote, PR create/reuse, CI
  gate workflow + transition, enqueue, polling, merge proof, ejection, sync PR,
  CI pacing guard, and the base-checkout scope step (C5).
- Worktrees, wait-loop prompts, PC config, load/deadlock tests (C6); cutover,
  pilot, docs/prompts rewrite (C7); v4 `packages/board/client.ts` retirement
  (C7).
