import { describe, expect, test } from 'bun:test';
import type { SimEvent } from '../../../src/contracts/sim';
import { COSTS } from '../../../src/data/costs';
import { getIndustryType, type IndustryType } from '../../../src/data/industries';
import { SETTINGS } from '../../../src/data/settings';
import { getTruckType } from '../../../src/data/truckTypes';
import { createActions, currentTick, tileOwner } from '../../../src/sim/core/actions';
import { createEventBus, recordEvents, type GameEvent } from '../../../src/sim/core/events';
import * as queries from '../../../src/sim/core/queries';
import { createNewGameState, createSimContext, type SimContext } from '../../../src/sim/core/state';
import { Simulation } from '../../../src/sim/simulation';
import type { IndustryState, TileCoord } from '../../../src/sim/types';

const SEED = 31337;

function isFreeLand(ctx: SimContext, x: number, y: number): boolean {
  if (!queries.inBounds(ctx, x, y)) return false;
  const i = queries.indexOf(ctx, x, y);
  if (ctx.state.heights[i] <= 0) return false;
  if (ctx.state.roads[i]) return false;
  if (
    queries.industryAt(ctx, x, y) ||
    queries.depotAt(ctx, x, y) ||
    queries.stationAt(ctx, x, y)
  ) {
    return false;
  }
  if (queries.townBuildingAt(ctx, x, y)) return false;
  return true;
}

function findFreeTile(ctx: SimContext): TileCoord {
  for (let y = 0; y < ctx.state.mapSize; y++) {
    for (let x = 0; x < ctx.state.mapSize; x++) {
      if (isFreeLand(ctx, x, y)) return { x, y };
    }
  }
  throw new Error('No free tile found');
}

function findFreeTileOnSim(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.state.mapSize; y++) {
    for (let x = 0; x < sim.state.mapSize; x++) {
      const i = sim.index(x, y);
      if (sim.state.heights[i] <= 0 || sim.state.roads[i]) continue;
      if (
        sim.industryAt(x, y) ||
        sim.depotAt(x, y) ||
        sim.stationAt(x, y) ||
        sim.townBuildingAt(x, y)
      ) {
        continue;
      }
      return { x, y };
    }
  }
  throw new Error('No free tile found on Simulation');
}

function findWaterTile(ctx: SimContext): TileCoord {
  for (let y = 0; y < ctx.state.mapSize; y++) {
    for (let x = 0; x < ctx.state.mapSize; x++) {
      if (queries.isWater(ctx, x, y)) return { x, y };
    }
  }
  throw new Error('No water tile found');
}

function findSpotWithNorth(ctx: SimContext): { tile: TileCoord; north: TileCoord } {
  for (let y = 1; y < ctx.state.mapSize; y++) {
    for (let x = 0; x < ctx.state.mapSize; x++) {
      if (!isFreeLand(ctx, x, y) || !isFreeLand(ctx, x, y - 1)) continue;
      return { tile: { x, y }, north: { x, y: y - 1 } };
    }
  }
  throw new Error('No free spot with a free north tile found');
}

function findFreeRun(ctx: SimContext, length: number): TileCoord[] {
  for (let y = 0; y < ctx.state.mapSize; y++) {
    for (let x = 0; x + length <= ctx.state.mapSize; x++) {
      const run: TileCoord[] = [];
      let ok = true;
      for (let k = 0; k < length; k++) {
        if (!isFreeLand(ctx, x + k, y)) {
          ok = false;
          break;
        }
        run.push({ x: x + k, y });
      }
      if (ok) return run;
    }
  }
  throw new Error('No free land run found');
}

interface StopSpot {
  stationTile: TileCoord;
  entry: TileCoord;
  industry: IndustryState;
  type: IndustryType;
}

function findStopSpots(ctx: SimContext): StopSpot[] {
  const spots: StopSpot[] = [];
  for (let y = 1; y < ctx.state.mapSize; y++) {
    for (let x = 0; x < ctx.state.mapSize; x++) {
      if (!isFreeLand(ctx, x, y) || !isFreeLand(ctx, x, y - 1)) continue;
      const industry = queries.adjacentIndustry(ctx, x, y);
      if (!industry) continue;
      spots.push({
        stationTile: { x, y },
        entry: { x, y: y - 1 },
        industry,
        type: getIndustryType(industry.typeId),
      });
    }
  }
  return spots;
}

function findStopSpot(ctx: SimContext): StopSpot {
  const spot = findStopSpots(ctx)[0];
  if (!spot) throw new Error('No stop spot found');
  return spot;
}

function buildFreeGrid(ctx: SimContext): Uint8Array {
  const size = ctx.state.mapSize;
  const free = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (isFreeLand(ctx, x, y)) free[y * size + x] = 1;
    }
  }
  return free;
}

