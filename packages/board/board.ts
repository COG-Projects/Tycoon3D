#!/usr/bin/env bun
// Tycoon 3D board CLI entry and public re-export facade for the board modules.
// Core policy lists live in packages/board/policy.ts; state lives in .agents/board/state.json.

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { cardSummary } from './queries';
import { cmdAccept, cmdChanges, cmdClose, cmdHandoff, cmdHeartbeat, cmdNote, cmdNow, cmdOpen, cmdRelease, cmdReopen, cmdReview, cmdSubmit } from './commands-core';
import { cmdAdd, cmdApprove, cmdDecline, cmdDismiss, cmdPropose, cmdSuggest } from './commands-authoring';
import { cmdClaim, cmdPark, formatNext, nextSelection } from './commands-next';
import { cmdRoster, cmdStatus, cmdSwarm, cmdVerify, cmdVerifyCardsOnly } from './views';
import { forwardCliToBroker } from './client';
import { BOARD_ROOT } from './root';
import { loadCards } from './cards';
import { makeCtx } from './types';
import { parseArgs } from './args';
import { assertStateFile, readStateFile, withLock } from './state';
import {
  FULL_CHECK_IS_AUTHORITATIVE,
  FULL_CHECK_ON_EVERY_PR,
  INTEGRATION_QUEUE_FILES,
  REQUIRED_CHECKS,
  SHARED_AREAS,
  SHARED_FILES,
  SLOW_TEST_FILES,
  SNAPSHOT_BRANCH,
  TOOLING_PATHS,
} from './policy';

export { ACCOUNT_GROUPS, ACCOUNTS, AGENT_IDS, LEGACY_AGENT_IDS, ROSTER_AGENTS, isKnownAgent, isLeadAgent, isLegacyAgent, isRosterAgent } from './roster';
export type { AccountGroup, RosterAgent } from './roster';
export { activityFor, simplifyCardTitle, simplifyText } from './board-activity';
export type { AgentActivity } from './board-activity';
export {
  FULL_CHECK_IS_AUTHORITATIVE,
  FULL_CHECK_ON_EVERY_PR,
  INTEGRATION_QUEUE_FILES,
  REQUIRED_CHECKS,
  SHARED_AREAS,
  SHARED_FILES,
  SLOW_TEST_FILES,
  SNAPSHOT_BRANCH,
  TOOLING_PATHS,
};
export { extractPrUrl, parseArgs } from './args';
export { cardReady, cardReadyIssues, coversIntegrationQueue, coversShared, isIntegrationCard, loadCards, parseCard, pathCovers, pathsOverlap } from './cards';
export { MAX_TEST_COMMAND_CHARS, MIN_CONTEXT_CHARS, MIN_CONTEXT_WORDS, cmdAdd, cmdApprove, cmdDecline, cmdDismiss, cmdPropose, cmdSuggest, defaultCardSummary, isTitleRepeatingText, titleSimilarity, titlesNearlySame, validateNewCardText } from './commands-authoring';
export { cmdAccept, cmdChanges, cmdClose, cmdHandoff, cmdHeartbeat, cmdNote, cmdNow, cmdOpen, cmdRelease, cmdReopen, cmdReview, cmdSubmit } from './commands-core';
export { ETA_MAX_MINUTES, ETA_MIN_MINUTES, cmdClaim, cmdNext, cmdPark, parseEtaMinutes } from './commands-next';
export { lockedTaskCards, pruneLive, releaseStale, reviewMarkerState } from './queries';
export { activeSlotEntries, pruneActiveSlots } from './slots';
export { isDeclinedProposal, isPendingProposal, isProposalCard, loadState } from './state';
export { ACTIVE_SLOT_LEASE_MS, CLAIM_LEASE_MS, DEFAULT_REQUIRED_EVIDENCE, HANDOFF_NOTE_MAX, HEAD_SHA_PATTERN, LANES, LIVE_LEASE_MS, LIVE_NOTE_MAX, LIVE_QUIET_MS, LOCK_STALE_MS, LOCK_WAIT_MS, PR_URL_PATTERN, REVIEW_MARKER_MS, STALL_MS, makeCtx } from './types';
export type { BoardNote, BoardState, Claim, Ctx, Decline, Flags, Handoff, HistoryEntry, LaneDef, LaneId, LiveEntry, LiveLine, ParsedArgs, Proposal, ReviewMarkerState, Status, Suggestion, TaskCard, TaskState } from './types';
export { validate, validateCardsOnly } from './validate';
export { cmdRoster, cmdStatus, cmdSwarm, cmdVerify, cmdVerifyCardsOnly } from './views';

