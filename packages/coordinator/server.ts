// HTTP API for the workflow v5 coordinator (contract: docs/workflow-v5/CONTRACT.md).
// Every route except /v5/health needs a slot token and the protocol header.
// Every mutation needs an Idempotency-Key; a repeat returns the first result.

import { CoordinatorError, PROTOCOL_VERSION, errorBody } from './contract';
import type { Coordinator } from './core';

type Json = Record<string, unknown>;

const PROTOCOL_HEADER = 'x-v5-protocol';
const IDEMPOTENCY_HEADER = 'idempotency-key';

function jsonResponse(status: number, body: Json): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function ok(result: unknown, status = 200): Response {
  return jsonResponse(status, { ok: true, result });
}

function fail(error: unknown): Response {
  const body = errorBody(error);
  const status = error instanceof CoordinatorError ? error.status : 500;
  return jsonResponse(status, { ok: false, error: body });
}

function parseBodyInt(value: string | undefined, name: string): number {
  if (!value || !/^\d+$/.test(value)) throw new CoordinatorError('INVALID_REQUEST', `${name} must be a positive integer`);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new CoordinatorError('INVALID_REQUEST', `${name} must be a positive integer`);
  return n;
}

export interface AppOptions {
  /** Optional clock for tests (not used by routes directly; kept for symmetry). */
  now?: () => number;
}

export function createApp(coordinator: Coordinator): { fetch: (request: Request) => Promise<Response> } {
  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    let slotId: string | null = null;
    let status = 200;
    let response: Response;
    let idempotency: { slotId: string; route: string; key: string } | null = null;
    try {
      if (pathname === '/v5/health' && method === 'GET') {
        response = ok({
          protocol: PROTOCOL_VERSION,
          coordinator_epoch: coordinator.epoch,
          instance_id: coordinator.instanceId,
          ...coordinator.status(),
        });
        return response;
      }

      // Protocol version gate.
      const protocol = request.headers.get(PROTOCOL_HEADER);
      if (protocol !== PROTOCOL_VERSION) {
        throw new CoordinatorError('PROTOCOL_MISMATCH', `send ${PROTOCOL_HEADER}: ${PROTOCOL_VERSION}`, {
          expected: PROTOCOL_VERSION,
          received: protocol,
        });
      }

      // Slot auth.
      const auth = request.headers.get('authorization') ?? '';
      const match = /^Bearer\s+(.+)$/i.exec(auth);
      const slot = match ? coordinator.authenticate(match[1]!.trim()) : null;
      if (!slot) throw new CoordinatorError('UNAUTHORIZED', 'missing or invalid slot token');
      slotId = slot.id;

      const isMutation = method !== 'GET' && method !== 'HEAD';
      const routeKey = routeName(method, pathname);
      if (isMutation) {
        const key = request.headers.get(IDEMPOTENCY_HEADER);
        if (!key || key.trim().length === 0) {
          throw new CoordinatorError('INVALID_REQUEST', `Idempotency-Key header is required for ${method} ${pathname}`);
        }
        idempotency = { slotId, route: routeKey, key: key.trim() };
        const stored = coordinator.db
          .query('SELECT status, response FROM idempotency WHERE slot_id = ? AND route = ? AND key = ?')
          .get(idempotency.slotId, idempotency.route, idempotency.key) as { status: number; response: string } | null;
        if (stored) {
          return new Response(stored.response, {
            status: stored.status,
            headers: { 'content-type': 'application/json; charset=utf-8', 'x-idempotent-replay': '1' },
          });
        }
      }

      response = await route(coordinator, request, method, pathname, url, slot, idempotency);
      status = response.status;
      if (isMutation && idempotency && response.status < 500) {
        const text = await response.clone().text();
        try {
          const nowV = coordinator.epoch > 0 ? Date.now() : Date.now();
          coordinator.db
            .query('INSERT OR REPLACE INTO idempotency (slot_id, route, key, status, response, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(idempotency.slotId, idempotency.route, idempotency.key, response.status, text, nowV);
        } catch {
          // Idempotency storage must not hide a successful mutation.
        }
      }
      return response;
    } catch (error) {
      response = fail(error);
      status = response.status;
      return response;
    } finally {
      try {
        coordinator.db
          .query('INSERT INTO api_usage (at, slot_id, method, path, status) VALUES (?, ?, ?, ?, ?)')
          .run(Date.now(), slotId, method, pathname, status);
      } catch {
        // Usage accounting is best effort.
      }
    }
  }

  return { fetch: handle };
}

