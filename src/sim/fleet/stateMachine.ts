// FLT-003 fleet state machine. Routes hold shared order plans (src/sim/routes/plans.ts); each
// vehicle runs its own state machine with its own progress: current order, path, dwell,
// counters and alert. Every tick the machine reconciles the vehicle's current order by order ID
// against the live plan (so route edits remap indexes without touching other vehicles), detects
// moved stops or changed movement networks (path replan) and calls the movement handler of the
// vehicle's transport kind. Shared plans are never changed here. Ghost timers belong to the plan
// (advanceGhostTimers in plans.ts), not to one vehicle.
//
// The implementation is split into cohesive modules under ./stateMachine/:
// contracts and machine store (types), small state helpers (helpers), order reconciliation
// (orders), leg planning, arrival and dwell (legs), driving and rail crossings (driving), the
// public tick functions (core) and the built-in truck handler (truckHandler). This file keeps
// every public export as a re-export so existing imports keep working, and supplies the live
// RD-037 truck handler that plans with the RD-036 road-rule helper when live road rules are
// present in StateMachineWorld.data.

import { ALL_TRUCK_TYPES } from '../../data/vehicles/stage3';
import type { VehicleType } from '../../data/vehicles/types';
import type { CongestionModel } from '../roads/congestion';
import type { FlowTracker } from '../roads/flow';
import type { RoadDirection, RoadEdge, RoadGraph } from '../roads/graph';
import type { OneWayState, ReadonlyOneWayState } from '../roads/oneway';
import type { TruckRoadPlanner } from '../roads/pathCache';
import { summarizeTruckSurfacePath } from '../roads/surfaces';
import { copyTile, isTile, sameTile } from './stateMachine/helpers';
import {
  DEFAULT_MOVEMENT_HANDLERS as LEGACY_DEFAULT_MOVEMENT_HANDLERS,
  createTruckMovementHandler as createLegacyTruckMovementHandler,
} from './stateMachine/truckHandler';
import type {
  DriveRequest,
  DriveResult,
  MovementHandler,
  PathUsableRequest,
  PlanLegRequest,
  PlanLegResult,
  StateMachineWorld,
} from './stateMachine/types';
import type { TransportKind } from './types';

export type {
  DriveRequest,
  DriveResult,
  FleetLike,
  MachineStore,
  MovementHandler,
  PathUsableRequest,
  PlanLegRequest,
  PlanLegResult,
  StateMachineOptions,
  StateMachineWorld,
  StopArrivalOutcome,
  StopArrivalRequest,
  StopDwellOutcome,
  StopDwellRequest,
  StopInfo,
  StopService,
  VehicleMachineState,
} from './stateMachine/types';
export { ALL_ORDERS_INVALID_ALERT, createMachineStore } from './stateMachine/types';
export { replanVehicle, setVehicleOrderIndex, tickFleet, tickVehicle } from './stateMachine/core';

// Runtime road-rule context supplied by liveTick for RD-037. Missing context keeps the legacy
// flat-road truck handler behavior for direct unit tests and custom worlds.
export interface LiveTruckRoadRules {
  readonly graph: RoadGraph;
  readonly planner: TruckRoadPlanner;
  readonly oneWay: OneWayState | ReadonlyOneWayState | null;
  readonly congestion: CongestionModel | null;
  readonly flow?: FlowTracker;
}

const TRUCK_VEHICLE_TYPES: ReadonlyMap<string, VehicleType> = new Map(
  ALL_TRUCK_TYPES.map((type) => [type.id, type] as const),
);

function truckTypeFor(vehicle: { readonly typeId?: unknown }): VehicleType | undefined {
  return typeof vehicle.typeId === 'string' ? TRUCK_VEHICLE_TYPES.get(vehicle.typeId) : undefined;
}

function liveRoadRules(world: StateMachineWorld): LiveTruckRoadRules | null {
  const data = world.data as { roadRules?: LiveTruckRoadRules } | null | undefined;
  const rules = data?.roadRules;
  if (!rules || typeof rules !== 'object' || !rules.graph || !rules.planner) return null;
  return rules;
}

// Built-in truck movement handler with the live road rules (RD-037). Planning uses the
// versioned road path cache, truck hill power, surface cost, one-way marks and congestion view.
// Path usability keeps the current leg across unrelated edits and rejects paths that break a
// road, hill, surface or one-way rule. Driving delegates to the FLT-003 truck step so speed
// behavior stays unchanged.
export function createTruckMovementHandler(): MovementHandler {
  const legacy = createLegacyTruckMovementHandler();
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
      const rules = liveRoadRules(world);
      if (!rules) return legacy.planLeg(request);
      const noRoute: PlanLegResult = {
        ok: false,
        alert: `No route to stop ${stop.id} at (${stop.entryTile.x},${stop.entryTile.y}). Waiting for a road connection.`,
      };
      if (!rules.graph || rules.graph.mapSize !== mapSize) return noRoute;
      try {
        const plan = rules.planner.plan({
          routeId: `live-truck:${vehicle.id}`,
          graph: rules.graph,
          from: vehicle.tile,
          to: stop.entryTile,
          vehicleType: truckTypeFor(vehicle),
          oneWay: rules.oneWay ?? null,
          congestion: rules.congestion ?? null,
        });
        if (!plan.path || plan.path.path.length === 0) return noRoute;
        return { ok: true, path: plan.path.path.map(copyTile) };
      } catch {
        return noRoute;
      }
    },

    drive(request: DriveRequest): DriveResult {
      return legacy.drive(request);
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
      const rules = liveRoadRules(world);
      if (!rules) return legacy.isPathUsable ? legacy.isPathUsable(request) : true;
      const graph = rules.graph;
      if (!graph || graph.mapSize !== mapSize) return false;
      const remaining = path.slice(vehicle.pathIndex);
      const edges: RoadEdge[] = [];
      const directions: RoadDirection[] = [];
      for (let i = 1; i < remaining.length; i++) {
        const previous = remaining[i - 1]!;
        const current = remaining[i]!;
        if (!isTile(previous) || !isTile(current)) return false;
        const edge = graph.edgeBetween(
          previous.y * mapSize + previous.x,
          current.y * mapSize + current.x,
        );
        if (!edge) return false;
        edges.push(edge);
        directions.push(edge.direction);
      }
      try {
        const summary = summarizeTruckSurfacePath(
          graph,
          remaining,
          edges,
          directions,
          {
            vehicleType: truckTypeFor(vehicle),
            oneWay: rules.oneWay ?? null,
            congestion: rules.congestion ?? null,
          },
          0,
        );
        return summary !== null;
      } catch {
        return false;
      }
    },
  };
}

// Handlers available by default for all four transport kinds. Train, boat and plane handlers
// need live world data (GameState) through StateMachineWorld.data.
export const DEFAULT_MOVEMENT_HANDLERS: Partial<Record<TransportKind, MovementHandler>> = {
  ...LEGACY_DEFAULT_MOVEMENT_HANDLERS,
  truck: createTruckMovementHandler(),
};
