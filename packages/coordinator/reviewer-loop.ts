// Reviewer slot loop (C7, PLAN 5.4): wait -> claim oldest unleased review ->
// read coordinator packet -> heartbeat review lease while the review callback
// runs -> apply approve/request-changes verdict. Uses the fail-closed client;
// it never falls back to local state or the GitHub UI.

export interface ReviewerEvent {
  seq: number;
  target: string;
  type: string;
  payload: Record<string, any>;
  created_at: number;
}

export interface ReviewerClaimView {
  review_id: number;
  card_id: string;
  claim_id: number;
  epoch: number;
  reviewer_slot: string;
  state: string;
  head_sha: string;
  scope_digest: string;
  manifest_digest: string;
  lease_started_at: number;
  lease_expires_at: number;
  max_hold_end: number;
  [key: string]: any;
}

/** The subset of CoordinatorClient the reviewer loop calls. */
export interface ReviewerClientPort {
  slotHeartbeat(idempotencyKey?: string): Promise<any>;
  waitEvents(
    cursor?: number,
    timeoutMs?: number,
    opts?: { claimable?: boolean; signal?: AbortSignal },
  ): Promise<{ events: ReviewerEvent[]; cursor: number; timed_out?: boolean }>;
  claimReview(input?: { card_id?: string; takeover?: boolean }, idempotencyKey?: string): Promise<ReviewerClaimView>;
  heartbeatReview(reviewId: number, idempotencyKey?: string): Promise<any>;
  getReviewPacket(reviewId: number): Promise<any>;
  approveReview(
    reviewId: number,
    input: { head_sha: string; scope_digest: string; manifest_digest: string },
    idempotencyKey?: string,
  ): Promise<any>;
  requestChangesReview(reviewId: number, input: { note?: string }, idempotencyKey?: string): Promise<any>;
}

export type ReviewerVerdict =
  | { verdict: 'approve' }
  | { verdict: 'changes'; note: string };

export interface ReviewerContext {
  slotId: string;
  review: ReviewerClaimView;
  /** Coordinator review packet (untrusted text is marked and redacted by the coordinator). */
  packet: any;
  /** Aborted when the review lease is lost, the session is lost, or the loop stops. */
  signal: AbortSignal;
}

export type ReviewerFn = (context: ReviewerContext) => Promise<unknown> | unknown;

export type ReviewerLoopErrorCode =
  | 'LEASE_LOST'
  | 'SESSION_LOST'
  | 'ABORTED'
  | 'INVALID_VERDICT'
  | 'PACKET_FAILED';

export class ReviewerLoopError extends Error {
  readonly code: ReviewerLoopErrorCode;

  constructor(code: ReviewerLoopErrorCode, message: string) {
    super(message);
    this.name = 'ReviewerLoopError';
    this.code = code;
  }
}

export interface ReviewerLoopOptions {
  slotId: string;
  client: ReviewerClientPort;
  review: ReviewerFn;
  /** Slide the review lease while `review` runs. Default 60 s (PLAN 5.3). */
  heartbeatIntervalMs?: number;
  /** Refresh the slot session heartbeat while the loop runs. Default 30 s. */
  sessionHeartbeatIntervalMs?: number;
  /** Long-poll timeout for `wait`. Default 25 s (server maximum 60 s). */
  waitTimeoutMs?: number;
  /** Starting event cursor. Set to the status event tail so old events are not replayed. */
  initialCursor?: number;
  onLog?: (line: string) => void;
}

export interface ReviewerRunOptions {
  signal?: AbortSignal;
  maxReviews?: number;
}

export interface ReviewerRunSummary {
  reviews: number;
  approved: number;
  changes: number;
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.length > 0 ? code : 'ERROR';
}

/** Only first-refusal contention makes NOT_OWNER retryable; wrong-role/auth errors throw. */
function isRetryableClaimError(error: unknown): boolean {
  const code = codeOf(error);
  if (code === 'NOT_OWNER') {
    const oldSlot = (error as { details?: { old_slot?: unknown } } | null)?.details?.old_slot;
    return typeof oldSlot === 'string' && oldSlot.length > 0;
  }
  return code === 'NOT_FOUND' || code === 'CARD_STATE';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Validate a callback or review-command verdict object. */
export function parseReviewerVerdict(raw: unknown): ReviewerVerdict {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ReviewerLoopError('INVALID_VERDICT', 'review verdict must be an object with a verdict field');
  }
  const data = raw as Record<string, unknown>;
  if (data.verdict === 'approve') return { verdict: 'approve' };
  if (data.verdict === 'changes') {
    if (typeof data.note !== 'string' || data.note.trim().length === 0) {
      throw new ReviewerLoopError('INVALID_VERDICT', 'a changes verdict needs a non-empty consolidated note');
    }
    return { verdict: 'changes', note: data.note };
  }
  throw new ReviewerLoopError('INVALID_VERDICT', 'verdict must be "approve" or "changes"');
}

