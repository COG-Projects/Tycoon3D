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
