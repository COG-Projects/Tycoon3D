# Agent ownership (account model, v3)

## Project folder and GitHub

- Real project folder: `tycoon3d` (`C:\Users\Crimson\Desktop\Freebuff Projects\tycoon3d`). GitHub repo: `CrimsonOnGit/Tycoon3D`, **public**, branch `main`.
- `tycoon3dHM` is a dummy copy. Never work in it, commit from it or push from it.
- Each chat works in its own checkout/worktree (`bun run workspace add <agent>`) and pushes only its own card branch `card/<ID>-<agent>`. `main` is protected: changes land through card PRs, and a taskmaster merges the PR. A card is not done until its PR is merged and CI on `main` is green.

## Roster and accounts

2 accounts × 7 slots (2 taskmasters + 5 agents), max 5 active chats per account:

| Account | Taskmaster slots | Agent slots | Max active chats | Role files |
|---|---|---|---|---|
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1` .. `agent-a5` | 5 | `docs/agents/roles/taskmaster.md`, `agent.md` |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1` .. `agent-b5` | 5 | same |

- One chat = one main agent = one slot. Do not spawn subagents. There are no lead rows.
- Open your slot before work (`bun run board open --agent <name>`); at most 5 open slots per account. If your account is full, tell the user which chat to close; do not bypass the limit.
- More accounts are added later in `packages/board/roster.ts` only.
- Old 8-chat names (`taskmaster-1..8`, `worker-1..24`, `lead-1..8`, `advisor`, `worker-systems|audio|industry|graphics|fleet`) are history only. They can be read in old state/notes/existing claims but cannot claim new cards, open slots or write new live lines. `--lead`/`--chat` are removed.
- **Agents** are general. Card lanes are topic labels only; any current slot may claim any ready card. Pick the highest-unlock ready card first (ties: lower stage, then lower ID).
- **Taskmasters** do special work first: review PRs, run the taskmaster gate, merge PRs, audit accepted cards, reopen real gaps, integrate shared/hot cards, split work and keep the ready pool full. When no special work is pending, claim a ready card like an agent.
- Submission self-certifies a card with evidence and unblocks dependents. Taskmaster review happens on the PR; taskmasters may audit accepted work later and reopen a card with a real gap.

## User authority

The user can ask for anything at any time. The user's prompt overrides role, slot, area and card limits.

- If the user asks for work outside a card or beyond a card's write paths, do it. Say which card normally covers it, then follow the user's instruction.
- Card rules apply when working through cards. The user can still override them.
- If a card is locked or overlaps another active claim, tell the user. If the user says go ahead, do it and report the overlap.
- Always run focused tests (agents) or the taskmaster gate (taskmasters), report files and results, and clean up processes you started.
- Keep your live line current for all work, card or no card: `bun run board now --agent <name> --note "<short line>" [--card <ID>]`, heartbeat during long steps with `bun run board heartbeat --agent <name>`, clear with `bun run board now --agent <name> --clear`. Live line: 80 characters, one line, 15-minute lease. Open slot: 30-minute lease. Every board write records activity and simplified description automatically.

## Area map and topic labels

- Card lanes are topic labels only. They do not limit claims or ownership.
- `src/sim/` holds game rules and plain TypeScript. `src/render/` draws. `src/data/` holds content data. `src/ui/`, `index.html`, `src/style.css` hold the HUD. `src/audio/` holds audio.
- Any current slot may claim any ready card. Exact files come from card `write_paths`. Edit only the listed files on that card, not other files nearby.
- For direct user work with no card, edit only the files the task needs.
- Taskmasters own cards and shared docs/tooling: `docs/backlog/**`, `.agents/board/*` through board commands, `docs/agents/**`, `AGENTS.md`, `docs/GAME_DESIGN.md`, `docs/ROADMAP.md`, `docs/ARCHITECTURE.md`, `docs/PLAYTEST.md`, `docs/agent-protocol.md`, `docs/GIT_WORKFLOW.md`, `packages/board/**`, `.github/**`, `scripts/check.ts`, launchers. Agents do not edit them unless the user says otherwise. Design notes belong in `docs/design/`.
- Work reports live in `docs/agents/work/<slot>.md`; use the template there.

## Shared areas and hot files

- Shared areas: `src/contracts/**`, `src/app/**`. Only cards with `integration: true` may edit them unless the user says otherwise. Taskmasters review and merge.
- Shared files: `src/main.ts`, `src/save.ts`, `index.html`, `src/style.css`, `src/data/settings.ts`. Only `integration: true` cards.
- Hot files: `src/data/cargoTypes.ts`, `src/data/industries.ts`, `src/data/truckTypes.ts`, `src/data/costs.ts`, `src/render/renderer.ts`, `src/render/terrain.ts`, `src/render/towns.ts`, `src/ui/hud.ts`, `src/audio/music.ts`, `src/audio/director.ts`. Hot-file cards go through integration review; only one claim can hold a file at a time.
- Set `integration: true` when a card touches a shared file/area, lists a hot file, or overlaps a non-integration card's write paths. `bun run board verify` warns only about unjustified integration cards.
- `src/generated/**` is read-only for all agents. `docs/backlog/**` and `.agents/board/state.json` are read-only for agents (use board commands).
- Board tooling/CI/rules files (`.github/**`, `scripts/**`, `packages/board/**`, `tests/scripts/**`, `AGENTS.md`, `package.json`) require full `bun run check` in their PR.

## Rules

- Edit only the write paths of your claimed card. For direct work with no card, edit only the files the task needs, unless the user says otherwise.
- Do not edit files under another active or parked claim unless the user says to go ahead. Tell the user about the overlap first.
- If a task needs shared area/file work and the card is not `integration: true`, stop and report a blocker unless the user says otherwise.
- Read `AGENTS.md`, your prompt (`docs/agents/prompts/account-agent.md` or `account-taskmaster.md`), your role file, `docs/agents/missions.md`, and run `bun run board roster`, `status` and `swarm` at task start.
- Post a board note at claim, at a major checkpoint, before submit and when blocked.
- Parked claim: if code is complete but the full check fails only in another active card, run `bun run board park <id> --agent <name> --note "<why + blocker>"`. The parked claim stays yours and blocks overlapping write paths. Submit when green. One active + one parked claim max.
- Agents run focused tests only. Taskmasters run focused tests + `bun run check:fast` for normal PRs and full `bun run check` for shared/hot/integration/board-tooling PRs, one at a time behind the check lock.
- When a card is done: report, then take the next highest-unlock ready card. Stop only when the ready queue is empty and no blocked card can be unlocked. Taskmasters keep the ready pool full.
- Browser tests: show the page in the side panel with the preview tools (`load_tools {group: "preview"}`), close the preview tab when done (see `docs/agent-protocol.md` section 13). Clean up every browser, preview and dev server you started. Never stop the shared dev server `http://127.0.0.1:5173/` or close tabs another chat opened.
