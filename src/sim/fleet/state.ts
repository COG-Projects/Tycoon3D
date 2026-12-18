import type { CargoLoad, Dir, DwellReason, GameState, TileCoord } from '../types';
import type { Route, RouteOrder } from '../routes/types';
import { isOrderLoadRule } from '../routes/types';
import { createUnlockState } from '../unlocks/registry';
import {
  isDepotKind,
  isStopKind,
  isTransportKind,
  isVehicleStatus,
  type FleetState,
  type GroupId,
  type RouteId,
  type TransportKind,
  type UnlockState,
  type VehicleId,
  type VehicleState,
  type VehicleStatus,
  type VehicleUnit,
} from './types';

// Fleet state container. Plain JSON data, no Three.js. Every new entity ID comes from the
// caller's allocator (GameState.nextId) so IDs stay stable and are never reused.

export type IdSource = () => number;

export interface VehicleUnitInput {
  typeId: string;
  condition?: number;
  mileage?: number;
  ageTicks?: number;
  cargo?: CargoLoad | null;
}

export interface VehicleInput {
  name: string;
  transport: TransportKind;
  // Lead type ID: truck type, locomotive, aircraft or ship. units[0].typeId must match it.
  typeId: string;
  // Optional explicit units, lead unit first. Default: one unit of typeId.
  units?: VehicleUnitInput[];
  routeId?: RouteId | null;
  groupId?: GroupId | null;
  tile: TileCoord;
  lastDir?: Dir;
  currentOrder?: number;
  path?: TileCoord[];
  pathIndex?: number;
  progress?: number;
  status?: VehicleStatus;
  dwellTicks?: number;
  dwellReason?: DwellReason;
  alert?: string | null;
  tripDistance?: number;
  tripTicks?: number;
  ticksActive?: number;
  trips?: number;
  incomeTotal?: number;
  runningCostTotal?: number;
}

export function createFleetState(): FleetState {
  return {
    vehicles: [],
    routes: [],
    groups: [],
    stops: [],
    depots: [],
    cargoLots: [],
    unlocks: createUnlockState(),
  };
}

export function addVehicle(fleet: FleetState, input: VehicleInput, allocateId: IdSource): VehicleState {
  if (typeof allocateId !== 'function') throw new Error('addVehicle needs an id allocator.');
  if (!isRecord(input)) throw new Error('Vehicle input is missing.');

  const usedIds = collectFleetIds(fleet);
  const takeId = (): number => {
    const id = allocateId();
    if (!isPositiveInt(id)) throw new Error('Id allocator must return a positive integer.');
    if (usedIds.has(id)) throw new Error(`Id ${id} is already used.`);
    usedIds.add(id);
    return id;
  };

  const rawUnits: unknown = input.units;
  if (rawUnits !== undefined && !Array.isArray(rawUnits)) throw new Error('Vehicle units must be a list.');
  const unitInputs: VehicleUnitInput[] = rawUnits === undefined ? [{ typeId: input.typeId }] : (rawUnits as VehicleUnitInput[]);
  if (unitInputs.length === 0) throw new Error('A vehicle needs at least one unit.');

  const routeId = input.routeId ?? null;
  const route = routeId === null ? null : (fleet.routes.find((r) => r.id === routeId) ?? null);
  if (routeId !== null && route === null) throw new Error(`Unknown route ${routeId}.`);

  const groupId = input.groupId ?? null;
  const group = groupId === null ? null : (fleet.groups.find((g) => g.id === groupId) ?? null);
  if (groupId !== null && group === null) throw new Error(`Unknown group ${groupId}.`);

  const currentOrder = input.currentOrder ?? (route !== null && route.orders.length > 0 ? 0 : -1);
  if (route === null && currentOrder !== -1) {
    throw new Error('A vehicle with no route must have currentOrder -1.');
  }
  if (route !== null && currentOrder >= route.orders.length) {
    throw new Error(`currentOrder ${currentOrder} is out of range for route ${route.id}.`);
  }

  const vehicleId = takeId();
  const units: VehicleUnit[] = unitInputs.map((unitInput) => {
    if (!isRecord(unitInput)) throw new Error('Each unit needs an object.');
    const cargo = unitInput.cargo ?? null;
    return {
      id: takeId(),
      typeId: unitInput.typeId,
      condition: unitInput.condition ?? 1,
      mileage: unitInput.mileage ?? 0,
      ageTicks: unitInput.ageTicks ?? 0,
      cargo: cargo === null ? null : { typeId: cargo.typeId, amount: cargo.amount },
    };
  });

  const vehicle: VehicleState = {
    id: vehicleId,
    name: input.name,
    transport: input.transport,
    typeId: input.typeId,
    units,
    routeId,
    groupId,
    tile: input.tile,
    lastDir: input.lastDir ?? { dx: 0, dy: 0 },
    currentOrder,
    path: input.path ?? [],
    pathIndex: input.pathIndex ?? 0,
    progress: input.progress ?? 0,
    status: input.status ?? 'idle',
    dwellTicks: input.dwellTicks ?? 0,
    dwellReason: input.dwellReason ?? null,
    alert: input.alert ?? null,
    tripDistance: input.tripDistance ?? 0,
    tripTicks: input.tripTicks ?? 0,
    ticksActive: input.ticksActive ?? 0,
    trips: input.trips ?? 0,
    incomeTotal: input.incomeTotal ?? 0,
    runningCostTotal: input.runningCostTotal ?? 0,
  };

  if (!isValidVehicleShape(vehicle)) throw new Error('Vehicle state is not valid.');

  fleet.vehicles.push(vehicle);
  if (group !== null && !group.vehicleIds.includes(vehicleId)) group.vehicleIds.push(vehicleId);
  return vehicle;
}

