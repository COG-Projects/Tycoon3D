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

// Validation of the current v14 save shape: all v13 fields plus optional valid fleet views.
// Money and company cash must be finite safe integers. Negative whole dollars stay valid
// because running costs can drive a live game below zero. The seed must be a non-negative
// safe integer. Saved loans, when present, must pass validateLoans.
export function validateV14GameState(data: unknown): GameState | null {
  const base = validateV13GameState(data);
  if (!base || !isRecord(data)) return null;
  if (!Number.isSafeInteger(base.money)) return null;
  if (!isRecord(base.company) || !Number.isSafeInteger(base.company.cash)) return null;
  if (!Number.isSafeInteger(base.seed) || base.seed < 0) return null;
  if (data.fleetViews !== undefined && validateFleetViews(data.fleetViews).length > 0) {
    return null;
  }
  if (validateLoans(base).length > 0) return null;
  return base;
}
