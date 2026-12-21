// Batched GraphQL queue poller and self-cap pacing (C5, PLAN 5.7).
// One global query covers all queued/landing PRs; the poller never makes a
// per-card call. Cadence: 10 s while queue work exists, 20 s at 60% of the
// GraphQL self-cap, 30 s while reviews are active, idle (no query) otherwise.
// At 80% of the self-cap new enqueues pause and an alert fires; at the cap
// polling stops so the self-cap is never exceeded.

import type { Coordinator } from './core';
import { getMeta, parseJson, setMeta } from './db';
import type { GraphQLFn } from './github-api';
import {
  GRAPHQL_SELF_CAP,
  POLL_ACTIVE_INTERVAL_MS,
  POLL_IDLE_INTERVAL_MS,
  POLL_INTERVAL_MS,
  POLL_PACE_PAUSE_AT,
  POLL_PACE_SLOW_AT,
  POLL_SLOW_INTERVAL_MS,
  QUEUE_POLL_POINT_COST,
  QUEUE_POLL_QUERY,
  parseQueuePollResult,
} from './queue';

export type PollPace = 'normal' | 'slow' | 'paused';

export interface QueuePollerAlert {
  type: 'rate_limit_paused';
  state: PollPace;
  at: number;
  points_last_hour: number;
  self_cap: number;
}

export interface QueuePollerOptions {
  coordinator: Coordinator;
  graphql: GraphQLFn;
  baseIntervalMs?: number;
  slowIntervalMs?: number;
  activeIntervalMs?: number;
  idleIntervalMs?: number;
  selfCapPoints?: number;
  pointCost?: number;
  now?: () => number;
  onLog?: (line: string) => void;
  onAlert?: (alert: QueuePollerAlert) => void;
}

export interface PollReport {
  at: number;
  polled: boolean;
  nodes: number;
  applied: number;
  merged: number;
  retried: number;
  changes: number;
  skipped: number;
  pace: PollPace;
  points_last_hour: number;
  next_interval_ms: number;
  error: string | null;
}

export class QueuePoller {
  private readonly coordinator: Coordinator;
  private readonly graphql: GraphQLFn;
  private readonly baseIntervalMs: number;
  private readonly slowIntervalMs: number;
  private readonly activeIntervalMs: number;
  private readonly idleIntervalMs: number;
  private readonly selfCapPoints: number;
  private readonly pointCost: number;
  private readonly nowFn: () => number;
  private readonly log: (line: string) => void;
  private readonly onAlert?: (alert: QueuePollerAlert) => void;
  private points: number[] = [];
  private hydrated = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private polls = 0;
  private last_poll_at: number | null = null;
  private last_report: PollReport | null = null;

  constructor(options: QueuePollerOptions) {
    this.coordinator = options.coordinator;
    this.graphql = options.graphql;
    this.baseIntervalMs = options.baseIntervalMs ?? POLL_INTERVAL_MS;
    this.slowIntervalMs = options.slowIntervalMs ?? POLL_SLOW_INTERVAL_MS;
    this.activeIntervalMs = options.activeIntervalMs ?? POLL_ACTIVE_INTERVAL_MS;
    this.idleIntervalMs = options.idleIntervalMs ?? POLL_IDLE_INTERVAL_MS;
    this.selfCapPoints = options.selfCapPoints ?? GRAPHQL_SELF_CAP;
    this.pointCost = options.pointCost ?? QUEUE_POLL_POINT_COST;
    this.nowFn = options.now ?? (() => Date.now());
    this.log = options.onLog ?? (() => {});
    this.onAlert = options.onAlert;
  }

  private now(): number {
    return this.nowFn();
  }

  private hydrate(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    const stored = parseJson<number[]>(getMeta(this.coordinator.db, 'graphql_points'), []);
    if (Array.isArray(stored)) {
      this.points = stored.filter((at) => typeof at === 'number').sort((a, b) => a - b);
    }
  }

  private persist(): void {
    try {
      setMeta(this.coordinator.db, 'graphql_points', JSON.stringify(this.points));
    } catch {
      // A closed DB must not stop the poller from accounting in memory.
    }
  }

  private prunePoints(nowV: number): void {
    this.hydrate();
    const cutoff = nowV - 3_600_000;
    let removed = false;
    while (this.points.length > 0 && this.points[0]! < cutoff) {
      this.points.shift();
      removed = true;
    }
    if (removed) this.persist();
  }

  pointsLastHour(): number {
    this.prunePoints(this.now());
    return this.points.length * this.pointCost;
  }

  private paceFor(points: number): PollPace | 'stop' {
    if (points >= this.selfCapPoints) return 'stop';
    if (points >= this.selfCapPoints * POLL_PACE_PAUSE_AT) return 'paused';
    if (points >= this.selfCapPoints * POLL_PACE_SLOW_AT) return 'slow';
    return 'normal';
  }

