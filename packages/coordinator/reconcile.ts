// Admin repair: reconcile a merged PR that the queue poller lost (for example
// a transient `unknown` ejection to `changes` while the PR actually merged).
// It validates every stored proof, moves the card back to `landing`, restores
// the PR approval fields from the approved review, and queues one `accept_card`
// outbox row. The running coordinator still verifies the PR on GitHub before
// the card becomes `accepted`. See docs/workflow-v5/CONTRACT.md section 6.8.

import { getMeta, parseJson, tx, type Db } from './db';
import { scopeDigest } from './paths';

export interface ReconcileMergedInput {
  db: Db;
  cardId: string;
  prNumber: number;
  by: string;
  dryRun?: boolean;
  now?: number;
}

export interface ReconcileMergedReport {
  ok: boolean;
  dry_run: boolean;
  card_id: string;
  pr_number: number;
  pull_request_id?: number;
  claim_id?: number;
  epoch?: number;
  approved_head_sha?: string;
  expected_merge_sha?: string;
  merged_commit_sha?: string;
  outbox_dedupe_key?: string;
  outbox_state?: string;
  error?: string;
}

export function reconcileMerged(input: ReconcileMergedInput): ReconcileMergedReport {
  const { db, cardId, prNumber, by } = input;
  const dryRun = input.dryRun === true;
  const nowV = input.now ?? Date.now();
  const report: ReconcileMergedReport = { ok: false, dry_run: dryRun, card_id: cardId, pr_number: prNumber };
  const fail = (error: string): ReconcileMergedReport => ({ ...report, ok: false, error });

  const run = (): ReconcileMergedReport => {
    if (!cardId) return fail('card id is required');
    if (!Number.isInteger(prNumber) || prNumber <= 0) return fail('pr number is required');
    const card = db.query('SELECT * FROM cards WHERE id = ?').get(cardId) as any;
    if (!card) return fail(`card ${cardId} not found`);
    if (card.status !== 'changes') {
      return fail(`card ${cardId} is ${card.status}; reconcile-merged only repairs cards in changes`);
    }
    if (Number(card.redefinition_required) !== 0) {
      return fail(`card ${cardId} needs redefinition (redefinition_required=1); use the reviewer pool instead`);
    }
    const prRows = db.query('SELECT * FROM pull_requests WHERE card_id = ? AND pr_number = ? ORDER BY id DESC').all(cardId, prNumber) as any[];
    if (prRows.length === 0) return fail(`no pull request row for card ${cardId} with PR #${prNumber}`);
    const pr = prRows[0];
    if (pr.state === 'merged') return fail(`PR #${prNumber} row is already recorded as merged`);
    if (pr.state !== 'queued' && pr.state !== 'landing') return fail(`PR #${prNumber} row is ${pr.state}, not queued/landing`);
    const mergeSha = String(pr.expected_merge_sha ?? '').toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(mergeSha)) return fail(`PR #${prNumber} row has no expected_merge_sha`);
    if (pr.merge_commit_sha && String(pr.merge_commit_sha).toLowerCase() !== mergeSha) {
      return fail(`PR #${prNumber} merge_commit_sha ${pr.merge_commit_sha} does not equal expected_merge_sha ${mergeSha}`);
    }
    if (pr.group_head_sha && String(pr.group_head_sha).toLowerCase() !== mergeSha) {
      return fail(`PR #${prNumber} group_head_sha ${pr.group_head_sha} does not equal expected_merge_sha ${mergeSha}`);
    }
    const claim = db.query('SELECT * FROM claims WHERE id = ?').get(Number(pr.claim_id)) as any;
    if (!claim) return fail(`claim ${pr.claim_id} for PR #${prNumber} not found`);
    if (claim.card_id !== cardId || Number(claim.epoch) !== Number(pr.epoch)) {
      return fail(`claim ${claim.id} does not match card ${cardId} epoch ${pr.epoch}`);
    }
    const active = db.query('SELECT id FROM claims WHERE card_id = ? AND ended_at IS NULL').get(cardId) as { id: number } | null;
    if (active && Number(active.id) !== Number(claim.id)) {
      return fail(`card ${cardId} has active claim ${active.id} (not claim ${claim.id}); reconcile-merged needs the card to be free`);
    }
    const claimHead = String(claim.head_sha ?? '').toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(claimHead)) return fail(`claim ${claim.id} has no head_sha`);
    if (pr.head_sha && String(pr.head_sha).toLowerCase() !== claimHead) {
      return fail(`PR #${prNumber} head ${pr.head_sha} does not equal claim head ${claimHead}`);
    }

    const review = db
      .query(
        `SELECT * FROM reviews WHERE card_id = ? AND claim_id = ? AND epoch = ? AND state = 'done' AND verdict = 'approved'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(cardId, claim.id, pr.epoch) as any;
    if (!review) return fail(`no approved review for claim ${claim.id} epoch ${pr.epoch}`);
    const approvedHead = String(review.head_sha ?? '').toLowerCase();
    if (approvedHead !== claimHead) return fail(`approved review head ${review.head_sha} does not equal claim head ${claimHead}`);
    if (pr.approved_head_sha && String(pr.approved_head_sha).toLowerCase() !== approvedHead) {
      return fail(`PR row approved head ${pr.approved_head_sha} does not equal approved review head ${approvedHead}`);
    }

    const scope = parseJson<string[]>(card.scope, []);
    const scopeRows = (db.query('SELECT path FROM card_scopes WHERE card_id = ?').all(cardId) as Array<{ path: string }>).map((row) => row.path);
    const recomputed = scopeDigest(scope);
    if (!card.scope_digest || recomputed !== String(card.scope_digest).toLowerCase()) {
      return fail(`card ${cardId} scope_digest does not match its stored scope`);
    }
    if (scopeDigest(scopeRows) !== recomputed || scopeRows.length !== scope.length) {
      return fail(`card ${cardId} scope rows do not match its stored scope`);
    }
    if (String(review.scope_digest ?? '').toLowerCase() !== recomputed) {
      return fail(`approved review scope_digest ${review.scope_digest} does not equal current scope digest ${recomputed}`);
    }

    const manifest = String(getMeta(db, 'gate_manifest_digest') ?? '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(manifest)) return fail('gate manifest digest is missing; run gate-approve first');
    if (getMeta(db, 'gate_manifest_status') && getMeta(db, 'gate_manifest_status') !== 'ok') {
      return fail(`gate manifest status is ${getMeta(db, 'gate_manifest_status')}, not ok`);
    }
    const reviewManifest = String(review.manifest_digest ?? '').toLowerCase();
    if (reviewManifest !== manifest) {
      return fail(`approved review manifest ${review.manifest_digest} does not equal the current gate manifest ${manifest}`);
    }
    if (pr.approved_manifest_digest && String(pr.approved_manifest_digest).toLowerCase() !== manifest) {
      return fail(`PR row manifest ${pr.approved_manifest_digest} does not equal the current gate manifest ${manifest}`);
    }

    const deps = parseJson<string[]>(card.deps, []);
    for (const dep of deps) {
      const depRow = db.query('SELECT status FROM cards WHERE id = ?').get(dep) as { status: string } | null;
      if (!depRow || depRow.status !== 'accepted') return fail(`dependency ${dep} is not accepted`);
    }

    const dedupeKey = `accept:${cardId}:${claim.epoch}:${approvedHead}`;
    const existing = db.query('SELECT id, state FROM outbox WHERE dedupe_key = ?').get(dedupeKey) as { id: number; state: string } | null;
    report.pull_request_id = pr.id;
    report.claim_id = claim.id;
    report.epoch = claim.epoch;
    report.approved_head_sha = approvedHead;
    report.expected_merge_sha = mergeSha;
    report.merged_commit_sha = mergeSha;
    report.outbox_dedupe_key = dedupeKey;
    if (dryRun) {
      report.ok = true;
      report.outbox_state = existing?.state ?? 'pending (would be created)';
      return report;
    }

    // Admin repair sets landing directly: changes -> landing is not a normal
    // transition. accept_card still proves the merge on GitHub before accepted.
    db.query("UPDATE cards SET status = 'landing', updated_at = ? WHERE id = ?").run(nowV, cardId);
    db.query('DELETE FROM locks WHERE card_id = ?').run(cardId);
    db.query(
      `UPDATE pull_requests SET state = 'merged', voided = 0, approved_head_sha = ?, approved_epoch = ?, approved_scope_digest = ?,
         approved_manifest_digest = ?, approved_by = ?, approved_at = ?, merge_commit_sha = ?, merged_commit_sha = ?,
         queue_entry_state = NULL, queue_entry_id = NULL, enqueue_inflight = 0, updated_at = ? WHERE id = ?`,
    ).run(
      approvedHead,
      claim.epoch,
      recomputed,
      manifest,
      review.reviewer_slot ?? null,
      review.updated_at ?? nowV,
      mergeSha,
      mergeSha,
      nowV,
      pr.id,
    );
    const epoch = Number(getMeta(db, 'coordinator_epoch') || '0');
    const payload = JSON.stringify({
      card_id: cardId,
      epoch: claim.epoch,
      claim_id: claim.id,
      pull_request_id: pr.id,
      pr_number: prNumber,
      approved_head_sha: approvedHead,
      merge_commit_sha: mergeSha,
      expected_merge_sha: mergeSha,
    });
    let outboxId: number;
    let outboxState: string;
    if (existing && existing.state !== 'done') {
      db.query(
        `UPDATE outbox SET state = 'pending', payload = ?, attempts = 0, next_try_at = ?, last_error = NULL, fence_epoch = ?, updated_at = ?
         WHERE id = ?`,
      ).run(payload, nowV, epoch, nowV, existing.id);
      outboxId = existing.id;
      outboxState = 'pending';
    } else if (existing) {
      outboxId = existing.id;
      outboxState = existing.state;
    } else {
      const info = db
        .query(
          `INSERT INTO outbox (action, dedupe_key, payload, state, attempts, next_try_at, fence_epoch, created_at, updated_at)
           VALUES ('accept_card', ?, ?, 'pending', 0, ?, ?, ?, ?)`,
        )
        .run(dedupeKey, payload, nowV, epoch, nowV, nowV);
      outboxId = Number(info.lastInsertRowid);
      outboxState = 'pending';
    }
    const event = {
      card_id: cardId,
      pull_request_id: pr.id,
      pr_number: prNumber,
      claim_id: claim.id,
      epoch: claim.epoch,
      approved_head_sha: approvedHead,
      expected_merge_sha: mergeSha,
      outbox_id: outboxId,
      by,
    };
    db.query("INSERT INTO events (target, type, payload, created_at) VALUES ('board', 'card.merge_reconciled', ?, ?)").run(
      JSON.stringify(event),
      nowV,
    );
    db.query("INSERT INTO audit_log (at, actor, action, card_id, details) VALUES (?, ?, 'card.merge_reconciled', ?, ?)").run(
      nowV,
      by,
      cardId,
      JSON.stringify(event),
    );
    report.ok = true;
    report.outbox_state = outboxState;
    return report;
  };

  if (dryRun) return run();
  return tx(db, run);
}
