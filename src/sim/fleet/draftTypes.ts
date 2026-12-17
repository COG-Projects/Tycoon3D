import type { TileCoord } from '../types';
import type { OrderLoadRule } from '../routes/types';
import type {
  DepotId,
  DepotKind,
  GroupId,
  RouteId,
  StopId,
  TransportKind,
  VehicleId,
} from './types';

// Unsaved fleet drafts for buying vehicles, planning routes and assigning depots.
// Plain TypeScript and plain JSON data. The simulation allocates IDs when a draft is committed.

// Each transport kind has one depot kind that can buy, sell or service it.
export const DEPOT_KIND_FOR_TRANSPORT: Readonly<Record<TransportKind, DepotKind>> = {
  truck: 'road_depot',
  train: 'rail_depot',
  plane: 'hangar',
  boat: 'boatyard',
};

export interface VehicleDraftBase {
  // Player-visible name. Empty means the game picks the next free name on buy.
  name: string;
  // Depot where the vehicle is bought and first parked, or null when no depot is chosen yet.
  depotId: DepotId | null;
  // Route to assign when the vehicle is deployed, or null for none.
  routeId: RouteId | null;
  // Route group that tracks this vehicle, or null for none.
  groupId: GroupId | null;
}

export interface TruckVehicleDraft extends VehicleDraftBase {
  transport: 'truck';
  typeId: string;
}

export interface TrainVehicleDraft extends VehicleDraftBase {
  transport: 'train';
  // Locomotive type. It pulls the wagons in wagonTypeIds.
  typeId: string;
  // Wagon types in order behind the locomotive. Empty for a lone locomotive.
  wagonTypeIds: string[];
}

export interface PlaneVehicleDraft extends VehicleDraftBase {
  transport: 'plane';
  typeId: string;
}

export interface BoatVehicleDraft extends VehicleDraftBase {
  transport: 'boat';
  typeId: string;
}

// A vehicle to buy: one lead type plus optional train wagons.
export type VehicleDraft =
  | TruckVehicleDraft
  | TrainVehicleDraft
  | PlaneVehicleDraft
  | BoatVehicleDraft;

// One stop call in a route plan. Order IDs, status and ghost timers are added when committed.
export interface RouteOrderDraft {
  // Stop the vehicle calls at. The stop kind must fit the route transport, except hub transfers.
  stopId: StopId;
  // Stop building tile. A stop rebuilt on this tile takes over a ghost order.
  tile: TileCoord;
  load: OrderLoadRule;
  // Fixed wait in ticks for the 'wait' rule. 0 for other rules.
  waitTicks: number;
  // Optional cargo filter for 'transfer' or hub 'load' orders. null means any compatible cargo.
  cargoId: string | null;
}

// A route plan to create or edit.
export interface RouteDraft {
  name: string;
  transport: TransportKind;
  // Stop calls in order. Drafts may be incomplete until the player adds stops.
  orders: RouteOrderDraft[];
  // Route group that owns the route, or null for none.
  groupId: GroupId | null;
}

// Assigns an existing vehicle or a new vehicle draft to a depot.
export interface DepotAssignment {
  // Depot that owns the assignment. Its kind must match DEPOT_KIND_FOR_TRANSPORT[transport].
  depotId: DepotId;
  depotKind: DepotKind;
  transport: TransportKind;
  // Existing vehicle for service, sell or reassignment. null when the assignment is a buy draft.
  vehicleId: VehicleId | null;
  // Draft of a new vehicle bought at this depot. null when the assignment is an existing vehicle.
  vehicleDraft: VehicleDraft | null;
}
