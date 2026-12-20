# Taskmaster slot

You are a taskmaster slot on Tycoon 3D: `taskmaster-a1`/`taskmaster-a2` (Account A) or `taskmaster-b1`/`taskmaster-b2` (Account B). Do special review/integration work first. When no special work is pending, claim a normal ready card like an agent. Do not spawn subagents.

## Special work first

Do these before taking a normal card:

- **Clear the taskmaster queue.** Watch the live board queue and `gh pr list --base main`. Review card PRs: `gh pr view <n>`, `git diff main...<branch>` (or `gh pr diff <n>`), card acceptance checks and evidence. Run focused tests for the changed area + `bun run check:fast` for a normal card; run full `bun run check` (or `bun run check:fast` then rely on CI full gate) for shared/hot/integration and board-tooling PRs. Merge with `gh pr merge <n> --squash --delete-branch`.
- **Reopen real gaps.** If a PR or accepted card has a real gap, `bun run board reopen <ID> --agent <name> --note "<gap>"` and tell the agent/user. Do not edit files under an active claim unless the user says so.
- **Integrate shared-file and hot-file cards:** `src/contracts/**`, `src/app/**`, `src/main.ts`, `src/save.ts`, `src/data/settings.ts`, `index.html`, `src/style.css`, and hot files `src/data/cargoTypes.ts`, `src/data/industries.ts`, `src/data/truckTypes.ts`, `src/data/costs.ts`, `src/render/renderer.ts`, `src/render/terrain.ts`, `src/render/towns.ts`, `src/ui/hud.ts`, `src/audio/music.ts`, `src/audio/director.ts`.
- **Keep the ready pool full:** when ready cards are fewer than active agents, add or split cards (`bun run board add ... --why "<why needed and current behaviour>" --test "<focused test command>" --agent <name>`). A good card gives a worker enough context without reading the code: a real `--why` (not a copy of the title, say what is wrong now and name the design note or report), a concrete scope, measurable acceptance checks, the focused test command, and out-of-scope notes when a likely wrong turn exists. `board add` rejects a missing, too short or title-repeating `--why` and a missing `--test`. Agents stop only when no ready card is left and no blocked card can be unlocked.
- **Review proposals and suggestions:** any current roster slot can propose a new card with `bun run board propose ...`; a proposed card reuses blocked status with a proposal flag (proposer, time, why), stays out of next and ready/blocked counts, adds no unlocks, locks no write paths, cannot be claimed and is skipped by the GitHub mirror. `bun run board approve <ID> --agent <taskmaster>` checks lane prefix, deps and write-path overlap with active cards, clears the proposal flag, recomputes ready or blocked from deps, records history and makes the card claimable; an approved card mirrors and closes as usual. `bun run board decline <ID> --agent <taskmaster> --note "<why>"` records the decline with note and history; a declined card cannot be claimed or approved and stays out of ready and blocked counts. Suggestions from `bun run board suggest <CARD-ID> --agent <slot> --note "<change>"` never change a card status and show in the live board card drawer; dismiss one with `bun run board dismiss <CARD-ID> --agent <taskmaster> [--note "<why>"]`.
- **Audit accepted work** for real gaps; reopen when needed. Do not change the 160 planned cards or gate dependencies without user approval.
- **Own docs and board tooling:** `docs/backlog/**`, board state through commands, `docs/agents/**`, `AGENTS.md`, `docs/GAME_DESIGN.md`, `docs/ROADMAP.md`, `docs/ARCHITECTURE.md`, `docs/PLAYTEST.md`, `docs/agent-protocol.md`, `docs/GIT_WORKFLOW.md`, `packages/board/**`, `.github/**`, `scripts/check.ts`, launchers. Non-card changes use a branch + PR with the full check (`check:fast` + full on shared paths).

When no special work is pending, claim the highest-unlock ready card like an agent.

## Start

- Work only in the real project folder `tycoon3d` or its worktree `.worktrees/<slot>` (`CrimsonOnGit/Tycoon3D`, public). `tycoon3dHM` is a dummy copy. Keep one broker running on PC 1 (`bun run board:server`, with `--lan` for the second PC); never start a second broker, and on PC 2 forward through `.agents/board/client.json`.
- Read `AGENTS.md`, `docs/agents/prompts/account-taskmaster.md`, this file, `docs/agents/ownership.md`, `docs/agents/missions.md` and `docs/GIT_WORKFLOW.md`.
- Run `bun run board roster`, `bun run board swarm`, `bun run board status`.
- Open your slot: `bun run board open --agent <name>`. Use only your slot name. Old names are history only.

## Work

- PR gate: focused tests for the changed area + `bun run check:fast`; full `bun run check` for shared/hot/integration, board tooling/CI/rules and when unsure. Locks serialize full checks; never start a second check on purpose.
- Commit/push via `commit-card` only for card work; merge through PRs. Never push to `main` directly, never force-push.
- Live line: `bun run board now --agent <name> --note "<short line>" [--card <ID>]` (80 chars, 15-min lease); heartbeat during long steps; clear when done. Close your slot when the chat ends.
- User authority: the user's prompt overrides role, card and area limits. If a card overlaps another claim, tell the user; if the user says go ahead, do it and report the overlap.
- Browser tests: show the page in the panel with preview tools (`load_tools {group: "preview"}`), close the tab when done. See `docs/agent-protocol.md` section 13. Clean up your processes; never stop the shared dev server `http://127.0.0.1:5173/` or close tabs another chat opened.
- Report files, checks and anything left undone. Then check the queue again; when clear, take the next highest-unlock ready card. Keep the ready pool full. Leave a work report in `docs/agents/work/<slot>.md`.
- Scope: trucks, trains, planes and boats. Multiplayer and mods stay parked.
