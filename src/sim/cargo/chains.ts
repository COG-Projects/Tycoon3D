// Production chain helpers for the five Stage 1 chains (CRG-005). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// The helpers connect the chain data to the live cargo, industry and vehicle rules:
// - chainLinkFlow and chainFlows compute the producer output rate, consumer input rate and
//   maximum cargo flow per day from the catalog recipes.
// - validateProductionChain checks that links use real industries and cargos, that every
//   source makes the cargo, every destination takes the cargo, each chain has a producer, a
//   processor and a consumer, and every industry in the chain is reachable from a producer.
// - simulateProductionChain runs the shared CRG-011 production and consumer demand world
//   for a chain. Each day it moves whole cargo units along the links at the link flow rate,
//   so the test can check producer outputs, processor inputs and consumer acceptance.
// - ensureChainIndustriesOnMap adds missing chain industries to a generated map state on
//   free flat lowland tiles. Existing generated industries are kept.
// - estimateTruckRouteProfit and findProfitableChainRoutes use the shared CRG-010 payment
//   engine and the Stage 1 truck running costs. Distance on a generated map without roads
//   is the Manhattan distance between the two industry anchor tiles.
//
// The chain simulation and placement helpers are read/write on the state or production
// world passed in and deterministic: no wall clock, no unseeded random.

import { CARGO_BY_ID } from '../../data/cargo/catalog';
import type { TruckVehicleType } from '../../data/vehicles/types';
import { SETTINGS } from '../../data/settings';
import {
  INDUSTRY_BY_ID,
  getIndustry,
  getRecipe,
  type ChainLink,
  type IndustryKind,
} from '../../data/industries/catalog';
import {
  PRODUCTION_CHAINS,
  PRODUCTION_CHAIN_IDS,
  type ProductionChainDef,
} from '../../data/industries/chains';
import { FLEET_VEHICLE_REGISTRY } from '../fleet/actions';
import type { VehicleRegistry } from '../unlocks/registry';
import type { GameState, IndustryState, TileCoord } from '../types';
import { calculatePayment } from './payments';
import {
  advanceProductionDays,
  createProductionWorld,
  deliverCargoToIndustry,
  productionStock,
  takeIndustryStock,
  type ProductionWorld,
} from './production';

export interface ChainLinkFlow {
  cargoId: string;
  from: string;
  to: string;
  /** Whole cargo units the source can make per day at full supply. */
  producedPerDay: number;
  /** Whole cargo units the destination takes per day at full supply. */
  consumedPerDay: number;
  /** Most whole cargo units per day that both ends can support. */
  maxFlowPerDay: number;
  fromRecipeIds: readonly string[];
  toRecipeIds: readonly string[];
}

export interface ChainRoles {
  producers: string[];
  processors: string[];
  consumers: string[];
}

export interface ChainSimulationResult {
  chainId: string;
  days: number;
  /** Whole cargo units produced per industry type and cargo id. */
  produced: Record<string, Record<string, number>>;
  /** Whole cargo units consumed by consumers per industry type and cargo id. */
  consumed: Record<string, Record<string, number>>;
  /** Whole cargo units moved along chain links per cargo id. */
  moved: Record<string, number>;
  /** Whole cargo units accepted by the destination per cargo id. */
  accepted: Record<string, number>;
  /** Whole cargo units refused by a full destination per cargo id. */
  rejected: Record<string, number>;
  /** Final whole units on hand per industry type and cargo id (non-zero only). */
  stocks: Record<string, Record<string, number>>;
}

export interface TruckRouteProfitEstimate {
  cargoId: string;
  distanceTiles: number;
  truckTypeId: string;
  truckName: string;
  loadPerTrip: number;
  supplyUnitsPerDay: number;
  /** One-way travel ticks from pickup to delivery. */
  tripTicks: number;
  /** Full round trip including dwell at both stops. */
  roundTripTicks: number;
  paymentPerTrip: number;
  tripsPerDay: number;
  revenuePerDay: number;
  runningCostPerDay: number;
  profitPerDay: number;
  profitable: boolean;
}

export interface ChainRouteEstimate extends TruckRouteProfitEstimate {
  chainId: string;
  linkIndex: number;
  fromIndustry: string;
  toIndustry: string;
  fromIndustryId: number;
  toIndustryId: number;
}