const ROOT = BOARD_ROOT;

export function printHelp(): void {
  console.log(`Tycoon 3D board (v3, account model)

Usage:
  bun run board server [--port 5181] [--page-port 5180]
  bun run board roster [--json]
  bun run board swarm [--json]
  bun run board status [--json]
  bun run board open --agent <name> [--note "<short line>"]
  bun run board close --agent <name> [--force]
  bun run board next [--agent <name>] [--lane <lane>] [--stage <0-4>] [--limit <n>] [--json]
  bun run board claim <task-id> --agent <name> [--eta <minutes>]
  bun run board park <task-id> --agent <name> --note "<why>"
  bun run board submit <task-id> --agent <name> --note "<evidence>" --pr <url> --head-sha <sha> [--head-branch <branch>]
  bun run board note [<task-id>] --agent <name> --note "<text>"
  bun run board now --agent <name> --note "<short line>" [--card <ID>]
  bun run board now --agent <name> --clear
  bun run board now [--json]
  bun run board heartbeat --agent <name> [--note "<short line>"] [--card <ID>]
  bun run board accept <task-id> --agent <taskmaster> --note "<evidence>" --merge-commit <sha> --merged-at <iso>
  bun run board review <task-id> --agent <taskmaster> [--takeover]
  bun run board handoff --agent <slot> --note "<handoff>" [--card <ID>] | bun run board handoff --agent <slot> --clear
  bun run board changes <task-id> --agent <taskmaster> --note "<changes requested>"
  bun run board release <task-id> --agent <name> [--note <text>]
  bun run board reopen <task-id> --agent <name> --note "<why>"
  bun run board add --agent <taskmaster> --id <ID> --title <text> --stage <0-4> --lane <lane> --size S|M|L --deps "A,B" --write "path,path" --accept "check|check" --why "<why needed and current behaviour>" --test "<focused test command>" [--summary "<one line>"] [--out-of-scope "<text>"] [--integration]
  bun run board propose --agent <slot> --title "<text>" --lane <lane> --why "<why needed and current behaviour>" --test "<focused test command>" [--stage <0-4>] [--size S|M|L] [--write "a,b"] [--accept "check|check"] [--summary "<one line>"] [--out-of-scope "<text>"]
  bun run board suggest <task-id> --agent <slot> --note "<change>"
  bun run board dismiss <task-id> --agent <taskmaster> [--index <n>] [--note "<why>"]
  bun run board approve <task-id> --agent <taskmaster>
  bun run board decline <task-id> --agent <taskmaster> --note "<why>"
  bun run board verify [--json]
  bun run board cpu-watch --account b [--interval <seconds>] [--once]
  bun run board help

Account roster: 2 accounts x 7 slots (2 taskmasters + 5 agents).
Account A: taskmaster-a1, taskmaster-a2, agent-a1..agent-a5.
Account B: taskmaster-b1, taskmaster-b2, agent-b1..agent-b5.
Max 5 active chats per account. Open a slot before work, keep it fresh with
heartbeat, and close it when the chat ends. One chat = one main agent; only
read-only auditing subagents are allowed, and there are no separate lead rows.
New accounts are added in packages/board/roster.ts only.
Any current slot may claim any ready card. Card lanes are topic labels only.
Old 8-chat names (taskmaster-1..8, worker-1..24, lead-1..8, advisor,
worker-systems, worker-audio, worker-industry, worker-graphics, worker-fleet)
are history only: they can still be read in old state and notes, but they
cannot claim new cards or write new live lines. --lead and --chat are removed.

Flow: blocked -> ready -> claimed -> completed.
Card text for new cards (add and propose): --why must give real context that
is not missing, too short or only the title; --test must name the focused test
command. New card bodies have Summary, Context / Why, Scope, Acceptance checks,
Test command and optional Out of scope sections. \`board next\` shows a compact
context line and the acceptance checks for each ready card. Old cards without
these sections still load and work; \`board verify\` only warns about them.
Any current slot can propose new work with \`propose\`; a proposed card reuses
blocked status, carries a proposal flag (proposer, time, why), stays out of
next and ready/blocked counts, adds no unlocks, locks no write paths and cannot
be claimed. Propose checks the whole card pool first: if a card already covers
the same write paths, ID or a nearly same title, it creates nothing and offers
\`bun run board suggest <CARD-ID> --agent <slot> --note "<change>"\` instead.
\`suggest\` saves a suggestion with author and time on any open card and never
changes its status; taskmasters can dismiss a suggestion with \`dismiss\`.
Taskmasters approve a proposal with \`approve\` (lane prefix, deps and active
write-path overlap checked; flag cleared; ready or blocked from deps) or
reject it with \`decline --note\`; declined cards cannot be claimed or approved
and stay out of ready and blocked counts. Proposed and declined cards are not
mirrored to GitHub Issues.
Claim a card, edit only its write paths in your own checkout/branch, run
checks, then submit with evidence, the PR URL and the pushed head SHA. Submit
moves the card to in_review, clears the claim, keeps the write-path lock and
never unblocks dependents. A taskmaster lands the merged PR with card:land,
which accepts the card with merge proof and promotes rich dependents. Keep one
active claim plus at most one parked claim. File overlap locks still apply. A
claim with no note for 90 minutes is released by the board. A live line is 80
characters, one line, and expires after 15 minutes without a heartbeat. An open
slot expires after 30 minutes without any open/heartbeat/activity refresh.
Taskmasters handle integration, review, PR merge and conflicts first; when that
queue is empty they claim ready cards like agents.
\`bun run board roster\` lists the 14 slot names. \`bun run board swarm\` shows
account slots and what each agent is doing now.
State lives in .agents/board/state.json on the canonical main checkout. With
the board server running, CLI commands from any chat checkout forward to the
broker (POST http://127.0.0.1:5181/command) and the live board is at
http://127.0.0.1:5180/ with instant SSE updates.
Task cards in docs/backlog/ are read-only for agents.
The live page shows one CPU meter per account (PC). The broker samples PC 1
(Account A) itself; on PC 2 keep \`bun run board cpu-watch --account b\` running
to post PC 2 CPU to the broker over the LAN join token.`);
}

