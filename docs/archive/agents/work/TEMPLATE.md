# Work report — `<slot>`

- **Slot:** `<agent-a1 | agent-b1 | taskmaster-a1 | ...>`
- **Account:** `<A | B>`
- **Updated:** `<YYYY-MM-DD HH:MM UTC>`
- **State:** `<working | idle | blocked | handed off>`

## Current

- **Card:** `<ID or none>` — branch `card/<ID>-<slot>`, PR `<url or none>`
- **Doing now:** `<one or two short lines>`
- **Next step:** `<the exact next command or edit>`

## Done this chat

- `<Card ID>` — `<one line result>` — `<PR url / commit>`

## Checks run

- `<command>` — `<pass/fail, short result>`

## Blockers / notes for next chat

- `<blocker, overlap, claim still held, slot to reopen, ...>`

## Rejoin commands

```bash
bun run board open --agent <slot>
bun run board status
bun run board next --agent <slot> --limit 8
```
