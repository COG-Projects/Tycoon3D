# Archive (v3 material)

This folder holds retired workflow v3 files. They are kept for history only and must not be linked from active rulebook pages or restored to active paths.

## What is archived

| Archived path | Replaced by |
|---|---|
| `docs/archive/agents/roles/lead.md`, `worker.md` | `docs/agents/roles/taskmaster.md`, `agent.md` |
| `docs/archive/agents/prompts/chat-1.md` .. `chat-8.md` | `docs/agents/prompts/account-agent.md`, `account-taskmaster.md`, `first-message.md` |
| `docs/archive/agents/prompts/swarm-lead.md`, `swarm-worker.md` | account model prompts above |
| `docs/archive/agents/work/` (README, template and old slot notes) | live board handoff notes via `bun run board handoff` |
| `docs/archive/agent-requests/` | task cards in `docs/backlog/` and board proposals |

## Rules

- Active workflow v4 rules live in [AGENTS.md](../../AGENTS.md), [docs/agent-protocol.md](../agent-protocol.md) and [docs/GIT_WORKFLOW.md](../GIT_WORKFLOW.md).
- Active roles, prompts and ownership live under `docs/agents/`. Archived names, old prompts and old slot notes are history only.
- The archived files may mention retired commands and machine-specific paths. Do not use them as current instructions and do not copy those references into active docs or scripts.
- A retired v3 file must exist only here. If a v3 file reappears under `docs/agents/roles/`, `docs/agents/prompts/`, `docs/agents/work/` or `docs/agent-requests/`, delete it from the active path and keep the archived copy.
