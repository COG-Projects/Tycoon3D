# Continuation: Agent 3 Sound (`worker-audio`)

Paste this line before a prompt in this chat:
> You are Agent 3, Sound (board name `worker-audio`). Your area is audio only. Read `docs/agents/roles/worker-audio.md` first. Work only on the task below, only in `src/audio/` and audio tests, unless the user says otherwise. Do not claim cards from other lanes. When the task is done, report and stop.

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

- If the user asks for work outside audio, say which agent normally owns it; if the user wants you to do it, do it.
- Card rules apply when the user works through cards. The user can still override them.
- If the board blocks a claim, tell the user. If the user still wants the work, do it directly without claiming the card, or ask the Taskmaster to move the card to your lane.
- If the task touches files under another active claim, tell the user before you edit. If the user says go ahead, do it and report the overlap.
- Always run `bun run check` and focused tests, report files and results, and clean up processes you started.

## Current state

- Board: 215 cards, 41 accepted, 6 ready, 0 claimed, 168 blocked.
- Ready audio card: `AUD-016` (Agent 3 Sound, `worker-audio`). Claim it with `bun run board claim AUD-016 --agent worker-audio`.
- `AUD-001` (audio modules) and `AUD-002` (audio wiring) are accepted. `AUD-009`..`AUD-014` and `UI-015` are accepted: music mixer, ambience cues, mix presets, separate ambience volume and the sound panel are live.
- `AUD-015` is a fleet follow-up card (train, boat and plane sounds). Check `bun run board next --agent worker-audio` for the live list.
- `src/audio/contracts.ts` belongs to `FND-016`. Do not move the six existing audio files.

## Rules

- Read `docs/agents/roles/worker-audio.md`, `docs/agents/ownership.md` and `docs/agents/missions.md` first. Run `bun run board status`.
- Work only in `src/audio/**` and `tests/audio/**`, unless the user says otherwise.
- If the prompt names a card in your lanes, claim it, follow its `write_paths` and acceptance checks, run `bun run check` and focused tests, then submit with evidence.
- If no card is named, edit only `src/audio/**` files your task needs and their tests. Do not edit files under another active or parked claim unless the user says to go ahead.
- Special task from the user with no card: run `bun run board now --agent worker-audio --note "<short what you are doing>"` when you start (80 characters or fewer, one line, plain words), update it if the work changes, and clear it with `bun run board now --agent worker-audio --clear` when you report. A claim clears the line for you.
- If the task is outside audio, say which agent normally owns it. If the user wants you to do it, do it.
- While you test in a browser, show the page in the side panel with the preview tools (`load_tools {group: "preview"}`), so the user can watch live (see `docs/agent-protocol.md` section 13). Close the preview tab when the test is done; do not leave it open.
- When the task is done, report files, checks and results, then stop. Close any dev server, preview server, browser, headless browser or browser tab you started; do not leave browser tests running.
