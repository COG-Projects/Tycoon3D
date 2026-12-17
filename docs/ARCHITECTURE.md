# Tycoon 3D — Architecture

## 1. Current baseline

At plan start: 64×64 map, one truck (`state.truck`), one cargo (`goods`), two industry types (`factory`, `market`), manual roads, basic orders, save v5, and no tests.

As of 2026-12-17 14:45 UTC:

- Map: 128×128, generated heights, hills, lakes, rivers, towns and cities. 256×256 maps are `FND-009`.
- Simulation: still one truck (`state.truck`) in the live tick, manual roads, orders with load rules, fixed 10 ticks/sec. The v8 `GameState` also holds `company`, `vehicles[]`, `routes`, `groups`, `unlocks` and `ledger`; `FLT-017` wires fleet state into the live tick.
- Industry and cargo data: 24 industry types and 19 cargo types are live in data and placed by the generator (`CRG-019`). Recipes (`CRG-004`) and consumer demand (`CRG-016`) exist as engine modules; `CRG-021` wires them into Simulation.
- Vehicles: 12 Stage 1 truck types in data, unlock rules and selectors exist (`VEH-001`, `VEH-002`, `VEH-005`). The live game still buys the default truck and has no dealership (`VEH-004`). Trains, planes and boats are designed in `docs/design/fleet.md`; their cards are on the board (`RD-016..020`, `VEH-015..018`, `VIS-021..023`, `UI-016..018`, `FLT-021..023`, `AUD-015`).
- Save: `SAVE_VERSION = 8` with v5, v6 and v7 migrations (`FND-007`, accepted).
- Render: terrain, towns, industries, highlands, particles and rural props are live (`VIS-019`).
- Audio: wired into `src/main.ts` through `src/app/wiring/audio.ts` (`AUD-002`). Music mixer, ambience cues, mix presets, separate ambience volume and the sound panel are live (`AUD-013`, `AUD-014`, `UI-015`).
- Contracts and registries: `src/contracts/` holds shared module contracts, `scripts/gen-registries.ts` writes `src/generated/`, and `src/app/registries.ts` exports the generated lists.
- Board and tests: `bun run check` runs typecheck, build, `bun run board verify` and `bun test`. The board has 210 cards (160 planned, 50 added); `bun run board verify` passes with 0 warnings.

Check `src/` and the board for the exact current state. The target is a data-driven, testable network simulation that stays fast with 300 trucks on 256×256.

## 2. Principles

1. `src/sim/` is plain TypeScript and never imports Three.js.
2. Game content is data-driven in `src/data/`.
3. The simulation runs at a fixed 10 ticks per second. One game day is 20 ticks.
4. Money and cargo are integers in the simulation. Fractions are allowed only in internal accumulators that round deterministically.
5. All random numbers come from a seeded RNG stored in simulation state.
6. UI, renderer and audio call actions and consume events. They never mutate simulation state directly.
7. Save shape changes bump the save version and add a migration.
8. No ECS and no physics engine. Use plain objects, stable IDs and typed arrays where they help.
9. Shared files change only in explicit integration tasks.

## 3. Target state

```ts
interface GameState {
  version: number;
  seed: number;
  mapSize: number;
  rng: RngState;
  company: CompanyState;
  vehicles: VehicleState[];
  routes: Route[];
  groups: RouteGroup[];
  stops: Stop[];
  depots: Depot[];
  industries: IndustryState[];
  towns: TownState[];
  roads: RoadState;
  cargoLots: CargoLot[];
  unlocks: UnlockState;
  ledger: LedgerEntry[];
  loans: Loan[];
  contracts: ContractState[];
  rivals: RivalState[];
  day: number;
  tickInDay: number;
  nextId: number;
}
```

- Stable IDs for vehicles, routes, groups, stops, depots, industries, towns, lots, contracts and ledger entries.
- Tile indexes are `y * mapSize + x`.
- `company` holds cash, debt, value inputs and stats used by unlocks and contracts.
- `vehicles` replaces the single `truck` field. The v7 migration wraps an existing truck into `vehicles[0]`.
- `routes` hold shared route plans. Vehicles reference a route and keep per-truck state (current order, path, progress, cargo, dwell, reliability, age).
- `groups` hold route groups and shared-order membership.
- `roads` holds tile roads plus edges with height, slope, surface, direction and cost.
- `cargoLots` hold aged cargo at stops and industries.
- `unlocks` holds unlocked vehicle IDs and milestone/contract progress.

