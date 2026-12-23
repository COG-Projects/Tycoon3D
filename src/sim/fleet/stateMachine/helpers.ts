// State setters, validation guards and small shared helpers for the fleet state machine.

import { BREAKDOWN_ALERT } from '../service';
import type { Route, RouteOrder } from '../../routes/types';
import type { Dir, TileCoord } from '../../types';
import type { RouteId, StopId, VehicleState } from '../types';
import type {
  DriveResult,
  FleetLike,
  StateMachineWorld,
  StopInfo,
  VehicleMachineState,
} from './types';

// --- State setters and small helpers ---

// A breakdown alert stays on the vehicle until depot service or an explicit recovery action
// clears it. The state machine never clears or replaces it while the vehicle waits, drives,
// arrives or replans.
export function updateAlert(vehicle: VehicleState, alert: string | null): void {
  if (vehicle.alert === BREAKDOWN_ALERT) return;
  vehicle.alert = alert;
}

export function setWaiting(vehicle: VehicleState, alert: string): void {
  clearMovement(vehicle);
  clearDwell(vehicle);
  vehicle.status = 'waitingForRoute';
  updateAlert(vehicle, alert);
}

export function setIdle(vehicle: VehicleState, currentOrder: number, alert: string | null): void {
  clearMovement(vehicle);
  clearDwell(vehicle);
  vehicle.status = 'idle';
  vehicle.currentOrder = currentOrder;
  updateAlert(vehicle, alert);
}

export function clearMovement(vehicle: VehicleState): void {
  vehicle.path = [];
  vehicle.pathIndex = 0;
  vehicle.progress = 0;
}

export function clearDwell(vehicle: VehicleState): void {
  vehicle.dwellTicks = 0;
  vehicle.dwellReason = null;
}

export function clearPlannedLeg(machine: VehicleMachineState): void {
  machine.plannedOrderId = null;
  machine.plannedOrderTile = null;
  machine.plannedStopId = null;
  machine.plannedOrderTarget = null;
  machine.plannedOrderStatus = null;
  machine.plannedStopActive = null;
  machine.plannedTarget = null;
}

export function resetMachinePlan(machine: VehicleMachineState): void {
  clearPlannedLeg(machine);
  machine.plannedVersion = -1;
}

export function findRoute(fleet: FleetLike, routeId: RouteId | null): Route | null {
  if (routeId === null || routeId === undefined) return null;
  return fleet.routes.find((route) => route.id === routeId) ?? null;
}

// A depot order targets a depot instead of a stop. stopId holds the depot id and tile holds
// the depot tile. Depot orders never run stop service or load rules.
export function isDepotOrder(order: RouteOrder): boolean {
  return order.target === 'depot';
}

export function orderTarget(order: RouteOrder): 'stop' | 'depot' {
  return isDepotOrder(order) ? 'depot' : 'stop';
}

export function findStop(world: StateMachineWorld, stopId: StopId): StopInfo | null {
  const stops = world.stops;
  if (!Array.isArray(stops)) return null;
  return stops.find((stop) => stop.id === stopId) ?? null;
}

export function vehicleHasCargo(vehicle: VehicleState): boolean {
  if (!Array.isArray(vehicle.units)) return false;
  return vehicle.units.some(
    (unit) => unit.cargo !== null && typeof unit.cargo.amount === 'number' && unit.cargo.amount > 0,
  );
}

export function isValidDriveResult(result: unknown): result is DriveResult {
  if (!isRecord(result)) return false;
  if (typeof result.progress !== 'number' || !Number.isFinite(result.progress) || result.progress < 0) {
    return false;
  }
  if (typeof result.pathIndex !== 'number' || !Number.isInteger(result.pathIndex) || result.pathIndex < 0) {
    return false;
  }
  if (!isTile(result.tile)) return false;
  if (!isRecord(result.lastDir) || !isInt(result.lastDir.dx) || !isInt(result.lastDir.dy)) {
    return false;
  }
  if (typeof result.arrived !== 'boolean') return false;
  return true;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

export function copyDir(dir: Dir): Dir {
  return { dx: dir.dx, dy: dir.dy };
}

export function sameTile(a: TileCoord | null | undefined, b: TileCoord | null | undefined): boolean {
  return !!a && !!b && a.x === b.x && a.y === b.y;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

export function isTile(v: unknown): v is TileCoord {
  return isRecord(v) && isInt(v.x) && isInt(v.y);
}
