// `board next`, claim, park and ETA handling.

import { isKnownAgent, isLeadAgent, isRosterAgent } from './roster';
import { activeTaskCards, cardSummary, compareByUnlock, findClaimConflict, lockedTaskCards, unlockCounts } from './queries';
import { isDeclinedProposal, isPendingProposal, isProposalCard, writeState } from './state';
import { clearCardLiveLine } from './commands-core';
import { clearLiveLine, recordActivity } from './slots';
import { cardReady, cardReadyIssues, isIntegrationCard } from './cards';
import { LANE_BY_ID, nowIso } from './types';
import { requireAgent, requireKnownAgent } from './args';
import { simplifyCardTitle, simplifyText } from './board-activity';
import type { BoardState, Ctx, Flags, TaskCard } from './types';

export function compactText(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 3).trimEnd()}...` : flat;
}

export function compactAcceptance(card: TaskCard, max = 200): string {
  const checks = card.acceptance.map((check) => check.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (checks.length === 0) return '(none recorded)';
  const shown = checks.length <= 2 ? checks.join(' | ') : `${checks.slice(0, 2).join(' | ')} (+${checks.length - 2} more)`;
  return compactText(shown, max);
}

/** Shared card list lines for `board next` and the captured-output next view. */
export function cardListLines(card: TaskCard, unlocks: Map<string, number>): string[] {
  return [
    `${card.id}  ${card.title}`,
    `  stage ${card.stage} | ${card.lane} | size ${card.size}${isIntegrationCard(card) ? ' | integration/queue' : ''}`,
    `  unlocks: ${unlocks.get(card.id) ?? 0} card(s) when completed`,
    ...(card.deps.length > 0 ? [`  deps: ${card.deps.join(', ')}`] : []),
    `  write paths: ${card.writePaths.join(', ')}`,
    `  context: ${card.context ? compactText(card.context, 160) : '(none recorded)'}`,
    `  acceptance: ${compactAcceptance(card)}`,
  ];
}

export function formatNext(ready: TaskCard[], shown: TaskCard[], unlocks: Map<string, number>, agent = ''): string {
  if (shown.length === 0) {
    if (ready.length === 0) {
      return 'No ready card is claimable right now. Wait for dependencies or active claims to clear; do not claim blocked cards.\n';
    }
    return 'No ready tasks match. Run `bun run board status` or `bun run board verify`.\n';
  }
  const lines: string[] = [];
  const header = agent
    ? `Ready tasks (${shown.length} of ${ready.length} claimable for ${agent}; any roster agent may claim any ready card):`
    : `Ready tasks (${shown.length} of ${ready.length} claimable; any roster agent may claim any ready card):`;
  lines.push(header);
  for (const card of shown) {
    lines.push('');
    lines.push(...cardListLines(card, unlocks));
  }
  lines.push('', 'Claim one with: bun run board claim <task-id> --agent <name>');
  return `${lines.join('\n')}\n`;
}

export function nextSelection(cards: TaskCard[], state: BoardState, flags: Flags): { ready: TaskCard[]; shown: TaskCard[]; unlocks: Map<string, number>; agent: string } {
  const lane = typeof flags.lane === 'string' ? flags.lane : null;
  const stage = flags.stage !== undefined ? Number(flags.stage) : null;
  const limit = flags.limit !== undefined ? Math.max(1, Number(flags.limit)) : 5;
  const agent = typeof flags.agent === 'string' ? flags.agent.trim() : '';
  if (lane && !LANE_BY_ID.has(lane)) throw new Error(`Unknown lane: ${lane}`);
  if (stage !== null && (!Number.isInteger(stage) || stage < 0 || stage > 4)) {
    throw new Error('--stage must be 0, 1, 2, 3, or 4.');
  }
  if (!Number.isFinite(limit)) throw new Error('--limit must be a number.');
  if (agent) {
    if (!isKnownAgent(agent)) {
      throw new Error(`Unknown agent: ${agent}. Use a roster name such as agent-a1 or taskmaster-a1.`);
    }
    if (isLeadAgent(agent)) {
      throw new Error(`${agent} is an old lead name and cannot claim cards. Use your account slot name such as agent-a1.`);
    }
    if (!isRosterAgent(agent)) {
      throw new Error(`${agent} is a legacy history-only name and cannot claim new cards. Use a current slot name such as agent-a1 or taskmaster-a1.`);
    }
  }
  const active = lockedTaskCards(cards, state);
  const unlocks = unlockCounts(cards, state);
  const base = cards
    .filter((card) => {
      const task = state.tasks[card.id];
      if (task?.status !== 'ready' || isProposalCard(task)) return false;
      if (!cardReady(card)) return false;
      if (lane && card.lane !== lane) return false;
      if (stage !== null && card.stage !== stage) return false;
      return findClaimConflict(card, active) === null;
    })
    .sort((a, b) => compareByUnlock(a, b, unlocks));
  return { ready: base, shown: base.slice(0, limit), unlocks, agent };
}

export function printCardList(shown: TaskCard[], unlocks: Map<string, number>): void {
  for (const card of shown) {
    console.log('');
    for (const line of cardListLines(card, unlocks)) console.log(line);
  }
}

export function cmdNext(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): void {
  const { ready, shown, unlocks, agent } = nextSelection(cards, state, flags);
  if (flags.json) {
    console.log(JSON.stringify(shown.map((card) => cardSummary(card, unlocks.get(card.id) ?? 0)), null, 2));
    return;
  }
  if (shown.length === 0) {
    console.log('No ready card is claimable right now. Wait for dependencies or active claims to clear; do not claim blocked cards.');
    return;
  }
  const header = agent
    ? `Ready tasks (${shown.length} of ${ready.length} claimable for ${agent}; any roster agent may claim any ready card):`
    : `Ready tasks (${shown.length} of ${ready.length} claimable; any roster agent may claim any ready card):`;
  console.log(header);
  printCardList(shown, unlocks);
  console.log('');
  console.log('Claim one with: bun run board claim <task-id> --agent <name>');
}

export const ETA_MIN_MINUTES = 1;
export const ETA_MAX_MINUTES = 240;

/** Parse the optional claim-time --eta flag: a whole number of minutes from 1 to 240. */
export function parseEtaMinutes(raw: string | boolean | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(text)) {
    throw new Error('--eta must be a whole number of minutes from 1 to 240, for example --eta 15.');
  }
  const minutes = Number(text);
  if (!Number.isInteger(minutes) || minutes < ETA_MIN_MINUTES || minutes > ETA_MAX_MINUTES) {
    throw new Error('--eta must be a whole number of minutes from 1 to 240, for example --eta 15.');
  }
  return minutes;
}

export function cmdClaim(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board claim <task-id> --agent <name> [--eta <minutes>]');
  const agent = requireAgent(ctx, flags);
  if (!isKnownAgent(agent)) {
    throw new Error(`Unknown agent: ${agent}. Use a roster name such as agent-a1 or taskmaster-a1.`);
  }
  if (isLeadAgent(agent)) {
    throw new Error(`${agent} is an old lead name and cannot claim cards. Use your account slot name such as agent-a1.`);
  }
  if (!isRosterAgent(agent)) {
    throw new Error(`${agent} is a legacy history-only name and cannot claim new cards. Use a current slot name such as agent-a1 or taskmaster-a1.`);
  }
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);

  if (isDeclinedProposal(task)) throw new Error(`Task ${id} is a declined proposal and cannot be claimed.`);
  if (isPendingProposal(task)) {
    throw new Error(`Task ${id} is a pending proposal and cannot be claimed. A taskmaster must approve it first: bun run board approve ${id} --agent taskmaster-a1`);
  }
  if (task.status === 'blocked') {
    const unmet = card.deps.filter((depId) => state.tasks[depId]?.status !== 'accepted');
    if (unmet.length > 0) throw new Error(`Task ${id} is blocked by: ${unmet.join(', ')}`);
    if (!cardReady(card)) throw new Error(`Task ${id} is blocked and needs refinement: ${cardReadyIssues(card).join('; ')}`);
    throw new Error(`Task ${id} is blocked.`);
  }
  if (task.status === 'claimed') throw new Error(`Task ${id} is already claimed by ${task.claim?.agent ?? 'unknown'}.`);
  if (task.status === 'accepted') throw new Error(`Task ${id} is already completed.`);
  if (task.status === 'in_review') throw new Error(`Task ${id} is in review and cannot be claimed.`);
  if (task.status !== 'ready') throw new Error(`Task ${id} is ${task.status}, not ready.`);

  const unmet = card.deps.filter((depId) => state.tasks[depId]?.status !== 'accepted');
  if (unmet.length > 0) throw new Error(`Task ${id} has unmet dependencies: ${unmet.join(', ')}`);

  const active = activeTaskCards(cards, state);
  const locked = lockedTaskCards(cards, state);

  const held = active.filter(
    (item) => state.tasks[item.id]?.claim?.agent === agent && state.tasks[item.id]?.claim?.parked !== true,
  );
  if (held.length > 0) throw new Error(`Agent ${agent} already holds ${held[0].id}. Submit, park or release it first.`);

  const conflict = findClaimConflict(card, locked);
  if (conflict) throw new Error(`Write path overlap with active task ${conflict.other.id}: ${conflict.pa} vs ${conflict.pb}`);

  const etaMinutes = parseEtaMinutes(flags.eta as string | boolean | undefined);
  const at = nowIso(ctx);
  task.status = 'claimed';
  task.claim = etaMinutes === undefined ? { agent, at } : { agent, at, etaMinutes };
  task.history.push({ at, event: 'claimed', agent });
  // Starting card work replaces any special-task live line for this agent.
  clearLiveLine(state, agent);
  recordActivity(state, agent, at, 'claimed', simplifyCardTitle(card.title), id, card.title);
  writeState(ctx, state);

  console.log(`Claimed ${id} for ${agent}.`);
  console.log(`Topic label: ${card.lane} (any roster agent may claim any ready card).`);
  console.log(`Title: ${card.title}`);
  if (etaMinutes !== undefined) console.log(`ETA: ~${etaMinutes}m (rough claim-time estimate).`);
  console.log(`Write paths (edit only these): ${card.writePaths.join(', ')}`);
  console.log('Acceptance checks:');
  for (const check of card.acceptance) console.log(`  - ${check}`);
  console.log('Run `bun run check` and the focused tests before you submit.');
  console.log(`When done: bun run card:submit ${id} --agent ${agent} --note "bun run check pass; <focused tests>"`);
}

export function cmdPark(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board park <task-id> --agent <name> --note "<why>"');
  const agent = requireKnownAgent(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status !== 'claimed') throw new Error(`Task ${id} is ${task.status}; only claimed tasks can be parked.`);
  if (task.claim?.agent !== agent) throw new Error(`Task ${id} is claimed by ${task.claim?.agent ?? 'unknown'}, not ${agent}.`);
  if (task.claim.parked) throw new Error(`Task ${id} is already parked for ${agent}.`);
  const otherParked = cards.find(
    (other) =>
      other.id !== id &&
      state.tasks[other.id]?.status === 'claimed' &&
      state.tasks[other.id]?.claim?.agent === agent &&
      state.tasks[other.id]?.claim?.parked === true,
  );
  if (otherParked) throw new Error(`Agent ${agent} already holds parked ${otherParked.id}. Submit or release it first.`);
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Park needs a reason: use --note "<why, for example: check fails only in another claim>".');
  const at = nowIso(ctx);
  task.claim.parked = true;
  task.claim.at = at;
  task.history.push({ at, event: 'parked', agent, note });
  recordActivity(state, agent, at, 'parked', simplifyText(`Paused: ${note}`), id, card.title);
  clearCardLiveLine(cards, state, agent, id);
  writeState(ctx, state);
  console.log(`Parked ${id} for ${agent}. The claim stays yours and still blocks overlapping write paths.`);
  console.log('You may hold one active claim plus this parked claim. Report and stop; submit the parked card when check is green.');
  console.log(`Submit ${id} when bun run check is green: bun run board submit ${id} --agent ${agent} --note "<evidence>"`);
}
