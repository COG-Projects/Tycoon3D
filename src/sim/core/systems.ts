import { COSTS, ECONOMY } from '../../data/costs';
import { getCargo } from '../../data/cargo/catalog';
import { getCargoType } from '../../data/cargoTypes';
import { getIndustryType } from '../../data/industries';
import type { Orientation } from '../../data/orientation';
import { SETTINGS } from '../../data/settings';
import { getTruckType } from '../../data/truckTypes';
import { computeStopCoverage } from '../cargo/catchment';
import { CONSUMER_STOCK_CAP } from '../cargo/consumerDemand';
import { recordRuntimeDelivery, runtimeAcceptsCargo } from '../cargo/runtime';
import { recordLedgerEntry } from '../economy/ledger';
import { syncLiveDeliveryMilestones } from '../fleet/liveTick';
import type { Stop } from '../fleet/types';
import { settleTownUnload } from '../towns/demand';
import { findPath } from '../pathfinding';
import type {
  ActionResult,
  IndustryState,
  LoadCondition,
  RoadLineMode,
  RoadLinePlan,
  StationState,
  TileCoord,
  TruckState,
} from '../types';
import {
  adjacentIndustry,
  depotAt,
  depotEntry,
  hasRoad,
  hasStructureAt,
  inBounds,
  indexOf,
  industryAt,
  isDepotActive,
  isStationActive,
  orderLabel,
  stationAt,
  stationById,
  stationEntry,
  stationForOrderClick,
  townBuildingAt,
} from './queries';
import { sameTile, type SimContext } from './state';

// --- Truck movement and stop service ---

function waitForRoute(t: TruckState, alert: string): void {
  t.status = 'waitingForRoute';
  t.path = [];
  t.pathIndex = 0;
  t.progress = 0;
  t.dwellTicks = 0;
  t.dwellReason = null;
  t.alert = alert;
}

function stopTruck(t: TruckState, alert: string | null): void {
  t.status = 'idle';
  t.path = [];
  t.pathIndex = 0;
  t.progress = 0;
  t.dwellTicks = 0;
  t.dwellReason = null;
  t.currentOrder = -1;
  t.alert = alert;
}

// Find the next order that is not invalid. start < 0 scans from the first order.
function findNextValid(t: TruckState, start: number, skipStart: boolean): number {
  const n = t.orders.length;
  if (n === 0) return -1;
  if (start < 0) {
    for (let i = 0; i < n; i++) if (t.orders[i].status !== 'invalid') return i;
    return -1;
  }
  const first = skipStart ? 1 : 0;
  const last = skipStart ? n : n - 1;
  for (let k = first; k <= last; k++) {
    const idx = (((start + k) % n) + n) % n;
    if (t.orders[idx].status !== 'invalid') return idx;
  }
  return -1;
}

// Make order startIndex the current order and plan a path to it. skipStart skips that index itself.
function resumeOrders(ctx: SimContext, t: TruckState, start: number, skipStart: boolean): void {
  const idx = findNextValid(t, start, skipStart);
  if (idx === -1) {
    stopTruck(t, t.orders.length > 0 ? 'All orders are invalid. Remove them or add a new stop.' : null);
    return;
  }
  t.currentOrder = idx;
  planLeg(ctx, t);
}

// Ask the pathfinder for a path from the truck to the stop on the current order.
function planLeg(ctx: SimContext, t: TruckState): boolean {
  const order = t.orders[t.currentOrder];
  if (!order) {
    stopTruck(t, null);
    return false;
  }
  if (order.status === 'ghost') {
    waitForRoute(t, `Stop removed at (${order.tile.x},${order.tile.y}). Waiting for it to be rebuilt.`);
    return false;
  }
  if (order.status === 'invalid') {
    resumeOrders(ctx, t, t.currentOrder, true);
    return false;
  }
  const st = stationById(ctx, order.stopId);
  const label = orderLabel(ctx, order);
  if (!st) {
    waitForRoute(t, `Stop missing at (${order.tile.x},${order.tile.y}). Waiting for a stop.`);
    return false;
  }
  if (!isStationActive(ctx, st)) {
    waitForRoute(t, `${label} is not connected. Waiting for a road at its entry tile.`);
    return false;
  }
  const entry = stationEntry(st);
  const path = findPath(ctx.state.roads, ctx.state.mapSize, { x: t.tile.x, y: t.tile.y }, entry);
  if (!path) {
    waitForRoute(t, `No route to ${label}. Waiting for a road connection.`);
    return false;
  }
  t.path = path;
  t.pathIndex = 0;
  t.progress = 0;
  t.dwellTicks = 0;
  t.dwellReason = null;
  t.alert = null;
  t.status = 'driving';
  if (path.length < 2) {
    // The truck already stands on the stop entry tile.
    arriveAtOrderStop(ctx, t);
  } else {
    const a = path[0];
    const b = path[1];
    t.tile = { x: a.x, y: a.y };
    t.lastDir = { dx: b.x - a.x, dy: b.y - a.y };
  }
  return true;
}

