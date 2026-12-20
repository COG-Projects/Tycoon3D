# Agent protocol (account model, v3)

Shared rulebook for every Tycoon 3D chat. Read it with `AGENTS.md`, your role file in `docs/agents/roles/`, your prompt template in `docs/agents/prompts/` and `docs/agents/missions.md`.

## 1. Structure: 2 accounts, 7 slots each, 5 active chats per account

The old 8-chat × 4-subagent swarm is retired. There are **2 accounts** and each account has **7 named slots**: 2 taskmaster slots and 5 agent slots. Any 5 of the 7 slots may be open at once. One chat = one main agent = one slot. There are no subagents and no separate lead rows.

| Account | Taskmaster slots | Agent slots | Max active chats |
|---|---|---|---|
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1`, `agent-a2`, `agent-a3`, `agent-a4`, `agent-a5` | 5 |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1`, `agent-b2`, `agent-b3`, `agent-b4`, `agent-b5` | 5 |

- The roster lives in `packages/board/roster.ts`. More accounts are added later by config only (`ACCOUNTS`): names, slots and limits are generated from it.
- **One chat = one main agent.** Do not spawn subagents. Do not use old lead names or `--lead`/`--chat` commands.
- **Active chat limit:** the broker enforces max 5 open slots per account. `bun run board open --agent <name>` fails when the account is full and lists the open slots. When that happens, ask the user which chat to close; do not bypass the limit.
- **Old names are history only:** `taskmaster-1..8`, `worker-1..24`, `lead-1..8`, `advisor` and `worker-systems|audio|industry|graphics|fleet` can still be read in old board history, notes and existing claims. They cannot claim new cards, open slots or write new live lines. `commit-card` and `card-flow` reject them.
- **Agents** are general. Card lanes are topic labels only; any current slot may claim any ready card. Choose the highest-unlock card first (ties: lower stage, then lower ID).
- **Taskmasters** do special work first: review PRs, run the taskmaster gate, merge PRs, audit accepted cards, reopen real gaps, integrate shared/hot files, split work and keep the ready pool full. When no special work is pending, claim a ready card like an agent.

## 2. User authority

The user can ask for anything at any time. The user's prompt overrides role, slot, area and card limits.

- If the user asks for work outside a card or beyond a card's write paths, do it and report it. Say which card normally covers it.
- If a card is locked or overlaps another active claim, tell the user. If the user says go ahead, report the overlap.
- Always run focused tests (agents) or the taskmaster gate (taskmasters), report files and results, and clean up processes you started.

## 3. Board architecture and live page

- **Broker:** `bun run board:server` (or `live-board.cmd`) runs one local broker from the canonical checkout:
  - `POST http://127.0.0.1:5181/command` — serialized board commands; all chats share this one writer.
  - `GET http://127.0.0.1:5180/` — live board page with SSE (`/api/events`) and JSON (`/api/board`).
  - `GET http://127.0.0.1:5181/health` — health, sync status.