function findRoadPath(
  size: number,
  free: Uint8Array,
  from: TileCoord,
  to: TileCoord,
  blocked: Set<number>,
): TileCoord[] | null {
  const start = from.y * size + from.x;
  const goal = to.y * size + to.x;
  if (blocked.has(start) || blocked.has(goal)) return null;
  if (free[start] !== 1 || free[goal] !== 1) return null;

  const prev = new Int32Array(size * size).fill(-1);
  const queue = new Int32Array(size * size);
  let head = 0;
  let tail = 0;
  prev[start] = start;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === goal) break;
    const cx = cur % size;
    const cy = (cur / size) | 0;
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const ni = ny * size + nx;
      if (free[ni] !== 1 || blocked.has(ni) || prev[ni] !== -1) continue;
      prev[ni] = cur;
      queue[tail++] = ni;
    }
  }
  if (prev[goal] === -1) return null;

  const path: TileCoord[] = [];
  let cur = goal;
  for (;;) {
    path.push({ x: cur % size, y: (cur / size) | 0 });
    if (cur === start) break;
    cur = prev[cur];
  }
  return path.reverse();
}

function findDeliveryPair(ctx: SimContext): {
  producer: StopSpot;
  buyer: StopSpot;
  road: TileCoord[];
} {
  const spots = findStopSpots(ctx);
  const size = ctx.state.mapSize;
  const free = buildFreeGrid(ctx);
  let best: { producer: StopSpot; buyer: StopSpot; road: TileCoord[] } | null = null;
  for (const producer of spots) {
    if (producer.type.kind !== 'producer' || !producer.type.outputCargoId) continue;
    for (const buyer of spots) {
      if (buyer.industry.id === producer.industry.id) continue;
      if (buyer.type.inputCargoId !== producer.type.outputCargoId) continue;
      const blocked = new Set<number>([
        producer.stationTile.y * size + producer.stationTile.x,
        buyer.stationTile.y * size + buyer.stationTile.x,
      ]);
      const road = findRoadPath(size, free, producer.entry, buyer.entry, blocked);
      if (!road) continue;
      if (!best || road.length < best.road.length) best = { producer, buyer, road };
    }
  }
  if (!best) throw new Error('No producer and buyer connected by land were found');
  return best;
}