// Load cargo waiting at a stop into the truck. Returns the amount loaded.
function loadCargo(t: TruckState, st: StationState, ind: IndustryState): number {
  const indType = getIndustryType(ind.typeId);
  const truckType = getTruckType(t.typeId);
  const cargoId = indType.outputCargoId;
  if (!cargoId) return 0;
  if (t.cargo && t.cargo.typeId !== cargoId) return 0;
  const current = t.cargo ? t.cargo.amount : 0;
  const space = truckType.capacity - current;
  const available = Math.floor(st.waiting + 1e-9);
  const amount = Math.max(0, Math.min(space, available));
  if (amount <= 0) return 0;
  st.waiting = Math.max(0, st.waiting - amount);
  if (t.cargo) t.cargo.amount += amount;
  else {
    t.cargo = { typeId: cargoId, amount };
    t.tripDistance = 0;
    t.tripTicks = 0;
  }
  return amount;
}

function arriveAtOrderStop(ctx: SimContext, t: TruckState): void {
  const order = t.orders[t.currentOrder];
  const legLength = Math.max(0, t.path.length - 1);
  if (t.cargo) t.tripDistance += legLength;
  t.path = [];
  t.pathIndex = 0;
  t.progress = 0;
  t.dwellTicks = 0;
  t.dwellReason = null;
  t.alert = null;
  if (!order) {
    stopTruck(t, 'No orders.');
    return;
  }
  t.status = 'dwelling';
  const st = order.status === 'active' ? stationById(ctx, order.stopId) : null;
  if (!st || !isStationActive(ctx, st)) {
    waitForRoute(t, `Cannot reach ${orderLabel(ctx, order)}. Waiting for a road connection.`);
    return;
  }
  const linked =
    st.industryId !== null
      ? ctx.state.industries.find((v) => v.id === st.industryId) ?? null
      : null;
  if (!linked) {
    // A stop with no industry takes town-demand cargo when it covers a town (TWN-010).
    unloadAtTownStop(ctx, t, st);
    t.dwellReason = 'dwell';
    t.dwellTicks = SETTINGS.stationDwellTicks;
    return;
  }
  const indType = getIndustryType(linked.typeId);
  const truckType = getTruckType(t.typeId);
  const outputCargoId = indType.outputCargoId;

  // Unload cargo this industry takes. Producers take no input. Processors accept recipe inputs
  // up to inputCap; consumers accept compatible recipe cargo up to the consumer stock cap.
  if (t.cargo && t.cargo.amount > 0 && indType.kind !== 'producer') {
    const cargoId = t.cargo.typeId;
    if (runtimeAcceptsCargo(linked.typeId, cargoId)) {
      let accepted = Math.floor(t.cargo.amount + 1e-9);
      if (indType.kind === 'processor') {
        const room = Math.max(0, Math.floor(indType.inputCap - linked.inputStock + 1e-9));
        accepted = Math.min(accepted, room);
      } else {
        const demand = ctx.state.consumerDemand?.[linked.typeId];
        const room = Math.max(0, CONSUMER_STOCK_CAP - (demand?.stock[cargoId] ?? 0));
        accepted = Math.min(accepted, room);
      }
      if (accepted > 0) {
        const runtime = recordRuntimeDelivery(ctx.state, linked.typeId, cargoId, accepted);
        const actuallyAccepted = runtime.accepted;
        if (actuallyAccepted > 0) {
          payDelivery(ctx, t, actuallyAccepted, cargoId);
          t.cargo.amount -= actuallyAccepted;
          if (indType.kind === 'processor' && cargoId === indType.inputCargoId) {
            linked.inputStock += actuallyAccepted;
          }
          if (t.cargo.amount <= 1e-9) {
            t.cargo = null;
            t.tripDistance = 0;
            t.tripTicks = 0;
          } else {
            // Leftover cargo starts a fresh leg from this stop.
            t.tripDistance = 0;
            t.tripTicks = 0;
          }
        }
      }
    }
  }

  // An empty truck can load the output made here. If the truck still holds cargo,
  // it cannot load until the cargo is unloaded.
  if (outputCargoId && (!t.cargo || t.cargo.typeId === outputCargoId)) {
    loadCargo(t, st, linked);
  }

  // Wait for a full load only when this industry makes cargo the truck can carry and can
  // actually fill it. A processor with no input left cannot fill the truck while the truck
  // waits at its stop, so do not deadlock there: take a partial load with an alert instead.
  if (
    order.load === 'full' &&
    outputCargoId &&
    (!t.cargo || t.cargo.typeId === outputCargoId) &&
    (!t.cargo || t.cargo.amount < truckType.capacity)
  ) {
    if (fullLoadPossible(t, st, linked, truckType.capacity)) {
      t.dwellReason = 'fullLoad';
      t.dwellTicks = 0;
      return;
    }
    t.alert = `Not enough ${getCargoType(outputCargoId).name} here to fill the truck.`;
  }
  t.dwellReason = 'dwell';
  t.dwellTicks = SETTINGS.stationDwellTicks;
}

