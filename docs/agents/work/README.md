# Work reports

One short report per chat slot, named `docs/agents/work/<slot>.md` (for example `agent-a1.md`, `taskmaster-b2.md`). Copy `TEMPLATE.md` when you start a chat, update it at checkpoints, and fill it in before the chat ends. These reports let a new chat on the same slot, or the other account, re-enter in seconds after a reset or switch.

- Keep it short: current card, branch/PR, doing now, next step, checks, blockers and rejoin commands.
- Never put secrets, tokens or private keys in a report.
- The live board (`bun run board swarm`, `http://127.0.0.1:5180/`) and GitHub PRs remain the source of truth; the report is a pointer.
- Reports are history; commit them only through a taskmaster docs PR or as part of a card that lists the file in `write_paths`. Do not stage other chats' reports.
