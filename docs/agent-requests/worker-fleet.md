# Card requests — worker-fleet

Requests from Agent 6 Vehicles (`worker-fleet`) for the user to review after the existing cards are done.

## 2026-12-18 03:55 UTC — Live Simulation tick does not advance fleet vehicles or hub transfers
- Type: gap
- Found while: FLT-023 soak and read-only review of live wiring after FLT-022/FLT-023
- Evidence: `src/sim/simulation.ts` exposes FLT-024 live fleet queries and actions, but its tick path never calls `tickFleet` from `src/sim/fleet/stateMachine.ts`. `src/sim/fleet/transfer.ts` (`serveHubStop`, `ageHubStoreCargo`) and `src/sim/routes/hubs.ts` are used by tests and `tests/fleet/FLT-023.test.ts`, not by the live Simulation. `src/ui/panels/fleetWiring.ts:400` builds a state machine only for `recoverVehicle`.
- Why it matters: routes created through the live fleet UI store vehicles and orders, and the soak proves the modules work, but in normal play those vehicles do not move, serve stops, transfer cargo at hubs or book deliveries. Multi-vehicle transport is test-only until the tick loop runs it.
- Suggested scope and write paths: add a live fleet tick step (per-tick vehicle machine with handlers, stop service using orders and hubs, hub cargo aging, ledger income/running cost) and cover it with a focused test. Likely `src/sim/simulation.ts`, `src/sim/fleet/liveFleet.ts` or a new `src/sim/fleet/liveTick.ts`, `tests/sim/fleet/FLT-025.test.ts`; needs `integration: true`.
- Blocking a current card: no

## 2026-12-18 03:55 UTC — No live movement handlers for rail, water and air fleet vehicles
- Type: gap
- Found while: FLT-023 soak and review of `src/sim/fleet/stateMachine.ts`
- Evidence: `DEFAULT_MOVEMENT_HANDLERS` in `src/sim/fleet/stateMachine.ts` contains only `createTruckMovementHandler`. `tests/fleet/FLT-013.test.ts` and `tests/fleet/FLT-023.test.ts` supply synthetic straight-line handlers for trains, planes and boats. Rail station, dock and airport networks exist in `src/sim/rail`, `src/sim/water` and `src/sim/air`, but no fleet movement handler calls them.
- Why it matters: once the live tick runs fleet vehicles, non-truck vehicles would stop with "No movement handler for train/plane/boat." Trains, ships and planes cannot depart in live play without real path handlers.
- Suggested scope and write paths: add handlers that plan and drive on rail, water and air networks with stop/station entry tiles, and test each mode. Likely a new `src/sim/fleet/handlers.ts` (or files under `src/sim/fleet/`), `tests/sim/fleet/FLT-026.test.ts`; coordinate with the live tick card above.
- Blocking a current card: no
