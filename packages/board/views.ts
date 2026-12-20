// Status, roster, swarm and verify output.

import { ACCOUNT_GROUPS, ACCOUNTS, AGENT_IDS, LEGACY_AGENT_IDS, ROSTER_AGENTS } from './roster';
import { activeClaims, activeTaskCards, compareByUnlock, findClaimConflict, lastActivityMs, lockedTaskCards, needsRefinementCards, proposalCounts, reviewMarkerState, statusCounts, unlockCounts } from './queries';
import { activeSlotEntries, liveEntries, liveStartedIso, liveUpdatedIso } from './slots';
import { activityFor, simplifyCardTitle } from './board-activity';
import { isPendingProposal, isProposalCard } from './state';
import { isIntegrationCard } from './cards';
import { LANES, LIVE_LEASE_MS, LIVE_QUIET_MS, STALL_MS, STATUSES } from './types';
import { validate, validateCardsOnly } from './validate';
import type { BoardState, Ctx, Flags, LiveEntry, Status, TaskCard } from './types';

export function cmdStatus(cards: TaskCard[], state: BoardState, flags: Flags): void {
  const counts = statusCounts(cards, state);
  const proposalTotals = proposalCounts(cards, state);
  const planned = cards.filter((card) => card.planned).length;
  const extra = cards.length - planned;
  const byStage: Record<number, Record<Status, number>> = {};
  for (let stage = 0; stage <= 4; stage++) {
    byStage[stage] = { blocked: 0, ready: 0, claimed: 0, in_review: 0, accepted: 0 };
    for (const card of cards) {
      if (card.stage !== stage) continue;
      const task = state.tasks[card.id];
      if (!task || isProposalCard(task)) continue;
      const status = task.status;
      if (status && (STATUSES as readonly string[]).includes(status)) byStage[stage][status]++;
    }
  }
  const byLane: Record<string, Record<Status, number>> = {};
  for (const lane of LANES) {
    byLane[lane.id] = { blocked: 0, ready: 0, claimed: 0, in_review: 0, accepted: 0 };
    for (const card of cards) {
      if (card.lane !== lane.id) continue;
      const task = state.tasks[card.id];
      if (!task || isProposalCard(task)) continue;
      const status = task.status;
      if (status && (STATUSES as readonly string[]).includes(status)) byLane[lane.id][status]++;
    }
  }
  const active = activeClaims(cards, state);
  const activeCards = activeTaskCards(cards, state);
  const lockedCards = lockedTaskCards(cards, state);
  const unlocks = unlockCounts(cards, state);
  const readyCards = cards
    .filter((card) => state.tasks[card.id]?.status === 'ready')
    .sort((a, b) => compareByUnlock(a, b, unlocks));
  const claimable = readyCards.filter((card) => findClaimConflict(card, lockedCards) === null);
  const inReview = cards
    .filter((card) => state.tasks[card.id]?.status === 'in_review')
    .sort((a, b) => (state.tasks[a.id]?.submittedAt ?? '').localeCompare(state.tasks[b.id]?.submittedAt ?? '') || a.id.localeCompare(b.id));
  const claimableIds = claimable.map((card) => card.id);
  const readyByAgent: Record<string, string[]> = {};
  for (const agent of AGENT_IDS) readyByAgent[agent] = [...claimableIds];
  const ready = readyCards.map((card) => card.id);
  const checkins = state.notes.slice(-10);
  const needsRefinement = needsRefinementCards(cards, state).map((card) => card.id);

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          planned,
          extra,
          total: cards.length,
          counts,
          proposed: proposalTotals.proposed,
          declined: proposalTotals.declined,
          byStage,
          byLane,
          activeClaims: active,
          live: liveEntries(state),
          activity: state.activity ?? {},
          inReview: inReview.map((card) => ({
            id: card.id,
            title: card.title,
            submittedAt: state.tasks[card.id]?.submittedAt ?? null,
            submittedBy: state.tasks[card.id]?.submittedBy ?? null,
            prUrl: state.tasks[card.id]?.prUrl ?? null,
            headSha: state.tasks[card.id]?.headSha ?? null,
            reviewRound: state.tasks[card.id]?.reviewRound ?? 0,
            reviewingBy: state.tasks[card.id]?.reviewingBy ?? null,
            reviewState: reviewMarkerState(state.tasks[card.id], state, Date.now()),
          })),
          handoffs: state.handoffs ?? {},
          readyByAgent,
          ready,
          needsRefinement,
          unlocks: Object.fromEntries(readyCards.map((card) => [card.id, unlocks.get(card.id) ?? 0])),
          checkins,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`Tycoon 3D board: ${cards.length} cards (${planned} planned, ${extra} added)`);
  const proposalBits = proposalTotals.proposed > 0 || proposalTotals.declined > 0
    ? ` | proposed ${proposalTotals.proposed} | declined ${proposalTotals.declined}`
    : '';
  console.log(`Status: ready ${counts.ready} | claimed ${counts.claimed} | in review ${counts.in_review} | completed ${counts.accepted} | blocked ${counts.blocked}${proposalBits}`);
  console.log(`Needs refinement (${needsRefinement.length}): ${needsRefinement.length > 0 ? needsRefinement.join(', ') : 'none'}`);
  console.log('');
  console.log('By stage:');
  for (let stage = 0; stage <= 4; stage++) {
    const row = byStage[stage];
    console.log(`  Stage ${stage}: ready ${row.ready}, claimed ${row.claimed}, in review ${row.in_review}, completed ${row.accepted}, blocked ${row.blocked}`);
  }
  console.log('');
  console.log('By lane:');
  for (const lane of LANES) {
    const row = byLane[lane.id];
    console.log(`  ${lane.id.padEnd(10)} ready ${String(row.ready).padStart(2)}, claimed ${row.claimed}, in review ${String(row.in_review).padStart(2)}, completed ${String(row.accepted).padStart(2)}, blocked ${String(row.blocked).padStart(2)}`);
  }
  console.log('');
  const liveActive = active.filter((claim) => !claim.parked);
  const parkedActive = active.filter((claim) => claim.parked);
  if (liveActive.length === 0) {
    console.log('Active claims: none');
  } else {
    console.log('Active claims:');
    for (const claim of liveActive) {
      const note = claim.latestNote ? `  — note: ${claim.latestNote.note}` : '';
      console.log(`  ${claim.id}  ${claim.status}  ${claim.agent}  since ${claim.at}${note}`);
    }
  }
  if (parkedActive.length > 0) {
    console.log('Parked claims (code complete; waiting for check; owner may hold one more active claim):');
    for (const claim of parkedActive) {
      const note = claim.latestNote ? `  — note: ${claim.latestNote.note}` : '';
      console.log(`  ${claim.id}  ${claim.status}  ${claim.agent}  since ${claim.at}${note}`);
    }
  }
  console.log('');
  if (inReview.length > 0) {
    console.log(`In review queue (${inReview.length}, oldest first):`);
    for (const card of inReview) {
      const task = state.tasks[card.id];
      const marker = reviewMarkerState(task, state, Date.now());
      const reviewer = task?.reviewingBy ? `  · review: ${task.reviewingBy} (${marker})` : '';
      console.log(`  ${card.id}  submitted ${task?.submittedAt ?? '?'} by ${task?.submittedBy ?? '?'}  · PR ${task?.prUrl ?? '?'}  · head ${String(task?.headSha ?? '?').slice(0, 7)}${reviewer}`);
    }
  } else {
    console.log('In review queue: none');
  }
  console.log('');
  const live = liveEntries(state);
  if (live.length === 0) {
    console.log('Live now (special tasks): none');
  } else {
    console.log('Live now (special tasks):');
    for (const entry of live) {
      const card = entry.cardId ? `  · card ${entry.cardId}` : '';
      console.log(`  ${entry.agent.padEnd(16)} since ${entry.since}  — ${entry.note}${card}`);
    }
  }
  const activityRows = Object.entries(state.activity ?? {}).sort((a, b) => a[0].localeCompare(b[0]));
  if (activityRows.length > 0) {
    console.log('');
    console.log('Agent activity (last reported step):');
    for (const [agent, entry] of activityRows) {
      const card = entry.cardId ? ` · card ${entry.cardId}` : '';
      console.log(`  ${agent.padEnd(16)} ${entry.kind.padEnd(9)} at ${entry.at}  — ${entry.doing}${card}`);
    }
  }
  console.log('');
  const pendingProposals = cards
    .filter((card) => isPendingProposal(state.tasks[card.id]))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (pendingProposals.length > 0) {
    console.log(`Pending proposals (${pendingProposals.length}; blocked, not claimable, out of ready and blocked counts):`);
    for (const card of pendingProposals) {
      const proposal = state.tasks[card.id].proposal!;
      console.log(`  ${card.id}  ${card.title}  — by ${proposal.by} at ${proposal.at}: ${proposal.why}`);
    }
    console.log('');
  }
  const readyWithUnlocks = (ids: string[]): string => ids.map((id) => `${id} (unlocks ${unlocks.get(id) ?? 0})`).join(', ');
  console.log(`Ready queue (${claimableIds.length} claimable by any roster agent; unlock-first order): ${claimableIds.length > 0 ? readyWithUnlocks(claimableIds) : 'none'}`);
  console.log('');
  console.log('Integration queue (shared/hot files):');
  const queued = readyCards.filter((card) => !card.integration && isIntegrationCard(card));
  const claimedQueue = activeCards.filter((card) => !card.integration && isIntegrationCard(card));
  if (queued.length === 0 && claimedQueue.length === 0) console.log('  none');
  for (const card of claimedQueue) console.log(`  CLAIMED ${card.id}  ${card.title}`);
  for (const card of queued) console.log(`  ready   ${card.id}  ${card.title}`);
  console.log('');
  if (checkins.length === 0) {
    console.log('Check-ins: none');
  } else {
    console.log(`Check-ins (last ${checkins.length}):`);
    for (const item of checkins) console.log(`  ${item.at}  ${item.agent}  — ${item.note}`);
  }
  console.log('');
  console.log(`Ready (${ready.length}): ${ready.length > 0 ? readyWithUnlocks(ready) : 'none'}`);
}

