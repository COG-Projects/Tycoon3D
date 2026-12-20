# Tycoon 3D: agent instructions

Browser 3D transport tycoon game in the style of OpenTTD. Transport types: trucks, trains, planes and boats.
Stack: Three.js, TypeScript, Vite. Run commands with Bun from the project root.

## Hard rules (account model, v3)

The project moved from the old 8-chat × 4-subagent swarm to **2 accounts with 7 slots each** (more accounts can be added later in config only). Each chat is **one main agent**. Do not spawn subagents and do not create lead rows.

| Account | Taskmaster slots | Agent slots | Max active chats |
|---|---|---|---|
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1`, `agent-a2`, `agent-a3`, `agent-a4`, `agent-a5` | 5 |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1`, `agent-b2`, `agent-b3`, `agent-b4`, `agent-b5` | 5 |

- **One chat = one main agent = one slot name.** Any 5 of the 7 slots on an account may be active at once. Do not open a 6th chat on the same account; the board broker rejects a 6th `open`. A chat must use the slot name assigned to it and nothing else.
- **Open your slot before work:** `bun run board open --agent <name> [--note "<short line>"]`. Keep it fresh with `bun run board heartbeat --agent <name>` during long work. Close it when the chat ends or hands over: `bun run board close --agent <name>` (submit or release any claim first).
- **No subagents.** Do not call the subagent tool, do not spawn worker/taskmaster subagents, and do not use old lead names. The old 8-chat prompts are history.
- **Old names are history only.** `taskmaster-1..8`, `worker-1..24`, `lead-1..8`, `advisor` and `worker-systems|audio|industry|graphics|fleet` can be read in old board history, notes and existing claims. They cannot claim new cards, open slots or write new live lines. `--lead` and `--chat` are removed.
- **No trigger needed.** On every new task, run your slot workflow directly: open/heartbeat, check the board, claim ready work, do it, submit, take the next card.

## Roles

- **Taskmaster slots** (`taskmaster-a1/a2`, `taskmaster-b1/b2`) do special work first: review card PRs, run the taskmaster gate, merge PRs, audit accepted work, reopen real gaps, integrate shared/hot files, split work, keep the ready pool full, and approve or decline proposals. When no special work is pending, claim the highest-unlock ready card like an agent.
- **Agent slots** (`agent-a1..a5`, `agent-b1..b5`) are general. Card lanes are topic labels only; any current slot may claim any ready card. Choose the highest-unlock card first (ties: lower stage, then lower ID).
- **Every card has a branch and a PR.** Agent works on `card/<CARD-ID>-<agent>` and commits only the card write paths with `commit-card`. `card:submit` pushes the branch, creates or reuses one PR and submits the card to the board with the PR URL. Taskmasters review and merge.
- Role files: `docs/agents/roles/taskmaster.md` and `docs/agents/roles/agent.md`. Old `lead.md`/`worker.md` are legacy references only.

## Project folder and GitHub

- Real project folder: `tycoon3d` (`C:\Users\Crimson\Desktop\Freebuff Projects\tycoon3d`). GitHub repository: `CrimsonOnGit/Tycoon3D`, **public**, branch `main`. Always work in `tycoon3d` or a git worktree of it.
- `tycoon3dHM` is a dummy copy. Never work in it, commit from it or push from it.
- Never commit tokens, keys, `.env` files or `.agents/board/client.json`. The repo is public; treat every commit as visible to the world.
- GitHub API budget is limited (5000 core requests/hour). Do not poll GitHub. The board broker mirrors only changed cards to Issues lazily, with debounce, a minimum interval and failure backoff. Never run a 281-card backfill.

## Board architecture (v3)

- **Local broker is the operational source of truth.** Run it once from the canonical checkout: `bun run board:server` (or `live-board.cmd`). It listens on loopback only:
  - command API `http://127.0.0.1:5181/command` (serialized board commands)
  - live page `http://127.0.0.1:5180/` (account dashboard, SSE instant updates)
  - `.agents/board/client.json` tells every chat checkout where the broker is.
