// C5 queue reconciliation helpers: ejection classification, batched GraphQL
// queue poll query/parser, polling and self-cap constants. The state machine
// lives in core.ts (`applyQueueObservations`); the poller loop is poller.ts.
// See docs/workflow-v5/CONTRACT.md sections 6.6, 6.7 and 7.

import type { GraphQLResult } from './github-api';

/** Cooldown before the one automatic code retry is enqueued again. */
export const QUEUE_RETRY_COOLDOWN_MS = 60_000;
/**
 * Grace window for a queue removal with no known reason (`unknown`): the PR is
 * rechecked for this long before it is ejected to `changes`.
 */
export const QUEUE_TRANSIENT_GRACE_MS = 30_000;
/** Infrastructure failure re-enqueue backoff: 60 s, 5 min, 10 min (last repeats). */
export const INFRA_BACKOFF_MS: readonly number[] = Object.freeze([60_000, 300_000, 600_000]);
/** Circuit breaker window and trip thresholds (PLAN 5.6). */
export const BREAKER_WINDOW_MS = 10 * 60 * 1000;
export const BREAKER_MAX_EJECTIONS = 3;
export const BREAKER_MAX_FAILED_RETRIES = 2;
/** GraphQL self-cap per hour (PLAN 5.7: 3,000 points/hour). */
export const GRAPHQL_SELF_CAP = 3_000;
/** At 60% of the self-cap polls slow to 20 s; at 80% new mutations pause. */
export const POLL_PACE_SLOW_AT = 0.6;
export const POLL_PACE_PAUSE_AT = 0.8;
/** One batched poll query costs 1 GraphQL point (C1-13). */
export const QUEUE_POLL_POINT_COST = 1;
export const POLL_INTERVAL_MS = 10_000;
export const POLL_SLOW_INTERVAL_MS = 20_000;
export const POLL_ACTIVE_INTERVAL_MS = 30_000;
export const POLL_IDLE_INTERVAL_MS = 60_000;

export type EjectionKind = 'code' | 'infra' | 'other' | 'transient';

/**
 * Classify a `RemovedFromMergeQueueEvent.reason`.
 * `failed_checks` is the only reason that charges the code retry budget.
 * Timeouts count as infrastructure failures (no code retry charged).
 * Missing/empty/`unknown` reasons are transient: the poller rechecks the PR
 * for QUEUE_TRANSIENT_GRACE_MS before it treats the removal as real.
 * Manual removal and base conflicts go straight to `changes`.
 */
export function classifyEjection(reason: string | null | undefined): EjectionKind {
  const text = String(reason ?? '').toLowerCase();
  if (text === 'failed_checks') return 'code';
  if (text === 'checks_timed_out' || text === 'timed_out' || text === 'infrastructure') return 'infra';
  if (text === '' || text === 'unknown') return 'transient';
  return 'other';
}

export interface QueueObservation {
  pr_node_id: string;
  head_sha: string | null;
  in_queue: boolean;
  merged: boolean;
  merge_commit_sha: string | null;
  removal_reason: string | null;
  removed_before_commit: string | null;
  /** PR state (`OPEN`, `CLOSED`, `MERGED`); a closed PR is never transient. */
  pr_state?: string | null;
  queue_entry_id: string | null;
  queue_entry_state: string | null;
  /** Merge-group head commit observed while the PR is still in the queue. */
  queue_entry_head_sha?: string | null;
}

/** One global batched GraphQL query for all queued/landing PRs (no per-card polls). */
export const QUEUE_POLL_QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequest {
      id number state merged headRefOid
      mergeCommit { oid }
      isInMergeQueue
      mergeQueueEntry { id state headCommit { oid } }
      timelineItems(last: 5, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) {
        nodes { ... on RemovedFromMergeQueueEvent { createdAt reason beforeCommit { oid } } }
      }
    }
  }
}`;

function lower(value: unknown): string {
  return String(value ?? '').toLowerCase();
}

export function parseQueuePollResult(result: GraphQLResult): QueueObservation[] {
  const nodes = Array.isArray(result?.data?.nodes) ? result.data.nodes : [];
  const observations: QueueObservation[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || !node.id) continue;
    const timeline = Array.isArray(node.timelineItems?.nodes)
      ? node.timelineItems.nodes.filter((entry: any) => entry && typeof entry === 'object')
      : [];
    const removal = timeline.length > 0 ? timeline[timeline.length - 1] : null;
    observations.push({
      pr_node_id: String(node.id),
      head_sha: lower(node.headRefOid) || null,
      in_queue: node.isInMergeQueue === true,
      merged: node.merged === true,
      merge_commit_sha: lower(node.mergeCommit?.oid) || null,
      removal_reason: removal?.reason ?? null,
      removed_before_commit: lower(removal?.beforeCommit?.oid) || null,
      pr_state: lower(node.state) || null,
      queue_entry_id: node.mergeQueueEntry?.id ?? null,
      queue_entry_state: node.mergeQueueEntry?.state ?? null,
      queue_entry_head_sha: lower(node.mergeQueueEntry?.headCommit?.oid) || null,
    });
  }
  return observations;
}
