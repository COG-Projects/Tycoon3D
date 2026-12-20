// Card authoring: add, propose, suggest, dismiss, approve and decline.

import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { activeTaskCards, findClaimConflict, findPathOverlap } from './queries';
import { coversIntegrationQueue, coversShared, isIntegrationCard, pathsOverlap } from './cards';
import { depsAccepted, isDeclinedProposal, isPendingProposal, isProposalCard, writeState } from './state';
import { LANE_BY_ID, nowIso } from './types';
import { recordActivity } from './slots';
import { requireRosterAgent, requireTaskmaster } from './args';
import { simplifyText } from './board-activity';
import { validateCardInput } from './validate';
import type { BoardState, Ctx, Flags, LaneDef, LaneId, TaskCard } from './types';

export function cmdAdd(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): string {
  const id = typeof flags.id === 'string' ? flags.id.trim() : '';
  const title = typeof flags.title === 'string' ? flags.title.trim() : '';
  const stage = Number(flags.stage);
  const lane = typeof flags.lane === 'string' ? flags.lane.trim() : '';
  const size = typeof flags.size === 'string' ? flags.size.trim() : '';
  const deps = typeof flags.deps === 'string' && flags.deps !== 'none' ? flags.deps.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const rawWrite = flags.write;
  const writePaths = Array.isArray(rawWrite) ? rawWrite.map(String) : typeof rawWrite === 'string' ? rawWrite.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const rawAccept = flags.accept;
  const acceptance = Array.isArray(rawAccept) ? rawAccept.map(String) : typeof rawAccept === 'string' ? rawAccept.split('|').map((s) => s.trim()).filter(Boolean) : [];
  const integration = flags.integration === true || flags.integration === 'true';
  const why = typeof flags.why === 'string' ? flags.why.trim() : '';
  const testCommand = typeof flags.test === 'string' ? flags.test.trim() : '';
  const summary = typeof flags.summary === 'string' ? flags.summary.trim() : '';
  const outOfScope = typeof flags['out-of-scope'] === 'string' ? flags['out-of-scope'].trim() : '';
  const agent = requireTaskmaster(ctx, flags);

  const input = { id, title, stage, lane, size, deps, writePaths, acceptance, integration };
  const errors = [...validateNewCardText({ title, why, testCommand }), ...validateCardInput(input)];
  if (errors.length > 0) throw new Error(`Cannot add card:\n  - ${errors.join('\n  - ')}`);
  if (cards.some((card) => card.id === id)) throw new Error(`Card ${id} already exists.`);
  const unknownDeps = deps.filter((dep) => !cards.some((card) => card.id === dep));
  if (unknownDeps.length > 0) throw new Error(`Unknown dependency in --deps: ${unknownDeps.join(', ')}`);
  for (const depId of deps) {
    const dep = cards.find((card) => card.id === depId)!;
    if (dep.stage > stage) throw new Error(`Card ${id} (stage ${stage}) cannot depend on later-stage ${depId} (stage ${dep.stage}).`);
  }
  if (!integration) {
    for (const other of cards) {
      if (other.integration) continue;
      const overlap = findPathOverlap(other, { ...other, id, writePaths });
      if (overlap) throw new Error(`Write-path overlap with ${other.id}: ${overlap.pa} vs ${overlap.pb}`);
    }
  }

  const fm: string[] = [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    `stage: ${stage}`,
    `lane: ${lane}`,
    `size: ${size}`,
    'planned: false',
    deps.length > 0 ? `deps: [${deps.join(', ')}]` : 'deps: []',
    'write_paths:',
    ...writePaths.map((p) => `  - ${p}`),
    'acceptance:',
    ...acceptance.map((a) => `  - ${a}`),
  ];
  if (integration) fm.push('integration: true');
  fm.push('---', '');
  const body = buildCardBody({
    id,
    title,
    summary: defaultCardSummary(why, title, summary),
    why,
    stage,
    lane,
    size,
    deps,
    writePaths,
    acceptance,
    integration,
    testCommand,
    outOfScope,
    notes: `Added by ${agent} (board add). The Context / Why and acceptance checks above are the worker's brief. Edit only the write paths. Run the Test command and \`bun run check\` before you submit. Do not edit task cards or board state.`,
  });
  const file = path.join(ctx.backlogDir, `${id}.md`);
  if (!existsSync(ctx.backlogDir)) throw new Error(`Backlog folder not found: ${ctx.backlogDir}`);
  writeFileSync(file, `${fm.join('\n')}\n${body}`, 'utf8');

  const card: TaskCard = {
    id, title, stage, lane: lane as LaneId, size: size as 'S' | 'M' | 'L', deps,
    writePaths, acceptance, integration, seed: false, planned: false, file: `${id}.md`,
  };
  cards.push(card);
  const at = nowIso(ctx);
  state.tasks[id] = {
    status: depsAccepted(card, state) ? 'ready' : 'blocked',
    claim: null,
    history: [{ at, event: 'added', agent, note: title }],
  };
  writeState(ctx, state);
  return id;
}

