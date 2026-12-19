import { CARGO_TYPES } from '../../data/cargoTypes';
import { INDUSTRY_TYPES, rotateOffset } from '../../data/industries';
import { isOrientation } from '../../data/orientation';
import { MAP_SIZES, SETTINGS } from '../../data/settings';
import { TOWN_TYPES, type TownKind } from '../../data/towns';
import { TRUCK_TYPES } from '../../data/truckTypes';
import { validateFleetState } from '../fleet/state';
import type { Stop, UnlockState } from '../fleet/types';
import { SAVE_VERSION } from '../simulation';
import type {
  CargoLoad,
  CompanyState,
  DepotState,
  DwellReason,
  GameState,
  IndustryState,
  LedgerEntry,
  LoadCondition,
  OrderStatus,
  StationState,
  TileCoord,
  TownBuilding,
  TownState,
  TruckOrder,
  TruckState,
  TruckStatus,
} from '../types';

// Validation of the current v8 save shape. Older saves are migrated before they reach here.

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function isPositiveInt(v: unknown): v is number {
  return isInt(v) && v >= 1;
}

function isNonNegative(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isTileCoord(v: unknown, size: number): v is TileCoord {
  return isRecord(v) && isInt(v.x) && isInt(v.y) && v.x >= 0 && v.y >= 0 && v.x < size && v.y < size;
}

function isCargoLoad(v: unknown): v is CargoLoad {
  if (!isRecord(v)) return false;
  if (typeof v.typeId !== 'string' || !CARGO_TYPES.some((c) => c.id === v.typeId)) return false;
  return isInt(v.amount) && v.amount >= 0;
}

function isLoadCondition(v: unknown): v is LoadCondition {
  return v === 'load' || v === 'full';
}

function isOrderStatus(v: unknown): v is OrderStatus {
  return v === 'active' || v === 'ghost' || v === 'invalid';
}

function isTruckStatus(v: unknown): v is TruckStatus {
  return v === 'idle' || v === 'driving' || v === 'dwelling' || v === 'waitingForRoute';
}

function isDwellReason(v: unknown): v is DwellReason {
  return v === null || v === 'dwell' || v === 'fullLoad';
}

function isTruckOrder(v: unknown, size: number): v is TruckOrder {
  if (!isRecord(v)) return false;
  if (!isInt(v.id) || v.id < 1 || !isInt(v.stopId) || v.stopId < 1) return false;
  if (!isTileCoord(v.tile, size)) return false;
  if (!isLoadCondition(v.load) || !isOrderStatus(v.status)) return false;
  return isInt(v.ghostTicks) && v.ghostTicks >= 0 && v.ghostTicks <= SETTINGS.ghostGraceTicks;
}

function isTruckState(v: unknown, size: number): v is TruckState {
  if (!isRecord(v)) return false;
  if (v.id !== 1 || typeof v.name !== 'string' || typeof v.typeId !== 'string') return false;
  const type = TRUCK_TYPES.find((t) => t.id === v.typeId);
  if (!type) return false;
  if (!isTileCoord(v.tile, size)) return false;
  if (!isRecord(v.lastDir) || typeof v.lastDir.dx !== 'number' || typeof v.lastDir.dy !== 'number') return false;
  if (!Array.isArray(v.orders) || !v.orders.every((o) => isTruckOrder(o, size))) return false;
  if (!isInt(v.currentOrder) || v.currentOrder < -1 || v.currentOrder >= v.orders.length) return false;
  if (!Array.isArray(v.path) || !v.path.every((p) => isTileCoord(p, size))) return false;
  if (!isInt(v.pathIndex) || v.pathIndex < 0) return false;
  if (v.path.length >= 2 && v.pathIndex >= v.path.length - 1) return false;
  if (v.path.length < 2 && v.pathIndex !== 0) return false;
  if (typeof v.progress !== 'number' || !Number.isFinite(v.progress) || v.progress < 0 || v.progress >= 1) return false;
  if (!isTruckStatus(v.status) || !isDwellReason(v.dwellReason)) return false;
  if (!isInt(v.dwellTicks) || v.dwellTicks < 0) return false;
  if (v.status !== 'dwelling' && (v.dwellTicks !== 0 || v.dwellReason !== null)) return false;
  if (v.cargo !== null) {
    if (!isCargoLoad(v.cargo)) return false;
    if (v.cargo.amount > type.capacity) return false;
  }
  if (v.status === 'driving' && v.path.length < 2) return false;
  if (v.status !== 'driving' && v.path.length !== 0) return false;
  if (!isNonNegative(v.tripDistance) || !isInt(v.tripTicks) || v.tripTicks < 0) return false;
  if (v.alert !== null && typeof v.alert !== 'string') return false;
  if (!isInt(v.ticksActive) || v.ticksActive < 0) return false;
  if (!isInt(v.trips) || v.trips < 0) return false;
  if (!isNonNegative(v.incomeTotal) || !isNonNegative(v.runningCostTotal)) return false;
  return true;
}

function isIndustryState(v: unknown, size: number): v is IndustryState {
  if (!isRecord(v)) return false;
  if (!isInt(v.id) || v.id < 1) return false;
  const type = INDUSTRY_TYPES.find((t) => t.id === v.typeId);
  if (!type) return false;
  const tile = v.tile;
  const rotation = v.rotation;
  if (!isTileCoord(tile, size) || !isInt(rotation) || rotation < 0 || rotation > 3) return false;
  if (!Array.isArray(v.tiles) || v.tiles.length !== type.footprint.length) return false;
  if (!v.tiles.every((t) => isTileCoord(t, size))) return false;
  const expected = new Set(
    type.footprint.map(([dx, dy]) => {
      const [rx, ry] = rotateOffset(dx, dy, rotation);
      return `${tile.x + rx},${tile.y + ry}`;
    }),
  );
  const seen = new Set<string>();
  for (const t of v.tiles as TileCoord[]) {
    const key = `${t.x},${t.y}`;
    if (!expected.has(key) || seen.has(key)) return false;
    seen.add(key);
  }
  return (
    isNonNegative(v.stock) &&
    v.stock <= type.maxStock + 1e-6 &&
    isNonNegative(v.inputStock) &&
    v.inputStock <= type.inputCap + 1e-6
  );
}

function isDepotState(v: unknown, size: number): v is DepotState {
  return (
    isRecord(v) &&
    isInt(v.id) &&
    v.id >= 1 &&
    isTileCoord(v.tile, size) &&
    isOrientation(v.orientation)
  );
}

function isStationState(v: unknown, size: number): v is StationState {
  if (!isRecord(v)) return false;
  if (!isInt(v.id) || v.id < 1) return false;
  if (!isTileCoord(v.tile, size) || !isOrientation(v.orientation)) return false;
  if (v.industryId !== null && (!isInt(v.industryId) || v.industryId < 1)) return false;
  return isNonNegative(v.waiting) && v.waiting <= SETTINGS.stopCargoCap + 1e-6;
}

function isTownKind(v: unknown): v is TownKind {
  return typeof v === 'string' && TOWN_TYPES.some((t) => t.id === v);
}

function isTownBuilding(v: unknown, size: number): v is TownBuilding {
  if (!isRecord(v)) return false;
  if (!isTileCoord(v.tile, size)) return false;
  if (!isInt(v.variant) || v.variant < 0 || v.variant > 15) return false;
  if (!isInt(v.floors) || v.floors < 1 || v.floors > 6) return false;
  return isInt(v.rotation) && v.rotation >= 0 && v.rotation <= 3;
}

function isTownState(v: unknown, size: number): v is TownState {
  if (!isRecord(v)) return false;
  if (!isInt(v.id) || v.id < 1) return false;
  if (typeof v.name !== 'string' || v.name.length === 0 || v.name.length > 40) return false;
  if (!isTownKind(v.kind)) return false;
  const tile = v.tile;
  if (!isTileCoord(tile, size)) return false;
  const buildings = v.buildings;
  if (!Array.isArray(buildings) || buildings.length === 0 || buildings.length > 200) return false;
  if (!buildings.every((b) => isTownBuilding(b, size))) return false;
  return (buildings as TownBuilding[]).some((b) => b.tile.x === tile.x && b.tile.y === tile.y);
}

function isCompanyState(v: unknown): v is CompanyState {
  if (!isRecord(v)) return false;
  if (!isPositiveInt(v.id)) return false;
  if (typeof v.name !== 'string' || v.name.length === 0 || v.name.length > 80) return false;
  if (typeof v.cash !== 'number' || !Number.isFinite(v.cash)) return false;
  if (typeof v.debt !== 'number' || !Number.isFinite(v.debt) || v.debt < 0) return false;
  if (!isRecord(v.stats)) return false;
  for (const key of Object.keys(v.stats)) {
    const value = v.stats[key];
    if (key.length === 0 || typeof value !== 'number' || !Number.isFinite(value)) return false;
  }
  return true;
}

function isLedgerEntry(v: unknown): v is LedgerEntry {
  if (!isRecord(v)) return false;
  if (!isPositiveInt(v.id)) return false;
  if (!isInt(v.day) || v.day < 0) return false;
  if (typeof v.category !== 'string' || v.category.length === 0 || v.category.length > 40) return false;
  if (typeof v.amount !== 'number' || !Number.isFinite(v.amount)) return false;
  if (v.refId !== null && !isPositiveInt(v.refId)) return false;
  if (typeof v.note !== 'string' || v.note.length > 200) return false;
  return true;
}

function isUnlockState(v: unknown): v is UnlockState {
  if (!isRecord(v)) return false;
  if (!Array.isArray(v.unlockedTypeIds)) return false;
  if (!v.unlockedTypeIds.every((id) => typeof id === 'string' && id.length > 0)) return false;
  if (!Array.isArray(v.completedContracts)) return false;
  if (!v.completedContracts.every((id) => typeof id === 'string' && id.length > 0)) return false;
  if (!isRecord(v.milestones)) return false;
  for (const key of Object.keys(v.milestones)) {
    const value = v.milestones[key];
    if (key.length === 0 || typeof value !== 'number' || !Number.isFinite(value) || value < 0) return false;
  }
  return true;
}

export function validateV8GameState(data: unknown): GameState | null {
  if (!isRecord(data)) return null;
  if (data.version !== SAVE_VERSION) return null;
  // Accept every supported map size (128 and 256), not just the default SETTINGS.mapSize.
  if (typeof data.mapSize !== 'number' || !(MAP_SIZES as readonly number[]).includes(data.mapSize)) {
    return null;
  }
  const size = data.mapSize;
  const count = size * size;

  if (!Array.isArray(data.heights) || data.heights.length !== count) return null;
  if (!data.heights.every((h) => isInt(h) && h >= 0 && h <= SETTINGS.maxLandHeight)) return null;
  if (!Array.isArray(data.roads) || data.roads.length !== count) return null;
  if (!data.roads.every((r) => typeof r === 'boolean')) return null;

  const heights = data.heights as number[];
  const roads = data.roads as boolean[];
  if (roads.some((r, i) => r && heights[i] <= 0)) return null;

  if (typeof data.money !== 'number' || !Number.isFinite(data.money)) return null;
  if (!isInt(data.buildSpend) || data.buildSpend < 0) return null;
  if (!isInt(data.day) || data.day < 0) return null;
  if (!isInt(data.tickInDay) || data.tickInDay < 0 || data.tickInDay >= SETTINGS.ticksPerDay) return null;
  if (typeof data.seed !== 'number' || !Number.isFinite(data.seed)) return null;
  if (!isInt(data.nextId) || data.nextId < 1) return null;

  if (!Array.isArray(data.industries) || data.industries.length === 0) return null;
  if (!data.industries.every((i) => isIndustryState(i, size))) return null;
  if (!Array.isArray(data.depots) || !data.depots.every((d) => isDepotState(d, size))) return null;
  if (!Array.isArray(data.stations) || !data.stations.every((s) => isStationState(s, size))) return null;
  if (!Array.isArray(data.towns) || !data.towns.every((t) => isTownState(t, size))) return null;
  if (data.truck !== null && !isTruckState(data.truck, size)) return null;

  // v8 fleet, company, unlock and ledger fields.
  if (!isCompanyState(data.company)) return null;
  if (!Array.isArray(data.ledger) || !data.ledger.every(isLedgerEntry)) return null;
  if (!isUnlockState(data.unlocks)) return null;
  if (!Array.isArray(data.vehicles) || !Array.isArray(data.routes) || !Array.isArray(data.groups)) return null;

  const industries = data.industries as IndustryState[];
  const depots = data.depots as DepotState[];
  const stations = data.stations as StationState[];
  const towns = data.towns as TownState[];
  const truck = data.truck as TruckState | null;
  const ledger = data.ledger as LedgerEntry[];

  // Reuse the fleet validator with the legacy truck stops mapped to fleet stops.
  const fleetStops: Stop[] = stations.map((st) => ({
    id: st.id,
    kind: 'truck_stop',
    name: 'Truck stop',
    tile: st.tile,
    orientation: st.orientation,
    tiles: [st.tile],
    bays: 1,
    industryId: st.industryId,
  }));
  const fleet = validateFleetState(
    {
      vehicles: data.vehicles,
      routes: data.routes,
      groups: data.groups,
      stops: fleetStops,
      depots: [],
      cargoLots: [],
      unlocks: data.unlocks,
    },
    size,
  );
  if (!fleet) return null;

  const ids = new Set<number>();
  let maxId = 0;
  const addId = (id: number): boolean => {
    if (ids.has(id)) return false;
    ids.add(id);
    if (id > maxId) maxId = id;
    return true;
  };
  for (const s of [...industries, ...depots, ...stations, ...towns]) {
    if (!addId(s.id)) return null;
  }
  if (truck) {
    for (const o of truck.orders) {
      if (!addId(o.id)) return null;
    }
  }
  for (const e of ledger) {
    if (!addId(e.id)) return null;
  }
  for (const vehicle of fleet.vehicles) {
    if (!addId(vehicle.id)) return null;
    for (const unit of vehicle.units) {
      if (!addId(unit.id)) return null;
    }
  }
  for (const route of fleet.routes) {
    if (!addId(route.id)) return null;
    for (const order of route.orders) {
      if (!addId(order.id)) return null;
    }
  }
  for (const group of fleet.groups) {
    if (!addId(group.id)) return null;
    if (group.sharedOrders) {
      for (const order of group.sharedOrders) {
        if (!addId(order.id)) return null;
      }
    }
  }
  if (data.nextId <= maxId) return null;

  const occupied = new Set<number>();
  const addOccupied = (tile: TileCoord): boolean => {
    const idx = tile.y * size + tile.x;
    if (occupied.has(idx) || roads[idx] || heights[idx] <= 0) return false;
    occupied.add(idx);
    return true;
  };
  for (const ind of industries) {
    // Every tile of one industry must sit at the same height, so it stands on one flat pad.
    const padHeight = heights[ind.tile.y * size + ind.tile.x];
    for (const tile of ind.tiles) {
      if (heights[tile.y * size + tile.x] !== padHeight) return null;
      if (!addOccupied(tile)) return null;
    }
  }
  for (const depot of depots) {
    if (!addOccupied(depot.tile)) return null;
  }
  for (const st of stations) {
    if (!addOccupied(st.tile)) return null;
    if (st.industryId !== null && !industries.some((i) => i.id === st.industryId)) return null;
  }
  for (const town of towns) {
    for (const b of town.buildings) {
      if (!addOccupied(b.tile)) return null;
    }
  }

  if (truck) {
    if (truck.status === 'driving') {
      // Roads behind the truck may already be gone; the path ahead must exist.
      if (truck.path.slice(truck.pathIndex).some((p) => !roads[p.y * size + p.x])) return null;
    }
    for (const o of truck.orders) {
      if (o.status === 'active' && !stations.some((s) => s.id === o.stopId)) return null;
    }
  }

  return data as unknown as GameState;
}
