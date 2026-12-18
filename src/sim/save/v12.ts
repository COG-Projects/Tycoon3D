import { SAVE_VERSION } from '../simulation';
import { sanitizeDocksState } from '../water/docks';
import type { GameState } from '../types';
import { isRecord, type SaveRecord } from './schema';
import { validateV11GameState } from './v11';

// v11 -> v12: persist water docks and ships in GameState.
//
// v12 adds the optional state.docks field (water docks: river docks, cargo harbours,
// deep ports and boatyards). Ships already live in state.vehicles as transport 'boat'
// with one unit per ship. Water depth and ship paths are derived from the height map,
// so they rebuild from state.heights on load and are not stored in the save.
// Older v11 saves have no docks field; the migration keeps every v11 field and stamps
// version 12. The docks field stays optional, so a v11 save loads with no docks.

export function migrateV11ToV12(data: unknown): SaveRecord {
  if (!isRecord(data)) throw new Error('v11 save must be an object.');
  return {
    ...data,
    version: SAVE_VERSION,
  };
}

// Validation of the current v12 save shape: all v11 fields plus the optional docks field.
export function validateV12GameState(data: unknown): GameState | null {
  const base = validateV11GameState(data);
  if (!base || !isRecord(data)) return null;
  if (data.docks !== undefined) {
    if (!isRecord(data.docks) || data.docks.version !== 1 || !Array.isArray(data.docks.docks)) {
      return null;
    }
    const clean = sanitizeDocksState(data.docks, base.mapSize);
    if (!clean || clean.docks.length !== data.docks.docks.length) return null;
  }
  return base;
}