export interface ChainRouteReport {
  chainId: string;
  name: string;
  routes: ChainRouteEstimate[];
  best: ChainRouteEstimate | null;
  bestProfitable: ChainRouteEstimate | null;
}

function roundRate(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function addCargoCounts(
  target: Record<string, number>,
  cargoId: string,
  amount: number,
): void {
  if (amount <= 0) return;
  target[cargoId] = (target[cargoId] ?? 0) + amount;
}

function addIndustryCounts(
  target: Record<string, Record<string, number>>,
  source: Record<string, Record<string, number>>,
): void {
  for (const [typeId, counts] of Object.entries(source)) {
    const bucket = target[typeId] ?? (target[typeId] = {});
    for (const [cargoId, amount] of Object.entries(counts)) {
      bucket[cargoId] = (bucket[cargoId] ?? 0) + amount;
    }
  }
}

function productionRateFor(
  industryId: string,
  cargoId: string,
): { rate: number; recipeIds: string[] } {
  const industry = getIndustry(industryId);
  let rate = 0;
  const recipeIds: string[] = [];
  for (const recipeId of industry.recipeIds) {
    const recipe = getRecipe(recipeId);
    let amount = 0;
    for (const io of [...recipe.outputs, ...recipe.byproducts]) {
      if (io.cargoId === cargoId) amount += io.amount;
    }
    if (amount > 0) {
      recipeIds.push(recipeId);
      rate += amount * recipe.batchesPerDay;
    }
  }
  return { rate: roundRate(rate), recipeIds };
}

function consumptionRateFor(
  industryId: string,
  cargoId: string,
): { rate: number; recipeIds: string[] } {
  const industry = getIndustry(industryId);
  let rate = 0;
  const recipeIds: string[] = [];
  for (const recipeId of industry.recipeIds) {
    const recipe = getRecipe(recipeId);
    let amount = 0;
    for (const io of recipe.inputs) {
      if (io.cargoId === cargoId) amount += io.amount;
    }
    if (amount > 0) {
      recipeIds.push(recipeId);
      rate += amount * recipe.batchesPerDay;
    }
  }
  return { rate: roundRate(rate), recipeIds };
}

/** Producer output, destination input and maximum flow per day for one chain link. */
export function chainLinkFlow(link: ChainLink): ChainLinkFlow {
  const produced = productionRateFor(link.from, link.cargoId);
  const consumed = consumptionRateFor(link.to, link.cargoId);
  return {
    cargoId: link.cargoId,
    from: link.from,
    to: link.to,
    producedPerDay: produced.rate,
    consumedPerDay: consumed.rate,
    maxFlowPerDay: roundRate(Math.min(produced.rate, consumed.rate)),
    fromRecipeIds: Object.freeze(produced.recipeIds),
    toRecipeIds: Object.freeze(consumed.recipeIds),
  };
}

/** Flow for every link of a chain, in link order. */
export function chainFlows(chain: ProductionChainDef): ChainLinkFlow[] {
  return chain.links.map((link) => chainLinkFlow(link));
}

function roleForKind(kind: IndustryKind): keyof ChainRoles {
  if (kind === 'producer') return 'producers';
  if (kind === 'processor') return 'processors';
  return 'consumers';
}

/** Roles derived from the catalog industry kinds of every industry in the chain links. */
export function deriveChainRoles(chain: ProductionChainDef): ChainRoles {
  const roles: ChainRoles = { producers: [], processors: [], consumers: [] };
  const seen = new Set<string>();
  for (const link of chain.links) {
    for (const industryId of [link.from, link.to]) {
      if (seen.has(industryId)) continue;
      seen.add(industryId);
      const industry = getIndustry(industryId);
      roles[roleForKind(industry.kind)].push(industryId);
    }
  }
  return roles;
}

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  if (set.size !== a.length) return false;
  return b.every((id) => set.has(id));
}

/**
 * Validate one production chain against the catalog. Returns one message per problem,
 * or an empty list when the chain is valid.
 */