// Removes the vehicle from the fleet and from every group member list.
// Returns the removed vehicle or null when no vehicle has this id.
export function removeVehicle(fleet: FleetState, id: VehicleId): VehicleState | null {
  const index = fleet.vehicles.findIndex((v) => v.id === id);
  if (index === -1) return null;
  const [removed] = fleet.vehicles.splice(index, 1);
  for (const group of fleet.groups) {
    if (group.vehicleIds.includes(id)) {
      group.vehicleIds = group.vehicleIds.filter((vehicleId) => vehicleId !== id);
    }
  }
  return removed;
}

export function getVehicle(fleet: FleetState, id: VehicleId): VehicleState | null {
  return fleet.vehicles.find((v) => v.id === id) ?? null;
}

// Fleet view of a live GameState. Vehicles, routes, groups and unlocks are shared with the
// game state, so fleet operations that add or change them change the game state too.
// Stops come from the legacy truck stops; depots and cargo lots are empty, matching the v8 save.
export function getFleetFromGameState(game: GameState): FleetState {
  return {
    vehicles: game.vehicles,
    routes: game.routes,
    groups: game.groups,
    stops: game.stations.map((st) => ({
      id: st.id,
      kind: 'truck_stop',
      name: 'Truck stop',
      tile: { x: st.tile.x, y: st.tile.y },
      orientation: st.orientation,
      tiles: [{ x: st.tile.x, y: st.tile.y }],
      bays: 1,
      industryId: st.industryId,
    })),
    depots: [],
    cargoLots: [],
    unlocks: game.unlocks,
  };
}

// The fleet vehicle that mirrors the legacy single truck, or null when the game has no truck
// or no mirror vehicle yet.
export function findTruckMirror(game: GameState): VehicleState | null {
  const truck = game.truck;
  if (!truck) return null;
  return (
    game.vehicles.find(
      (v) => v.transport === 'truck' && v.name === truck.name && v.typeId === truck.typeId,
    ) ?? null
  );
}

const syncingStates = new WeakSet<GameState>();
// Links each legacy truck order object to its mirror route order ID. Legacy order edits move,
// remove or change the same objects, so route order IDs stay stable even for orders on one tile.
const truckOrderMirrorIds = new WeakMap<object, number>();

// Keep the fleet vehicle, route and group that mirror the legacy single truck in sync with
// state.truck. The first call creates the mirror with IDs from state.nextId. Returns the mirror
// vehicle, or null when the game has no truck.
export function syncFleetFromTruck(game: GameState): VehicleState | null {
  if (syncingStates.has(game)) return null;
  const truck = game.truck;
  if (!truck) return null;
  syncingStates.add(game);
  try {
    return syncFleetFromTruckState(game, truck);
  } finally {
    syncingStates.delete(game);
  }
}