export const TITLE_STOP_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'for', 'of', 'to', 'in', 'on', 'with', 'via', 'from', 'by', 'at', 'new']);

export function titleTokens(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && !TITLE_STOP_WORDS.has(token));
}

/** Word overlap score (Jaccard) between two card titles, 0..1. */
export function titleSimilarity(a: string, b: string): number {
  const ta = new Set(titleTokens(a));
  const tb = new Set(titleTokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const token of ta) if (tb.has(token)) common++;
  return common / (ta.size + tb.size - common);
}

/** True when two titles are the same or nearly the same (shared words, not spelling). */
export function titlesNearlySame(a: string, b: string): boolean {
  const na = a.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const nb = b.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!na || !nb) return false;
  if (na === nb) return true;
  return titleSimilarity(a, b) >= 0.6;
}

export const MIN_CONTEXT_CHARS = 12;

/** True when context text is empty or only repeats the card title (no real reason). */
export function isTitleRepeatingText(text: string, title: string): boolean {
  const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const t = norm(text);
  const h = norm(title);
  if (!t) return true;
  if (t === h) return true;
  const titleTokens = new Set(h.split(' ').filter(Boolean));
  const textTokens = t.split(' ').filter(Boolean);
  if (textTokens.length > 0 && textTokens.every((token) => titleTokens.has(token) || TITLE_STOP_WORDS.has(token))) return true;
  return titlesNearlySame(text, title) && titleSimilarity(text, title) >= 0.85;
}

/** Rules for new cards and proposals: real --why context that is not the title, plus a focused --test command. */
export function validateNewCardText(input: { title: string; why: string; testCommand: string }): string[] {
  const errors: string[] = [];
  const why = input.why.trim();
  if (!why) {
    errors.push('--why is required: say why the change is needed and what the current behaviour is');
  } else if (/[\r\n]/.test(why)) {
    errors.push('Keep --why on one line.');
  } else if (why.length < MIN_CONTEXT_CHARS) {
    errors.push(`--why is too short (${why.length} characters): give at least ${MIN_CONTEXT_CHARS} characters of context`);
  } else if (isTitleRepeatingText(why, input.title)) {
    errors.push('--why only repeats the title: say why the change is needed and what the current behaviour is');
  }
  const test = input.testCommand.trim();
  if (!test) {
    errors.push('--test is required: name the focused test command, for example bun test tests/<area>/');
  } else if (/[\r\n]/.test(test)) {
    errors.push('Keep --test on one line.');
  } else if (test.length < 3) {
    errors.push('--test is too short: name the focused test command.');
  }
  return errors;
}

