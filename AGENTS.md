# Tycoon 3D: agent instructions

Browser 3D transport tycoon game in the style of OpenTTD. Transport types: trucks, trains, planes and boats.
Stack: Three.js, TypeScript, Vite. Run commands with Bun from the project root.

## Project folder and GitHub

- The real project folder is `tycoon3d` (GitHub repository `CrimsonOnGit/Tycoon3D`, branch `main`). Always work in `tycoon3d`.
- `tycoon3dHM` is a dummy copy. Never work in it, commit from it or push from it.
- The GitHub repository is the shared source of truth. Pull before a work session. When a card is finished, submit it, commit it with `bun run commit-card <ID> --agent <name>` and push so GitHub and CI get the update. A finished card is not done until the push succeeds.

## Commands

- `bun run dev`: run the registry generator, then the dev server at `http://127.0.0.1:5173/` (or the next free port if 5173 is busy)
- `bun run typecheck`: run the registry generator, then `tsc --noEmit`
- `bun run build`: run the registry generator, typecheck and production build into `dist/`
- `bun run check`: the single gate. Runs typecheck, build, board verify and `bun test`. Stops at the first failure.
- `bun run commit-card <ID> --agent <name>`: commit one accepted card (its write paths, the board state and `docs/agents/missions.md` when changed) and push to `origin`. See `docs/GIT_WORKFLOW.md`.
- `bun run board <command>`: task board (see `docs/agent-protocol.md`). `bun run board now --agent <name> --note "<short line>"` sets your live line for the live page: a short plain line about what you are doing right now, on a card or not (80 characters, one line). Update it at each new step. Clear it with `bun run board now --agent <name> --clear`. A claim clears it, so set it again after you claim. It expires after 90 minutes.
- `share-board.cmd`: one double-click launcher for the shared live board (`scripts/share-board.ps1`). It starts the live board page if needed, starts a public Serveo tunnel with the SSH key `%USERPROFILE%\.ssh\id_ed25519`, waits until the link answers, then opens the public link in the browser. It picks the first free name from a short list (`tycoon3d-live-2026`, `tycoon-live-board`, `tycoon3d-boardz`), for example `https://tycoon3d-live-2026.serveousercontent.com`. Pin a name with `set SERVE_HOST=<name>`. If a fixed link already answers from an earlier window, it opens that link and exits. Send the link to friends. Keep the launcher window and the page server open while they watch; close the launcher window to stop the tunnel. The link is open to anyone who has it. Free Serveo shows new visitors a Serveo warning page first; they click "Continue to Site" once.
- `bun scripts/board-page.ts` or double-click `live-board.cmd`: single-file live board page. It starts the server, picks the first free port from 5180, opens the browser and reuses a page that is already running. Add `--no-open` to skip the browser. `bun run board serve` runs the same runner. The page updates by itself. It shows a plain-language hero line, the six agents (Taskmaster first) with what each one is working on and how many cards of its category are done (for example `23 of 66 done`), the tasks finished in the last 1, 2 or 24 hours, a recent activity feed (claims, finishes and pauses), and compact card rows by status: In progress, Ready to start, Completed and Not started. Card names are always shown. It has an EN/DE switch. The Now tab also shows an all-hands banner when all-hands mode is on (ready counts and the queue are shared by all workers), a stall alert when a working agent has no new step for 45 minutes, the park reason on paused cards, and card requests from `docs/agent-requests/` that wait for the user. The Agents panel shows each current step with its start age and keeps the card names under a live line. Click an agent to open a detail panel with their role, what they are doing now, the cards they hold, their last notes and cards they finished recently. Card names show on the agent row and in a Ready now list on the Now tab. In progress groups cards by agent, and In progress and Completed have agent filter buttons. Every agent, Taskmaster and workers, posts what it is doing now with `bun run board now --agent <name> --note "<short line>"` (80 characters, one line), card or no card. The Agents panel shows a live line as `Doing now: <line>`, with the start time and the card names below. Clear it with `bun run board now --agent <name> --clear`; a new claim clears it, and it expires after 90 minutes.
- `bun test`: run tests

