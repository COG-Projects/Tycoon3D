// Open/close, submit, note, live line, heartbeat and taskmaster commands.

import { ACCOUNT_GROUPS, agentAccount } from './roster';
import { activeSlotCountForAccount, activeSlotEntries, clearLiveLine, liveEntries, liveStartedIso, liveUpdatedIso, openSlotForAgent, pruneActiveSlots, recordActivity } from './slots';
import { activeTaskCards } from './queries';
import { ALL_HANDS_NOTE_MAX, LIVE_LEASE_MS, LIVE_NOTE_MAX, nowIso } from './types';
import { clearHint, extractPrUrl, requireAgent, requireKnownAgent, requireRosterAgent, requireTaskmaster } from './args';
import { depsAccepted, isTaskmasterName, writeState } from './state';
import { cardReady, loadCards } from './cards';
import { simplifyCardTitle, simplifyText } from './board-activity';
import type { BoardState, Ctx, Flags, TaskCard } from './types';

export function cmdSubmit(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board submit <task-id> --agent <name> --note "<evidence>"');
  const agent = requireKnownAgent(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}`);
  if (task.status !== 'claimed') throw new Error(`Task ${id} is ${task.status}, not claimed.`);
  if (task.claim?.agent !== agent) throw new Error(`Task ${id} is claimed by ${task.claim?.agent ?? 'unknown'}, not ${agent}.`);
  const unmet = card.deps.filter((depId) => state.tasks[depId]?.status !== 'accepted');
  if (unmet.length > 0) throw new Error(`Task ${id} has unmet dependencies: ${unmet.join(', ')}`);

  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Submit needs evidence: use --note "<checks run and results>". This note is the audit trail for the completed task.');
  const fromFlag = typeof flags.pr === 'string' ? flags.pr.trim() : '';
  const prUrl = fromFlag ? extractPrUrl(fromFlag) : null;
  const finalPrUrl = prUrl ?? extractPrUrl(note);
  if (finalPrUrl) task.prUrl = finalPrUrl;
  const at = nowIso(ctx);
  task.status = 'accepted';
  task.claim = null;
  task.acceptedAt = at;
  task.acceptedBy = agent;
  task.history.push({ at, event: 'accepted', agent, note });
  recordActivity(state, agent, at, 'submitted', simplifyText(`Finished ${id}`), id, card.title);
  clearCardLiveLine(cards, state, agent, id);

  const unblocked: string[] = [];
  for (const other of cards) {
    const otherState = state.tasks[other.id];
    if (!otherState || otherState.status !== 'blocked') continue;
    if (depsAccepted(other, state) && cardReady(other)) {
      otherState.status = 'ready';
      unblocked.push(other.id);
    }
  }
  writeState(ctx, state);
  console.log(`Completed ${id} by ${agent} (self-certified with evidence).`);
  console.log(`Evidence: ${note}`);
  if (unblocked.length > 0) console.log(`Unblocked: ${unblocked.join(', ')}`);
  if (finalPrUrl) console.log(`PR: ${finalPrUrl}`);
  console.log('A taskmaster on Account A or B may audit completed work and merge the card PR; it will reopen the card if it finds a real gap.');
}

/** Open a chat slot on an account (max 5 active chats per account). */
export function cmdOpen(ctx: Ctx, state: BoardState, flags: Flags): void {
  const agent = requireRosterAgent(ctx, flags);
  const now = ctx.now();
  pruneActiveSlots(state, now);
  const account = agentAccount(agent);
  const group = ACCOUNT_GROUPS.find((item) => item.account === account);
  if (!group) throw new Error(`Unknown account for ${agent}.`);
  const alreadyOpen = activeSlotEntries(state, now).some((entry) => entry.agent === agent);
  const count = activeSlotCountForAccount(state, account, now, agent);
  if (!alreadyOpen && count >= group.maxActiveChats) {
    const openIds = activeSlotEntries(state, now)
      .filter((entry) => agentAccount(entry.agent) === account)
      .map((entry) => entry.agent);
    throw new Error(
      `Account ${account} already has ${count}/${group.maxActiveChats} active chats (${openIds.join(', ')}). Close one first: bun run board close --agent <name>`,
    );
  }
  openSlotForAgent(ctx, state, agent);
  const at = nowIso(ctx);
  if (!state.live) state.live = {};
  const current = state.live[agent];
  if (typeof flags.note === 'string' && flags.note.trim()) {
    const note = validateLiveNote(flags.note);
    const keepSince = current && liveUpdatedIso(current) ? liveStartedIso(current, at) : at;
    state.live[agent] = { note, since: keepSince, at };
    recordActivity(state, agent, at, 'live', note);
  } else if (!current || now - Date.parse(liveUpdatedIso(current) ?? '') > LIVE_LEASE_MS) {
    delete state.live[agent];
  }
  writeState(ctx, state);
  const used = activeSlotCountForAccount(state, account, now);
  console.log(`Opened ${agent} on ${group.label} (${used}/${group.maxActiveChats} active chats).`);
  console.log(`Keep the slot fresh with: bun run board heartbeat --agent ${agent}`);
  console.log(`Close it when the chat ends: bun run board close --agent ${agent}`);
}

/** Close a chat slot and clear its live line. A claim must be submitted or released first. */
export function cmdClose(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): void {
  const agent = requireRosterAgent(ctx, flags);
  const now = ctx.now();
  pruneActiveSlots(state, now);
  const force = flags.force === true || flags.force === 'true';
  const held = activeTaskCards(cards, state).filter((card) => state.tasks[card.id]?.claim?.agent === agent);
  if (held.length > 0 && !force) {
    throw new Error(
      `${agent} still holds claimed card(s): ${held.map((card) => card.id).join(', ')}. Submit or release them first, or ask a taskmaster to take over.`,
    );
  }
  const wasOpen = !!state.activeSlots && typeof state.activeSlots[agent] === 'string';
  if (state.activeSlots) {
    delete state.activeSlots[agent];
    if (Object.keys(state.activeSlots).length === 0) delete state.activeSlots;
  }
  clearLiveLine(state, agent);
  writeState(ctx, state);
  const account = agentAccount(agent);
  const group = ACCOUNT_GROUPS.find((item) => item.account === account);
  const used = group ? activeSlotCountForAccount(state, account, now) : 0;
  console.log(
    wasOpen
      ? `Closed ${agent} on ${group?.label ?? account} (${used}/${group?.maxActiveChats ?? 5} active chats).`
      : `${agent} was not open (${used}/${group?.maxActiveChats ?? 5} active chats on ${group?.label ?? account}).`,
  );
  if (held.length > 0) console.log(`Warning: forced close while still holding ${held.map((card) => card.id).join(', ')}.`);
}

export function cmdNote(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  const agent = requireKnownAgent(ctx, flags);
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Usage: bun run board note [<task-id>] --agent <name> --note "<text>"');
  const at = nowIso(ctx);
  if (!id) {
    state.notes.push({ at, agent, note });
    recordActivity(state, agent, at, 'note', simplifyText(note));
    writeState(ctx, state);
    console.log(`Check-in added by ${agent}.`);
    console.log(`Note: ${note}`);
    return;
  }
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status !== 'claimed' && task.status !== 'accepted' && task.status !== 'ready') {
    throw new Error(`Task ${id} is ${task.status}; task notes are only for claimed, ready or completed tasks.`);
  }
  if (!isTaskmasterName(agent) && task.status === 'claimed' && task.claim?.agent !== agent) {
    throw new Error(`Only the claim owner or a taskmaster can add a note to claimed task ${id}.`);
  }
  task.history.push({ at, event: 'note', agent, note });
  // A note on a claimed task refreshes the claim lease.
  if (task.status === 'claimed' && task.claim) task.claim.at = at;
  recordActivity(state, agent, at, 'note', simplifyText(note), id, card.title);
  writeState(ctx, state);
  console.log(`Note added to ${id} by ${agent}.`);
  console.log(`Note: ${note}`);
}

/**
 * Post, clear or list an agent's live line: a short status for work that is
 * not on a card (a special task). Stored in state.live[agent]; lasts
 * LIVE_LEASE_MS (15 minutes without a heartbeat).
 */
export function validateLiveNote(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Missing note text: use --note "<short line>".');
  }
  const note = raw.trim();
  if (!note) throw new Error('The live line is empty. Use --note "<short line>" or --clear.');
  if (/[\r\n]/.test(note)) throw new Error('Keep the live line on one line. Remove line breaks.');
  if (note.length > LIVE_NOTE_MAX) {
    throw new Error(`Keep the live line short: ${LIVE_NOTE_MAX} characters or fewer (this one has ${note.length}).`);
  }
  return note;
}

export function resolveCardFlag(ctx: Ctx, cards: TaskCard[], raw: unknown): TaskCard | null {
  if (raw === undefined) return null;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('Missing card ID: use --card <ID>.');
  }
  const id = raw.trim();
  const list = cards.length ? cards : loadCards(ctx);
  const card = list.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  return card;
}

export function activeClaimCardFor(cards: TaskCard[], state: BoardState, agent: string): TaskCard | null {
  return (
    cards.find((card) => {
      const task = state.tasks[card.id];
      return task?.status === 'claimed' && task.claim?.agent === agent && task.claim.parked !== true;
    }) ?? null
  );
}

export function cardFromLiveLine(cards: TaskCard[], state: BoardState, agent: string): TaskCard | null {
  const cardId = state.live?.[agent]?.cardId;
  if (typeof cardId !== 'string' || !cardId.trim()) return null;
  return cards.find((card) => card.id === cardId) ?? null;
}

/**
 * A card that is parked, released, accepted or submitted ends its live line,
 * so the page shows the agent as paused or idle with its last action instead
 * of old work. A live line that belongs to another active claim the agent
 * still holds stays.
 */
export function clearCardLiveLine(cards: TaskCard[], state: BoardState, agent: string, cardId: string): void {
  const line = state.live?.[agent];
  if (!line) return;
  const liveCardId = typeof line.cardId === 'string' && line.cardId.trim() ? line.cardId.trim() : null;
  const otherActive = activeClaimCardFor(cards, state, agent);
  if (liveCardId === cardId || !otherActive) clearLiveLine(state, agent);
}

/**
 * Post, clear or list an agent's live line: a short status for work that is
 * not on a card (a special task). Stored in state.live[agent]; lasts
 * LIVE_LEASE_MS (15 minutes without a heartbeat). Optional --card links the
 * card the agent is working on. `--chat <n>` sets or clears the live lines of
 * all 4 subagents of that chat at once, so a lead can register its swarm right
 * after spawning it.
 */
export function cmdNow(ctx: Ctx, state: BoardState, flags: Flags, cards: TaskCard[] = []): void {
  const explicitAgent = typeof flags.agent === 'string' ? flags.agent.trim() : '';
  const hasNote = flags.note !== undefined;
  const wantClear = flags.clear !== undefined && flags.clear !== false;
  if (wantClear && hasNote) throw new Error('Use --note "<short line>" or --clear, not both.');
  if (flags.lead !== undefined || flags.chat !== undefined) {
    throw new Error('The 8-chat lead/swarm commands are gone. One chat = one main agent: use --agent agent-a1 (or your account slot name).');
  }
  if (!explicitAgent && !hasNote && !wantClear) {
    const entries = liveEntries(state);
    if (flags.json) {
      console.log(JSON.stringify(entries, null, 2));
      return;
    }
    if (entries.length === 0) {
      console.log('Live now (special tasks): none');
      return;
    }
    console.log('Live now (special tasks):');
    for (const entry of entries) {
      const card = entry.cardId ? `  · card ${entry.cardId}` : '';
      const updated = entry.at === entry.since ? '' : ` (updated ${entry.at})`;
      console.log(`  ${entry.agent.padEnd(16)} since ${entry.since}${updated}  — ${entry.note}${card}`);
    }
    return;
  }
  const agent = requireRosterAgent(ctx, flags);
  if (wantClear) {
    const had = clearLiveLine(state, agent);
    if (state.activeSlots && state.activeSlots[agent]) state.activeSlots[agent] = nowIso(ctx);
    writeState(ctx, state);
    console.log(had ? `Live line cleared for ${agent}.` : `No live line was set for ${agent}.`);
    return;
  }
  if (!hasNote) {
    throw new Error('Usage: bun run board now --agent <name> --note "<short line>" | bun run board now --agent <name> --clear | bun run board now [--json]');
  }
  const note = validateLiveNote(flags.note);
  let card = resolveCardFlag(ctx, cards, flags.card);
  if (!card) card = activeClaimCardFor(cards, state, agent);
  const at = nowIso(ctx);
  if (!state.live) state.live = {};
  state.live[agent] = card ? { note, since: at, at, cardId: card.id } : { note, since: at, at };
  if (state.activeSlots && state.activeSlots[agent]) state.activeSlots[agent] = at;
  recordActivity(state, agent, at, 'live', note, card?.id ?? null, card?.title ?? null);
  writeState(ctx, state);
  console.log(`Live line set for ${agent}: ${note}`);
  if (card) console.log(`Card: ${card.id} — ${card.title}`);
  console.log(`The live page shows it live. Clear it when done: ${clearHint(agent)}`);
}

/**
 * Refresh an agent's presence. With --note it works like `now`. Without a
 * note it keeps the current live note (or the active claim description) and
 * refreshes since, so a long task stays visible as working.
 */
export function cmdHeartbeat(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): void {
  if (flags.lead !== undefined || flags.chat !== undefined) {
    throw new Error('The 8-chat lead/swarm commands are gone. One chat = one main agent: use --agent agent-a1 (or your account slot name).');
  }
  const agent = requireRosterAgent(ctx, flags);
  const hasNote = flags.note !== undefined;
  let card = resolveCardFlag(ctx, cards, flags.card);
  let note: string;
  if (hasNote) {
    note = validateLiveNote(flags.note);
  } else {
    const previous = state.live?.[agent];
    if (previous && typeof previous.note === 'string' && previous.note.trim()) {
      note = previous.note.trim();
    } else if (card) {
      note = simplifyCardTitle(card.title, LIVE_NOTE_MAX);
    } else {
      const claimed = activeClaimCardFor(cards, state, agent);
      if (claimed) {
        card = claimed;
        note = simplifyCardTitle(claimed.title, LIVE_NOTE_MAX);
      } else {
        // No live line, card or claim: never revive an old finished note as live work.
        note = '';
      }
    }
    if (!note) {
      throw new Error('Heartbeat needs a note or active work: use --note "<short line>".');
    }
    note = validateLiveNote(note);
  }
  if (!card) card = cardFromLiveLine(cards, state, agent);
  if (!card) card = activeClaimCardFor(cards, state, agent);
  const at = nowIso(ctx);
  if (!state.live) state.live = {};
  // A heartbeat keeps the start time of the line and only refreshes its update time.
  const previousLine = state.live[agent];
  const since = previousLine && liveUpdatedIso(previousLine) ? liveStartedIso(previousLine, at) : at;
  state.live[agent] = card ? { note, since, at, cardId: card.id } : { note, since, at };
  if (state.activeSlots && state.activeSlots[agent]) state.activeSlots[agent] = at;
  recordActivity(state, agent, at, 'live', note, card?.id ?? null, card?.title ?? null);
  writeState(ctx, state);
  console.log(`Heartbeat for ${agent}: ${note}`);
  if (card) console.log(`Card: ${card.id} — ${card.title}`);
  console.log(`The live page shows it live. Clear it when done: ${clearHint(agent)}`);
}

/**
 * All-hands mode lets any worker claim any ready card. The Taskmaster turns it
 * on or off for a final push; file locks, write paths, integration rules and
 * checks do not change. Stored in state.allHands.
 */
export function cmdAllHands(ctx: Ctx, state: BoardState, positional: string[], flags: Flags): void {
  const action = (positional[0] ?? 'status').toLowerCase();
  if (action === 'status') {
    const ah = state.allHands;
    if (!ah || !ah.active) {
      console.log('All-hands mode: not set (legacy flag). Every roster agent may claim any ready card.');
      return;
    }
    console.log(`All-hands mode: ON since ${ah.since} by ${ah.by}${ah.note ? ` — ${ah.note}` : ''} (legacy flag). Every roster agent may claim any ready card.`);
    return;
  }
  if (action !== 'on' && action !== 'off') {
    throw new Error('Usage: bun run board allhands on|off --agent advisor [--note "<why>"] | bun run board allhands status');
  }
  const agent = requireAgent(ctx, flags);
  if (agent !== 'advisor') {
    throw new Error('Only the Taskmaster (agent advisor) can turn all-hands mode on or off.');
  }
  if (action === 'off') {
    if (!state.allHands?.active) {
      console.log('All-hands mode is already OFF.');
      return;
    }
    delete state.allHands;
    writeState(ctx, state);
    console.log('All-hands legacy flag is OFF. Claims stay open to every roster agent.');
    return;
  }
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (/[\r\n]/.test(note)) throw new Error('Keep the all-hands note on one line.');
  if (note.length > ALL_HANDS_NOTE_MAX) {
    throw new Error(`Keep the all-hands note short: ${ALL_HANDS_NOTE_MAX} characters or fewer (this one has ${note.length}).`);
  }
  const at = nowIso(ctx);
  state.allHands = { active: true, since: at, by: agent, note };
  writeState(ctx, state);
  console.log('All-hands legacy flag is ON. Claims are already open to every roster agent; file locks, write paths and checks still apply.');
  if (note) console.log(`Note: ${note}`);
}

export function cmdAccept(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board accept <task-id> --agent <name> --note "<evidence>"');
  const agent = requireTaskmaster(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status === 'accepted') throw new Error(`Task ${id} is already completed.`);
  if (task.status === 'blocked') {
    const unmet = card.deps.filter((depId) => state.tasks[depId]?.status !== 'accepted');
    throw new Error(`Task ${id} is blocked by: ${unmet.join(', ')}`);
  }
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Accept needs evidence: use --note "<checks run and results>".');
  const at = nowIso(ctx);
  const claimOwner = task.claim?.agent ?? null;
  task.history.push({ at, event: 'accepted', agent, note });
  task.status = 'accepted';
  task.claim = null;
  task.acceptedAt = at;
  task.acceptedBy = agent;
  if (claimOwner) clearCardLiveLine(cards, state, claimOwner, id);

  const unblocked: string[] = [];
  for (const other of cards) {
    const otherState = state.tasks[other.id];
    if (!otherState || otherState.status !== 'blocked') continue;
    if (depsAccepted(other, state) && cardReady(other)) {
      otherState.status = 'ready';
      unblocked.push(other.id);
    }
  }
  writeState(ctx, state);
  console.log(`Completed ${id} by ${agent}.`);
  if (unblocked.length > 0) console.log(`Unblocked: ${unblocked.join(', ')}`);
}

export function cmdRelease(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board release <task-id> --agent <name> [--note <text>]');
  const agent = requireKnownAgent(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status !== 'claimed') throw new Error(`Task ${id} is ${task.status}; only claimed tasks can be released.`);
  if (!isTaskmasterName(agent) && task.claim?.agent !== agent) {
    throw new Error(`Only the claim owner or a taskmaster can release ${id}.`);
  }
  const note = typeof flags.note === 'string' ? flags.note : '';
  const at = nowIso(ctx);
  const claimOwner = task.claim?.agent ?? null;
  task.claim = null;
  task.status = depsAccepted(card, state) && cardReady(card) ? 'ready' : 'blocked';
  task.history.push({ at, event: 'released', agent, note });
  if (claimOwner) clearCardLiveLine(cards, state, claimOwner, id);
  writeState(ctx, state);
  console.log(`Released ${id} back to ${task.status}.`);
  if (note) console.log(`Note: ${note}`);
}

export function cmdReopen(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board reopen <task-id> --agent <name> --note "<why>"');
  const agent = requireTaskmaster(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status !== 'accepted') throw new Error(`Task ${id} is ${task.status}; only completed tasks can be reopened.`);
  if (card.seed) throw new Error(`Seed task ${id} cannot be reopened.`);
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Reopen needs a reason: use --note "<why>".');
  const at = nowIso(ctx);
  task.status = depsAccepted(card, state) && cardReady(card) ? 'ready' : 'blocked';
  task.claim = null;
  delete task.acceptedAt;
  delete task.acceptedBy;
  task.history.push({ at, event: 'reopened', agent, note });

  const reopened: string[] = [id];
  let changed = true;
  while (changed) {
    changed = false;
    for (const other of cards) {
      const otherState = state.tasks[other.id];
      if (!otherState || otherState.status !== 'accepted' || other.seed) continue;
      if (!depsAccepted(other, state)) {
        otherState.status = 'blocked';
        otherState.claim = null;
        delete otherState.acceptedAt;
        delete otherState.acceptedBy;
        otherState.history.push({ at, event: 'reopened', agent, note: `Dependency ${id} was reopened` });
        reopened.push(other.id);
        changed = true;
      }
    }
  }
  writeState(ctx, state);
  console.log(`Reopened ${reopened.join(', ')}.`);
  console.log(`Reason: ${note}`);
}