/** Summary for a new card: explicit --summary, else the first sentence of the context. */
export function defaultCardSummary(why: string, title: string, explicit = ''): string {
  const given = explicit.replace(/\s+/g, ' ').trim();
  if (given) return /[.!?]$/.test(given) ? given : `${given}.`;
  const flat = why.replace(/\s+/g, ' ').trim();
  const first = flat ? flat.split(/(?<=[.!?])\s/)[0].trim() : '';
  const sentence = first || title;
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

/** Markdown body for a new card or proposal: Summary, Context / Why, Scope, Acceptance checks, Test command, optional Out of scope, Notes. */
export function buildCardBody(input: {
  id: string;
  title: string;
  summary: string;
  why: string;
  stage: number;
  lane: string;
  size: string;
  deps: string[];
  writePaths: string[];
  acceptance: string[];
  integration: boolean;
  testCommand: string;
  outOfScope: string;
  notes: string;
}): string {
  const lines: string[] = [
    `# ${input.id} — ${input.title}`,
    '',
    '## Summary',
    '',
    input.summary,
    '',
    '## Context / Why',
    '',
    input.why,
    '',
    '## Scope',
    '',
    `- Stage: ${input.stage}`,
    `- Lane: ${input.lane}`,
    `- Size: ${input.size}`,
    `- Dependencies: ${input.deps.length > 0 ? input.deps.join(', ') : 'none'}`,
    `- Write paths: ${input.writePaths.join(', ')}`,
    ...(input.integration ? ['- Integration task: yes (shared file, shared area or integration queue file)'] : []),
    '',
    '## Acceptance checks',
    '',
    ...input.acceptance.map((check) => `- ${check}`),
    '',
    '## Test command',
    '',
    `\`${input.testCommand}\``,
    '',
  ];
  const outOfScope = input.outOfScope.trim();
  if (outOfScope) lines.push('## Out of scope', '', outOfScope, '');
  lines.push('## Notes', '', input.notes, '');
  return lines.join('\n');
}

export function nextCardId(cards: TaskCard[], lane: LaneDef): string {
  let max = 0;
  const pattern = new RegExp(`^${lane.prefix}-(\\d+)$`);
  for (const card of cards) {
    const match = pattern.exec(card.id);
    if (match) max = Math.max(max, Number.parseInt(match[1], 10));
  }
  return `${lane.prefix}-${String(max + 1).padStart(3, '0')}`;
}

export function findProposalDuplicate(
  cards: TaskCard[],
  candidate: { id: string; title: string; writePaths: string[] },
): { card: TaskCard; reason: string } | null {
  const sameId = cards.find((card) => card.id === candidate.id);
  if (sameId) return { card: sameId, reason: `same ID ${candidate.id}` };
  for (const card of cards) {
    for (const mine of candidate.writePaths) {
      for (const theirs of card.writePaths) {
        if (pathsOverlap(mine, theirs)) return { card, reason: `same write paths (${mine} vs ${theirs})` };
      }
    }
  }
  let best: { card: TaskCard; score: number } | null = null;
  for (const card of cards) {
    if (!titlesNearlySame(candidate.title, card.title)) continue;
    const score = titleSimilarity(candidate.title, card.title);
    if (!best || score > best.score) best = { card, score };
  }
  if (best) return { card: best.card, reason: 'nearly the same title' };
  return null;
}

/**
 * Propose a new card. Any current roster slot may propose. The card is saved
 * as a blocked card with a proposal flag (proposer, time, why) in state and
 * docs/backlog. Duplicates (same write paths, ID or a nearly same title)
 * create nothing and point to `board suggest <CARD-ID>` instead.
 */
export function cmdPropose(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): string {
  const agent = requireRosterAgent(ctx, flags);
  const title = typeof flags.title === 'string' ? flags.title.trim() : '';
  const laneId = typeof flags.lane === 'string' ? flags.lane.trim() : '';
  const why = typeof flags.why === 'string' ? flags.why.trim() : '';
  if (!title) throw new Error('Propose needs a title: use --title "<text>".');
  if (/[\r\n]/.test(title)) throw new Error('Keep the title on one line.');
  const lane = LANE_BY_ID.get(laneId);
  if (!lane) throw new Error(`Unknown lane: ${laneId || '(missing)'}. Use --lane <lane>.`);
  if (!why) throw new Error('Propose needs a reason: use --why "<reason and source card or PR>".');
  if (/[\r\n]/.test(why)) throw new Error('Keep --why on one line.');
  const testCommand = typeof flags.test === 'string' ? flags.test.trim() : '';
  const summary = typeof flags.summary === 'string' ? flags.summary.trim() : '';
  const outOfScope = typeof flags['out-of-scope'] === 'string' ? flags['out-of-scope'].trim() : '';
  const stage = flags.stage === undefined ? 4 : Number(flags.stage);
  const size = flags.size === undefined ? 'M' : String(flags.size).trim();
  const rawWrite = flags.write;
  const writePaths = Array.isArray(rawWrite)
    ? rawWrite.map(String)
    : typeof rawWrite === 'string' && rawWrite.trim()
      ? rawWrite.split(',').map((item) => item.trim()).filter(Boolean)
      : [];
  const rawAccept = flags.accept;
  const acceptance = Array.isArray(rawAccept)
    ? rawAccept.map(String)
    : typeof rawAccept === 'string' && rawAccept.trim()
      ? rawAccept.split('|').map((item) => item.trim()).filter(Boolean)
      : [];
  const requestedId = typeof flags.id === 'string' ? flags.id.trim() : '';
  const id = requestedId || nextCardId(cards, lane);
  const effectiveWrite = writePaths.length > 0 ? writePaths : [`docs/design/${id}.md`];
  const effectiveAccept = acceptance.length > 0 ? acceptance : ['Taskmaster reviews the proposal and the card scope'];
  const integration =
    flags.integration === true ||
    flags.integration === 'true' ||
    effectiveWrite.some((writePath) => coversShared(writePath) !== null || coversIntegrationQueue(writePath) !== null);

  const input = { id, title, stage, lane: laneId, size, deps: [], writePaths: effectiveWrite, acceptance: effectiveAccept, integration };
  const errors = [...validateNewCardText({ title, why, testCommand }), ...validateCardInput(input)];
  if (errors.length > 0) throw new Error(`Cannot propose card:\n  - ${errors.join('\n  - ')}`);

  const duplicate = findProposalDuplicate(cards, { id, title, writePaths: effectiveWrite });
  if (duplicate) {
    throw new Error(
      `Propose rejected: ${duplicate.card.id} (${duplicate.card.title}) already covers this (${duplicate.reason}). No card was created.\n` +
        `Use instead: bun run board suggest ${duplicate.card.id} --agent ${agent} --note "<change>"`,
    );
  }

  const at = nowIso(ctx);
  const fm: string[] = [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    `stage: ${stage}`,
    `lane: ${laneId}`,
    `size: ${size}`,
    'planned: false',
    'deps: []',
    'write_paths:',
    ...effectiveWrite.map((item) => `  - ${item}`),
    'acceptance:',
    ...effectiveAccept.map((item) => `  - ${item}`),
  ];
  if (integration) fm.push('integration: true');
  fm.push('---', '');
  const body = buildCardBody({
    id,
    title,
    summary: defaultCardSummary(why, title, summary),
    why,
    stage,
    lane: laneId,
    size,
    deps: [],
    writePaths: effectiveWrite,
    acceptance: effectiveAccept,
    integration,
    testCommand,
    outOfScope,
    notes: `Proposed by ${agent} at ${at}. This card stays blocked and cannot be claimed until a taskmaster approves it: \`bun run board approve ${id} --agent <taskmaster>\`. A taskmaster can decline it with \`bun run board decline ${id} --agent <taskmaster> --note "<why>"\`. Do not edit task cards or board state.`,
  });
  const file = path.join(ctx.backlogDir, `${id}.md`);
  if (!existsSync(ctx.backlogDir)) throw new Error(`Backlog folder not found: ${ctx.backlogDir}`);
  writeFileSync(file, `${fm.join('\n')}\n${body}`, 'utf8');

  const card: TaskCard = {
    id, title, stage, lane: laneId as LaneId, size: size as 'S' | 'M' | 'L', deps: [],
    writePaths: effectiveWrite, acceptance: effectiveAccept, integration, seed: false, planned: false, file: `${id}.md`,
  };
  cards.push(card);
  state.tasks[id] = {
    status: 'blocked',
    claim: null,
    proposal: { by: agent, at, why },
    history: [{ at, event: 'proposed', agent, note: why }],
  };
  recordActivity(state, agent, at, 'note', simplifyText(`Proposed ${id}`), id, title);
  writeState(ctx, state);
  return id;
}

/** Save a suggestion on any open card. Never changes the card status. */
export function cmdSuggest(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board suggest <task-id> --agent <name> --note "<change>"');
  const agent = requireRosterAgent(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status === 'accepted') throw new Error(`Task ${id} is completed; suggestions only work on open cards.`);
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Suggest needs text: use --note "<change>".');
  if (/[\r\n]/.test(note)) throw new Error('Keep the suggestion on one line.');
  const at = nowIso(ctx);
  if (!Array.isArray(task.suggestions)) task.suggestions = [];
  task.suggestions.push({ at, agent, note });
  task.history.push({ at, event: 'suggested', agent, note });
  recordActivity(state, agent, at, 'note', simplifyText(`Suggested a change to ${id}`), id, card.title);
  writeState(ctx, state);
  console.log(`Suggestion saved on ${id} by ${agent}. The card status did not change.`);
  console.log(`Note: ${note}`);
}

/** Dismiss a suggestion on a card. Taskmaster-only. */
export function cmdDismiss(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board dismiss <task-id> --agent <taskmaster> [--index <n>] [--note "<why>"]');
  const agent = requireTaskmaster(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  const list = Array.isArray(task.suggestions) ? task.suggestions : [];
  if (list.length === 0) throw new Error(`Task ${id} has no suggestions to dismiss.`);
  let index = -1;
  if (flags.index !== undefined) {
    const wanted = Number(flags.index);
    if (!Number.isInteger(wanted) || wanted < 1 || wanted > list.length) {
      throw new Error(`--index must be a suggestion number from 1 to ${list.length} (1 = oldest).`);
    }
    if (list[wanted - 1].dismissedAt) throw new Error(`Suggestion ${wanted} on ${id} is already dismissed.`);
    index = wanted - 1;
  } else {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!list[i].dismissedAt) {
        index = i;
        break;
      }
    }
    if (index === -1) throw new Error(`Task ${id} has no open suggestions to dismiss.`);
  }
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  const at = nowIso(ctx);
  const suggestion = list[index];
  suggestion.dismissedAt = at;
  suggestion.dismissedBy = agent;
  if (note) suggestion.dismissNote = note;
  task.history.push({
    at,
    event: 'dismissed',
    agent,
    note: `Dismissed suggestion ${index + 1} from ${suggestion.agent}${note ? `: ${note}` : ''}`,
  });
  recordActivity(state, agent, at, 'note', simplifyText(`Dismissed a suggestion on ${id}`), id, card.title);
  writeState(ctx, state);
  console.log(`Dismissed suggestion ${index + 1} on ${id} by ${suggestion.agent} for ${agent}.`);
}