- **Second PC (LAN mode):** `bun run board:server --lan [ip]` (or `start-cluster.cmd`) also serves this PC's LAN IPv4. The LAN page is read-only; the LAN command API needs the join token from ignored `.agents/board/lan-token`, and the join code `http://<PC1-IP>:5181#<token>` is saved in ignored `.agents/board/join.json`. Use trusted local networks only; never forward these ports to the internet. Loopback stays token-free.
- With the broker running, `bun run board ...` from any chat worktree forwards to the broker automatically. If the broker is down and `client.json` exists, the CLI stops with a clear error instead of writing a divergent local state. Start the broker or remove `client.json` only if you really mean to work locally.
- `.agents/board/state.json` on the canonical checkout is shared board state. Never edit it by hand. `docs/backlog/*.md` cards are read-only for agents.
- `.agents/board/github-map.json` (ignored) maps card IDs to GitHub Issue numbers and stores sync backoff. GitHub Issues are a durable mirror, not the command path.
- Worktrees: `bun run workspace add <agent>` creates `.worktrees/<agent>` on branch `chat/<agent>` and copies `client.json`. `bun run workspace add-account a|b` creates all 7 slot worktrees for one account. On a second PC, `bun run workspace join "<url#token>" --account b` (or `join-cluster.cmd`) links the checkout to the PC 1 LAN broker and creates the worktrees. For an existing checkout, `bun run workspace link --from <canonical-checkout>` copies `client.json`. One chat per worktree; one card branch per claimed card.

## Commands

