# Tycoon 3D

A browser 3D transport tycoon game in the style of OpenTTD. Build roads, rail, docks and airports, connect industries and towns, and grow a fleet of trucks, trains, planes and boats.

Built with Three.js, TypeScript, Vite and Bun. The simulation is plain TypeScript; the renderer, UI and audio read simulation state and events.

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
| `bun run check:fast` | Fast gate: same checks without slow test files |
| `bun run test:e2e` | Playwright browser tests |
| `bun run board <command>` | Task board CLI; forwards to the local broker from worktrees |
| `bun run board:server` | Start the local broker and live board (command API 5181, page 5180) |
| `bun run board:doctor` | Read-only state, lock, snapshot and freshness checks |
| `bun run card:start <ID> --agent <slot>` | Create or switch to `card/<ID>-<slot>` from the base ref |
| `bun run commit-card <ID> --agent <slot>` | Commit only the card write paths on its branch and push |
| `bun run card:submit <ID> --agent <slot> --note "<evidence>"` | Push, open or reuse one PR, and submit for review |
| `bun run card:land <ID> --agent <taskmaster> --note "<evidence>"` | Verify guards, squash-merge, prove the merge, fast-forward and accept |
| `bun run card:changes <ID> --agent <taskmaster> --note "<gap>"` | Close the PR, return the card and bump its review round |
| `bun run workspace add <slot>` | Create `.worktrees/<slot>` and link the broker |
| `bun run workspace add-account a\|b` | Create all 7 slot worktrees for one account |
| `bun run workspace join "<url#token>" --account b` | Link a second PC checkout to the LAN broker and create its worktrees |

## Project layout

| Path | Contents |
| --- | --- |
| `src/sim/` | Simulation rules, world, roads, fleet, cargo, economy, rivals (plain TypeScript, no Three.js) |
| `src/render/` | Three.js scene, terrain, roads, vehicles, effects |
| `src/ui/` | HUD panels and widgets |
| `src/audio/` | Synth engine, music, ambience and mix |
| `src/data/` | Data-driven game content and balance |
| `src/contracts/`, `src/app/`, `src/generated/` | Layer contracts, app wiring and generated registries |
| `packages/board/` | Board CLI, broker, live page, policy, card flow and state tooling |
| `docs/` | Design, architecture, roadmap, playtest notes, card backlog and agent rules |
| `scripts/` | Check gate, registry generator, scope and workspace helpers |
| `tests/` | Unit, script, architecture and browser tests |

## Multi-agent workflow (v4)

Two accounts work on the same project through a local broker and live board. Each account has 7 slots (2 taskmasters + 5 agents) and at most 5 active chats; one chat = one main agent. Read-only auditing subagents are allowed; they must not edit files, run board commands, spawn more subagents or change state. More accounts are added in `packages/board/roster.ts` only.

| Account | Taskmasters | Agents |
| --- | --- | --- |
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1` .. `agent-a5` |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1` .. `agent-b5` |

- Rulebook: [AGENTS.md](AGENTS.md) and [docs/agent-protocol.md](docs/agent-protocol.md). Roles and prompts: [docs/agents/roles/](docs/agents/roles/README.md), [docs/agents/ownership.md](docs/agents/ownership.md), [docs/agents/missions.md](docs/agents/missions.md), [docs/agents/REJOIN.md](docs/agents/REJOIN.md), [docs/agents/prompts/](docs/agents/prompts/first-message.md).
- Card lifecycle: agents submit with `card:submit` and the card enters `in_review` (lock held, dependents locked). A taskmaster reviews the PR, sets `board review`, lands with `card:land` after merge proof or returns it with `card:changes`. `board reopen` guards dependencies.
- Git and CI: [docs/GIT_WORKFLOW.md](docs/GIT_WORKFLOW.md). The repo is public; `main` is protected. One card = branch `card/<ID>-<slot>` = one PR. Shared path, tooling path and required-check lists live in [packages/board/policy.ts](packages/board/policy.ts).
- Board: `bun run board:server` runs one broker from the canonical checkout. CLI commands from worktrees forward to `http://127.0.0.1:5181/command`; the live page is `http://127.0.0.1:5180/` and updates over SSE. The page has 5 flow columns (Blocked, Ready, In work, In review, Completed), a FIFO review queue, handoffs, slots and CPU meters. For a second PC, `bun run board:server --lan` adds a token-protected LAN listener and `bun run workspace join` links the second checkout. Use trusted local networks only and never commit `client.json`, `lan-token` or `join.json`.
- State version 3 adds review and merge fields, handoffs and `legacyAccepted` migration for cards accepted before v4. State is untracked runtime data; snapshots go to the orphan `board-state` branch. Restore and recover with `bun run board:restore`, `bun run board:reconcile` and `bun run board:doctor`.
- Archived v3 docs live under [docs/archive/](docs/archive/README.md). Old lead, worker, chat and advisor names in history cannot claim cards or open slots; `--lead` and `--chat` are removed.

CI: pull requests run `PR check` and `E2E smoke`; required checks and protection are defined in policy and applied with the protection helper described in [docs/GIT_WORKFLOW.md](docs/GIT_WORKFLOW.md).

## Documentation

- [docs/GAME_DESIGN.md](docs/GAME_DESIGN.md): game design and scope
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): architecture baseline and target roadmap
- [docs/ROADMAP.md](docs/ROADMAP.md): stages, lanes and card plan
- [docs/GIT_WORKFLOW.md](docs/GIT_WORKFLOW.md): branches, PRs, landing, CI and recovery
- [docs/PLAYTEST.md](docs/PLAYTEST.md): playtest notes

## License

Released under the [MIT License](LICENSE). Copyright (c) 2026 CrimsonOnGit.
