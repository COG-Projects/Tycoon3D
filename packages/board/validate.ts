// Card pool, state and new-card input validation.

import { ACCOUNT_GROUPS, agentAccount, agentRole, isKnownAgent, isLeadAgent, isRosterAgent } from './roster';
import { activeTaskCards, findPathOverlap } from './queries';
import { FORBIDDEN_WRITE_PREFIXES, GATE_IDS, HANDOFF_NOTE_MAX, HEAD_SHA_PATTERN, LANES, LANE_BY_ID, LIVE_NOTE_MAX, PLANNED_TOTAL, PR_URL_PATTERN, STAGE_PLANNED, STATUSES } from './types';
import { cardReady, cardReadyIssues, coversIntegrationQueue, coversShared, hasGlob, normalizePath, pathCovers } from './cards';
import { depsAccepted, isProposalCard } from './state';
import type { BoardState, Decline, Proposal, TaskCard } from './types';

function isIsoTime(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

export function validateCardPool(cards: TaskCard[]): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const byId = new Map<string, TaskCard>();

  for (const card of cards) {
    if (byId.has(card.id)) errors.push(`Duplicate task id ${card.id}`);
    byId.set(card.id, card);
    if (!/^[A-Z]+-\d{3}$/.test(card.id)) errors.push(`${card.id}: id must match LANE-000`);
    if (card.file !== `${card.id}.md`) errors.push(`${card.id}: filename ${card.file} must be ${card.id}.md`);
    const lane = LANE_BY_ID.get(card.lane);
    if (!lane) errors.push(`${card.id}: unknown lane ${card.lane}`);
    else if (!card.id.startsWith(`${lane.prefix}-`)) errors.push(`${card.id}: id prefix must be ${lane.prefix}`);
    if (!Number.isInteger(card.stage) || card.stage < 0 || card.stage > 4) errors.push(`${card.id}: stage must be 0..4`);
    if (!['S', 'M', 'L'].includes(card.size)) errors.push(`${card.id}: size must be S, M, or L`);
    if (!card.title.trim()) errors.push(`${card.id}: title is empty`);
    if (card.writePaths.length === 0) errors.push(`${card.id}: write_paths is empty`);
    if (card.acceptance.length === 0) errors.push(`${card.id}: acceptance is empty`);
    for (const writePath of card.writePaths) {
      const normalized = normalizePath(writePath);
      if (!normalized || normalized.startsWith('/') || normalized.includes('..')) {
        errors.push(`${card.id}: bad write path ${writePath}`);
      }
      const shared = coversShared(writePath);
      if (shared && !card.integration) {
        errors.push(`${card.id}: write path ${writePath} covers shared file or area ${shared} but integration is not true`);
      }
      if (!card.integration && hasGlob(writePath)) {
        errors.push(`${card.id}: write path ${writePath} uses a glob; non-integration cards must list explicit files`);
      }
      for (const forbidden of FORBIDDEN_WRITE_PREFIXES) {
        if (normalized === forbidden || normalized.startsWith(`${forbidden}/`) || pathCovers(writePath, `${forbidden}/x`)) {
          errors.push(`${card.id}: write path ${writePath} covers read-only area ${forbidden}`);
        }
      }
    }
    if (card.integration) {
      const listsSharedOrQueue = card.writePaths.some(
        (writePath) => coversShared(writePath) !== null || coversIntegrationQueue(writePath) !== null,
      );
      // integration: true is also needed when a card overlaps the write paths of an
      // accepted non-integration card (hot file or test file). That overlap is valid
      // justification for integration and must not raise a warning.
      const overlapsNonIntegration = cards.some(
        (other) => other.id !== card.id && !other.integration && findPathOverlap(card, other) !== null,
      );
      if (!listsSharedOrQueue && !overlapsNonIntegration) {
        warnings.push(`${card.id}: integration task does not list a shared file or area`);
      }
    }
  }

  const planned = cards.filter((card) => card.planned);
  if (planned.length !== PLANNED_TOTAL) {
    errors.push(`Planned cards: expected ${PLANNED_TOTAL}, found ${planned.length}`);
  }
  for (const lane of LANES) {
    const count = planned.filter((card) => card.lane === lane.id).length;
    if (count !== lane.planned) errors.push(`Lane ${lane.id}: expected ${lane.planned} planned cards, found ${count}`);
  }
  for (const [stageKey, expected] of Object.entries(STAGE_PLANNED)) {
    const stage = Number(stageKey);
    const count = planned.filter((card) => card.stage === stage).length;
    if (count !== expected) errors.push(`Stage ${stage}: expected ${expected} planned cards, found ${count}`);
  }
  if (cards.length < PLANNED_TOTAL) errors.push(`Total cards: expected at least ${PLANNED_TOTAL}, found ${cards.length}`);

  for (let i = 0; i < cards.length; i++) {
    const a = cards[i];
    if (a.integration) continue;
    for (let j = i + 1; j < cards.length; j++) {
      const b = cards[j];
      if (b.integration) continue;
      const overlap = findPathOverlap(a, b);
      if (overlap) {
        errors.push(`Write-path overlap between non-integration cards: ${a.id} (${overlap.pa}) and ${b.id} (${overlap.pb})`);
      }
    }
  }

  for (const card of cards) {
    for (const depId of card.deps) {
      if (depId === card.id) errors.push(`${card.id}: depends on itself`);
      const dep = byId.get(depId);
      if (!dep) {
        errors.push(`${card.id}: unknown dependency ${depId}`);
        continue;
      }
      if (dep.stage > card.stage) {
        errors.push(`${card.id}: stage ${card.stage} depends on later-stage task ${depId} (stage ${dep.stage})`);
      }
    }
  }

  const color = new Map<string, number>();
  const stack: string[] = [];
  const visit = (id: string): void => {
    const current = color.get(id) ?? 0;
    if (current === 1) {
      errors.push(`Dependency cycle: ${[...stack, id].join(' -> ')}`);
      return;
    }
    if (current === 2) return;
    color.set(id, 1);
    stack.push(id);
    const card = byId.get(id);
    if (card) {
      for (const depId of card.deps) {
        if (byId.has(depId)) visit(depId);
      }
    }
    stack.pop();
    color.set(id, 2);
  };
  for (const card of cards) visit(card.id);

  for (const gateId of GATE_IDS) {
    const gate = byId.get(gateId);
    if (!gate) {
      errors.push(`Missing gate task ${gateId}`);
      continue;
    }
    const expected = new Set(
      cards.filter((card) => card.planned && card.stage === gate.stage && card.id !== gateId).map((card) => card.id),
    );
    if (gateId === 'QA-016') expected.add('QA-015');
    const actual = new Set(gate.deps);
    for (const id of expected) {
      if (!actual.has(id)) errors.push(`${gateId}: missing gate dependency ${id}`);
    }
    for (const id of actual) {
      if (!expected.has(id)) errors.push(`${gateId}: unexpected gate dependency ${id}`);
    }
  }

  return { errors, warnings };
}

