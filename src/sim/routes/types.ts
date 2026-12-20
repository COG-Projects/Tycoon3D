import type { TileCoord, OrderStatus } from '../types';
import type { GroupId, RouteId, RouteOrderId, StopId, TransportKind, VehicleId } from '../fleet/types';

// Order load rules.
// 'load' = load what is there and leave. 'full' = wait until full.
// 'noLoad' = pass without loading. 'skip' = skip this order when the vehicle is empty or full of
// another cargo. 'wait' = stay for waitTicks. 'transfer' = unload into a hub store without payment.
// 'noUnload' = unload nothing and load nothing. 'skipAlways' = pass without service.
export const ORDER_LOAD_RULES = [
  'load',
  'full',
  'noLoad',
  'skip',
  'wait',
  'transfer',
  'noUnload',
  'skipAlways',
] as const;
export type OrderLoadRule = (typeof ORDER_LOAD_RULES)[number];

export function isOrderLoadRule(v: unknown): v is OrderLoadRule {
  return typeof v === 'string' && (ORDER_LOAD_RULES as readonly string[]).includes(v);
}

// Order target kinds.
// 'stop' (the default when target is missing) is a stop call with a load rule.
// 'depot' is a Go To depot order: stopId is the depot id, tile is the depot tile and the order
// carries no load rule (load stays 'noLoad', waitTicks 0 and cargoId null).
export const ORDER_TARGETS = ['stop', 'depot'] as const;
export type OrderTargetKind = (typeof ORDER_TARGETS)[number];

export function isOrderTargetKind(v: unknown): v is OrderTargetKind {
  return typeof v === 'string' && (ORDER_TARGETS as readonly string[]).includes(v);
}

// One stop or depot order in a route plan.
export interface RouteOrder {
  id: RouteOrderId;
  stopId: StopId;
  // Stop tile. A stop rebuilt on this tile takes over a ghost order. For a depot order this is
  // the depot tile.
  tile: TileCoord;
  // Target kind. Missing or 'stop' targets a stop; 'depot' targets a depot.
  target?: OrderTargetKind;
  load: OrderLoadRule;
  status: OrderStatus;
  // Ticks left before a ghost order becomes invalid.
  ghostTicks: number;
  // Fixed wait in ticks for the 'wait' rule. 0 for other rules.
  waitTicks: number;
  // Optional cargo filter for 'transfer' or hub 'load' orders. null means any compatible cargo.
  cargoId: string | null;
}

// Shared route plan. Vehicles on a route keep their own progress in VehicleState.
export interface Route {
  id: RouteId;
  name: string;
  // Stops on a route must match this transport kind, except hub transfer stops.
  transport: TransportKind;
  orders: RouteOrder[];
  // Route group that owns this route, or null.
  groupId: GroupId | null;
}

// A group of routes or vehicles. A group can mix transport kinds to track a chain.
// When sharedOrders is not null, member routes and vehicles use that order list instead of the
// route's own orders. Editing it updates every member deterministically.
export interface RouteGroup {
  id: GroupId;
  name: string;
  routeIds: RouteId[];
  vehicleIds: VehicleId[];
  sharedOrders: RouteOrder[] | null;
  // Optional overlay color for the map, as a 24-bit RGB number.
  color: number | null;
}
