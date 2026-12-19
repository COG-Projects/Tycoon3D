# Tycoon 3D — Roadmap

## 1. Shape of the plan

- **160 planned tasks** across **13 lanes**, plus added cards.
- **5 stages**, with planned task counts **20 / 45 / 45 / 25 / 25**.
- Every stage ends with a gate task (`QA-012` to `QA-016`). A gate task depends on every other planned task in its stage.
- Taskmasters in Chat 1 and Chat 2 may add extra cards after the planned 160. Extra cards use the next free ID in a lane and omit `planned: true`. `bun run board verify` checks the 160 planned cards exactly and validates extras too. Run `bun run board status` for the live count. Added cards include the seed extras (`FND-016`, `CRG-015`, `VIS-015`, `AUD-009`, `FLT-015`), live-wiring cards, design follow-ups and the 19 fleet follow-ups for trains, boats and planes (`RD-016..020`, `VEH-015..018`, `VIS-021..023`, `UI-016..018`, `FLT-021..024`, `AUD-015`).

### Lane counts

| Lane | ID prefix | Planned tasks |
|---|---|---:|
| Foundation | `FND` | 15 |
| World | `WLD` | 10 |
| Roads and traffic | `RD` | 15 |
| Vehicles and unlocks | `VEH` | 12 |
| Fleet and routes | `FLT` | 14 |
| Cargo and industry | `CRG` | 14 |
| Towns | `TWN` | 8 |
| Economy | `ECO` | 10 |
| 3D and camera | `VIS` | 14 |
| UI and UX | `UI` | 14 |
| Audio | `AUD` | 8 |
| Rivals and scenarios | `RIV` | 10 |
| QA and release | `QA` | 16 |
| **Total** | | **160** |

Added cards are not counted in the planned totals.

### Stage counts

| Stage | Planned tasks | Gate task |
|---|---:|---|
| Stage 0 — Foundation | 20 | `QA-012` |
| Stage 1 — Network MVP | 45 | `QA-013` |
| Stage 2 — Living Network | 45 | `QA-014` |
| Stage 3 — Rivals and Long Game | 25 | `QA-015` |
| Stage 4 — Release Candidate | 25 | `QA-016` |

## 2. Stage 0 — Foundation (20 planned tasks + added `FND-016`)

**Goal:** end the single-truck limit in the simulation and make the code testable.

**Deliverables:**

- Contracts and module registry skeleton (`FND-016`, added and accepted): shared contracts, generated lists, board note command, ownership and mission files.
- Finish terrain and sound. `WLD-001` and `AUD-001` are accepted seed tasks. `WLD-001` now records the terrain, river, lake, town, city and tile grid work. `WLD-006` adds slopes and buildable grade rules. `AUD-002` wires audio through `src/app/wiring/audio.ts` and calls it from `src/main.ts`; the six audio files stay at their current paths.
- Test runner and first sim tests (`FND-001`), `bun run check` (`FND-002`, depends on `FND-001` and `FND-016`), sim split (`FND-003`), actions/events (`FND-004`), seeded RNG (`FND-005`).
- Fleet and route state types (`FND-006`), 100-truck fleet state (`FLT-001`), vehicle/unlock registry and starter data (`FND-008`).
- Save v8 with v5, v6 and v7 migrations (`FND-007`). Current code is already save v7 after the town seed, so the fleet save is v8.
- Map size support for 128 and 256 (`FND-009`), UI/render seams (`FND-010`), HUD panel split (`UI-001`), headless runner (`FND-011`), deterministic save round-trip (`FND-012`).
- Golden seed tests (`QA-001`).

**Gate (`QA-012`):**

- Old play is intact: build roads, depot, stop, buy truck, orders, save/load.
- `bun run typecheck`, `bun run build`, tests and `bun run board verify` pass.
- v5, v6 and v7 saves load through migration.
- 6 parallel claims work without overlapping write paths.
- Contracts and generated registries are in place; no card edits `src/generated/**`.
- 100-truck save round-trip passes.

## 3. Stage 1 — Network MVP (45 planned tasks + added `CRG-015`, `VIS-015`, `AUD-009`, `FLT-015`)

**Goal:** prove the network loop is fun with many trucks, several routes and visible unlocks.

**Deliverables:**