## 4. Module layout

Target folders under `src/`:

- `src/contracts/` — shared module contracts (`SimModule`, `SimEvent`, `Action`, `SaveMigration`, `DataPack`).
- `src/generated/` — generated module lists; read-only.
- `src/app/` — app wiring and `registries.ts`; shared area.
- `src/data/` — content and balance: vehicles, cargo, industries, towns, costs, scenarios, settings.
- `src/sim/core/` — tick loop, actions, events, RNG, IDs, date.
- `src/sim/world/` — map sizes, generators, terrain, slopes, terraforming, fair starts.
- `src/sim/roads/` — road graph, edges, ramps, bridges, tunnels, one-way, surfaces, junctions, path cache, queues, flow data.
- `src/sim/fleet/` — vehicles, routes, groups, orders, state machines, depots, auto-replace, service, alerts.
- `src/sim/cargo/` — cargo lots, recipes, industries, catchment, rating, payments, events.
- `src/sim/towns/` — growth, demand, mail, local rating, news.
- `src/sim/economy/` — ledger, loans, company value, resale, reports, contracts, awards, cycles, difficulty.
- `src/sim/rivals/` — AI companies, planners, fleet managers, market share, leaderboard.
- `src/sim/scenarios/` — scenario definitions and setup.
- `src/sim/save/` — save schema, validation, migrations, export/import.
- `src/render/` — terrain, roads, bridges, trucks, industries, towns, labels, overlays, camera, LOD.
- `src/ui/` — HUD panels, managers, dealership, finance, minimap, alerts, menu, tutorial, settings.
- `src/audio/` — synth, engine, music, director, positional mix, ambience, install, contracts.
- `src/main.ts` — wiring only.
- `src/save.ts` — localStorage adapter and migration entry point.
- `scripts/` — board, check, headless runner, perf harness, release checks.
- `tests/` — unit, integration, soak, save, browser and accessibility tests.

### Module contracts and generated registries

- `scripts/gen-registries.ts` scans `*.module.ts` under `src/sim`, `src/render`, `src/ui`, `src/audio` and `src/data`, plus `*.migration.ts` under `src/sim/save`.
- It writes `src/generated/{sim,render,ui,audio,data,save}.ts`. Never edit these files by hand.
- Each module file exports a default object matching its contract: `SimModule`, `RenderLayer`, `UiPanel`, `AudioCue`, `DataPack` or `SaveMigration`.
- The generated sim list imports only plain TypeScript and never Three.js. The generator rejects a sim module that imports Three.js.
- `src/app/registries.ts` exports `simModules`, `renderLayers`, `uiPanels`, `audioCues`, `dataPacks`, `saveMigrations` and the combined `registries` object.
- `bun run dev`, `bun run typecheck` and `bun run build` run the generator first.

## 5. Tick pipeline

At 10 ticks/sec, each tick runs in a fixed order:

1. Apply queued actions (already validated by action handlers).
2. Advance RNG state.
3. Update roads and traffic reservations.
4. Update vehicles and route state machines.
5. Update cargo lots, industries and recipes.
6. Update towns and demand.
7. Update economy: running costs, interest, contracts, ledger.
8. Update rivals and scenarios.
9. Emit events and update aggregate totals once per tick.

Rules:

- Route, group and company totals aggregate once per tick, not once per vehicle.
- Pathfinding is cached per route and graph version. Replan only when the graph version changes or a route changes.
- The tick must not allocate large arrays per vehicle. Reuse typed arrays and scratch buffers.
- Budget: simulation tick p95 under 4 ms for 300 trucks. Measure with `scripts/perf.ts` (`FND-014`, `QA-006`).

## 6. Actions and events

- UI, renderer, audio and AI call actions such as `buildRoad`, `buyVehicle`, `sellVehicle`, `cloneVehicle`, `setRoute`, `addOrder`, `setLoadRule`, `takeLoan`, `acceptContract`, `setDifficulty`.
- Action handlers validate money, terrain, grade, ownership and state, then mutate simulation state and return an `ActionResult`.
- The simulation emits typed events such as `vehicleBought`, `vehicleSold`, `deliveryPaid`, `unlockGranted`, `contractCompleted`, `industryExpanded`, `townGrew`, `vehicleStuck`, `loanTaken`.
- Renderer and audio only consume state and events. They never write simulation state.
- Events are deterministic and can be recorded in tests.