- **Second PC (LAN mode):** start the PC 1 broker with `--lan [ip]` (or `start-cluster.cmd`). It also listens on this PC's LAN IPv4: the LAN live page is read-only, and the LAN command API requires `Authorization: Bearer <token>`. The token lives in ignored `.agents/board/lan-token`; the join code `http://<PC1-IP>:5181#<token>` is printed and saved in ignored `.agents/board/join.json`. On PC 2 run `bun run workspace join "<join code>" --account b` (or `join-cluster.cmd`): it verifies the broker, writes `client.json` with the token, and creates the 7 Account B worktrees. Never start a second broker on PC 2, never commit `lan-token`/`join.json`, and never forward these ports to the internet.
- The broker writes `.agents/board/client.json` (ignored). With it present, `bun run board ...` from any chat worktree forwards to the broker automatically. If the broker is unreachable, the CLI stops with a clear error instead of writing local state. Never commit `client.json`.
- **Board state:** `.agents/board/state.json` on the canonical checkout. Do not edit it by hand. `docs/backlog/*.md` is read-only for agents.
- **Live board page:** dark-glass dashboard with Account A/B zones, 7 slot tiles per account, 5-chat meter, flow board (Blocked / Ready / Claimed / Accepted), taskmaster queue, live activity, check-ins, stalled alerts, search, lane chips, detail drawer, EN/DE toggle, reduced-motion support and keyboard access (`/` search, `L` language, `Esc` close drawer). It connects with `EventSource('/api/events')` and refreshes immediately after every broker command; a 5 s poll covers reconnects.
- **Standalone page:** `bun packages/board/board-page.ts [--port <n>] [--no-open]` serves the same page read-only without the broker (no SSE push; poll fallback).
- **GitHub mirror:** the broker mirrors only changed/new cards to GitHub Issues lazily. No bulk backfill, no polling; per-card Issue create/edit, close on accepted, reopen on reopened; debounced 4 s, min 15 s between runs, max 2 cards per run, exponential backoff (1, 2, 4 … 30 min) on failure. Mapping lives in ignored `.agents/board/github-map.json`. Local broker state is the operational source of truth.
- **Worktrees:** `bun run workspace add <agent>` creates `.worktrees/<agent>` on `chat/<agent>` and copies `client.json`. `bun run workspace add-account a|b` creates all 7 slot worktrees for one account. `bun run workspace join "<url#token>" [--account a|b]` links a second-PC checkout to the LAN broker and optionally creates that account's worktrees. `bun run workspace link --from <canonical>` copies `client.json` into an existing checkout.

## 4. Card format

Each card file `docs/backlog/<ID>.md` has front matter with `id`, `title`, `lane`, `stage`, `size`, `planned`, `deps`, `write_paths`, `acceptance` and optional `integration: true`. Added cards omit `planned: true`. The 160 planned cards and gate dependencies do not change without user approval. `lane` is a topic label only; it does not limit who may claim the card.

New cards (`board add` and `board propose`) must also carry real description text so an independent worker can start from the card:

- `--why "<text>"` is required. It gives the context: why the change is needed, what the current behaviour is and which design note or report applies. It is rejected when missing, too short or only a copy of the title (for example `"Wire town demand into the live tick"` for the title `Wire town demand into the live tick`).
- `--test "<command>"` is required. It names the focused test command a worker should run, for example `bun test tests/towns/`.
- Optional `--summary "<one line>"` sets the Summary. Without it the Summary is the first sentence of `--why`.
- Optional `--out-of-scope "<text>"` records what the card must not change.

The card body has these sections in order: `## Summary`, `## Context / Why`, `## Scope`, `## Acceptance checks` (from `--accept`), `## Test command`, optional `## Out of scope`, and `## Notes`.

Old cards that do not have `Context / Why` or `Test command` still load, claim, submit and verify. `bun run board verify` prints one warning that lists thin old cards; it does not fail because of them. Only cards created after this rule need the new sections. `bun run board next` shows each ready card's context and acceptance checks in a compact form (and `board next --json` adds `context` and `test_command` next to the existing keys).

## 5. Claims and slots

- `bun run board open --agent <name> [--note "<short line>"]` opens your slot (max 5 per account).
- `bun run board heartbeat --agent <name> [--note "<short line>"] [--card <ID>]` refreshes your open slot and live line. An open slot expires after 30 minutes without an `open` or `now`/`heartbeat`/`--clear` refresh while open; if it expired, run `board open` again. A live line expires after 15 minutes without heartbeat. Claim/note do not refresh the slot lease.
- `bun run board close --agent <name>` closes your slot and clears your live line. Refuses while you hold a claimed card; submit or release first. `--force` closes the slot without releasing the claim (taskmaster takeover).
- Any current slot may claim any ready card. Legacy names cannot claim new cards; they can still submit, park or release an existing old claim.
- Only one active claim can hold a file at a time. A parked claim stays owned and still blocks overlapping write paths. An agent may hold one active plus one parked claim. A claim older than 90 minutes without a note is released.
- Direct user work does not need a card claim.

## 6. Statuses and live lines

`blocked` → `ready` → `claimed` → `accepted`. A code-complete claim blocked only by another active card can be `parked` (still claimed, flagged). Taskmasters can `reopen` accepted cards with a real gap. Submit self-accepts a card with evidence and unblocks dependents.