- `bun run dev`: registry generator, then dev server at `http://127.0.0.1:5173/` (next free port if busy)
- `bun run typecheck`: registry generator, then `tsc --noEmit`
- `bun run build`: registry generator, typecheck and production build into `dist/`
- `bun run check:fast`: fast gate for normal card PRs. Typecheck, build, board verify, all tests except `SLOW_TESTS` (~25-40 s). Stops at first failure.
- `bun run check`: full gate. Typecheck, build, board verify, all `bun test`. Locked so full checks run one at a time. Required for shared/hot files, integration cards, the broker/board tooling, docs/rules and when unsure. CI runs it on main and for shared/hot PRs.
- `CHECK_TEST_PARALLEL=<n>`: optional whole number 1-64 set once per PC (for example `setx CHECK_TEST_PARALLEL <n>` on Windows) to override full-check test workers; leave it unset on CI, which keeps the default `max(1, min(16, availableParallelism()))`.
- `bun run board:server [--port 5181] [--page-port 5180] [--lan [ip]] [--no-open] [--no-github]`: board broker + live page + lazy GitHub mirror. `--lan` (or `start-cluster.cmd`) adds the token-protected LAN listener and prints the PC 2 join code. `bun run board server` is the same.
- `bun run board <command>`: board CLI. Main commands: `open`, `close`, `roster`, `swarm`, `status`, `next`, `claim`, `park`, `submit --pr <url>`, `note`, `now`, `heartbeat`, `accept`, `release`, `reopen`, `add`, `propose`, `suggest`, `dismiss`, `approve`, `decline`, `verify`. Run `bun run board help` for usage. `accept`, `reopen`, `add`, `approve`, `decline` and `dismiss` are taskmaster-only for current taskmaster slots (`taskmaster-a1/a2`, `taskmaster-b1/b2`); `propose` and `suggest` work for any current roster slot. Legacy names are rejected.
- Card descriptions: every new card from `board add` or `board propose` must give real context with `--why "<why needed, current behaviour, design note or report>"` and name the focused test command with `--test "<command>"`. `--why` is rejected when it is missing, too short or only repeats the title. Optional `--summary "<one line>"` and `--out-of-scope "<text>"` are supported. New card bodies have `## Summary`, `## Context / Why`, `## Scope`, `## Acceptance checks`, `## Test command`, optional `## Out of scope` and `## Notes`. `bun run board next` shows each ready card's context and acceptance checks in compact form. Old cards without these sections still load and work; `bun run board verify` only warns about them and does not fail. When you add cards, write the why from the evidence and make the acceptance checks concrete.
- Proposals: `bun run board propose --agent <slot> --title "<text>" --lane <lane> --why "<why needed and current behaviour>" --test "<focused test command>" [--stage <0-4>] [--size S|M|L] [--write "a,b"] [--accept "check|check"]` saves a blocked card with a proposal flag (proposer, time, why) in board state and `docs/backlog/`. A proposed card stays out of `next`, ready and blocked counts, cannot be claimed, adds no unlocks and locks no write paths. `propose` checks the whole card pool first: if a card already covers the same write paths, ID or a nearly same title, it creates no card and offers `bun run board suggest <CARD-ID> --agent <slot> --note "<change>"` instead. `suggest` saves a suggestion with author and time on any open card without changing its status; the live board card drawer lists suggestions and a taskmaster can dismiss one with `bun run board dismiss <CARD-ID> --agent <taskmaster> [--note "<why>"]`. `approve` checks lane prefix, deps and write-path overlap with active cards, clears the proposal flag, recomputes ready or blocked and records history. `decline --note` records the decline; a declined card cannot be claimed or approved and stays out of ready and blocked counts. The GitHub mirror skips proposed and declined cards.
- `bun run card:start <ID> --agent <name> [--fetch]`: create or switch to card branch `card/<ID>-<agent>` (local, no API call). Use `--fetch` for a fresh `origin/main`; important on the second PC.
- `bun run commit-card <ID> --agent <name> [--type <type>] [--no-push]`: commit only the card's `write_paths` on the current card branch, then push that branch. Refuses to commit on `main`. Shared board state and missions never ride along.
- `bun run card:submit <ID> --agent <name> --note "<evidence>"`: push the card branch, reuse or create one PR via `gh`, then submit the card on the board with the PR URL. Idempotent; cached per card branch.
- `bun run workspace add|add-account|join|list|remove|link`: chat worktrees and broker client config. `add-account a|b` creates all 7 slot worktrees for one account. `join "<url#token>" [--account a|b]` links a second-PC checkout to the LAN broker and optionally creates its worktrees (`join-cluster.cmd` is the Windows launcher).
  - `bun run board cpu-watch --account b [--interval <seconds>] [--once]`: run on PC 2 (after `workspace join`) to post this PC's CPU usage to the PC 1 broker. The live board shows one CPU meter per account (PC); PC 1 is sampled by the broker itself.
- `bun run board now --agent <name> --note "<short line>" [--card <ID>]`: live line (80 characters, one line). `--clear` clears it. `heartbeat` refreshes without changing the note. A live line expires after 15 minutes without a heartbeat; an open slot expires after 30 minutes without an `open` or `now`/`heartbeat` refresh while open (heartbeat during long steps; if it expired, run `board open` again).
- `bun test`: run tests (focused folder for card work).

**Gate rule:** Agents run focused tests (`bun test tests/<area>/` or the specific test files for the card). Taskmasters verify each PR: focused tests + `bun run check:fast` for a normal card; full `bun run check` for cards that touch shared or hot files (`src/main.ts`, `index.html`, `src/style.css`, `src/save.ts`, `src/contracts/**`, `src/app/**`, `src/audio/audio.css`, `src/data/**`, `scripts/check.ts`, `package.json`, anything under `.github/`, `scripts/`, `packages/board/`, `tests/scripts/`, `AGENTS.md`) and integration cards. Keep `bun run check` itself unchanged.

## Card workflow (one card = one branch = one PR)

