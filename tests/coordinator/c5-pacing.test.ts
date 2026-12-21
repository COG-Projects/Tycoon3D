import { describe, expect, test } from 'bun:test';
import { isProtectedGatePath, protectedGatePatternsIn } from '../../packages/coordinator/paths';
import {
  PACING_ACTIVE_LIMIT,
  PACING_MAX_WAIT_MS,
  PACING_POLL_MS,
  countActiveRuns,
  paceBeforePush,
  type PacingApi,
  type PacingResponse,
} from '../../packages/coordinator/pacing';

function res(body: unknown, status = 200): PacingResponse {
  return { status, json: async () => body };
}

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.ceil(0.95 * sorted.length) - 1);
  return sorted[index]!;
}

/** FIFO job slots (20-job cap): returns the queue wait before each job starts. */
function jobWaits(runs: Array<{ start: number; jobs: number }>, durationMs: number, capacity = 20): number[] {
  const jobs: number[] = [];
  for (const run of runs) for (let i = 0; i < run.jobs; i += 1) jobs.push(run.start);
  jobs.sort((a, b) => a - b);
  const slots = new Array<number>(capacity).fill(0);
  const waits: number[] = [];
  for (const enqueued of jobs) {
    let pick = 0;
    for (let i = 1; i < slots.length; i += 1) if (slots[i]! < slots[pick]!) pick = i;
    const startAt = Math.max(enqueued, slots[pick]!);
    waits.push(startAt - enqueued);
    slots[pick] = startAt + durationMs;
  }
  return waits;
}

