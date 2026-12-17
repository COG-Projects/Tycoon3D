import type { Route, RouteGroup, RouteOrder } from '../routes/types';
import type { TransportKind, UnlockState, VehicleState, VehicleStatus } from '../fleet/types';
import type { CargoLoad, Dir, DwellReason, LedgerEntry, TileCoord } from '../types';
import { SAVE_VERSION } from '../simulation';
import { createDefaultCompany, isFiniteNumber, isInt, isRecord, type SaveRecord } from './schema';

// v7 -> v8: wrap the single truck into vehicles[0], add a default route and group,
// a default company, an empty unlock state and an empty ledger.
// Roads, industries, towns, depots, stops, orders, money and the legacy truck stay intact.

function readTile(v: unknown): TileCoord | null {
  if (!isRecord(v) || !isInt(v.x) || !isInt(v.y)) return null;
  return { x: v.x, y: v.y };
}

function readDir(v: unknown): Dir {
  if (isRecord(v) && isInt(v.dx) && isInt(v.dy)) return { dx: v.dx, dy: v.dy };
  return { dx: 0, dy: 0 };
}

function readCargo(v: unknown): CargoLoad | null {
  if (!isRecord(v)) return null;
  if (typeof v.typeId !== 'string' || !isInt(v.amount) || v.amount < 0) return null;
  return { typeId: v.typeId, amount: v.amount };
}

function readStatus(v: unknown): VehicleStatus {
  return v === 'driving' || v === 'dwelling' || v === 'waitingForRoute' || v === 'idle'
    ? v
    : 'idle';
}

function readNumber(v: unknown, fallback = 0): number {
  return isFiniteNumber(v) ? v : fallback;
}

function readNonNegInt(v: unknown): number {
  return isInt(v) && v >= 0 ? v : 0;
}

export function migrateV7ToV8(data: unknown): SaveRecord {
  if (!isRecord(data)) throw new Error('v7 save must be an object.');
  let nextId = isInt(data.nextId) && data.nextId >= 1 ? data.nextId : 1;
  const money = readNumber(data.money);
  const vehicles: VehicleState[] = [];
  const routes: Route[] = [];
  const groups: RouteGroup[] = [];

  const truckRaw = data.truck;
  const truckTile = isRecord(truckRaw) ? readTile(truckRaw.tile) : null;
  if (isRecord(truckRaw) && truckTile && typeof truckRaw.typeId === 'string' && typeof truckRaw.name === 'string') {
    const status = readStatus(truckRaw.status);
    const routeId = nextId++;
    const groupId = nextId++;
    const vehicleId = nextId++;
    const unitId = nextId++;

    const rawOrders = Array.isArray(truckRaw.orders) ? truckRaw.orders : [];
    const orders: RouteOrder[] = [];
    for (const o of rawOrders) {
      if (!isRecord(o)) continue;
      const tile = readTile(o.tile);
      if (!tile || !isInt(o.stopId) || o.stopId < 1) continue;
      const load = o.load === 'full' ? 'full' : 'load';
      const orderStatus = o.status === 'ghost' || o.status === 'invalid' ? o.status : 'active';
      orders.push({
        id: nextId++,
        stopId: o.stopId,
        tile,
        load,
        status: orderStatus,
        ghostTicks: readNonNegInt(o.ghostTicks),
        waitTicks: 0,
        cargoId: null,
      });
    }

    let currentOrder = -1;
    if (orders.length > 0 && isInt(truckRaw.currentOrder) && truckRaw.currentOrder >= 0) {
      currentOrder = Math.min(truckRaw.currentOrder, orders.length - 1);
    }

    const route: Route = {
      id: routeId,
      name: 'Route 1',
      transport: 'truck' as TransportKind,
      orders,
      groupId,
    };
    routes.push(route);

    const rawPath = Array.isArray(truckRaw.path) ? truckRaw.path : [];
    const path: TileCoord[] = [];
    for (const p of rawPath) {
      const tile = readTile(p);
      if (tile) path.push(tile);
    }
    const driving = status === 'driving' && path.length >= 2;
    const lastDir = readDir(truckRaw.lastDir);
    const rawDwellReason = truckRaw.dwellReason;
    const dwellReason: DwellReason =
      rawDwellReason === 'dwell' || rawDwellReason === 'fullLoad' ? rawDwellReason : null;
    const dwelling = status === 'dwelling';

    const vehicle: VehicleState = {
      id: vehicleId,
      name: truckRaw.name,
      transport: 'truck',
      typeId: truckRaw.typeId,
      units: [
        {
          id: unitId,
          typeId: truckRaw.typeId,
          condition: 1,
          mileage: readNumber(truckRaw.tripDistance),
          ageTicks: readNonNegInt(truckRaw.ticksActive),
          cargo: readCargo(truckRaw.cargo),
        },
      ],
      routeId,
      groupId,
      tile: truckTile,
      lastDir,
      currentOrder,
      path: driving ? path : [],
      pathIndex: driving && isInt(truckRaw.pathIndex) && truckRaw.pathIndex >= 0 ? truckRaw.pathIndex : 0,
      progress: driving && isFiniteNumber(truckRaw.progress) ? truckRaw.progress : 0,
      status,
      dwellTicks: dwelling ? readNonNegInt(truckRaw.dwellTicks) : 0,
      dwellReason: dwelling ? dwellReason : null,
      alert: typeof truckRaw.alert === 'string' ? truckRaw.alert : null,
      tripDistance: readNumber(truckRaw.tripDistance),
      tripTicks: readNonNegInt(truckRaw.tripTicks),
      ticksActive: readNonNegInt(truckRaw.ticksActive),
      trips: readNonNegInt(truckRaw.trips),
      incomeTotal: readNumber(truckRaw.incomeTotal),
      runningCostTotal: readNumber(truckRaw.runningCostTotal),
    };
    vehicles.push(vehicle);

    groups.push({
      id: groupId,
      name: 'Group 1',
      routeIds: [routeId],
      vehicleIds: [vehicleId],
      sharedOrders: null,
      color: null,
    });
  }

  const company = createDefaultCompany(money);
  const unlocks: UnlockState = { unlockedTypeIds: [], milestones: {}, completedContracts: [] };
  const ledger: LedgerEntry[] = [];

  return {
    ...data,
    version: SAVE_VERSION,
    nextId,
    company,
    vehicles,
    routes,
    groups,
    unlocks,
    ledger,
  };
}
