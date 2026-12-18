import { SAVE_VERSION } from '../simulation';
import { sanitizeAirportsState } from '../air/airports';
import type { GameState } from '../types';
import { isRecord, type SaveRecord } from './schema';
import { validateV12GameState } from './v12';

// v12 -> v13: persist airports and hangars in GameState.
//
// v13 adds the optional state.airports field (airports and hangars: airstrips, regional
// airports, international airports and hangars). Aircraft already live in state.vehicles as
// transport 'plane' with one unit per aircraft. Flight paths and the runway queue are
// runtime state and are not stored in the save; they rebuild from the flight planner on load.
// Older v12 saves have no airports field; the migration keeps every v12 field and stamps
// version 13. The airports field stays optional, so a v12 save loads with no airports.

export function migrateV12ToV13(data: unknown): SaveRecord {
  if (!isRecord(data)) throw new Error('v12 save must be an object.');
  return {
    ...data,
    version: SAVE_VERSION,
  };
}

// Validation of the current v13 save shape: all v12 fields plus the optional airports field.
export function validateV13GameState(data: unknown): GameState | null {
  const base = validateV12GameState(data);
  if (!base || !isRecord(data)) return null;
  if (data.airports !== undefined) {
    if (
      !isRecord(data.airports) ||
      data.airports.version !== 1 ||
      !Array.isArray(data.airports.airports)
    ) {
      return null;
    }
    const clean = sanitizeAirportsState(data.airports, base.mapSize);
    if (!clean || clean.airports.length !== data.airports.airports.length) return null;
  }
  return base;
}
