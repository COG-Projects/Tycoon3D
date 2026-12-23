import type { DwellReason, OrderStatus, TruckStatus } from '../../sim/types';

export interface OrderSnap {
  id: number;
  load: string;
  status: OrderStatus;
}

// One non-mirror fleet vehicle, read from state.vehicles each frame (AUD-038).
export interface FleetVehicleSnap {
  id: number;
  transport: string;
  typeId: string;
  status: string;
  alert: string | null;
  dwellReason: DwellReason;
  cargoAmount: number;
  cargoType: string | null;
  capacity: number;
  trips: number;
  routeId: number | null;
  orders: OrderSnap[];
}

export interface Snapshot {
  roadVersion: number;
  structureVersion: number;
  truck: boolean;
  truckId: number | null;
  status: TruckStatus | null;
  alert: string | null;
  dwellReason: DwellReason;
  cargoAmount: number;
  cargoType: string | null;
  capacity: number;
  trips: number;
  orders: OrderSnap[];
  paidBack: boolean;
  year: number;
  clock: number;
  fleet: FleetVehicleSnap[];
  fleetAlert: boolean;
  fleetDriving: boolean;
}

export interface WorldCaches {
  roadCache: Uint8Array;
  roadCacheVersion: number;
  depotIds: number[];
  stationIds: number[];
  structureCacheVersion: number;
}

export const MOVING_STATUSES = new Set(['driving', 'moving', 'sailing', 'flying', 'departing']);

// Short hold so a normal stop at a station does not flicker the music layers.
export const MUSIC_STATE_HOLD_MS = 500;