Live line: 80 characters, one line. `--card <ID>` links a card. Claim, park, submit, release and accept clear the live line for that card. Every board write records activity and simplified description for the live page.

## 7. Commands

Run from any chat worktree (broker forwarding applies automatically) or the canonical root:

- `bun run board help` — full usage.
- `bun run board roster [--json]` — 14 slot names, accounts, limits and legacy note.
- `bun run board swarm [--json]` — accounts, slots, open flags, status, card, live line, activity.
- `bun run board open --agent <name> [--note "<short line>"]` / `close --agent <name> [--force]`
- `bun run board status [--json]` — counts, ready cards, claims, live, activity.
- `bun run board next [--agent <name>] [--limit <n>] [--json]` — claimable ready cards, unlock-first.
- `bun run board claim <id> --agent <name>`
- `bun run board park <id> --agent <name> --note "<why + blocker>"`
- `bun run board submit <id> --agent <name> --note "<checks run and results>" [--pr <url>]` — evidence required; PR URL from `--pr` or evidence text is stored and shown on the live board and mirror Issue.
- `bun run board note [<id>] --agent <name> --note "<text>"` — check-in or card note; refreshes claim lease.
- `bun run board now --agent <name> --note "<short line>" [--card <ID>]` / `--clear` / `now [--json]`
- `bun run board heartbeat --agent <name> [--note "<short line>"] [--card <ID>]`
- `bun run board accept <id> --agent <name> --note "<evidence>"` (taskmaster audit)
- `bun run board release <id> --agent <name> [--note "<text>"]`
- `bun run board reopen <id> --agent <name> --note "<gap>"` (taskmaster; reopens dependents too)
- `bun run board add --id <ID> --title "<text>" --stage <0-4> --lane <lane> --size S|M|L --deps "A,B" --write "path,path" --accept "check|check" --why "<why needed and current behaviour>" --test "<focused test command>" [--summary "<one line>"] [--out-of-scope "<text>"] [--integration] --agent <name>`
- `bun run board verify [--json]` — cards, dependencies, locks, live lines, open slots.
- `bun run card:start <ID> --agent <name> [--base main] [--fetch]`
- `bun run commit-card <ID> --agent <name> [--type <type>] [--no-push]` — commits only card write paths on the current card branch and pushes that branch; refuses on `main`.
- `bun run card:submit <ID> --agent <name> --note "<evidence>" [--title <text>] [--no-board]` — pushes branch, reuses/creates one PR via `gh`, submits with `--pr`.
- `bun run workspace add|add-account|join|list|remove|link` — worktrees; `add-account a|b` creates all 7 slots of one account; `join "<url#token>" [--account a|b]` links a second PC to the LAN broker.

## 8. Work loop

### Agent slot

1. Open your slot if needed (`board open`), check `board status` and `board next --agent <name> --limit 8`.
2. Claim the highest-unlock ready card (`board claim`). If the ready queue is empty, ask the user or pick direct work; taskmasters keep the pool full.
3. `bun run card:start <ID> --agent <name> --fetch` (fresh `origin/main`; drop `--fetch` only when offline).
4. Edit only the card's `write_paths`. Run focused tests (`bun test tests/<area>/` or the specific files). Keep the live line current; heartbeat during long steps.
5. `bun run commit-card <ID> --agent <name>` then `bun run card:submit <ID> --agent <name> --note "<checks and results>"`.
6. Report, then take the next highest-unlock ready card. Stop only when the ready queue is empty and no blocked card can be unlocked. Close your slot when the chat ends.

### Taskmaster slot

1. Open your slot; check the taskmaster queue on the live board and `bun run board status`.
2. Clear the queue first: review card PRs (`gh pr view`, `git diff main...<branch>`), check evidence, run focused tests + `bun run check:fast` (full `bun run check` for shared/hot/integration), merge with `gh pr merge --squash --delete-branch`. If there is a real gap, `board reopen` and tell the agent; do not edit files under an active claim unless the user says so.
3. Audit accepted work; reopen real gaps. Keep the ready pool full: add or split cards when ready cards are fewer than active agents.
4. When the queue is empty, claim and work a ready card like an agent.
5. Close your slot when done.

## 9. Shared files and integration

