import { ECONOMY } from '../../data/costs';
import { getCargoType } from '../../data/cargoTypes';
import { getIndustryType } from '../../data/industries';
import { getOrientation, type Orientation } from '../../data/orientation';
import { SETTINGS } from '../../data/settings';
import { getTownType } from '../../data/towns';
import { getTruckType } from '../../data/truckTypes';
import type {
  DepotState,
  IndustryState,
  StationState,
  TileCoord,
  TownBuilding,
  TownState,
  TruckOrder,
  TruckPose,
  TruckProfit,
  TruckState,
} from '../types';
import { getLiveTruckView } from '../fleet/state';
import { NEIGHBORS, sameTile, type SimContext } from './state';

export function getSize(ctx: SimContext): number {
  return ctx.state.mapSize;
}

export function inBounds(ctx: SimContext, x: number, y: number): boolean {
  const size = getSize(ctx);
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 0 &&
    y >= 0 &&
    x < size &&
    y < size
  );
}

export function indexOf(ctx: SimContext, x: number, y: number): number {
  return y * getSize(ctx) + x;
}

export function isWater(ctx: SimContext, x: number, y: number): boolean {
  return inBounds(ctx, x, y) && ctx.state.heights[indexOf(ctx, x, y)] === 0;
}

export function hasRoad(ctx: SimContext, x: number, y: number): boolean {
  return inBounds(ctx, x, y) && ctx.state.roads[indexOf(ctx, x, y)];
}

export function industryAt(ctx: SimContext, x: number, y: number): IndustryState | null {
  return (
    ctx.state.industries.find((ind) => ind.tiles.some((t) => t.x === x && t.y === y)) ?? null
  );
}

export function depotAt(ctx: SimContext, x: number, y: number): DepotState | null {
  return ctx.state.depots.find((d) => d.tile.x === x && d.tile.y === y) ?? null;
}

export function stationAt(ctx: SimContext, x: number, y: number): StationState | null {
  return ctx.state.stations.find((st) => st.tile.x === x && st.tile.y === y) ?? null;
}

// The town building on a tile, if there is one.
export function townBuildingAt(
  ctx: SimContext,
  x: number,
  y: number,
): { town: TownState; building: TownBuilding } | null {
  for (const town of ctx.state.towns) {
    for (const building of town.buildings) {
      if (building.tile.x === x && building.tile.y === y) return { town, building };
    }
  }
  return null;
}

export function stationById(ctx: SimContext, id: number): StationState | null {
  return ctx.state.stations.find((st) => st.id === id) ?? null;
}

export function stationByEntry(ctx: SimContext, x: number, y: number): StationState | null {
  return ctx.state.stations.find((st) => sameTile(stationEntry(st), { x, y })) ?? null;
}

// A click on a stop building or on its road entry tile finds the stop.
export function stationForOrderClick(ctx: SimContext, x: number, y: number): StationState | null {
  return stationAt(ctx, x, y) ?? stationByEntry(ctx, x, y);
}

export function hasStructureAt(ctx: SimContext, x: number, y: number): boolean {
  return !!(industryAt(ctx, x, y) || depotAt(ctx, x, y) || stationAt(ctx, x, y));
}

// First industry next to (x, y), or null.
export function adjacentIndustry(ctx: SimContext, x: number, y: number): IndustryState | null {
  for (const [dx, dy] of NEIGHBORS) {
    const ind = industryAt(ctx, x + dx, y + dy);
    if (ind) return ind;
  }
  return null;
}

export function entryTile(tile: TileCoord, orientation: Orientation): TileCoord {
  const o = getOrientation(orientation);
  return { x: tile.x + o.dx, y: tile.y + o.dy };
}

export function stationEntry(st: StationState): TileCoord {
  return entryTile(st.tile, st.orientation);
}

export function depotEntry(d: DepotState): TileCoord {
  return entryTile(d.tile, d.orientation);
}

// --- Road graph connectivity ---

function ensureComponents(ctx: SimContext): void {
  if (ctx.compVersion === ctx.graphVersion) return;
  const size = getSize(ctx);
  const comps = new Int32Array(size * size);
  let count = 0;
  const queue = new Int32Array(size * size);
  for (let start = 0; start < comps.length; start++) {
    if (!ctx.state.roads[start] || comps[start] !== 0) continue;
    count++;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    comps[start] = count;
    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % size;
      const cy = (cur / size) | 0;
      for (const [dx, dy] of NEIGHBORS) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const ni = ny * size + nx;
        if (!ctx.state.roads[ni] || comps[ni] !== 0) continue;
        comps[ni] = count;
        queue[tail++] = ni;
      }
    }
  }
  ctx.comps = comps;
  ctx.compVersion = ctx.graphVersion;
}

