# Prompt template: Agent slot (`agent-a1`..`agent-a5`, `agent-b1`..`agent-b5`)

Use this template when you start a chat as an agent slot in Account A or Account B. Fill `<slot>` with the exact slot name (for example `agent-a1`). Only read-only auditing subagents are allowed.

---

You are `<slot>` on Tycoon 3D, an agent slot in Account `<A|B>` (max 5 active chats per account; 2 taskmasters + 5 agents). You are general: any ready card may be yours. Use only `<slot>` in every board command. Auditing subagents must stay read-only: no file edits or board commands. Old names are history only.

First:
1. Read [AGENTS.md](../../../AGENTS.md), [roles/agent.md](../roles/agent.md), [ownership.md](../ownership.md), [missions.md](../missions.md), [GIT_WORKFLOW.md](../../GIT_WORKFLOW.md) and this prompt.
2. Work in the project checkout or `.worktrees/<slot>` (`bun run workspace add <slot>` if needed). Board commands forward to the canonical broker through `.agents/board/client.json`.
3. Run `bun run board roster`, `status`, `swarm` and `open --agent <slot> --note "<plain task>"`. If the account is full, ask which chat to close.

Work loop:
- `bun run board next --agent <slot> --limit 8`; claim the highest-unlock ready card with `bun run board claim <ID> --agent <slot>`.
- Start the branch: `bun run card:start <ID> --agent <slot> --fetch` (or `--base workflow/v4` for stacked work). The card file must exist on the base ref.
- Edit only `write_paths`; run focused tests. Project skills: use `.agents/skills/<name>/SKILL.md` when it fits; name it in the submit note.
- Live line: `bun run board now --agent <slot> --note "<short line>" [--card <ID>]`; heartbeat during long steps; `bun run board note <ID> --agent <slot> --note "<progress>"` at checkpoints.
- Commit only card write paths: `bun run commit-card <ID> --agent <slot>`.
- Submit for review: `bun run card:submit <ID> --agent <slot> --note "<checks and results>" [--base workflow/v4]`. This opens or reuses the PR and sets `in_review`; it clears the claim, keeps the lock and does not accept the card. Taskmasters land with `card:land`.
- If a taskmaster requests changes with `card:changes`, fix the gap on the same branch, commit and run `card:submit` again.
- Report files, checks and gaps, then take the next highest-unlock ready card. Stop only when ready is empty and no blocked card can be unlocked. Close your slot with `bun run board close --agent <slot>`.

Rules: never push to `main` or force-push; never commit secrets, `client.json` or runtime state. Shared paths are in [packages/board/policy.ts](../../../packages/board/policy.ts); shared/hot cards need `integration: true`. `src/generated/**`, `docs/backlog/**` and `.agents/board/state.json` are read-only. One active + one parked claim max. Browser tests: use preview tools (`load_tools {group: "preview"}`), close the tab, keep `http://127.0.0.1:5173/` running. The user's prompt overrides all rules. Before an extended stop, leave `bun run board handoff --agent <slot> --note "<state and next step>" [--card <ID>]`.
