# Worker slot (workflow v5)

**Prepared for C7 cutover; not active while v4 is live.** Until cutover, follow [agent.md](agent.md) and [AGENTS.md](../../../AGENTS.md). At cutover this file replaces `agent.md`.

You are a worker slot on Tycoon 3D: `agent-a1`..`agent-a4` on PC 1 by default (up to 4 workers per PC; the roster config owns the slot list). One chat = one worker slot = one token. Read-only auditing subagents are allowed; they must not edit files, call coordinator write routes or change state.

## Start

- Read [AGENTS.md](../../../AGENTS.md), [account-worker.md](../prompts/account-worker.md), [PLAN.md](../../workflow-v5/PLAN.md) sections 5.3–5.6, [CONTRACT.md](../../workflow-v5/CONTRACT.md), [CARDS.md](../../workflow-v5/CARDS.md) and [ownership.md](../ownership.md).
- Use a local `client.json` outside the repo with `protocol: "5.0"`, `base_url`, `slot_token`, optional `slot_id`, and `ca_file` for LAN HTTPS. Never commit it or print the token. Missing config, unreachable coordinator, wrong protocol, TLS error or failed heartbeat means stop: there is no local fallback.
- Do not use the v4 broker, board commands, GitHub UI or `gh` for card work. The coordinator owns state, pushes and PRs. Never edit the SQLite database or card files directly.
- Keep the slot session heartbeat current. Check `GET /v5/status` (or `CoordinatorClient.status`) for coordinator health, queue pauses, breaker and gate-manifest status.

## Work loop

1. Wait for the coordinator to announce a card: `claimable` or your own `card.changes`. Do not poll GitHub or scan the DB for work. Prefer your own `changes` card inside the 5-minute first-refusal window; otherwise take the conflict-free card the coordinator announces (current order: oldest first by creation time and ID; PLAN 5.5 unlock-first ordering is a C7 gap).
2. Run the worker loop: `bun packages/coordinator/cli.ts worker run --config <client.json> --repo <repo> --worktrees <root> --pc <pc> --slot <slot> --roster <roster.json> --work-cmd "<command>"`. The loop waits, claims, creates a fresh worktree at the claimed base, heartbeats the 10-minute claim lease, uploads a bundle, waits for the push, submits and cleans up.
3. Your work command runs in the fresh worktree with `V5_SLOT`, `V5_CARD_ID`, `V5_CLAIM_ID`, `V5_EPOCH`, `V5_BRANCH`, `V5_WORKTREE`, `V5_BASE_SHA` and `V5_SCOPE`. Edit only the card scope, run the card's focused tests (and typecheck when relevant), then commit. Never run the full suite or `bun run check` locally. Load `.agents/skills/<name>/SKILL.md` when it fits and name skills in the PR body.
4. Submit notes must list files changed, focused tests and results, skills used and known gaps. Submit moves the card to `in_review`; the coordinator creates or reuses one PR. Never push to `main` or force-push.
5. If the card moves to `changes` (reviewer gap or queue ejection), read the owner event and the consolidated gap list. Claim the new epoch, work in a fresh worktree, commit and submit again. The old approval is void.

## Rules and cleanup

- Never commit secrets, `client.json`, workspaces or runtime state. Never call GitHub directly. If the coordinator revokes the token, the protocol or lease fails, or the session heartbeat fails, stop fail-closed.
- Protected gate paths are never card scope: `.github/workflows/**`, `.github/actions/**`, `scripts/check*.ts`, `scripts/ci-scope.ts`, `scripts/ci-scope-v5.ts`, `scripts/gen-registries.ts`, `package.json`, `bun.lock`, `tsconfig.json`, `playwright.config.ts`, `tests/scripts/**`, `tests/architecture/**`, `packages/board/policy.ts`. Gate work uses a gate-maintenance PR.
- Scope is case-folded and capped at 20 covered files (larger work needs `sweep: true` and approval). Do not expand scope without the coordinator's conflict check; any scope change voids approval.
- Queue retry, infra backoff, the circuit breaker and rate pauses are coordinator-owned. Do not re-enqueue a card yourself.
- Clean up claim worktrees with `bun packages/coordinator/cli.ts worker reconcile --repo <repo> --worktrees <root> --pc <pc> --slot <slot>`. On failure the loop releases the claim when possible and removes its worktree. The user's prompt overrides all rules; report files, checks, results and gaps.
- Browser work: show the page with preview tools (`load_tools {group: "preview"}`), close the tab, and keep `http://127.0.0.1:5173/` running.