// Component number of the road at (x, y). 0 means there is no road there.
export function componentAt(ctx: SimContext, x: number, y: number): number {
  if (!hasRoad(ctx, x, y)) return 0;
  ensureComponents(ctx);
  return ctx.comps[indexOf(ctx, x, y)];
}

// The road component a truck works in: the truck's own road, or the first order stop with a road.
function truckNetworkComponent(ctx: SimContext): number {
  const t = getLiveTruckView(ctx.state);
  if (!t) return 0;
  const own = componentAt(ctx, t.tile.x, t.tile.y);
  if (own > 0) return own;
  for (const o of t.orders) {
    if (o.status === 'invalid') continue;
    const st = stationById(ctx, o.stopId);
    if (!st) continue;
    const e = stationEntry(st);
    const c = componentAt(ctx, e.x, e.y);
    if (c > 0) return c;
  }
  return 0;
}

// A truck stop is active when its entry tile is a road in the same component as the truck.
// With no truck yet, the entry tile only needs to be a road.
export function isStationActive(ctx: SimContext, st: StationState): boolean {
  const e = stationEntry(st);
  const c = componentAt(ctx, e.x, e.y);
  if (c === 0) return false;
  const t = getLiveTruckView(ctx.state);
  if (!t) return true;
  return c === truckNetworkComponent(ctx);
}

// A depot is active when its entry tile is a road tile.
export function isDepotActive(ctx: SimContext, d: DepotState): boolean {
  const e = depotEntry(d);
  return componentAt(ctx, e.x, e.y) > 0;
}

// --- Text helpers ---

export function stationName(ctx: SimContext, st: StationState): string {
  const linked =
    st.industryId !== null ? ctx.state.industries.find((i) => i.id === st.industryId) : null;
  const base = linked ? `${getIndustryType(linked.typeId).name} stop` : 'Truck stop';
  return `${base} (${st.tile.x},${st.tile.y})`;
}

export function orderLabel(ctx: SimContext, order: TruckOrder): string {
  const st = stationById(ctx, order.stopId);
  return st ? stationName(ctx, st) : `Stop (${order.tile.x},${order.tile.y})`;
}

export function describeOrder(
  ctx: SimContext,
  order: TruckOrder,
): { label: string; detail: string } {
  const st = stationById(ctx, order.stopId);
  const label = st ? stationName(ctx, st) : `Stop (${order.tile.x},${order.tile.y})`;
  if (order.status === 'ghost') {
    const secs = Math.ceil(order.ghostTicks / SETTINGS.ticksPerSecond);
    return { label, detail: `Stop removed — rebuild it within ${secs}s or this order becomes invalid` };
  }
  if (order.status === 'invalid') return { label, detail: 'Invalid — skipped' };
  // The load condition sits on its own button in the order row. Notes go here.
  const notes: string[] = [];
  if (!st) notes.push('stop missing');
  else {
    if (!isStationActive(ctx, st)) notes.push('not connected');
    if (st.industryId === null) notes.push('no industry next to stop');
  }
  return { label, detail: notes.join(' · ') };
}

