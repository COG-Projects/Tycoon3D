import { SETTINGS } from '../../data/settings';
import { getTruckType } from '../../data/truckTypes';
import { dateFromDay } from '../../sim/date';
import { unitTypeCapacity } from '../../sim/fleet/liveMovement';
import { getLiveTruckView } from '../../sim/fleet/state';
import type { Simulation } from '../../sim/simulation';
import type { DwellReason, OrderStatus } from '../../sim/types';
import {
  CargoCueTracker,
  type CargoCueSnapshot,
} from '../cues/cargoCues';
import { simClockTick } from '../eventHooks';
import {
  capacityForType,
  num,
  text,
  vehicleList,
} from './values';
import {
  MOVING_STATUSES,
  type FleetVehicleSnap,
  type OrderSnap,
  type Snapshot,
  type WorldCaches,
} from './types';

function routeList(sim: Simulation): Map<number, { orders: unknown[] }> {
  const raw = (sim.state as unknown as { routes?: unknown })?.routes;
  const map = new Map<number, { orders: unknown[] }>();
  if (!Array.isArray(raw)) return map;
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const id = num(record.id);
    if (id === null) continue;
    map.set(id, { orders: Array.isArray(record.orders) ? record.orders : [] });
  }
  return map;
}

function vehicleCargo(vehicle: Record<string, unknown>): { typeId: string | null; amount: number } {
  const units = vehicle.units;
  if (!Array.isArray(units)) return { typeId: null, amount: 0 };
  let typeId: string | null = null;
  let amount = 0;
  for (const unit of units) {
    if (!unit || typeof unit !== 'object') continue;
    const cargo = (unit as Record<string, unknown>).cargo;
    if (!cargo || typeof cargo !== 'object') continue;
    const record = cargo as Record<string, unknown>;
    const cargoType = text(record.typeId);
    const cargoAmount = num(record.amount) ?? 0;
    if (cargoType === null || cargoAmount <= 0) continue;
    if (typeId === null) typeId = cargoType;
    if (typeId === cargoType) amount += Math.floor(cargoAmount + 1e-6);
  }
  return { typeId, amount };
}

function vehicleCapacity(vehicle: Record<string, unknown>): number {
  const units = vehicle.units;
  let total = 0;
  if (Array.isArray(units)) {
    for (const unit of units) {
      if (!unit || typeof unit !== 'object') continue;
      const unitType = text((unit as Record<string, unknown>).typeId);
      if (unitType !== null) total += unitTypeCapacity(unitType);
    }
  }
  if (total > 0) return total;
  if (vehicle.transport === 'truck') return capacityForType(vehicle.typeId);
  return 0;
}

// Snapshot every non-mirror, non-sold vehicle in state.vehicles plus its route orders.
function captureFleet(
  sim: Simulation,
  truck: ReturnType<typeof getLiveTruckView>,
  legacyMirrorIds: Set<number>,
): FleetVehicleSnap[] {
  const raw = vehicleList(sim);
  const present = new Set<number>();
  for (const vehicle of raw) {
    const id = num(vehicle.id);
    if (id !== null) present.add(id);
    if (
      truck &&
      id !== null &&
      vehicle.transport === 'truck' &&
      vehicle.name === truck.name &&
      vehicle.typeId === truck.typeId
    ) {
      legacyMirrorIds.add(id);
    }
  }
  // A removed mirror stays excluded so dropping the legacy truck returns to calm.
  for (const id of [...legacyMirrorIds]) {
    if (!present.has(id)) legacyMirrorIds.delete(id);
  }

  const routes = routeList(sim);
  const fleet: FleetVehicleSnap[] = [];
  for (const vehicle of raw) {
    const id = num(vehicle.id);
    if (id === null || legacyMirrorIds.has(id)) continue;
    const status = text(vehicle.status) ?? '';
    if (status === 'sold') continue;
    const routeId = num(vehicle.routeId);
    const route = routeId === null ? null : routes.get(routeId) ?? null;
    const orders: OrderSnap[] = route
      ? route.orders
          .filter((order) => order && typeof order === 'object')
          .map((order) => {
            const record = order as Record<string, unknown>;
            return {
              id: num(record.id) ?? 0,
              load: text(record.load) ?? 'load',
              status: (text(record.status) ?? 'active') as OrderStatus,
            };
          })
      : [];
    const cargo = vehicleCargo(vehicle);
    fleet.push({
      id,
      transport: text(vehicle.transport) ?? '',
      typeId: text(vehicle.typeId) ?? '',
      status,
      alert: text(vehicle.alert),
      dwellReason: (vehicle.dwellReason as DwellReason) ?? null,
      cargoAmount: cargo.amount,
      cargoType: cargo.typeId,
      capacity: vehicleCapacity(vehicle),
      trips: num(vehicle.trips) ?? 0,
      routeId,
      orders,
    });
  }
  return fleet;
}

export function captureSnapshot(sim: Simulation, legacyMirrorIds: Set<number>): Snapshot {
  const s = sim.state;
  const t = getLiveTruckView(s);
  const fleet = captureFleet(sim, t, legacyMirrorIds);
  return {
    roadVersion: sim.roadVersion,
    structureVersion: sim.structureVersion,
    truck: !!t,
    truckId: t ? Number.isFinite(t.id) ? t.id : null : null,
    status: t?.status ?? null,
    alert: t?.alert ?? null,
    dwellReason: t?.dwellReason ?? null,
    cargoAmount: t?.cargo ? Math.floor(t.cargo.amount + 1e-6) : 0,
    cargoType: t?.cargo?.typeId ?? null,
    capacity: t ? getTruckType(t.typeId).capacity : 0,
    trips: t?.trips ?? 0,
    orders: t ? t.orders.map((o) => ({ id: o.id, load: o.load, status: o.status })) : [],
    paidBack: t ? sim.getTruckProfit(t).paidBack : false,
    year: dateFromDay(s.day, SETTINGS.startYear).year,
    clock: simClockTick(s),
    fleet,
    fleetAlert: fleet.some((v) => v.status === 'waitingForRoute'),
    fleetDriving: fleet.some((v) => MOVING_STATUSES.has(v.status)),
  };
}

export function cargoSnapshot(snap: Snapshot): CargoCueSnapshot {
  return {
    cargoTypeId: snap.cargoType,
    cargoAmount: snap.cargoAmount,
    capacity: snap.capacity,
    trips: snap.trips,
  };
}

export function cargoSnapshotForVehicle(vehicle: FleetVehicleSnap): CargoCueSnapshot {
  return {
    cargoTypeId: vehicle.cargoType,
    cargoAmount: vehicle.cargoAmount,
    capacity: vehicle.capacity,
    trips: vehicle.trips,
  };
}

export function resetFleetTracking(
  fleet: readonly FleetVehicleSnap[],
  trackers: Map<number, CargoCueTracker>,
  prev: Map<number, FleetVehicleSnap>,
): void {
  trackers.clear();
  prev.clear();
  for (const vehicle of fleet) {
    trackers.set(vehicle.id, new CargoCueTracker(cargoSnapshotForVehicle(vehicle)));
    prev.set(vehicle.id, vehicle);
  }
}

export function computeWorldCaches(sim: Simulation): WorldCaches {
  const s = sim.state;
  return {
    roadCache: Uint8Array.from(s.roads, (r) => (r ? 1 : 0)),
    roadCacheVersion: sim.roadVersion,
    depotIds: s.depots.map((d) => d.id),
    stationIds: s.stations.map((st) => st.id),
    structureCacheVersion: sim.structureVersion,
  };
}
