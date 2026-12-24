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
| `bun run check` | Full gate: typecheck, build, card verify and tests (CI runs it on every PR) |
| `bun run check:fast` | Fast gate: same checks without slow test files |
| `bun run test:e2e` | Playwright browser tests |
| `bun packages/coordinator/cli.ts <command>` | Workflow v5 coordinator CLI: worker, reviewer, pool and admin commands |

## Project layout

| Path | Contents |
| --- | --- |
| `src/sim/` | Simulation rules, world, roads, fleet, cargo, economy, rivals (plain TypeScript, no Three.js) |
| `src/render/` | Three.js scene, terrain, roads, vehicles, effects |
| `src/ui/` | HUD panels and widgets |
| `src/audio/` | Synth engine, music, ambience and mix |
| `src/data/` | Data-driven game content and balance |
| `src/contracts/`, `src/app/`, `src/generated/` | Layer contracts, app wiring and generated registries |
| `packages/coordinator/` | Workflow v5 coordinator: state, claims, reviews, merge queue, pool and tooling |
| `packages/board/` | Policy lists, scope checks and legacy board helpers |
| `docs/` | Design, architecture, roadmap, playtest notes, card backlog and agent rules |
| `scripts/` | Check gate, registry generator, scope and workspace helpers |
| `tests/` | Unit, script, architecture and browser tests |

## Multi-agent workflow (v5)

Workflow v5 runs one coordinator on PC 1 with a single SQLite database. It owns card state, write-path locks, pushes, pull requests, the merge queue and wake events. The pilot layout is 2 PCs with 1 Freebuff client per PC and 10 chats (2 reviewers + 8 workers): PC 1 `taskmaster-a1` + `agent-a1`..`agent-a4`; PC 2 `taskmaster-b1` + `agent-b1`..`agent-b4`. Growth to 5 PCs / 25 chats is config only (`pcs[]` in the roster file). One chat = one main agent = one slot = one token. Read-only auditing subagents are allowed; they must not edit files, call coordinator write routes or change state.

- Card lifecycle: `blocked` -> `ready` -> `claimed` -> `in_review` -> `accepted`. A worker claims a ready card (`worker claim`), works only in the claim worktree and card `write_paths`, runs focused tests and typecheck, and submits (`worker submit`). Submit enters `in_review`: the lock stays held and dependents stay locked. A reviewer claims the oldest unleased review (`reviewer claim`), reads the coordinator packet and approves (`reviewer approve`) or requests changes (`reviewer request-changes`). The coordinator enqueues only when PR-head `CI gate` is green; accept proves the merge commit, records merge proof, releases the lock and promotes dependents. After 3 change rounds the card blocks with `redefinition_required` and is rewritten through the reviewer pool.
- Rulebook: [AGENTS.md](AGENTS.md), [docs/agent-protocol.md](docs/agent-protocol.md) and [docs/GIT_WORKFLOW.md](docs/GIT_WORKFLOW.md).
- Roles and prompts: [docs/agents/roles/](docs/agents/roles/README.md), [worker-v5.md](docs/agents/roles/worker-v5.md), [reviewer-v5.md](docs/agents/roles/reviewer-v5.md), [prompts](docs/agents/prompts/first-message-v5.md), [ownership](docs/agents/ownership.md), [missions](docs/agents/missions.md), [REJOIN](docs/agents/REJOIN.md).
- Design and records: [PLAN.md](docs/workflow-v5/PLAN.md), [CONTRACT.md](docs/workflow-v5/CONTRACT.md), [CARDS.md](docs/workflow-v5/CARDS.md), [PILOT-NOTES.md](docs/workflow-v5/PILOT-NOTES.md).
- Scope and CI: shared path, tooling path and required-check lists live in [packages/board/policy.ts](packages/board/policy.ts). Card PRs change only their card `write_paths`; tooling PRs contain `Workflow: tooling` and stay inside `TOOLING_PATHS`; gate-maintenance PRs need user approval (`Gate-Change:`). `CI gate` is the required check and merges go through the merge queue. Do not use the GitHub UI or `gh` for card work; never commit `client.json`, tokens or runtime state (they stay outside the repo). The repo is public.
- Archived v3 and v4 docs live under [docs/archive/](docs/archive/README.md); they are history only.

## Documentation

- [AGENTS.md](AGENTS.md): agent instructions for workflow v5
- [docs/GAME_DESIGN.md](docs/GAME_DESIGN.md): game design and scope
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): architecture baseline and target roadmap
- [docs/ROADMAP.md](docs/ROADMAP.md): stages, lanes and card plan
- [docs/GIT_WORKFLOW.md](docs/GIT_WORKFLOW.md): branches, PRs, CI and recovery
- [docs/PLAYTEST.md](docs/PLAYTEST.md): playtest notes

## License

Released under the [MIT License](LICENSE). Copyright (c) 2026 CrimsonOnGit.