export function validate(cards: TaskCard[], state: BoardState): { errors: string[]; warnings: string[]; needsRefinement: string[] } {
  const { errors, warnings } = validateCardPool(cards);
  const byId = new Map<string, TaskCard>();
  for (const card of cards) byId.set(card.id, card);
  const needsRefinement: string[] = [];
  const thinOther: string[] = [];

  if (!state || state.version !== 3 || typeof state.tasks !== 'object' || state.tasks === null) {
    errors.push('State: invalid shape (expected version 3)');
    return { errors, warnings, needsRefinement };
  }

  for (const card of cards) {
    const task = state.tasks[card.id];
    if (!task) {
      errors.push(`State: missing task ${card.id}`);
      continue;
    }
    if (!(STATUSES as readonly string[]).includes(task.status)) {
      errors.push(`State: ${card.id} has invalid status ${task.status}`);
      continue;
    }
    const depsOk = depsAccepted(card, state);
    const activeReviewFields = task.reviewingBy !== undefined || task.reviewStartedAt !== undefined;
    const submitOrMergeFields = [
      task.submittedAt,
      task.submittedBy,
      task.headSha,
      task.headBranch,
      task.mergedAt,
      task.mergeCommit,
      task.prUrl,
    ].some(hasValue);
    if (task.status === 'accepted') {
      if (!depsOk) errors.push(`State: completed task ${card.id} has unmet dependencies`);
      if (task.claim) errors.push(`State: completed task ${card.id} still has a claim`);
      if (!isIsoTime(task.acceptedAt)) errors.push(`State: completed task ${card.id} has no valid acceptedAt`);
      if (!task.acceptedBy) errors.push(`State: completed task ${card.id} has no acceptedBy`);
      if (task.legacyAccepted !== undefined && typeof task.legacyAccepted !== 'boolean') {
        errors.push(`State: ${card.id} legacyAccepted must be true or false`);
      }
      if (task.legacyAccepted === true) {
        if (task.mergedAt !== undefined && !isIsoTime(task.mergedAt)) errors.push(`State: completed task ${card.id} has an invalid mergedAt`);
        if (task.mergeCommit !== undefined && (typeof task.mergeCommit !== 'string' || !HEAD_SHA_PATTERN.test(task.mergeCommit))) {
          errors.push(`State: completed task ${card.id} has an invalid mergeCommit`);
        }
        if (task.headSha !== undefined && (typeof task.headSha !== 'string' || !HEAD_SHA_PATTERN.test(task.headSha))) {
          errors.push(`State: ${card.id} has an invalid headSha`);
        }
      } else {
        if (task.legacyAccepted !== false && task.legacyAccepted !== undefined) {
          errors.push(`State: completed task ${card.id} legacyAccepted must be true when set`);
        }
        if (!isIsoTime(task.submittedAt)) errors.push(`State: completed task ${card.id} has no valid submittedAt`);
        if (!task.submittedBy || !isKnownAgent(task.submittedBy)) errors.push(`State: completed task ${card.id} has an unknown submittedBy`);
        if (typeof task.prUrl !== 'string' || !PR_URL_PATTERN.test(task.prUrl)) errors.push(`State: completed task ${card.id} has no valid PR link`);
        if (typeof task.headSha !== 'string' || !HEAD_SHA_PATTERN.test(task.headSha)) errors.push(`State: completed task ${card.id} has an invalid headSha`);
        if (typeof task.headBranch !== 'string' || !task.headBranch.trim()) errors.push(`State: completed task ${card.id} has no headBranch`);
        if (!isIsoTime(task.mergedAt)) errors.push(`State: completed task ${card.id} has no valid mergedAt`);
        if (typeof task.mergeCommit !== 'string' || !HEAD_SHA_PATTERN.test(task.mergeCommit)) errors.push(`State: completed task ${card.id} has no valid mergeCommit`);
        if (task.acceptedBy && agentRole(task.acceptedBy) !== 'taskmaster') errors.push(`State: completed task ${card.id} was not accepted by a taskmaster`);
      }
      if (!isNonNegInt(task.reviewRound ?? 0)) errors.push(`State: completed task ${card.id} has an invalid reviewRound`);
    } else if (task.status === 'claimed') {
      if (!depsOk) errors.push(`State: claimed task ${card.id} has unmet dependencies`);
      if (!task.claim || !task.claim.agent) errors.push(`State: claimed task ${card.id} has no claim`);
      else if (!isKnownAgent(task.claim.agent)) errors.push(`State: claim for ${card.id} has unknown agent ${task.claim.agent}`);
      else if (isLeadAgent(task.claim.agent)) errors.push(`State: claim for ${card.id} has chat lead name ${task.claim.agent}`);
      if (submitOrMergeFields) errors.push(`State: claimed task ${card.id} still has submit or merge fields`);
      if (activeReviewFields) errors.push(`State: claimed task ${card.id} has an active review marker`);
      if (hasValue(task.acceptedAt) || hasValue(task.acceptedBy)) errors.push(`State: claimed task ${card.id} still has accepted fields`);
      if (task.legacyAccepted !== undefined) errors.push(`State: claimed task ${card.id} cannot be legacyAccepted`);
    } else if (task.status === 'in_review') {
      if (!depsOk) errors.push(`State: in_review task ${card.id} has unmet dependencies`);
      if (task.claim) errors.push(`State: in_review task ${card.id} still has a claim`);
      if (hasValue(task.acceptedAt) || hasValue(task.acceptedBy)) errors.push(`State: in_review task ${card.id} has accepted fields`);
      if (hasValue(task.mergedAt) || hasValue(task.mergeCommit)) errors.push(`State: in_review task ${card.id} has merge fields`);
      if (task.legacyAccepted !== undefined) errors.push(`State: in_review task ${card.id} cannot be legacyAccepted`);
      if (typeof task.prUrl !== 'string' || !PR_URL_PATTERN.test(task.prUrl)) errors.push(`State: in_review task ${card.id} has no valid PR link`);
      if (!isIsoTime(task.submittedAt)) errors.push(`State: in_review task ${card.id} has no valid submittedAt`);
      if (!task.submittedBy || !isKnownAgent(task.submittedBy)) errors.push(`State: in_review task ${card.id} has an unknown submittedBy`);
      if (typeof task.headSha !== 'string' || !HEAD_SHA_PATTERN.test(task.headSha)) errors.push(`State: in_review task ${card.id} has an invalid headSha`);
      if (typeof task.headBranch !== 'string' || !task.headBranch.trim()) errors.push(`State: in_review task ${card.id} has no headBranch`);
      if (task.reviewRound !== undefined && !isNonNegInt(task.reviewRound)) errors.push(`State: in_review task ${card.id} has an invalid reviewRound`);
      const hasReviewer = task.reviewingBy !== undefined || task.reviewStartedAt !== undefined;
      if (hasReviewer) {
        if (typeof task.reviewingBy !== 'string' || agentRole(task.reviewingBy) !== 'taskmaster') {
          errors.push(`State: in_review task ${card.id} has an unknown reviewingBy ${String(task.reviewingBy)}`);
        }
        if (!isIsoTime(task.reviewStartedAt)) errors.push(`State: in_review task ${card.id} has an invalid reviewStartedAt`);
      }
    } else if (task.status === 'ready') {
      if (!depsOk) errors.push(`State: ready task ${card.id} has unmet dependencies`);
      if (task.claim) errors.push(`State: ready task ${card.id} has a claim`);
      if (submitOrMergeFields) errors.push(`State: ready task ${card.id} still has submit or merge fields`);
      if (activeReviewFields) errors.push(`State: ready task ${card.id} has an active review marker`);
      if (hasValue(task.acceptedAt) || hasValue(task.acceptedBy)) errors.push(`State: ready task ${card.id} has accepted fields`);
      if (task.legacyAccepted !== undefined) errors.push(`State: ready task ${card.id} cannot be legacyAccepted`);
      if (task.reviewRound !== undefined && !isNonNegInt(task.reviewRound)) errors.push(`State: ready task ${card.id} has an invalid reviewRound`);
    } else if (task.status === 'blocked') {
      if (!isProposalCard(task) && depsOk && cardReady(card)) errors.push(`State: blocked task ${card.id} has all dependencies completed`);
      if (task.claim) errors.push(`State: blocked task ${card.id} has a claim`);
      if (submitOrMergeFields && !isProposalCard(task)) errors.push(`State: blocked task ${card.id} still has submit or merge fields`);
      if (activeReviewFields) errors.push(`State: blocked task ${card.id} has an active review marker`);
      if (hasValue(task.acceptedAt) || hasValue(task.acceptedBy)) errors.push(`State: blocked task ${card.id} has accepted fields`);
      if (task.legacyAccepted !== undefined) errors.push(`State: blocked task ${card.id} cannot be legacyAccepted`);
      if (task.reviewRound !== undefined && !isNonNegInt(task.reviewRound)) errors.push(`State: blocked task ${card.id} has an invalid reviewRound`);
    }
    if (isProposalCard(task) && task.status !== 'blocked') {
      errors.push(`State: proposed or declined task ${card.id} must stay blocked`);
    }
    if (task.proposal !== undefined) {
      const proposal = task.proposal as unknown;
      if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
        errors.push(`State: ${card.id} proposal must be an object`);
      } else {
        const p = proposal as Partial<Proposal>;
        if (typeof p.by !== 'string' || !isKnownAgent(p.by)) errors.push(`State: ${card.id} proposal has unknown proposer ${String(p.by)}`);
        if (typeof p.at !== 'string' || !Number.isFinite(Date.parse(p.at))) errors.push(`State: ${card.id} proposal has an invalid time`);
        if (typeof p.why !== 'string' || !p.why.trim()) errors.push(`State: ${card.id} proposal has no reason`);
      }
    }
    if (task.decline !== undefined) {
      const decline = task.decline as unknown;
      if (!decline || typeof decline !== 'object' || Array.isArray(decline)) {
        errors.push(`State: ${card.id} decline must be an object`);
      } else {
        const d = decline as Partial<Decline>;
        if (typeof d.by !== 'string' || !isKnownAgent(d.by)) errors.push(`State: ${card.id} decline has unknown taskmaster ${String(d.by)}`);
        if (typeof d.at !== 'string' || !Number.isFinite(Date.parse(d.at))) errors.push(`State: ${card.id} decline has an invalid time`);
        if (typeof d.note !== 'string' || !d.note.trim()) errors.push(`State: ${card.id} decline has no note`);
      }
    }
    if (task.suggestions !== undefined) {
      if (!Array.isArray(task.suggestions)) {
        errors.push(`State: ${card.id} suggestions must be a list`);
      } else {
        task.suggestions.forEach((raw, index) => {
          const label = `State: ${card.id} suggestion ${index + 1}`;
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            errors.push(`${label} is invalid`);
            return;
          }
          if (typeof raw.agent !== 'string' || !isKnownAgent(raw.agent)) errors.push(`${label} has unknown author ${String(raw.agent)}`);
          if (typeof raw.at !== 'string' || !Number.isFinite(Date.parse(raw.at))) errors.push(`${label} has an invalid time`);
          if (typeof raw.note !== 'string' || !raw.note.trim()) errors.push(`${label} is empty`);
          if (raw.dismissedAt !== undefined && (typeof raw.dismissedAt !== 'string' || !Number.isFinite(Date.parse(raw.dismissedAt)))) {
            errors.push(`${label} has an invalid dismissed time`);
          }
          if (raw.dismissedBy !== undefined && (typeof raw.dismissedBy !== 'string' || !isKnownAgent(raw.dismissedBy))) {
            errors.push(`${label} has an invalid dismisser`);
          }
        });
      }
    }
    if (card.seed && task.status !== 'accepted') errors.push(`State: seed task ${card.id} must be completed`);
    const issues = cardReadyIssues(card);
    if (issues.length > 0) {
      if (task.status === 'ready' || task.status === 'in_review') {
        errors.push(`State: ${task.status === 'in_review' ? 'in_review' : 'ready'} task ${card.id} needs refinement: ${issues.join('; ')}`);
      } else if (task.status === 'blocked' && depsOk && !isProposalCard(task)) {
        needsRefinement.push(card.id);
      } else {
        thinOther.push(card.id);
      }
    }
  }
  const listIds = (ids: string[]): string => `${ids.slice(0, 12).join(', ')}${ids.length > 12 ? `, and ${ids.length - 12} more` : ''}`;
  if (needsRefinement.length > 0) {
    warnings.push(`Needs refinement (${needsRefinement.length}): ${listIds(needsRefinement)} (dependencies met, but the card lacks real Context / Why or a bun Test command)`);
  }
  if (thinOther.length > 0) {
    warnings.push(`${thinOther.length} card(s) have thin Context / Why or Test command: ${listIds(thinOther)}`);
  }
  for (const id of Object.keys(state.tasks)) {
    if (!byId.has(id)) errors.push(`State: unknown task ${id}`);
  }

  const active = activeTaskCards(cards, state);
  const byAgent = new Map<string, string[]>();
  for (const card of active) {
    const agent = state.tasks[card.id]?.claim?.agent ?? '';
    const list = byAgent.get(agent) ?? [];
    list.push(card.id);
    byAgent.set(agent, list);
  }
  for (const [agent, ids] of byAgent) {
    const activeIds = ids.filter((id) => state.tasks[id]?.claim?.parked !== true);
    const parkedIds = ids.filter((id) => state.tasks[id]?.claim?.parked === true);
    if (activeIds.length > 1) errors.push(`State: agent ${agent} holds multiple active tasks: ${activeIds.join(', ')}`);
    if (parkedIds.length > 1) errors.push(`State: agent ${agent} holds multiple parked tasks: ${parkedIds.join(', ')}`);
  }
  const locked = cards.filter((card) => {
    const status = state.tasks[card.id]?.status;
    return status === 'claimed' || status === 'in_review';
  });
  for (let i = 0; i < locked.length; i++) {
    for (let j = i + 1; j < locked.length; j++) {
      const overlap = findPathOverlap(locked[i], locked[j]);
      if (overlap) {
        errors.push(`State: active locks overlap: ${locked[i].id} (${overlap.pa}) and ${locked[j].id} (${overlap.pb})`);
      }
    }
  }

  if (state.live !== undefined) {
    if (typeof state.live !== 'object' || state.live === null || Array.isArray(state.live)) {
      errors.push('State: live must be an object keyed by agent name');
    } else {
      for (const [agent, line] of Object.entries(state.live)) {
        if (!isKnownAgent(agent)) errors.push(`State: live line for unknown agent ${agent}`);
        if (!line || typeof line !== 'object') {
          errors.push(`State: live line for ${agent} is invalid`);
          continue;
        }
        const note = line.note;
        const since = line.since;
        if (typeof note !== 'string' || !note.trim()) errors.push(`State: live line for ${agent} is empty`);
        else if (/[\r\n]/.test(note)) errors.push(`State: live line for ${agent} must be one line`);
        else if (note.length > LIVE_NOTE_MAX) errors.push(`State: live line for ${agent} is longer than ${LIVE_NOTE_MAX} characters`);
        if (typeof since !== 'string' || !Number.isFinite(Date.parse(since))) {
          errors.push(`State: live line for ${agent} has an invalid time`);
        }
        if (line.cardId !== undefined && (typeof line.cardId !== 'string' || !line.cardId.trim())) {
          errors.push(`State: live line for ${agent} has an invalid cardId`);
        }
      }
    }
  }

  if (state.activity !== undefined) {
    if (typeof state.activity !== 'object' || state.activity === null || Array.isArray(state.activity)) {
      errors.push('State: activity must be an object keyed by agent name');
    } else {
      const kinds = ['claimed', 'parked', 'submitted', 'note', 'live'];
      for (const [agent, entry] of Object.entries(state.activity)) {
        if (!isKnownAgent(agent)) errors.push(`State: activity for unknown agent ${agent}`);
        if (!entry || typeof entry !== 'object') {
          errors.push(`State: activity for ${agent} is invalid`);
          continue;
        }
        if (typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at))) {
          errors.push(`State: activity for ${agent} has an invalid time`);
        }
        if (typeof entry.kind !== 'string' || !kinds.includes(entry.kind)) {
          errors.push(`State: activity for ${agent} has an invalid kind`);
        }
        if (typeof entry.doing !== 'string' || !entry.doing.trim()) {
          errors.push(`State: activity for ${agent} is empty`);
        } else if (/[\r\n]/.test(entry.doing)) {
          errors.push(`State: activity for ${agent} must be one line`);
        }
      }
    }
  }

  if (state.activeSlots !== undefined) {
    if (typeof state.activeSlots !== 'object' || state.activeSlots === null || Array.isArray(state.activeSlots)) {
      errors.push('State: activeSlots must be an object keyed by agent name');
    } else {
      const perAccount = new Map<string, number>();
      for (const [agent, at] of Object.entries(state.activeSlots)) {
        if (!isRosterAgent(agent)) errors.push(`State: active slot for non-roster agent ${agent}`);
        if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) {
          errors.push(`State: active slot for ${agent} has an invalid time`);
        }
        const account = agentAccount(agent);
        if (account) perAccount.set(account, (perAccount.get(account) ?? 0) + 1);
      }
      for (const group of ACCOUNT_GROUPS) {
        const count = perAccount.get(group.account) ?? 0;
        if (count > group.maxActiveChats) {
          errors.push(`State: account ${group.account} has ${count} active slots (max ${group.maxActiveChats})`);
        }
      }
    }
  }

  const legacyState = state as unknown as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(legacyState, 'allHands')) {
    errors.push('State: allHands is not valid in state version 3 (all-hands mode was removed)');
  }

  const rawHandoffs = legacyState.handoffs;
  if (rawHandoffs !== undefined) {
    if (typeof rawHandoffs !== 'object' || rawHandoffs === null || Array.isArray(rawHandoffs)) {
      errors.push('State: handoffs must be an object keyed by slot name');
    } else {
      for (const [agent, raw] of Object.entries(rawHandoffs as Record<string, unknown>)) {
        if (!isRosterAgent(agent)) errors.push(`State: handoff for non-roster agent ${agent}`);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          errors.push(`State: handoff for ${agent} is invalid`);
          continue;
        }
        const handoff = raw as { at?: unknown; note?: unknown; cardId?: unknown };
        if (!isIsoTime(handoff.at)) errors.push(`State: handoff for ${agent} has an invalid time`);
        if (typeof handoff.note !== 'string' || !handoff.note.trim()) errors.push(`State: handoff for ${agent} is empty`);
        else {
          if (/[\r\n]/.test(handoff.note)) errors.push(`State: handoff for ${agent} must be one line`);
          if (handoff.note.length > HANDOFF_NOTE_MAX) errors.push(`State: handoff for ${agent} is longer than ${HANDOFF_NOTE_MAX} characters`);
        }
        if (handoff.cardId !== undefined) {
          if (typeof handoff.cardId !== 'string' || !handoff.cardId.trim()) errors.push(`State: handoff for ${agent} has an invalid cardId`);
          else if (!byId.has(handoff.cardId)) errors.push(`State: handoff for ${agent} references unknown card ${handoff.cardId}`);
        }
      }
    }
  }

  return { errors, warnings, needsRefinement };
}

