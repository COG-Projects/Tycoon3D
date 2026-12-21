// v4 -> v5 coordinator card import (C7 cutover step 5). Reads card definition
// files (already parsed by the caller with C3 `importCards`) plus the drained
// v4 statuses, applies v5 safety rules, and writes the initial `cards` and
// `card_scopes` rows into an empty coordinator database.
//
// Open cards that break v5 authoring safety (protected gate paths, invalid or
// duplicate paths, forbidden prefixes, case collisions, or more than the
// 20-file cap without `sweep`) are imported as `blocked` with
// `redefinition_required = 1`, so they can never be claimed until a reviewer
// splits or rewrites them as replacement cards. Accepted cards are imported
// as-is (they are final and hold no locks).

import { validateAuthoring, type CardDefinition } from './cards';
import { tx, type Db } from './db';
import { foldPath, scopeDigest } from './paths';

export type ImportedStatus = 'accepted' | 'ready' | 'blocked';

export interface ImportPlanRow {
  card: CardDefinition;
  v4_status: string;
  status: ImportedStatus;
  redefinition_required: boolean;
  blocked_codes: string[];
}

export interface ImportPlan {
  rows: ImportPlanRow[];
  counts: { accepted: number; ready: number; blocked: number };
  forced_blocked: Array<{ card_id: string; codes: string[] }>;
  unsupported_statuses: string[];
}

export interface ImportSummary {
  ok: true;
  dry_run: boolean;
  total: number;
  counts: { accepted: number; ready: number; blocked: number };
  forced_blocked: Array<{ card_id: string; codes: string[] }>;
}

const V4_STATUS_MAP: Readonly<Record<string, ImportedStatus>> = Object.freeze({
  accepted: 'accepted',
  ready: 'ready',
  blocked: 'blocked',
});

/** Authoring issue codes that make an open card unsafe to claim in v5. */
const UNSAFE_OPEN_CODES: ReadonlySet<string> = new Set([
  'GATE_PATH_PROTECTED',
  'INVALID_PATH',
  'DUPLICATE_FOLD',
  'FORBIDDEN_WRITE_PREFIX',
  'CASE_COLLISION',
  'NEEDS_SWEEP',
]);

/** Plan the import without writing anything. */
export function planCardImport(
  cards: readonly CardDefinition[],
  statuses: Readonly<Record<string, string>>,
  trackedFiles: readonly string[],
): ImportPlan {
  const rows: ImportPlanRow[] = [];
  const counts = { accepted: 0, ready: 0, blocked: 0 };
  const forced_blocked: ImportPlan['forced_blocked'] = [];
  const unsupported = new Set<string>();
  for (const card of cards) {
    const raw = String(statuses[card.id] ?? 'ready').trim().toLowerCase();
    const mapped = V4_STATUS_MAP[raw];
    if (!mapped) {
      unsupported.add(raw || '(empty)');
      continue;
    }
    let status: ImportedStatus = mapped;
    let redefinition = false;
    const codes: string[] = [];
    if (mapped !== 'accepted') {
      const issues = validateAuthoring(card, { trackedFiles }).filter((issue) => UNSAFE_OPEN_CODES.has(issue.code));
      if (issues.length > 0) {
        status = 'blocked';
        redefinition = true;
        for (const issue of issues) if (!codes.includes(issue.code)) codes.push(issue.code);
        forced_blocked.push({ card_id: card.id, codes });
      }
    }
    rows.push({ card, v4_status: raw, status, redefinition_required: redefinition, blocked_codes: codes });
    counts[status] += 1;
  }
  forced_blocked.sort((a, b) => (a.card_id < b.card_id ? -1 : a.card_id > b.card_id ? 1 : 0));
  return { rows, counts, forced_blocked, unsupported_statuses: [...unsupported].sort() };
}

/** Write the planned cards into an empty coordinator DB in one transaction. */
export function importCardsIntoDb(
  db: Db,
  opts: {
    cards: readonly CardDefinition[];
    statuses: Readonly<Record<string, string>>;
    trackedFiles: readonly string[];
    dryRun?: boolean;
    now?: number;
  },
): ImportSummary {
  const plan = planCardImport(opts.cards, opts.statuses, opts.trackedFiles);
  if (plan.unsupported_statuses.length > 0) {
    throw new Error(
      `unsupported v4 status(es) for import: ${plan.unsupported_statuses.join(', ')}; drain v4 before import (allowed: accepted, ready, blocked)`,
    );
  }
  const summary: ImportSummary = {
    ok: true,
    dry_run: Boolean(opts.dryRun),
    total: plan.rows.length,
    counts: plan.counts,
    forced_blocked: plan.forced_blocked,
  };
  if (opts.dryRun) return summary;
  const nowV = opts.now ?? Date.now();
  tx(db, () => {
    const existing = db.query('SELECT COUNT(*) AS n FROM cards').get() as { n: number };
    if (Number(existing.n) > 0) {
      throw new Error(`coordinator database already has ${Number(existing.n)} card(s); import needs an empty database`);
    }
    const insertCard = db.query(
      `INSERT INTO cards (id, title, revision, hash, status, deps, scope, scope_digest, epoch_counter, sweep, redefinition_required, review_round, changes_since, needs_fresh_branch, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?, 0, ?, ?, 0, NULL, 0, ?, ?)`,
    );
    const insertScope = db.query('INSERT INTO card_scopes (card_id, path, folded_key) VALUES (?, ?, ?)');
    const insertAudit = db.query('INSERT INTO audit_log (at, actor, action, card_id, details) VALUES (?, ?, ?, ?, ?)');
    for (const row of plan.rows) {
      const { card } = row;
      insertCard.run(
        card.id,
        card.title,
        card.sha256,
        row.status,
        JSON.stringify(card.deps),
        JSON.stringify(card.writePaths),
        scopeDigest(card.writePaths),
        card.sweep ? 1 : 0,
        row.redefinition_required ? 1 : 0,
        nowV,
        nowV,
      );
      const seen = new Set<string>();
      for (const pattern of card.writePaths) {
        const key = foldPath(pattern);
        if (seen.has(key)) continue;
        seen.add(key);
        insertScope.run(card.id, pattern, key);
      }
      insertAudit.run(
        nowV,
        'cli',
        'card.imported',
        card.id,
        JSON.stringify({ v4_status: row.v4_status, status: row.status, redefinition_required: row.redefinition_required, codes: row.blocked_codes }),
      );
    }
    insertAudit.run(
      nowV,
      'cli',
      'cards.imported',
      null,
      JSON.stringify({ total: summary.total, counts: summary.counts, forced_blocked: summary.forced_blocked.length }),
    );
  });
  return summary;
}

