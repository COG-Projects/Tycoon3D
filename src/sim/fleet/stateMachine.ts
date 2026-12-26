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
// every public export as a re-export so existing imports keep working.

import type { Route, RouteOrder } from '../routes/types';
import type { VehicleState } from './types';
import { tickFleet } from './stateMachine/core';
import type {
  MachineStore,
  StateMachineOptions,
  StateMachineWorld,
} from './stateMachine/types';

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
export {
  DEFAULT_MOVEMENT_HANDLERS,
  beginTruckRoadTick,
  createTruckMovementHandler,
} from './stateMachine/truckHandler';
export type {
  TruckMovementHandler,
  TruckRoadRuntime,
} from './stateMachine/truckHandler';

// FLT-054: tick one vehicle against a temporary order plan (for example a service depot trip)
// without changing its saved route plan. The temporary route reuses the vehicle's route ID, so
// the machine reconciles it as the same route, and it uses no groups, so shared orders do not
// replace the temporary orders. Returns false for a vehicle without a route.
export function tickVehicleOnTemporaryOrders(
  vehicle: VehicleState,
  orders: readonly RouteOrder[],
  machines: MachineStore,
  world: StateMachineWorld,
  options: StateMachineOptions,
): boolean {
  if (!vehicle || vehicle.routeId === null) return false;
  const route: Route = {
    id: vehicle.routeId,
    name: 'Temporary orders',
    transport: vehicle.transport,
    orders: [...orders],
    groupId: null,
  };
  tickFleet([vehicle], { routes: [route], groups: [] }, machines, world, options);
  return true;
}
