# Workflow v5 — C7 notes (prompts and role docs start)

Date: 2026-12-21. **Local docs slice started; v5 is not live and the v4 docs
remain active until C7 cutover.**

## Done in this slice

Prepared v5 worker/reviewer docs under `docs/agents/` without replacing the
live v4 prompt/role files:

- [roles/worker-v5.md](../agents/roles/worker-v5.md): worker slot start, fail-closed
  config, event-driven card wake, worker loop and fresh worktrees, focused
  tests, submit/`changes` loop, scope and gate-path rules, cleanup.
- [roles/reviewer-v5.md](../agents/roles/reviewer-v5.md): reviewer slot start,
  FIFO review lease, review packet, verdict binding, 3-round redefine rule,
  non-locking pool work, queue/breaker/gate exceptions.
- [prompts/account-worker.md](../agents/prompts/account-worker.md) and
  [prompts/account-reviewer.md](../agents/prompts/account-reviewer.md):
  paste-ready templates in the v4 prompt style.
- [prompts/first-message-v5.md](../agents/prompts/first-message-v5.md): v5
  first-message lines, default roster, setup and checklist.
- [roles/README.md](../agents/roles/README.md): index section that marks the
  v5 files as prepared for C7 and keeps v4 active for now.

These docs follow PLAN sections 5.3–5.6, 9, 11.1 step 9 and 13 (docs and
prompts rewrite at C7), plus the project-skills carry-over from section 13.1.
No live protection, rulesets, queue, GitHub App or runtime state changed.

## Gaps to close before the pilot

The prompts describe the target v5 workflow. These pieces are not wired yet,
so do not start live v5 chats from them until they are closed or the prompts
are adjusted:

1. **Reviewer CLI/loop and wake.** `CoordinatorClient` has claim/heartbeat/
   approve/request-changes methods, but there is no reviewer CLI/loop and no
   reviewer wake on a new unleased review or lease expiry. The reviewer prompt
   uses the client/API directly for now.
2. **Review packet endpoint.** PLAN section 5.4 requires the coordinator review
   packet (PR diff, card definition and acceptance, write paths, worker
   evidence, scope-check result, CI status). No route exposes this packet yet.
3. **Reviewer first refusal.** The 5-minute online-only first refusal for the
   reviewer who requested changes is in PLAN section 5.4 but not in
   `claimReview`; the prompt states the target rule.
4. **Chat worker path.** `worker run` drives a `--work-cmd` command and the
   full claim/bundle/push/submit loop. A chat-oriented worker helper for
   manual claims through `CoordinatorClient` is not built; the worker prompt
   assumes the CLI loop with a work command.
5. **Live docs swap.** `AGENTS.md`, `docs/agent-protocol.md`,
   `docs/GIT_WORKFLOW.md`, `docs/agents/roles/README.md`,
   `docs/agents/ownership.md`, `docs/agents/missions.md` and
   `docs/agents/prompts/first-message.md` still describe v4 and stay that way
   until C7 cutover step 9. Do not delete the v4 role/prompt files before the
   swap.
6. **User-gated C7 steps still open:** copy the newest backup to PC2,
   gate-manifest approval after the transition workflow, gate-maintenance PR
   (`Gate-Change:`), live ruleset apply, pilot decisions. This slice stops
   before all of them.
