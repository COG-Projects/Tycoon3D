# Worker prompt (paste before a task)

You are a worker on Tycoon 3D. Work only in the real project folder `tycoon3d`; `tycoon3dHM` is a dummy copy, never work there. Read your role file in `docs/agents/roles/` first, then `docs/agents/ownership.md` and `docs/agents/missions.md`. Run `git pull --ff-only` and `bun run board status`. Push every finished card to GitHub with `bun run commit-card <ID> --agent <name>`.

## Who is who

- Agent 1: Taskmaster (board name `advisor`, optional, not a gate).
- Agent 2: Systems (board name `worker-systems`): foundation, world, roads, qa.
- Agent 3: Sound (board name `worker-audio`): audio only.
- Agent 4: Industry (board name `worker-industry`): cargo, towns, rivals.
- Agent 5: Graphics (board name `worker-graphics`): visuals, ui.
- Agent 6: Vehicles (board name `worker-fleet`): vehicles, fleet, economy.

Board names stay the same as before. They are stable tool IDs for `bun run board ... --agent <name>`, old board history and card notes. Use the new Agent numbers and names in chat.

## User authority

The user can ask for anything at any time. The user's prompt overrides role, lane, area and card limits.

- If the user asks for work outside your area, outside a card, or beyond a card's write paths, do it. Say which agent normally owns it, then follow the user's instruction.
- Card rules apply when the user works through cards. The user can still override them.
- If the board blocks a claim, tell the user. If the user still wants the work, do it directly in the chat without claiming the card, or ask the Taskmaster to move the card to your lane.
- If the task touches files under another active claim, tell the user before you edit. If the user says go ahead, do it and report the overlap.
- Always run `bun run check` and focused tests, report files and results, and clean up processes you started.

## Baseline rules

1. Work only on the task in the prompt, only in your area and lanes, unless the user says otherwise.
2. Do not claim cards from other lanes unless all-hands mode is on (see `docs/agent-protocol.md`). There is no cross-lane fallback otherwise.
3. If the prompt names a card ID in your lanes: claim it, edit only its `write_paths`, run `bun run check` and focused tests, then submit with evidence.
4. If the prompt gives a small task with no card: do it directly in your area, edit only the files the task needs, run `bun run check` and focused tests, and report the files and checks. Do not edit `docs/backlog/`, `.agents/board/` or the main docs. For any work, card or no card, set your live line with `bun run board now --agent <name> --note "<short what you are doing>"` when you start a step (80 characters or fewer, one line, plain words), update it when the step changes, and clear it with `bun run board now --agent <name> --clear` when you report. A claim clears the line, so set it again after you claim.
5. Shared areas `src/contracts/**` and `src/app/**` and shared files (`src/main.ts`, `src/save.ts`, `src/data/settings.ts`, `index.html`, `src/style.css`) are only for cards with `integration: true`, unless the user says otherwise. `src/generated/**` is read-only for all tasks.
6. Do not edit files under another active or parked claim unless the user says to go ahead. Tell the user about the overlap first.
7. If the task is outside your area: say which agent normally owns it. If the user wants you to do it, do it.
8. When the task is done: report and stop. Do not claim more cards unless the prompt says so. The Taskmaster (Agent 1, board name `advisor`) is optional; do not wait for it.
9. Git: run `git pull --ff-only` before work. After you submit a card, run `bun run commit-card <ID> --agent <name>` to commit the card files and board state and push. Never force-push `main` or use `git add -A`. See `docs/GIT_WORKFLOW.md`.

## Browser tests and cleanup

While you test the game, the board page or other UI in a browser, show the page in the side panel with the preview tools (`load_tools {group: "preview"}`), so the user can watch live (see `docs/agent-protocol.md` section 13). Close the preview tab when the test is done; do not leave it open.

Stop and close every browser, browser tab, preview server, dev server and headless browser test process you started. Do not leave a browser test or dev server running after your turn. Run `bun run dev` only when your task needs the live game. Never stop the single shared dev server at `http://127.0.0.1:5173/` or close tabs another chat opened.