- Shared areas: `src/contracts/**`, `src/app/**`.
- Shared files: `src/main.ts`, `src/save.ts`, `index.html`, `src/style.css`, `src/data/settings.ts`.
- Only cards with `integration: true` may edit shared areas/files unless the user says otherwise. Taskmasters review and integrate these cards.
- Hot files: `src/data/cargoTypes.ts`, `src/data/industries.ts`, `src/data/truckTypes.ts`, `src/data/costs.ts`, `src/render/renderer.ts`, `src/render/terrain.ts`, `src/render/towns.ts`, `src/ui/hud.ts`, `src/audio/music.ts`, `src/audio/director.ts`. Hot-file cards go through integration review.
- Set `integration: true` when a card touches a shared file/area, lists a hot file, or overlaps a non-integration card's write paths. `bun run board verify` warns only about unjustified integration cards.
- `src/generated/**` is read-only for all agents. `docs/backlog/**` is read-only for agents.
- Board tooling/shared workflow files (`.github/**`, `scripts/**`, `packages/board/**`, `tests/scripts/**`, `AGENTS.md`, `package.json`) count as shared/hot changes: full `bun run check` is required.

## 10. Parked claims

If a card is code-complete but the full check fails only in another agent's active card, run `bun run board park <id> --agent <name> --note "<why + blocking card>"`. The parked claim stays yours and still blocks overlapping write paths. Submit it when the check is green. One active + one parked claim max.

## 11. Acceptance and PR review

- Agent submission self-certifies with evidence and unblocks dependents immediately. A taskmaster reviews the PR and merges it; a taskmaster may audit accepted work later and reopen a card with a real gap.
- Taskmaster gate for a normal card: focused tests for the changed area + `bun run check:fast` before merging.
- Full `bun run check` for cards touching shared/hot files, integration cards, board tooling/CI/docs rules and when unsure. CI runs full check on `main` and on shared/hot PRs; normal PRs run `check:fast`.
- Taskmasters never change the 160 planned cards or gate dependencies without user approval.

## 12. Prompts, roles and work reports

- `docs/agents/prompts/account-agent.md`, `account-taskmaster.md`, `first-message.md`: current prompt templates. Old `chat-1..8.md`, `swarm-lead.md` and `swarm-worker.md` are legacy history.
- `docs/agents/roles/taskmaster.md`, `docs/agents/roles/agent.md`: role files. Old `lead.md`/`worker.md` are legacy.
- `docs/agents/work/`: per-chat work reports (`<slot>.md`, template in `TEMPLATE.md`) used for warm re-entry.
- `docs/agents/REJOIN.md`: how to rejoin after a chat reset or account switch.

## 13. Browser tests and cleanup (unchanged)

1. Call `load_tools {group: "preview"}` first.
2. Show the page before testing: `call_tool preview {action: "open", url}` for the shared dev server `http://127.0.0.1:5173/`, the live board `http://127.0.0.1:5180/` or any server you did not start; `preview {action: "register", url, pid}` only for a server you started. Never register/stop the shared dev server.
3. Test in that tab with `preview_page` and `preview_debug`. A headless script does not replace the visible tab.
4. Close the tab with `preview {action: "close", tabId}` when done.

Cleanup: stop every browser, tab, preview server, dev server and headless test process you started. Never stop the shared dev server at `http://127.0.0.1:5173/` or close tabs another chat opened. Run `bun run dev` only when your task needs the game.

## 14. Git and GitHub

- Real folder `tycoon3d`; repo `CrimsonOnGit/Tycoon3D` is **public**. `main` is protected: PR required, required check `PR check`, force-push and deletion blocked.
- One card = one branch `card/<ID>-<agent>` = one PR. Agents commit/push only their own card branch via `commit-card`/`card:submit`. Taskmasters merge PRs. Never push to `main` directly, force-push or rewrite `main`.
- GitHub API: use `gh` OAuth. Do not poll; the broker batches and backs off. Do not create Issues manually for all cards.
- Never commit secrets, tokens, SSH keys, `.env` files, `client.json`, `github-map.json`, `node_modules/`, `dist/`, `.freebuff/`, `.worktrees/`.
- Full details: `docs/GIT_WORKFLOW.md`.