export function validateProductionChain(chain: ProductionChainDef): string[] {
  const errors: string[] = [];
  if (!chain || typeof chain !== 'object') return ['Production chain is missing.'];
  const label = typeof chain.id === 'string' && chain.id.length > 0 ? chain.id : '(unknown)';
  if (typeof chain.id !== 'string' || chain.id.length === 0) {
    errors.push('Production chain id is required.');
  }
  if (!Array.isArray(chain.links) || chain.links.length === 0) {
    errors.push(`Chain ${label}: needs at least one link.`);
    return errors;
  }

  const derived = new Map<string, IndustryKind>();
  chain.links.forEach((link, index) => {
    const where = `Chain ${label} link ${index}`;
    const fromDef = INDUSTRY_BY_ID.get(link.from);
    const toDef = INDUSTRY_BY_ID.get(link.to);
    if (!fromDef) errors.push(`${where}: unknown source industry ${String(link.from)}.`);
    if (!toDef) errors.push(`${where}: unknown destination industry ${String(link.to)}.`);
    if (!CARGO_BY_ID.has(link.cargoId)) {
      errors.push(`${where}: unknown cargo ${String(link.cargoId)}.`);
    }
    if (!fromDef || !toDef || !CARGO_BY_ID.has(link.cargoId)) return;
    derived.set(fromDef.id, fromDef.kind);
    derived.set(toDef.id, toDef.kind);
    if (fromDef.kind === 'consumer') {
      errors.push(`${where}: consumer ${fromDef.id} cannot ship cargo.`);
    }
    if (toDef.kind === 'producer') {
      errors.push(`${where}: producer ${toDef.id} cannot receive cargo.`);
    }
    const flow = chainLinkFlow(link);
    if (flow.producedPerDay <= 0) {
      errors.push(`${where}: ${fromDef.id} does not produce ${link.cargoId}.`);
    }
    if (flow.consumedPerDay <= 0) {
      errors.push(`${where}: ${toDef.id} does not consume ${link.cargoId}.`);
    }
  });

  const linkedRoles: ChainRoles = { producers: [], processors: [], consumers: [] };
  for (const [industryId, kind] of derived) linkedRoles[roleForKind(kind)].push(industryId);
  linkedRoles.producers.sort();
  linkedRoles.processors.sort();
  linkedRoles.consumers.sort();

  const declared: ChainRoles = {
    producers: [...(chain.producers ?? [])],
    processors: [...(chain.processors ?? [])],
    consumers: [...(chain.consumers ?? [])],
  };
  for (const role of ['producers', 'processors', 'consumers'] as const) {
    if (declared[role].length === 0) {
      errors.push(`Chain ${label}: needs at least one ${role.slice(0, -1)}.`);
    }
    if (!sameIdSet(declared[role], linkedRoles[role])) {
      errors.push(
        `Chain ${label}: ${role} must match the linked ${role}: ${linkedRoles[role].join(', ') || 'none'}.`,
      );
    }
  }

  for (const processorId of linkedRoles.processors) {
    const hasInput = chain.links.some((link) => link.to === processorId);
    const hasOutput = chain.links.some((link) => link.from === processorId);
    if (!hasInput || !hasOutput) {
      errors.push(
        `Chain ${label}: processor ${processorId} must have an input link and an output link.`,
      );
    }
  }

  // Every linked industry must be reachable from a producer.
  const reachable = new Set<string>(linkedRoles.producers);
  let changed = true;
  while (changed) {
    changed = false;
    for (const link of chain.links) {
      if (reachable.has(link.from) && !reachable.has(link.to)) {
        reachable.add(link.to);
        changed = true;
      }
    }
  }
  for (const industryId of derived.keys()) {
    if (!reachable.has(industryId)) {
      errors.push(`Chain ${label}: ${industryId} is not reachable from a producer.`);
    }
  }
  const reachesConsumer = linkedRoles.consumers.some((consumerId) => reachable.has(consumerId));
  if (linkedRoles.consumers.length > 0 && !reachesConsumer) {
    errors.push(`Chain ${label}: no consumer is reachable from a producer.`);
  }
  return errors;
}

/** Validate the five Stage 1 production chains. Returns an empty list when all are valid. */
export function validateProductionChains(
  chains: readonly ProductionChainDef[] = PRODUCTION_CHAINS,
): string[] {
  const errors: string[] = [];
  if (chains.length !== PRODUCTION_CHAIN_IDS.length) {
    errors.push(
      `Expected ${PRODUCTION_CHAIN_IDS.length} production chains, got ${chains.length}.`,
    );
  }
  const ids = new Set<string>();
  for (const chain of chains) {
    if (ids.has(chain.id)) errors.push(`Duplicate production chain id: ${chain.id}.`);
    ids.add(chain.id);
    errors.push(...validateProductionChain(chain));
  }
  for (const id of PRODUCTION_CHAIN_IDS) {
    if (!ids.has(id)) errors.push(`Missing production chain: ${id}.`);
  }
  return errors;
}

