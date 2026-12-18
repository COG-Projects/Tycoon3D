# Tycoon 3D — Release Candidate Notes (QA-016)

Date: 2026-12-18
Branch: `main` at `1335a66` (QA-016 gate run)
Status: **release candidate, not signed off** — automated checks pass; 5 P1 live-wiring bugs and the human playtests are open. See `docs/gates/final.md`.

## What is in this build

Tycoon 3D is a browser 3D transport tycoon game (Three.js, TypeScript, Vite, Bun) with trucks, trains, planes and boats on a tile grid with heights. The simulation runs at 10 ticks per second; one game day is 20 ticks.

- **World and maps:** 128×128 and 256×256 maps, three generators (temperate, islands, highlands), rivers and lakes, forests, slopes and grade limits, terraforming, towns, company starts and golden seeds.
- **Freight network:** roads with ramps, bridges, tunnels and one-way roads; road surfaces and maintenance; multi-bay stops and queues; route plans, shared orders, route groups, templates and auto-replace; conditional orders; 12 cargo types, 18 industries, recipes, by-products and industry events.
- **Vehicles and fleet:** trucks, locomotives and wagons, 16 aircraft and 16 ships across eras; consists, refit, service and reliability; liveries; fleet list, bulk actions and saved views; buy, sell and clone.
- **Rail, water and air:** rail graph with bridges, tunnels and crossings; rail stations, platforms and depots; water depth, docks and boatyards; airports (airstrip, regional, international) and hangars; multimodal hubs and transfer orders without double payment.
- **Economy and long game:** ledger, loans, running costs, payback, company value, contracts, awards and milestones, economic cycles, difficulty profiles, five scenarios plus sandbox, rival AI with the same rules and costs, market share, leaderboard, catch-up help for trailing companies.
- **UI and onboarding:** HUD shell with panels, fleet manager, route panel, order editor, info panels, click selection, minimap and map modes, finance graphs, news, tutorial, onboarding guide, main menu, save slots, settings, keybinds and accessibility options.
- **Audio:** adaptive music layers, positional audio, cargo/pickup/delivery, unlock/contract/award cues and vehicle voices.
- **Rendering and performance:** terrain, water effects, roads, bridges/tunnels, trucks, rail, ships, aircraft, town/industry states, liveries and markers (module layers; see known issues for live wiring).

## Saves and upgrade

- Save format: **v14**. Saves from v5 to v13 migrate and load through `validateGameState`.
- Saves use browser `localStorage` as JSON: one legacy save, manual slots 1–3, rolling autosave, and export/import files (exports over 5 MB are refused).
- Storage errors (private mode, quota) return messages and never crash.

## Run and verify

- `bun run dev`: dev server at `http://127.0.0.1:5173/`.
- `bun run check`: typecheck, build, board verify and all tests.
- `bun scripts/release-check.ts`: checklist, evidence and full check; exits non-zero on failure.
- `bun scripts/benchmark.ts`: 300-truck 256×256 benchmark.
- `bun scripts/balance.ts`: industry chain and mode lane balance report.

## Verification at this gate build

- `bun scripts/release-check.ts`: **PASS**, exit 0.
- `bun run check`: typecheck PASS, build PASS, board verify PASS, **1720 pass, 0 fail, 2264237 expect() calls, 243 files** (113.9 s).
- `bun scripts/benchmark.ts` (300 trucks on 256×256, Ryzen 7 9800X3D, 65081 MB RAM, Bun 1.4.5): sim tick p95 **0.0604 ms** (budget ≤ 4 ms), CPU render frame p95 **0.6126 ms** (budget ≤ 16.67 ms), **12 / 180 draw calls**, **10128 / 260000 triangles**: PASS. The benchmark measures CPU scene sync with a stub GPU; live GPU frame rate is not measured.
- `bun scripts/perf.ts`: 50/150/300 trucks on 128×128 pass the 4 ms sim tick budget.
- `bun scripts/balance.ts`: all 8 industry chains and all truck/train/plane/boat lane targets PASS; `Failures: none`.
- Soaks: 150 trucks on 5 routes 5 years (p95 0.6580 ms); 132 vehicles of all four modes 10 years (p95 0.4497 ms); 120 mixed vehicles 10 years with hub transfers on 128×128 and 256×256 (p95 0.0665 / 0.0592 ms); 300 mixed vehicles under the 4 ms budget: PASS.
- Saves: v14 round-trip, v5–v13 migrations, fuzz and export/import tests pass.
- Browser matrix (QA-008) and accessibility audit (QA-009): pass, known issues P2/P3 only.
- Board: 242 cards accepted after QA-016; board verify PASS.

## Known issues

### P1 release blockers (open, need new integration cards)

1. **Live fleet loop not wired into `Simulation.tick`.** Fleet orders, stop service, deliveries and hub transfers do not run in live play; fleet vehicles beyond the legacy truck get no live path planner. Logged in `docs/agent-requests/worker-fleet.md`.
2. **No live movement handlers for trains, ships and planes.** Only the truck handler exists. Logged in `worker-fleet.md`.
3. **Rail, water and air build tools and dealer panels not mounted in `main.ts`.** Rail/dock/airport placement and train depot, ship dealer and aircraft dealer panels are unreachable in the running app. Logged in `docs/agent-requests/worker-systems.md`.
4. **Refits and reliability/service wear do not advance in live tick.** A paid refit stays `servicing` past its finish tick; condition never wears and breakdown checks never run live. Reproduced in QA-011. Logged in `worker-systems.md`.
5. **Accepted renderer layers not wired into `Renderer`.** Bridges/tunnels, rail/trains, airports/aircraft, docks/ships, industry/town state overlays, LOD/instancing, perf probe and depot/terminal visuals are not drawn live; non-truck vehicles use fallback boxes. Logged in `worker-audio.md`, `worker-graphics.md`, `worker-industry.md`, `worker-systems.md`.

### P2 (open)

- Active tool/panel/speed button text contrast 3.23:1 (below AA 4.5:1).
- Active HUD controls have no `aria-pressed` state for screen readers.
- No keyboard tile cursor; map placement needs a pointer.
- Firefox 114–120 ignores `:has()`, so the tutorial/help panels can overlap on compact windows (fixed in Firefox 121+).

### P3 (open)

- Danger token contrast 4.35:1.
- Canvas has no fallback text or `aria-describedby` controls summary.
- Safari backdrop-filter, scrollbar-width and native tooltip cosmetics.

## Pending before release

- Human playtests for Stages 1–4 (`docs/PLAYTEST.md` §5–§8).
- Passenger-van decision (explicit user decision; recommendation: defer past Stage 4).
- Reviewer audit.
- Re-run this gate after the five P1 integration cards land.
