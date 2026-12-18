# Tycoon 3D

A browser 3D transport tycoon game in the style of OpenTTD. Build roads, rail, docks and airports, connect industries and towns, and grow a fleet of trucks, trains, planes and boats.

Built with Three.js, TypeScript and Vite. The simulation is plain TypeScript; the renderer, UI and audio read simulation state and events.

## Quick start

Requirements: [Bun](https://bun.sh) 1.4 or newer.

```bash
bun install
bun run dev
```

Open http://127.0.0.1:5173/. The dev server binds to 127.0.0.1 only.

## Commands

| Command | Description |
| --- | --- |
| `bun run dev` | Generate module registries and start the Vite dev server |
| `bun run typecheck` | Generate registries and run `tsc --noEmit` |
| `bun run build` | Typecheck and build the production site into `dist/` |
| `bun test` | Run the test suite |
| `bun run check` | Full gate: typecheck, build, board verify and tests |
| `bun run board <command>` | Task board commands (`status`, `next`, `claim`, `submit`, ...) |
| `bun run commit-card <ID> --agent <name>` | Commit one accepted card and push |
| `live-board.cmd` or `bun run board serve` | Open the local live board page (port 5180) |

## Project layout

| Path | Contents |
| --- | --- |
| `src/sim/` | Simulation rules, world, roads, fleet, cargo, economy, rivals (plain TypeScript, no Three.js) |
| `src/render/` | Three.js scene, terrain, roads, vehicles, effects |
| `src/ui/` | HUD panels and widgets |
| `src/audio/` | Synth engine, music, ambience and mix |
| `src/data/` | Data-driven game content and balance |
| `src/contracts/`, `src/app/`, `src/generated/` | Layer contracts, app wiring and generated registries |
| `docs/` | Design, architecture, roadmap, playtest notes, card backlog and agent rules |
| `scripts/` | Board, check gate, registry generator, performance harness and card commit helper |
| `tests/` | Unit and integration tests |

## Multi-agent workflow

Eight chat leads work on the same project through a shared task board: Taskmaster 1, Taskmaster 2 and Worker Swarm 1-6. Each chat starts up to 4 subagents, for 32 roster agents in total (8 taskmasters and 24 workers). Each chat lead also has its own lead board name (`lead-1`..`lead-8`) for live lines and activity only; lead names cannot claim cards. Cards in `docs/backlog/` define each piece of work and its write paths. `.agents/board/state.json` holds live card status, claims, notes and history.

- Rulebook: `docs/agent-protocol.md`
- Subagent names: each lead sets the subagent name in the spawn call to its fixed board name exactly (for example `taskmaster-5`), and opens the subagent prompt with its board name. The user sees the spawn name; never use work labels, generic names or another chat's name.
- Chat lead names: each chat lead has a board name for its own live lines and activity only: `lead-1` (Taskmaster 1 (lead)), `lead-2` (Taskmaster 2 (lead)), `lead-3`..`lead-8` (Worker Swarm 1..6 (lead)). A lead sets its own line with `bun run board now --lead <n> --note "<plain task>" [--card <ID>]` when it works directly without subagents, refreshes it with `bun run board heartbeat --lead <n>`, and clears it with `bun run board now --lead <n> --clear`; a lead line expires after 15 minutes without a heartbeat.
- Roles and ownership: `docs/agents/ownership.md`, `docs/agents/roles/`
- Git workflow and account handoff: `docs/GIT_WORKFLOW.md`
- Board status: `bun run board status`
- Live board page: `live-board.cmd` or `bun run board serve` — shows what each of the 32 subagents and 8 chat leads (40 board agents) is doing now with a plain description and its card, and `Last seen ...` for idle agents. Each chat card has a lead row above its 4 subagents; click a lead row (or focus it and press Enter or Space) to open a lead detail panel with its status, current work, current card, last action and recent notes. A live line expires after 15 minutes without a heartbeat, so stale work drops back to idle.

Each card is a small checked change with one owner and exact write paths. Work is committed per accepted card to `main` with the card ID in the commit message. Every push runs `bun run check` in GitHub Actions.

## Documentation

- `docs/GAME_DESIGN.md` — game design and scope
- `docs/ARCHITECTURE.md` — architecture and target state
- `docs/ROADMAP.md` — stages, lanes and card plan
- `docs/PLAYTEST.md` — playtest notes