function routeName(method: string, pathname: string): string {
  if (pathname === '/v5/slots/heartbeat' && method === 'POST') return 'POST /v5/slots/heartbeat';
  if (pathname === '/v5/claims' && method === 'POST') return 'POST /v5/claims';
  if (/^\/v5\/claims\/\d+\/heartbeat$/.test(pathname)) return 'POST /v5/claims/:id/heartbeat';
  if (/^\/v5\/claims\/\d+\/push$/.test(pathname)) return 'POST /v5/claims/:id/push';
  if (/^\/v5\/claims\/\d+\/submit$/.test(pathname)) return 'POST /v5/claims/:id/submit';
  if (/^\/v5\/claims\/\d+\/release$/.test(pathname)) return 'POST /v5/claims/:id/release';
  if (/^\/v5\/claims\/\d+\/scope$/.test(pathname)) return 'POST /v5/claims/:id/scope';
  if (pathname === '/v5/reviews/claim' && method === 'POST') return 'POST /v5/reviews/claim';
  if (/^\/v5\/reviews\/\d+\/packet$/.test(pathname)) return 'GET /v5/reviews/:id/packet';
  if (/^\/v5\/reviews\/\d+\/heartbeat$/.test(pathname)) return 'POST /v5/reviews/:id/heartbeat';
  if (/^\/v5\/reviews\/\d+\/approve$/.test(pathname)) return 'POST /v5/reviews/:id/approve';
  if (/^\/v5\/reviews\/\d+\/request-changes$/.test(pathname)) return 'POST /v5/reviews/:id/request-changes';
  if (pathname === '/v5/pool/drafts/propose' && method === 'POST') return 'POST /v5/pool/drafts/propose';
  if (/^\/v5\/pool\/drafts\/\d+\/(approve|reject|withdraw)$/.test(pathname)) return `POST /v5/pool/drafts/:id/${pathname.split('/').pop()}`;
  if (/^\/v5\/pool\/cards\/[^/]+\/split$/.test(pathname)) return 'POST /v5/pool/cards/:id/split';
  if (pathname === '/v5/pool/audits' && method === 'POST') return 'POST /v5/pool/audits';
  if (pathname === '/v5/pool/sync' && method === 'POST') return 'POST /v5/pool/sync';
  return `${method} ${pathname}`;
}

async function readJson(request: Request): Promise<Json> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new CoordinatorError('INVALID_REQUEST', 'request body must be valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CoordinatorError('INVALID_REQUEST', 'request body must be a JSON object');
  }
  return parsed as Json;
}

function requireString(body: Json, field: string): string {
  const value = body[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new CoordinatorError('INVALID_REQUEST', `${field} must be a non-empty string`);
  }
  return value;
}