// True when the linked industry can still fill the truck to capacity while the truck waits here.
// Producers keep making cargo without input. Processors can only fill from output already waiting
// plus stock and input on hand; no new input arrives while the single truck waits at their stop.
function fullLoadPossible(
  t: TruckState,
  st: StationState,
  ind: IndustryState,
  capacity: number,
): boolean {
  const type = getIndustryType(ind.typeId);
  const cargoId = type.outputCargoId;
  if (!cargoId) return false;
  if (t.cargo && t.cargo.typeId !== cargoId) return false;
  const current = t.cargo ? t.cargo.amount : 0;
  if (current >= capacity) return true;
  if (type.kind !== 'processor') return true;
  return st.waiting + ind.stock + ind.inputStock + 1e-6 >= capacity - current;
}

// Base delivery payment: cargo value, distance driven and how close to top speed the trip was.
function deliveryBasePayment(t: TruckState, amount: number, cargoId: string): number {
  const cargoType = getCargoType(cargoId);
  const truckType = getTruckType(t.typeId);
  const distance = Math.max(1, t.tripDistance);
  const idealTicks = (distance / truckType.speedTilesPerSec) * SETTINGS.ticksPerSecond;
  const late = Math.max(0, (t.tripTicks - idealTicks) / Math.max(1, idealTicks));
  const timeFactor = Math.max(
    ECONOMY.timeFactorMin,
    Math.min(ECONOMY.timeFactorMax, ECONOMY.timeFactorMax - ECONOMY.timeFactorDrop * late),
  );
  return Math.round(ECONOMY.deliveryFee + cargoType.payRatePerUnitPerTile * amount * distance * timeFactor);
}

// Pay for one unloaded batch at an industry stop.
function payDelivery(ctx: SimContext, t: TruckState, amount: number, cargoId: string): void {
  const payment = deliveryBasePayment(t, amount, cargoId);
  ctx.state.money += payment;
  t.incomeTotal += payment;
  t.trips++;
  // Cash already moved above, so the ledger entry carries the payment without changing money.
  // The delivery line feeds the company milestone counters on the live tick.
  try {
    recordLedgerEntry(ctx.state, { category: 'delivery', amount: payment, refId: t.id });
  } catch {
    // Keep the payment even when the ledger cannot take the entry.
  }
  // Live deliveries update the company milestone counters and apply vehicle unlocks through
  // the shared milestone hooks.
  syncLiveDeliveryMilestones(ctx);
}

// Towns covered by a one-bay station under the shared CRG-007 stop catchment rules.
function townsCoveredByStation(ctx: SimContext, st: StationState): number[] {
  const state = ctx.state;
  if (!Array.isArray(state.roads) || !Array.isArray(state.towns) || state.towns.length === 0) {
    return [];
  }
  try {
    const stop: Stop = {
      id: st.id,
      kind: 'truck_stop',
      name: `Truck stop ${st.id}`,
      tile: { x: st.tile.x, y: st.tile.y },
      orientation: st.orientation,
      tiles: [{ x: st.tile.x, y: st.tile.y }],
      bays: 1,
      industryId: st.industryId,
    };
    const coverage = computeStopCoverage(
      stop,
      { mapSize: state.mapSize, roads: state.roads },
      state.industries ?? [],
      state.towns,
    );
    return coverage.townIds;
  } catch {
    return [];
  }
}