function syncFleetFromTruckState(
  game: GameState,
  truck: NonNullable<GameState['truck']>,
): VehicleState | null {
  const fleet = getFleetFromGameState(game);
  let vehicle = findTruckMirror(game);

  if (!vehicle) {
    const routeId = game.nextId++;
    const groupId = game.nextId++;
    const orders: RouteOrder[] = truck.orders.map((o) => {
      const id = game.nextId++;
      truckOrderMirrorIds.set(o, id);
      return {
        id,
        stopId: o.stopId,
        tile: { x: o.tile.x, y: o.tile.y },
        load: o.load,
        status: o.status,
        ghostTicks: o.ghostTicks,
        waitTicks: 0,
        cargoId: null,
      };
    });
    const route: Route = {
      id: routeId,
      name: 'Route 1',
      transport: 'truck',
      orders,
      groupId,
    };
    fleet.routes.push(route);
    fleet.groups.push({
      id: groupId,
      name: 'Group 1',
      routeIds: [routeId],
      vehicleIds: [],
      sharedOrders: null,
      color: null,
    });
    vehicle = addVehicle(
      fleet,
      {
        name: truck.name,
        transport: 'truck',
        typeId: truck.typeId,
        routeId,
        groupId,
        tile: { x: truck.tile.x, y: truck.tile.y },
        lastDir: { dx: truck.lastDir.dx, dy: truck.lastDir.dy },
        currentOrder: truck.currentOrder,
        path: truck.path.map((p) => ({ x: p.x, y: p.y })),
        pathIndex: truck.pathIndex,
        progress: truck.progress,
        status: truck.status,
        dwellTicks: truck.dwellTicks,
        dwellReason: truck.dwellReason,
        alert: truck.alert,
        tripDistance: truck.tripDistance,
        tripTicks: truck.tripTicks,
        ticksActive: truck.ticksActive,
        trips: truck.trips,
        incomeTotal: truck.incomeTotal,
        runningCostTotal: truck.runningCostTotal,
        units: [
          {
            typeId: truck.typeId,
            condition: 1,
            mileage: truck.tripDistance,
            ageTicks: truck.ticksActive,
            cargo: truck.cargo ? { typeId: truck.cargo.typeId, amount: truck.cargo.amount } : null,
          },
        ],
      },
      () => game.nextId++,
    );
  }

  // Find or repair the mirror route and group.
  let route =
    vehicle.routeId !== null ? (fleet.routes.find((r) => r.id === vehicle!.routeId) ?? null) : null;
  if (!route) {
    const routeId = game.nextId++;
    route = {
      id: routeId,
      name: 'Route 1',
      transport: 'truck',
      orders: [],
      groupId: vehicle.groupId,
    };
    fleet.routes.push(route);
    vehicle.routeId = routeId;
  }
  if (vehicle.groupId !== null && !fleet.groups.some((g) => g.id === vehicle!.groupId)) {
    vehicle.groupId = null;
  }

  // Copy the truck state to the mirror vehicle.
  vehicle.name = truck.name;
  vehicle.typeId = truck.typeId;
  vehicle.tile = { x: truck.tile.x, y: truck.tile.y };
  vehicle.lastDir = { dx: truck.lastDir.dx, dy: truck.lastDir.dy };
  vehicle.currentOrder = truck.currentOrder;
  vehicle.path = truck.path.map((p) => ({ x: p.x, y: p.y }));
  vehicle.pathIndex = truck.pathIndex;
  vehicle.progress = truck.progress;
  vehicle.status = truck.status;
  vehicle.dwellTicks = truck.dwellTicks;
  vehicle.dwellReason = truck.dwellReason;
  vehicle.alert = truck.alert;
  vehicle.tripDistance = truck.tripDistance;
  vehicle.tripTicks = truck.tripTicks;
  vehicle.ticksActive = truck.ticksActive;
  vehicle.trips = truck.trips;
  vehicle.incomeTotal = truck.incomeTotal;
  vehicle.runningCostTotal = truck.runningCostTotal;

  // Mirror the orders. A linked route order keeps its ID; otherwise match by stop tile.
  const nextOrders: RouteOrder[] = [];
  const used = new Set<RouteOrder>();
  for (const order of truck.orders) {
    const linkedId = truckOrderMirrorIds.get(order);
    let match: RouteOrder | undefined;
    if (linkedId !== undefined) {
      const linked = route.orders.find((ro) => ro.id === linkedId);
      if (linked && !used.has(linked)) match = linked;
    }
    if (!match) {
      for (const candidate of route.orders) {
        if (used.has(candidate)) continue;
        if (candidate.tile.x === order.tile.x && candidate.tile.y === order.tile.y) {
          match = candidate;
          break;
        }
      }
    }
    if (match) {
      used.add(match);
      truckOrderMirrorIds.set(order, match.id);
      match.stopId = order.stopId;
      match.tile = { x: order.tile.x, y: order.tile.y };
      match.load = order.load;
      match.status = order.status;
      match.ghostTicks = order.ghostTicks;
      match.waitTicks = 0;
      match.cargoId = null;
      nextOrders.push(match);
    } else {
      const id = game.nextId++;
      truckOrderMirrorIds.set(order, id);
      nextOrders.push({
        id,
        stopId: order.stopId,
        tile: { x: order.tile.x, y: order.tile.y },
        load: order.load,
        status: order.status,
        ghostTicks: order.ghostTicks,
        waitTicks: 0,
        cargoId: null,
      });
    }
  }
  route.orders = nextOrders;

  // Unit 0 mirrors the truck cargo and counters.
  const unit = vehicle.units[0];
  unit.typeId = truck.typeId;
  unit.cargo = truck.cargo ? { typeId: truck.cargo.typeId, amount: truck.cargo.amount } : null;
  unit.ageTicks = truck.ticksActive;
  unit.mileage = Math.max(unit.mileage, truck.tripDistance);

  // Keep group membership consistent.
  if (vehicle.groupId !== null) {
    const group = fleet.groups.find((g) => g.id === vehicle!.groupId);
    if (group) {
      if (!group.routeIds.includes(route.id)) group.routeIds.push(route.id);
      if (!group.vehicleIds.includes(vehicle.id)) group.vehicleIds.push(vehicle.id);
    }
  }
  return vehicle;
}

