import { installTruckProjection } from '../fleet/state';
import type { GameState } from '../types';
import { CURRENT_SAVE_VERSION, isRecord, type SaveRecord } from './schema';
import { validateV14GameState } from './v14';

// v14 -> v15: the legacy single-truck field moves into the fleet.
//
// A v14 save carries both the legacy state.truck view and the fleet truck vehicle that
// mirrors it. v15 makes the fleet the only saved source: the migration converts a legacy
// truck without a matching fleet vehicle (same transport, name and type) into one fleet
// truck vehicle with its route, group and orders, then removes the legacy truck field and
// stamps version 15. A v14 save with truck: null just drops the field.

export function migrateV14ToV15(data: unknown): SaveRecord {
  if (!isRecord(data)) throw new Error('v14 save must be an object.');
  // The shared validators check the current save version, so validate a copy stamped with it.
  const validated = validateV14GameState({ ...data, version: CURRENT_SAVE_VERSION });
  if (!validated) throw new Error('v14 save is not valid.');
  const result: SaveRecord = { ...data, version: CURRENT_SAVE_VERSION };
  const legacy = validated.truck;
  if (legacy === null) {
    delete result.truck;
    return result;
  }
  const hasMirror = validated.vehicles.some(
    (v) => v.transport === 'truck' && v.name === legacy.name && v.typeId === legacy.typeId,
  );
  if (!hasMirror) {
    // Work on copies so the input save and its nested objects are not changed. The fleet
    // projection imports the legacy truck as one vehicle, route, group and orders.
    const working: GameState = {
      ...validated,
      vehicles: validated.vehicles.slice(),
      routes: validated.routes.slice(),
      groups: validated.groups.slice(),
      truck: JSON.parse(JSON.stringify(legacy)) as GameState['truck'],
    };
    installTruckProjection(working);
    result.vehicles = working.vehicles;
    result.routes = working.routes;
    result.groups = working.groups;
    result.nextId = working.nextId;
  }
  delete result.truck;
  return result;
}

// Validation of the current v15 save shape: all v14 fields. The legacy truck field is
// optional: a migrated v15 save has no truck field, while a live v15 save still carries
// the legacy truck view. A present truck field must be valid.
export function validateV15GameState(data: unknown): GameState | null {
  if (!isRecord(data)) return null;
  const lacksTruck = !Object.prototype.hasOwnProperty.call(data, 'truck');
  const state = validateV14GameState(lacksTruck ? { ...data, truck: null } : data);
  if (!state) return null;
  if (lacksTruck) {
    // validateV14GameState returns the validated copy; drop the temporary null truck field.
    delete (state as unknown as Record<string, unknown>).truck;
  }
  return state;
}
