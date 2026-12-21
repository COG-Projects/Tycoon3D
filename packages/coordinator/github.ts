// Outbox action handler ports. C2 ships the crash-safe outbox engine and
// tests it with fake handlers. The real GitHub App handlers (bundle push,
// PR create, enqueue/dequeue with C1 fixes, sync PR, merge proof) live in
// github-api.ts (C5) and follow the read-back rules in
// docs/workflow-v5/CONTRACT.md.

import type { OutboxAction } from './contract';

export interface OutboxRow {
  id: number;
  action: OutboxAction;
  dedupe_key: string;
  payload: Record<string, any>;
  state: string;
  attempts: number;
  next_try_at: number;
  in_flight_at: number | null;
  fence_epoch: number;
  last_error: string | null;
  result: string | null;
}

export interface HandlerContext {
  coordinator_epoch: number;
  now: number;
  dedupe_key: string;
}

export type ReadBackOutcome =
  | { status: 'done'; result?: Record<string, any> }
  | { status: 'absent' };

export type ExecuteOutcome =
  | { status: 'done'; result?: Record<string, any> }
  | { status: 'retry'; error: string; retryAfterMs?: number }
  | { status: 'rejected'; error: string; result?: Record<string, any> };

export interface ActionHandler {
  /**
   * Read GitHub state first. Return done when the effect already exists
   * (adopt once) or absent when the effect must run. Never throws for a
   * normal "not found" answer.
   */
  readBack(payload: Record<string, any>, ctx: HandlerContext): Promise<ReadBackOutcome>;
  /** Run the side effect once. Dedupe key is the idempotency key. */
  execute(payload: Record<string, any>, ctx: HandlerContext): Promise<ExecuteOutcome>;
}

export type OutboxHandlers = Partial<Record<OutboxAction, ActionHandler>>;
