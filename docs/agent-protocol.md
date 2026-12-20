# Agent protocol (workflow v4)

This is the single full rulebook for agents and taskmasters. `AGENTS.md` is the short entry point; this file holds the full operating rules. Links to shared path lists go to [packages/board/policy.ts](../packages/board/policy.ts) instead of copying them.

## 1. Identity, accounts and slots

The project runs 2 accounts with 7 slots each: 2 taskmasters and 5 agents. At most 5 chats per account may be open at once.

| Account | Taskmasters | Agents | Max open |
|---|---|---|---|
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1` .. `agent-a5` | 5 |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1` .. `agent-b5` | 5 |

- One chat = one main agent = one slot. You may spawn read-only auditing subagents. They may read files, search code and run read-only checks. They must not edit files, run board commands, create branches, commit, push, spawn more subagents or change state. The main agent owns all writes and board commands with its slot name.
- Use only your slot name in every command. Old lead, worker, chat and advisor names are history only; they cannot open slots, claim cards or write live lines.
- More accounts are added in `packages/board/roster.ts` only.
- The user can override any rule at any time. If the user asks for work outside a card or write path, do it, say which card normally covers it, and report the result.

## 2. Broker, state and worktrees

- The canonical checkout runs one broker: `bun run board:server` (or `live-board.cmd`). It serves the command API on `http://127.0.0.1:5181/command` and the live board on `http://127.0.0.1:5180/`. Do not start a second broker on the same PC.
- The live board is the visible state of the board. It updates over SSE and has a slower polling fallback. It shows 5 flow columns (Blocked, Ready, In work, In review, Completed), the FIFO review queue, slots, handoffs, activity and CPU meters.
- Board commands from a worktree forward through `.agents/board/client.json`. If the broker is down and `client.json` exists, the CLI stops with a clear error instead of writing divergent local state. Only remove `client.json` when you intend to work locally.
- PC 2 uses LAN mode: `bun run board:server --lan [ip]` prints a join code with a token saved in ignored `.agents/board/lan-token`. `bun run workspace join "<url#token>" --account b` links the checkout and creates its worktrees. `bun run board cpu-watch --account b` reports PC 2 CPU use to PC 1. Use trusted local networks only; never forward ports to the internet.
- `.agents/board/state.json` is runtime state. Never edit it by hand. `docs/backlog/**` is read-only for agents.
- `bun run workspace add <slot>` creates `.worktrees/<slot>` and copies `client.json`; `bun run workspace add-account a|b` creates all 7 slot worktrees for an account. One chat per worktree; one card branch per claimed card.
- State version 3 adds `in_review` and the fields `submittedAt`, `submittedBy`, `headSha`, `headBranch`, `mergedAt`, `mergeCommit`, `reviewRound`, `reviewingBy`, `reviewStartedAt`, `legacyAccepted`, plus `state.handoffs`. Version 1 and 2 states migrate automatically: accepted cards become `legacyAccepted` and the retired legacy flag is deleted.
- `bun run board:doctor [--deep]` checks state, schema, stale locks, snapshot age and canonical freshness. `bun run board verify` validates v3 combinations; `bun run board verify --cards-only` checks the card pool without state.
- Snapshots are pushed to the orphan `board-state` branch (debounced, with backoff) and stored locally. `bun run board:restore` restores atomically from a snapshot or backup, and `bun run board:reconcile` repairs drift. Restore refuses while a broker or live board command is running.

## 3. Card lifecycle v4

| Status | Meaning | How it is entered | How it is left |
|---|---|---|---|
| `blocked` | Dependencies unmet or the card is thin (needs refinement) | initial sync, reopen, changes | sync when deps are accepted and the card is rich (`cardReady`) makes it `ready`; thin cards stay blocked |
| `ready` | Rich and unblocked; claimable | sync, land promotion, changes, reopen | `board claim` makes it `claimed` |
| `claimed` | An agent owns the card and holds its write-path lock | `board claim` | `card:submit` (or board submit) makes it `in_review`; `release` returns it to ready/blocked; `park` keeps the claim while parked |
| `in_review` | PR open at a pushed head SHA; write-path lock held; dependents stay locked | `card:submit` or `board submit` with `--pr` and `--head-sha` | `card:land` accepts; `card:changes` returns it to ready/blocked |
| `accepted` | PR merged into the base with merge proof; lock released; rich dependents unlock | `card:land` (or `board accept` with merge proof) | `board reopen` by a taskmaster with a guard |

Rules:

1. **Submit does not accept.** `card:submit` pushes the branch, creates or reuses one PR, records `prUrl`, `headSha`, `headBranch`, sets `status: in_review`, clears the claim, keeps the write-path lock and never unblocks dependents. `board submit` requires `--pr <url>` and `--head-sha <sha>` (7-64 hex characters) and optionally accepts `--head-branch`.
2. **Slots may close while holding only in-review cards.** A slot lease is 30 minutes; an in-review card is not a claim.
3. **Review marker is advisory.** `board review <ID> --agent <taskmaster> [--takeover]` sets a 30-minute marker (`reviewingBy`, `reviewStartedAt`). A different taskmaster must pass `--takeover` while another marker is fresh; an expired marker can be taken over without it. Marker states are `fresh`, `stale`, `closed` (reviewer slot closed).
4. **Land after merge.** `card:land <ID> --agent <taskmaster> --note "<evidence>" [--dry-run]` requires `in_review`, a taskmaster agent, a matching PR URL, base `main` (or an explicit `--base`), head SHA and head branch, PR state open and `MERGEABLE`, no `CHANGES_REQUESTED`, every `REQUIRED_CHECKS` entry successful on that head, a fresh local scope re-check against the base, and a clean canonical checkout. It squash-merges with `gh pr merge --squash`, confirms the merge commit is on `origin/<base>`, fast-forwards the canonical checkout, calls the broker `accept` with `--merge-commit`, `--merged-at`, `--pr` and `--head-sha`, releases the lock, promotes rich dependents to `ready`, and writes history. Re-running after a board failure resumes safely once the PR is merged; re-running after acceptance is a no-op.
5. **Changes.** `card:changes <ID> --agent <taskmaster> --note "<gap>"` closes the PR with the note, appends history, archives the previous submit fields, clears `prUrl`/`headSha`/`headBranch`/review markers, bumps `reviewRound`, releases the lock and returns the card to `ready` or `blocked`. Agents fix the gap on the same branch and run `card:submit` again.
6. **Reopen guard.** `board reopen <ID> --agent <taskmaster> --note "<why>"` accepts only taskmasters and only completed cards. It refuses when an `in_review` dependent (direct or transitive) would lose an accepted dependency. Accepted dependents and ready/claimed dependents whose dependencies are now unmet cascade back to `blocked`.
7. **Accept proof.** `board accept` requires `--merge-commit` and `--merged-at`; optional `--pr` and `--head-sha` must match the submitted card. Only taskmasters may accept; cards accepted without proof are allowed only when migrated with `legacyAccepted: true`.
8. **Legacy cards.** Cards accepted before v4 show in Completed with a "Completed before v4" label. `board verify` allows a legacy card without proof and rejects `legacyAccepted` on non-accepted cards.
9. **Handoff.** `board handoff --agent <slot> --note "<one line, max 160 chars>" [--card <ID>]` stores the latest handoff per slot; `--clear` removes it. A handoff card must be a known card ID. Handoffs appear on the board and in page data.
10. **Refinement.** A blocked card that is missing real context or a focused test command (`cardReady`) is a thin card: it does not count as ready or blocked work, shows as needs refinement on the page, and is not in the ready queue.
11. **Removed legacy features.** Open-PR polling, `open-prs.json` and the open-PR page logic are removed. Do not reintroduce a legacy banner or an Open PRs checked footer.

## 4. Agent loop