export function cmdRoster(flags: Flags): void {
  const accounts = ACCOUNT_GROUPS.map((group) => ({
    account: group.account,
    label: group.label,
    color: group.color,
    maxActiveChats: group.maxActiveChats,
    taskmasters: group.taskmasters.map((agent) => ({
      id: agent.id,
      label: agent.label,
      shortLabel: agent.shortLabel,
      role: agent.role,
      account: agent.account,
      slot: agent.slot,
      color: agent.color,
    })),
    agents: group.agents
      .filter((agent) => agent.role === 'agent')
      .map((agent) => ({
        id: agent.id,
        label: agent.label,
        shortLabel: agent.shortLabel,
        role: agent.role,
        account: agent.account,
        slot: agent.slot,
        color: agent.color,
      })),
  }));
  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          total: ROSTER_AGENTS.length,
          accounts,
          limits: {
            slotsPerAccount: ACCOUNTS[0]?.taskmasterSlots + (ACCOUNTS[0]?.agentSlots ?? 0),
            taskmasterSlots: ACCOUNTS[0]?.taskmasterSlots ?? 2,
            agentSlots: ACCOUNTS[0]?.agentSlots ?? 5,
            maxActiveChatsPerAccount: ACCOUNTS[0]?.maxActiveChats ?? 5,
          },
          legacy: LEGACY_AGENT_IDS,
        },
        null,
        2,
      ),
    );
    return;
  }
  const tm = ACCOUNTS[0]?.taskmasterSlots ?? 2;
  const ag = ACCOUNTS[0]?.agentSlots ?? 5;
  const max = ACCOUNTS[0]?.maxActiveChats ?? 5;
  console.log(`Tycoon 3D roster: ${ROSTER_AGENTS.length} slots on ${ACCOUNT_GROUPS.length} accounts (${tm} taskmasters + ${ag} agents per account; max ${max} active chats per account)`);
  for (const group of ACCOUNT_GROUPS) {
    console.log('');
    console.log(`${group.label} (${group.account}): max ${group.maxActiveChats} active chats`);
    for (const agent of group.agents) {
      console.log(`  ${agent.id.padEnd(16)} ${agent.role.padEnd(10)} slot ${agent.slot.padEnd(7)} ${agent.label}`);
    }
  }
  console.log('');
  console.log('Old 8-chat names are history only: they can be read in old state and notes but cannot claim cards or write new live lines.');
}