// Unload town-demand cargo at a station with no industry that covers at least one town
// (TWN-010). All covered cargos go to the first covered town; the payment is adjusted by
// the existing town payment factor. Stops with no town coverage unload nothing.
function unloadAtTownStop(ctx: SimContext, t: TruckState, st: StationState): void {
  if (!t.cargo || !(t.cargo.amount > 0)) return;
  const cargoId = t.cargo.typeId;
  let acceptedByTowns: boolean;
  try {
    acceptedByTowns = getCargo(cargoId).townDemand !== null;
  } catch {
    return;
  }
  if (!acceptedByTowns) return;
  const townIds = townsCoveredByStation(ctx, st);
  if (townIds.length === 0) return;
  const amount = Math.floor(t.cargo.amount + 1e-9);
  if (amount <= 0) return;
  let result: ReturnType<typeof settleTownUnload>;
  try {
    result = settleTownUnload(
      ctx.state,
      townIds[0],
      cargoId,
      amount,
      deliveryBasePayment(t, amount, cargoId),
    );
  } catch {
    return;
  }
  t.cargo.amount -= amount;
  if (t.cargo.amount <= 1e-9) t.cargo = null;
  t.tripDistance = 0;
  t.tripTicks = 0;
  t.trips += 1;
  if (result.payment > 0) {
    ctx.state.money += result.payment;
    t.incomeTotal += result.payment;
    try {
      recordLedgerEntry(ctx.state, {
        category: 'delivery',
        amount: result.payment,
        refId: t.id,
        note: `Town delivery at stop ${st.id}`,
      });
    } catch {
      // Keep the payment even when the ledger cannot take the entry.
    }
    syncLiveDeliveryMilestones(ctx);
  }
}

function updateDwelling(ctx: SimContext, t: TruckState): void {
  const order = t.orders[t.currentOrder];
  const st = order && order.status === 'active' ? stationById(ctx, order.stopId) : null;
  if (!order || !st || !isStationActive(ctx, st)) {
    // The stop went away or lost its road while the truck was here.
    waitForRoute(
      t,
      `Cannot reach ${order ? orderLabel(ctx, order) : 'the stop'}. Waiting for a road connection.`,
    );
    planLeg(ctx, t);
    return;
  }
  const linked =
    st.industryId !== null
      ? ctx.state.industries.find((v) => v.id === st.industryId) ?? null
      : null;
  if (t.dwellReason === 'fullLoad') {
    const linkedType = linked ? getIndustryType(linked.typeId) : null;
    const outputCargoId = linkedType?.outputCargoId ?? null;
    const truckType = getTruckType(t.typeId);
    if (linked && linkedType && outputCargoId && (!t.cargo || t.cargo.typeId === outputCargoId)) {
      loadCargo(t, st, linked);
    }
    const canCarryOutput = !!outputCargoId && (!t.cargo || t.cargo.typeId === outputCargoId);
    if (!canCarryOutput || (t.cargo && t.cargo.amount >= truckType.capacity)) {
      t.dwellReason = 'dwell';
      t.dwellTicks = SETTINGS.stationDwellTicks;
    }
    return;
  }
  // Cargo can arrive at the stop while the truck is dwelling. Top up before it leaves.
  if (linked) loadCargo(t, st, linked);
  if (t.dwellTicks > 0) {
    t.dwellTicks--;
    return;
  }
  resumeOrders(ctx, t, t.currentOrder, true);
}

function updateDriving(ctx: SimContext, t: TruckState): void {
  if (t.path.length < 2) {
    arriveAtOrderStop(ctx, t);
    return;
  }
  const type = getTruckType(t.typeId);
  t.progress += type.speedTilesPerSec / SETTINGS.ticksPerSecond;
  let guard = 0;
  while (t.progress >= 1 && guard++ < 16) {
    t.progress -= 1;
    if (t.pathIndex >= t.path.length - 2) {
      const from = t.path[t.path.length - 2];
      const arrived = t.path[t.path.length - 1];
      t.lastDir = { dx: arrived.x - from.x, dy: arrived.y - from.y };
      t.tile = { x: arrived.x, y: arrived.y };
      t.pathIndex = t.path.length - 1;
      t.progress = 0;
      arriveAtOrderStop(ctx, t);
      return;
    }
    t.pathIndex++;
  }
  const from = t.path[t.pathIndex];
  const to = t.path[t.pathIndex + 1];
  t.tile = { x: from.x, y: from.y };
  t.lastDir = { dx: to.x - from.x, dy: to.y - from.y };
}

function updateTruck(ctx: SimContext, t: TruckState): void {
  switch (t.status) {
    case 'idle':
    case 'waitingForRoute':
      return;
    case 'dwelling':
      updateDwelling(ctx, t);
      return;
    case 'driving':
      updateDriving(ctx, t);
      return;
  }
}

// Advance the truck for one fixed tick: trip counters, ghost order grace and its state machine.
export function advanceTruck(ctx: SimContext, t: TruckState): void {
  t.ticksActive++;
  // Time spent waiting for a full load does not count as late trip time.
  if (t.cargo && !(t.status === 'dwelling' && t.dwellReason === 'fullLoad')) t.tripTicks++;

  // Ghost orders count down. When one runs out, the order becomes invalid and is skipped.
  let currentExpired = false;
  for (const o of t.orders) {
    if (o.status !== 'ghost') continue;
    o.ghostTicks = Math.max(0, o.ghostTicks - 1);
    if (o.ghostTicks === 0) {
      o.status = 'invalid';
      if (t.orders[t.currentOrder] === o) currentExpired = true;
    }
  }
  if (currentExpired) {
    t.path = [];
    t.pathIndex = 0;
    t.progress = 0;
    t.dwellTicks = 0;
    t.dwellReason = null;
    const idx = findNextValid(t, t.currentOrder, true);
    if (idx === -1) {
      stopTruck(t, 'All orders are invalid. Remove them or add a new stop.');
      return;
    }
    t.currentOrder = idx;
    planLeg(ctx, t);
  }
  updateTruck(ctx, t);
}