export function describeTile(ctx: SimContext, x: number, y: number): string {
  if (!inBounds(ctx, x, y)) return '';
  const i = indexOf(ctx, x, y);
  if (ctx.state.heights[i] === 0) return 'Water';
  const ind = industryAt(ctx, x, y);
  if (ind) {
    const type = getIndustryType(ind.typeId);
    const out = type.outputCargoId ? getCargoType(type.outputCargoId) : null;
    const input = type.inputCargoId ? getCargoType(type.inputCargoId) : null;
    if (type.kind === 'producer' && out) {
      const amount = Math.floor(ind.stock + 1e-9);
      const capped = ind.stock >= type.maxStock - 1e-9 ? ' — at cap, production paused' : '';
      return `${type.name}: makes ${out.name} (stock ${amount}/${type.maxStock})${capped}`;
    }
    if (type.kind === 'processor' && input && out) {
      return `${type.name}: takes ${input.name} (input ${Math.floor(ind.inputStock + 1e-9)}/${type.inputCap}) and makes ${out.name} (stock ${Math.floor(ind.stock + 1e-9)}/${type.maxStock})`;
    }
    if (input) {
      return `${type.name}: buys ${input.name} (pays $${ECONOMY.deliveryFee} per delivery + $${input.payRatePerUnitPerTile}/unit/tile, more when fast)`;
    }
    return `${type.name}: industry`;
  }
  const townHit = townBuildingAt(ctx, x, y);
  if (townHit) return `${townHit.town.name} (${getTownType(townHit.town.kind).name}) building`;
  const depot = depotAt(ctx, x, y);
  if (depot) {
    const dir = getOrientation(depot.orientation);
    const active = isDepotActive(ctx, depot);
    return `Road depot — entry ${dir.label}${active ? '' : ' — not connected'}`;
  }
  const station = stationAt(ctx, x, y);
  if (station) {
    const dir = getOrientation(station.orientation);
    const linked =
      station.industryId !== null
        ? ctx.state.industries.find((v) => v.id === station.industryId)
        : null;
    let text: string;
    if (linked) {
      const it = getIndustryType(linked.typeId);
      const input = it.inputCargoId ? getCargoType(it.inputCargoId) : null;
      const output = it.outputCargoId ? getCargoType(it.outputCargoId) : null;
      if (it.kind === 'producer' && output) {
        text = `Truck stop: loads ${output.name} from ${it.name} (waiting ${Math.floor(station.waiting + 1e-9)}/${SETTINGS.stopCargoCap})`;
      } else if (it.kind === 'processor' && input && output) {
        text = `Truck stop: unloads ${input.name} and loads ${output.name} at ${it.name} (input ${Math.floor(linked.inputStock + 1e-9)}/${it.inputCap}, waiting ${Math.floor(station.waiting + 1e-9)}/${SETTINGS.stopCargoCap})`;
      } else if (input) {
        text = `Truck stop: unloads ${input.name} at ${it.name}`;
      } else {
        text = `Truck stop at ${it.name}`;
      }
    } else {
      text = 'Truck stop: no industry next to it';
    }
    text += ` — entry ${dir.label}`;
    if (!isStationActive(ctx, station)) text += ' — not connected';
    return text;
  }
  if (ctx.state.roads[i]) return 'Road';
  return '';
}

// --- Truck view and profit ---

export function getTruckPose(ctx: SimContext): TruckPose | null {
  const t = getLiveTruckView(ctx.state);
  if (!t) return null;
  if (t.status === 'driving' && t.path.length >= 2 && t.pathIndex < t.path.length - 1) {
    const from = t.path[t.pathIndex];
    const to = t.path[t.pathIndex + 1];
    const p = Math.max(0, Math.min(1, t.progress));
    return {
      x: from.x + (to.x - from.x) * p,
      y: from.y + (to.y - from.y) * p,
      dirX: to.x - from.x,
      dirY: to.y - from.y,
      from,
      to,
      progress: p,
    };
  }
  return {
    x: t.tile.x,
    y: t.tile.y,
    dirX: t.lastDir.dx,
    dirY: t.lastDir.dy,
    from: t.tile,
    to: t.tile,
    progress: 0,
  };
}

export function getTruckProfit(ctx: SimContext, t: TruckState): TruckProfit {
  const type = getTruckType(t.typeId);
  const ticksPerMinute = SETTINGS.ticksPerSecond * 60;
  const runningCostPerMinute = (type.runningCostPerDay * ticksPerMinute) / SETTINGS.ticksPerDay;
  const elapsedMinutes = t.ticksActive / ticksPerMinute;
  const incomePerMinute = elapsedMinutes > 0 ? t.incomeTotal / elapsedMinutes : 0;
  const netPerMinute = incomePerMinute - runningCostPerMinute;
  // The truck pays back its own price plus everything built for it: roads, depots and stops.
  const investedTotal = type.purchaseCost + ctx.state.buildSpend;
  const paybackMinutes = netPerMinute > 0 ? investedTotal / netPerMinute : null;
  const incomePerTrip = t.trips > 0 ? t.incomeTotal / t.trips : null;
  const paidBack = t.incomeTotal - t.runningCostTotal >= investedTotal;
  return {
    trips: t.trips,
    incomePerTrip,
    incomePerMinute,
    runningCostPerMinute,
    netPerMinute,
    investedTotal,
    paybackMinutes,
    paidBack,
  };
}