// --- Saved fleet views (FLT-022, save v14) ---

export type SavedFleetViewAlert = 'all' | 'alert' | 'clear';
export type SavedFleetViewProfit = 'all' | 'profit' | 'loss';

// One player-saved fleet list view. Names are unique case-insensitively. Filters cover
// transport, vehicle class, status, alert, route, group and profit.
export interface SavedFleetView {
  name: string;
  transport: TransportKind | 'all';
  vehicleClass: string | 'all';
  status: VehicleStatus | 'all';
  alert: SavedFleetViewAlert;
  routeId: number | 'all';
  groupId: number | 'all';
  profit: SavedFleetViewProfit;
}

export const SAVED_FLEET_VIEW_NAME_MAX = 60;
export const MAX_SAVED_FLEET_VIEWS = 50;

export function createDefaultSavedFleetView(name = 'All vehicles'): SavedFleetView {
  return {
    name,
    transport: 'all',
    vehicleClass: 'all',
    status: 'all',
    alert: 'all',
    routeId: 'all',
    groupId: 'all',
    profit: 'all',
  };
}

interface SavedFleetViewRead {
  ok: boolean;
  view?: SavedFleetView;
  error?: string;
}

function readSavedFleetView(raw: unknown): SavedFleetViewRead {
  if (!isRecord(raw)) return { ok: false, error: 'Saved fleet view must be an object.' };
  const rawName = raw.name;
  if (typeof rawName !== 'string') {
    return { ok: false, error: 'Saved fleet view name must be a non-empty string.' };
  }
  const name = rawName.trim();
  if (name.length === 0 || name.length > SAVED_FLEET_VIEW_NAME_MAX) {
    return {
      ok: false,
      error: `Saved fleet view name must be 1 to ${SAVED_FLEET_VIEW_NAME_MAX} characters.`,
    };
  }
  if (raw.transport !== 'all' && !isTransportKind(raw.transport)) {
    return { ok: false, error: `Saved fleet view transport is not valid: ${String(raw.transport)}.` };
  }
  if (raw.status !== 'all' && !isVehicleStatus(raw.status)) {
    return { ok: false, error: `Saved fleet view status is not valid: ${String(raw.status)}.` };
  }
  if (raw.alert !== 'all' && raw.alert !== 'alert' && raw.alert !== 'clear') {
    return { ok: false, error: `Saved fleet view alert filter is not valid: ${String(raw.alert)}.` };
  }
  if (raw.profit !== 'all' && raw.profit !== 'profit' && raw.profit !== 'loss') {
    return { ok: false, error: `Saved fleet view profit filter is not valid: ${String(raw.profit)}.` };
  }
  if (raw.vehicleClass !== 'all') {
    if (
      typeof raw.vehicleClass !== 'string' ||
      raw.vehicleClass.trim().length === 0 ||
      raw.vehicleClass.trim().length > 40
    ) {
      return { ok: false, error: 'Saved fleet view class filter must be "all" or a class name.' };
    }
  }
  if (raw.routeId !== 'all' && !isPositiveInt(raw.routeId)) {
    return { ok: false, error: 'Saved fleet view route filter must be "all" or a positive integer.' };
  }
  if (raw.groupId !== 'all' && !isPositiveInt(raw.groupId)) {
    return { ok: false, error: 'Saved fleet view group filter must be "all" or a positive integer.' };
  }
  const view = createDefaultSavedFleetView(name);
  view.transport = raw.transport as SavedFleetView['transport'];
  view.status = raw.status as SavedFleetView['status'];
  view.alert = raw.alert as SavedFleetViewAlert;
  view.profit = raw.profit as SavedFleetViewProfit;
  if (raw.vehicleClass !== 'all') view.vehicleClass = (raw.vehicleClass as string).trim();
  view.routeId = raw.routeId as number | 'all';
  view.groupId = raw.groupId as number | 'all';
  return { ok: true, view };
}