async function route(
  coordinator: Coordinator,
  request: Request,
  method: string,
  pathname: string,
  url: URL,
  slot: { id: string; role: 'worker' | 'reviewer' },
  idempotency: { slotId: string; route: string; key: string } | null,
): Promise<Response> {
  if (method === 'GET' && pathname === '/v5/status') {
    return ok(coordinator.status());
  }
  if (method === 'POST' && pathname === '/v5/slots/heartbeat') {
    return ok(coordinator.slotHeartbeat(slot.id));
  }
  if (method === 'GET' && pathname === '/v5/wait') {
    const cursorRaw = url.searchParams.get('cursor') ?? '0';
    if (!/^\d+$/.test(cursorRaw)) throw new CoordinatorError('INVALID_REQUEST', 'cursor must be a non-negative integer');
    const timeoutRaw = url.searchParams.get('timeout_ms');
    const timeoutMs = timeoutRaw == null ? 25_000 : Number(timeoutRaw);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > 60_000) {
      throw new CoordinatorError('INVALID_REQUEST', 'timeout_ms must be 0..60000');
    }
    const claimableRaw = url.searchParams.get('claimable');
    if (claimableRaw !== null && claimableRaw !== '0' && claimableRaw !== '1' && claimableRaw !== 'true' && claimableRaw !== 'false') {
      throw new CoordinatorError('INVALID_REQUEST', 'claimable must be 0, 1, true or false');
    }
    const claimable = claimableRaw === null ? true : claimableRaw === '1' || claimableRaw === 'true';
    const result = await coordinator.wait(slot.id, { cursor: Number(cursorRaw), timeoutMs, claimable });
    return ok(result);
  }
  const packetMatch = /^\/v5\/reviews\/(\d+)\/packet$/.exec(pathname);
  if (packetMatch && method === 'GET') {
    const reviewId = parseBodyInt(packetMatch[1], 'review id');
    return ok(await coordinator.reviewPacket(slot.id, reviewId));
  }
  if (method === 'POST' && pathname === '/v5/claims') {
    const body = await readJson(request);
    const cardId = requireString(body, 'card_id');
    return ok(coordinator.claimCard(slot.id, cardId));
  }
  let match = /^\/v5\/claims\/(\d+)\/(heartbeat|push|submit|release|scope)$/.exec(pathname);
  if (match && method === 'POST') {
    const claimId = parseBodyInt(match[1], 'claim id');
    const action = match[2];
    if (action === 'heartbeat') return ok(coordinator.heartbeatClaim(slot.id, claimId));
    if (action === 'release') return ok(coordinator.releaseClaim(slot.id, claimId));
    if (action === 'scope') {
      const body = await readJson(request);
      if (!Array.isArray(body.scope) || body.scope.some((entry) => typeof entry !== 'string')) {
        throw new CoordinatorError('INVALID_REQUEST', 'scope must be a string array');
      }
      return ok(coordinator.expandScope(slot.id, claimId, body.scope as string[]));
    }
    if (action === 'push') {
      const baseSha = request.headers.get('x-base-sha') ?? '';
      const headSha = request.headers.get('x-head-sha') ?? '';
      if (!baseSha || !headSha) throw new CoordinatorError('INVALID_REQUEST', 'x-base-sha and x-head-sha headers are required');
      const bundle = new Uint8Array(await request.arrayBuffer());
      return ok(coordinator.pushBundle(slot.id, claimId, { bundle, baseSha, headSha }));
    }
    if (action === 'submit') {
      const body = await readJson(request);
      const headSha = requireString(body, 'head_sha');
      const title = typeof body.title === 'string' ? body.title : undefined;
      const prBody = typeof body.body === 'string' ? body.body : undefined;
      const baseBranch = typeof body.base_branch === 'string' ? body.base_branch : undefined;
      return ok(coordinator.submitClaim(slot.id, claimId, { headSha, title, body: prBody, baseBranch }));
    }
  }
  if (method === 'POST' && pathname === '/v5/reviews/claim') {
    const body = await readJson(request);
    const cardId = typeof body.card_id === 'string' && body.card_id.length > 0 ? body.card_id : undefined;
    const takeover = body.takeover === true;
    return ok(coordinator.claimReview(slot.id, cardId, { takeover }));
  }
  match = /^\/v5\/reviews\/(\d+)\/(heartbeat|approve|request-changes)$/.exec(pathname);
  if (match && method === 'POST') {
    const reviewId = parseBodyInt(match[1], 'review id');
    const action = match[2];
    if (action === 'heartbeat') return ok(coordinator.heartbeatReview(slot.id, reviewId));
    if (action === 'approve') {
      const body = await readJson(request);
      return ok(
        coordinator.approveReview(slot.id, reviewId, {
          headSha: requireString(body, 'head_sha'),
          scopeDigest: requireString(body, 'scope_digest'),
          manifestDigest: requireString(body, 'manifest_digest'),
        }),
      );
    }
    if (action === 'request-changes') {
      const body = await readJson(request);
      const note = typeof body.note === 'string' ? body.note : '';
      return ok(coordinator.requestChangesReview(slot.id, reviewId, { note }));
    }
  }
  // Reviewer pool work (reviewer slots only; the coordinator enforces the role).
  if (method === 'GET' && pathname === '/v5/pool/report') {
    return ok(coordinator.poolReport(slot.id));
  }
  if (method === 'GET' && pathname === '/v5/pool/drafts') {
    const state = url.searchParams.get('state') ?? undefined;
    const cardId = url.searchParams.get('card_id') ?? undefined;
    return ok(
      coordinator.listDrafts(slot.id, {
        ...(state !== undefined ? { state } : {}),
        ...(cardId !== undefined ? { card_id: cardId } : {}),
      }),
    );
  }
  let poolMatch = /^\/v5\/pool\/drafts\/(\d+)$/.exec(pathname);
  if (poolMatch && method === 'GET') {
    return ok(coordinator.getDraft(slot.id, parseBodyInt(poolMatch[1], 'draft id')));
  }
  if (method === 'POST' && pathname === '/v5/pool/drafts/propose') {
    const body = await readJson(request);
    return ok(coordinator.proposeCard(slot.id, body));
  }
  poolMatch = /^\/v5\/pool\/drafts\/(\d+)\/(approve|reject|withdraw)$/.exec(pathname);
  if (poolMatch && method === 'POST') {
    const draftId = parseBodyInt(poolMatch[1], 'draft id');
    const action = poolMatch[2];
    if (action === 'withdraw') return ok(coordinator.withdrawDraft(slot.id, draftId));
    const body = await readJson(request);
    const note = typeof body.note === 'string' ? body.note : undefined;
    if (action === 'approve') return ok(coordinator.approveDraft(slot.id, draftId, note !== undefined ? { note } : {}));
    return ok(coordinator.rejectDraft(slot.id, draftId, note !== undefined ? { note } : {}));
  }
  poolMatch = /^\/v5\/pool\/cards\/([^/]+)\/split$/.exec(pathname);
  if (poolMatch && method === 'POST') {
    const body = await readJson(request);
    const cardId = decodeURIComponent(poolMatch[1]!);
    const note = typeof body.note === 'string' ? body.note : undefined;
    return ok(
      coordinator.splitCard(slot.id, cardId, {
        drafts: Array.isArray(body.drafts) ? body.drafts : [],
        ...(note !== undefined ? { note } : {}),
      }),
    );
  }
  if (method === 'POST' && pathname === '/v5/pool/audits') {
    const body = await readJson(request);
    return ok(
      coordinator.auditAccepted(slot.id, {
        ...(typeof body.card_id === 'string' ? { card_id: body.card_id } : {}),
        ...(typeof body.verdict === 'string' ? { verdict: body.verdict } : {}),
        ...(typeof body.note === 'string' ? { note: body.note } : {}),
        ...(body.follow_up && typeof body.follow_up === 'object' && !Array.isArray(body.follow_up)
          ? { follow_up: body.follow_up as Record<string, unknown> }
          : {}),
      }),
    );
  }
  if (method === 'POST' && pathname === '/v5/pool/sync') {
    return ok(coordinator.requestPoolSync(slot.id));
  }
  void request;
  void idempotency;
  throw new CoordinatorError('NOT_FOUND', `no route for ${method} ${pathname}`);
}
