import { isOrientation, type Orientation } from '../../data/orientation';
import { SETTINGS } from '../../data/settings';
import { TRUCK_TYPES } from '../../data/truckTypes';
import type { Action } from '../../contracts/sim';
import { syncFleetFromTruck } from '../fleet/state';
import type {
  ActionResult,
  GameState,
  LoadCondition,
  RoadLineMode,
  RoadLinePlan,
  TileCoord,
} from '../types';
import { createEventBus, type EventBus } from './events';
import {
  depotAt,
  hasRoad,
  industryAt,
  inBounds,
  stationAt,
  stationById,
  townBuildingAt,
} from './queries';
import type { SimContext } from './state';
import * as systems from './systems';
import {
  fundTownBuildings as fundTownBuildingsSystem,
  plantTrees as plantTreesSystem,
} from '../towns/authority';
import { tick as tickCore } from './tick';

// Actions are the only write path into simulation state for UI, render, audio and AI.
// Each action validates money, terrain and ownership (through the core check functions),
// mutates state, then emits a typed event. Failed actions return ActionResult and emit nothing.

// Number of fixed simulation ticks elapsed since the start of the game.
export function currentTick(state: GameState): number {
  return state.day * SETTINGS.ticksPerDay + state.tickInDay;
}

export type TileOwner = 'player' | 'town' | 'industry' | 'none' | 'outside';

// Who owns the structure on a tile. The player owns every road, depot and truck stop.
// Town buildings and industries belong to other owners and cannot be bulldozed.
export function tileOwner(ctx: SimContext, x: number, y: number): TileOwner {
  if (!inBounds(ctx, x, y)) return 'outside';
  if (townBuildingAt(ctx, x, y)) return 'town';
  if (industryAt(ctx, x, y)) return 'industry';
  if (hasRoad(ctx, x, y) || depotAt(ctx, x, y) || stationAt(ctx, x, y)) return 'player';
  return 'none';
}

// The slice of the Simulation facade that createActions needs. The live Simulation class
// satisfies this through its public state and version accessors.
export interface SimulationHost {
  state: GameState;
  roadVersion: number;
  structureVersion: number;
  graphVersion: number;
}

export interface GameActionPayloads {
  buildRoad: { x: number; y: number };
  buildRoadLine: { from: TileCoord; to: TileCoord };
  removeRoad: { x: number; y: number };
  removeRoadLine: { from: TileCoord; to: TileCoord };
  buildDepot: { x: number; y: number; orientation?: Orientation };
  buildStation: { x: number; y: number; orientation?: Orientation };
  bulldoze: { x: number; y: number };
  buyTruck: { x: number; y: number; typeId?: string };
  addOrderAt: { x: number; y: number };
  removeOrder: { index: number };
  moveOrder: { index: number; dir: -1 | 1 };
  setOrderLoad: { index: number; load: LoadCondition };
  toggleOrderLoad: { index: number };
  clearOrders: undefined;
}

export type GameActionType = keyof GameActionPayloads;

export type GameActionFor<K extends GameActionType> = GameActionPayloads[K] extends undefined
  ? { type: K; payload?: undefined }
  : { type: K; payload: GameActionPayloads[K] };

export type GameAction = { [K in GameActionType]: GameActionFor<K> }[GameActionType];

export interface SimActions {
  readonly events: EventBus;

  checkRoad(x: number, y: number): ActionResult;
  checkRoadLine(from: TileCoord, to: TileCoord, mode: RoadLineMode): RoadLinePlan;
  checkDepot(x: number, y: number): ActionResult;
  checkStation(x: number, y: number): ActionResult;
  checkBuyTruck(x: number, y: number, typeId?: string): ActionResult;

  buildRoadLine(from: TileCoord, to: TileCoord): ActionResult;
  removeRoadLine(from: TileCoord, to: TileCoord): ActionResult;
  buildRoad(x: number, y: number): ActionResult;
  removeRoad(x: number, y: number): ActionResult;
  buildDepot(x: number, y: number, orientation?: Orientation): ActionResult;
  buildStation(x: number, y: number, orientation?: Orientation): ActionResult;
  bulldoze(x: number, y: number): ActionResult;
  buyTruck(x: number, y: number, typeId?: string): ActionResult;
  addOrderAt(x: number, y: number): ActionResult;
  removeOrder(index: number): ActionResult;
  moveOrder(index: number, dir: -1 | 1): ActionResult;
  setOrderLoad(index: number, load: LoadCondition): ActionResult;
  toggleOrderLoad(index: number): ActionResult;
  clearOrders(): ActionResult;
  plantTrees(townId: number): ActionResult;
  fundTownBuildings(townId: number): ActionResult;