// Lenient parser for UI input: unknown filter values fall back to 'all'. Returns null only
// when the name is missing, blank or too long.
export function normalizeSavedFleetView(raw: unknown): SavedFleetView | null {
  if (!isRecord(raw)) return null;
  const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (rawName.length === 0 || rawName.length > SAVED_FLEET_VIEW_NAME_MAX) return null;
  const view = createDefaultSavedFleetView(rawName);
  if (raw.transport === 'all' || isTransportKind(raw.transport)) view.transport = raw.transport;
  if (raw.status === 'all' || isVehicleStatus(raw.status)) view.status = raw.status;
  if (raw.alert === 'all' || raw.alert === 'alert' || raw.alert === 'clear') view.alert = raw.alert;
  if (raw.profit === 'all' || raw.profit === 'profit' || raw.profit === 'loss') view.profit = raw.profit;
  if (typeof raw.vehicleClass === 'string') {
    const cls = raw.vehicleClass.trim();
    if (cls.length > 0 && cls.length <= 40) view.vehicleClass = cls;
  }
  if (raw.routeId === 'all' || isPositiveInt(raw.routeId)) view.routeId = raw.routeId;
  if (raw.groupId === 'all' || isPositiveInt(raw.groupId)) view.groupId = raw.groupId;
  return view;
}

// Strict check of the saved fleet view list in a save. Returns an empty list when valid,
// otherwise one message per problem. Names must be present and unique case-insensitively.
export function validateFleetViews(raw: unknown): string[] {
  if (!Array.isArray(raw)) return ['Saved fleet views must be a list.'];
  if (raw.length > MAX_SAVED_FLEET_VIEWS) {
    return [`Saved fleet views are limited to ${MAX_SAVED_FLEET_VIEWS}.`];
  }
  const errors: string[] = [];
  const names = new Set<string>();
  raw.forEach((entry, index) => {
    const read = readSavedFleetView(entry);
    if (!read.ok || !read.view) {
      errors.push(`Saved fleet view ${index}: ${read.error ?? 'not valid.'}`);
      return;
    }
    const key = read.view.name.toLowerCase();
    if (names.has(key)) {
      errors.push(`Saved fleet view ${index} repeats name ${read.view.name}.`);
      return;
    }
    names.add(key);
  });
  return errors;
}

// Saved fleet views of a game state, in saved order. Returns [] when the field is missing.
export function getFleetViews(state: GameState): SavedFleetView[] {
  const raw: unknown = state.fleetViews;
  if (!Array.isArray(raw)) return [];
  const views: SavedFleetView[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const read = readSavedFleetView(entry);
    if (read.ok && read.view) views.push(read.view);
  }
  return views;
}

// Add a saved fleet view, or replace the view with the same name (case-insensitive).
export function saveFleetView(
  state: GameState,
  input: unknown,
): { ok: boolean; error?: string; view?: SavedFleetView; replaced?: boolean } {
  if (!isRecord(state)) return { ok: false, error: 'Game state must be an object.' };
  const read = readSavedFleetView(input);
  if (!read.ok || !read.view) return { ok: false, error: read.error ?? 'Saved fleet view is not valid.' };
  const raw: unknown = state.fleetViews;
  if (raw !== undefined && !Array.isArray(raw)) {
    return { ok: false, error: 'Saved fleet views must be a list.' };
  }
  const views = raw === undefined ? [] : (raw as unknown[]);
  const key = read.view.name.toLowerCase();
  let index = -1;
  for (let i = 0; i < views.length; i++) {
    const entry = views[i];
    if (isRecord(entry) && typeof entry.name === 'string' && entry.name.trim().toLowerCase() === key) {
      index = i;
      break;
    }
  }
  if (index === -1) {
    if (views.length >= MAX_SAVED_FLEET_VIEWS) {
      return { ok: false, error: `Saved fleet views are limited to ${MAX_SAVED_FLEET_VIEWS}.` };
    }
    views.push({ ...read.view });
    state.fleetViews = views as SavedFleetView[];
    return { ok: true, view: { ...read.view }, replaced: false };
  }
  views[index] = { ...read.view };
  state.fleetViews = views as SavedFleetView[];
  return { ok: true, view: { ...read.view }, replaced: true };
}