## 7. Roads and traffic

- Tile grid plus edges. Each edge stores height/slope, surface, direction, cost and allowed vehicle classes.
- Grade limits depend on vehicle hill power. Ramps connect different heights.
- A* adds turn costs, slope costs and queue costs. It respects one-way roads, bridges and tunnels.
- Path cache key: route ID + graph version + vehicle class constraints. Replan on graph change.
- Multi-bay stops and terminals reserve bays. Trucks queue when bays are full.
- Congestion adds delay and cost on busy edges.
- Flow overlay data aggregates vehicle trips per edge per tick.
- Road maintenance and upgrades are long-game costs.

## 8. Fleet and routes

- Shared route plans drive per-truck state machines.
- A vehicle state machine: `idle`, `driving`, `dwelling`, `waitingForRoute`, `queued`, `servicing`, `sold`.
- Order rules: load if available, full load, no load, skip, wait, conditional orders.
- Route groups share orders and templates. Cloning a vehicle clones its route assignment, not its live path.
- Auto-replace swaps old vehicles for a chosen type when they reach age or reliability thresholds.
- Depots service vehicles and restore reliability.
- Alerts detect stuck trucks, broken paths, full stops, low cash and aging fleets.
- Lists and filters handle 100+ trucks without per-frame full scans.

## 9. Cargo, industry and towns

- Cargo lots: `{ id, cargoId, amount, ageTicks, sourceId, stopId }`.
- Recipes consume input lots and produce output lots plus by-products.
- Catchment uses road distance and radius. Station rating uses service frequency, age and reliability.
- Payments use distance, time, cargo class and vehicle suitability. Integer money.
- Industry events expand, shrink, open and close deterministically.
- Towns grow from delivered food, goods, fuel and mail. Town demand and local rating feed growth and news.
- Mail is a cargo type with its own stops and demand.

## 10. Economy

- Ledger entries: `{ id, day, category, amount, refId, note }`.
- Loans accrue interest on game days. Repayment is an action.
- Company value = cash + resale value + infrastructure value + contract/reputation value − debt.
- Reports aggregate ledger and fleet data by day, route, group and cargo.
- Contracts have goals, deadlines, rewards and optional vehicle unlocks.
- Awards and milestones are visible goals and feed unlocks.
- Economic cycles move demand and prices. Difficulty changes starts and pressure, never rules.

## 11. Save and migration

- Current save: v8 (`tycoon3d.save.v8`) with company, vehicles[], routes, groups, unlocks and ledger, plus the single truck for live play.
- Target save: v9+ adds recipe and demand state (`CRG-021`) and a typed livery (`VEH-014`). Every bump adds a migration so v5 to v8 saves still load.
- Migration chain:
  - **v5 → v6:** add towns generated deterministically from the seed, keep the single truck and map.
  - **v6 → v7:** add the current town and city save shape used by the seed; keep the single truck and map.
  - **v7 → v8:** wrap `truck` into `vehicles[0]`, create a default company, route, group, unlock state and ledger; preserve roads, industries, towns, depots, stops and orders.
- Validation rejects corrupt saves and unknown versions.
- Save fuzz and migration tests cover v5, v6 and v7.
- Export/import uses the same schema and validation.
- Save key bumps whenever the shape changes.

## 12. Rendering

- Terrain: smooth relief mesh with flat pads for roads and structures.
- Roads: grade-aware road meshes, ramps, bridges, tunnels, one-way markings, surfaces.
- Vehicles: 20+ models, liveries, cargo fills, suspension/turn/wheel animation.
- Industries and towns: state and growth visuals.
- Labels: decluttered nameplates and status icons.
- Overlays: route lines, flow lines, catchment, alerts.
- Camera: follow, top-down, orbit, zoom, tilt.
- LOD and instancing for 300 trucks on 256×256 at 60 fps.
- Renderer reads simulation state only. No Three.js in `src/sim/`.

## 13. Audio