export function validLiveLine(state: BoardState, agent: string, now: number): LiveEntry | null {
  const line = state.live?.[agent];
  if (!line || typeof line !== 'object') return null;
  if (typeof line.note !== 'string' || !line.note.trim()) return null;
  const updated = liveUpdatedIso(line);
  if (!updated) return null;
  if (now - Date.parse(updated) > LIVE_LEASE_MS) return null;
  const entry: LiveEntry = { agent, note: line.note, since: liveStartedIso(line, updated), at: updated };
  if (typeof line.cardId === 'string' && line.cardId.trim()) entry.cardId = line.cardId;
  return entry;
}

export function ageMinutes(iso: string, now: number): string {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return 'now';
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function cmdSwarm(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): void {
  const now = ctx.now();
  const claimedByAgent = new Map<string, TaskCard[]>();
  for (const card of activeTaskCards(cards, state)) {
    const agent = state.tasks[card.id]?.claim?.agent ?? '';
    const list = claimedByAgent.get(agent) ?? [];
    list.push(card);
    claimedByAgent.set(agent, list);
  }

  const openAgents = new Set(activeSlotEntries(state, now).map((entry) => entry.agent));
  const accounts = ACCOUNT_GROUPS.map((group) => {
    const openIds = group.agents.map((agent) => agent.id).filter((id) => openAgents.has(id));
    return {
    account: group.account,
    label: group.label,
    color: group.color,
    maxActiveChats: group.maxActiveChats,
    openCount: openIds.length,
    activeCount: openIds.length,
    agents: group.agents.map((agent) => {
      const claimed = claimedByAgent.get(agent.id) ?? [];
      const activeClaim = claimed.find((card) => state.tasks[card.id]?.claim?.parked !== true) ?? null;
      const parkedClaim = claimed.find((card) => state.tasks[card.id]?.claim?.parked === true) ?? null;
      const live = validLiveLine(state, agent.id, now);
      const status: 'working' | 'parked' | 'idle' = activeClaim || live ? 'working' : parkedClaim ? 'parked' : 'idle';
      let lastActivity = -Infinity;
      if (activeClaim) lastActivity = lastActivityMs(state.tasks[activeClaim.id]);
      if (live) lastActivity = Math.max(lastActivity, Date.parse(live.at));
      if (!Number.isFinite(lastActivity) && activeClaim) lastActivity = Date.parse(state.tasks[activeClaim.id].claim?.at ?? '');
      const quiet = status === 'working' && Number.isFinite(lastActivity) && now - lastActivity > LIVE_QUIET_MS;
      const stalled = status === 'working' && Number.isFinite(lastActivity) && now - lastActivity > STALL_MS;
      const updatedAt = live?.at ?? (activeClaim && Number.isFinite(lastActivity) ? new Date(lastActivity).toISOString() : parkedClaim?.claim?.at ?? null);
      const stored = activityFor(state, agent.id);
      const activity = stored ?? null;
      let currentCardId: string | null = activeClaim?.id ?? null;
      let currentCardTitle: string | null = activeClaim?.title ?? null;
      let plainDoing: string | null = null;
      if (live) {
        plainDoing = live.note;
        const liveCard = live.cardId ? cards.find((card) => card.id === live.cardId) : null;
        if (liveCard) {
          currentCardId = liveCard.id;
          currentCardTitle = liveCard.title;
        } else if (live.cardId) {
          currentCardId = live.cardId;
          currentCardTitle = activity && activity.cardId === live.cardId ? activity.cardTitle ?? null : null;
        }
      } else if (activeClaim) {
        plainDoing =
          activity && activity.cardId === activeClaim.id && activity.doing
            ? activity.doing
            : simplifyCardTitle(activeClaim.title);
      } else if (parkedClaim) {
        currentCardId = parkedClaim.id;
        currentCardTitle = parkedClaim.title;
        plainDoing = simplifyCardTitle(parkedClaim.title);
      } else if (activity) {
        plainDoing = activity.doing ?? null;
        currentCardId = activity.cardId ?? null;
        currentCardTitle = activity.cardTitle ?? null;
      }
      const lastSeenAt =
        stored?.at ?? live?.at ?? activeClaim?.claim?.at ?? parkedClaim?.claim?.at ?? null;
      const parts: string[] = [];
      if (activeClaim) parts.push(`${activeClaim.id} ${activeClaim.title}`);
      if (parkedClaim) parts.push(`parked ${parkedClaim.id} ${parkedClaim.title}`);
      if (live) parts.push(activeClaim ? `now: ${live.note}` : live.note);
      const since = live?.since ?? activeClaim?.claim?.at ?? parkedClaim?.claim?.at ?? null;
      return {
        id: agent.id,
        label: agent.label,
        shortLabel: agent.shortLabel,
        role: agent.role,
        account: agent.account,
        slot: agent.slot,
        open: openAgents.has(agent.id),
        color: agent.color,
        status,
        stalled,
        quiet,
        card: activeClaim?.id ?? null,
        cardId: currentCardId,
        cardTitle: currentCardTitle,
        parkedCard: parkedClaim?.id ?? null,
        live: live?.note ?? null,
        doing: parts.join(' | '),
        plainDoing,
        activity,
        lastSeenAt,
        since,
        updatedAt,
        age: updatedAt ? ageMinutes(updatedAt, now) : null,
      };
    }),
    };
  });

  const allAgents = accounts.flatMap((group) => group.agents);
  const counts = {
    working: allAgents.filter((agent) => agent.status === 'working').length,
    parked: allAgents.filter((agent) => agent.status === 'parked').length,
    idle: allAgents.filter((agent) => agent.status === 'idle').length,
    stalled: allAgents.filter((agent) => agent.stalled).length,
    total: allAgents.length,
    open: allAgents.filter((agent) => agent.open).length,
    openLimit: accounts.reduce((sum, group) => sum + group.maxActiveChats, 0),
  };
  if (flags.json) {
    console.log(JSON.stringify({ now: new Date(now).toISOString(), counts, accounts }, null, 2));
    return;
  }
  console.log(`Accounts: ${accounts.length} accounts, ${counts.total} slots | open chats ${counts.open}/${counts.openLimit} | working ${counts.working} | parked ${counts.parked} | idle ${counts.idle} | stalled ${counts.stalled}`);
  for (const group of accounts) {
    console.log('');
    console.log(`${group.label}: ${group.openCount}/${group.maxActiveChats} active chats`);
    for (const agent of group.agents) {
      const tag = agent.stalled ? 'STALLED' : agent.status;
      const open = agent.open ? 'open' : 'closed';
      const detail = agent.doing || '-';
      const age = agent.age ? ` (updated ${agent.age} ago)` : '';
      const plain = agent.plainDoing && !detail.includes(agent.plainDoing) ? ` — ${agent.plainDoing}` : '';
      const card = agent.cardId ? ` — card ${agent.cardId}` : '';
      console.log(`  ${agent.id.padEnd(16)} ${agent.role.padEnd(10)} ${open.padEnd(6)} ${tag.padEnd(8)} ${detail}${plain}${card}${age}`);
    }
  }
}

export function cmdVerify(cards: TaskCard[], state: BoardState, flags: Flags): void {
  const { errors, warnings, needsRefinement } = validate(cards, state);
  const counts = statusCounts(cards, state);
  const planned = cards.filter((card) => card.planned).length;
  const extra = cards.length - planned;
  if (flags.json) {
    console.log(JSON.stringify({ ok: errors.length === 0, planned, extra, total: cards.length, counts, errors, warnings, needsRefinement }, null, 2));
    if (errors.length > 0) process.exitCode = 1;
    return;
  }
  if (errors.length > 0) {
    console.error(`Board verify failed with ${errors.length} error(s):`);
    for (const error of errors) console.error(`  - ${error}`);
    if (warnings.length > 0) {
      console.error(`Warnings (${warnings.length}):`);
      for (const warning of warnings) console.error(`  - ${warning}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`Board verify passed: ${cards.length} cards (${planned} planned, ${extra} added); completed ${counts.accepted}, in review ${counts.in_review}, ready ${counts.ready}, claimed ${counts.claimed}, blocked ${counts.blocked}.`);
  if (warnings.length > 0) {
    console.log(`Warnings (${warnings.length}):`);
    for (const warning of warnings) console.log(`  - ${warning}`);
  }
}

/** Validate card files only (no runtime state file needed); used by `verify --cards-only` and CI. */
export function cmdVerifyCardsOnly(cards: TaskCard[], flags: Flags): void {
  const { errors, warnings, needsRefinement } = validateCardsOnly(cards);
  const planned = cards.filter((card) => card.planned).length;
  const extra = cards.length - planned;
  if (flags.json) {
    console.log(JSON.stringify({ ok: errors.length === 0, cardsOnly: true, planned, extra, total: cards.length, errors, warnings, needsRefinement }, null, 2));
    if (errors.length > 0) process.exitCode = 1;
    return;
  }
  if (errors.length > 0) {
    console.error(`Board verify (cards only) failed with ${errors.length} error(s):`);
    for (const error of errors) console.error(`  - ${error}`);
    if (warnings.length > 0) {
      console.error(`Warnings (${warnings.length}):`);
      for (const warning of warnings) console.error(`  - ${warning}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`Board verify (cards only) passed: ${cards.length} cards (${planned} planned, ${extra} added).`);
  if (warnings.length > 0) {
    console.log(`Warnings (${warnings.length}):`);
    for (const warning of warnings) console.log(`  - ${warning}`);
  }
}