// Remove a saved fleet view by name (case-insensitive).
export function removeFleetView(
  state: GameState,
  name: unknown,
): { ok: boolean; error?: string; view?: SavedFleetView } {
  if (!isRecord(state)) return { ok: false, error: 'Game state must be an object.' };
  if (typeof name !== 'string' || name.trim() === '') {
    return { ok: false, error: 'Saved fleet view name must be a non-empty string.' };
  }
  const label = name.trim();
  const raw: unknown = state.fleetViews;
  if (!Array.isArray(raw)) return { ok: false, error: `Unknown saved fleet view: ${label}.` };
  const key = label.toLowerCase();
  const index = raw.findIndex(
    (entry: unknown) =>
      isRecord(entry) && typeof entry.name === 'string' && entry.name.trim().toLowerCase() === key,
  );
  if (index === -1) return { ok: false, error: `Unknown saved fleet view: ${label}.` };
  const [removed] = raw.splice(index, 1);
  return { ok: true, view: removed as SavedFleetView };
}

export function serializeFleetState(fleet: FleetState): string {
  return JSON.stringify(fleet);
}

export function parseFleetState(serialized: string, mapSize?: number): FleetState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(serialized);
  } catch {
    return null;
  }
  return validateFleetState(raw, mapSize);
}

// Checks that unknown data is a complete FleetState. Returns the data as a FleetState or null.
// When mapSize is given, every tile coordinate must be inside the map.
export function validateFleetState(data: unknown, mapSize?: number): FleetState | null {
  if (mapSize !== undefined && (!isInt(mapSize) || mapSize < 1)) return null;
  if (!isRecord(data)) return null;

  const vehiclesRaw = data.vehicles;
  const routesRaw = data.routes;
  const groupsRaw = data.groups;
  const stopsRaw = data.stops;
  const depotsRaw = data.depots;
  const cargoLotsRaw = data.cargoLots;
  if (
    !Array.isArray(vehiclesRaw) ||
    !Array.isArray(routesRaw) ||
    !Array.isArray(groupsRaw) ||
    !Array.isArray(stopsRaw) ||
    !Array.isArray(depotsRaw) ||
    !Array.isArray(cargoLotsRaw) ||
    !isValidUnlocks(data.unlocks)
  ) {
    return null;
  }

  const ids = new Set<number>();
  const claimId = (id: unknown): id is number => {
    if (!isPositiveInt(id) || ids.has(id)) return false;
    ids.add(id);
    return true;
  };

  const stopIds = new Set<number>();
  for (const raw of stopsRaw) {
    if (!isRecord(raw)) return null;
    const id = raw.id;
    if (!claimId(id)) return null;
    const tile = raw.tile;
    if (!isStopKind(raw.kind) || typeof raw.name !== 'string') return null;
    if (!isTileCoord(tile, mapSize) || !isQuarterTurn(raw.orientation)) return null;
    if (!isTileList(raw.tiles, tile, mapSize) || !isPositiveInt(raw.bays)) return null;
    if (raw.industryId !== null && !isPositiveInt(raw.industryId)) return null;
    stopIds.add(id);
  }

  for (const raw of depotsRaw) {
    if (!isRecord(raw)) return null;
    if (!claimId(raw.id)) return null;
    const tile = raw.tile;
    if (!isDepotKind(raw.kind)) return null;
    if (!isTileCoord(tile, mapSize) || !isQuarterTurn(raw.orientation)) return null;
    if (!isTileList(raw.tiles, tile, mapSize)) return null;
  }

  for (const raw of routesRaw) {
    if (!isRecord(raw)) return null;
    if (!claimId(raw.id)) return null;
    if (typeof raw.name !== 'string' || !isTransportKind(raw.transport)) return null;
    if (raw.groupId !== null && !isPositiveInt(raw.groupId)) return null;
    if (!Array.isArray(raw.orders)) return null;
    for (const order of raw.orders) {
      if (!isValidOrder(order, mapSize, claimId)) return null;
    }
  }

  for (const raw of groupsRaw) {
    if (!isRecord(raw)) return null;
    if (!claimId(raw.id)) return null;
    if (typeof raw.name !== 'string') return null;
    if (!isPositiveIdList(raw.routeIds) || !isPositiveIdList(raw.vehicleIds)) return null;
    if (raw.color !== null && !isColor(raw.color)) return null;
    if (raw.sharedOrders !== null) {
      if (!Array.isArray(raw.sharedOrders)) return null;
      for (const order of raw.sharedOrders) {
        if (!isValidOrder(order, mapSize, claimId)) return null;
      }
    }
  }

  for (const raw of vehiclesRaw) {
    if (!isRecord(raw)) return null;
    if (!claimId(raw.id)) return null;
    const units = raw.units;
    if (!Array.isArray(units) || units.length === 0) return null;
    for (const unit of units) {
      if (!isRecord(unit)) return null;
      if (!claimId(unit.id)) return null;
    }
    if (!isValidVehicleShape(raw, mapSize)) return null;
  }

  for (const raw of cargoLotsRaw) {
    if (!isRecord(raw)) return null;
    if (!claimId(raw.id)) return null;
    if (!isIdString(raw.cargoId) || !isNonNegInt(raw.amount) || !isNonNegInt(raw.ageTicks)) return null;
    if (raw.sourceId !== null && !isPositiveInt(raw.sourceId)) return null;
    if (raw.stopId !== null && !isPositiveInt(raw.stopId)) return null;
    if (raw.ownerCompanyId !== null && !isPositiveInt(raw.ownerCompanyId)) return null;
  }

  const fleet = data as unknown as FleetState;
  const vehicleIds = new Set(fleet.vehicles.map((v) => v.id));
  const routeIds = new Set(fleet.routes.map((r) => r.id));
  const groupIds = new Set(fleet.groups.map((g) => g.id));
  const routeById = new Map(fleet.routes.map((r) => [r.id, r] as const));

  for (const route of fleet.routes) {
    if (route.groupId !== null && !groupIds.has(route.groupId)) return null;
    for (const order of route.orders) {
      // Ghost and invalid orders may point at a removed stop until the grace ticks run out.
      if (order.status === 'active' && !stopIds.has(order.stopId)) return null;
    }
  }

  for (const group of fleet.groups) {
    for (const routeId of group.routeIds) if (!routeIds.has(routeId)) return null;
    for (const vehicleId of group.vehicleIds) if (!vehicleIds.has(vehicleId)) return null;
    if (group.sharedOrders !== null) {
      for (const order of group.sharedOrders) {
        if (order.status === 'active' && !stopIds.has(order.stopId)) return null;
      }
    }
  }

  for (const vehicle of fleet.vehicles) {
    if (vehicle.routeId === null) {
      if (vehicle.currentOrder !== -1) return null;
    } else {
      const route = routeById.get(vehicle.routeId);
      if (!route) return null;
      if (vehicle.currentOrder >= route.orders.length) return null;
    }
    if (vehicle.groupId !== null && !groupIds.has(vehicle.groupId)) return null;
  }

  for (const lot of fleet.cargoLots) {
    if (lot.stopId !== null && !stopIds.has(lot.stopId)) return null;
  }

  return fleet;
}