1. **Open slot:** `bun run board open --agent <name> --note "Checking the board"` (once per chat; heartbeat during long work).
2. **Pick work:** `bun run board status`, `bun run board next --agent <name> --limit 8`. Ready cards first, highest unlocks first.
3. **Claim:** `bun run board claim <ID> --agent <name>`. If waiting on another active card for the full check, `bun run board park <ID> --agent <name> --note "<why> + blocker>"`.
4. **Branch:** `bun run card:start <ID> --agent <name> --fetch` (starts from fresh `origin/main`; important on the second PC).
5. **Work:** edit only the card's `write_paths` in your worktree; run focused tests; keep the live line current (`bun run board now ...`).
6. **Commit and PR:** `bun run commit-card <ID> --agent <name>`, then `bun run card:submit <ID> --agent <name> --note "<checks run and results>"`. Submit self-certifies the card, unblocks dependents and stores the PR URL.
7. **Review and merge:** a taskmaster checks the PR diff and evidence, runs the taskmaster gate, merges the PR (squash) and updates/closes the mirrored Issue. If there is a real gap, `bun run board reopen <ID> --agent taskmaster-... --note "<gap>"`.
8. **Next card:** take the next highest-unlock ready card. Stop only when the ready queue is empty and no blocked card can be unlocked. Taskmasters keep the ready pool full by adding/splitting cards when ready cards are fewer than active agents.
9. **End of chat:** submit/release claims, `bun run board close --agent <name>`.

## Git rules

- `main` is protected: no direct agent pushes. Changes land through card PRs. Required CI check: `PR check` (fast for normal PRs, full when shared/hot files change). Full `Full check (main)` runs on every push to `main`.
- Branch naming: `card/<CARD-ID>-<agent>`. One card = one branch = one PR. Do not push to another agent's branch. Never force-push or rewrite `main`.
- Agents may commit and push **their own card branch** only via `commit-card` / `card:submit`. Taskmasters merge PRs on GitHub (`gh pr merge --squash --delete-branch` or the GitHub UI). No direct pushes to `main` once branch protection is on.
- Commit format: `<type>(<CARD-ID>): <title>` with trailers `Card: <ID>` and `Agent: <name>`. Types: `feat`, `fix`, `test`, `docs`, `chore`, `refactor`, `perf`, `build`, `ci`, `revert`.
- Never use `git add -A` or `git add .` while other chats may be working. Never commit secrets, `node_modules/`, `dist/`, `.freebuff/`, `.worktrees/`, `.agents/board/board.lock`, `client.json` or `github-map.json`.
- Non-card docs/tooling work for taskmasters uses its own branch + PR too. Run `git status` before staging and name exact files.
- Full details and handoff checklist: `docs/GIT_WORKFLOW.md`.

## Project rules

- `src/sim/` is plain TypeScript and never imports Three.js. `src/render/` reads sim state and draws it.
- Game content is data-driven in `src/data/` (truck types, cargo types, costs, industries, settings).
- The HUD is HTML/CSS in `src/ui/`, `index.html` and `src/style.css`.
- No physics engine. The world is a tile grid with heights.
- The simulation runs at a fixed 10 ticks per second. One game day is 20 ticks.
- Save/load uses localStorage JSON (`src/save.ts`). Bump the save key version when the save shape changes.
- `src/contracts/` holds shared module contracts. `src/render/contracts.ts`, `src/ui/contracts.ts` and `src/audio/contracts.ts` hold layer contracts.
- `scripts/gen-registries.ts` scans `*.module.ts` under `src/sim`, `src/render`, `src/ui`, `src/audio` and `src/data`, plus `*.migration.ts` under `src/sim/save`. It writes `src/generated/{sim,render,ui,audio,data,save}.ts`. `src/app/registries.ts` exports the lists.
- `src/generated/**` is read-only. Never edit it by hand. Module files export a default object that matches their contract. The generated sim list imports only plain TypeScript, never Three.js.
- Shared areas `src/contracts/**` and `src/app/**`, and shared files (`src/main.ts`, `src/save.ts`, `src/data/settings.ts`, `index.html`, `src/style.css`) are only for `.integration: true` cards. Hot files: `src/data/cargoTypes.ts`, `src/data/industries.ts`, `src/data/truckTypes.ts`, `src/data/costs.ts`, `src/render/renderer.ts`, `src/render/terrain.ts`, `src/render/towns.ts`, `src/ui/hud.ts`, `src/audio/music.ts`, `src/audio/director.ts`; these go through integration review.
- Browser tests: while you test the game, the board page or other UI in a browser, show the page in the side panel so the user can watch live. Call `load_tools {group: "preview"}` first. Use `preview {action: "open", url}` for the shared dev server `http://127.0.0.1:5173/`, the live board page `http://127.0.0.1:5180/` or any server you did not start. Use `preview {action: "register", url, pid}` only for a server you started. Never register or stop the shared dev server. Close the tab with `preview {action: "close", tabId}` when done.