1. Open your slot: `bun run board open --agent <slot> --note "<plain task>"`. If your account already has 5 open slots, stop and tell the user which chat to close.
2. Refresh your live line during long steps: `bun run board heartbeat --agent <slot>`, `bun run board now --agent <slot> --note "<short line>" [--card <ID>]` (80 characters, 15-minute lease).
3. Read the queues: `bun run board status`, `bun run board swarm`, `bun run board next --agent <slot> --limit 8`.
4. Claim the highest-unlock ready card: `bun run board claim <ID> --agent <slot>`. If a full check is blocked only by another active card, `bun run board park <ID> --agent <slot> --note "<why + blocker>"`. Maximum one active plus one parked claim.
5. Start the branch: `bun run card:start <ID> --agent <slot> --fetch` (or `--base <branch>`). The card file must exist on the base ref. This creates or switches to `card/<ID>-<slot>`.
6. Edit only `write_paths` from the card. Run focused tests (`bun test tests/<area>/` or the card's test files). Do not run full `bun run check` unless the user or your role asks.
7. Commit and push the branch: `bun run commit-card <ID> --agent <slot>`. It refuses on `main` and commits only card write paths.
8. Submit: `bun run card:submit <ID> --agent <slot> --note "<checks run and results>"`. This pushes, opens or reuses one PR and moves the card to `in_review`. Do not mark a card accepted; taskmasters land it.
9. Report files, checks and gaps, then take the next ready card. Stop only when the ready queue is empty and no blocked card can be unlocked. Close your slot with `bun run board close --agent <slot>`.

New work with no card: `bun run board propose --agent <slot> --title "<text>" --lane <lane> --why "<why needed and current behaviour>" --test "<focused test command>" [--stage n] [--size S|M|L] [--write "a,b"] [--accept "check|check"]`. Proposals stay out of the ready and blocked counts until a taskmaster approves them. Use `bun run board suggest <ID> --agent <slot> --note "<change>"` for an existing open card; `bun run board dismiss <ID> --agent <taskmaster> [--note "<why>"]` dismisses a suggestion.

## 5. Taskmaster loop

1. Open your slot and clear special work before taking a normal card.
2. Work the review queue oldest-first by `submittedAt`: `bun run board status` shows it; the live board has an In review column and queue. Set `bun run board review <ID> --agent <slot> [--takeover]` when you start a review.
3. Review the PR: `gh pr view <n>`, `gh pr diff <n>` or `git diff <base>...<branch>`, the card acceptance checks and the submit evidence. Run focused tests for the changed area and:
   - full `bun run check` for every FND card, shared/hot/integration cards, board tooling, CI, docs and rules, and when unsure;
   - `bun run check:fast` for a normal card, or full check when unsure.
   Full checks are locked and run one at a time; do not start a second one on purpose. Keep `bun run check` semantics unchanged.
4. Land with `bun run card:land <ID> --agent <slot> --note "<review evidence>"`. Use `--dry-run` to validate guards. If the PR has a real gap, use `bun run card:changes <ID> --agent <slot> --note "<gap>"`, not a direct branch edit.
5. Keep the ready pool full: `bun run board add ... --why "<real context and current behaviour>" --test "<focused test command>" --agent <slot>`. Approve or decline proposals; dismiss stale suggestions. Do not change the 160 planned cards or gate dependencies without user approval.
6. Integrate shared and hot cards first. Audit accepted work and reopen real gaps: `bun run board reopen <ID> --agent <slot> --note "<gap>"`.
7. Use `bun run board:doctor [--deep]` before maintenance. Put a short handoff on the board with `bun run board handoff --agent <slot> --note "<line>" [--card <ID>]`; clear it with `--clear` when the chat ends.
8. When special work is clear, claim and work ready cards like an agent.

## 6. Scope, branches, PRs and CI

- One card = one branch `card/<ID>-<agent>` = one PR. Never push to another agent's branch. Never push directly to `main` or force-push.
- Branch bases: normal cards use `main`; stacked workflow cards may use a workflow branch such as `workflow/v4` via `card:start --base`, `card:submit --base` and `card:land --base`.
- Commit format: `<type>(<CARD-ID>): <title>` with trailers `Card: <ID>` and `Agent: <slot>`. Types: feat, fix, test, docs, chore, refactor, perf, build, ci, revert.
- Never use `git add -A` or `git add .` while other chats work. Stage exact files. `commit-card` enforces card write paths.
- Scope checks (`bun run ci:scope`) compare the PR diff with the card write paths or the tooling paths in [packages/board/policy.ts](../packages/board/policy.ts). A non-card tooling PR uses body `Workflow: tooling`. Required check names also come from policy.
- CI runs `PR check` and `E2E smoke` on pull requests; pushes to protected branches run the full check. Branch protection requires PRs, zero required approvals, required checks, and blocks force-push and deletion; apply and verify it with the protection helper described in [docs/GIT_WORKFLOW.md](GIT_WORKFLOW.md).
- Opening browser tests or previewing a page: use the preview tools (`load_tools {group: "preview"}`), show the page in the side panel, and close the tab when done. Never stop the shared dev server `http://127.0.0.1:5173/` or close tabs another chat opened. Clean up processes you started.

## 7. Ownership and areas

- Card `write_paths` are exact; edit only those files. For direct user work with no card, edit only the files the task needs.
- Shared files, shared areas, hot files, integration queue files and tooling/doc paths are defined in [packages/board/policy.ts](../packages/board/policy.ts). Cards that touch a shared file, shared area or hot file, or that overlap another non-integration card, must set `integration: true`. Only one claim may hold a file at a time; in-review cards keep their lock.
- Taskmasters own `docs/backlog/**`, `AGENTS.md`, main docs, `packages/board/**`, `.github/**`, reusable scripts and board state (through commands only). Agents must not edit them unless the user says so. Design notes belong in `docs/design/`.
- `src/sim/` is plain TypeScript and never imports Three.js. `src/render/` reads sim state. Content is data-driven in `src/data/`. `src/generated/**` is read-only.
- Do not edit files under another active or parked claim without telling the user; if the user says go ahead, report the overlap.
- Project rules: fixed 10 ticks per second, 20 ticks per game day; no physics engine; saves are JSON in localStorage with a version bump and migration for shape changes; `src/contracts/` holds layer contracts.

## 8. Recovery and maintenance

- Before risky maintenance run `bun run board:doctor --deep` and confirm no full check is running.
- If state is missing, run `bun run board:restore` or `bun run board:reconcile`; state is never auto-initialized. `verify --cards-only` and `roster`/`help` work without state.
- Snapshots go to the `board-state` branch; local backups are kept for restore. Restore refuses while a broker or live board command is running; stop the broker first if you must restore.
- Never hand-edit state to fix a command result. Re-run the command or restore a validated snapshot.
- Rejoin after a reset: read [docs/agents/REJOIN.md](agents/REJOIN.md). Archived v3 material is explained in [docs/archive/README.md](archive/README.md) and must not be restored to active paths.