  // Advance one fixed tick and emit delivery events for cargo paid in that tick.
  tick(): void;
  // Run a typed or contract-shaped action object through the same handlers.
  dispatch(action: GameAction | Action): ActionResult;
}

function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

function copyTiles(tiles: readonly TileCoord[]): TileCoord[] {
  return tiles.map(copyTile);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isTileCoord(value: unknown): value is TileCoord {
  return isRecord(value) && isInt(value.x) && isInt(value.y);
}

function invalidCoords(): ActionResult {
  return { ok: false, error: 'Invalid tile coordinates.' };
}

function isKnownTruckType(typeId: unknown): typeId is string {
  return typeof typeId === 'string' && TRUCK_TYPES.some((type) => type.id === typeId);
}

function unknownTruckType(typeId: unknown): ActionResult {
  return { ok: false, error: `Unknown truck type: ${String(typeId)}.` };
}

function isSimContext(source: SimContext | SimulationHost): source is SimContext {
  return 'compVersion' in source && 'comps' in source;
}

// Adapt the public Simulation facade to SimContext. State and version accessors stay proxied
// so actions and Simulation see the same data. The component cache stays local to this adapter.
function contextFromHost(host: SimulationHost): SimContext {
  return {
    get state() {
      return host.state;
    },
    set state(value: GameState) {
      host.state = value;
    },
    get roadVersion() {
      return host.roadVersion;
    },
    set roadVersion(value: number) {
      host.roadVersion = value;
    },
    get structureVersion() {
      return host.structureVersion;
    },
    set structureVersion(value: number) {
      host.structureVersion = value;
    },
    get graphVersion() {
      return host.graphVersion;
    },
    set graphVersion(value: number) {
      host.graphVersion = value;
    },
    compVersion: -1,
    comps: new Int32Array(0),
  };
}

interface TruckDeliverySnapshot {
  truckId: number;
  trips: number;
  incomeTotal: number;
  cargoTypeId: string;
  cargoAmount: number;
  orderId: number | null;
  stopId: number | null;
  orderTile: TileCoord | null;
  industryId: number | null;
  stationTile: TileCoord | null;
}

// Capture what the truck carries and where it is headed before a tick or action, so a paid
// delivery can be detected from the post-step counters. Core payDelivery keeps its rule.
function snapshotDelivery(ctx: SimContext): TruckDeliverySnapshot | null {
  const t = ctx.state.truck;
  if (!t || !t.cargo || t.cargo.amount <= 0) return null;
  const order = t.currentOrder >= 0 ? t.orders[t.currentOrder] : null;
  const station = order && order.status === 'active' ? stationById(ctx, order.stopId) : null;
  return {
    truckId: t.id,
    trips: t.trips,
    incomeTotal: t.incomeTotal,
    cargoTypeId: t.cargo.typeId,
    cargoAmount: t.cargo.amount,
    orderId: order ? order.id : null,
    stopId: order ? order.stopId : null,
    orderTile: order ? copyTile(order.tile) : null,
    industryId: station ? station.industryId : null,
    stationTile: station ? copyTile(station.tile) : null,
  };
}

function deliveredAmount(
  before: TruckDeliverySnapshot,
  cargo: { typeId: string; amount: number } | null,
): number {
  let amount = before.cargoAmount;
  // A partial unload leaves the same cargo type with the remainder on board.
  if (cargo && cargo.typeId === before.cargoTypeId && cargo.amount < before.cargoAmount) {
    amount = before.cargoAmount - cargo.amount;
  }
  return Math.max(0, Math.floor(amount + 1e-9));
}

function emitDetectedDelivery(
  ctx: SimContext,
  events: EventBus,
  before: TruckDeliverySnapshot | null,
): void {
  if (!before) return;
  const t = ctx.state.truck;
  if (!t || t.id !== before.truckId || t.trips <= before.trips) return;
  const payment = t.incomeTotal - before.incomeTotal;
  const amount = deliveredAmount(before, t.cargo);
  if (payment <= 0 || amount <= 0) return;

  // Prefer the post-step order and stop when present. An action can create the order that
  // triggers an immediate delivery at the tile where the truck already stands.
  const order = t.currentOrder >= 0 ? t.orders[t.currentOrder] : null;
  const station = order && order.status === 'active' ? stationById(ctx, order.stopId) : null;
  events.emit(
    'deliveryPaid',
    {
      vehicleId: t.id,
      vehicleTypeId: t.typeId,
      cargoTypeId: before.cargoTypeId,
      amount,
      payment,
      money: ctx.state.money,
      day: ctx.state.day,
      orderId: order ? order.id : before.orderId,
      stopId: order ? order.stopId : before.stopId,
      industryId: station ? station.industryId : before.industryId,
      tile:
        station !== null
          ? copyTile(station.tile)
          : before.stationTile ?? before.orderTile ?? copyTile(t.tile),
    },
    currentTick(ctx.state),
  );
}

// Advance one fixed tick and emit typed events for events that happen inside the core tick.
export function tickWithEvents(ctx: SimContext, events: EventBus): void {
  const before = snapshotDelivery(ctx);
  tickCore(ctx);
  emitDetectedDelivery(ctx, events, before);
}

export function createActions(
  source: SimContext | SimulationHost,
  events: EventBus = createEventBus(),
): SimActions {
  const ctx: SimContext = isSimContext(source) ? source : contextFromHost(source);
  const now = (): number => currentTick(ctx.state);
  const sync = (): void => {
    syncFleetFromTruck(ctx.state);
  };
  const finish = (before: TruckDeliverySnapshot | null): void =>
    emitDetectedDelivery(ctx, events, before);

  const buildRoadLine = (from: TileCoord, to: TileCoord): ActionResult => {
    if (!isTileCoord(from) || !isTileCoord(to)) return invalidCoords();
    const before = snapshotDelivery(ctx);
    const beforeMoney = ctx.state.money;
    const result = systems.buildRoadLine(ctx, from, to);
    if (!result.ok) return result;
    sync();
    events.emit(
      'roadBuilt',
      {
        tiles: copyTiles(systems.roadLineTiles(from, to)),
        cost: beforeMoney - ctx.state.money,
        money: ctx.state.money,
      },
      now(),
    );
    finish(before);
    return result;
  };

  const removeRoadLine = (from: TileCoord, to: TileCoord): ActionResult => {
    if (!isTileCoord(from) || !isTileCoord(to)) return invalidCoords();
    const before = snapshotDelivery(ctx);
    const removedTiles = copyTiles(
      systems.roadLineTiles(from, to).filter((tile) => hasRoad(ctx, tile.x, tile.y)),
    );
    const result = systems.removeRoadLine(ctx, from, to);
    if (!result.ok) return result;
    sync();
    events.emit('roadRemoved', { tiles: removedTiles }, now());
    finish(before);
    return result;
  };

  const buildRoad = (x: number, y: number): ActionResult => {
    if (!isInt(x) || !isInt(y)) return invalidCoords();
    return buildRoadLine({ x, y }, { x, y });
  };

  const removeRoad = (x: number, y: number): ActionResult => {
    if (!isInt(x) || !isInt(y)) return invalidCoords();
    return removeRoadLine({ x, y }, { x, y });
  };

  const buildDepot = (x: number, y: number, orientation?: Orientation): ActionResult => {
    if (!isInt(x) || !isInt(y)) return invalidCoords();
    const resolvedOrientation = orientation === undefined ? 0 : orientation;
    if (!isOrientation(resolvedOrientation)) {
      return { ok: false, error: 'Invalid orientation.' };
    }
    const before = snapshotDelivery(ctx);
    const beforeMoney = ctx.state.money;
    const result = systems.buildDepot(ctx, x, y, resolvedOrientation);
    if (!result.ok) return result;
    sync();
    const depot = depotAt(ctx, x, y);
    if (depot) {
      events.emit(
        'depotBuilt',
        {
          depotId: depot.id,
          tile: copyTile(depot.tile),
          orientation: depot.orientation,
          cost: beforeMoney - ctx.state.money,
          money: ctx.state.money,
        },
        now(),
      );
    }
    finish(before);
    return result;
  };

  const buildStation = (x: number, y: number, orientation?: Orientation): ActionResult => {
    if (!isInt(x) || !isInt(y)) return invalidCoords();
    const resolvedOrientation = orientation === undefined ? 0 : orientation;
    if (!isOrientation(resolvedOrientation)) {
      return { ok: false, error: 'Invalid orientation.' };
    }
    const before = snapshotDelivery(ctx);
    const beforeMoney = ctx.state.money;
    const result = systems.buildStation(ctx, x, y, resolvedOrientation);
    if (!result.ok) return result;
    sync();
    const station = stationAt(ctx, x, y);
    if (station) {
      events.emit(
        'stationBuilt',
        {
          stationId: station.id,
          tile: copyTile(station.tile),
          orientation: station.orientation,
          industryId: station.industryId,
          cost: beforeMoney - ctx.state.money,
          money: ctx.state.money,
        },
        now(),
      );
    }
    finish(before);
    return result;
  };

  const bulldoze = (x: number, y: number): ActionResult => {
    if (!isInt(x) || !isInt(y)) return invalidCoords();
    const owner = tileOwner(ctx, x, y);
    if (owner === 'town') return { ok: false, error: 'Town buildings cannot be bulldozed.' };
    if (owner === 'industry') return { ok: false, error: 'Industries cannot be bulldozed.' };

    const before = snapshotDelivery(ctx);
    const road = owner === 'player' && hasRoad(ctx, x, y);
    const depot = owner === 'player' && !road ? depotAt(ctx, x, y) : null;
    const station = owner === 'player' && !road && !depot ? stationAt(ctx, x, y) : null;
    const result = systems.bulldoze(ctx, x, y);
    if (!result.ok) return result;
    sync();

    if (road) {
      events.emit('roadRemoved', { tiles: [{ x, y }] }, now());
    } else if (depot) {
      events.emit(
        'depotBulldozed',
        {
          depotId: depot.id,
          tile: copyTile(depot.tile),
          orientation: depot.orientation,
        },
        now(),
      );
    } else if (station) {
      events.emit(
        'stationBulldozed',
        {
          stationId: station.id,
          tile: copyTile(station.tile),
          orientation: station.orientation,
          industryId: station.industryId,
        },
        now(),
      );
    }
    finish(before);
    return result;
  };

  const buyTruck = (x: number, y: number, typeId?: string): ActionResult => {
    if (!isInt(x) || !isInt(y)) return invalidCoords();
    if (typeId !== undefined && !isKnownTruckType(typeId)) return unknownTruckType(typeId);
    const before = snapshotDelivery(ctx);
    const beforeMoney = ctx.state.money;
    const result = systems.buyTruck(ctx, x, y, typeId);
    if (!result.ok) return result;
    sync();
    const truck = ctx.state.truck;
    if (truck) {
      events.emit(
        'vehicleBought',
        {
          vehicleId: truck.id,
          name: truck.name,
          vehicleTypeId: truck.typeId,
          tile: copyTile(truck.tile),
          cost: beforeMoney - ctx.state.money,
          money: ctx.state.money,
        },
        now(),
      );
    }
    finish(before);
    return result;
  };

  const addOrderAt = (x: number, y: number): ActionResult => {
    if (!isInt(x) || !isInt(y)) return invalidCoords();
    const before = snapshotDelivery(ctx);
    const result = systems.addOrderAt(ctx, x, y);
    if (!result.ok) return result;
    sync();
    const truck = ctx.state.truck;
    const order =
      truck && truck.orders.length > 0 ? truck.orders[truck.orders.length - 1] : null;
    if (truck && order) {
      events.emit(
        'orderAdded',
        {
          orderId: order.id,
          stopId: order.stopId,
          tile: copyTile(order.tile),
          index: truck.orders.length - 1,
          load: order.load,
        },
        now(),
      );
    }
    finish(before);
    return result;
  };

  const removeOrder = (index: number): ActionResult => {
    const beforeOrder = ctx.state.truck;
    const order =
      beforeOrder && isInt(index) ? beforeOrder.orders[index] ?? null : null;
    const before = snapshotDelivery(ctx);
    const result = systems.removeOrder(ctx, index);
    if (!result.ok) return result;
    sync();
    if (order) {
      events.emit(
        'orderRemoved',
        {
          orderId: order.id,
          stopId: order.stopId,
          tile: copyTile(order.tile),
          index,
        },
        now(),
      );
    }
    finish(before);
    return result;
  };

  const moveOrder = (index: number, dir: -1 | 1): ActionResult => {
    if (dir !== -1 && dir !== 1) {
      return { ok: false, error: 'Cannot move this order.' };
    }
    const beforeOrder = ctx.state.truck;
    const order =
      beforeOrder && isInt(index) ? beforeOrder.orders[index] ?? null : null;
    const before = snapshotDelivery(ctx);
    const result = systems.moveOrder(ctx, index, dir);
    if (!result.ok) return result;
    sync();
    if (order) {
      events.emit(
        'orderMoved',
        {
          orderId: order.id,
          stopId: order.stopId,
          from: index,
          to: index + dir,
        },
        now(),
      );
    }
    finish(before);
    return result;
  };

  const emitOrderLoad = (index: number): void => {
    const order = ctx.state.truck?.orders[index];
    if (!order) return;
    events.emit(
      'orderLoadChanged',
      {
        orderId: order.id,
        stopId: order.stopId,
        index,
        load: order.load,
      },
      now(),
    );
  };

  const setOrderLoad = (index: number, load: LoadCondition): ActionResult => {
    const before = snapshotDelivery(ctx);
    const result = systems.setOrderLoad(ctx, index, load);
    if (!result.ok) return result;
    sync();
    emitOrderLoad(index);
    finish(before);
    return result;
  };

  const toggleOrderLoad = (index: number): ActionResult => {
    const before = snapshotDelivery(ctx);
    const result = systems.toggleOrderLoad(ctx, index);
    if (!result.ok) return result;
    sync();
    emitOrderLoad(index);
    finish(before);
    return result;
  };

  const clearOrders = (): ActionResult => {
    const truck = ctx.state.truck;
    if (!truck) return { ok: true };
    const before = snapshotDelivery(ctx);
    const count = truck.orders.length;
    systems.clearOrders(ctx);
    sync();
    if (count > 0) events.emit('ordersCleared', { count }, now());
    finish(before);
    return { ok: true };
  };

  const checkTownAction = (townId: number): ActionResult | null => {
    if (!isInt(townId) || townId < 1) {
      return { ok: false, error: 'Town id must be a positive integer.' };
    }
    if (!Array.isArray(ctx.state.towns) || !ctx.state.towns.some((town) => town.id === townId)) {
      return { ok: false, error: `Unknown town: ${townId}.` };
    }
    return null;
  };

  // TWN-015: local authority actions go through the action seam. They spend money, book a
  // ledger expense, update authority or funded days, add town news and fail cleanly when
  // money is short.
  const plantTrees = (townId: number): ActionResult => {
    const invalid = checkTownAction(townId);
    if (invalid) return invalid;
    return plantTreesSystem(ctx.state, townId);
  };

  const fundTownBuildings = (townId: number): ActionResult => {
    const invalid = checkTownAction(townId);
    if (invalid) return invalid;
    return fundTownBuildingsSystem(ctx.state, townId);
  };

  const invalidPayload = (type: string): ActionResult => ({
    ok: false,
    error: `Invalid payload for action: ${type}.`,
  });

  const dispatch = (action: GameAction | Action): ActionResult => {
    const raw: unknown = action;
    if (!isRecord(raw) || typeof raw.type !== 'string') {
      return { ok: false, error: 'Unknown action.' };
    }
    const type = raw.type;
    const payload = raw.payload;

    switch (type) {
      case 'buildRoad': {
        if (!isTileCoord(payload)) return invalidPayload(type);
        return buildRoad(payload.x, payload.y);
      }
      case 'buildRoadLine': {
        if (!isRecord(payload) || !isTileCoord(payload.from) || !isTileCoord(payload.to)) {
          return invalidPayload(type);
        }
        return buildRoadLine(payload.from, payload.to);
      }
      case 'removeRoad': {
        if (!isTileCoord(payload)) return invalidPayload(type);
        return removeRoad(payload.x, payload.y);
      }
      case 'removeRoadLine': {
        if (!isRecord(payload) || !isTileCoord(payload.from) || !isTileCoord(payload.to)) {
          return invalidPayload(type);
        }
        return removeRoadLine(payload.from, payload.to);
      }
      case 'buildDepot': {
        if (!isRecord(payload) || !isInt(payload.x) || !isInt(payload.y)) {
          return invalidPayload(type);
        }
        const orientation = payload.orientation;
        if (orientation !== undefined && !isOrientation(orientation)) return invalidPayload(type);
        return buildDepot(payload.x, payload.y, orientation);
      }
      case 'buildStation': {
        if (!isRecord(payload) || !isInt(payload.x) || !isInt(payload.y)) {
          return invalidPayload(type);
        }
        const orientation = payload.orientation;
        if (orientation !== undefined && !isOrientation(orientation)) return invalidPayload(type);
        return buildStation(payload.x, payload.y, orientation);
      }
      case 'bulldoze': {
        if (!isTileCoord(payload)) return invalidPayload(type);
        return bulldoze(payload.x, payload.y);
      }
      case 'buyTruck': {
        if (!isRecord(payload) || !isInt(payload.x) || !isInt(payload.y)) {
          return invalidPayload(type);
        }
        const typeId = payload.typeId;
        if (typeId !== undefined && (typeof typeId !== 'string' || typeId.length === 0)) {
          return invalidPayload(type);
        }
        return buyTruck(payload.x, payload.y, typeId);
      }
      case 'addOrderAt': {
        if (!isTileCoord(payload)) return invalidPayload(type);
        return addOrderAt(payload.x, payload.y);
      }
      case 'removeOrder': {
        if (!isRecord(payload) || !isInt(payload.index)) return invalidPayload(type);
        return removeOrder(payload.index);
      }
      case 'moveOrder': {
        if (!isRecord(payload) || !isInt(payload.index)) return invalidPayload(type);
        const dir = payload.dir;
        if (dir !== -1 && dir !== 1) return invalidPayload(type);
        return moveOrder(payload.index, dir);
      }
      case 'setOrderLoad': {
        if (!isRecord(payload) || !isInt(payload.index)) return invalidPayload(type);
        const load = payload.load;
        if (load !== 'load' && load !== 'full') return invalidPayload(type);
        return setOrderLoad(payload.index, load);
      }
      case 'toggleOrderLoad': {
        if (!isRecord(payload) || !isInt(payload.index)) return invalidPayload(type);
        return toggleOrderLoad(payload.index);
      }
      case 'clearOrders':
        return clearOrders();
      case 'plantTrees': {
        if (!isRecord(payload) || !isInt(payload.townId)) return invalidPayload(type);
        return plantTrees(payload.townId);
      }
      case 'fundTownBuildings': {
        if (!isRecord(payload) || !isInt(payload.townId)) return invalidPayload(type);
        return fundTownBuildings(payload.townId);
      }
      default:
        return { ok: false, error: `Unknown action: ${type}.` };
    }
  };

  return {
    events,
    checkRoad(x: number, y: number): ActionResult {
      if (!isInt(x) || !isInt(y)) return invalidCoords();
      return systems.checkRoad(ctx, x, y);
    },
    checkRoadLine(from: TileCoord, to: TileCoord, mode: RoadLineMode): RoadLinePlan {
      if (!isTileCoord(from) || !isTileCoord(to)) {
        return { ok: false, error: 'Invalid tile coordinates.', tiles: [], cost: 0 };
      }
      if (mode !== 'build' && mode !== 'remove') {
        return { ok: false, error: 'Invalid road line mode.', tiles: [], cost: 0 };
      }
      return systems.checkRoadLine(ctx, from, to, mode);
    },
    checkDepot(x: number, y: number): ActionResult {
      if (!isInt(x) || !isInt(y)) return invalidCoords();
      return systems.checkDepot(ctx, x, y);
    },
    checkStation(x: number, y: number): ActionResult {
      if (!isInt(x) || !isInt(y)) return invalidCoords();
      return systems.checkStation(ctx, x, y);
    },
    checkBuyTruck(x: number, y: number, typeId?: string): ActionResult {
      if (!isInt(x) || !isInt(y)) return invalidCoords();
      if (typeId !== undefined && !isKnownTruckType(typeId)) return unknownTruckType(typeId);
      return systems.checkBuyTruck(ctx, x, y, typeId);
    },
    buildRoadLine,
    removeRoadLine,
    buildRoad,
    removeRoad,
    buildDepot,
    buildStation,
    bulldoze,
    buyTruck,
    addOrderAt,
    removeOrder,
    moveOrder,
    setOrderLoad,
    toggleOrderLoad,
    clearOrders,
    plantTrees,
    fundTownBuildings,
    tick: () => tickWithEvents(ctx, events),
    dispatch,
  };
}