/**
 * Simulate a chain in the shared CRG-011 production world. Each day recipes advance, then
 * whole cargo units move along every link up to the cumulative link flow. Consumer
 * deliveries use the shared CRG-012 demand account. Returns the totals and final stocks.
 */
export function simulateProductionChain(
  chain: ProductionChainDef,
  days = 10,
): ChainSimulationResult {
  if (!Number.isInteger(days) || days < 0) {
    throw new Error('Chain simulation days must be a non-negative whole number.');
  }
  const flows = chainFlows(chain);
  for (let index = 0; index < flows.length; index++) {
    if (!(flows[index].maxFlowPerDay > 0)) {
      throw new Error(
        `Chain ${chain.id} link ${index} cannot move ${chain.links[index].cargoId} from ${chain.links[index].from} to ${chain.links[index].to}.`,
      );
    }
  }
  const typeIds = [
    ...new Set(chain.links.flatMap((link) => [link.from, link.to])),
  ].sort();
  const world: ProductionWorld = createProductionWorld(
    typeIds.map((typeId) => ({ typeId })),
  );
  const result: ChainSimulationResult = {
    chainId: chain.id,
    days,
    produced: {},
    consumed: {},
    moved: {},
    accepted: {},
    rejected: {},
    stocks: {},
  };
  const movedSoFar = new Array<number>(flows.length).fill(0);

  for (let day = 1; day <= days; day++) {
    const tick = advanceProductionDays(world, 1);
    addIndustryCounts(result.produced, tick.produced);
    addIndustryCounts(result.consumed, tick.consumed);
    for (let index = 0; index < flows.length; index++) {
      const flow = flows[index];
      const link = chain.links[index];
      const allowedTotal = Math.floor(flow.maxFlowPerDay * day + 1e-9);
      let remaining = allowedTotal - movedSoFar[index];
      while (remaining > 0) {
        if (productionStock(world, link.from, link.cargoId) < 1) break;
        const taken = takeIndustryStock(world, link.from, link.cargoId, 1);
        if (taken.taken < 1) break;
        const delivered = deliverCargoToIndustry(world, link.to, link.cargoId, 1);
        if (delivered.accepted > 0) {
          addCargoCounts(result.moved, link.cargoId, delivered.accepted);
          addCargoCounts(result.accepted, link.cargoId, delivered.accepted);
          movedSoFar[index] += 1;
          remaining -= 1;
        } else {
          addCargoCounts(result.rejected, link.cargoId, delivered.rejected);
          // Put the refused unit back at the source when the source takes inputs, so a
          // full destination does not leak stock from the simulation.
          deliverCargoToIndustry(world, link.from, link.cargoId, 1);
          break;
        }
      }
    }
  }

  const cargoIds = [...new Set(chain.links.map((link) => link.cargoId))].sort();
  for (const typeId of typeIds) {
    const stock: Record<string, number> = {};
    for (const cargoId of cargoIds) {
      const amount = productionStock(world, typeId, cargoId);
      if (amount > 0) stock[cargoId] = amount;
    }
    result.stocks[typeId] = stock;
  }
  return result;
}

/**
 * Add missing industries of a chain to a map state on free flat lowland tiles (height 1).
 * Existing industries of the same type are kept, so generated maps keep their placements.
 * Returns the new industries in placement order. Deterministic row-major scan.
 */
