import { isTransportKind } from '../fleet/types';
import type { RouteDraft, RouteOrderDraft } from '../fleet/draftTypes';
import type { TileCoord } from '../types';
import { isOrderLoadRule, ORDER_LOAD_RULES } from './types';
import type { OrderLoadRule } from './types';

// Pure edit helpers for RouteDraft stop calls: add, remove, move and update.
// Every helper returns a new draft and never changes the input draft or its orders.
// Edits are deterministic: the same input always gives the same output.

export interface StopCallCheckResult {
  ok: boolean;
  errors: string[];
}

export type RouteDraftEditResult =
  | { ok: true; draft: RouteDraft }
  | { ok: false; errors: string[] };

// Load rules that may carry a cargo filter.
export const CARGO_FILTER_RULES: readonly OrderLoadRule[] = ['load', 'transfer'];

// Check one stop call. Enforces waitTicks and cargoId rules for each load rule.
export function validateStopCall(call: unknown): StopCallCheckResult {
  const errors: string[] = [];
  if (!isRecord(call)) return { ok: false, errors: ['Stop call must be an object.'] };

  if (!isPositiveInt(call.stopId)) errors.push('Stop call stopId must be a positive integer.');
  if (!isTile(call.tile)) errors.push('Stop call tile needs integer x and y.');

  const load = call.load;
  if (!isOrderLoadRule(load)) {
    errors.push(`Stop call has unknown load rule ${String(load)}.`);
  } else {
    const waitTicks = call.waitTicks;
    if (!isNonNegInt(waitTicks)) {
      errors.push('Stop call waitTicks must be a non-negative integer.');
    } else if (load === 'wait' && waitTicks <= 0) {
      errors.push('Stop call wait order needs positive waitTicks.');
    } else if (load !== 'wait' && waitTicks !== 0) {
      errors.push('Stop call waitTicks must be 0 unless load is wait.');
    }

    const cargoId = call.cargoId;
    if (cargoId !== null && (typeof cargoId !== 'string' || cargoId.trim().length === 0)) {
      errors.push('Stop call cargoId must be a non-empty string or null.');
    } else if (cargoId !== null && !CARGO_FILTER_RULES.includes(load)) {
      errors.push(`Stop call cargoId is only allowed on ${CARGO_FILTER_RULES.join(' or ')} orders.`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export function isValidStopCall(call: unknown): boolean {
  return validateStopCall(call).ok;
}

// Add a stop call at index, or append it when index is omitted.
export function addStopCall(draft: unknown, call: unknown, index?: number): RouteDraftEditResult {
  const draftCheck = checkDraft(draft);
  if (!draftCheck.ok) return { ok: false, errors: draftCheck.errors };
  const valid = draft as RouteDraft;

  const errors = [...validateStopCall(call).errors];
  const at = index === undefined ? valid.orders.length : index;
  if (!isInt(at) || at < 0 || at > valid.orders.length) {
    errors.push(`Stop call index ${describe(index)} is out of range.`);
  }
  if (errors.length > 0) return { ok: false, errors };

  const orders = valid.orders.map(copyCall);
  orders.splice(at, 0, copyCall(call as RouteOrderDraft));
  return { ok: true, draft: { ...valid, orders } };
}

// Remove the stop call at index.
export function removeStopCall(draft: unknown, index: number): RouteDraftEditResult {
  const draftCheck = checkDraft(draft);
  if (!draftCheck.ok) return { ok: false, errors: draftCheck.errors };
  const valid = draft as RouteDraft;

  if (!isInt(index) || index < 0 || index >= valid.orders.length) {
    return { ok: false, errors: [`Stop call index ${describe(index)} is out of range.`] };
  }

  const orders = valid.orders.filter((_, i) => i !== index).map(copyCall);
  return { ok: true, draft: { ...valid, orders } };
}

// Move the stop call at fromIndex to toIndex. Both indexes refer to positions in the orders list.
export function moveStopCall(
  draft: unknown,
  fromIndex: number,
  toIndex: number,
): RouteDraftEditResult {
  const draftCheck = checkDraft(draft);
  if (!draftCheck.ok) return { ok: false, errors: draftCheck.errors };
  const valid = draft as RouteDraft;
  const last = valid.orders.length - 1;

  const errors: string[] = [];
  if (!isInt(fromIndex) || fromIndex < 0 || fromIndex > last) {
    errors.push(`Stop call fromIndex ${describe(fromIndex)} is out of range.`);
  }
  if (!isInt(toIndex) || toIndex < 0 || toIndex > last) {
    errors.push(`Stop call toIndex ${describe(toIndex)} is out of range.`);
  }
  if (errors.length > 0) return { ok: false, errors };

  const orders = valid.orders.map(copyCall);
  const [moved] = orders.splice(fromIndex, 1);
  orders.splice(toIndex, 0, moved);
  return { ok: true, draft: { ...valid, orders } };
}

// Update one stop call with a patch. The merged call must pass the stop call rules.
export function updateStopCall(
  draft: unknown,
  index: number,
  patch: unknown,
): RouteDraftEditResult {
  const draftCheck = checkDraft(draft);
  if (!draftCheck.ok) return { ok: false, errors: draftCheck.errors };
  const valid = draft as RouteDraft;

  const errors: string[] = [];
  if (!isInt(index) || index < 0 || index >= valid.orders.length) {
    errors.push(`Stop call index ${describe(index)} is out of range.`);
  }
  const patchCheck = checkPatch(patch, ['stopId', 'tile', 'load', 'waitTicks', 'cargoId']);
  for (const error of patchCheck.errors) errors.push(error);
  if (errors.length > 0) return { ok: false, errors };

  const current = valid.orders[index];
  const merged: Record<string, unknown> = {
    stopId: current.stopId,
    tile: current.tile,
    load: current.load,
    waitTicks: current.waitTicks,
    cargoId: current.cargoId,
    ...(patch as Record<string, unknown>),
  };
  const callCheck = validateStopCall(merged);
  if (!callCheck.ok) return { ok: false, errors: callCheck.errors };

  const updated = copyCall(merged as unknown as RouteOrderDraft);
  const orders = valid.orders.map((order, i) => (i === index ? updated : copyCall(order)));
  return { ok: true, draft: { ...valid, orders } };
}

// Update the load rule, wait ticks and cargo filter of one stop call.
export function updateOrderLoad(
  draft: unknown,
  index: number,
  patch: unknown,
): RouteDraftEditResult {
  const draftCheck = checkDraft(draft);
  if (!draftCheck.ok) return { ok: false, errors: draftCheck.errors };
  const patchCheck = checkPatch(patch, ['load', 'waitTicks', 'cargoId']);
  if (!patchCheck.ok) return { ok: false, errors: patchCheck.errors };
  return updateStopCall(draft, index, patch);
}

function checkDraft(draft: unknown): StopCallCheckResult {
  const errors: string[] = [];
  if (!isRecord(draft)) return { ok: false, errors: ['Route draft must be an object.'] };

  if (typeof draft.name !== 'string' || draft.name.trim().length === 0) {
    errors.push('Route draft needs a non-empty name.');
  }
  if (!isTransportKind(draft.transport)) {
    errors.push(`Unknown route transport: ${String(draft.transport)}.`);
  }
  if (draft.groupId !== null && !isPositiveInt(draft.groupId)) {
    errors.push('Route draft groupId must be a positive integer or null.');
  }
  if (!Array.isArray(draft.orders)) {
    errors.push('Route draft needs an orders list.');
  }
  return { ok: errors.length === 0, errors };
}

function checkPatch(patch: unknown, allowedKeys: readonly string[]): StopCallCheckResult {
  if (!isRecord(patch)) return { ok: false, errors: ['Stop call patch must be an object.'] };
  const keys = Object.keys(patch);
  if (keys.length === 0) return { ok: false, errors: ['Stop call patch needs at least one field.'] };
  const errors: string[] = [];
  for (const key of keys) {
    if (!allowedKeys.includes(key)) errors.push(`Stop call patch has unknown field ${key}.`);
  }
  return { ok: errors.length === 0, errors };
}

function copyCall(call: RouteOrderDraft): RouteOrderDraft {
  return {
    stopId: call.stopId,
    tile: { x: call.tile.x, y: call.tile.y },
    load: call.load,
    waitTicks: call.waitTicks,
    cargoId: call.cargoId,
  };
}

function describe(value: unknown): string {
  return typeof value === 'number' ? String(value) : JSON.stringify(value) ?? String(value);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function isPositiveInt(v: unknown): v is number {
  return isInt(v) && v > 0;
}

function isNonNegInt(v: unknown): v is number {
  return isInt(v) && v >= 0;
}

function isTile(v: unknown): v is TileCoord {
  return isRecord(v) && isInt(v.x) && isInt(v.y);
}

// Keep the accepted load rule list reachable for callers that validate UI choices.
export const ROUTE_DRAFT_LOAD_RULES = ORDER_LOAD_RULES;