// --- Road graph and building changes ---

// Bump the graph version and update the truck: stop if its path broke, replan if it was waiting.
function handleGraphChange(ctx: SimContext): void {
  ctx.graphVersion++;
  const t = ctx.state.truck;
  if (!t) return;
  if (t.currentOrder < 0) {
    if (t.status === 'idle' && t.orders.some((o) => o.status !== 'invalid')) {
      resumeOrders(ctx, t, -1, false);
    }
    return;
  }
  const order = t.orders[t.currentOrder];
  if (t.status === 'driving') {
    const st = order && order.status === 'active' ? stationById(ctx, order.stopId) : null;
    let intact = !!st && isStationActive(ctx, st);
    if (intact && st) {
      const entry = stationEntry(st);
      const last = t.path[t.path.length - 1];
      if (!last || !sameTile(last, entry)) intact = false;
    }
    if (intact) {
      for (let k = t.pathIndex; k < t.path.length; k++) {
        if (!hasRoad(ctx, t.path[k].x, t.path[k].y)) {
          intact = false;
          break;
        }
      }
    }
    if (!intact) {
      const from = t.path[t.pathIndex] ?? t.tile;
      const to = t.path[t.pathIndex + 1];
      if (to) t.lastDir = { dx: to.x - from.x, dy: to.y - from.y };
      t.tile = { x: from.x, y: from.y };
      waitForRoute(
        t,
        `Path changed on the way to ${order ? orderLabel(ctx, order) : 'the next stop'}. Waiting for a route.`,
      );
      planLeg(ctx, t);
    }
    return;
  }
  if (t.status === 'dwelling') {
    const st = order && order.status === 'active' ? stationById(ctx, order.stopId) : null;
    const stillOk = !!st && isStationActive(ctx, st);
    if (!stillOk) {
      waitForRoute(
        t,
        `Stop ${order ? orderLabel(ctx, order) : ''} is not available. Waiting for it to come back.`,
      );
      planLeg(ctx, t);
    }
    return;
  }
  if (t.status === 'waitingForRoute') {
    planLeg(ctx, t);
  }
}

// Axis-locked line of tiles from (from) to the tile on the stronger axis of (to).
export function roadLineTiles(from: TileCoord, to: TileCoord): TileCoord[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const tiles: TileCoord[] = [];
  if (horizontal) {
    const step = dx >= 0 ? 1 : -1;
    for (let x = from.x; ; x += step) {
      tiles.push({ x, y: from.y });
      if (x === to.x) break;
    }
  } else {
    const step = dy >= 0 ? 1 : -1;
    for (let y = from.y; ; y += step) {
      tiles.push({ x: from.x, y });
      if (y === to.y) break;
    }
  }
  return tiles;
}

function validTile(a: TileCoord): boolean {
  return (
    a !== null &&
    typeof a === 'object' &&
    Number.isInteger(a.x) &&
    Number.isInteger(a.y)
  );
}

export function checkRoadLine(
  ctx: SimContext,
  from: TileCoord,
  to: TileCoord,
  mode: RoadLineMode,
): RoadLinePlan {
  if (!validTile(from) || !validTile(to)) {
    return { ok: false, error: 'Invalid tile coordinates.', tiles: [], cost: 0 };
  }
  const line = roadLineTiles(from, to);
  if (mode === 'build') {
    let cost = 0;
    for (const c of line) {
      const chk = checkRoad(ctx, c.x, c.y);
      if (!chk.ok) return { ok: false, error: chk.error, tiles: [], cost: 0 };
      cost += COSTS.roadPerTile;
    }
    if (cost > ctx.state.money) {
      return { ok: false, error: 'Not enough money for this road.', tiles: [], cost };
    }
    return { ok: true, tiles: line, cost };
  }
  const tiles = line.filter((c) => hasRoad(ctx, c.x, c.y));
  if (tiles.length === 0) {
    return { ok: false, error: 'No road to remove on this line.', tiles: [], cost: 0 };
  }
  return { ok: true, tiles, cost: 0 };
}