export function ensureChainIndustriesOnMap(
  state: GameState,
  chain: ProductionChainDef,
): IndustryState[] {
  if (!state || !Array.isArray(state.industries)) {
    throw new Error('Chain placement needs a game state with industries.');
  }
  const size = state.mapSize;
  if (!Number.isInteger(size) || size < 1) {
    throw new Error('Chain placement needs a positive whole map size.');
  }
  if (!Array.isArray(state.heights) || state.heights.length !== size * size) {
    throw new Error('Chain placement needs heights for every map tile.');
  }
  const occupied = new Uint8Array(size * size);
  const mark = (tile: TileCoord | undefined | null): void => {
    if (!tile) return;
    if (
      !Number.isInteger(tile.x) ||
      !Number.isInteger(tile.y) ||
      tile.x < 0 ||
      tile.y < 0 ||
      tile.x >= size ||
      tile.y >= size
    ) {
      return;
    }
    occupied[tile.y * size + tile.x] = 1;
  };
  for (const industry of state.industries) {
    for (const tile of industry.tiles ?? []) mark(tile);
  }
  for (const town of state.towns ?? []) {
    for (const building of town.buildings ?? []) mark(building.tile);
  }
  for (const depot of state.depots ?? []) mark(depot.tile);
  for (const station of state.stations ?? []) mark(station.tile);
  for (let index = 0; index < state.roads.length; index++) {
    if (state.roads[index]) occupied[index] = 1;
  }

  const existingTypes = new Set(state.industries.map((industry) => industry.typeId));
  const orderedTypes: string[] = [];
  for (const link of chain.links) {
    for (const typeId of [link.from, link.to]) {
      if (!existingTypes.has(typeId) && !orderedTypes.includes(typeId)) {
        orderedTypes.push(typeId);
      }
    }
  }

  const added: IndustryState[] = [];
  let nextId = state.nextId;
  for (const typeId of orderedTypes) {
    const def = getIndustry(typeId);
    let placed: IndustryState | null = null;
    for (let y = 0; y < size && placed === null; y++) {
      for (let x = 0; x < size; x++) {
        const tiles: TileCoord[] = [];
        let fits = true;
        for (const [dx, dy] of def.footprint) {
          const tx = x + dx;
          const ty = y + dy;
          if (tx < 0 || ty < 0 || tx >= size || ty >= size) {
            fits = false;
            break;
          }
          const index = ty * size + tx;
          if (state.heights[index] !== 1 || occupied[index]) {
            fits = false;
            break;
          }
          tiles.push({ x: tx, y: ty });
        }
        if (!fits) continue;
        const anchorInFootprint = tiles.some((tile) => tile.x === x && tile.y === y);
        const industry: IndustryState = {
          id: nextId++,
          typeId,
          tile: anchorInFootprint ? { x, y } : { ...tiles[0] },
          rotation: 0,
          tiles,
          stock: 0,
          inputStock: 0,
        };
        for (const tile of tiles) mark(tile);
        state.industries.push(industry);
        existingTypes.add(typeId);
        added.push(industry);
        placed = industry;
        break;
      }
    }
    if (placed === null) {
      throw new Error(`No free flat lowland tile to place ${typeId} on the ${size}x${size} map.`);
    }
  }
  state.nextId = nextId;
  return added;
}

/**
 * Estimate the daily profit of a truck route for one cargo. When truckTypeId is missing,
 * picks the Stage 1 truck with the highest daily profit (ties: lower purchase cost, then id).
 */
