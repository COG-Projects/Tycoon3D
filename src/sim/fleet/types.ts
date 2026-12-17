import type { Orientation } from '../../data/orientation';
import type { Route, RouteGroup } from '../routes/types';
import type { CargoLoad, Dir, DwellReason, TileCoord } from '../types';

// Stable IDs. The simulation allocates every new ID from GameState.nextId.
// IDs are never reused, so routes, orders, stops and vehicles keep their identity in the save.
export type VehicleId = number;
export type UnitId = number;
export type RouteId = number;
export type RouteOrderId = number;
export type GroupId = number;
export type StopId = number;
export type DepotId = number;
export type CargoLotId = number;

// The four transport types in scope. Each type has its own vehicle classes and infrastructure.
export const TRANSPORT_KINDS = ['truck', 'train', 'plane', 'boat'] as const;
export type TransportKind = (typeof TRANSPORT_KINDS)[number];

// Cargo classes from docs/GAME_DESIGN.md section 5. Vehicle classes carry a subset of them.
export const CARGO_CLASSES = ['general', 'bulk', 'liquid', 'chilled', 'heavy', 'mail'] as const;
export type CargoClass = (typeof CARGO_CLASSES)[number];

export const STOP_KINDS = ['truck_stop', 'rail_station', 'dock', 'airport'] as const;
export type StopKind = (typeof STOP_KINDS)[number];

export const DEPOT_KINDS = ['road_depot', 'rail_depot', 'boatyard', 'hangar'] as const;
export type DepotKind = (typeof DEPOT_KINDS)[number];

// 'queued' = waiting for a bay or rail block. 'servicing' = in a depot. 'paused' = parked by the player.
export const VEHICLE_STATUSES = [
  'idle',
  'driving',
  'dwelling',
  'waitingForRoute',
  'queued',
  'servicing',
  'sold',
  'paused',
] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

export function isTransportKind(v: unknown): v is TransportKind {
  return typeof v === 'string' && (TRANSPORT_KINDS as readonly string[]).includes(v);
}

export function isCargoClass(v: unknown): v is CargoClass {
  return typeof v === 'string' && (CARGO_CLASSES as readonly string[]).includes(v);
}

export function isStopKind(v: unknown): v is StopKind {
  return typeof v === 'string' && (STOP_KINDS as readonly string[]).includes(v);
}

export function isDepotKind(v: unknown): v is DepotKind {
  return typeof v === 'string' && (DEPOT_KINDS as readonly string[]).includes(v);
}

export function isVehicleStatus(v: unknown): v is VehicleStatus {
  return typeof v === 'string' && (VEHICLE_STATUSES as readonly string[]).includes(v);
}

// One physical unit of a vehicle. Trucks, planes and boats have one unit.
// Trains have one unit for the locomotive and one unit per wagon. The locomotive is units[0].
export interface VehicleUnit {
  id: UnitId;
  // Vehicle type ID from the vehicle registry: truck type, locomotive, wagon, aircraft or ship.
  typeId: string;
  // Condition 0..1. Depot service restores it. Low condition lowers reliability.
  condition: number;
  // Tiles traveled since purchase. Feeds resale value and wear.
  mileage: number;
  // Ticks since purchase.
  ageTicks: number;
  // Cargo held by this unit. Each unit holds one cargo type at a time.
  cargo: CargoLoad | null;
}

// One vehicle in the fleet. The single-truck v7 save migrates to one truck vehicle with one unit.
// Mode-specific rules (speed, hill, range, draft) come from the vehicle registry, not from this state.
export interface VehicleState {
  id: VehicleId;
  name: string;
  transport: TransportKind;
  // Lead type ID: truck type, locomotive type, aircraft type or ship type.
  typeId: string;
  // One unit for trucks, planes and boats. Locomotive plus wagons for trains.
  units: VehicleUnit[];
  // Route the vehicle serves, or null when it has no route.
  routeId: RouteId | null;
  // Route group the vehicle belongs to, or null.
  groupId: GroupId | null;
  // Tile the vehicle is on, or the tile it is leaving while moving.
  tile: TileCoord;
  lastDir: Dir;
  // Index into the route orders. -1 when the vehicle has no valid order.
  currentOrder: number;
  // Path to the next stop. Empty when the vehicle is not moving.
  path: TileCoord[];
  // Index of the tile the vehicle is moving away from.
  pathIndex: number;
  // Progress between path[pathIndex] and path[pathIndex + 1] (0..1).
  progress: number;
  status: VehicleStatus;
  // Ticks left at a stop after service, or 0 while waiting for a full load.
  dwellTicks: number;
  dwellReason: DwellReason;
  // Shown in the HUD when the vehicle needs help, for example a broken path or a range limit.
  alert: string | null;
  // Tiles driven and ticks spent since cargo was picked up.
  tripDistance: number;
  tripTicks: number;
  // Economy numbers since the vehicle was bought.
  ticksActive: number;
  trips: number;
  incomeTotal: number;
  runningCostTotal: number;
}

// A stop for one transport kind: truck stop, rail station, dock or airport.
// A hub forms when stops of different kinds sit within 4 tiles of each other. Hub membership is
// derived from stop positions, so it is not stored here.
export interface Stop {
  id: StopId;
  kind: StopKind;
  name: string;
  // Anchor tile of the building or platform. Always one of the tiles.
  tile: TileCoord;
  orientation: Orientation;
  // Every tile covered by the stop, including the anchor tile.
  tiles: TileCoord[];
  // Number of vehicle bays at the stop.
  bays: number;
  // Industry the stop serves, or null when it serves a town or a hub.
  industryId: number | null;
}

// A depot for one transport kind: road depot, rail depot, boatyard or hangar.
export interface Depot {
  id: DepotId;
  kind: DepotKind;
  tile: TileCoord;
  orientation: Orientation;
  // Every tile covered by the depot, including the anchor tile.
  tiles: TileCoord[];
}

// Cargo waiting for pickup at a stop, industry, town or hub store.
export interface CargoLot {
  id: CargoLotId;
  cargoId: string;
  // Integer cargo units.
  amount: number;
  // Ticks since the cargo was made. Old lots lose value or spoil.
  ageTicks: number;
  // Industry or town ID that made the cargo, or null when unknown.
  sourceId: number | null;
  // Stop or hub store that holds the lot, or null when it is in transit.
  stopId: StopId | null;
  // Company that owns the lot in a hub store. null means it is public supply from an industry or town.
  ownerCompanyId: number | null;
}

// Vehicle unlocks and progress. Selectors read this state. They never change it directly.
export interface UnlockState {
  // Vehicle type IDs unlocked by year, milestone or contract.
  unlockedTypeIds: string[];
  // Current counter values for milestone unlocks, for example deliveries, routes, vehicles by
  // transport and units by cargo class.
  milestones: Record<string, number>;
  // Contract IDs whose vehicle unlocks are granted.
  completedContracts: string[];
}

// Fleet part of the game state. GameState owns nextId and allocates IDs for every list here.
export interface FleetState {
  vehicles: VehicleState[];
  routes: Route[];
  groups: RouteGroup[];
  stops: Stop[];
  depots: Depot[];
  cargoLots: CargoLot[];
  unlocks: UnlockState;
}
