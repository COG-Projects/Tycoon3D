# Rejoin after reset, switch or new chat (workflow v5)

Use this when a chat resets, you switch chats or PCs, or you start fresh on an existing slot. The full rules are in [AGENTS.md](../../AGENTS.md) and [docs/agent-protocol.md](../agent-protocol.md).

## 1. Check the ground

```bash
git status
git fetch origin main
```

- The project is `tycoon3d`, public repository `COG-Projects/Tycoon3D`.
- Find your local `client.json` outside the repo (PC 1: `%USERPROFILE%\.tycoon3d\cutover\clients\<slot>.json`; PC 2: `%USERPROFILE%\.tycoon3d\clients\<slot>.json`). Never print or commit it.
- Check the coordinator with your fail-closed client or `GET /v5/status` (protocol `5.0`, correct instance and epoch, gate manifest ok). If the coordinator is down, stop and tell the user; do not start a second coordinator, the v4 broker or local state.
- Never edit the SQLite database, card files or runtime state by hand.

## 2. Find your trail

1. Check board state with your client status call (`GET /v5/status`): WIP, claims, reviews and sync state.
2. Workers: run `bun packages/coordinator/cli.ts worker wait --config <client.json> --cursor <last> --timeout-ms 25000` (omit `--cursor` on a fresh start) and wait for a `claimable` card or your own `card.changes`. Do not scan the database for work.
3. Reviewers: wait for `review.available` with `reviewer wait --config <client.json>`; take the oldest unleased review with `reviewer claim --config <client.json>`.
4. Your last chat message, the submit/review note on your PR, and `git worktree list` (claim worktrees live under `<repo>/.worktrees/<pc>/<slot>/`).
5. If a claim is still live for your slot, continue in its worktree. If it ended, clean leftovers with `worker reconcile --config <client.json> --repo <repo> --worktrees <repo>/.worktrees --pc <pc> --slot <slot>` (never while a claim is live).

## 3. Continue work

- **Worker with a live claim:** work only in the printed worktree and only inside the card `write_paths`. Run focused tests and `bun run typecheck`; never the full suite or `bun run check`. Confirm the lease keeper is running (`watch.enabled`); if not, run `worker heartbeat --config <client.json> --claim <claim_id>` before long steps and every few minutes. Run the pre-submit audit before `worker submit`.
- **Card in `changes`:** read the consolidated gaps, claim the new epoch in a fresh worktree, fix, run the pre-submit audit, commit and submit again. The old approval is void.
- **Reviewer:** read [reviewer-v5.md](roles/reviewer-v5.md), stay in `reviewer wait` between reviews (heartbeat at least every 5 minutes while online), drain unleased reviews first, then do pool work with `reviewer pool ...`.
- **No claim:** follow [worker-v5.md](roles/worker-v5.md) or [reviewer-v5.md](roles/reviewer-v5.md), and take the card or review the coordinator announces.
- If a previous chat left dirty files in the shared checkout, do not commit or revert them blindly; report them to the user and work in your own claim worktree.

## 4. Before you stop

1. Workers: submit the claim, or release it with `worker release --config <client.json> --repo <repo> --worktrees <repo>/.worktrees --pc <pc> --slot <slot> --claim <claim_id>`. Stop the lease keeper and heartbeats when the chat ends.
2. Reviewers: finish with a verdict or let the review lease expire, then stop heartbeats.
3. Leave handoff state in the submit note, review note or coordinator events; never write per-slot report files.
4. Clean up processes you started; never stop the shared dev server `http://127.0.0.1:5173/`.

## 5. Links

[AGENTS.md](../../AGENTS.md), [agent-protocol.md](../agent-protocol.md), [GIT_WORKFLOW.md](../GIT_WORKFLOW.md), [roles](roles/README.md), [first-message-v5.md](prompts/first-message-v5.md), [ownership.md](ownership.md), [missions.md](missions.md), [PLAN.md](../workflow-v5/PLAN.md), [PILOT-NOTES.md](../workflow-v5/PILOT-NOTES.md), [archive](../archive/README.md).