export function estimateTruckRouteProfit(
  cargoId: string,
  distanceTiles: number,
  supplyUnitsPerDay: number,
  truckTypeId?: string,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): TruckRouteProfitEstimate {
  if (!CARGO_BY_ID.has(cargoId)) throw new Error(`Unknown cargo: ${cargoId}`);
  if (typeof distanceTiles !== 'number' || !Number.isFinite(distanceTiles) || distanceTiles < 0) {
    throw new Error('Route distance must be a finite number that is zero or more.');
  }
  if (
    typeof supplyUnitsPerDay !== 'number' ||
    !Number.isFinite(supplyUnitsPerDay) ||
    supplyUnitsPerDay <= 0
  ) {
    throw new Error('Route supply must be a finite number above zero.');
  }
  const effectiveDistance = Math.max(1, distanceTiles);
  const compute = (truck: TruckVehicleType): TruckRouteProfitEstimate => {
    const loadPerTrip = Math.max(
      1,
      Math.min(Math.floor(truck.capacity), Math.floor(SETTINGS.stopCargoCap)),
    );
    const tripTicks = Math.max(
      1,
      Math.ceil((effectiveDistance / truck.speedTilesPerSec) * SETTINGS.ticksPerSecond),
    );
    const roundTripTicks = 2 * (tripTicks + SETTINGS.stationDwellTicks);
    const paymentPerTrip = calculatePayment({
      cargoId,
      amount: loadPerTrip,
      distanceTiles: effectiveDistance,
      tripTicks,
      vehicle: { transport: 'truck', unitTypes: [truck] },
    }).payment;
    const tripsPerDay = Math.min(
      supplyUnitsPerDay / loadPerTrip,
      SETTINGS.ticksPerDay / roundTripTicks,
    );
    const revenuePerDay = roundMoney(paymentPerTrip * tripsPerDay);
    const runningCostPerDay = roundMoney(truck.runningCostPerDay);
    const profitPerDay = roundMoney(revenuePerDay - runningCostPerDay);
    return {
      cargoId,
      distanceTiles: effectiveDistance,
      truckTypeId: truck.id,
      truckName: truck.name,
      loadPerTrip,
      supplyUnitsPerDay: roundRate(supplyUnitsPerDay),
      tripTicks,
      roundTripTicks,
      paymentPerTrip,
      tripsPerDay: Math.round(tripsPerDay * 1_000_000) / 1_000_000,
      revenuePerDay,
      runningCostPerDay,
      profitPerDay,
      profitable: profitPerDay > 0,
    };
  };

  if (truckTypeId !== undefined) {
    const type = registry.byId.get(truckTypeId);
    if (!type) throw new Error(`Unknown vehicle type: ${truckTypeId}`);
    if (type.transport !== 'truck') {
      throw new Error(`Vehicle type ${truckTypeId} is a ${type.transport}, not a truck.`);
    }
    return compute(type as TruckVehicleType);
  }

  const candidates = registry.types
    .filter((type) => type.transport === 'truck')
    .map((type) => compute(type as TruckVehicleType));
  if (candidates.length === 0) throw new Error('No truck type is available for the route.');
  candidates.sort((a, b) => {
    if (a.profitPerDay !== b.profitPerDay) return b.profitPerDay - a.profitPerDay;
    const typeA = registry.byId.get(a.truckTypeId);
    const typeB = registry.byId.get(b.truckTypeId);
    const costA = typeA?.purchaseCost ?? 0;
    const costB = typeB?.purchaseCost ?? 0;
    if (costA !== costB) return costA - costB;
    return a.truckTypeId < b.truckTypeId ? -1 : a.truckTypeId > b.truckTypeId ? 1 : 0;
  });
  return candidates[0];
}

function bestRoute(
  routes: readonly ChainRouteEstimate[],
): ChainRouteEstimate | null {
  let best: ChainRouteEstimate | null = null;
  for (const route of routes) {
    if (
      best === null ||
      route.profitPerDay > best.profitPerDay ||
      (route.profitPerDay === best.profitPerDay &&
        (route.truckTypeId < best.truckTypeId ||
          (route.truckTypeId === best.truckTypeId && route.linkIndex < best.linkIndex)))
    ) {
      best = route;
    }
  }
  return best;
}

/**
 * Estimate every chain link route that has both industries on the map, using Manhattan
 * distance between the two anchor tiles and the shared payment engine. Returns one report
 * per chain with the best route and the best profitable route.
 */
export function findProfitableChainRoutes(
  state: GameState,
  chains: readonly ProductionChainDef[] = PRODUCTION_CHAINS,
  options: { registry?: VehicleRegistry } = {},
): ChainRouteReport[] {
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const byType = new Map<string, IndustryState>();
  for (const industry of [...state.industries].sort((a, b) => a.id - b.id)) {
    if (!byType.has(industry.typeId)) byType.set(industry.typeId, industry);
  }
  return chains.map((chain) => {
    const routes: ChainRouteEstimate[] = [];
    chain.links.forEach((link, linkIndex) => {
      const from = byType.get(link.from);
      const to = byType.get(link.to);
      if (!from || !to) return;
      const flow = chainLinkFlow(link);
      if (!(flow.maxFlowPerDay > 0)) return;
      const distanceTiles = Math.max(
        1,
        Math.abs(from.tile.x - to.tile.x) + Math.abs(from.tile.y - to.tile.y),
      );
      const estimate = estimateTruckRouteProfit(
        link.cargoId,
        distanceTiles,
        flow.maxFlowPerDay,
        undefined,
        registry,
      );
      routes.push({
        ...estimate,
        chainId: chain.id,
        linkIndex,
        fromIndustry: link.from,
        toIndustry: link.to,
        fromIndustryId: from.id,
        toIndustryId: to.id,
      });
    });
    return {
      chainId: chain.id,
      name: chain.name,
      routes,
      best: bestRoute(routes),
      bestProfitable: bestRoute(routes.filter((route) => route.profitable)),
    };
  });
}