function collectFleetIds(fleet: FleetState): Set<number> {
  const ids = new Set<number>();
  for (const vehicle of fleet.vehicles) {
    ids.add(vehicle.id);
    for (const unit of vehicle.units) ids.add(unit.id);
  }
  for (const route of fleet.routes) {
    ids.add(route.id);
    for (const order of route.orders) ids.add(order.id);
  }
  for (const group of fleet.groups) {
    ids.add(group.id);
    if (group.sharedOrders !== null) {
      for (const order of group.sharedOrders) ids.add(order.id);
    }
  }
  for (const stop of fleet.stops) ids.add(stop.id);
  for (const depot of fleet.depots) ids.add(depot.id);
  for (const lot of fleet.cargoLots) ids.add(lot.id);
  return ids;
}

function isValidVehicleShape(raw: unknown, mapSize?: number): raw is VehicleState {
  if (!isRecord(raw)) return false;
  if (typeof raw.name !== 'string' || !isTransportKind(raw.transport)) return false;
  if (!isIdString(raw.typeId)) return false;
  const units = raw.units;
  if (!Array.isArray(units) || units.length === 0) return false;
  if (raw.transport !== 'train' && units.length !== 1) return false;
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    if (!isRecord(unit)) return false;
    if (!isPositiveInt(unit.id) || !isIdString(unit.typeId)) return false;
    if (typeof unit.condition !== 'number' || !Number.isFinite(unit.condition) || unit.condition < 0 || unit.condition > 1) {
      return false;
    }
    if (!isNonNegNumber(unit.mileage) || !isNonNegInt(unit.ageTicks)) return false;
    if (unit.cargo !== null && !isCargoLoad(unit.cargo)) return false;
    if (i === 0 && unit.typeId !== raw.typeId) return false;
  }
  if (raw.routeId !== null && !isPositiveInt(raw.routeId)) return false;
  if (raw.groupId !== null && !isPositiveInt(raw.groupId)) return false;
  if (!isTileCoord(raw.tile, mapSize)) return false;
  if (!isDir(raw.lastDir)) return false;
  if (!isInt(raw.currentOrder) || raw.currentOrder < -1) return false;
  const path = raw.path;
  if (!Array.isArray(path) || !path.every((p) => isTileCoord(p, mapSize))) return false;
  if (!isNonNegInt(raw.pathIndex)) return false;
  if (
    typeof raw.progress !== 'number' ||
    !Number.isFinite(raw.progress) ||
    raw.progress < 0 ||
    raw.progress >= 1
  ) {
    return false;
  }
  if (!isVehicleStatus(raw.status)) return false;
  if (!isNonNegInt(raw.dwellTicks) || !isDwellReason(raw.dwellReason)) return false;
  if (raw.status !== 'dwelling' && (raw.dwellTicks !== 0 || raw.dwellReason !== null)) return false;
  if (raw.status === 'driving') {
    if (path.length < 2 || raw.pathIndex >= path.length - 1) return false;
  } else if (path.length !== 0 || raw.pathIndex !== 0 || raw.progress !== 0) {
    return false;
  }
  if (raw.alert !== null && typeof raw.alert !== 'string') return false;
  if (!isNonNegNumber(raw.tripDistance) || !isNonNegInt(raw.tripTicks)) return false;
  if (!isNonNegInt(raw.ticksActive) || !isNonNegInt(raw.trips)) return false;
  if (!isNonNegNumber(raw.incomeTotal) || !isNonNegNumber(raw.runningCostTotal)) return false;
  return true;
}

