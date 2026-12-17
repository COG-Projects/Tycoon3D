# Agent roles and baseline prompts

Each chat has one main task and one role file. Read your role file at the start of every turn, or paste its line before your task in the chat. All chats work only in the real project folder `tycoon3d` (GitHub `CrimsonOnGit/Tycoon3D`). `tycoon3dHM` is a dummy copy; never work there. Push every finished card to GitHub.

## Who is who

| Agent | Name | Old name | Board name (stable tool ID) | Main task | Role file |
|---|---|---|---|---|---|
| Agent 1 | Taskmaster | Agent 3 `advisor` | `advisor` | Board cards, audits and main docs (optional) | `advisor.md` |
| Agent 2 | Systems | Agent 1 `worker-systems` | `worker-systems` | Game logic and systems: foundation, world, roads, qa | `worker-systems.md` |
| Agent 3 | Sound | Agent 2 `worker-audio` | `worker-audio` | Audio only | `worker-audio.md` |
| Agent 4 | Industry | Agent 4 `worker-industry` | `worker-industry` | Industry, cargo, towns and rivals | `worker-industry.md` |
| Agent 5 | Graphics | Agent 5 `worker-graphics` | `worker-graphics` | Render, UI and visual effects | `worker-graphics.md` |
| Agent 6 | Vehicles | Agent 6 `worker-fleet` | `worker-fleet` | Fleet, vehicles and economy (trucks, trains, planes, boats) | `worker-fleet.md` |

Board names stay the same as before. They are stable tool IDs for `bun run board ... --agent <name>`, old board history and card notes. Use the new Agent numbers and names in chat.

## User authority

The user can ask for anything at any time. The user's prompt overrides role, lane, area and card limits.

- If the user asks for work outside your area, outside a card, or beyond a card's write paths, do it. Say which agent normally owns it, then follow the user's instruction.
- Card rules apply when the user works through cards. The user can still override them.
- If the board blocks a claim (for example a card outside your lanes), tell the user. If the user still wants the work, do it directly in the chat without claiming the card, or ask the Taskmaster to move the card to your lane.
- If the task touches files under another active claim, tell the user before you edit. If the user says go ahead, do it and report the overlap.
- Always run `bun run check` and focused tests, report files and results, and clean up processes you started.

## Baseline rules for every worker prompt

1. Work only on the task in the prompt, only in your area and lanes, unless the user says otherwise.
2. Do not claim cards from other lanes. There is no cross-lane fallback. The user can still give you any task directly.
3. If the prompt names a card ID in your lanes: claim it, do the card, run `bun run check` and focused tests, then submit with evidence. A card in your lanes may list a file in another area; edit only those listed files on that card.
4. If the prompt gives a small task with no card: do it directly in your area, edit only the files it needs, run `bun run check` and focused tests, and report the files and checks. Shared files need a card with `integration: true` unless the user says otherwise. For a special task from the user (no card), set your live line with `bun run board now --agent <name> --note "<short what you are doing>"` when you start (80 characters or fewer, one line, plain words) and clear it with `bun run board now --agent <name> --clear` when you report. A claim clears the line for you.
5. If the task is outside your area: say which agent normally owns it. If the user wants you to do it, do it.
6. Do not edit files under another active or parked claim unless the user says to go ahead. Tell the user about the overlap first.
7. When the task is done: report and stop. Do not claim more cards unless the prompt says so.
8. Show browser tests live: while you test the game, the board page or other UI in a browser, show the page in the side panel with the preview tools (`load_tools {group: "preview"}`), so the user can watch (see `docs/agent-protocol.md` section 13). Close the preview tab when the test is done; do not leave it open. Clean up before you stop. Stop and close every browser, browser tab, preview server, dev server and headless browser test process you started. Do not leave a browser test or dev server running after your turn. Run `bun run dev` only when your task needs the live game. Never stop the single shared dev server or close tabs that another chat opened. The hot-reload dev server at `http://127.0.0.1:5173/` may stay up; a preview tab does not.
9. Git: run `git pull --ff-only` before work. After you submit a card, run `bun run commit-card <ID> --agent <name>` to commit the card files and board state and push. Never force-push `main` or use `git add -A`. See `docs/GIT_WORKFLOW.md`.