- Grade-aware road graph, ramps, grade-aware A*, junction turn costs, path cache and flow data (`RD-001`, `RD-002`, `RD-007`, `RD-010`, `RD-011`).
- 12 unlockable vehicles across 5 classes and 3 eras (Van, Box, Tipper, Tanker, Reefer), unlock rules, unlock state, dealership and stats (`VEH-001` to `VEH-005`).
- Multi-truck buy/sell/clone, shared route plans, full order rules, route groups, fleet manager, route P&L and alerts (`FLT-002` to `FLT-005`, `FLT-007`, `FLT-008`, `FLT-012`).
- 5 cargo types and 5 production chains, catchment, aged lots, station rating, payment formula, production and demand (`CRG-001`, `CRG-005`, `CRG-007` to `CRG-012`).
- Ledger, loans and resale (`ECO-001`, `ECO-002`, `ECO-004`).
- Grade meshes, cargo fills, truck animation, labels, overlays and camera follow (`VIS-001`, `VIS-004`, `VIS-005`, `VIS-008` to `VIS-010`).
- Order editor, fleet manager, route/group manager, dealership and alerts UI (`UI-003` to `UI-006`, `UI-009`).
- Audio event hooks (`AUD-003`), fleet wiring in main (`FND-013`), performance harness (`FND-014`), sim regression tests (`QA-002`), balance harness (`QA-005`).
- Added cards: industry chains and cargo catalog (`CRG-015`), terrain/town/grid polish (`VIS-015`), layered adaptive music (`AUD-009`), transport fleet design for trucks, trains, planes and boats (`FLT-015`), plus live-play wiring, parity tests, fleet helpers and the sound panel (`VIS-016`..`VIS-020`, `AUD-010`..`AUD-014`, `AUD-016`, `CRG-016`..`CRG-022`, `VEH-013`, `VEH-014`, `FLT-016`..`FLT-020`, `FLT-024`, `UI-015`).

**Gate (`QA-013`):**

- 30-minute playtest runs 15–20 trucks on several routes, unlocks 2+ vehicles, and makes the player want another route.
- 50-truck / 5-year soak holds the 60 fps target on 128×128.
- All five chains are profitable.
- No stuck trucks or cash traps.

## 4. Stage 2 — Living Network (45 planned tasks + rail added cards)

**Goal:** make the world alive and the network readable at 50–100 trucks.

**Deliverables:**

- Towns and mail: growth, demand, mail, local rating, town stops (`TWN-001`, `TWN-003` to `TWN-006`).
- 12+ cargo, 18+ industries, recipes/by-products, industry events, industry placement (`CRG-002` to `CRG-004`, `CRG-006`, `CRG-013`).
- Bridges, tunnels, one-way, multi-bay stops/terminals, queues, build tools, congestion, traffic soak (`RD-003` to `RD-005`, `RD-008`, `RD-009`, `RD-012`, `RD-013`, `RD-015`).
- 20+ vehicles across 6 classes and 4 eras, refit, liveries, milestone unlock integration (`VEH-006`, `VEH-007`, `VEH-009`, `VEH-010`).
- 20+ truck models, industry/town visuals, bridge/tunnel meshes (`VIS-002`, `VIS-006`, `VIS-007`, `VIS-012`).
- Route templates, auto-replace (`FLT-006`, `FLT-009`).
- 256×256 maps, three generators, rivers/forests, fair starts, terraforming, town placement (`WLD-002`, `WLD-003`, `WLD-005`, `WLD-007` to `WLD-009`).
- Reports/graphs data, build tools, finance panel, minimap/map modes, tutorial (`ECO-005`, `UI-002`, `UI-007`, `UI-008`, `UI-011`).
- Positional audio mix and cargo/pickup/delivery layers (`AUD-004`, `AUD-005`).
- Scenario framework and three scenarios (`RIV-006`, `RIV-007`).
- Fleet/route soak tests (`QA-003`).
- Rail freight: rail track graph, bridges, tunnels and crossings, stations, platforms and depots, train consists, 16 locomotives and 6 wagon types, models, rail build tools and train depot (`RD-016`..`RD-018`, `VEH-015`, `VEH-016`, `VIS-021`, `UI-016`).
- Multimodal hubs and transfer orders (`FLT-021`).
- Rail network and train consist save persistence (`RD-021`, save v11).

**Gate (`QA-014`):**

- 2-hour playtest runs 50–100 trucks on 5+ routes.
- 150 trucks on 256×256 hit 60 fps.
- 3 scenarios work.
- Deterministic soak passes.
- Passenger-van decision is made with the user.
- A player can build rail track, a station and a depot, buy a consist and run a profitable long-haul rail line.
- A truck-to-rail transfer hub moves cargo without double payment.