/**
 * Approve a pending proposal. Taskmaster-only. Checks lane prefix, deps and
 * write-path overlap with active cards, clears the proposal flag, recomputes
 * ready or blocked from deps, records history and makes the card claimable.
 */
export function cmdApprove(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board approve <task-id> --agent <taskmaster>');
  const agent = requireTaskmaster(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (isDeclinedProposal(task)) throw new Error(`Task ${id} was declined and cannot be approved.`);
  if (!isPendingProposal(task)) throw new Error(`Task ${id} is not a pending proposal.`);

  const lane = LANE_BY_ID.get(card.lane);
  if (!lane) throw new Error(`Cannot approve ${id}: unknown lane ${card.lane}.`);
  if (!card.id.startsWith(`${lane.prefix}-`)) {
    throw new Error(`Cannot approve ${id}: lane ${card.lane} needs an id with prefix ${lane.prefix}-.`);
  }
  const errors = validateCardInput({
    id: card.id,
    title: card.title,
    stage: card.stage,
    lane: card.lane,
    size: card.size,
    deps: card.deps,
    writePaths: card.writePaths,
    acceptance: card.acceptance,
    integration: isIntegrationCard(card),
  });
  if (errors.length > 0) throw new Error(`Cannot approve ${id}:\n  - ${errors.join('\n  - ')}`);
  const unknownDeps = card.deps.filter((dep) => !cards.some((item) => item.id === dep));
  if (unknownDeps.length > 0) throw new Error(`Cannot approve ${id}: unknown dependency ${unknownDeps.join(', ')}.`);
  for (const depId of card.deps) {
    const dep = cards.find((item) => item.id === depId)!;
    if (dep.stage > card.stage) {
      throw new Error(`Cannot approve ${id} (stage ${card.stage}): dependency ${depId} is in a later stage (${dep.stage}).`);
    }
  }
  const active = activeTaskCards(cards, state);
  const conflict = findClaimConflict(card, active);
  if (conflict) {
    throw new Error(`Cannot approve ${id}: write path overlap with active task ${conflict.other.id}: ${conflict.pa} vs ${conflict.pb}`);
  }
  if (!card.integration) {
    for (const other of cards) {
      if (other.id === id || other.integration) continue;
      // Proposed and declined cards do not lock write paths.
      if (isProposalCard(state.tasks[other.id])) continue;
      const overlap = findPathOverlap(card, other);
      if (overlap) {
        throw new Error(`Cannot approve ${id}: write-path overlap with ${other.id}: ${overlap.pa} vs ${overlap.pb}`);
      }
    }
  }

  const proposer = task.proposal?.by ?? 'unknown';
  const at = nowIso(ctx);
  delete task.proposal;
  task.status = depsAccepted(card, state) ? 'ready' : 'blocked';
  task.history.push({ at, event: 'approved', agent, note: `Approved proposal from ${proposer}` });
  recordActivity(state, agent, at, 'note', simplifyText(`Approved ${id}`), id, card.title);
  writeState(ctx, state);
  console.log(`Approved ${id} for ${agent}. Card is now ${task.status} and can be claimed when ready.`);
}

/** Decline a pending proposal. Taskmaster-only. Declined cards cannot be claimed or approved. */
export function cmdDecline(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board decline <task-id> --agent <taskmaster> --note "<why>"');
  const agent = requireTaskmaster(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (isDeclinedProposal(task)) throw new Error(`Task ${id} is already declined.`);
  if (!isPendingProposal(task)) throw new Error(`Task ${id} is not a pending proposal.`);
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Decline needs a reason: use --note "<why>".');
  if (/[\r\n]/.test(note)) throw new Error('Keep the decline note on one line.');
  const at = nowIso(ctx);
  task.decline = { by: agent, at, note };
  task.status = 'blocked';
  task.claim = null;
  task.history.push({ at, event: 'declined', agent, note });
  recordActivity(state, agent, at, 'note', simplifyText(`Declined ${id}`), id, card.title);
  writeState(ctx, state);
  console.log(`Declined ${id} by ${agent}. It cannot be claimed or approved and stays out of ready and blocked counts.`);
}