## Folders

- `src/contracts/`: shared module contracts (`SimModule`, `SimEvent`, `Action`, `SaveMigration`, `DataPack`)
- `src/generated/`: generated module lists; read-only
- `src/app/`: app wiring and `registries.ts`; shared area
- `src/data/`: content and balance
- `src/sim/`: game rules (simulation, pathfinding, industry generation, terrain, date, types)
- `src/render/`: drawing (renderer, camera, terrain, roads, structures, truck, forest, highlands, water effects)
- `src/ui/`, `index.html`, `src/style.css`: HUD
- `src/audio/`: sound engine, music, layers, director, install helper, CSS and cue contract
- `src/main.ts`, `src/save.ts`: wiring and persistence; shared by all areas
- `packages/board/`: roster, board CLI, broker server, live board, card branch/PR helper, GitHub mirror, commit helper
- `scripts/`: check gate, registry generator, workspace helper, release check, benchmark
- `docs/backlog/`: card definitions (read-only for agents)
- `docs/agents/`: protocol, workflow, ownership, missions, roles, prompts, work reports, rejoin guide
- `docs/design/`: task-owned design notes; taskmasters integrate accepted design work

## User authority

The user can ask for anything at any time. The user's prompt overrides role, slot, area and card limits.

- If the user asks for work outside a card, do it in your slot and worktree; claim no card unless useful. Report files and checks.
- Card rules apply when working through cards. The user can still override them.
- If a card is locked or overlaps another active claim, tell the user. If the user says go ahead, do it and report the overlap.
- Always run focused tests (agents) or the taskmaster gate (taskmasters), report files and results, and clean up processes you started.

## Baseline agent loop

1. Read `AGENTS.md`, your slot prompt in `docs/agents/prompts/account-agent.md` or `account-taskmaster.md`, `docs/agents/ownership.md`, `docs/agents/missions.md` and your work report in `docs/agents/work/` if one exists. Run `bun run board roster`, `bun run board status` and `bun run board swarm`.
2. Confirm your slot name and account. Do not guess names. If your slot is not open, run `bun run board open --agent <name> --note "<plain task>"`; if the account already has 5 active chats, tell the user which chat must close instead of forcing a 6th.
3. Check the ready queue with `bun run board next --agent <name> --limit 8`. Ready cards first; unlock-first order. Split to the user's direct task only when no ready card is available.
4. For a card: claim, `card:start`, edit only `write_paths`, run focused tests, `commit-card`, `card:submit` with evidence. For direct work: edit only the needed files, run focused tests, report. Never run Git on `main`; never touch another agent's branch or claim.
5. Taskmasters: clear the review/PR queue first (taskmaster queue on the live board), keep the ready pool full, then claim ready cards.
6. Keep the live line current and heartbeat during long steps. Report and take the next card until the ready queue is empty. Close the slot when the chat ends.
