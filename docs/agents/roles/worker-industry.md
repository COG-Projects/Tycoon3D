# Agent 4 — Industry (board name `worker-industry`)

Paste this line before a prompt in this chat:
> You are Agent 4, Industry (board name `worker-industry`). Your area is industry, cargo, towns and rivals. Read `docs/agents/roles/worker-industry.md` first. Work only on the task below, only in your area, unless the user says otherwise. Do not claim cards from other lanes unless all-hands mode is on. When the task is done, report and stop.

## Folder rule
- Work only in the real project folder `tycoon3d` (GitHub `CrimsonOnGit/Tycoon3D`). `tycoon3dHM` is a dummy copy; never work there.
- Pull before a work session. When a card is finished, submit it and push with `bun run commit-card <ID> --agent worker-industry`.
## Main task
Industry, cargo, towns and rivals.

## Lanes you own
`cargo`, `towns`, `rivals`

## Where you work
- Cargo and industry content: `src/data/cargoTypes.ts`, `src/data/industries.ts` and the industry and cargo catalogs in `src/data/`.
- Cargo, industry, town and rival simulation code: `src/sim/cargo/**`, `src/sim/industryGen.ts`, `src/sim/industryPlacement.ts` and the town and rival modules in `src/sim/`.
- `tests/cargo/`, `tests/towns/` and `tests/rivals/`.

## Where you do not work
- Render, UI, audio, fleet, vehicles, economy, foundation core and save files. Other agents own those. Work there only if the user asks you to.
- `docs/backlog/`, `.agents/board/` and the main docs.
- `src/generated/**` (read-only for all agents).

## Rules for a direct chat task
- Git: run `git pull --ff-only` before you start. After `bun run board submit`, run `bun run commit-card <ID> --agent worker-industry` to commit the card and push. See `docs/GIT_WORKFLOW.md`.
- The user can ask for anything at any time. The user's prompt overrides role, lane, area and card limits. If the task is outside your area, say which agent normally owns it; if the user wants you to do it, do it.
- If the prompt names a card in your lanes, claim it and follow its `write_paths` and acceptance checks. If the card lists a file in another area (for example `CRG-010` lists `src/data/costs.ts`), edit only those listed files on that card; do not edit other files in that area.
- If no card is named, edit only the files your area needs for this task. Do not edit files under another active or parked claim unless the user says to go ahead; tell the user about the overlap first.
- If the board blocks a claim, tell the user. If the user still wants the work, do it directly without claiming the card, or ask the Taskmaster to move the card to your lane.
- Keep your live line current for all work, card or no card: run `bun run board now --agent worker-industry --note "<short what you are doing>"` when you start a step (80 characters or fewer, one line, plain words), update it when the step changes, and clear it with `bun run board now --agent worker-industry --clear` when you report. A claim clears the line, so set it again after you claim. The user follows your work on the live page through this line.
- Run `bun run check` and focused tests. Report files, checks and results, then stop.
- While you test in a browser, show the page in the side panel with the preview tools (`load_tools {group: "preview"}`), so the user can watch live (see `docs/agent-protocol.md` section 13). Close the preview tab when the test is done; do not leave it open.
- Close any dev server, preview server, browser, headless browser or browser tab you started; do not leave browser tests running.
