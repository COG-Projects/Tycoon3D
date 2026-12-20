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
| `bun run check:fast` | Fast PR gate: typecheck, build, board verify and tests except slow tests |
| `bun run board <command>` | Task board commands (`status`, `next`, `claim`, `open`, `close`, `submit`, ...); forwards to the local broker |
| `bun run board:server` or `live-board.cmd` | Start the local broker + live board (command API 5181, page 5180) |
| `bun run card:start <ID> --agent <name> [--fetch]` | Create/switch to the card branch `card/<ID>-<agent>` from `origin/main` with `--fetch` (or local `main`) |
| `bun run commit-card <ID> --agent <name>` | Commit only the card's write paths on its branch and push |
| `bun run card:submit <ID> --agent <name> --note "..."` | Push, open/reuse one PR, submit the card with its PR URL |
| `bun run workspace add <agent>` | Create `.worktrees/<agent>` on `chat/<agent>` and link the broker |
| `bun run workspace add-account a\|b` | Create all 7 slot worktrees for one account |
| `bun run workspace join "<url#token>" --account b` | Link a second-PC checkout to the LAN broker and create its worktrees |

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

Two accounts work on the same project through a local broker and live board. Each account has 7 slots (2 taskmasters + 5 agents) and at most 5 active chats; one chat = one main agent, with no subagents. More accounts can be added later in config only (`packages/board/roster.ts`).

| Account | Taskmasters | Agents |
|---|---|---|
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1` .. `agent-a5` |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1` .. `agent-b5` |

- Rulebook: `AGENTS.md` and `docs/agent-protocol.md`.
- Structure: `docs/agents/roles/`, `docs/agents/ownership.md`, `docs/agents/missions.md`; prompts in `docs/agents/prompts/` (`account-agent.md`, `account-taskmaster.md`, `first-message.md`).
- Git workflow: `docs/GIT_WORKFLOW.md`. The repo is **public**. `main` is protected. One card = branch `card/<ID>-<agent>` = one PR; taskmasters review and merge.
- Board: `bun run board:server` (or `live-board.cmd`) runs one broker from the canonical checkout. CLI commands from any worktree forward to `http://127.0.0.1:5181/command`; the live page is `http://127.0.0.1:5180/` and updates over SSE. For a second PC, `bun run board:server --lan` (or `start-cluster.cmd`) adds a token-protected LAN listener; `join-cluster.cmd` (or `bun run workspace join "<url#token>" --account b`) links the second checkout. Use only a trusted local network and never commit `client.json`, `lan-token` or `join.json`.
- Live page: dark-glass dashboard with Account A/B zones, 7 slot tiles per account, 5-chat meter, flow board (Blocked/Ready/Claimed/Accepted), taskmaster queue, live activity, check-ins, stalled alerts, search, detail drawer, EN/DE toggle, reduced-motion support and keyboard shortcuts (`/`, `L`, `Esc`).
- GitHub mirror: changed/new cards are mirrored to GitHub Issues lazily (debounced, throttled, at most 2 per run, backoff on failure, no polling, no backfill of old accepted cards). Local broker state `.agents/board/state.json` is the source of truth.
- Rejoin guide: `docs/agents/REJOIN.md`; per-chat work reports: `docs/agents/work/`.
- Old 8-chat names in board history are history only; they cannot claim new cards, open slots or write live lines. `--lead`/`--chat` are removed.

CI: pull requests run `PR check` (`check:fast` normally, full `bun run check` when shared/hot/board paths change); pushes to `main` run `Full check (main)`.

## Documentation

- `docs/GAME_DESIGN.md` — game design and scope
- `docs/ARCHITECTURE.md` — architecture and target state
- `docs/ROADMAP.md` — stages, lanes and card plan
- `docs/PLAYTEST.md` — playtest notes

## License

Released under the [MIT License](LICENSE). Copyright (c) 2026 CrimsonOnGit.
