// Workflow v5 contract constants (C2): states, transitions, limits, error
// codes, protected gate paths, and outbox actions. The human-readable
// contract is docs/workflow-v5/CONTRACT.md. Keep this file and that doc in
// sync; packages/coordinator/oracle.test.ts checks key values.

export const PROTOCOL_VERSION = '5.0';
export const SCHEMA_VERSION = 1;

export const CARD_STATES = [
  'blocked',
  'ready',
  'claimed',
  'submitting',
  'in_review',
  'queued',
  'landing',
  'accepted',
  'changes',
] as const;
export type CardState = (typeof CARD_STATES)[number];

/** WIP states counted against MAX_IN_FLIGHT. `changes` is counted. */
export const WIP_STATES: readonly CardState[] = Object.freeze([
  'claimed',
  'submitting',
  'in_review',
  'queued',
  'landing',
  'changes',
]);

/** Transitions allowed for card status (section 5.3 + C1 fixes). */
export const TRANSITIONS: ReadonlyArray<readonly [CardState, CardState]> = Object.freeze([
  ['blocked', 'ready'],
  ['ready', 'blocked'],
  ['ready', 'claimed'],
  ['changes', 'claimed'],
  ['changes', 'blocked'],
  ['claimed', 'submitting'],
  ['claimed', 'ready'],
  ['claimed', 'changes'],
  ['claimed', 'blocked'],
  ['submitting', 'in_review'],
  ['submitting', 'ready'],
  ['submitting', 'changes'],
  ['submitting', 'blocked'],
  ['in_review', 'queued'],
  ['in_review', 'changes'],
  ['in_review', 'blocked'],
  ['queued', 'landing'],
  ['queued', 'changes'],
  ['landing', 'queued'],
  ['landing', 'accepted'],
  ['landing', 'changes'],
]);

export function canTransition(from: CardState, to: CardState): boolean {
  return TRANSITIONS.some(([a, b]) => a === from && b === to);
}

export function assertTransition(from: CardState, to: CardState): void {
  if (!canTransition(from, to)) {
    throw new Error(`Invalid card transition ${from} -> ${to}`);
  }
}

// Leases and limits (section 5.3, 5.4, 5.5, 5.10).
export const CLAIM_LEASE_MS = 10 * 60 * 1000;
export const CLAIM_HEARTBEAT_MS = 60 * 1000;
export const CLAIM_WARN_MS = 2 * 60 * 1000;
export const PUSH_HARD_ABORT_MS = 60 * 1000;
export const REVIEW_LEASE_MS = 15 * 60 * 1000;
export const REVIEW_MAX_HOLD_MS = 60 * 60 * 1000;
export const FIRST_REFUSAL_MS = 5 * 60 * 1000;
export const SLOT_ONLINE_MS = 60 * 1000;
export const MAX_IN_FLIGHT = 20;
export const MAX_SCOPE_FILES = 20;
export const BUNDLE_MAX_BYTES = 25 * 1024 * 1024;
export const COORDINATOR_STALE_MS = 30 * 1000;
export const MAX_CODE_RETRIES = 1;
export const SYNC_WINDOW_TIMEOUT_MS = 30 * 60 * 1000;
export const OUTBOX_BACKOFF_MS = [5_000, 15_000, 60_000, 300_000];
export const GATE_MANIFEST_PROTECTED_PATHS: readonly string[] = Object.freeze([
  '.github/workflows/**',
  '.github/actions/**',
  'scripts/check*.ts',
  'scripts/ci-scope.ts',
  'scripts/ci-scope-v5.ts',
  'scripts/gen-registries.ts',
  'package.json',
  'bun.lock',
  'tsconfig.json',
  'playwright.config.ts',
  'tests/scripts/**',
  'tests/architecture/**',
  'packages/board/policy.ts',
]);

export const OUTBOX_ACTIONS = [
  'push_branch',
  'create_pr',
  'enqueue_pr',
  'dequeue_pr',
  'close_pr',
  'sync_pr',
  'accept_card',
] as const;
export type OutboxAction = (typeof OUTBOX_ACTIONS)[number];

/** Error codes from PLAN.md section 6, plus transport additions for HTTP. */
export const ERROR_HTTP: Readonly<Record<string, number>> = Object.freeze({
  STALE_EPOCH: 409,
  NOT_OWNER: 403,
  LEASE_EXPIRED: 409,
  AT_CAPACITY: 429,
  CARD_REVISION_MISMATCH: 409,
  MANIFEST_MISMATCH: 409,
  SCOPE_CONFLICT: 409,
  SCOPE_VIOLATION: 422,
  HEAD_MISMATCH: 409,
  PR_STATE: 409,
  EJECTED: 409,
  INTERNAL: 500,
  BUNDLE_REJECTED: 422,
  GATE_PATH_PROTECTED: 422,
  SYNC_PENDING: 423,
  COORDINATOR_FENCED: 409,
  INFRA_HOLD: 409,
  BREAKER_OPEN: 423,
  RATE_PAUSED: 423,
  // C2 transport additions (documented in CONTRACT.md).
  CARD_STATE: 409,
  UNAUTHORIZED: 401,
  PROTOCOL_MISMATCH: 426,
  INVALID_REQUEST: 400,
  NOT_FOUND: 404,
  IDEMPOTENCY_MISMATCH: 409,
});

export type ErrorCode = keyof typeof ERROR_HTTP;

export class CoordinatorError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;
  readonly status: number;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'CoordinatorError';
    this.code = code;
    this.details = details;
    this.status = ERROR_HTTP[code] ?? 500;
  }
}

export function isCoordinatorError(error: unknown): error is CoordinatorError {
  return error instanceof CoordinatorError;
}

export function errorBody(error: unknown): { code: string; message: string; details?: Record<string, unknown> } {
  if (isCoordinatorError(error)) {
    return error.details ? { code: error.code, message: error.message, details: error.details } : { code: error.code, message: error.message };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { code: 'INTERNAL', message };
}
