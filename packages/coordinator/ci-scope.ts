// Workflow v5 PR scope helper (C3): case-folded scope checks, protected gate
// paths, card/tooling/gate-maintenance PR kinds, case-collision and
// duplicate-case checks. Pure function: callers supply PR metadata, diff
// files, the base card definition, base tracked files and base tooling paths.

import { GATE_MANIFEST_PROTECTED_PATHS } from './contract';
import { definitionIssues, validateAuthoring, type CardDefinition } from './cards';
import { duplicateCasePaths, foldPath, pathMatches, validateRepoPath } from './paths';

export type V5ScopeKind = 'card' | 'tooling' | 'gate-maintenance';

export interface V5ScopeError {
  code: string;
  message: string;
  file?: string;
  pattern?: string;
}

export interface V5ScopeWarning {
  code: string;
  message: string;
  pattern?: string;
}

export interface V5ScopeInput {
  body: string;
  headRef: string;
  baseRef: string;
  changedFiles: readonly string[];
  /** Card definition loaded from the base ref; null/undefined when missing. */
  card?: CardDefinition | null;
  /** Tracked files on the base ref (for authoring warnings and case checks). */
  trackedFiles: readonly string[];
  /** TOOLING_PATHS from the base policy. */
  toolingPaths: readonly string[];
}

export interface V5ScopeResult {
  ok: boolean;
  kind?: V5ScopeKind;
  card_id?: string;
  /** Only card PRs may be auto-enqueued by the coordinator; gate-maintenance PRs never are. */
  auto_enqueue: boolean;
  files: string[];
  errors: V5ScopeError[];
  warnings: V5ScopeWarning[];
}

const CARD_LINE_RE = /^[ \t]*Card:[ \t]*(.*)$/m;
const WORKFLOW_LINE_RE = /^[ \t]*Workflow:[ \t]*(.*)$/m;
const GATE_LINE_RE = /^[ \t]*Gate-Change:[ \t]*(.*)$/m;
const CARD_ID_RE = /^([A-Z][A-Z0-9]*-\d{3})\b/;
const BRANCH_RE = /^card\/([A-Z][A-Z0-9]*-\d{3})-(.+)$/;
const REF_SAFE_RE = /^[A-Za-z0-9._/-]+$/;
const SLOT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isProtected(file: string): boolean {
  return GATE_MANIFEST_PROTECTED_PATHS.some((pattern) => pathMatches(pattern, file));
}