describe('FND-004 actions and events API', () => {
  test('buildRoad and removeRoad validate terrain and money and emit immutable events', () => {
    const ctx = createSimContext(createNewGameState(SEED));
    const actions = createActions(ctx);
    const record = recordEvents(actions.events);
    const free = findFreeTile(ctx);
    const beforeMoney = ctx.state.money;

    expect(actions.buildRoad(free.x, free.y)).toEqual({ ok: true });
    expect(queries.hasRoad(ctx, free.x, free.y)).toBe(true);
    expect(ctx.state.money).toBe(beforeMoney - COSTS.roadPerTile);
    expect(record.events.length).toBe(1);

    const built = record.events[0];
    expect(built.type).toBe('roadBuilt');
    if (built.type !== 'roadBuilt') return;
    expect(built.payload.tiles).toEqual([free]);
    expect(built.payload.cost).toBe(COSTS.roadPerTile);
    expect(built.payload.money).toBe(ctx.state.money);
    expect(built.tick).toBe(currentTick(ctx.state));
    expect(built.sequence).toBe(1);
    expect(Object.isFrozen(built)).toBe(true);
    expect(Object.isFrozen(built.payload)).toBe(true);
    expect(Object.isFrozen(built.payload.tiles)).toBe(true);
    expect(Object.isFrozen(built.payload.tiles[0])).toBe(true);
    expect(() => {
      (built.payload.tiles[0] as { x: number }).x = -1;
    }).toThrow();
    const asContract: SimEvent = built;
    expect(asContract.type).toBe('roadBuilt');

    // Terrain and occupancy validation.
    const water = findWaterTile(ctx);
    expect(actions.buildRoad(water.x, water.y)).toEqual({
      ok: false,
      error: 'Cannot build on water.',
    });
    expect(actions.buildRoad(free.x, free.y)).toEqual({
      ok: false,
      error: 'There is already a road here.',
    });
    expect(actions.buildRoad(-1, 0)).toEqual({ ok: false, error: 'Outside the map.' });
    expect(record.events.length).toBe(1);

    // Money validation.
    const freeAgain = findFreeTile(ctx);
    ctx.state.money = COSTS.roadPerTile - 1;
    expect(actions.buildRoad(freeAgain.x, freeAgain.y)).toEqual({
      ok: false,
      error: 'Not enough money for a road tile.',
    });
    expect(record.events.length).toBe(1);
    ctx.state.money = beforeMoney;

    expect(actions.removeRoad(free.x, free.y)).toEqual({ ok: true });
    expect(queries.hasRoad(ctx, free.x, free.y)).toBe(false);
    expect(record.events.length).toBe(2);
    const removed = record.events[1];
    expect(removed.type).toBe('roadRemoved');
    if (removed.type === 'roadRemoved') {
      expect(removed.payload.tiles).toEqual([free]);
    }
    expect(actions.removeRoad(free.x, free.y).ok).toBe(false);
    expect(record.events.length).toBe(2);
  });

  test('buildRoadLine emits one event for the whole line and dispatch validates action payloads', () => {
    const ctx = createSimContext(createNewGameState(SEED));
    const actions = createActions(ctx);
    const record = recordEvents(actions.events);
    const run = findFreeRun(ctx, 4);

    expect(
      actions.dispatch({
        type: 'buildRoadLine',
        payload: { from: run[0], to: run[3] },
      }),
    ).toEqual({ ok: true });
    expect(run.every((tile) => queries.hasRoad(ctx, tile.x, tile.y))).toBe(true);
    expect(record.events.length).toBe(1);
    const built = record.events[0];
    expect(built.type).toBe('roadBuilt');
    if (built.type === 'roadBuilt') {
      expect(built.payload.tiles).toEqual(run);
      expect(built.payload.cost).toBe(run.length * COSTS.roadPerTile);
    }

    expect(
      actions.dispatch({
        type: 'removeRoadLine',
        payload: { from: run[0], to: run[3] },
      }),
    ).toEqual({ ok: true });
    expect(run.every((tile) => !queries.hasRoad(ctx, tile.x, tile.y))).toBe(true);
    expect(record.events.length).toBe(2);
    expect(record.events[1].type).toBe('roadRemoved');

    const before = record.events.length;
    expect(actions.dispatch({ type: 'unknownAction', payload: {} })).toEqual({
      ok: false,
      error: 'Unknown action: unknownAction.',
    });
    expect(
      actions.dispatch({
        type: 'buildRoad',
        payload: { x: 1.5, y: 2 },
      }),
    ).toEqual({ ok: false, error: 'Invalid payload for action: buildRoad.' });
    expect(
      actions.dispatch({
        type: 'buildDepot',
        payload: { x: 1, y: 2, orientation: 9 },
      } as never),
    ).toEqual({ ok: false, error: 'Invalid payload for action: buildDepot.' });
    expect(
      actions.dispatch({ type: 'moveOrder', payload: { index: 0, dir: 2 } } as never),
    ).toEqual({ ok: false, error: 'Invalid payload for action: moveOrder.' });
    expect(actions.dispatch(null as unknown as { type: string })).toEqual({
      ok: false,
      error: 'Unknown action.',
    });
    expect(record.events.length).toBe(before);
  });

  test('buyTruck validates money and location and emits vehicleBought', () => {
    const ctx = createSimContext(createNewGameState(SEED));
    const actions = createActions(ctx);
    const record = recordEvents(actions.events);
    const free = findFreeTile(ctx);

    expect(actions.buyTruck(free.x, free.y)).toEqual({
      ok: false,
      error: 'Buy a truck on a road tile or at a connected depot.',
    });
    expect(record.events.length).toBe(0);

    expect(actions.buildRoad(free.x, free.y).ok).toBe(true);
    // Unknown truck types return ActionResult errors instead of throwing.
    expect(actions.buyTruck(free.x, free.y, 'no_such_truck')).toEqual({
      ok: false,
      error: 'Unknown truck type: no_such_truck.',
    });
    expect(actions.checkBuyTruck(free.x, free.y, 'no_such_truck')).toEqual({
      ok: false,
      error: 'Unknown truck type: no_such_truck.',
    });
    expect(
      actions.dispatch({
        type: 'buyTruck',
        payload: { x: free.x, y: free.y, typeId: 'no_such_truck' },
      }),
    ).toEqual({ ok: false, error: 'Unknown truck type: no_such_truck.' });
    expect(record.events.length).toBe(1);

    const type = getTruckType(SETTINGS.defaultTruckTypeId);
    const beforeMoney = ctx.state.money;
    expect(actions.buyTruck(free.x, free.y)).toEqual({ ok: true });
    const truck = ctx.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    expect(ctx.state.money).toBe(beforeMoney - type.purchaseCost);
    expect(record.events.length).toBe(2);

    const bought = record.events[1];
    expect(bought.type).toBe('vehicleBought');
    if (bought.type !== 'vehicleBought') return;
    expect(bought.payload.vehicleId).toBe(truck.id);
    expect(bought.payload.name).toBe(truck.name);
    expect(bought.payload.vehicleTypeId).toBe(type.id);
    expect(bought.payload.tile).toEqual(free);
    expect(bought.payload.cost).toBe(type.purchaseCost);
    expect(bought.payload.money).toBe(ctx.state.money);

    // Only one truck: the second purchase fails and emits nothing.
    const other = findFreeTile(ctx);
    expect(actions.buildRoad(other.x, other.y).ok).toBe(true);
    const count = record.events.length;
    expect(actions.buyTruck(other.x, other.y).ok).toBe(false);
    expect(record.events.length).toBe(count);

    // Insufficient money fails and emits nothing.
    const poorCtx = createSimContext(createNewGameState(SEED));
    const poorActions = createActions(poorCtx);
    const poorRecord = recordEvents(poorActions.events);
    const poorTile = findFreeTile(poorCtx);
    expect(poorActions.buildRoad(poorTile.x, poorTile.y).ok).toBe(true);
    poorCtx.state.money = type.purchaseCost - 1;
    expect(poorActions.buyTruck(poorTile.x, poorTile.y)).toEqual({
      ok: false,
      error: 'Not enough money for a truck.',
    });
    expect(poorCtx.state.truck).toBeNull();
    expect(poorRecord.events.map((event) => event.type)).toEqual(['roadBuilt']);
  });

  test('depot, station and bulldoze actions validate money, terrain and ownership and emit events', () => {
    const ctx = createSimContext(createNewGameState(SEED));
    const actions = createActions(ctx);
    const record = recordEvents(actions.events);
    const water = findWaterTile(ctx);

    expect(actions.buildDepot(water.x, water.y)).toEqual({
      ok: false,
      error: 'Cannot build on water.',
    });
    expect(actions.buildStation(water.x, water.y)).toEqual({
      ok: false,
      error: 'Cannot build on water.',
    });
    expect(record.events.length).toBe(0);

    const depotSpot = findSpotWithNorth(ctx);
    expect(actions.buildDepot(depotSpot.tile.x, depotSpot.tile.y, 9 as never)).toEqual({
      ok: false,
      error: 'Invalid orientation.',
    });
    const startingMoney = ctx.state.money;
    ctx.state.money = COSTS.depotBuild - 1;
    expect(actions.buildDepot(depotSpot.tile.x, depotSpot.tile.y, 0)).toEqual({
      ok: false,
      error: 'Not enough money for a depot.',
    });
    ctx.state.money = startingMoney;
    expect(actions.buildDepot(depotSpot.tile.x, depotSpot.tile.y, 0)).toEqual({ ok: true });
    const depot = queries.depotAt(ctx, depotSpot.tile.x, depotSpot.tile.y);
    if (!depot) throw new Error('Depot missing after build');
    expect(record.events.length).toBe(1);
    const depotBuilt = record.events[0];
    expect(depotBuilt.type).toBe('depotBuilt');
    if (depotBuilt.type !== 'depotBuilt') return;
    expect(depotBuilt.payload.depotId).toBe(depot.id);
    expect(depotBuilt.payload.tile).toEqual(depotSpot.tile);
    expect(depotBuilt.payload.orientation).toBe(0);
    expect(depotBuilt.payload.cost).toBe(COSTS.depotBuild);
    expect(depotBuilt.payload.money).toBe(ctx.state.money);

    const stationSpot = findSpotWithNorth(ctx);
    expect(actions.buildStation(stationSpot.tile.x, stationSpot.tile.y, 9 as never)).toEqual({
      ok: false,
      error: 'Invalid orientation.',
    });
    ctx.state.money = COSTS.stationBuild - 1;
    expect(actions.buildStation(stationSpot.tile.x, stationSpot.tile.y, 0)).toEqual({
      ok: false,
      error: 'Not enough money for a truck stop.',
    });
    ctx.state.money = startingMoney;
    expect(actions.buildStation(stationSpot.tile.x, stationSpot.tile.y, 0)).toEqual({ ok: true });
    const station = queries.stationAt(ctx, stationSpot.tile.x, stationSpot.tile.y);
    if (!station) throw new Error('Station missing after build');
    expect(record.events.length).toBe(2);
    const stationBuilt = record.events[1];
    expect(stationBuilt.type).toBe('stationBuilt');
    if (stationBuilt.type !== 'stationBuilt') return;
    expect(stationBuilt.payload.stationId).toBe(station.id);
    expect(stationBuilt.payload.tile).toEqual(stationSpot.tile);
    expect(stationBuilt.payload.industryId).toBe(station.industryId);
    expect(stationBuilt.payload.cost).toBe(COSTS.stationBuild);
    expect(stationBuilt.payload.money).toBe(ctx.state.money);

    // Ownership: town buildings and industries cannot be bulldozed; no events are emitted.
    const town = ctx.state.towns.find((entry) => entry.buildings.length > 0);
    if (!town) throw new Error('No town with buildings');
    const townTile = town.buildings[0].tile;
    expect(tileOwner(ctx, townTile.x, townTile.y)).toBe('town');
    const count = record.events.length;
    expect(actions.bulldoze(townTile.x, townTile.y)).toEqual({
      ok: false,
      error: 'Town buildings cannot be bulldozed.',
    });
    const industryTile = ctx.state.industries[0].tiles[0];
    expect(tileOwner(ctx, industryTile.x, industryTile.y)).toBe('industry');
    expect(actions.bulldoze(industryTile.x, industryTile.y)).toEqual({
      ok: false,
      error: 'Industries cannot be bulldozed.',
    });
    const empty = findFreeTile(ctx);
    expect(tileOwner(ctx, empty.x, empty.y)).toBe('none');
    expect(actions.bulldoze(empty.x, empty.y)).toEqual({
      ok: false,
      error: 'Nothing to bulldoze here.',
    });
    expect(tileOwner(ctx, -1, 0)).toBe('outside');
    expect(actions.bulldoze(-1, 0)).toEqual({ ok: false, error: 'Outside the map.' });
    expect(record.events.length).toBe(count);

    // Player-owned structures and roads can be bulldozed and emit their events.
    expect(actions.bulldoze(depotSpot.tile.x, depotSpot.tile.y)).toEqual({ ok: true });
    const depotGone = record.events[count];
    expect(depotGone.type).toBe('depotBulldozed');
    if (depotGone.type === 'depotBulldozed') {
      expect(depotGone.payload.depotId).toBe(depot.id);
      expect(depotGone.payload.tile).toEqual(depotSpot.tile);
      expect(depotGone.payload.orientation).toBe(0);
    }
    expect(actions.bulldoze(stationSpot.tile.x, stationSpot.tile.y)).toEqual({ ok: true });
    const stationGone = record.events[count + 1];
    expect(stationGone.type).toBe('stationBulldozed');
    if (stationGone.type === 'stationBulldozed') {
      expect(stationGone.payload.stationId).toBe(station.id);
      expect(stationGone.payload.tile).toEqual(stationSpot.tile);
      expect(stationGone.payload.industryId).toBe(station.industryId);
    }
    expect(actions.buildRoad(stationSpot.north.x, stationSpot.north.y).ok).toBe(true);
    expect(actions.bulldoze(stationSpot.north.x, stationSpot.north.y)).toEqual({ ok: true });
    const roadGone = record.events[record.events.length - 1];
    expect(roadGone.type).toBe('roadRemoved');
    if (roadGone.type === 'roadRemoved') {
      expect(roadGone.payload.tiles).toEqual([stationSpot.north]);
    }
  });

  test('order actions emit typed events and failed actions emit none', () => {
    const ctx = createSimContext(createNewGameState(SEED));
    const actions = createActions(ctx);
    const record = recordEvents(actions.events);
    expect(actions.removeOrder(0)).toEqual({ ok: false, error: 'Buy a truck first.' });
    expect(record.events).toEqual([]);
    const spot = findStopSpot(ctx);
    expect(actions.buildStation(spot.stationTile.x, spot.stationTile.y, 0).ok).toBe(true);
    expect(actions.buildRoad(spot.entry.x, spot.entry.y).ok).toBe(true);
    expect(actions.buyTruck(spot.entry.x, spot.entry.y).ok).toBe(true);
    const truck = ctx.state.truck;
    if (!truck) throw new Error('Truck missing after buy');
    const initialEvents = record.events.length;

    // No truck? No: a truck exists now, but no orders yet and no stop at this tile.
    const free = findFreeTile(ctx);
    expect(actions.addOrderAt(free.x, free.y).ok).toBe(false);
    expect(actions.removeOrder(0).ok).toBe(false);
    expect(actions.moveOrder(0, 1).ok).toBe(false);
    expect(actions.setOrderLoad(0, 'full').ok).toBe(false);
    expect(actions.toggleOrderLoad(0).ok).toBe(false);
    expect(record.events.length).toBe(initialEvents);

    expect(actions.addOrderAt(spot.stationTile.x, spot.stationTile.y).ok).toBe(true);
    expect(truck.orders.length).toBe(1);
    const firstId = truck.orders[0].id;
    const stopId = truck.orders[0].stopId;
    let added = record.events[record.events.length - 1];
    expect(added.type).toBe('orderAdded');
    if (added.type === 'orderAdded') {
      expect(added.payload).toEqual({
        orderId: firstId,
        stopId,
        tile: spot.stationTile,
        index: 0,
        load: 'load',
      });
    }

    expect(actions.addOrderAt(spot.entry.x, spot.entry.y).ok).toBe(true);
    expect(truck.orders.length).toBe(2);
    const secondId = truck.orders[1].id;
    added = record.events[record.events.length - 1];
    expect(added.type).toBe('orderAdded');
    if (added.type === 'orderAdded') {
      expect(added.payload.orderId).toBe(secondId);
      expect(added.payload.stopId).toBe(stopId);
      expect(added.payload.index).toBe(1);
    }

    expect(actions.toggleOrderLoad(0).ok).toBe(true);
    let changed = record.events[record.events.length - 1];
    expect(changed.type).toBe('orderLoadChanged');
    if (changed.type === 'orderLoadChanged') {
      expect(changed.payload).toEqual({
        orderId: firstId,
        stopId,
        index: 0,
        load: 'full',
      });
    }

    expect(actions.setOrderLoad(1, 'load').ok).toBe(true);
    changed = record.events[record.events.length - 1];
    expect(changed.type).toBe('orderLoadChanged');
    if (changed.type === 'orderLoadChanged') {
      expect(changed.payload.orderId).toBe(secondId);
      expect(changed.payload.index).toBe(1);
      expect(changed.payload.load).toBe('load');
    }

    const eventsBeforeBadMove = record.events.length;
    expect(actions.moveOrder(0, 2 as never)).toEqual({
      ok: false,
      error: 'Cannot move this order.',
    });
    expect(record.events.length).toBe(eventsBeforeBadMove);

    expect(actions.moveOrder(0, 1).ok).toBe(true);
    expect(truck.orders[1].id).toBe(firstId);
    let moved = record.events[record.events.length - 1];
    expect(moved.type).toBe('orderMoved');
    if (moved.type === 'orderMoved') {
      expect(moved.payload).toEqual({ orderId: firstId, stopId, from: 0, to: 1 });
    }

    expect(actions.removeOrder(1).ok).toBe(true);
    let removed = record.events[record.events.length - 1];
    expect(removed.type).toBe('orderRemoved');
    if (removed.type === 'orderRemoved') {
      expect(removed.payload).toEqual({
        orderId: firstId,
        stopId,
        tile: spot.stationTile,
        index: 1,
      });
    }
    expect(truck.orders.length).toBe(1);

    expect(actions.addOrderAt(spot.stationTile.x, spot.stationTile.y).ok).toBe(true);
    expect(truck.orders.length).toBe(2);
    expect(actions.clearOrders()).toEqual({ ok: true });
    expect(truck.orders).toEqual([]);
    const cleared = record.events[record.events.length - 1];
    expect(cleared.type).toBe('ordersCleared');
    if (cleared.type === 'ordersCleared') {
      expect(cleared.payload.count).toBe(2);
    }

    const count = record.events.length;
    expect(actions.removeOrder(5).ok).toBe(false);
    expect(actions.clearOrders()).toEqual({ ok: true });
    expect(record.events.length).toBe(count);
  });

  test('tick emits deliveryPaid with cargo, amount, payment and destination', () => {
    const ctx = createSimContext(createNewGameState(SEED));
    const actions = createActions(ctx);
    const { producer, buyer, road } = findDeliveryPair(ctx);
    const cargoId = producer.type.outputCargoId;
    if (!cargoId) throw new Error('Producer has no output cargo');

    ctx.state.money = 1_000_000;
    expect(actions.buildStation(producer.stationTile.x, producer.stationTile.y, 0).ok).toBe(true);
    expect(actions.buildStation(buyer.stationTile.x, buyer.stationTile.y, 0).ok).toBe(true);
    for (const tile of road) {
      expect(actions.buildRoad(tile.x, tile.y).ok).toBe(true);
    }
    expect(actions.buyTruck(producer.entry.x, producer.entry.y).ok).toBe(true);
    expect(actions.addOrderAt(producer.stationTile.x, producer.stationTile.y).ok).toBe(true);
    expect(actions.addOrderAt(buyer.stationTile.x, buyer.stationTile.y).ok).toBe(true);

    const truck = ctx.state.truck;
    const producerStation = queries.stationAt(ctx, producer.stationTile.x, producer.stationTile.y);
    const buyerStation = queries.stationAt(ctx, buyer.stationTile.x, buyer.stationTile.y);
    if (!truck || !producerStation || !buyerStation) throw new Error('Delivery setup failed');
    const buyerOrderId = truck.orders[1]?.id ?? null;

    const deliveries: GameEvent[] = [];
    actions.events.subscribe('deliveryPaid', (event) => {
      deliveries.push(event);
    });
    const start = currentTick(ctx.state);
    let guard = 0;
    while (deliveries.length === 0 && guard < 8000) {
      actions.tick();
      guard++;
    }
    expect(deliveries.length).toBeGreaterThan(0);
    if (deliveries.length === 0) return;
    const delivery = deliveries[0];
    expect(delivery.type).toBe('deliveryPaid');
    if (delivery.type !== 'deliveryPaid') return;

    expect(truck.trips).toBe(1);
    expect(truck.incomeTotal).toBe(delivery.payload.payment);
    expect(delivery.payload.vehicleId).toBe(truck.id);
    expect(delivery.payload.vehicleTypeId).toBe(truck.typeId);
    expect(delivery.payload.cargoTypeId).toBe(cargoId);
    expect(delivery.payload.amount).toBeGreaterThan(0);
    expect(Number.isInteger(delivery.payload.amount)).toBe(true);
    expect(delivery.payload.payment).toBeGreaterThan(0);
    expect(delivery.payload.orderId).toBe(buyerOrderId);
    expect(delivery.payload.stopId).toBe(buyerStation.id);
    expect(delivery.payload.industryId).toBe(buyer.industry.id);
    expect(delivery.payload.tile).toEqual(buyer.stationTile);
    expect(delivery.payload.money).toBe(ctx.state.money);
    expect(delivery.payload.day).toBe(ctx.state.day);
    expect(delivery.tick).toBe(currentTick(ctx.state));
    expect(delivery.tick).toBeGreaterThan(start);
    expect(Object.isFrozen(delivery)).toBe(true);
    expect(Object.isFrozen(delivery.payload)).toBe(true);
    expect(Object.isFrozen(delivery.payload.tile)).toBe(true);
  });

  test('an action-triggered delivery emits once and reports a partial unload amount', () => {
    const ctx = createSimContext(createNewGameState(SEED));
    const actions = createActions(ctx);
    const spot = findStopSpots(ctx).find(
      (entry) => entry.type.kind === 'processor' && entry.type.inputCargoId !== null,
    );
    if (!spot) throw new Error('No processor stop spot found');
    const inputCargoId = spot.type.inputCargoId;
    if (!inputCargoId) throw new Error('Processor missing input cargo');

    expect(actions.buildStation(spot.stationTile.x, spot.stationTile.y, 0).ok).toBe(true);
    expect(actions.buildRoad(spot.entry.x, spot.entry.y).ok).toBe(true);
    expect(actions.buyTruck(spot.entry.x, spot.entry.y).ok).toBe(true);
    const truck = ctx.state.truck;
    const station = queries.stationAt(ctx, spot.stationTile.x, spot.stationTile.y);
    const industry = ctx.state.industries.find((entry) => entry.id === spot.industry.id);
    if (!truck || !station || !industry) throw new Error('Partial delivery setup failed');

    // Leave room for only 2 units and put 5 units on the truck.
    industry.inputStock = Math.max(0, spot.type.inputCap - 2);
    truck.cargo = { typeId: inputCargoId, amount: 5 };
    truck.tripDistance = 4;
    truck.tripTicks = 4;
    const record = recordEvents(actions.events);
    const moneyBefore = ctx.state.money;

    // The truck already stands on the stop entry, so adding the order unloads immediately.
    expect(actions.addOrderAt(spot.stationTile.x, spot.stationTile.y)).toEqual({ ok: true });
    expect(record.events.map((event) => event.type)).toEqual(['orderAdded', 'deliveryPaid']);
    const delivery = record.events[1];
    expect(delivery.type).toBe('deliveryPaid');
    if (delivery.type !== 'deliveryPaid') return;
    expect(truck.trips).toBe(1);
    expect(truck.cargo).toEqual({ typeId: inputCargoId, amount: 3 });
    expect(industry.inputStock).toBe(spot.type.inputCap);
    expect(delivery.payload.cargoTypeId).toBe(inputCargoId);
    expect(delivery.payload.amount).toBe(2);
    expect(delivery.payload.payment).toBe(truck.incomeTotal);
    expect(delivery.payload.orderId).toBe(truck.orders[0].id);
    expect(delivery.payload.stopId).toBe(station.id);
    expect(delivery.payload.industryId).toBe(spot.industry.id);
    expect(delivery.payload.tile).toEqual(spot.stationTile);
    expect(delivery.payload.money).toBe(ctx.state.money);
    expect(ctx.state.money).toBe(moneyBefore + delivery.payload.payment);
  });

  test('a tick with no delivery emits no events', () => {
    const ctx = createSimContext(createNewGameState(SEED));
    const actions = createActions(ctx);
    const record = recordEvents(actions.events);
    actions.tick();
    expect(ctx.state.day).toBe(0);
    expect(ctx.state.tickInDay).toBe(1);
    expect(record.events).toEqual([]);
  });

  test('createActions wraps the live Simulation public facade', () => {
    const sim = Simulation.newGame(SEED);
    const actions = createActions(sim);
    const record = recordEvents(actions.events);
    const free = findFreeTileOnSim(sim);
    const beforeMoney = sim.state.money;

    expect(actions.buildRoad(free.x, free.y)).toEqual({ ok: true });
    expect(sim.hasRoad(free.x, free.y)).toBe(true);
    expect(sim.roadVersion).toBe(1);
    expect(sim.state.money).toBe(beforeMoney - COSTS.roadPerTile);
    expect(actions.buyTruck(free.x, free.y)).toEqual({ ok: true });
    expect(sim.state.truck).not.toBeNull();
    const beforeTick = currentTick(sim.state);
    actions.tick();
    expect(currentTick(sim.state)).toBe(beforeTick + 1);
    expect(record.events.map((event) => event.type)).toEqual(['roadBuilt', 'vehicleBought']);
  });

  test('subscribers are typed and frozen, listener errors stay isolated and state is unchanged', () => {
    const errors: string[] = [];
    const bus = createEventBus({
      onError: (error, event) => errors.push(`${event.type}:${(error as Error).message}`),
    });
    const ctx = createSimContext(createNewGameState(SEED));
    const twin = createSimContext(createNewGameState(SEED));
    const actions = createActions(ctx, bus);
    const twinActions = createActions(twin);

    const all: GameEvent[] = [];
    const built: GameEvent[] = [];
    let badCalls = 0;
    let healthyCalls = 0;
    const offAll = bus.subscribe((event) => all.push(event));
    const offBuilt = bus.subscribe('roadBuilt', (event) => built.push(event));
    const offBad = bus.subscribe(() => {
      badCalls++;
      throw new Error('listener boom');
    });
    const offHealthy = bus.subscribe(() => {
      healthyCalls++;
    });
    expect(bus.listenerCount()).toBe(4);

    const free = findFreeTile(ctx);
    expect(actions.buildRoad(free.x, free.y)).toEqual({ ok: true });
    expect(twinActions.buildRoad(free.x, free.y)).toEqual({ ok: true });
    expect(ctx.state).toEqual(twin.state);
    expect(all.length).toBe(1);
    expect(built.length).toBe(1);
    expect(built[0]).toBe(all[0]);
    expect(badCalls).toBe(1);
    expect(healthyCalls).toBe(1);
    expect(errors).toEqual(['roadBuilt:listener boom']);

    const event = all[0];
    expect(event.type).toBe('roadBuilt');
    expect(event.sequence).toBe(1);
    expect(event.tick).toBe(0);
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.payload)).toBe(true);
    expect(() => {
      (event as unknown as { type: string }).type = 'changed';
    }).toThrow();
    if (event.type === 'roadBuilt') {
      expect(() => {
        (event.payload as unknown as { money: number }).money = -1;
      }).toThrow();
      expect(event.payload.money).toBe(ctx.state.money);
    }
    const contractEvent: SimEvent = event;
    expect(contractEvent.type).toBe('roadBuilt');

    // Typed unsubscribe removes only that listener; repeated calls are safe.
    offBuilt();
    offBuilt();
    expect(bus.listenerCount('roadBuilt')).toBe(3);
    const next = findFreeTile(ctx);
    expect(actions.buildRoad(next.x, next.y).ok).toBe(true);
    expect(built.length).toBe(1);
    expect(all.length).toBe(2);
    expect(all[1].sequence).toBe(2);
    expect(badCalls).toBe(2);
    expect(healthyCalls).toBe(2);
    expect(errors.length).toBe(2);

    offAll();
    offBad();
    offHealthy();
    expect(bus.listenerCount()).toBe(0);
  });

  test('same seed and actions emit identical deterministic event logs', () => {
    const play = (seed: number): { events: GameEvent[]; state: string } => {
      const ctx = createSimContext(createNewGameState(seed));
      const actions = createActions(ctx);
      const record = recordEvents(actions.events);
      const roadTile = findFreeTile(ctx);
      expect(actions.buildRoad(roadTile.x, roadTile.y).ok).toBe(true);
      expect(actions.buyTruck(roadTile.x, roadTile.y).ok).toBe(true);
      const spot = findSpotWithNorth(ctx);
      expect(actions.buildDepot(spot.tile.x, spot.tile.y, 0).ok).toBe(true);
      expect(actions.bulldoze(spot.tile.x, spot.tile.y).ok).toBe(true);
      expect(actions.removeRoad(roadTile.x, roadTile.y).ok).toBe(true);
      record.stop();
      return { events: [...record.events], state: JSON.stringify(ctx.state) };
    };

    const first = play(SEED);
    const second = play(SEED);
    expect(first.events.map((event) => event.type)).toEqual([
      'roadBuilt',
      'vehicleBought',
      'depotBuilt',
      'depotBulldozed',
      'roadRemoved',
    ]);
    expect(first.events).toEqual(second.events);
    expect(first.state).toBe(second.state);
  });

  test('event bus tick provider, explicit tick override and recorder are deterministic', () => {
    const bus = createEventBus({ tick: 7 });
    const recorder = recordEvents(bus);
    const first = bus.emit('ordersCleared', { count: 2 });
    expect(first.tick).toBe(7);
    expect(first.sequence).toBe(1);
    const second = bus.emit('roadRemoved', { tiles: [] }, 11);
    expect(second.tick).toBe(11);
    expect(second.sequence).toBe(2);
    expect(recorder.events).toEqual([first, second]);
    recorder.stop();
    expect(bus.listenerCount()).toBe(0);
  });
});
