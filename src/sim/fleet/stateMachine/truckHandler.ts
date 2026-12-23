// Built-in truck movement handler and the default movement handler map.

import { SETTINGS } from '../../../data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../../data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../../data/vehicles/stage2';
import { findPath } from '../../pathfinding';
import {
  createBoatMovementHandler,
  createPlaneMovementHandler,
  createTrainMovementHandler,
} from '../liveMovement';
import type { TransportKind, VehicleState } from '../types';
import { copyTile, isTile, sameTile } from './helpers';
import type {
  DriveRequest,
  DriveResult,
  MovementHandler,
  PathUsableRequest,
  PlanLegRequest,
  PlanLegResult,
} from './types';

// --- Built-in truck movement handler ---

const TRUCK_TYPE_SPEEDS: ReadonlyMap<string, number> = new Map<string, number>(
  [...STAGE1_VEHICLE_TYPES, ...STAGE2_VEHICLE_TYPES].map((type) => [type.id, type.speedTilesPerSec] as const),
);

export function truckSpeed(vehicle: VehicleState): number {
  const speed = TRUCK_TYPE_SPEEDS.get(vehicle.typeId);
  if (typeof speed === 'number' && Number.isFinite(speed) && speed > 0) return speed;
  // Unknown truck type falls back to one tile per second.
  return 1;
}

// Truck movement on the road network: finds a path over world.roads and moves along it at the
// truck type speed. After a world version change the current path stays usable while every tile
// ahead is still a road and the path still ends at the stop entry tile.
export function createTruckMovementHandler(): MovementHandler {
  return {
    transport: 'truck',

    planLeg(request: PlanLegRequest): PlanLegResult {
      const { vehicle, stop, world } = request;
      const roads = world.roads;
      const mapSize = world.mapSize;
      if (!Array.isArray(roads) || roads.length !== mapSize * mapSize) {
        return { ok: false, alert: 'Road network is not available.' };
      }
      if (!isTile(stop.entryTile)) {
        return { ok: false, alert: `Stop ${stop.id} has no entry tile.` };
      }
      if (!isTile(vehicle.tile)) {
        return { ok: false, alert: 'Vehicle has no tile.' };
      }
      const path = findPath(roads as boolean[], mapSize, vehicle.tile, stop.entryTile);
      if (!path) {
        return {
          ok: false,
          alert: `No route to stop ${stop.id} at (${stop.entryTile.x},${stop.entryTile.y}). Waiting for a road connection.`,
        };
      }
      return { ok: true, path: path.map(copyTile) };
    },

    drive(request: DriveRequest): DriveResult {
      const { vehicle, ticksPerSecond } = request;
      const path = vehicle.path;
      const speed = truckSpeed(vehicle);
      const step = speed / (ticksPerSecond > 0 ? ticksPerSecond : SETTINGS.ticksPerSecond);
      let progress = (vehicle.progress ?? 0) + step;
      let pathIndex = vehicle.pathIndex;
      const n = path.length;
      let guard = 0;

      while (progress >= 1 && guard < 256) {
        guard++;
        progress -= 1;
        if (pathIndex >= n - 2) {
          const from = path[n - 2];
          const arrivedAt = path[n - 1];
          return {
            progress: 0,
            pathIndex: n - 1,
            tile: copyTile(arrivedAt),
            lastDir: { dx: arrivedAt.x - from.x, dy: arrivedAt.y - from.y },
            arrived: true,
          };
        }
        pathIndex++;
      }
      if (progress >= 1) progress = 0.999999;

      const from = path[pathIndex];
      const to = path[pathIndex + 1];
      return {
        progress,
        pathIndex,
        tile: copyTile(from),
        lastDir: { dx: to.x - from.x, dy: to.y - from.y },
        arrived: false,
      };
    },

    isPathUsable(request: PathUsableRequest): boolean {
      const { vehicle, stop, world } = request;
      const roads = world.roads;
      const mapSize = world.mapSize;
      if (!Array.isArray(roads) || roads.length !== mapSize * mapSize) return false;
      if (!isTile(stop.entryTile)) return false;
      const path = vehicle.path;
      if (!Array.isArray(path) || path.length < 2) return false;
      if (vehicle.pathIndex < 0 || vehicle.pathIndex >= path.length - 1) return false;
      const last = path[path.length - 1];
      if (!sameTile(last, stop.entryTile)) return false;
      for (let i = vehicle.pathIndex; i < path.length; i++) {
        const tile = path[i];
        if (!isTile(tile) || tile.x < 0 || tile.y < 0 || tile.x >= mapSize || tile.y >= mapSize) {
          return false;
        }
        if (!roads[tile.y * mapSize + tile.x]) return false;
      }
      return true;
    },
  };
}

// Handlers available by default for all four transport kinds. Train, boat and plane handlers
// need live world data (GameState) through StateMachineWorld.data.
export const DEFAULT_MOVEMENT_HANDLERS: Partial<Record<TransportKind, MovementHandler>> = {
  truck: createTruckMovementHandler(),
  train: createTrainMovementHandler(),
  boat: createBoatMovementHandler(),
  plane: createPlaneMovementHandler(),
};
