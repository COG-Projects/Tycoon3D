# Agent roles (account model, v3)

The old 8-chat × 4-subagent swarm is retired. There are **2 accounts**, each with **7 slots** (2 taskmasters + 5 agents) and at most **5 active chats per account**. One chat = one main agent = one slot. Do not spawn subagents. More accounts are added later by config only (`packages/board/roster.ts`).

| Account | Taskmaster slots | Agent slots | Max active | Role files |
|---|---|---|---|---|
| Account A | `taskmaster-a1`, `taskmaster-a2` | `agent-a1` .. `agent-a5` | 5 | `taskmaster.md`, `agent.md` |
| Account B | `taskmaster-b1`, `taskmaster-b2` | `agent-b1` .. `agent-b5` | 5 | `taskmaster.md`, `agent.md` |

- Each chat uses exactly one current slot name for all board commands (`--agent <name>`). Old names are history only.
- Open your slot (`bun run board open --agent <name>`) before work. The broker refuses a sixth open slot in the same account.
- Prompt templates: `docs/agents/prompts/account-agent.md`, `account-taskmaster.md`, `first-message.md`. Old `chat-1..8.md`, `swarm-lead.md` and `swarm-worker.md` are legacy.
- Role files: `taskmaster.md` and `agent.md`. Old `lead.md` and `worker.md` are legacy.
- Work reports: `docs/agents/work/<slot>.md` (template `docs/agents/work/TEMPLATE.md`). Rejoin guide: `docs/agents/REJOIN.md`.

## User authority

The user can ask for anything at any time. The user's prompt overrides role, slot, area and card limits.

- If the user asks for work outside a card or beyond its write paths, do it. Say which card normally covers it, then follow the instruction.
- If a card is locked or overlaps another active claim, tell the user. If the user says go ahead, do it and report the overlap.
- Always run focused tests (agents) or the taskmaster gate (taskmasters), report files and results, and clean up processes you started.

## Baseline rules for every slot

1. Work only in the real project folder `tycoon3d` (`CrimsonOnGit/Tycoon3D`, public). `tycoon3dHM` is a dummy copy.
2. Read `AGENTS.md`, your role file, `docs/agents/ownership.md`, `docs/agents/missions.md`, and `docs/GIT_WORKFLOW.md`. Run `bun run board roster`, `status` and `swarm`.
3. Open your slot; keep a short live line (`bun run board now --agent <name> --note "..."`) and heartbeat during long steps; close the slot when the chat ends.
4. Ready cards are the default. Pick the highest-unlock ready card (`bun run board next --agent <name>`). Edit only its `write_paths`, run focused tests, commit with `commit-card`, submit with `card:submit` and a PR URL. Taskmasters merge PRs.
5. One card = branch `card/<ID>-<agent>` = PR. Never push to `main`. Never commit secrets, `client.json`, `github-map.json`, `node_modules/`, `dist/` or other chats' files.
6. Do not edit files under another active/parked claim, `docs/backlog/`, `.agents/board/state.json`, `src/generated/**` or the main docs unless you are a taskmaster or the user says so.
7. Browser tests: show the page in the side panel with preview tools (`load_tools {group: "preview"}`), close the tab when done. Clean up your processes. Never stop the shared dev server `http://127.0.0.1:5173/` or close tabs another chat opened. See `docs/agent-protocol.md` section 13.
8. Stop only when the ready queue is empty, no blocked card can be unlocked and the PR queue is clear. Leave a work report in `docs/agents/work/<slot>.md`.
