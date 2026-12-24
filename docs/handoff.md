# Handoff (workflow v5)

Current state lives in the coordinator database, the board status and GitHub PRs, not in this file. There are no per-slot report files.

## Where handoff state goes

- **Submit note:** the worker's handoff to the reviewer. It starts with `## Pre-submit audit` (`Fixed:` and `Follow-ups:`) and then lists files changed, focused tests and results, skills used and known gaps. The review packet clips notes at 8,000 characters.
- **Review note:** `reviewer request-changes` sends one consolidated bulleted gap list with the PR close. `reviewer approve` binds the reviewed head SHA, scope digest and manifest digest.
- **Coordinator events and audit log:** claims, submits, reviews, queue entries, merges, acceptances, pool drafts and sync runs are recorded by the coordinator. Use `reviewer packet` and pool reports for read-back; do not infer state from chat history.
- **Pool drafts:** replacement cards and follow-up cards carry their own note and `split_of` link.

## Before a pause or the end of a chat

1. Workers: finish or submit the claim. If you abandon work, run `worker release --config <client.json> --repo <repo> --worktrees <repo>/.worktrees --pc <pc> --slot <slot> --claim <claim_id>` so the claim, lease keeper and worktree are cleaned. An ended claim reports `already_ended: true` and still removes the worktree.
2. Reviewers: finish the review with a verdict, or let the 15-minute lease expire; then stop heartbeats. Stay in `reviewer wait` while an unleased review waits, so the coordinator keeps you online.
3. Stop the lease keeper and heartbeats when the chat ends. Never write per-slot report files.
4. Do not run `worker reconcile` while a claim is live; use it only for leftover worktrees after claims ended.

## Recovery

Read [docs/agents/REJOIN.md](agents/REJOIN.md) and check coordinator health (`GET /v5/status`). Never hand-edit the coordinator database, card files or runtime state. The operator restarts the one coordinator on PC 1 and restores from the 60-second encrypted backups when needed. [docs/agent-protocol.md](agent-protocol.md) holds the full rules; archived v3 and v4 material is explained in [docs/archive/README.md](archive/README.md).
