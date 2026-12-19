import { SAVE_VERSION } from '../simulation';
import { validateLoans } from '../economy/loans';
import { validateFleetViews } from '../fleet/state';
import type { GameState } from '../types';
import { isRecord, type SaveRecord } from './schema';
import { validateV13GameState } from './v13';

// v13 -> v14: persist saved fleet views in GameState.
//
// v14 adds the optional state.fleetViews field: player-saved fleet list views with filters
// for transport, vehicle class, status, alert, route, group and profit. Older v5 to v13
// saves have no fleetViews field; the migration keeps every earlier field, adds an empty
// fleetViews list and stamps version 14. Validation keeps the field optional, so a save
// without fleetViews still loads.

export function migrateV13ToV14(data: unknown): SaveRecord {
  if (!isRecord(data)) throw new Error('v13 save must be an object.');
  return {
    ...data,
    version: SAVE_VERSION,
    fleetViews: data.fleetViews === undefined ? [] : data.fleetViews,
  };
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

// Money can carry cents from daily running costs, so it is not limited to whole dollars.
// Accept finite values in safe cent precision: the value in cents is a safe integer. This
// rejects NaN, Infinity and huge out-of-range amounts.
function isCentPrecisionMoney(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isSafeInteger(Math.round(value * 100));
}

// Validation of the current v14 save shape: all v13 fields plus optional valid fleet views,
// and hardened money, seed and loan rules (QA-037).
// - money and company.cash must be finite numbers in safe cent precision (negative is allowed);
// - seed must be a non-negative safe integer;
// - the optional loans root field must pass the ECO-002 validateLoans checks.
export function validateV14GameState(data: unknown): GameState | null {
  const base = validateV13GameState(data);
  if (!base || !isRecord(data)) return null;
  if (data.fleetViews !== undefined && validateFleetViews(data.fleetViews).length > 0) {
    return null;
  }
  if (!isCentPrecisionMoney(data.money)) return null;
  if (!isSafeInteger(data.seed) || data.seed < 0) return null;
  if (!isRecord(data.company) || !isCentPrecisionMoney(data.company.cash)) return null;
  if (validateLoans(data).length > 0) return null;
  return base;
}
