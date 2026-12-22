// Automatic enqueue driver (C7): after a reviewer approves a card PR, the
// coordinator waits for the PR-head `CI gate` run on that exact head and then
// calls `requestEnqueue` (PLAN 5.3, 5.6, 8.1). The driver is read-only against
// GitHub and does no enqueue while paused (the coordinator refuses those; the
// driver just skips and retries on the next pass).

import type { Coordinator } from './core';
import type { GitHubHttp } from './github-api';
import { ACTIONS_INTEGRATION_ID, V5_CHECK_NAME } from './settings';

export interface CheckGateResult {
  available: boolean;
  green: boolean;
  head_sha: string | null;
  error?: string;
}

export interface CheckGateReader {
  readCheckGate(headSha: string): Promise<CheckGateResult>;
}

export type CheckGateState = 'green' | 'pending' | 'failed';

/**
 * Shared `CI gate` evaluation rule (enqueue driver and sync PR handler): a
 * check run counts only when its name is `CI gate`, its head matches the
 * exact commit, and its app is the GitHub Actions integration.
 */
export function evaluateCheckGateRuns(
  runs: unknown,
  headSha: string,
  checkName = V5_CHECK_NAME,
): { state: CheckGateState; conclusion?: string } {
  const sha = String(headSha ?? '').toLowerCase();
  const list: any[] = Array.isArray(runs) ? runs : [];
  const matches = list.filter(
    (run) =>
      run &&
      run.name === checkName &&
      String(run.head_sha ?? '').toLowerCase() === sha &&
      Number(run.app?.id) === ACTIONS_INTEGRATION_ID,
  );
  if (matches.length === 0) return { state: 'pending' };
  // A newer CI gate run supersedes an older run on the same head SHA (for
  // example after a re-run), so evaluate only the newest matching run.
  const timeOf = (run: any): number => {
    const raw = run.completed_at ?? run.started_at ?? run.created_at;
    const parsed = typeof raw === 'string' ? Date.parse(raw) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const latest = matches.reduce((best, run) => {
    const delta = timeOf(run) - timeOf(best);
    if (delta > 0) return run;
    if (delta < 0) return best;
    return Number(run.id ?? 0) > Number(best.id ?? 0) ? run : best;
  });
  if (latest.status !== 'completed') return { state: 'pending' };
  if (['success', 'neutral', 'skipped'].includes(String(latest.conclusion))) return { state: 'green' };
  return { state: 'failed', conclusion: String(latest.conclusion) };
}

export interface GitHubCheckGateReaderOptions {
  /** owner/name */
  repo: string;
  http: GitHubHttp;
  baseUrl?: string;
  checkName?: string;
}

/** Read the `CI gate` check run for one commit SHA (REST check-runs, read-only). */
export function createGitHubCheckGateReader(options: GitHubCheckGateReaderOptions): CheckGateReader {
  const baseUrl = (options.baseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const checkName = options.checkName ?? V5_CHECK_NAME;
  return {
    async readCheckGate(headSha: string): Promise<CheckGateResult> {
      const sha = String(headSha ?? '').toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(sha)) {
        return { available: false, green: false, head_sha: null, error: 'head SHA must be 40 hex characters' };
      }
      try {
        const response = await options.http({
          url: `${baseUrl}/repos/${options.repo}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100`,
          method: 'GET',
        });
        let data: any = null;
        try {
          data = await response.json();
        } catch {
          data = null;
        }
        if (response.status !== 200) {
          return { available: false, green: false, head_sha: sha, error: `check runs read returned HTTP ${response.status}` };
        }
        const outcome = evaluateCheckGateRuns(data?.check_runs, sha, checkName);
        return { available: true, green: outcome.state === 'green', head_sha: sha };
      } catch (error) {
        return {
          available: false,
          green: false,
          head_sha: sha,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}

export interface EnqueuePassReport {
  checked: number;
  enqueued: number;
  pending: number;
  skipped: number;
  errors: number;
}

export interface EnqueueDriverOptions {
  coordinator: Coordinator;
  checkGate: CheckGateReader;
  /** Pass interval. Default 15 s (a small REST read per approved PR awaiting CI). */
  intervalMs?: number;
  onLog?: (line: string) => void;
}

/** Pause/state refusals are expected; the driver tries again on the next pass. */
const SKIPPABLE_CODES = new Set([
  'SYNC_PENDING',
  'BREAKER_OPEN',
  'RATE_PAUSED',
  'INFRA_HOLD',
  'MANIFEST_MISMATCH',
  'PR_STATE',
  'CARD_STATE',
  'HEAD_MISMATCH',
  'SCOPE_VIOLATION',
]);

export class EnqueueDriver {
  private readonly coordinator: Coordinator;
  private readonly checkGate: CheckGateReader;
  private readonly intervalMs: number;
  private readonly log: (line: string) => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private busy = false;
  private passes = 0;
  private enqueued = 0;
  private last_report: EnqueuePassReport | null = null;

  constructor(options: EnqueueDriverOptions) {
    this.coordinator = options.coordinator;
    this.checkGate = options.checkGate;
    this.intervalMs = Math.max(1_000, options.intervalMs ?? 15_000);
    this.log = options.onLog ?? (() => {});
  }

  /** One pass over approved card PRs that are waiting for their PR-head CI gate. */
  async runOnce(): Promise<EnqueuePassReport> {
    const report: EnqueuePassReport = { checked: 0, enqueued: 0, pending: 0, skipped: 0, errors: 0 };
    const candidates = this.coordinator.approvedAwaitingEnqueue();
    for (const candidate of candidates) {
      report.checked += 1;
      let gate: CheckGateResult;
      try {
        gate = await this.checkGate.readCheckGate(candidate.head_sha);
      } catch (error) {
        gate = {
          available: false,
          green: false,
          head_sha: candidate.head_sha,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      if (!gate.available) {
        report.skipped += 1;
        this.log(`enqueue check ${candidate.card_id}: check gate unavailable${gate.error ? ` (${gate.error})` : ''}`);
        continue;
      }
      if (!gate.green || (gate.head_sha && gate.head_sha.toLowerCase() !== candidate.head_sha.toLowerCase())) {
        report.pending += 1;
        continue;
      }
      try {
        this.coordinator.requestEnqueue(candidate.card_id, { ciGateGreen: true, ciHeadSha: candidate.head_sha });
        report.enqueued += 1;
        this.log(`enqueued ${candidate.card_id} at ${candidate.head_sha.slice(0, 12)}`);
      } catch (error) {
        const code = (error as { code?: string } | null)?.code ?? 'INTERNAL';
        if (SKIPPABLE_CODES.has(code)) {
          report.skipped += 1;
        } else {
          report.errors += 1;
          this.log(`enqueue ${candidate.card_id} failed (${code}): ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    return report;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    if (!this.busy) {
      this.busy = true;
      try {
        const report = await this.runOnce();
        this.passes += 1;
        this.enqueued += report.enqueued;
        this.last_report = report;
      } catch (error) {
        this.log(`enqueue pass error: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.busy = false;
      }
    }
    if (!this.running) return;
    this.timer = setTimeout(() => void this.tick(), this.intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  state(): { running: boolean; passes: number; enqueued: number; last_report: EnqueuePassReport | null } {
    return { running: this.running, passes: this.passes, enqueued: this.enqueued, last_report: this.last_report };
  }
}