## 5. Stage 3 — Rivals and Long Game (25 planned tasks + water, air and fleet added cards)

**Goal:** give the player a living economy and rivals to beat fairly.

**Deliverables:**

- AI company state, network planner, fleet manager, contracts/market share, leaderboard (`RIV-001` to `RIV-005`).
- Five scenarios and sandbox, rival difficulty/catch-up, AI soak/fairness (`RIV-008` to `RIV-010`).
- Contracts, company value, awards/milestones, economic cycles, difficulty (`ECO-003`, `ECO-006` to `ECO-009`).
- Town news/events (`TWN-007`).
- Conditional orders (`FLT-011`).
- Late-era electric/heavy trucks and catalog tests (`VEH-011`).
- Road surfaces and maintenance/upgrade costs (`RD-006`, `RD-014`).
- Depot service and reliability, 100+ truck fleet soak (`FLT-010`, `FLT-013`).
- Liveries and depot/terminal visuals (`VIS-003`, `VIS-013`).
- Unlock/contract/alert cues (`AUD-006`).
- AI soak tests and Stage 3 gate (`QA-004`, `QA-015`).
- Main menu and save slots ship together in Stage 4 (`UI-010`); Stage 3 exposes scenarios and sandbox through the scenario picker.
- Water freight: water depth, docks, boatyards, water pathfinding, 16 ships and models, dock tools and ship dealership (`RD-019`, `VEH-017`, `VIS-022`, `UI-017`), saved in `RD-022` (save v12).
- Air freight: airports, flight paths, 16 aircraft and models, airport tools and aircraft dealership (`RD-020`, `VEH-018`, `VIS-023`, `UI-018`), saved in `RD-023` (save v13).
- Fleet scale: bulk fleet actions and saved views (`FLT-022`, save v14), train, ship and aircraft voices (`AUD-015`).

**Gate (`QA-015`):**

- 20-year AI soak passes.
- Rivals profit fairly under the same rules and costs.
- A 100+ truck player can compete, lose and recover.
- 2–3 hour playtest passes.
- River, coastal and deep-water boat routes work, and draft and dock limits are clear.
- Air routes work with range and airport size limits.
- Rivals can use rail, water and air routes fairly.

## 6. Stage 4 — Release Candidate (25 planned tasks + added mixed-fleet soak)

**Goal:** make the game robust, accessible and fast enough to release.

**Deliverables:**

- Save migration regression suite, save fuzz, export/import UI, save slots/autosave (`FND-015`, `UI-010`, `UI-013`, `QA-007`).
- Main menu, settings, keybinds, accessibility, UI polish and onboarding (`UI-012`, `UI-014`).
- LOD/instancing, render performance, 300-truck benchmark, fleet action performance (`VIS-011`, `VIS-014`, `FLT-014`, `QA-006`).
- World gen regression seeds, seed preview/map picker (`WLD-004`, `WLD-010`).
- Vehicle balance, dealership filters, cargo/industry balance, town balance, economy balance (`VEH-008`, `VEH-012`, `CRG-014`, `TWN-002`, `TWN-008`, `ECO-010`).
- Ambience, adaptive music and voice limits (`AUD-007`, `AUD-008`).
- Browser matrix, accessibility audit, release checklist, bug bash, final audit (`QA-008` to `QA-011`, `QA-016`).
- Mixed transport fleet soak and balance report (`FLT-023`).

**Gate (`QA-016`):**

- 300 trucks on 256×256 meet the performance budget.
- 100+ truck replace/list actions stay fast.
- Migrations pass.
- No P0/P1 bugs.
- Release checklist and final audit are signed off.
- 300 mixed vehicles across roads, rail, water and air meet the tick and 60 fps budgets.
- Each class and era of all 78 vehicle types is viable on at least one lane.

## 7. Why this order

Fleet tools, unlocks and contracts ship in the first network. Bridges, terraforming and AI wait until the core loop is proven. Release polish waits until the content and rivals are in place.

## 8. Current board

**Workflow update (v3):** the team now uses the account model: 2 accounts × 7 slots (2 taskmasters + 5 agents), max 5 active chats per account, one chat = one agent, no subagents. Each card uses branch `card/<ID>-<agent>` + PR; agents submit with evidence and a PR, taskmasters review and merge. See `AGENTS.md`, `docs/agent-protocol.md`, `docs/GIT_WORKFLOW.md`, `docs/agents/REJOIN.md`. The lines below are the historical 2026-12-18 snapshot and old 8-chat workflow notes; use `bun run board status` and `bun run board swarm` for the live state.

