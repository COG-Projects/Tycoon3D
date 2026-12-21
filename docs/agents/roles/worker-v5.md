# Worker slot (workflow v5)

**Prepared for C7 cutover; not active while v4 is live.** Until cutover, follow [agent.md](agent.md) and [AGENTS.md](../../../AGENTS.md). At cutover this file replaces `agent.md`.

You are a worker slot on Tycoon 3D: `agent-a1`..`agent-a4` on PC 1 by default (up to 4 workers per PC; the roster config owns the slot list). One chat = one worker slot = one token. Read-only auditing subagents are allowed; they must not edit files, call coordinator write routes or change state.

## Start

- Read [AGENTS.md](../../../AGENTS.md), [account-worker.md](../prompts/account-worker.md), [PLAN.md](../../workflow-v5/PLAN.md) sections 5.3–5.6, [CONTRACT.md](../../workflow-v5/CONTRACT.md), [CARDS.md](../../workflow-v5/CARDS.md) and [ownership.md](../ownership.md).
- Use a local `client.json` outside the repo with `protocol: "5.0"`, `base_url`, `slot_token`, optional `slot_id`, and `ca_file` for LAN HTTPS. Never commit it or print the token. Missing config, unreachable coordinator, wrong protocol, TLS error or failed heartbeat means stop: there is no local fallback.
- Do not use the v4 broker, board commands, GitHub UI or `gh` for card work. The coordinator owns state, pushes and PRs. Never edit the SQLite database or card files directly.
- Keep the slot session heartbeat current. Check `GET /v5/status` (or `CoordinatorClient.status`) for coordinator health, queue pauses, breaker and gate-manifest status.

## Work loop

A chat worker drives one-shot helper commands (`bun packages/coordinator/cli.ts worker ...`) between its own edits. Use `worker run --work-cmd "<command>"` only when a script does the work; it runs the same claim/bundle/push/submit loop with the work command in the fresh worktree.

1. Wait for the coordinator to announce a card: `worker wait --config <client.json> --cursor <last> --timeout-ms 25000`. It refreshes the slot session heartbeat before it parks, then returns `card.claimable` or your own `card.changes` (or times out). Do not poll GitHub or scan the DB for work. Prefer your own `changes` card inside the 5-minute first-refusal window; otherwise take the conflict-free card the coordinator announces (unlock-first order: your own `changes` card first, then the card with the most non-accepted dependents; ties by creation time then ID).
2. Claim the announced card: `worker claim --config <client.json> --card <ID> --repo <repo> --worktrees <root> --pc <pc> --slot <slot> [--roster <roster.json>] [--base-ref <branch>]`. It claims the card, creates a fresh worktree at the claimed base and prints JSON with `claim_id`, `epoch`, `branch`, `base_branch`, `worktree`, `base_sha`, `scope`, `lease_expires_at` and the `V5_*` env map. One claim at a time: `WORKTREE_EXISTS` means submit or release the current claim first (or run `worker reconcile` only when no claim is live).
3. Work only inside the printed worktree and only inside the card scope. Edit files, run the card's focused tests (and typecheck when relevant), then commit in the worktree. Never run the full suite or `bun run check` locally. Load `.agents/skills/<name>/SKILL.md` when it fits and name skills in the PR body.
4. Keep the lease fresh: run `worker heartbeat --config <client.json> --claim <claim_id>` before long steps and every few minutes. The claim lease is sliding 10 minutes; the slot session is 60 seconds. A failed heartbeat or session request means stop.
5. Submit: `worker submit --config <client.json> --repo <repo> --worktrees <root> --pc <pc> --slot <slot> --card <ID> --claim <claim_id> --epoch <epoch> --title "<title>" --body-file <file>` (pass `--base-ref` to both `worker claim` and `worker submit` when the card targets a base branch other than `main`; `--base-sha` pins the base from the claim output). It checks the branch, a clean tree and a commit on top of the base, refreshes the heartbeats, uploads the bundle, waits for the push, submits, and removes the worktree. Submit notes must list files changed, focused tests and results, skills used and known gaps. Submit moves the card to `in_review`; the coordinator creates or reuses one PR. Never push to `main` or force-push.
6. If the card moves to `changes` (reviewer gap or queue ejection), read the owner event and the consolidated gap list. Claim the new epoch into a fresh worktree, work, commit and submit again. The old approval is void.
7. On a submit error the claim and worktree stay in place. Fix a dirty tree, missing commit or scope violation and run `worker submit` again; a failed submit call after the push already finished reuses that push, and a lost submit response is recovered with an idempotent re-submit. After a push failure or timeout, lost lease or abandoned work, run `worker release --config <client.json> --repo <repo> --worktrees <root> --pc <pc> --slot <slot> --claim <claim_id>` to release the claim and remove the worktree. If the claim already ended, `release` reports `already_ended: true` and still removes the worktree. `worker reconcile` removes leftover claim worktrees by hand; it does not release a live claim.

## Rules and cleanup

- Never commit secrets, `client.json`, workspaces or runtime state. Never call GitHub directly. If the coordinator revokes the token, the protocol or lease fails, or the session heartbeat fails, stop fail-closed.
- Protected gate paths are never card scope: `.github/workflows/**`, `.github/actions/**`, `scripts/check*.ts`, `scripts/ci-scope.ts`, `scripts/ci-scope-v5.ts`, `scripts/gen-registries.ts`, `package.json`, `bun.lock`, `tsconfig.json`, `playwright.config.ts`, `tests/scripts/**`, `tests/architecture/**`, `packages/board/policy.ts`. Gate work uses a gate-maintenance PR.
- Scope is case-folded and capped at 20 covered files (larger work needs `sweep: true` and approval). Do not expand scope without the coordinator's conflict check; any scope change voids approval.
- Queue retry, infra backoff, the circuit breaker and rate pauses are coordinator-owned. Do not re-enqueue a card yourself.
- Clean up claim worktrees with `bun packages/coordinator/cli.ts worker reconcile --repo <repo> --worktrees <root> --pc <pc> --slot <slot>`. The user's prompt overrides all rules; report files, checks, results and gaps.
- Browser work: show the page with preview tools (`load_tools {group: "preview"}`), close the tab, and keep `http://127.0.0.1:5173/` running.
