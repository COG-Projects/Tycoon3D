import { SETTINGS } from '../../data/settings';
import { getTruckType, TRUCK_TYPES } from '../../data/truckTypes';
import type { Simulation } from '../../sim/simulation';
import type { SimEventLike } from '../eventHooks';

export function clampUnit(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

export function simSeconds(clock: number): number {
  const seconds = clock / SETTINGS.ticksPerSecond;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

export function vehicleList(sim: Simulation): Array<Record<string, unknown>> {
  const raw = (sim.state as unknown as { vehicles?: unknown })?.vehicles;
  if (!Array.isArray(raw)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const entry of raw) {
    if (entry && typeof entry === 'object') out.push(entry as Record<string, unknown>);
  }
  return out;
}

export function payloadRecord(event: SimEventLike): Record<string, unknown> {
  const payload = event.payload;
  return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {};
}

export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function text(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

export function capacityForType(typeId: unknown): number {
  if (typeof typeId !== 'string') return 0;
  try {
    const capacity = getTruckType(typeId).capacity;
    return Number.isFinite(capacity) ? Math.max(0, Math.floor(capacity)) : 0;
  } catch {
    return 0;
  }
}

// Normalized truck top speed (0..1) for engine sample playback rate.
export function truckSpeedFactor(typeId: unknown): number {
  if (typeof typeId !== 'string' || typeId.length === 0) return 1;
  try {
    const speed = getTruckType(typeId).speedTilesPerSec;
    const max = TRUCK_TYPES.reduce((top, type) => Math.max(top, type.speedTilesPerSec), 0);
    if (!Number.isFinite(speed) || speed <= 0) return 1;
    return max > 0 ? clampUnit(speed / max) : 1;
  } catch {
    return 1;
  }
}