describe('v5 CI pacing guard (C5)', () => {
  test('defaults and active-run counting: only active PR and merge-group runs count', () => {
    expect(PACING_ACTIVE_LIMIT).toBe(5);
    expect(PACING_POLL_MS).toBe(5_000);
    expect(PACING_MAX_WAIT_MS).toBe(120_000);
    const runs = [
      { status: 'in_progress', event: 'pull_request' },
      { status: 'queued', event: 'pull_request' },
      { status: 'waiting', event: 'merge_group' },
      { status: 'pending', event: 'pull_request' },
      { status: 'requested', event: 'merge_group' },
      { status: 'completed', event: 'pull_request' },
      { status: 'in_progress', event: 'push' },
      { status: 'queued', event: 'workflow_dispatch' },
      null,
      'x',
    ];
    expect(countActiveRuns(runs)).toBe(5);
    expect(countActiveRuns([])).toBe(0);
    expect(countActiveRuns(null)).toBe(0);
    expect(countActiveRuns({ workflow_runs: runs })).toBe(0);
  });

  test('passes at once under the limit, waits 5s steps at the limit, caps at 120s with one alert, never blocks', async () => {
    // 4 active: no delay, one API call.
    let calls = 0;
    const sleeps: number[] = [];
    const fast = await paceBeforePush({
      api: async () => {
        calls += 1;
        return res({ workflow_runs: Array.from({ length: 4 }, () => ({ status: 'in_progress', event: 'pull_request' })) });
      },
      repo: 'COG-Projects/Tycoon3D',
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(fast).toEqual({ proceed: true, delayed_ms: 0, checks: 1, final_active: 4, api_errors: 0, alerts: 0, skipped: null });
    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);

    // 5 active twice, then 3: two checks, one 5s poll, then proceed.
    let poll = 0;
    sleeps.length = 0;
    const waited = await paceBeforePush({
      api: async () => {
        poll += 1;
        const active = poll <= 2 ? 5 : 3;
        return res({ workflow_runs: Array.from({ length: active }, () => ({ status: 'queued', event: 'merge_group' })) });
      },
      repo: 'COG-Projects/Tycoon3D',
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(waited).toEqual({ proceed: true, delayed_ms: 10_000, checks: 3, final_active: 3, api_errors: 0, alerts: 0, skipped: null });
    expect(sleeps).toEqual([5_000, 5_000]);

    // Always 5 active: 24 polls of 5s (120s), one alert, then push proceeds.
    const alerts: string[] = [];
    const stalledSleeps: number[] = [];
    let checks = 0;
    const stalled = await paceBeforePush({
      api: async () => {
        checks += 1;
        return res({ workflow_runs: Array.from({ length: 5 }, () => ({ status: 'in_progress', event: 'pull_request' })) });
      },
      repo: 'COG-Projects/Tycoon3D',
      sleep: async (ms) => {
        stalledSleeps.push(ms);
      },
      onAlert: (alert) => alerts.push(`${alert.type}:${alert.active}:${alert.waited_ms}`),
    });
    expect(stalled).toEqual({ proceed: true, delayed_ms: 120_000, checks: 25, final_active: 5, api_errors: 0, alerts: 1, skipped: null });
    expect(stalledSleeps.length).toBe(24);
    expect(stalledSleeps.every((ms) => ms === 5_000)).toBe(true);
    expect(checks).toBe(25);
    expect(alerts).toEqual(['ci_pacing_timeout:5:120000']);

    // Disabled: no API call, no delay.
    let disabledCalls = 0;
    const disabled = await paceBeforePush({
      api: async () => {
        disabledCalls += 1;
        return res({ workflow_runs: [] });
      },
      repo: 'COG-Projects/Tycoon3D',
      enabled: false,
    });
    expect(disabled).toEqual({ proceed: true, delayed_ms: 0, checks: 0, final_active: null, api_errors: 0, alerts: 0, skipped: 'disabled' });
    expect(disabledCalls).toBe(0);
  });

  test('API errors retry once, then push without delay (the 20-job cap only queues jobs)', async () => {
    const errors: string[] = [];
    let calls = 0;
    const failed = await paceBeforePush({
      api: async () => {
        calls += 1;
        if (calls === 1) throw new Error('socket hang up');
        return res({ message: 'server error' }, 502);
      },
      repo: 'COG-Projects/Tycoon3D',
      onError: (message) => errors.push(message),
    });
    expect(failed).toEqual({ proceed: true, delayed_ms: 0, checks: 1, final_active: null, api_errors: 2, alerts: 0, skipped: 'api_error' });
    expect(calls).toBe(2);
    expect(errors).toEqual(['socket hang up', 'HTTP 502']);

    // First call fails, the retry succeeds.
    let attempt = 0;
    let slept = 0;
    const recovered = await paceBeforePush({
      api: async () => {
        attempt += 1;
        if (attempt === 1) return res({}, 500);
        return res({ workflow_runs: [{ status: 'in_progress', event: 'pull_request' }] });
      },
      repo: 'COG-Projects/Tycoon3D',
      sleep: async (ms) => {
        slept += ms;
      },
    });
    expect(recovered).toEqual({ proceed: true, delayed_ms: 0, checks: 1, final_active: 1, api_errors: 1, alerts: 0, skipped: null });
    expect(attempt).toBe(2);
    expect(slept).toBe(0);
  });

  test('20-push burst: guarded p95 job-start wait is <=60s; unguarded blowup is the reason for the guard', async () => {
    const RUN_MS = 240_000;
    const JOBS_PER_RUN = 3; // PR check + E2E smoke + CI gate
    let now = 0;
    const runs: Array<{ start: number; jobs: number }> = [];
    const api: PacingApi = async () => ({
      status: 200,
      json: async () => ({
        workflow_runs: runs
          .filter((run) => run.start > now - RUN_MS)
          .map((run) => ({ status: 'in_progress', event: 'pull_request' })),
      }),
    });
    const results = [];
    for (let i = 0; i < 20; i += 1) {
      const result = await paceBeforePush({
        api,
        repo: 'COG-Projects/Tycoon3D',
        sleep: async (ms) => {
          now += ms;
        },
        onAlert: () => {},
      });
      expect(result.proceed).toBe(true);
      expect(result.skipped).toBeNull();
      results.push(result);
      runs.push({ start: now, jobs: JOBS_PER_RUN });
    }
    expect(results.length).toBe(20);
    expect(results.some((result) => result.delayed_ms > 0)).toBe(true);
    expect(results.reduce((sum, result) => sum + result.alerts, 0)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...results.map((result) => result.delayed_ms))).toBeLessThanOrEqual(PACING_MAX_WAIT_MS);

    const guardedWaits = jobWaits(runs, RUN_MS);
    expect(guardedWaits.length).toBe(60);
    expect(p95(guardedWaits)).toBeLessThanOrEqual(60_000);
    expect(p95(guardedWaits)).toBe(0);

    // Without the guard all 20 pushes start at once: 60 jobs on a 20-job cap.
    const unguardedWaits = jobWaits(
      Array.from({ length: 20 }, () => ({ start: 0, jobs: JOBS_PER_RUN })),
      RUN_MS,
    );
    expect(p95(unguardedWaits)).toBeGreaterThan(60_000);
    expect(Math.max(...unguardedWaits)).toBe(2 * RUN_MS);
  });

  test('scripts/ci-scope-v5.ts is on the v5 protected gate path deny list', () => {
    expect(isProtectedGatePath('scripts/ci-scope-v5.ts')).toBe(true);
    expect(isProtectedGatePath('scripts/ci-scope.ts')).toBe(true);
    expect(protectedGatePatternsIn(['scripts/ci-scope-v5.ts'])).toEqual(['scripts/ci-scope-v5.ts']);
    expect(isProtectedGatePath('scripts/helper.ts')).toBe(false);
  });
});
