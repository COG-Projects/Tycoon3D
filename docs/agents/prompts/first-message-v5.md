# First message / chat setup checklist (workflow v5)

Paste one line as the first message of a new chat. Fill `<slot>` and `<pc>` from the roster.

**Worker slot:** "You are `<slot>` (for example `agent-a1`), a v5 worker slot on `<pc>` (for example `pc1`). Read `AGENTS.md` and follow `docs/agents/prompts/account-worker.md`. Use only your local `client.json`. Wait for a coordinator card wake with `worker wait`, claim with `worker claim` into the fresh worktree (it starts a background lease keeper; use `worker heartbeat` only if `watch.enabled` is false), run focused tests, commit, and submit with `worker submit` (or `worker release` to abandon)."

**Reviewer slot:** "You are `<slot>` (for example `taskmaster-a1`), a v5 reviewer slot on `<pc>` (for example `pc1`). Read `AGENTS.md` and follow `docs/agents/prompts/account-reviewer.md`. Use only your local `client.json`. Wait for `review.available` with `reviewer wait`, take the oldest unleased review with `reviewer claim`, read the coordinator review packet with `reviewer packet`, keep the lease fresh with `reviewer heartbeat` while you read, and apply one verdict with `reviewer approve` or `reviewer request-changes` (scripted loops use `reviewer run --review-cmd`). Do non-locking pool work with `reviewer pool ...` when no review waits."

## Roster (default, config-driven)

Pilot setup (user decision 2026-12-21): **2 PCs with 1 Freebuff client each = 10 chats** (2 reviewers + 8 workers): pc1 `taskmaster-a1` (reviewer) + `agent-a1`..`agent-a4` (workers); pc2 `taskmaster-b1` (reviewer) + `agent-b1`..`agent-b4` (workers). Roster file: [`docs/workflow-v5/pilot-roster.json`](../../workflow-v5/pilot-roster.json); runbook: [`docs/workflow-v5/PILOT-NOTES.md`](../../workflow-v5/PILOT-NOTES.md). The plan's full layout for 5 PCs is one reviewer + four workers per PC = 25 chats; the roster config (`pcs[]` with `workers`, `reviewers`, `max_open`) owns slot names, so growth is config only.

## Setup

1. The coordinator runs on PC 1 (`serve` with TLS for LAN, backups and the App flags). Agent PCs hold no GitHub keys and no App key.
2. Each slot gets its own token issued outside the repo (`slot-token add --role worker|reviewer`) and a `client.json` outside the repo: `protocol: "5.0"`, `base_url`, `slot_token`, optional `slot_id`, and `ca_file` for LAN self-signed HTTPS. Client files: PC 1 `%USERPROFILE%\.tycoon3d\cutover\clients\<slot>.json`; PC 2 `%USERPROFILE%\.tycoon3d\clients\<slot>.json`; roster on both PCs `%USERPROFILE%\.tycoon3d\pilot-roster.json`.
3. Each PC has the project checkout, a worktree root for claims (`<repo>/.worktrees`, inside the repo and gitignored so `node_modules` resolves) and the roster file. Chat workers use `worker wait`, `worker claim`, `worker heartbeat`, `worker submit`, `worker release` and `worker reconcile`; automated worker runs use `worker run --roster <file> --pc <pc> --slot <slot> --work-cmd "<command>"`. Chat reviewers use `reviewer wait`, `reviewer claim`, `reviewer packet`, `reviewer heartbeat`, `reviewer approve` and `reviewer request-changes`; automated reviewer runs use `reviewer run --roster <file> --pc <pc> --slot <slot> --review-cmd "<command>"`; `reviewer pool report|drafts|show|propose|approve|reject|withdraw|split|audit|sync` does pool work and syncs approved card drafts.
4. Do not start a v4 broker, board server or board commands for v5 work. Do not poll GitHub or use the GitHub UI.

## Checklists

- [ ] My `client.json` and slot token are outside the repo and not printed.
- [ ] Coordinator status is reachable: protocol `5.0`, correct instance/epoch, gate manifest `ok`.
- [ ] My slot is a worker or reviewer in the roster and my role matches the prompt.
- [ ] I know the current work: workers wait for `claimable`/`card.changes`; reviewers wait for `review.available` and take the oldest unleased review first.
- [ ] Project skills are available in `.agents/skills/<name>/SKILL.md`; I load one when it fits and name it in the PR or review note.
- [ ] Workers: one claim at a time; `worker claim` starts the lease keeper; run `worker heartbeat --claim <id>` only if `watch.enabled` is false.
- [ ] Before stopping: submit or release claims first (`worker reconcile` removes worktrees only and never releases a live claim), stop heartbeats.
- [ ] Any config, protocol, TLS, auth, lease or session failure stops work; there is no local fallback.