export function buildRoadLine(ctx: SimContext, from: TileCoord, to: TileCoord): ActionResult {
  const plan = checkRoadLine(ctx, from, to, 'build');
  if (!plan.ok) return { ok: false, error: plan.error };
  for (const c of plan.tiles) ctx.state.roads[indexOf(ctx, c.x, c.y)] = true;
  ctx.state.money -= plan.cost;
  ctx.state.buildSpend += plan.cost;
  ctx.roadVersion++;
  handleGraphChange(ctx);
  return { ok: true };
}

export function removeRoadLine(ctx: SimContext, from: TileCoord, to: TileCoord): ActionResult {
  const plan = checkRoadLine(ctx, from, to, 'remove');
  if (!plan.ok) return { ok: false, error: plan.error };
  for (const c of plan.tiles) ctx.state.roads[indexOf(ctx, c.x, c.y)] = false;
  ctx.roadVersion++;
  handleGraphChange(ctx);
  return { ok: true };
}

export function checkRoad(ctx: SimContext, x: number, y: number): ActionResult {
  if (!inBounds(ctx, x, y)) return { ok: false, error: 'Outside the map.' };
  const i = indexOf(ctx, x, y);
  if (ctx.state.heights[i] === 0) return { ok: false, error: 'Cannot build on water.' };
  if (ctx.state.roads[i]) return { ok: false, error: 'There is already a road here.' };
  if (industryAt(ctx, x, y)) return { ok: false, error: 'An industry is on this tile.' };
  if (depotAt(ctx, x, y)) return { ok: false, error: 'A depot is on this tile.' };
  if (stationAt(ctx, x, y)) return { ok: false, error: 'A truck stop is on this tile.' };
  if (townBuildingAt(ctx, x, y)) return { ok: false, error: 'A town building is on this tile.' };
  if (ctx.state.money < COSTS.roadPerTile) {
    return { ok: false, error: 'Not enough money for a road tile.' };
  }
  return { ok: true };
}

export function buildRoad(ctx: SimContext, x: number, y: number): ActionResult {
  return buildRoadLine(ctx, { x, y }, { x, y });
}

export function removeRoad(ctx: SimContext, x: number, y: number): ActionResult {
  return removeRoadLine(ctx, { x, y }, { x, y });
}

// Loose placement: any free land tile. Orientation only sets the entry tile, so a
// building with no road at its entry tile can be placed; it is inactive until connected.
export function checkDepot(ctx: SimContext, x: number, y: number): ActionResult {
  if (!inBounds(ctx, x, y)) return { ok: false, error: 'Outside the map.' };
  if (ctx.state.heights[indexOf(ctx, x, y)] === 0) return { ok: false, error: 'Cannot build on water.' };
  if (hasRoad(ctx, x, y)) return { ok: false, error: 'Cannot build a depot on a road.' };
  if (hasStructureAt(ctx, x, y) || townBuildingAt(ctx, x, y)) {
    return { ok: false, error: 'This tile is already in use.' };
  }
  if (ctx.state.money < COSTS.depotBuild) {
    return { ok: false, error: 'Not enough money for a depot.' };
  }
  return { ok: true };
}

export function buildDepot(
  ctx: SimContext,
  x: number,
  y: number,
  orientation: Orientation = 0,
): ActionResult {
  const check = checkDepot(ctx, x, y);
  if (!check.ok) return check;
  ctx.state.money -= COSTS.depotBuild;
  ctx.state.buildSpend += COSTS.depotBuild;
  ctx.state.depots.push({ id: ctx.state.nextId++, tile: { x, y }, orientation });
  ctx.structureVersion++;
  handleGraphChange(ctx);
  return { ok: true };
}

// Loose placement: any free land tile. The stop serves an industry only when one is next to it.
export function checkStation(ctx: SimContext, x: number, y: number): ActionResult {
  if (!inBounds(ctx, x, y)) return { ok: false, error: 'Outside the map.' };
  if (ctx.state.heights[indexOf(ctx, x, y)] === 0) return { ok: false, error: 'Cannot build on water.' };
  if (hasRoad(ctx, x, y)) return { ok: false, error: 'Cannot build a truck stop on a road.' };
  if (hasStructureAt(ctx, x, y) || townBuildingAt(ctx, x, y)) {
    return { ok: false, error: 'This tile is already in use.' };
  }
  if (ctx.state.money < COSTS.stationBuild) {
    return { ok: false, error: 'Not enough money for a truck stop.' };
  }
  return { ok: true };
}

