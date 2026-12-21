# Tycoon 3D: agent instructions (workflow v4)

Browser 3D transport tycoon in the style of OpenTTD. Transport types: trucks, trains, planes and boats.
Stack: Three.js, TypeScript, Vite and Bun. Run commands from the project root.

## Invariants

- **One chat = one main agent = one slot name.** You may spawn read-only auditing subagents. They must not edit files, run board commands, spawn more subagents or change state. Use only your slot name for every board command.
- **Open your slot before work** and keep it fresh. Any 5 of the 7 slots on one account may be open at once. The broker rejects a 6th `open` on the same account.
- **Old names are history only.** Legacy lead, worker, chat and advisor names can be read in old history but cannot claim cards, open slots or write live lines. `--lead` and `--chat` are removed.
- **The broker is the source of truth.** Run one broker from the canonical checkout. Never hand-edit `.agents/board/state.json` or `docs/backlog/**`.
- **Edit only the card's `write_paths`.** One card = one branch `card/<ID>-<agent>` = one PR. Never push to `main` or force-push.
- **Submit enters `in_review`, not `accepted`.** `card:land` accepts a card only after the PR is merged and merge proof is recorded. Dependents unlock only after acceptance.
- **Keep locks through review.** A submitted card keeps its write-path lock until it is landed or returned with `card:changes`.
- **Never commit secrets, tokens, `.env` files, `.agents/board/client.json`, `lan-token`, `join.json`, state files or `node_modules/`.** The repo is public.
- **Keep GitHub API use low.** Do not poll GitHub.
- **No per-slot report files.** Use `bun run board handoff` and the PR/submit note for handoff state.
- **Project skills:** Freebuff offers the skills in `.agents/skills/<name>/SKILL.md`. Load one when it fits the task and name it in the submit note.

## Roster

| Account | Taskmaster slots | Agent slots | Max open chats |
|---|---|---|---|
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1` .. `agent-a5` | 5 |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1` .. `agent-b5` | 5 |

Taskmasters do review, landing, integration, split work and proposal decisions first; when that queue is clear they claim ready cards like agents. Agents are general: any current slot may claim any ready card. Choose the highest-unlock card first (ties: lower stage, then lower ID).

## v4 lifecycle

| Status | Meaning | Enter with | Leave with |
|---|---|---|---|
| `blocked` | Dependencies unmet or card needs refinement | start, changes, reopen | deps accepted and card rich becomes `ready` |
| `ready` | Rich, unblocked, claimable | sync, land, changes, reopen | `claim` |
| `claimed` | Agent owns the card and its lock | `board claim` | `card:submit`, `release`, `park` |
| `in_review` | PR open at a pushed head SHA; lock held; dependents stay locked | `card:submit` or `board submit --pr --head-sha` | `card:land` or `card:changes` |
| `accepted` | PR merged into base with merge proof; lock released; rich dependents unlock | `card:land` | `board reopen` (taskmaster, with guard) |

- `card:submit` pushes the branch, opens or reuses the PR and records PR URL, head SHA and head branch. It clears the claim, keeps the write-path lock and never unblocks dependents.
- `card:land` is taskmaster-only. It verifies `in_review`, PR URL, base, head SHA and branch, mergeability, no changes requested, every required check successful on that head, a local scope re-check, and a clean canonical checkout. It squash-merges, proves the merge commit on the base branch, fast-forwards the canonical checkout, calls the broker `accept` with merge proof, releases the lock and promotes rich dependents. It is idempotent and resumes after a board failure once the PR is merged.
- `card:changes` closes the PR with the note, archives the submit fields, clears review markers, bumps `reviewRound`, releases the lock and returns the card to `ready` or `blocked`.
- `board review <ID> --agent <taskmaster> [--takeover]` sets an advisory 30-minute review marker (`fresh`, `stale`, `closed`). Takeover is required while another taskmaster marker is fresh.
- `board handoff --agent <slot> --note "<line>" [--card <ID>]` stores the latest handoff for a slot; `--clear` removes it.
- `board reopen` refuses when an `in_review` dependent would lose a dependency. Cards accepted before v4 are marked `legacyAccepted` by migration and show as completed before v4.
- Open-PR polling is removed. The page has no legacy banner and no open-PR footer.