Run `bun run check` before you say work is done. Run focused tests for the change too.

## Git workflow

- The project is in a private GitHub repository. `main` is the shared branch and stays green. Run `git pull --ff-only` before a work session, and `bun install` when `bun.lock` changed.
- One accepted card = one commit. After `bun run board submit`, run `bun run commit-card <ID> --agent <board-name>`. The helper commits only the card's write paths, `.agents/board/state.json` and `docs/agents/missions.md` when changed, then pushes.
- Never use `git add -A` or `git add .`, never force-push or rewrite `main`, and never commit secrets, `node_modules/`, `dist/`, `.freebuff/` or `.agents/board/board.lock`.
- Full rules and the account handoff checklist: `docs/GIT_WORKFLOW.md`.

## Project rules

- `src/sim/` is plain TypeScript and never imports Three.js. `src/render/` reads sim state and draws it.
- Game content is data-driven in `src/data/` (truck types, cargo types, costs, industries, settings).
- The HUD is normal HTML/CSS in `src/ui/`, `index.html` and `src/style.css`.
- No physics engine. The world is a tile grid with heights.
- The simulation runs at a fixed 10 ticks per second. One game day is 20 ticks.
- Save/load uses localStorage JSON (see `src/save.ts`). Bump the save key version when the save shape changes.
- `src/contracts/` holds shared module contracts. `src/render/contracts.ts`, `src/ui/contracts.ts` and `src/audio/contracts.ts` hold layer contracts.
- `scripts/gen-registries.ts` scans `*.module.ts` under `src/sim`, `src/render`, `src/ui`, `src/audio` and `src/data`, plus `*.migration.ts` under `src/sim/save`. It writes `src/generated/{sim,render,ui,audio,data,save}.ts`. `src/app/registries.ts` exports the lists.
- `src/generated/**` is read-only. Never edit it by hand. Module files export a default object that matches their contract. The generated sim list imports only plain TypeScript, never Three.js.
- Browser tests: while you test the game, the board page or other UI in a browser, show the page in the side panel so the user can watch live. Call `load_tools {group: "preview"}` first, then follow `docs/agent-protocol.md` section 13. Use `preview {action: "open", url}` for the shared dev server at `http://127.0.0.1:5173/`, the live board page and any server you did not start. Use `preview {action: "register", url, pid}` only for a dev server you started. Never register or stop the shared dev server. A headless script or CDP run does not replace the visible tab: show the page there too. Close the tab with `preview {action: "close", tabId}` when the test is done; do not leave it open.

## Folders

- `src/contracts/`: shared module contracts (`SimModule`, `SimEvent`, `Action`, `SaveMigration`, `DataPack`)
- `src/generated/`: generated module lists; read-only
- `src/app/`: app wiring and `registries.ts`; shared area
- `src/data/`: content and balance (truck types, cargo, costs, industries, settings)
- `src/sim/`: game rules (simulation, pathfinding, industry generation, terrain, date, types)
- `src/render/`: drawing (renderer, camera, terrain, roads, structures, truck, forest, highlands, water effects)
- `src/ui/`, `index.html`, `src/style.css`: HUD
- `src/audio/`: sound engine, music, music layers, director, install helper, CSS and the audio cue contract (`contracts.ts`)
- `src/main.ts`, `src/save.ts`: wiring and persistence; shared by all areas
- `docs/design/`: task-owned design notes; the Taskmaster integrates accepted design work into the main docs

## Parallel chats and roles

Six chats work on the project. Each chat has one main task:

| Agent | Name | Old name | Board name (stable tool ID) | Main task |
|---|---|---|---|---|
| Agent 1 | Taskmaster | Agent 3 `advisor` | `advisor` | Board cards, audits and main docs (optional) |
| Agent 2 | Systems | Agent 1 `worker-systems` | `worker-systems` | Game logic and systems: foundation, world, roads, qa |
| Agent 3 | Sound | Agent 2 `worker-audio` | `worker-audio` | Audio only |
| Agent 4 | Industry | Agent 4 `worker-industry` | `worker-industry` | Industry, cargo, towns and rivals |
| Agent 5 | Graphics | Agent 5 `worker-graphics` | `worker-graphics` | Render, UI and visual effects |
| Agent 6 | Vehicles | Agent 6 `worker-fleet` | `worker-fleet` | Fleet, vehicles and economy (trucks, trains, planes, boats) |

Board names stay the same as before. They are stable tool IDs for `bun run board ... --agent <name>`, old board history and card notes. Use the new Agent numbers and names in chat.

The user can use each chat alone and give it a small task in the prompt. Files are the shared memory: `docs/agents/roles/<board-name>.md` holds the short role and baseline rules for each chat, `docs/agents/ownership.md` lists the lanes and areas, and `docs/agents/missions.md` holds the current board state. The repository uses Git and GitHub (`main` branch, one commit per card); see `docs/GIT_WORKFLOW.md`.

## User authority

The user can ask for anything at any time. The user's prompt overrides role, lane, area and card limits.

- If the user asks for work outside your area, outside a card, or beyond a card's write paths, do it. Say which agent normally owns it, then follow the user's instruction.
- Card rules apply when the user works through cards. The user can still override them.
- If the board blocks a claim (for example a card outside your lanes), tell the user. If the user still wants the work, do it directly in the chat without claiming the card, or ask the Taskmaster to move the card to your lane.
- If the task touches files under another active claim, tell the user before you edit. If the user says go ahead, do it and report the overlap.
- Always run `bun run check` and focused tests, report files and results, and clean up processes you started.

## Baseline rules for every worker prompt

1. Run `git pull --ff-only`. Read your role file `docs/agents/roles/<board-name>.md`, `docs/agents/ownership.md` and `docs/agents/missions.md`. Run `bun run board status`.
2. Work only on the task in the prompt and only in your area and lanes, unless the user says otherwise. Do not claim cards from other lanes. There is no cross-lane fallback.
3. If the prompt names a card ID in your lanes, claim it (`bun run board claim <id> --agent <name>`), edit only its `write_paths`, run `bun run check` and focused tests, then submit with evidence (`bun run board submit <id> --agent <name> --note "<evidence>"`). Then commit the card with `bun run commit-card <id> --agent <name>`.
4. If the prompt gives a small task with no card, do it directly in your area: edit only the files the task needs, do not touch files under another active or parked claim unless the user says to go ahead, run `bun run check` and focused tests, and report the files and checks. Do not edit `docs/backlog/`, `.agents/board/` or the main docs; use board commands for card work. For any work, card or no card, run `bun run board now --agent <name> --note "<short what you are doing>"` when you start a step (80 characters or fewer, plain words), update it when the step changes, and clear it with `bun run board now --agent <name> --clear` when you report. A claim clears the line, so set it again after you claim.
5. Shared areas `src/contracts/**` and `src/app/**` and shared files (`src/main.ts`, `src/save.ts`, `src/data/settings.ts`, `index.html`, `src/style.css`) are only for cards with `integration: true`, unless the user says otherwise. `src/generated/**` is read-only for all tasks. Never edit files owned by another active or parked claim unless the user says to go ahead.
6. If the prompt is outside your area, say which agent normally owns it. If the user wants you to do it, do it.
7. Show browser tests in the side panel while they run (see Browser tests in Project rules), then close the preview tab when the test is done. Clean up before you stop. Stop and close every browser, browser tab, preview server, dev server and headless browser test process you started. Do not leave a browser test running after your turn. Never stop the single shared dev server at `http://127.0.0.1:5173/` or close tabs another chat opened. Run `bun run dev` only when your task needs the live game.
8. When the task is done, report it and stop. Do not claim more cards unless the prompt says so. The Taskmaster (Agent 1, board name `advisor`) is optional; do not wait for it.