/** Card-only validation used by `board verify --cards-only` and CI before runtime state exists. */
export function validateCardsOnly(cards: TaskCard[]): { errors: string[]; warnings: string[]; needsRefinement: string[] } {
  const { errors, warnings } = validateCardPool(cards);
  const needsRefinement = cards.filter((card) => !cardReady(card)).map((card) => card.id);
  const listIds = (ids: string[]): string => `${ids.slice(0, 12).join(', ')}${ids.length > 12 ? `, and ${ids.length - 12} more` : ''}`;
  if (needsRefinement.length > 0) {
    warnings.push(`Needs refinement (${needsRefinement.length}): ${listIds(needsRefinement)} (missing real Context / Why or a bun Test command)`);
  }
  return { errors, warnings, needsRefinement };
}

export function validateCardInput(input: {
  id?: string;
  title?: string;
  stage?: number;
  lane?: string;
  size?: string;
  deps?: string[];
  writePaths?: string[];
  acceptance?: string[];
  integration?: boolean;
}): string[] {
  const errors: string[] = [];
  if (!input.id || !/^[A-Z]+-\d{3}$/.test(input.id)) errors.push('id must match LANE-000 (for example FND-017)');
  if (!input.title || !input.title.trim()) errors.push('--title is required');
  const lane = input.lane ? LANE_BY_ID.get(input.lane) : undefined;
  if (!lane) errors.push(`unknown lane ${input.lane ?? '(missing)'}`);
  else if (input.id && !input.id.startsWith(`${lane.prefix}-`)) errors.push(`id prefix must be ${lane.prefix} for lane ${lane.id}`);
  if (!Number.isInteger(input.stage) || (input.stage as number) < 0 || (input.stage as number) > 4) errors.push('--stage must be 0..4');
  if (!input.size || !['S', 'M', 'L'].includes(input.size)) errors.push('--size must be S, M, or L');
  if (!input.writePaths || input.writePaths.length === 0) errors.push('--write is required');
  if (!input.acceptance || input.acceptance.length === 0) errors.push('--accept is required');
  for (const writePath of input.writePaths ?? []) {
    const normalized = normalizePath(writePath);
    if (!normalized || normalized.startsWith('/') || normalized.includes('..')) errors.push(`bad write path ${writePath}`);
    if (!input.integration && hasGlob(writePath)) errors.push(`write path ${writePath} uses a glob; set integration: true or list explicit files`);
    for (const forbidden of FORBIDDEN_WRITE_PREFIXES) {
      if (normalized === forbidden || normalized.startsWith(`${forbidden}/`) || pathCovers(writePath, `${forbidden}/x`)) {
        errors.push(`write path ${writePath} covers read-only area ${forbidden}`);
      }
    }
    const shared = coversShared(writePath);
    if (shared && !input.integration) errors.push(`write path ${writePath} covers shared file or area ${shared}; set integration: true`);
  }
  return errors;
}