export function buildStation(
  ctx: SimContext,
  x: number,
  y: number,
  orientation: Orientation = 0,
): ActionResult {
  const check = checkStation(ctx, x, y);
  if (!check.ok) return check;
  const industry = adjacentIndustry(ctx, x, y);
  const station: StationState = {
    id: ctx.state.nextId++,
    tile: { x, y },
    orientation,
    industryId: industry ? industry.id : null,
    waiting: 0,
  };
  ctx.state.money -= COSTS.stationBuild;
  ctx.state.buildSpend += COSTS.stationBuild;
  ctx.state.stations.push(station);

  // A rebuilt stop in the same place takes over ghost orders.
  const t = ctx.state.truck;
  if (t) {
    for (const o of t.orders) {
      if (o.status === 'ghost' && o.tile.x === x && o.tile.y === y) {
        o.stopId = station.id;
        o.status = 'active';
        o.ghostTicks = 0;
      }
    }
  }
  ctx.structureVersion++;
  handleGraphChange(ctx);
  return { ok: true };
}

export function bulldoze(ctx: SimContext, x: number, y: number): ActionResult {
  if (!inBounds(ctx, x, y)) return { ok: false, error: 'Outside the map.' };
  const i = indexOf(ctx, x, y);

  // Roads can be removed even when the truck is on them or driving over them.
  if (ctx.state.roads[i]) {
    ctx.state.roads[i] = false;
    ctx.roadVersion++;
    handleGraphChange(ctx);
    return { ok: true };
  }

  const depot = depotAt(ctx, x, y);
  if (depot) {
    ctx.state.depots = ctx.state.depots.filter((d) => d.id !== depot.id);
    ctx.structureVersion++;
    handleGraphChange(ctx);
    return { ok: true };
  }

  const station = stationAt(ctx, x, y);
  if (station) {
    // Give waiting cargo back to the industry, up to its cap.
    if (station.industryId !== null && station.waiting > 0) {
      const ind = ctx.state.industries.find((v) => v.id === station.industryId);
      if (ind) {
        const max = getIndustryType(ind.typeId).maxStock;
        ind.stock = Math.min(max, ind.stock + station.waiting);
      }
    }
    ctx.state.stations = ctx.state.stations.filter((st) => st.id !== station.id);
    const t = ctx.state.truck;
    if (t) {
      for (const o of t.orders) {
        if (o.stopId === station.id && o.status === 'active') {
          o.status = 'ghost';
          o.ghostTicks = SETTINGS.ghostGraceTicks;
        }
      }
    }
    ctx.structureVersion++;
    handleGraphChange(ctx);
    return { ok: true };
  }

  if (townBuildingAt(ctx, x, y)) return { ok: false, error: 'Town buildings cannot be bulldozed.' };
  if (industryAt(ctx, x, y)) return { ok: false, error: 'Industries cannot be bulldozed.' };
  return { ok: false, error: 'Nothing to bulldoze here.' };
}

// Buy the basic truck on a road tile, or at a depot whose entry tile is a road.
export function checkBuyTruck(
  ctx: SimContext,
  x: number,
  y: number,
  typeId: string = SETTINGS.defaultTruckTypeId,
): ActionResult {
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    return { ok: false, error: 'Invalid tile coordinates.' };
  }
  if (!inBounds(ctx, x, y)) return { ok: false, error: 'Outside the map.' };
  if (ctx.state.truck) return { ok: false, error: 'You already have a truck. One truck for now.' };
  const type = getTruckType(typeId);
  if (ctx.state.money < type.purchaseCost) {
    return { ok: false, error: 'Not enough money for a truck.' };
  }
  const depot = depotAt(ctx, x, y);
  if (depot) {
    if (!isDepotActive(ctx, depot)) {
      return { ok: false, error: 'Depot is not connected: its entry tile needs a road.' };
    }
    return { ok: true };
  }
  if (hasRoad(ctx, x, y)) return { ok: true };
  return { ok: false, error: 'Buy a truck on a road tile or at a connected depot.' };
}

export function buyTruck(
  ctx: SimContext,
  x: number,
  y: number,
  typeId: string = SETTINGS.defaultTruckTypeId,
): ActionResult {
  const check = checkBuyTruck(ctx, x, y, typeId);
  if (!check.ok) return check;
  const type = getTruckType(typeId);
  const depot = depotAt(ctx, x, y);
  const spawn = depot ? depotEntry(depot) : { x, y };
  ctx.state.money -= type.purchaseCost;
  ctx.state.truck = {
    id: 1,
    name: 'Truck 1',
    typeId: type.id,
    tile: { x: spawn.x, y: spawn.y },
    lastDir: { dx: 0, dy: 1 },
    orders: [],
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'idle',
    dwellTicks: 0,
    dwellReason: null,
    cargo: null,
    tripDistance: 0,
    tripTicks: 0,
    alert: null,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  };
  handleGraphChange(ctx);
  return { ok: true };
}

// --- Orders screen actions ---

