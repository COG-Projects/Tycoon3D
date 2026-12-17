import type { UnlockState } from '../fleet/types';
import type { GameState } from '../types';
import { createUnlockState } from '../unlocks/registry';
import { cloneUnlockState, mergeMilestones } from '../unlocks/state';

// Save and load helpers for vehicle unlock state. Plain JSON data, no Three.js.
// GameState.unlocks is the game save field; these helpers validate it, move it in and out of a
// GameState without changing the input, and keep an optional standalone copy in browser storage.

export const VEHICLE_UNLOCKS_KEY = 'tycoon3d.vehicleUnlocks.v1';

export interface UnlockStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type UnlockSaveResult = { ok: true } | { ok: false; error: string };
export type UnlockLoadResult = { ok: true; state: UnlockState } | { ok: false; error: string };

// Check unknown data as an UnlockState. Returns a normalized deep copy, or null when invalid.
// Lists must hold non-empty strings and milestones must hold non-negative finite numbers.
export function validateVehicleUnlocks(data: unknown): UnlockState | null {
  if (!isRecord(data)) return null;

  const unlockedTypeIds = validateIdList(data.unlockedTypeIds);
  if (unlockedTypeIds === null) return null;
  const completedContracts = validateIdList(data.completedContracts);
  if (completedContracts === null) return null;

  const rawMilestones = data.milestones;
  if (!isRecord(rawMilestones)) return null;
  const milestones: Record<string, number> = {};
  for (const key of Object.keys(rawMilestones)) {
    if (key.trim().length === 0) return null;
    const value = rawMilestones[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    milestones[key] = value;
  }

  return { unlockedTypeIds, milestones, completedContracts };
}

function validateIdList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) return null;
    if (!ids.includes(item)) ids.push(item);
  }
  return ids;
}

export function isValidVehicleUnlocks(data: unknown): boolean {
  return validateVehicleUnlocks(data) !== null;
}

// Serialize unlock state to compact JSON in GameState.unlocks shape.
export function serializeVehicleUnlocks(state: UnlockState): string {
  const valid = validateVehicleUnlocks(state);
  if (valid === null) throw new Error('Cannot serialize an invalid unlock state.');
  return JSON.stringify(valid);
}

// Parse serialized unlock state. Returns null for bad JSON or bad shape.
export function parseVehicleUnlocks(serialized: string): UnlockState | null {
  if (typeof serialized !== 'string') return null;
  let raw: unknown;
  try {
    raw = JSON.parse(serialized);
  } catch {
    return null;
  }
  return validateVehicleUnlocks(raw);
}

// Read the unlock state from a game state as an independent copy. Invalid data gives a fresh
// empty unlock state so the caller still has a usable state after validation.
export function readVehicleUnlocks(game: GameState): UnlockState {
  const valid = isRecord(game) ? validateVehicleUnlocks(game.unlocks) : null;
  return valid ?? createUnlockState();
}

// Return a copy of the game state with the given unlock state. The input is never changed.
// Throws when the unlock state is invalid.
export function applyVehicleUnlocks(game: GameState, state: UnlockState): GameState {
  const valid = validateVehicleUnlocks(state);
  if (valid === null) throw new Error('Cannot apply an invalid unlock state.');
  return { ...game, unlocks: valid };
}

// Sync company unlock counters from the game into its unlock state. Milestones keep the larger
// value, and grants and completed contracts stay as they are.
export function syncUnlocksWithCompany(game: GameState): UnlockState {
  const base = readVehicleUnlocks(game);
  const stats = isRecord(game) && isRecord(game.company) && isRecord(game.company.stats)
    ? (game.company.stats as Record<string, number>)
    : {};
  return mergeMilestones(base, stats);
}

function resolveStorage(storage?: UnlockStorage | null): UnlockStorage | null {
  if (storage !== undefined) return storage;
  try {
    const candidate = (globalThis as { localStorage?: unknown }).localStorage;
    return isStorage(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

// Save a standalone unlock state copy to browser storage. It never throws.
export function saveVehicleUnlocks(state: UnlockState, storage?: UnlockStorage | null): UnlockSaveResult {
  try {
    const serialized = serializeVehicleUnlocks(state);
    const target = resolveStorage(storage);
    if (!target) return { ok: false, error: 'Unlock storage is not available.' };
    target.setItem(VEHICLE_UNLOCKS_KEY, serialized);
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not save vehicle unlocks.' };
  }
}

// Load the standalone unlock state copy from browser storage. It never throws.
export function loadVehicleUnlocks(storage?: UnlockStorage | null): UnlockLoadResult {
  try {
    const target = resolveStorage(storage);
    if (!target) return { ok: false, error: 'Unlock storage is not available.' };
    const raw = target.getItem(VEHICLE_UNLOCKS_KEY);
    if (raw === null) return { ok: false, error: 'No saved vehicle unlocks found.' };
    const state = parseVehicleUnlocks(raw);
    if (state === null) return { ok: false, error: 'Saved vehicle unlocks are not valid.' };
    return { ok: true, state };
  } catch {
    return { ok: false, error: 'Could not read vehicle unlock storage.' };
  }
}

// Remove the standalone unlock state copy from browser storage.
export function clearVehicleUnlocks(storage?: UnlockStorage | null): boolean {
  try {
    const target = resolveStorage(storage);
    if (!target) return false;
    target.removeItem(VEHICLE_UNLOCKS_KEY);
    return true;
  } catch {
    return false;
  }
}

// Defensive copy helper for callers that keep both the game and a standalone state.
export function copyVehicleUnlocks(state: UnlockState): UnlockState {
  return cloneUnlockState(state);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isStorage(v: unknown): v is UnlockStorage {
  if (typeof v !== 'object' || v === null) return false;
  const candidate = v as Partial<UnlockStorage>;
  return (
    typeof candidate.getItem === 'function' &&
    typeof candidate.setItem === 'function' &&
    typeof candidate.removeItem === 'function'
  );
}