The board is live; `bun run board status` is the source of truth. Snapshot 2026-12-18 23:14 UTC: 265 cards (160 planned, 105 added), 256 accepted, 7 ready, 0 claimed, 2 blocked. `FND-018` is accepted for the live board activity work (simplified doing text, current card, heartbeat and last seen) and `FND-019` is accepted for the live board accuracy fix (15-minute live-line lease, lead chat registration with `board now --chat <n>`). `FND-020` is accepted (board rejects unknown agent names on write commands and in verify) and `FND-021` is accepted (leads pass each fixed board name as the spawn name and the first line of the subagent prompt). `FND-022` is accepted (commit-card rejects unknown agent names; the Chat 1 naming note is fixed). `FND-023`, `FND-024` and `FND-025` are accepted: each chat lead has its own live line (`lead-1`..`lead-8`, `bun run board now --lead <n> --note "<plain task>"`) and the live page shows a lead row per chat (40 board agents). `FND-026`, `FND-027` and `FND-028` are accepted: `commit-card` rejects chat lead names, and lead rows on the live page are clickable (lead detail panel with last action and recent notes). `FND-029` is accepted: the detail panel shows full wrapped notes and a current-card line, and both detail panels share the same sheet helpers. Ready cards (all stage 4): `UI-029` (unlocks 2, large integration), `FLT-025` (large integration), `FLT-026` (small), `CRG-023` (medium), `VIS-027` (large integration), `UI-030` (medium integration) and `UI-031` (medium integration).

- **Current (v3):** 2 accounts × 7 slots (`taskmaster-a1/a2`, `agent-a1..a5`, `taskmaster-b1/b2`, `agent-b1..b5`), max 5 active chats per account. More accounts are added in `packages/board/roster.ts` only.
- Any current slot may claim any ready card. Card lanes are topic labels only. Old 8-chat names are history only.
- Unlock-first order: pick the ready card that unlocks the most blocked cards first. `bun run board next` and `bun run board status` show the unlock count and use this order.
- Agents keep taking the next highest-unlock ready card until the ready queue is empty. Taskmasters keep the ready pool full: when ready cards are fewer than active agents, they add or split cards.
- A parked claim stays owned and still blocks overlapping write paths; submit it when the check is green (see `docs/agent-protocol.md`).
- The user can ask for anything at any time. The user's prompt overrides role, chat, area and card limits.
- Taskmasters clear the taskmaster/PR queue first, run the gate and merge card PRs; agents never wait on taskmasters to submit. Full `bun run check` runs on shared/hot/integration PRs and on `main`; normal PRs use `check:fast`.

## 9. Baseline notes

- The terrain, rivers, lakes, towns, cities, tile grid and save v7 work is accepted as `WLD-001`. `tests/world/seed.test.ts` covers it.
- The audio modules are accepted as `AUD-001`; wiring is accepted as `AUD-002`. `AUD-009`..`AUD-014` and `UI-015` are accepted: music mixer, ambience cues, mix presets, separate ambience volume and the sound panel are live.
- `FND-016` is accepted as the first added card. It added contracts, generated registries, the board note command and mission files.
- Added cards cover live-play wiring, legacy parity tests, the fleet follow-ups for trains, planes and boats, their save persistence cards (`RD-021`..`RD-023`) and the typed livery field (`VEH-014`).
- `FLT-015` is the accepted fleet design in `docs/design/fleet.md`; its 19 proposed cards are on the board with free IDs, its section 12 amendments are applied to the card files (accepted cards verified in code), and its other main-doc edits are applied here and in `docs/GAME_DESIGN.md`.
- Agents write design notes in task-owned `docs/design/` files; taskmasters own the main docs (see `docs/agents/ownership.md`) and integrate accepted design. The game scope includes trucks, trains, planes and boats; multiplayer and mods stay parked.
- Two accounts run at the same time with at most 5 open slots each (v3 account model).
- The user can ask for anything at any time. The user's prompt overrides role, chat, area and card limits.
- Current map size is 128. Current save is v8 with v5/v6/v7 migrations (`FND-007`, accepted).
- The approved plan said "save v6 + v5 migration"; because the town seed already bumped the save to v7, the fleet save is v8 and the migration chain covers v5, v6 and v7.
- Parallel chats may land early cargo and industry work while the board is in use. Check `src/`, `bun run board status` and open PRs for the current state.