export function addOrderAt(ctx: SimContext, x: number, y: number): ActionResult {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !inBounds(ctx, x, y)) {
    return { ok: false, error: 'Invalid tile coordinates.' };
  }
  const t = ctx.state.truck;
  if (!t) return { ok: false, error: 'Buy a truck first.' };
  const st = stationForOrderClick(ctx, x, y);
  if (!st) return { ok: false, error: 'Click a truck stop or its road entry tile to add an order.' };
  t.orders.push({
    id: ctx.state.nextId++,
    stopId: st.id,
    tile: { x: st.tile.x, y: st.tile.y },
    load: 'load',
    status: 'active',
    ghostTicks: 0,
  });
  if (t.currentOrder < 0) {
    resumeOrders(ctx, t, -1, false);
  } else if (t.status === 'idle' || t.status === 'waitingForRoute') {
    planLeg(ctx, t);
  }
  return { ok: true };
}

export function removeOrder(ctx: SimContext, index: number): ActionResult {
  const t = ctx.state.truck;
  if (!t) return { ok: false, error: 'Buy a truck first.' };
  if (!Number.isInteger(index) || index < 0 || index >= t.orders.length) {
    return { ok: false, error: 'No such order.' };
  }
  const wasCurrent = index === t.currentOrder;
  t.orders.splice(index, 1);
  if (t.orders.length === 0) {
    stopTruck(t, null);
    return { ok: true };
  }
  if (index < t.currentOrder) t.currentOrder--;
  if (wasCurrent) {
    resumeOrders(ctx, t, index < t.orders.length ? index : 0, false);
  } else if (t.status === 'idle') {
    resumeOrders(ctx, t, -1, false);
  }
  return { ok: true };
}

export function moveOrder(ctx: SimContext, index: number, dir: -1 | 1): ActionResult {
  const t = ctx.state.truck;
  if (!t) return { ok: false, error: 'Buy a truck first.' };
  const j = index + dir;
  if (!Number.isInteger(index) || index < 0 || index >= t.orders.length || j < 0 || j >= t.orders.length) {
    return { ok: false, error: 'Cannot move this order.' };
  }
  const tmp = t.orders[index];
  t.orders[index] = t.orders[j];
  t.orders[j] = tmp;
  if (t.currentOrder === index) t.currentOrder = j;
  else if (t.currentOrder === j) t.currentOrder = index;
  return { ok: true };
}

export function setOrderLoad(ctx: SimContext, index: number, load: LoadCondition): ActionResult {
  const t = ctx.state.truck;
  if (!t) return { ok: false, error: 'Buy a truck first.' };
  const order = t.orders[index];
  if (!order) return { ok: false, error: 'No such order.' };
  if (load !== 'load' && load !== 'full') return { ok: false, error: 'Unknown load condition.' };
  order.load = load;
  // If the truck is waiting for a full load here and the rule turns into "load if available", it can leave.
  if (
    index === t.currentOrder &&
    load === 'load' &&
    t.status === 'dwelling' &&
    t.dwellReason === 'fullLoad'
  ) {
    t.dwellReason = 'dwell';
    t.dwellTicks = SETTINGS.stationDwellTicks;
    t.alert = null;
  }
  // If the truck is still at a stop with a partial load and the rule turns into "full load",
  // it stays until the truck is full instead of leaving after the normal stop wait.
  if (
    index === t.currentOrder &&
    load === 'full' &&
    t.status === 'dwelling' &&
    t.dwellReason === 'dwell' &&
    order.status === 'active'
  ) {
    const st = stationById(ctx, order.stopId);
    const linked =
      st && st.industryId !== null
        ? ctx.state.industries.find((v) => v.id === st.industryId) ?? null
        : null;
    const truckType = getTruckType(t.typeId);
    const alreadyFull = !!t.cargo && t.cargo.amount >= truckType.capacity;
    if (st && isStationActive(ctx, st) && linked && !alreadyFull) {
      const outputCargoId = getIndustryType(linked.typeId).outputCargoId;
      if (outputCargoId && (!t.cargo || t.cargo.typeId === outputCargoId)) {
        if (fullLoadPossible(t, st, linked, truckType.capacity)) {
          t.dwellReason = 'fullLoad';
          t.dwellTicks = 0;
          t.alert = null;
        } else {
          t.alert = `Not enough ${getCargoType(outputCargoId).name} here to fill the truck.`;
        }
      }
    }
  }
  return { ok: true };
}

export function toggleOrderLoad(ctx: SimContext, index: number): ActionResult {
  const t = ctx.state.truck;
  const order = t?.orders[index];
  if (!t || !order) return { ok: false, error: 'No such order.' };
  return setOrderLoad(ctx, index, order.load === 'full' ? 'load' : 'full');
}

export function clearOrders(ctx: SimContext): void {
  const t = ctx.state.truck;
  if (!t) return;
  t.orders = [];
  stopTruck(t, null);
}
