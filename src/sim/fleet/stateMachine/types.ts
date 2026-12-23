// World, movement handler, stop service and per-vehicle machine contracts.

import type { Route, RouteGroup, RouteOrder } from '../../routes/types';
import type { Dir, DwellReason, TileCoord } from '../../types';
import type {
  RouteId,
  RouteOrderId,
  StopId,
  StopKind,
  TransportKind,
  VehicleId,
  VehicleState,
} from '../types';

// --- World and handler contracts ---

export interface StopInfo {
  readonly id: StopId;
  readonly kind?: StopKind;
  readonly tile: TileCoord;
  // Tile where a vehicle serves the stop: road entry, rail platform, dock or airport stand.
  readonly entryTile: TileCoord;
  // A disconnected stop cannot be served until it is active again. Missing or true means active.
  readonly active?: boolean;
}

export interface StateMachineWorld {
  readonly mapSize: number;
  // Road tiles (mapSize * mapSize, indexed y * mapSize + x) for the built-in truck handler.
  readonly roads?: readonly boolean[];
  // Stops vehicles can serve. A missing stop gives a waiting alert.
  readonly stops?: readonly StopInfo[];
  // Movement network version. A change makes driving vehicles check or replan their path and
  // makes waiting vehicles try to plan again.
  readonly version?: number;
  // Extra data for custom movement handlers (rail graph, air lanes, water graph and so on).
  readonly data?: unknown;
}

export interface PlanLegRequest {
  readonly vehicle: Readonly<VehicleState>;
  readonly order: Readonly<RouteOrder>;
  readonly stop: StopInfo;
  readonly route: Readonly<Route>;
  readonly world: StateMachineWorld;
}

export type PlanLegResult =
  | { ok: true; path: readonly TileCoord[] }
  | { ok: false; alert: string | null };

export interface DriveRequest {
  readonly vehicle: Readonly<VehicleState>;
  readonly order: Readonly<RouteOrder>;
  readonly stop: StopInfo;
  readonly route: Readonly<Route>;
  readonly world: StateMachineWorld;
  readonly ticksPerSecond: number;
}

export interface DriveResult {
  readonly progress: number;
  readonly pathIndex: number;
  readonly tile: TileCoord;
  readonly lastDir: Dir;
  readonly arrived: boolean;
  readonly alert?: string | null;
}

export interface PathUsableRequest {
  readonly vehicle: Readonly<VehicleState>;
  readonly order: Readonly<RouteOrder>;
  readonly stop: StopInfo;
  readonly route: Readonly<Route>;
  readonly world: StateMachineWorld;
}

// One movement strategy per transport kind. planLeg makes a path from the vehicle tile to the
// stop entry tile. drive advances one tick and returns the new position; it does not mutate the
// vehicle. isPathUsable runs after a world version change; when it is missing or returns false
// the machine replans from the tile the vehicle is on.
export interface MovementHandler {
  readonly transport: TransportKind;
  planLeg(request: PlanLegRequest): PlanLegResult;
  drive(request: DriveRequest): DriveResult;
  isPathUsable?(request: PathUsableRequest): boolean;
}

// Optional stop service hooks for loading, unloading and dwell rules. Without a service the
// machine uses the order waitTicks (for wait orders) or the default station dwell.
export interface StopArrivalRequest {
  readonly vehicle: VehicleState;
  readonly order: Readonly<RouteOrder>;
  readonly stop: StopInfo;
  readonly route: Readonly<Route>;
  readonly world: StateMachineWorld;
}

export interface StopArrivalOutcome {
  readonly dwellTicks?: number;
  readonly dwellReason?: DwellReason;
  readonly alert?: string | null;
}

export interface StopDwellRequest {
  readonly vehicle: VehicleState;
  readonly order: Readonly<RouteOrder>;
  readonly stop: StopInfo;
  readonly route: Readonly<Route>;
  readonly world: StateMachineWorld;
}

export interface StopDwellOutcome {
  readonly dwellTicks?: number;
  readonly dwellReason?: DwellReason;
  readonly alert?: string | null;
  // True when the stop work is done and the vehicle may leave now.
  readonly leave?: boolean;
}

export interface StopService {
  arrive?(request: StopArrivalRequest): StopArrivalOutcome | void;
  dwell?(request: StopDwellRequest): StopDwellOutcome | void;
}

export interface StateMachineOptions {
  // Movement handler per transport kind. A vehicle whose transport has no handler stops with an
  // alert instead of throwing.
  readonly handlers: Partial<Record<TransportKind, MovementHandler>>;
  readonly ticksPerSecond?: number;
  readonly stopService?: StopService;
}

// The part of the fleet state the state machine reads.
export interface FleetLike {
  readonly routes: readonly Route[];
  readonly groups?: readonly RouteGroup[];
}

// --- Per-vehicle machine record ---

export interface VehicleMachineState {
  readonly vehicleId: VehicleId;
  // Route the vehicle was following on the last tick, or null.
  routeId: RouteId | null;
  // Order ID the vehicle is serving or heading to, or null when it has no valid order.
  currentOrderId: RouteOrderId | null;
  // Order the current leg was planned for, or null when no leg is planned.
  plannedOrderId: RouteOrderId | null;
  plannedOrderTile: TileCoord | null;
  plannedStopId: StopId | null;
  plannedOrderTarget: string | null;
  plannedOrderStatus: string | null;
  plannedStopActive: boolean | null;
  // Stop entry tile the planned path ends at.
  plannedTarget: TileCoord | null;
  // World version when the leg was planned or last checked.
  plannedVersion: number;
  // Effective order IDs from the end of the last tick, used to resume from the old position when
  // the current order is removed from the plan.
  lastOrderIds: RouteOrderId[];
  // Number of planLeg calls made for this vehicle.
  planCount: number;
}

export type MachineStore = Map<VehicleId, VehicleMachineState>;

export function createMachineStore(): MachineStore {
  return new Map();
}

export function createMachine(vehicleId: VehicleId): VehicleMachineState {
  return {
    vehicleId,
    routeId: null,
    currentOrderId: null,
    plannedOrderId: null,
    plannedOrderTile: null,
    plannedStopId: null,
    plannedOrderTarget: null,
    plannedOrderStatus: null,
    plannedStopActive: null,
    plannedTarget: null,
    plannedVersion: -1,
    lastOrderIds: [],
    planCount: 0,
  };
}

export function getOrCreateMachine(machines: MachineStore, vehicleId: VehicleId): VehicleMachineState {
  let machine = machines.get(vehicleId);
  if (!machine) {
    machine = createMachine(vehicleId);
    machines.set(vehicleId, machine);
  }
  return machine;
}

export const ALL_ORDERS_INVALID_ALERT = 'All orders are invalid. Remove them or add a new stop.';
