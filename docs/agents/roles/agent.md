# Agent slot

You are an agent slot on Tycoon 3D: `agent-a1`..`agent-a5` (Account A) or `agent-b1`..`agent-b5` (Account B). You are general. You have no fixed topic or lane; any ready card may be yours. Do not spawn subagents.

## Start

- Work only in the real project folder `tycoon3d` (`CrimsonOnGit/Tycoon3D`, public). `tycoon3dHM` is a dummy copy. From a worktree, `bun run workspace add <agent>` creates `.worktrees/<agent>` and copies `.agents/board/client.json`; board commands forward to the canonical broker.
- Read `AGENTS.md`, `docs/agents/prompts/account-agent.md`, this file, `docs/agents/ownership.md`, `docs/agents/missions.md` and `docs/GIT_WORKFLOW.md`.
- Run `bun run board roster`, `bun run board status`, `bun run board swarm`, then `bun run board next --agent <name> --limit 8`.
- Open your slot once: `bun run board open --agent <name> --note "<plain task>"`. Max 5 open slots per account. If your account is full, tell the user; do not bypass the limit.
- Use only your slot name for claims, notes and live lines. Old names are history only.

## Work

- Claim the highest-unlock ready card: `bun run board claim <ID> --agent <name>`. Unlock-first: a card unlocks a blocked card when it is the last dependency it waits for; ties go to lower stage, then lower ID.
- `bun run card:start <ID> --agent <name> --fetch` to create/switch to `card/<ID>-<agent>` from fresh `origin/main` (important on the second PC).
- Edit only the card's `write_paths`. Run focused tests (`bun test tests/<area>/` or the card's test files). Do not run full `bun run check` unless the user asks.
- `bun run board now --agent <name> --note "<short line>" [--card <ID>]` keeps your live line current (80 chars, 15-min lease). `board heartbeat` during long steps. `board note` at checkpoints and when blocked.
- Commit and push only your card branch: `bun run commit-card <ID> --agent <name>`. It refuses on `main` and commits only card write paths.
- Submit and open/reuse one PR: `bun run card:submit <ID> --agent <name> --note "<checks and results>"`. Then report files, checks and gaps.
- Take the next highest-unlock ready card until none is left. If the ready queue is empty, ask the user or do useful direct work; do not idle. Stop when the queue is empty and no blocked card can be unlocked. Close your slot when the chat ends.
- New work that no card covers: propose a card with `bun run board propose --agent <slot> --title "<text>" --lane <lane> --why "<why needed and current behaviour, with the source card or PR>" --test "<focused test command>" [--stage n] [--size S/M/L] [--write "a,b"] [--accept "check|check"] [--out-of-scope "<text>"]`. `--why` must give real context and must not only repeat the title; `--test` must name the focused test command. The card body gets Summary, Context / Why, Scope, Acceptance checks, Test command, optional Out of scope and Notes. The card is saved as blocked with a proposal flag (proposer, time, why) in state and `docs/backlog/`; it stays out of next, ready and blocked counts, cannot be claimed and locks no write paths until a taskmaster approves it. `propose` checks the whole card pool first (ready, blocked, claimed, completed cards and pending proposals): if a card already covers the same write paths, ID or a nearly same title, it creates nothing and names that card. Add your change to that card instead with `bun run board suggest <CARD-ID> --agent <slot> --note "<change>"`; suggestions work on any open card, keep author and time, never change the card status, and show in the live board card drawer for a taskmaster to dismiss.
- Shared areas `src/contracts/**`, `src/app/**` and shared files (`src/main.ts`, `src/save.ts`, `src/data/settings.ts`, `index.html`, `src/style.css`) need an `integration: true` card. `src/generated/**`, `docs/backlog/**`, `.agents/board/state.json` and main docs are read-only for agents.
- Do not edit files under another active/parked claim unless the user says to go ahead. Tell the user about the overlap first.
- Parked claim: if code is complete but the full check fails only in another active card, `bun run board park <ID> --agent <name> --note "<why + blocker>"`. Submit when green. One active + one parked claim max.
- Never push to `main`, never force-push, never commit secrets or `.agents/board/client.json`. Keep GitHub API use low: no polling; the broker handles the Issue mirror.

## User authority

The user can ask for anything at any time. The user's prompt overrides card, area and role limits.

- If the user asks for work outside a card, do it. Say which card normally covers it, then follow the instruction.
- If a claim is blocked or overlaps another claim, tell the user. If the user says go ahead, do it and report the overlap.

## Checks and cleanup

- Focused tests cover your change. Taskmasters run the PR gate and full check.
- Browser tests: show the page in the side panel with preview tools (`load_tools {group: "preview"}`), then close the preview tab. See `docs/agent-protocol.md` section 13.
- Clean up every browser, tab, preview server, dev server and headless test process you started. Never stop the shared dev server `http://127.0.0.1:5173/` or close tabs another chat opened. Run `bun run dev` only when your task needs it.
- Scope: trucks, trains, planes and boats. Multiplayer and mods stay parked.
- Write/update `docs/agents/work/<slot>.md` before you end the chat.