function isValidOrder(
  raw: unknown,
  mapSize: number | undefined,
  claimId: (id: unknown) => id is number,
): raw is RouteOrder {
  if (!isRecord(raw)) return false;
  if (!claimId(raw.id)) return false;
  if (!isPositiveInt(raw.stopId)) return false;
  if (!isTileCoord(raw.tile, mapSize)) return false;
  if (!isOrderLoadRule(raw.load)) return false;
  if (raw.status !== 'active' && raw.status !== 'ghost' && raw.status !== 'invalid') return false;
  if (!isNonNegInt(raw.ghostTicks)) return false;
  if (!isNonNegInt(raw.waitTicks)) return false;
  if (raw.load === 'wait' ? raw.waitTicks <= 0 : raw.waitTicks !== 0) return false;
  if (raw.cargoId !== null && !isIdString(raw.cargoId)) return false;
  return true;
}

function isValidUnlocks(v: unknown): v is UnlockState {
  if (!isRecord(v)) return false;
  if (!Array.isArray(v.unlockedTypeIds) || !v.unlockedTypeIds.every(isIdString)) return false;
  if (!Array.isArray(v.completedContracts) || !v.completedContracts.every(isIdString)) return false;
  if (!isRecord(v.milestones)) return false;
  for (const key of Object.keys(v.milestones)) {
    if (key.length === 0 || !isNonNegNumber(v.milestones[key])) return false;
  }
  return true;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function isPositiveInt(v: unknown): v is number {
  return isInt(v) && v > 0;
}

function isNonNegInt(v: unknown): v is number {
  return isInt(v) && v >= 0;
}

function isNonNegNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isIdString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function isTileCoord(v: unknown, mapSize?: number): v is TileCoord {
  if (!isRecord(v) || !isInt(v.x) || !isInt(v.y)) return false;
  if (v.x < 0 || v.y < 0) return false;
  if (mapSize !== undefined && (v.x >= mapSize || v.y >= mapSize)) return false;
  return true;
}

function isDir(v: unknown): v is Dir {
  return isRecord(v) && isInt(v.dx) && isInt(v.dy) && Math.abs(v.dx) <= 1 && Math.abs(v.dy) <= 1;
}

function isQuarterTurn(v: unknown): v is number {
  return isInt(v) && v >= 0 && v <= 3;
}

function isColor(v: unknown): v is number {
  return isInt(v) && v >= 0 && v <= 0xffffff;
}

function isDwellReason(v: unknown): v is DwellReason {
  return v === null || v === 'dwell' || v === 'fullLoad';
}

function isCargoLoad(v: unknown): v is CargoLoad {
  return isRecord(v) && isIdString(v.typeId) && isNonNegInt(v.amount);
}

function isPositiveIdList(v: unknown): v is number[] {
  if (!Array.isArray(v)) return false;
  const seen = new Set<number>();
  for (const id of v) {
    if (!isPositiveInt(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

function isTileList(v: unknown, anchor: TileCoord, mapSize?: number): v is TileCoord[] {
  if (!Array.isArray(v) || v.length === 0) return false;
  const seen = new Set<string>();
  let hasAnchor = false;
  for (const tile of v) {
    if (!isTileCoord(tile, mapSize)) return false;
    const key = `${tile.x},${tile.y}`;
    if (seen.has(key)) return false;
    seen.add(key);
    if (tile.x === anchor.x && tile.y === anchor.y) hasAnchor = true;
  }
  return hasAnchor;
}
