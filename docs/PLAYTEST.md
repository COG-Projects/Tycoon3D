# Tycoon 3D — Playtest Guide

## 1. Purpose

Agents can prove that the simulation runs, saves, soaks and meets budgets. They cannot prove the game is fun. At each stage gate, the user plays for 20–30 minutes (longer at Stages 2 and 3) and answers three questions:

1. Did you want another truck, route or unlock?
2. What confused you?
3. What was fun?

Answers become tasks. The Foreman adds cards for real problems and drops or rewrites cards that no longer matter.

## 2. Session setup

- Use a fresh save unless the gate is about migration or long games.
- Record the build or commit state, seed, map size, stage and scenario.
- Use the browser the player normally uses. Note the browser and window size.
- Keep the game at 1x for the first 10 minutes, then use 2x/4x as needed.
- Do not coach the player during the first 10 minutes. Note where they hesitate.
- Stop at the timebox even if the session is going well. Write notes immediately.

## 3. What to record

For every session, record:

- Time to first route.
- Time to second truck.
- Time until the first locked vehicle is visible and the first unlock is earned.
- Trucks, routes, groups and cash at 10, 30 and 120 minutes.
- Stuck trucks, broken paths, cash traps and confusing alerts.
- Frame rate on the target map and fleet size.
- The three questions above, with direct quotes where possible.
- Bugs with steps, expected result and actual result.

## 4. Stage 0 playtest — Foundation (20 minutes)

**Focus:** old play is intact and the foundation does not break the game.

Script:

1. Start a new game. Build a road from a factory to a market. Place a depot and two stops. Buy a truck. Add orders. Deliver cargo.
2. Save. Reload. Confirm money, date, roads, industries, towns, depot, stops, truck, orders and cargo are preserved.
3. Load a v5 save and a v6 save. Confirm both migrate and play.
4. Check sound controls: mute, music volume, effects volume, save/load cues.
5. Run a 100-truck save round-trip from the headless runner and confirm it loads in the browser.

Gate questions:

- Does the original single-truck loop still work?
- Did any migration lose roads, towns, industries, orders or money?
- Is the first route still understandable without reading the docs?

## 5. Stage 1 playtest — Network MVP (30 minutes)

**Focus:** many trucks, several routes, visible unlocks, readable money.

Script:

1. Start fresh. Build the first route and buy the second truck.
2. Open the dealership. Confirm locked cards show exact year, milestone and contract needs.
3. Build a second and third route. Use shared orders or a route group.
4. Buy 15–20 trucks across several routes. Use the fleet manager and route P&L.
5. Unlock at least two new vehicles. Buy one and use it on a route that fits its class.
6. Check flow overlay, cargo fills, truck labels, camera follow and sound cues.
7. Take a loan if needed. Check the ledger and payback numbers.
8. Let the game run for 5 game years at 4x with 50 trucks on 128×128. Watch frame rate and stuck trucks.

Gate questions:

- Did you want another truck, route or unlock?
- Was it clear why a route made or lost money?
- Did any truck get stuck or any route become a cash trap?
- Were the first 10 minutes clear without help?

## 6. Stage 2 playtest — Living Network (2 hours)

**Focus:** 50–100 trucks, towns, mail, bridges, terminals, 256×256, scenarios.

Script:

1. Start on a 256×256 map. Check map generation and seed.
2. Build 5+ routes and 50–100 trucks. Use groups, templates and auto-replace.
3. Serve towns with food, goods, fuel and mail. Watch town growth, demand and local rating.
4. Use at least one bridge, one tunnel, one one-way road and one multi-bay terminal.
5. Try terraforming. Confirm ghost costs and grade limits are clear.
6. Move 12+ cargo types through 18+ industries. Check recipes, by-products and industry events.
7. Open the minimap, map modes, finance graphs and network stats.
8. Play the tutorial and one of the three scenarios.
9. Run 150 trucks on 256×256 and check the 60 fps target.
10. Check music, positional audio and cargo/pickup/delivery layers.

Gate questions:

- Did the network feel alive, or did it feel like more of the same?
- Could you find and fix a bottleneck quickly?
- Did towns, mail and contracts give you a reason to expand?
- Do you want passenger vans? (Explicit decision required.)

## 7. Stage 3 playtest — Rivals and Long Game (2–3 hours)

**Focus:** fair rivals, contracts, market share, long-game decisions.

Script:

1. Start a scenario with rivals. Check the leaderboard and company comparison.
2. Compete for at least two contracts. Watch market share change.
3. Let the game run through an economic cycle. Check demand, prices and awards.
4. Build to 100+ trucks. Try to beat a rival, lose ground, and recover.
5. Try a late-era electric or heavy truck.
6. Use conditional orders and depot service.
7. Try sandbox and at least one other scenario.
8. Run the 20-year AI soak and inspect rival profits and costs.

Gate questions:

- Did rivals feel fair, or did they cheat?
- Did losing feel recoverable?
- Did contracts and awards give clear goals?
- Did the long game stay interesting after 2 hours?

## 8. Stage 4 playtest — Release Candidate (30–45 minutes)

**Focus:** polish, saves, accessibility, performance and release readiness.

Script:

1. Start from the main menu. Check seed preview and map picker, then create a new save slot, play, save, quit, reload.
2. Export a save, clear storage, import the save, and confirm it loads.
3. Change settings, keybinds and accessibility options. Confirm they persist.
4. Run 300 trucks on 256×256. Check frame rate and fleet list/replace actions.
5. Load v5, v6 and v7 saves. Confirm migrations.
6. Complete the onboarding flow as a new player.
7. Run the browser matrix and accessibility checks.
8. Triage P0/P1 bugs and confirm none remain.

Gate questions:

- Would you recommend this build to a friend?
- What is the first thing you would fix after release?
- Is anything in the first 10 minutes still confusing?

## 9. Feedback format

Write each finding as:

```text
Observation:
Expected:
Severity: P0 / P1 / P2 / P3
Stage/lane:
Suggested task:
```

The Foreman turns P0/P1 findings into cards before the gate can pass. P2/P3 findings can become cards or stay in the playtest notes.

## 10. Gate sign-off template

```text
Gate: Stage N
Date:
Build:
Player:
Duration:
Seed / map / scenario:
Trucks / routes / cash at end:
Frame rate:
Questions:
  1. Wanted another truck, route or unlock?
  2. What confused you?
  3. What was fun?
P0/P1 bugs:
Decision needed:
Gate result: pass / fail / pass with follow-ups
```

## 11. Notes for agents

- Do not mark a gate passed without the human playtest result.
- Headless soaks and benchmarks are evidence, not a substitute for the playtest.
- Record the exact seed and build so findings can be reproduced.
- Keep the playtest notes in the gate report (`docs/gates/stage-N.md`) and link any new cards.
