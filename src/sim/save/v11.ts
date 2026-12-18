import { SAVE_VERSION } from '../simulation';
import { sanitizeRailState } from '../rail/graph';
import { sanitizeRailStationsState } from '../rail/stations';
import { sanitizeRailDepotsState } from '../rail/depots';
import type { GameState } from '../types';
import { isInt, isRecord, type SaveRecord } from './schema';
import { validateV9GameState } from './v9';

// v10 -> v11: persist the rail network and train consists in GameState.
//
// v11 adds the optional rail fields to the save: state.rail (rail track graph),
// state.railStations (rail stations), state.railDepots (rail depots), state.railBridges,
// state.railTunnels and state.railCrossings. Train consists already live in
// state.vehicles as transport 'train' with one unit for the locomotive and one unit per
// wagon. Older v10 saves have none of the rail fields; the migration keeps every v10
// field and stamps version 11. The rail fields stay optional, so a v10 save loads with an
// empty rail network.

export function migrateV10ToV11(data: unknown): SaveRecord {
  if (!isRecord(data)) throw new Error('v10 save must be an object.');
  return {
    ...data,
    version: SAVE_VERSION,
  };
}

function isNonNegativeInt(value: unknown): value is number {
  return isInt(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return isInt(value) && value >= 1;
}

function isTileInBounds(value: unknown, size: number): boolean {
  if (!isRecord(value)) return false;
  if (!isInt(value.x) || !isInt(value.y)) return false;
  return value.x >= 0 && value.y >= 0 && value.x < size && value.y < size;
}

function isAxis(value: unknown): boolean {
  return value === 'horizontal' || value === 'vertical';
}

function isValidRailNetwork(raw: unknown, size: number, heights: readonly number[]): boolean {
  if (!isRecord(raw) || raw.version !== 1) return false;
  if (!isNonNegativeInt(raw.graphVersion)) return false;
  if (!Array.isArray(raw.tiles)) return false;
  const clean = sanitizeRailState(raw, size, heights);
  if (!clean) return false;
  if (clean.tiles.length !== raw.tiles.length) return false;
  // Every stored tile must keep its block id and match the sanitized tile.
  for (let i = 0; i < raw.tiles.length; i++) {
    const stored = raw.tiles[i];
    const checked = clean.tiles[i];
    if (!isRecord(stored)) return false;
    if (!isNonNegativeInt(stored.blockId)) return false;
    if (stored.x !== checked.x || stored.y !== checked.y) return false;
    if (stored.height !== checked.height || stored.grade !== checked.grade) return false;
    if (stored.cost !== checked.cost) return false;
  }
  return true;
}

function isValidRailStations(raw: unknown, size: number): boolean {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.stations)) return false;
  const clean = sanitizeRailStationsState(raw, size);
  return clean !== null && clean.stations.length === raw.stations.length;
}

function isValidRailDepots(raw: unknown, size: number): boolean {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.depots)) return false;
  const clean = sanitizeRailDepotsState(raw, size);
  return clean !== null && clean.depots.length === raw.depots.length;
}

function isValidRailBridges(raw: unknown, size: number): boolean {
  if (!isRecord(raw) || raw.version !== 1 || !isPositiveInt(raw.nextId)) return false;
  if (!Array.isArray(raw.bridges)) return false;
  const ids = new Set<number>();
  for (const span of raw.bridges) {
    if (!isRecord(span)) return false;
    if (!isPositiveInt(span.id) || ids.has(span.id)) return false;
    ids.add(span.id);
    if (!isAxis(span.axis)) return false;
    if (!isTileInBounds(span.from, size) || !isTileInBounds(span.to, size)) return false;
    if (!isPositiveInt(span.length)) return false;
    if (typeof span.deckHeight !== 'number' || !Number.isFinite(span.deckHeight)) return false;
    if (!isNonNegativeInt(span.cost)) return false;
  }
  return true;
}

function isValidRailTunnels(raw: unknown, size: number): boolean {
  if (!isRecord(raw) || raw.version !== 1 || !isPositiveInt(raw.nextId)) return false;
  if (!Array.isArray(raw.tunnels)) return false;
  const ids = new Set<number>();
  for (const span of raw.tunnels) {
    if (!isRecord(span)) return false;
    if (!isPositiveInt(span.id) || ids.has(span.id)) return false;
    ids.add(span.id);
    if (!isAxis(span.axis)) return false;
    if (!isTileInBounds(span.from, size) || !isTileInBounds(span.to, size)) return false;
    if (!isPositiveInt(span.length)) return false;
    if (typeof span.portalHeight !== 'number' || !Number.isFinite(span.portalHeight)) return false;
    if (typeof span.hillHeight !== 'number' || !Number.isFinite(span.hillHeight)) return false;
    if (!isNonNegativeInt(span.cost)) return false;
  }
  return true;
}

function isCrossingTraffic(value: unknown): boolean {
  return value === 'road' || value === 'rail';
}

function isValidRailCrossings(raw: unknown, size: number): boolean {
  if (!isRecord(raw) || raw.version !== 1 || !isPositiveInt(raw.nextId)) return false;
  if (!Array.isArray(raw.crossings) || !isRecord(raw.locks)) return false;
  const ids = new Set<number>();
  for (const crossing of raw.crossings) {
    if (!isRecord(crossing)) return false;
    if (!isPositiveInt(crossing.id) || ids.has(crossing.id)) return false;
    ids.add(crossing.id);
    if (!isTileInBounds(crossing, size)) return false;
  }
  for (const [key, lock] of Object.entries(raw.locks)) {
    if (!isRecord(lock)) return false;
    const id = Number(key);
    if (!isPositiveInt(id) || !ids.has(id)) return false;
    if (lock.holder !== null && !isCrossingTraffic(lock.holder)) return false;
    if (lock.holderVehicle !== null && typeof lock.holderVehicle !== 'string') return false;
    if (lock.last !== null && !isCrossingTraffic(lock.last)) return false;
    if (!Array.isArray(lock.waiting)) return false;
    for (const waiter of lock.waiting) {
      if (!isRecord(waiter)) return false;
      if (!isCrossingTraffic(waiter.kind)) return false;
      if (typeof waiter.vehicleId !== 'string' || waiter.vehicleId.length === 0) return false;
      if (!isNonNegativeInt(waiter.tick)) return false;
    }
  }
  return true;
}

// Validation of the current v11 save shape: all v9 fields plus the optional rail fields.
export function validateV11GameState(data: unknown): GameState | null {
  const base = validateV9GameState(data);
  if (!base || !isRecord(data)) return null;
  const size = base.mapSize;
  if (data.rail !== undefined && !isValidRailNetwork(data.rail, size, base.heights)) return null;
  if (data.railStations !== undefined && !isValidRailStations(data.railStations, size)) return null;
  if (data.railDepots !== undefined && !isValidRailDepots(data.railDepots, size)) return null;
  if (data.railBridges !== undefined && !isValidRailBridges(data.railBridges, size)) return null;
  if (data.railTunnels !== undefined && !isValidRailTunnels(data.railTunnels, size)) return null;
  if (data.railCrossings !== undefined && !isValidRailCrossings(data.railCrossings, size)) {
    return null;
  }
  return base;
}