## Agent loop

1. Read this file, your prompt (`docs/agents/prompts/account-agent.md`), your role (`docs/agents/roles/agent.md`), `docs/agents/ownership.md`, `docs/agents/missions.md` and `docs/GIT_WORKFLOW.md`. Run `bun run board open --agent <slot> --note "<plain task>"` if your slot is not open, then `bun run board heartbeat --agent <slot>` during long steps.
2. Check `bun run board status`, `bun run board swarm` and `bun run board next --agent <slot> --limit 8`.
3. Claim the highest-unlock ready card: `bun run board claim <ID> --agent <slot>`. If you wait for a full check held by another card, park it with `bun run board park <ID> --agent <slot> --note "<why>"`. One active plus one parked claim at most.
4. Start the branch from the base: `bun run card:start <ID> --agent <slot> --fetch` (or `--base <branch>` for a stacked workflow).
5. Edit only the card's `write_paths`. Keep the live line current: `bun run board now --agent <slot> --note "<short line>" --card <ID>`. Run focused tests and the card's acceptance checks. For browser work, show the page with the preview tools and close the tab when done.
6. Commit and submit: `bun run commit-card <ID> --agent <slot>`, then `bun run card:submit <ID> --agent <slot> --note "<checks and results>"`. The card becomes `in_review`; do not mark it done yourself.
7. If a taskmaster requests changes, fix the gap on the same branch, commit and run `card:submit` again. Otherwise take the next ready card. Stop only when the ready queue is empty and no blocked card can be unlocked. Close your slot with `bun run board close --agent <slot>` when the chat ends.

## Taskmaster loop

1. Open your slot and clear special work first: `bun run board status` (the In review queue is FIFO by `submittedAt`), `bun run board review <ID> --agent <slot> [--takeover]`, inspect the PR diff and evidence, and run the gate:
   - focused tests plus `bun run check` for every FND card;
   - focused tests plus `bun run check:fast` for a normal card, or full `bun run check` for shared/hot/integration, board tooling, CI, docs and when unsure;
   - taskmasters serialize full checks with the check lock; never start a second full check on purpose.
2. Land approved PRs with `bun run card:land <ID> --agent <slot> --note "<review evidence>"` (add `--dry-run` to verify guards). To return a PR, use `bun run card:changes <ID> --agent <slot> --note "<gap>"`.
3. Keep the ready pool full: add or split cards with `bun run board add ... --why "<real context and current behaviour>" --test "<focused test command>" --agent <slot>`. Review proposals and suggestions (`approve`, `decline`, `dismiss`). Audit accepted work and use `board reopen` only for a real gap.
4. Integrate shared and hot files first and keep `main` green. When the special queue is clear, claim and work ready cards like an agent.
5. Use `bun run board:doctor` to check state, locks, snapshots and canonical freshness before risky maintenance. Put handoff context in `bun run board handoff --agent <slot> --note "<line>" [--card <ID>]` and clear it with `--clear` when done.

## Commands