export function evaluateV5Scope(input: V5ScopeInput): V5ScopeResult {
  const errors: V5ScopeError[] = [];
  const warnings: V5ScopeWarning[] = [];
  const body = String(input.body ?? '').replace(/\r\n/g, '\n');
  const headRef = String(input.headRef ?? '').trim();
  const baseRef = String(input.baseRef ?? '').trim();
  const result: V5ScopeResult = { ok: false, auto_enqueue: false, files: [...input.changedFiles], errors, warnings };

  if (!baseRef || !REF_SAFE_RE.test(baseRef) || baseRef.startsWith('-')) errors.push({ code: 'INVALID_REF', message: `PR_BASE_REF "${baseRef}" is not a valid base branch name.` });
  if (!headRef || !REF_SAFE_RE.test(headRef) || headRef.startsWith('-')) errors.push({ code: 'INVALID_REF', message: `PR_HEAD_REF "${headRef}" is not a valid branch name.` });

  const cardLine = CARD_LINE_RE.exec(body);
  const workflowLine = WORKFLOW_LINE_RE.exec(body);
  const gateLine = GATE_LINE_RE.exec(body);
  const hasCard = Boolean(cardLine);
  const hasWorkflow = Boolean(workflowLine) && (workflowLine?.[1] ?? '').trim().length > 0;
  const hasGate = Boolean(gateLine);
  const workflowValue = (workflowLine?.[1] ?? '').trim().toLowerCase();
  const gateReason = (gateLine?.[1] ?? '').trim();
  const cardIdMatch = cardLine ? CARD_ID_RE.exec((cardLine[1] ?? '').trim()) : null;
  const cardId = cardIdMatch?.[1];

  if (hasCard && hasWorkflow) errors.push({ code: 'AMBIGUOUS_MARKER', message: 'PR body has both a Card line and Workflow: tooling; use one.' });
  if (hasGate && (hasCard || hasWorkflow)) errors.push({ code: 'AMBIGUOUS_MARKER', message: 'A Gate-Change PR cannot combine a card or tooling marker; gate changes never combine with card code.' });
  if (hasWorkflow && workflowValue !== 'tooling') errors.push({ code: 'INVALID_MARKER', message: `Workflow line must be "Workflow: tooling" (got "${workflowLine?.[1] ?? ''}").` });
  if (hasCard && !cardId) errors.push({ code: 'INVALID_MARKER', message: 'The Card line must name a card ID such as "Card: FND-047 — Title".' });
  if (hasGate && !gateReason) errors.push({ code: 'GATE_REASON_REQUIRED', message: 'A Gate-Change line needs a reason: "Gate-Change: <reason>".' });

  const markers = [hasCard, hasWorkflow, hasGate].filter(Boolean).length;
  if (markers === 0) {
    errors.push({ code: 'MISSING_MARKER', message: 'PR body needs "Card: <CARD-ID> — <title>", "Workflow: tooling", or "Gate-Change: <reason>".' });
    return result;
  }
  if (hasCard && hasWorkflow) return result;

  const kind: V5ScopeKind = hasGate ? 'gate-maintenance' : hasCard ? 'card' : 'tooling';
  result.kind = kind;
  result.auto_enqueue = kind === 'card';
  if (kind === 'card' && cardId) result.card_id = cardId;
  // Marker and ref errors fail closed before any file or scope analysis.
  if (errors.length > 0) return result;

  // Changed files and base checks.
  const files = [...input.changedFiles];
  if (files.length === 0) errors.push({ code: 'EMPTY_DIFF', message: 'PR diff against the base ref is empty; a PR must change at least one file.' });

  const trackedFiles = [...input.trackedFiles];
  const trackedExact = new Set(trackedFiles);
  const trackedByFold = new Map<string, string[]>();
  for (const file of trackedFiles) {
    const key = foldPath(file);
    const list = trackedByFold.get(key) ?? [];
    list.push(file);
    trackedByFold.set(key, list);
  }
  const duplicateTracked = duplicateCasePaths(trackedFiles);
  if (duplicateTracked.length > 0) {
    errors.push({
      code: 'DUPLICATE_CASE_TRACKED',
      message: `Tracked files contain case-folded duplicates: ${duplicateTracked.map((group) => group.join(' / ')).slice(0, 3).join('; ')}`,
    });
  }

  const changedFolds = new Map<string, string[]>();
  for (const file of files) {
    const invalid = validateRepoPath(file);
    if (invalid) {
      errors.push({ code: 'INVALID_PATH', message: `Changed file path is invalid: ${invalid}`, file });
      continue;
    }
    const key = foldPath(file);
    const list = changedFolds.get(key) ?? [];
    list.push(file);
    changedFolds.set(key, list);
    if (!trackedExact.has(file)) {
      const originals = trackedByFold.get(key);
      const other = originals?.find((name) => name !== file);
      if (other) {
        errors.push({ code: 'CASE_COLLISION', message: `${file} case-folds equal to tracked path ${other} on ${baseRef}; case-only renames and new case-colliding paths are rejected.`, file });
      }
    }
  }
  for (const group of changedFolds.values()) {
    if (group.length > 1) {
      errors.push({ code: 'DUPLICATE_FOLD', message: `Changed files case-fold to the same path: ${group.join(' / ')}` });
    }
  }

  if (kind === 'card' && cardId) {
    const branchMatch = BRANCH_RE.exec(headRef);
    if (!branchMatch) {
      errors.push({
        code: 'BRANCH_INVALID',
        message: `Card PR branch "${headRef || '(empty)'}" must match card/<ID>-<slot> (for example card/${cardId}-agent-a1, optional -q<epoch> suffix).`,
      });
    } else {
      if (branchMatch[1] !== cardId) errors.push({ code: 'BRANCH_MISMATCH', message: `Branch card ID ${branchMatch[1]} does not match Card: ${cardId}.` });
      const rawSlot = branchMatch[2]!;
      const slot = rawSlot.replace(/-q\d+$/, '');
      if (!slot || !SLOT_RE.test(slot) || slot === 'main' || slot === 'HEAD') {
        errors.push({ code: 'BRANCH_INVALID', message: `Card PR branch "${headRef}" has an invalid slot part "${rawSlot}".` });
      }
    }

    const card = input.card ?? null;
    if (!card) {
      errors.push({ code: 'CARD_MISSING', message: `Card ${cardId} is missing from origin/${baseRef} (docs/backlog/${cardId}.md). Merge the card file to ${baseRef} before opening the card PR.` });
    } else {
      if (card.id !== cardId) errors.push({ code: 'CARD_INVALID', message: `Card file for ${cardId} on origin/${baseRef} has id ${card.id}.` });
      for (const issue of definitionIssues(card)) errors.push({ code: 'CARD_INVALID', message: `Card ${cardId}: ${issue}` });
      const authoring = validateAuthoring(card, { trackedFiles });
      for (const issue of authoring) {
        if (issue.code === 'GATE_PATH_PROTECTED') {
          errors.push({ code: 'GATE_PATH_PROTECTED', message: `Card ${cardId}: ${issue.detail}`, ...(issue.pattern ? { pattern: issue.pattern } : {}) });
        } else if (issue.code === 'INVALID_PATH') {
          errors.push({ code: 'INVALID_SCOPE', message: `Card ${cardId}: ${issue.detail}`, ...(issue.pattern ? { pattern: issue.pattern } : {}) });
        } else if (issue.code === 'DUPLICATE_FOLD') {
          errors.push({ code: 'SCOPE_DUPLICATE_FOLD', message: `Card ${cardId}: ${issue.detail}`, ...(issue.pattern ? { pattern: issue.pattern } : {}) });
        } else if (issue.code === 'FORBIDDEN_WRITE_PREFIX') {
          errors.push({ code: 'FORBIDDEN_PATH', message: `Card ${cardId}: ${issue.detail}`, ...(issue.pattern ? { pattern: issue.pattern } : {}) });
        } else {
          warnings.push({ code: issue.code, message: `Card ${cardId}: ${issue.detail}`, ...(issue.pattern ? { pattern: issue.pattern } : {}) });
        }
      }
      for (const file of files) {
        if (validateRepoPath(file)) continue;
        if (isProtected(file)) {
          errors.push({ code: 'GATE_PATH_PROTECTED', message: `Protected gate path cannot be changed by card ${cardId}: ${file}. Use a gate-maintenance PR.`, file });
          continue;
        }
        if (!card.writePaths.some((pattern) => pathMatches(pattern, file))) {
          errors.push({
            code: 'OUT_OF_SCOPE',
            message: `Out-of-scope file for card ${cardId}: ${file}. Card write_paths on origin/${baseRef}: ${card.writePaths.join(', ')}.`,
            file,
          });
        }
      }
    }
  } else if (kind === 'tooling') {
    const toolingPaths = [...input.toolingPaths];
    if (toolingPaths.length === 0) {
      errors.push({ code: 'POLICY_MISSING', message: `Base policy on origin/${baseRef} has no TOOLING_PATHS.` });
    } else {
      for (const file of files) {
        if (validateRepoPath(file)) continue;
        if (file === 'src' || file.startsWith('src/')) {
          errors.push({ code: 'TOOLING_SRC', message: `Tooling PR cannot change src/**: ${file} is a game source file.`, file });
          continue;
        }
        if (isProtected(file)) {
          errors.push({ code: 'GATE_PATH_PROTECTED', message: `Protected gate path needs a gate-maintenance PR (Gate-Change: <reason>): ${file}.`, file });
          continue;
        }
        if (!toolingPaths.some((pattern) => pathMatches(pattern, file))) {
          errors.push({ code: 'OUTSIDE_TOOLING', message: `Tooling PR changes a file outside TOOLING_PATHS: ${file} (base origin/${baseRef}:packages/board/policy.ts).`, file });
        }
      }
    }
  } else {
    // gate-maintenance: only protected gate paths, never src code or card files.
    for (const file of files) {
      if (validateRepoPath(file)) continue;
      if (file === 'src' || file.startsWith('src/')) {
        errors.push({ code: 'GATE_PR_SRC', message: `Gate-maintenance PR cannot change src/**: ${file}.`, file });
        continue;
      }
      if (!isProtected(file)) {
        errors.push({
          code: 'GATE_PR_SCOPE',
          message: `Gate-maintenance PR changes only protected gate paths: ${file} is not protected. Gate changes never combine with card or tooling code.`,
          file,
        });
      }
    }
  }

  result.ok = errors.length === 0;
  return result;
}