export class ReviewerLoop {
  readonly slotId: string;
  private readonly client: ReviewerClientPort;
  private readonly review: ReviewerFn;
  private readonly heartbeatIntervalMs: number;
  private readonly sessionHeartbeatIntervalMs: number;
  private readonly waitTimeoutMs: number;
  private readonly log: (line: string) => void;
  private cursor = 0;
  private needClaim = false;

  constructor(options: ReviewerLoopOptions) {
    this.slotId = options.slotId;
    this.client = options.client;
    this.review = options.review;
    this.heartbeatIntervalMs = Math.max(1, options.heartbeatIntervalMs ?? 60_000);
    this.sessionHeartbeatIntervalMs = Math.max(1, options.sessionHeartbeatIntervalMs ?? 30_000);
    this.waitTimeoutMs = Math.max(1, Math.min(60_000, options.waitTimeoutMs ?? 25_000));
    this.cursor = Math.max(0, Math.floor(Number(options.initialCursor ?? 0)));
    this.log = options.onLog ?? (() => {});
  }

  /** Last event sequence consumed from the coordinator (diagnostic only). */
  position(): number {
    return this.cursor;
  }

  /**
   * Wait for a review wake, then claim the oldest unleased review. The loop
   * does not claim on startup or on unrelated events: it waits for
   * `review.available` (or a wait timeout, which covers a first-refusal
   * window ending while parked). A claim refused by first-refusal contention,
   * a still-opening PR, or a vanished review is not fatal; the loop parks
   * again. Wrong-role/auth, protocol and network failures are thrown.
   */
  async nextReview(signal?: AbortSignal): Promise<ReviewerClaimView | null> {
    for (;;) {
      if (signal?.aborted) return null;
      if (this.needClaim) {
        try {
          const claimed = await this.client.claimReview();
          this.needClaim = false;
          this.log(`claimed review ${claimed.review_id} for ${claimed.card_id} (epoch ${claimed.epoch})`);
          return claimed;
        } catch (error) {
          if (!isRetryableClaimError(error)) throw error;
          this.needClaim = false;
          this.log(`no review claimed (${codeOf(error)})`);
        }
      }
      let batch: { events: ReviewerEvent[]; cursor: number; timed_out?: boolean };
      try {
        batch = await this.client.waitEvents(this.cursor, this.waitTimeoutMs, signal ? { signal } : {});
      } catch (error) {
        if (signal?.aborted || codeOf(error) === 'ABORTED') return null;
        throw error;
      }
      const nextCursor = Number(batch?.cursor);
      if (Number.isFinite(nextCursor) && nextCursor > this.cursor) this.cursor = nextCursor;
      const events = Array.isArray(batch?.events) ? batch.events : [];
      // Wake only on a review event; a timeout still retries a claim once so a
      // first-refusal window that ended while parked is picked up.
      this.needClaim = events.some((event) => event?.type === 'review.available') || Boolean(batch?.timed_out);
    }
  }

  /** Run one claimed review: fetch packet, heartbeat the lease, apply the verdict. */
  async completeReview(
    review: ReviewerClaimView,
    signal?: AbortSignal,
  ): Promise<{ verdict: 'approve' | 'changes' }> {
    const reviewAbort = new AbortController();
    const workAbort = new AbortController();
    const linkSignal = (source?: AbortSignal): void => {
      if (!source) return;
      if (source.aborted) {
        workAbort.abort(source.reason);
        return;
      }
      source.addEventListener('abort', () => workAbort.abort(source.reason), { once: true });
    };
    linkSignal(signal);
    linkSignal(reviewAbort.signal);

    let leaseError: ReviewerLoopError | null = null;
    let heartbeatBusy = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    const stopHeartbeat = (): void => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };
    const heartbeatOnce = async (): Promise<void> => {
      if (heartbeatBusy || leaseError) return;
      heartbeatBusy = true;
      try {
        await this.client.heartbeatReview(review.review_id);
      } catch (error) {
        leaseError = new ReviewerLoopError(
          'LEASE_LOST',
          `review ${review.review_id} heartbeat failed (${codeOf(error)}): ${messageOf(error)}`,
        );
        reviewAbort.abort(leaseError);
      } finally {
        heartbeatBusy = false;
      }
    };
    heartbeatTimer = setInterval(() => void heartbeatOnce(), this.heartbeatIntervalMs);
    (heartbeatTimer as { unref?: () => void }).unref?.();