const outputBuffers = new WeakMap<object, string[]>();

function captureOutput(text: string): void {
  if (captureActive) {
    outputBuffers.get(captureActive)?.push(text);
    return;
  }
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

let captureActive: object | null = null;

/** Test helper: collect `next` output from `run` without redirecting console.log. */
export function withCapturedOutput<T extends object>(target: T, fn: () => void): string {
  const lines: string[] = [];
  outputBuffers.set(target, lines);
  const prev = captureActive;
  captureActive = target;
  try {
    fn();
  } finally {
    captureActive = prev;
  }
  return lines.join('');
}

export function run(
  root: string,
  argv: string[],
  options: { agent?: string; quiet?: boolean; now?: () => number } = {},
): number {
  const ctx = makeCtx(root, options.agent, options.now);
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return 0;
  }
  const { positional, flags } = parseArgs(rest);
  if (command === 'serve') {
    // The CLI entry handles `serve` before calling run(); callers of run() use `server` via the CLI too.
    throw new Error('Use `bun run board server --no-open` (or `bun run board:server`) to start the board broker and live page.');
  }
  if (command === 'roster') {
    cmdRoster(flags);
    return 0;
  }
  const cardsOnlyVerify = command === 'verify' && !!flags['cards-only'];
  if (!cardsOnlyVerify) assertStateFile(ctx);
  const cards = loadCards(ctx);
  if (cardsOnlyVerify) {
    const prevExitCode = process.exitCode;
    process.exitCode = 0;
    try {
      cmdVerifyCardsOnly(cards, flags);
      return process.exitCode ?? 0;
    } finally {
      process.exitCode = prevExitCode;
    }
  }
  let exitCode = 0;
  const prevExitCode = process.exitCode;
  process.exitCode = 0;
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  try {
    withLock(ctx, () => {
      const state = readStateFile(ctx, cards);
      switch (command) {
        case 'roster':
          cmdRoster(flags);
          break;
        case 'swarm':
          cmdSwarm(ctx, cards, state, flags);
          break;
        case 'next': {
          const result = nextSelection(cards, state, flags);
          const text = flags.json
            ? JSON.stringify(result.shown.map((card) => cardSummary(card, result.unlocks.get(card.id) ?? 0)), null, 2)
            : formatNext(result.ready, result.shown, result.unlocks, result.agent);
          captureOutput(text);
          break;
        }
        case 'open':
          cmdOpen(ctx, state, flags);
          break;
        case 'close':
          cmdClose(ctx, cards, state, flags);
          break;
        case 'claim':
          cmdClaim(ctx, cards, state, positional, flags);
          break;
        case 'park':
          cmdPark(ctx, cards, state, positional, flags);
          break;
        case 'submit':
          cmdSubmit(ctx, cards, state, positional, flags);
          break;
        case 'note':
          cmdNote(ctx, cards, state, positional, flags);
          break;
        case 'now':
          cmdNow(ctx, state, flags, cards);
          break;
        case 'heartbeat':
          cmdHeartbeat(ctx, cards, state, flags);
          break;
        case 'accept':
          cmdAccept(ctx, cards, state, positional, flags);
          break;
        case 'review':
          cmdReview(ctx, cards, state, positional, flags);
          break;
        case 'handoff':
          cmdHandoff(ctx, cards, state, flags);
          break;
        case 'changes':
          cmdChanges(ctx, cards, state, positional, flags);
          break;
        case 'release':
          cmdRelease(ctx, cards, state, positional, flags);
          break;
        case 'reopen':
          cmdReopen(ctx, cards, state, positional, flags);
          break;
        case 'add': {
          const id = cmdAdd(ctx, cards, state, flags);
          if (!options.quiet) {
            console.log(`Added ${id} to docs/backlog/${id}.md and the board.`);
            console.log('Run `bun run board verify` and mention the new card in your report.');
          }
          break;
        }
        case 'propose': {
          const id = cmdPropose(ctx, cards, state, flags);
          if (!options.quiet) {
            console.log(`Proposed ${id} in docs/backlog/${id}.md; it stays blocked until a taskmaster approves it.`);
            console.log(`Approve: bun run board approve ${id} --agent <taskmaster> | Decline: bun run board decline ${id} --agent <taskmaster> --note "<why>"`);
          }
          break;
        }
        case 'suggest':
          cmdSuggest(ctx, cards, state, positional, flags);
          break;
        case 'dismiss':
          cmdDismiss(ctx, cards, state, positional, flags);
          break;
        case 'approve':
          cmdApprove(ctx, cards, state, positional, flags);
          break;
        case 'decline':
          cmdDecline(ctx, cards, state, positional, flags);
          break;
        case 'status':
          cmdStatus(cards, state, flags);
          break;
        case 'verify':
          cmdVerify(cards, state, flags);
          break;
        default:
          throw new Error(`Unknown command: ${command}. Run \`bun run board help\`.`);
      }
    });
    exitCode = process.exitCode ?? 0;
  } finally {
    process.exitCode = prevExitCode;
  }
  return exitCode;
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  try {
    const argv = process.argv.slice(2);
    if (argv[0] === 'serve') {
      const { runBoardPageCli } = await import('./board-page');
      const code = await runBoardPageCli(argv.slice(1));
      if (code !== 0) process.exit(code);
    } else if (argv[0] === 'server') {
      const { runBoardBrokerCli } = await import('./board-server');
      const code = await runBoardBrokerCli(argv.slice(1));
      if (code !== 0) process.exit(code);
    } else if (argv[0] === 'cpu-watch') {
      const { runCpuWatchCli } = await import('./cpu-monitor');
      const code = await runCpuWatchCli(argv.slice(1));
      if (code !== 0) process.exit(code);
    } else {
      const cliRoot = (process.env.TYCOON_BOARD_ROOT ?? '').trim() || ROOT;
      const forwarded = await forwardCliToBroker(cliRoot, argv);
      if (forwarded) {
        if (forwarded.stdout) process.stdout.write(forwarded.stdout);
        if (forwarded.stderr) process.stderr.write(forwarded.stderr);
        process.exit(forwarded.code);
      }
      const code = run(cliRoot, argv);
      process.exit(code);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}
