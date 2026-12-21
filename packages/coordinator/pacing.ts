// CI pacing guard (C5, PLAN 5.7): before pushing a branch update, count active
// Actions runs and delay the push when active PR or merge-group runs reach 5
// (poll every 5s, max 120s wait with a board alert). On API error retry once,
// then push: the 20-job cap only queues jobs, so the guard never blocks
// liveness. ON by default for the pilot.

export const PACING_ACTIVE_LIMIT = 5;
export const PACING_POLL_MS = 5_000;
export const PACING_MAX_WAIT_MS = 120_000;
export const PACING_ACTIVE_STATUSES = ['queued', 'in_progress', 'waiting', 'pending', 'requested'] as const;
export const PACING_EVENTS = ['pull_request', 'merge_group'] as const;

export interface PacingResponse {
  status: number;
  json: () => Promise<any>;
}

/** Fetch one API path (for example /repos/o/r/actions/runs?per_page=100). */
export type PacingApi = (path: string) => Promise<PacingResponse>;

export interface PacingAlert {
  type: 'ci_pacing_timeout';
  active: number;
  limit: number;
  waited_ms: number;
}

export interface PacingOptions {
  api: PacingApi;
  repo: string;
  /** Default true (ON for the pilot). */
  enabled?: boolean;
  limit?: number;
  pollMs?: number;
  maxWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onAlert?: (alert: PacingAlert) => void;
  onError?: (message: string) => void;
}

export interface PacingResult {
  /** Always true: the guard only delays, it never blocks a push. */
  proceed: true;
  delayed_ms: number;
  checks: number;
  final_active: number | null;
  api_errors: number;
  alerts: number;
  skipped: 'disabled' | 'api_error' | null;
}

/** Count active PR and merge-group workflow runs in a runs list response. */
export function countActiveRuns(runs: unknown): number {
  if (!Array.isArray(runs)) return 0;
  let active = 0;
  for (const run of runs) {
    if (!run || typeof run !== 'object') continue;
    const row = run as { status?: unknown; event?: unknown };
    if (
      (PACING_ACTIVE_STATUSES as readonly string[]).includes(String(row.status)) &&
      (PACING_EVENTS as readonly string[]).includes(String(row.event))
    ) {
      active += 1;
    }
  }
  return active;
}

/**
 * Wait until fewer than `limit` PR/merge-group runs are active, or until the
 * 120s cap with a board alert, or return at once on an API error after one
 * retry. Always resolves with proceed: true.
 */
export async function paceBeforePush(options: PacingOptions): Promise<PacingResult> {
  const limit = options.limit ?? PACING_ACTIVE_LIMIT;
  const pollMs = options.pollMs ?? PACING_POLL_MS;
  const maxWaitMs = options.maxWaitMs ?? PACING_MAX_WAIT_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const result: PacingResult = {
    proceed: true,
    delayed_ms: 0,
    checks: 0,
    final_active: null,
    api_errors: 0,
    alerts: 0,
    skipped: null,
  };
  if (options.enabled === false) {
    result.skipped = 'disabled';
    return result;
  }
  const path = `/repos/${options.repo}/actions/runs?per_page=100`;
  const readActive = async (): Promise<number | null> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await options.api(path);
        if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        return countActiveRuns(data?.workflow_runs ?? data);
      } catch (error) {
        result.api_errors += 1;
        options.onError?.(error instanceof Error ? error.message : String(error));
      }
    }
    return null;
  };
  for (;;) {
    const active = await readActive();
    result.checks += 1;
    if (active === null) {
      result.skipped = 'api_error';
      return result;
    }
    result.final_active = active;
    if (active < limit) return result;
    if (result.delayed_ms >= maxWaitMs) {
      result.alerts += 1;
      try {
        options.onAlert?.({ type: 'ci_pacing_timeout', active, limit, waited_ms: result.delayed_ms });
      } catch {
        // Alert callbacks must not block a push.
      }
      return result;
    }
    const step = Math.min(pollMs, maxWaitMs - result.delayed_ms);
    await sleep(step);
    result.delayed_ms += step;
  }
}
