import type { VehicleState } from '../../sim/fleet/types';
import { FLEET_VEHICLE_REGISTRY } from '../../sim/fleet/actions';
import { getFleetViews, type SavedFleetView } from '../../sim/fleet/state';
import type { GameState } from '../../sim/types';
import type { VehicleRegistry } from '../../sim/unlocks/registry';

// FLT-022 saved fleet views: pure filter helpers for views stored in GameState.fleetViews.
// A view filters by transport, vehicle class, status, alert, route, group and profit. Plain
// TypeScript, no Three.js. The fleet list panel can call applySavedFleetView to get the
// matching vehicles without changing the game state.

export interface SavedFleetViewMatchOptions {
  // Vehicle type registry used to resolve the vehicle class of a vehicle lead type.
  // Default: FLEET_VEHICLE_REGISTRY.
  registry?: VehicleRegistry;
}

const PROFIT_EPSILON = 1e-9;

function vehicleClassOf(vehicle: VehicleState, registry: VehicleRegistry): string {
  const type =
    registry.byId.get(vehicle.typeId) ?? FLEET_VEHICLE_REGISTRY.byId.get(vehicle.typeId) ?? null;
  return type ? type.vehicleClass : '';
}

function hasAlert(vehicle: VehicleState): boolean {
  return typeof vehicle.alert === 'string' && vehicle.alert.trim() !== '';
}

function vehicleProfit(vehicle: VehicleState): number {
  const income = Number.isFinite(vehicle.incomeTotal) ? vehicle.incomeTotal : 0;
  const running = Number.isFinite(vehicle.runningCostTotal) ? vehicle.runningCostTotal : 0;
  return income - running;
}

// True when one vehicle matches every filter of a saved view.
export function matchesSavedFleetView(
  vehicle: VehicleState,
  view: SavedFleetView,
  options: SavedFleetViewMatchOptions = {},
): boolean {
  if (!vehicle || !view) return false;
  if (view.transport !== 'all' && vehicle.transport !== view.transport) return false;
  if (view.status !== 'all' && vehicle.status !== view.status) return false;
  const alerted = hasAlert(vehicle);
  if (view.alert === 'alert' && !alerted) return false;
  if (view.alert === 'clear' && alerted) return false;
  if (view.routeId !== 'all' && vehicle.routeId !== view.routeId) return false;
  if (view.groupId !== 'all' && vehicle.groupId !== view.groupId) return false;
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  if (view.vehicleClass !== 'all' && vehicleClassOf(vehicle, registry) !== view.vehicleClass) {
    return false;
  }
  if (view.profit !== 'all') {
    const profit = vehicleProfit(vehicle);
    if (view.profit === 'profit' && profit <= PROFIT_EPSILON) return false;
    if (view.profit === 'loss' && profit >= -PROFIT_EPSILON) return false;
  }
  return true;
}

// Filter a vehicle list with one saved view, keeping the original order.
export function filterVehiclesBySavedFleetView(
  vehicles: readonly VehicleState[],
  view: SavedFleetView,
  options: SavedFleetViewMatchOptions = {},
): VehicleState[] {
  if (!Array.isArray(vehicles)) return [];
  return vehicles.filter((vehicle) => matchesSavedFleetView(vehicle, view, options));
}

// Saved views of a game state, in saved order.
export function listSavedFleetViews(state: GameState): SavedFleetView[] {
  return getFleetViews(state);
}

// Find and apply a saved view by name (case-insensitive). Returns null when no view has that
// name or the state has no valid vehicle list.
export function applySavedFleetView(
  state: GameState,
  name: string,
  options: SavedFleetViewMatchOptions = {},
): { view: SavedFleetView; vehicles: VehicleState[] } | null {
  if (!state || !Array.isArray(state.vehicles)) return null;
  const key = name.trim().toLowerCase();
  const view = getFleetViews(state).find((entry) => entry.name.toLowerCase() === key) ?? null;
  if (!view) return null;
  return { view, vehicles: filterVehiclesBySavedFleetView(state.vehicles, view, options) };
}

// Copy of a saved view. Callers get a fresh object so stored views never change.
export function cloneSavedFleetView(view: SavedFleetView): SavedFleetView {
  return { ...view };
}

// Find one saved view of a game state by name (case-insensitive). Returns null when missing.
export function findSavedFleetView(state: GameState, name: string): SavedFleetView | null {
  if (!state || typeof name !== 'string') return null;
  const key = name.trim().toLowerCase();
  if (key === '') return null;
  return getFleetViews(state).find((entry) => entry.name.toLowerCase() === key) ?? null;
}

// Short text summary of a saved view for buttons, tooltips and tests.
export function describeSavedFleetView(view: SavedFleetView): string {
  const parts: string[] = [];
  if (view.transport !== 'all') parts.push(view.transport);
  if (view.vehicleClass !== 'all') parts.push(view.vehicleClass);
  if (view.status !== 'all') parts.push(view.status);
  if (view.alert === 'alert') parts.push('with alert');
  else if (view.alert === 'clear') parts.push('no alert');
  if (view.routeId !== 'all') parts.push(`route ${view.routeId}`);
  if (view.groupId !== 'all') parts.push(`group ${view.groupId}`);
  if (view.profit === 'profit') parts.push('in profit');
  else if (view.profit === 'loss') parts.push('at a loss');
  return parts.length === 0 ? 'All vehicles' : parts.join(' · ');
}