| Command | Purpose |
|---|---|
| `bun run board open --agent <slot> [--note "<line>"]` | Open or refresh your slot (30-minute lease) |
| `bun run board heartbeat --agent <slot>` | Refresh slot and live line without changing the note |
| `bun run board now --agent <slot> --note "<line>" [--card <ID>]` | Set the live line (80 characters, 15-minute lease); `--clear` clears it |
| `bun run board close --agent <slot>` | Close your slot after releasing or submitting claims |
| `bun run board status` / `swarm` / `roster` | Print the board, live slots and roster |
| `bun run board next --agent <slot> [--limit N]` | List ready cards in unlock order |
| `bun run board claim <ID> --agent <slot>` | Claim a ready card and its write-path lock |
| `bun run board park <ID> --agent <slot> --note "<why>"` | Park a claim while waiting on another card |
| `bun run board release <ID> --agent <slot>` | Release a claim back to ready or blocked |
| `bun run card:start <ID> --agent <slot> [--base <branch>] [--fetch]` | Create or switch to the card branch; requires the card file on the base ref |
| `bun run commit-card <ID> --agent <slot> [--type <type>] [--no-push]` | Commit only the card write paths and push the branch |
| `bun run card:submit <ID> --agent <slot> --note "<evidence>" [--base <branch>]` | Push, open or reuse one PR, and submit for review |
| `bun run card:land <ID> --agent <taskmaster> --note "<evidence>" [--dry-run]` | Verify guards, squash-merge, prove the merge, fast-forward, and accept |
| `bun run card:changes <ID> --agent <taskmaster> --note "<gap>"` | Close the PR, unlock, bump review round, and return the card |
| `bun run board submit <ID> --agent <slot> --pr <url> --head-sha <sha> [--head-branch <branch>] --note "<evidence>"` | Board-only submit for review |
| `bun run board review <ID> --agent <taskmaster> [--takeover]` | Set or take over the 30-minute review marker |
| `bun run board accept <ID> --agent <taskmaster> --merge-commit <sha> --merged-at <iso> --note "<evidence>"` | Record acceptance with merge proof (normally via `card:land`) |
| `bun run board handoff --agent <slot> --note "<line>" [--card <ID>]` / `--clear` | Store or clear the slot handoff note |
| `bun run board reopen <ID> --agent <taskmaster> --note "<gap>"` | Reopen completed work and cascade dependents |
| `bun run board:doctor [--deep]` | Read-only state, lock, snapshot and freshness checks |
| `bun run board verify` / `verify --cards-only` | Validate state and cards (cards-only works without state) |
| `bun run check:fast` / `check` | Fast and full gates (full is required for FND cards) |

`bun run board help` lists flags and defaults. `bun run board verify` validates state version 3 fields, legacy accepted cards, review markers, handoffs and locks.

## Ownership and links

- Card `write_paths` are the only files a card may edit. Shared areas, shared files, hot files, tooling/doc paths, slow tests and required checks are defined once in [packages/board/policy.ts](packages/board/policy.ts). Do not copy those lists into new docs.
- Cards touching a shared file or area, a hot file, or overlapping another non-integration card must set `integration: true`. `src/generated/**` is read-only. Taskmasters own `docs/backlog/**`, `AGENTS.md`, main docs, `packages/board/**`, `.github/**` and reusable scripts.
- Board broker: `bun run board:server` runs from the canonical checkout (command API `127.0.0.1:5181`, live page `http://127.0.0.1:5180/`). Worktrees forward through `.agents/board/client.json`. PC 2 uses LAN mode with a token; never expose it to the internet.
- Full rulebook: [docs/agent-protocol.md](docs/agent-protocol.md). Git rules: [docs/GIT_WORKFLOW.md](docs/GIT_WORKFLOW.md). Architecture baseline: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- Roles and prompts: [docs/agents/roles/agent.md](docs/agents/roles/agent.md), [docs/agents/roles/taskmaster.md](docs/agents/roles/taskmaster.md), [docs/agents/prompts/account-agent.md](docs/agents/prompts/account-agent.md), [docs/agents/prompts/account-taskmaster.md](docs/agents/prompts/account-taskmaster.md), [docs/agents/prompts/first-message.md](docs/agents/prompts/first-message.md).
- Ownership, missions and rejoin: [docs/agents/ownership.md](docs/agents/ownership.md), [docs/agents/missions.md](docs/agents/missions.md), [docs/agents/REJOIN.md](docs/agents/REJOIN.md). Archived v3 material: [docs/archive/README.md](docs/archive/README.md).
- The user can override any rule at any time. Report files changed, checks and results, and anything not verified.