    try {
      let packet: any;
      try {
        packet = await this.client.getReviewPacket(review.review_id);
      } catch (error) {
        throw new ReviewerLoopError('PACKET_FAILED', `review packet failed (${codeOf(error)}): ${messageOf(error)}`);
      }
      if (leaseError) throw leaseError;
      if (signal?.aborted) throw new ReviewerLoopError('ABORTED', 'reviewer loop stopped before the review started');
      if (workAbort.signal.aborted) throw new ReviewerLoopError('LEASE_LOST', 'review lease was lost before the review started');

      const rawVerdict = await this.review({
        slotId: this.slotId,
        review,
        packet,
        signal: workAbort.signal,
      });
      if (leaseError) throw leaseError;
      if (signal?.aborted) throw new ReviewerLoopError('ABORTED', 'reviewer loop stopped while the review ran');
      if (workAbort.signal.aborted) throw new ReviewerLoopError('LEASE_LOST', 'review lease was lost while the review ran');
      const verdict = parseReviewerVerdict(rawVerdict);
      if (verdict.verdict === 'approve') {
        await this.client.approveReview(review.review_id, {
          head_sha: String(review.head_sha ?? ''),
          scope_digest: String(review.scope_digest ?? ''),
          manifest_digest: String(review.manifest_digest ?? ''),
        });
        this.log(`approved ${review.card_id} (review=${review.review_id})`);
      } else {
        await this.client.requestChangesReview(review.review_id, { note: verdict.note });
        this.log(`requested changes for ${review.card_id} (review=${review.review_id})`);
      }
      stopHeartbeat();
      return { verdict: verdict.verdict };
    } catch (error) {
      stopHeartbeat();
      throw error;
    }
  }

  /**
   * Run the slot loop: send a session heartbeat, then repeat claim -> review
   * until the signal aborts or maxReviews is reached. A session heartbeat
   * failure stops the loop fail-closed (SESSION_LOST).
   */
  async run(opts: ReviewerRunOptions = {}): Promise<ReviewerRunSummary> {
    const external = opts.signal;
    const controller = new AbortController();
    const externalAborted = (): boolean => Boolean(external?.aborted);
    const onExternalAbort = (): void => controller.abort(external?.reason);
    if (external) {
      if (external.aborted) controller.abort(external.reason);
      else external.addEventListener('abort', onExternalAbort, { once: true });
    }
    let sessionError: ReviewerLoopError | null = null;
    const summary: ReviewerRunSummary = { reviews: 0, approved: 0, changes: 0 };

    let sessionBusy = false;
    const sessionOnce = async (): Promise<void> => {
      if (sessionBusy || sessionError) return;
      sessionBusy = true;
      try {
        await this.client.slotHeartbeat();
      } catch (error) {
        sessionError = new ReviewerLoopError(
          'SESSION_LOST',
          `slot heartbeat failed (${codeOf(error)}): ${messageOf(error)}; stopping the reviewer loop`,
        );
        if (!controller.signal.aborted) controller.abort(sessionError);
      } finally {
        sessionBusy = false;
      }
    };
    await sessionOnce();
    const sessionTimer = setInterval(() => void sessionOnce(), this.sessionHeartbeatIntervalMs);
    (sessionTimer as { unref?: () => void }).unref?.();

    try {
      while (
        !controller.signal.aborted &&
        !sessionError &&
        (opts.maxReviews === undefined || summary.reviews < opts.maxReviews)
      ) {
        const review = await this.nextReview(controller.signal);
        if (!review) break;
        summary.reviews += 1;
        try {
          const result = await this.completeReview(review, controller.signal);
          if (result.verdict === 'approve') summary.approved += 1;
          else summary.changes += 1;
        } catch (error) {
          if (sessionError) throw sessionError;
          if (error instanceof ReviewerLoopError && error.code === 'ABORTED' && externalAborted()) break;
          throw error;
        }
      }
      if (sessionError) throw sessionError;
      return summary;
    } finally {
      clearInterval(sessionTimer);
      if (external) external.removeEventListener('abort', onExternalAbort);
    }
  }
}