- `src/audio/` contains synth, audio engine, music engine, music mixer, ambience cues, mix presets, director, install helper, CSS and the audio cue contract.
- `installAudio(sim)` is wired through `src/app/wiring/audio.ts` and called from `src/main.ts` (`AUD-002`, accepted). `AUD-013` wires `MusicMixer`, `AmbienceCues` and `MixDesk`; `AUD-014` persists the preset and ambience volume.
- Sound settings live under `tycoon3d.sound.v1`, separate from the game save.
- Audio engine handles context unlock, buses, limiter, reverb, voice caps and cooldowns.
- Director watches simulation state and events; it never mutates simulation state.
- Later tasks add positional mix, cargo-specific cues, unlock/contract cues and the 100+ vehicle voice-limit soak (`AUD-004`, `AUD-006`, `AUD-008`, `AUD-015`).
- Voice limits must hold with 100+ trucks.

## 14. UI

- HUD panels are modules under `src/ui/` and `src/ui/panels/`.
- Current UI: one HUD in `src/ui/hud.ts` with a sound panel. `UI-001` splits HUD panels; fleet, route, dealership and finance panels are Stage 1 cards.
- Build tools, order editor, fleet manager, route/group manager, dealership, finance, minimap, alerts, menu, tutorial, saves and settings.
- UI calls actions and renders state. It does not mutate state directly.
- Lists use filters, sorting and virtualization where needed for 100+ trucks.
- Settings, keybinds and accessibility are first-class release requirements.

## 15. Performance budgets

- Simulation tick p95 < 4 ms for 300 trucks.
- 60 fps on 256×256 with 300 trucks at release.
- 100+ truck replace/list actions stay fast.
- Measure, do not guess. `FND-014` builds the harness; `QA-006` verifies the release budget.

## 16. Testing

- `bun test` for unit and integration tests.
- Golden seeds for world generation and economy.
- Headless runner for multi-year soaks.
- Save round-trip, fuzz and migration tests.
- Fleet, traffic and AI soaks.
- Browser matrix and accessibility checks at release.
- `bun run board verify` checks backlog and board state.

## 17. Shared files and integration tasks

Shared files:

- `src/main.ts`
- `src/save.ts`
- `index.html`
- `src/style.css`
- `src/data/settings.ts`

Shared areas:

- `src/contracts/**`
- `src/app/**`

Only tasks marked `integration: true` may list a shared file or shared area in `write_paths`. `src/generated/**` is read-only for all tasks. Non-integration cards list explicit files, not folder globs. The board verifies these rules, rejects overlapping non-integration write paths and blocks overlapping active claims. Integration tasks:

- `WLD-001` seed (terrain, rivers, towns, grid, save v7)
- `FND-007` save v8 and migrations
- `FND-009` map sizes
- `FND-013` fleet wiring in main
- `AUD-002` audio wiring and cleanup
- `UI-010`, `UI-012`, `UI-013`, `UI-014` menu, settings, save UI and polish
- `FND-016` added: contracts, generated registries, board note command and mission files

Added ready cards `CRG-015` (industry chains), `VIS-015` (graphics polish), `AUD-009` (layered music) and `FLT-015` (truck fleet design brief) are non-integration.

## 18. Seed notes

- Agent names: Agent 1 Taskmaster (`advisor`), Agent 2 Systems (`worker-systems`), Agent 3 Sound (`worker-audio`), Agent 4 Industry (`worker-industry`), Agent 5 Graphics (`worker-graphics`), Agent 6 Vehicles (`worker-fleet`). The user can ask for anything at any time; the user's prompt overrides role, lane, area and card limits.
- **Agent 2 Systems seed (`WLD-001`):** terrain relief, flat lowlands and hills, lakes and winding rivers, towns and cities, tile grid toggle, 128×128 map, save v7. Follow-ups: `FND-007` v8 migration, `WLD-002` 256 maps, `TWN-*` growth and demand.
- **Agent 3 Sound seed (`AUD-001`):** audio modules and CSS. Follow-up: `AUD-002` wires `installAudio(sim)` through `src/app/wiring/audio.ts` and calls it from `src/main.ts`. The six audio files stay at their current paths. Ready extra card `AUD-009` adds layered adaptive music.
- **Agent 4 Industry ready card (`CRG-015`):** industry chains and cargo catalog.
- **Agent 5 Graphics ready card (`VIS-015`):** terrain, town and grid visual polish.
- **Agent 6 Vehicles ready card (`FND-006`):** fleet and route state types.
- **Agent 6 Vehicles design card (`FLT-015`):** transport fleet design brief in `docs/design/fleet.md`; trucks, trains, planes and boats.