  private syncRateState(state: PollPace, nowV: number): void {
    const result = this.coordinator.setRateLimitState(state, nowV);
    if (result.changed && state === 'paused') {
      try {
        this.onAlert?.({
          type: 'rate_limit_paused',
          state,
          at: nowV,
          points_last_hour: this.pointsLastHour(),
          self_cap: this.selfCapPoints,
        });
      } catch {
        // Alert callbacks must not stop the poller.
      }
    }
  }

  async pollOnce(): Promise<PollReport> {
    const nowV = this.now();
    const report: PollReport = {
      at: nowV,
      polled: false,
      nodes: 0,
      applied: 0,
      merged: 0,
      retried: 0,
      changes: 0,
      skipped: 0,
      pace: 'normal',
      points_last_hour: 0,
      next_interval_ms: this.idleIntervalMs,
      error: null,
    };
    const points = this.pointsLastHour();
    report.points_last_hour = points;
    const pace = this.paceFor(points);
    report.pace = pace === 'stop' ? 'paused' : pace;
    // Expire claim/review leases and re-check the breaker/alert state before polling.
    this.coordinator.maintenance(nowV);
    if (pace === 'stop') {
      // Never exceed the self-cap: skip GitHub calls entirely until the window drops.
      this.syncRateState('paused', nowV);
      report.next_interval_ms = this.slowIntervalMs;
      this.last_report = report;
      return report;
    }
    this.syncRateState(pace, nowV);
    const work = this.coordinator.pollWork();
    if (!work.queue) {
      report.next_interval_ms = work.active ? this.activeIntervalMs : this.idleIntervalMs;
      this.last_report = report;
      return report;
    }
    const ids = this.coordinator.queuePrNodeIds();
    if (ids.length === 0) {
      report.next_interval_ms = work.active ? this.activeIntervalMs : this.idleIntervalMs;
      this.last_report = report;
      return report;
    }
    try {
      const result = await this.graphql({ query: QUEUE_POLL_QUERY, variables: { ids } });
      this.points.push(nowV);
      this.persist();
      report.polled = true;
      report.nodes = ids.length;
      this.polls += 1;
      this.last_poll_at = nowV;
      if (result.errors?.length) {
        report.error = result.errors.map((error) => error.message ?? 'graphql error').join('; ');
        this.log(`queue poll error: ${report.error}`);
        report.points_last_hour = this.pointsLastHour();
        const errorPace = this.paceFor(report.points_last_hour);
        report.pace = errorPace === 'stop' ? 'paused' : errorPace;
        const errorState: PollPace = report.pace;
        this.syncRateState(errorState, nowV);
        report.next_interval_ms = errorState === 'normal' ? this.baseIntervalMs : this.slowIntervalMs;
        this.last_report = report;
        return report;
      }
      const observations = parseQueuePollResult(result);
      const applied = this.coordinator.applyQueueObservations(observations);
      report.applied = applied.applied;
      report.merged = applied.merged;
      report.retried = applied.retried;
      report.changes = applied.changes;
      report.skipped = applied.skipped;
      this.coordinator.checkBreaker(nowV);
      const afterPoints = this.pointsLastHour();
      report.points_last_hour = afterPoints;
      const afterPace = this.paceFor(afterPoints);
      report.pace = afterPace === 'stop' ? 'paused' : afterPace;
      this.syncRateState(report.pace, nowV);
      if (report.applied > 0) {
        this.log(
          `queue poll: nodes=${ids.length} merged=${report.merged} retried=${report.retried} changes=${report.changes} skipped=${report.skipped} pace=${report.pace} points=${report.points_last_hour}`,
        );
      }
      report.next_interval_ms = report.pace === 'normal' ? this.baseIntervalMs : this.slowIntervalMs;
    } catch (error) {
      report.error = error instanceof Error ? error.message : String(error);
      this.log(`queue poll error: ${report.error}`);
      report.next_interval_ms = this.baseIntervalMs;
    }
    this.last_report = report;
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
    let delay = this.idleIntervalMs;
    try {
      const report = await this.pollOnce();
      delay = report.next_interval_ms;
    } catch (error) {
      this.log(`queue poll error: ${error instanceof Error ? error.message : String(error)}`);
      delay = this.baseIntervalMs;
    }
    if (!this.running) return;
    this.timer = setTimeout(() => void this.tick(), delay);
    (this.timer as { unref?: () => void }).unref?.();
  }

  state(): {
    running: boolean;
    polls: number;
    last_poll_at: number | null;
    points_last_hour: number;
    self_cap: number;
    last_report: PollReport | null;
  } {
    return {
      running: this.running,
      polls: this.polls,
      last_poll_at: this.last_poll_at,
      points_last_hour: this.pointsLastHour(),
      self_cap: this.selfCapPoints,
      last_report: this.last_report,
    };
  }
}
