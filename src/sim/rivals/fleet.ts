// AI fleet manager for rival companies (RIV-003). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// The manager runs a rival fleet with the same actions and rules as the player:
// - Growth uses the RIV-002 network planner and creates a route with the RIV-001 route
//   action, then buys a vehicle for that route with the RIV-001 buy action. Costs, draft
//   checks, ledger entries and route rules come from those shared actions.
// - Assignment mirrors the player route assignment: the route must exist and match the
//   vehicle transport. The order index resets so the RIV-003 state machine plans the first
//   leg on its next tick.
// - Replacement buys a new vehicle of the same type, wagons, name, tile and route, then
//   sells the old vehicle through the RIV-001 sell action and the shared ECO-004 resale
//   model. If cash is short, it sells first and buys with the resale credit.
// - Loss response sells a vehicle whose running costs are above its delivery income.
// - Stuck response detects alerts, missing or mismatched routes, empty routes and reported
//   stuck vehicle IDs. It reassigns the vehicle to another route of the same transport when
//   one has a free slot, otherwise replaces it on its route, otherwise sells it.
// - Every transport kind (truck, train, boat and plane) uses the same actions. A caller can
//   pass a vehicle registry with the plane and boat types until their rosters are wired in.
//
// The manager is stateless: it reads the company state and changes it through the rival
// company actions. Options are validated before a call changes anything it can avoid.

import { SETTINGS } from '../../data/settings';
import { quoteVehicleResale } from '../economy/resale';
import { FLEET_VEHICLE_REGISTRY } from '../fleet/actions';
import type { TransportKind, VehicleState } from '../fleet/types';
import type { GameState } from '../types';
import type { VehicleRegistry } from '../unlocks/registry';
import {
  addRivalRoute,
  buyRivalVehicle,
  sellRivalVehicle,
  type RivalCompanyState,
  type RivalRouteOrderInput,
} from './company';
import {
  planRivalNetwork,
  type PlannedRoute,
  type PlannedStop,
  type PlannerOptions,
} from './planner';

export const RIVAL_FLEET_RULES = Object.freeze({
  defaultReserveCash: 0,
  defaultMaxNewRoutes: 1,
  defaultMaxRoutes: 3,
  defaultMaxVehiclesPerRoute: 2,
  defaultMinProfitPerDay: 1,
  defaultReplaceCondition: 0.25,
  defaultReplaceAgeDays: 8 * 365,
  defaultLossTolerance: 0,
});

export interface RivalFleetOptions {
  // Vehicle type lookup. Default: FLEET_VEHICLE_REGISTRY (trucks and rail). Pass a registry
  // with plane and boat types to run those kinds too.
  registry?: VehicleRegistry;
  // Cash kept back from growth plans. Default 0.
  reserveCash?: number;
  // Most new routes to add in one growth call. Default 1.
  maxNewRoutes?: number;
  // Most routes the company will hold after growth. Default 3.
  maxRoutes?: number;
  // Planner cap for plans in one call. Default: the planned number of new routes.
  maxPlans?: number;
  // Lowest planned daily profit in whole dollars. Default 1.
  minProfitPerDay?: number;
  // Transport kinds growth can plan. Default: all four planner modes.
  modes?: readonly TransportKind[];
  // Stop IDs for a planned route: [pickup stop ID, delivery stop ID]. Default: a
  // deterministic ID from the stop tile.
  stopIds?: (plan: PlannedRoute, index: number) => readonly [number, number];
  // Prefix for new route names. Default: the company name.
  routeNamePrefix?: string;
  // Most vehicles that one route can hold during stuck reassignment. Default 2.
  maxVehiclesPerRoute?: number;
  // Replace when the weakest unit condition is at most this value. Default 0.25.
  replaceCondition?: number;
  // Replace when the oldest unit reaches this age in days. Default 8 years.
  replaceAgeDays?: number;
  // Sell when running costs exceed income by more than this many dollars. Default 0.
  lossTolerance?: number;
  // Vehicle IDs reported stuck by an external movement check.
  stuckVehicleIds?: readonly number[];
}

export interface RivalFleetAction {
  kind:
    | 'add_route'
    | 'buy_vehicle'
    | 'assign_vehicle'
    | 'sell_vehicle'
    | 'replace_vehicle'
    | 'recover_vehicle';
  reason: string;
  ok: boolean;
  transport?: TransportKind;
  vehicleId?: number;
  replacementVehicleId?: number;
  routeId?: number | null;
  cost?: number;
  resale?: number;
  error?: string;
}

export interface RivalFleetReport {
  actions: RivalFleetAction[];
  routesAdded: number;
  bought: number;
  assigned: number;
  sold: number;
  replaced: number;
  recovered: number;
}

export type RivalAssignVehicleResult =
  | { ok: true; vehicle: VehicleState; previousRouteId: number | null }
  | { ok: false; error: string };

export type RivalReplaceVehicleResult =
  | {
      ok: true;
      oldVehicle: VehicleState;
      newVehicle: VehicleState;
      cost: number;
      resale: number;
    }
  | { ok: false; error: string };

function emptyReport(): RivalFleetReport {
  return {
    actions: [],
    routesAdded: 0,
    bought: 0,
    assigned: 0,
    sold: 0,
    replaced: 0,
    recovered: 0,
  };
}

function mergeReport(target: RivalFleetReport, source: RivalFleetReport): void {
  target.actions.push(...source.actions);
  target.routesAdded += source.routesAdded;
  target.bought += source.bought;
  target.assigned += source.assigned;
  target.sold += source.sold;
  target.replaced += source.replaced;
  target.recovered += source.recovered;
}

function readNumberOption(
  value: number | undefined,
  fallback: number,
  name: string,
  min: number,
  max = Infinity,
): number {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  ) {
    throw new Error(
      `Rival fleet ${name} must be a finite number from ${min} to ${String(max)}.`,
    );
  }
  return value;
}

function readCountOption(
  value: number | undefined,
  fallback: number,
  name: string,
  min: number,
): number {
  const number = readNumberOption(value, fallback, name, min);
  if (!Number.isInteger(number)) {
    throw new Error(`Rival fleet ${name} must be a whole number.`);
  }
  return number;
}

/** Deterministic positive stop ID for a planner stop tile. */
export function defaultRivalStopId(stop: Pick<PlannedStop, 'tile'>): number {
  return 1 + Math.max(0, stop.tile.y) * 1_000_000 + Math.max(0, stop.tile.x);
}

/**
 * Assign a rival vehicle to a route or clear its route. Mirrors the player assignment:
 * the route must exist and match the vehicle transport. Resets progress and the alert so
 * the route state machine starts the first valid order on its next tick.
 */
export function assignRivalVehicle(
  company: RivalCompanyState,
  vehicleId: number,
  routeId: number | null,
): RivalAssignVehicleResult {
  if (!Number.isInteger(vehicleId) || vehicleId < 1) {
    return { ok: false, error: 'Vehicle ID must be a positive integer.' };
  }
  const vehicle = company.vehicles.find((item) => item.id === vehicleId);
  if (!vehicle) return { ok: false, error: `Unknown vehicle: ${vehicleId}.` };
  let ordersLength = 0;
  if (routeId !== null) {
    if (!Number.isInteger(routeId) || routeId < 1) {
      return { ok: false, error: 'Route ID must be a positive integer or null.' };
    }
    const route = company.routes.find((item) => item.id === routeId);
    if (!route) return { ok: false, error: `Unknown route: ${routeId}.` };
    if (route.transport !== vehicle.transport) {
      return {
        ok: false,
        error: `Route ${routeId} is a ${route.transport} route, not a ${vehicle.transport} route.`,
      };
    }
    ordersLength = route.orders.length;
  }

  const previousRouteId = vehicle.routeId;
  vehicle.routeId = routeId;
  vehicle.currentOrder = routeId !== null && ordersLength > 0 ? 0 : -1;
  vehicle.path = [];
  vehicle.pathIndex = 0;
  vehicle.progress = 0;
  vehicle.dwellTicks = 0;
  vehicle.dwellReason = null;
  vehicle.alert = null;
  vehicle.status = 'idle';
  return { ok: true, vehicle, previousRouteId };
}

// --- Growth ---

/**
 * Plan new trade routes with RIV-002 and open one vehicle for each route with the same
 * route and buy actions as the player. Stops in the planner output are plans; their IDs
 * come from options.stopIds or from the deterministic tile formula.
 */
export function growRivalFleet(
  state: GameState,
  company: RivalCompanyState,
  options: RivalFleetOptions = {},
): RivalFleetReport {
  const report = emptyReport();
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const reserve = readNumberOption(
    options.reserveCash,
    RIVAL_FLEET_RULES.defaultReserveCash,
    'reserveCash',
    0,
  );
  const maxNewRoutes = readCountOption(
    options.maxNewRoutes,
    RIVAL_FLEET_RULES.defaultMaxNewRoutes,
    'maxNewRoutes',
    0,
  );
  const maxRoutes = readCountOption(
    options.maxRoutes,
    RIVAL_FLEET_RULES.defaultMaxRoutes,
    'maxRoutes',
    0,
  );
  const maxPlans = readCountOption(
    options.maxPlans,
    Math.max(maxNewRoutes, maxRoutes - company.routes.length),
    'maxPlans',
    0,
  );
  const remainingSlots = Math.max(0, maxRoutes - company.routes.length);
  const wanted = Math.min(maxNewRoutes, remainingSlots, maxPlans);
  if (wanted === 0) return report;

  const budget = Math.max(0, Math.floor(company.cash - reserve));
  if (budget < 1) return report;

  const plannerOptions: PlannerOptions = {
    budget,
    maxPlans: wanted,
  };
  if (options.minProfitPerDay !== undefined) {
    plannerOptions.minProfitPerDay = readNumberOption(
      options.minProfitPerDay,
      RIVAL_FLEET_RULES.defaultMinProfitPerDay,
      'minProfitPerDay',
      -Infinity,
    );
  } else {
    plannerOptions.minProfitPerDay = RIVAL_FLEET_RULES.defaultMinProfitPerDay;
  }
  if (options.modes !== undefined) plannerOptions.modes = options.modes;

  const network = planRivalNetwork(state, company, plannerOptions);
  const prefix = options.routeNamePrefix ?? company.name;

  for (const plan of network.plans) {
    if (report.routesAdded >= wanted) break;
    const wagonTypeIds =
      plan.transport === 'train' ? plan.vehicle.unitTypeIds.slice(1) : [];

    let vehicleCost = 0;
    let specError: string | null = null;
    const leadType = registry.byId.get(plan.vehicle.typeId);
    if (!leadType) {
      specError = `Unknown vehicle type: ${plan.vehicle.typeId}.`;
    } else if (leadType.transport !== plan.transport) {
      specError = `Vehicle type ${plan.vehicle.typeId} is a ${leadType.transport}, not a ${plan.transport}.`;
    } else {
      vehicleCost = leadType.purchaseCost;
      for (const wagonId of wagonTypeIds) {
        const wagon = registry.byId.get(wagonId);
        if (!wagon) {
          specError = `Unknown wagon type: ${wagonId}.`;
          break;
        }
        vehicleCost += wagon.purchaseCost;
      }
    }
    if (specError !== null) {
      report.actions.push({
        kind: 'buy_vehicle',
        reason: 'growth',
        ok: false,
        transport: plan.transport,
        cost: vehicleCost,
        error: specError,
      });
      continue;
    }
    if (!Number.isFinite(company.cash) || vehicleCost > company.cash) {
      report.actions.push({
        kind: 'buy_vehicle',
        reason: 'growth',
        ok: false,
        transport: plan.transport,
        cost: vehicleCost,
        error: `Not enough money for a ${plan.transport}.`,
      });
      continue;
    }

    const ids = options.stopIds
      ? options.stopIds(plan, report.routesAdded)
      : [defaultRivalStopId(plan.stops[0]), defaultRivalStopId(plan.stops[1])];
    const orders: RivalRouteOrderInput[] = [
      {
        stopId: ids[0],
        tile: plan.stops[0].tile,
        load: 'load',
        cargoId: plan.cargoId,
      },
      {
        stopId: ids[1],
        tile: plan.stops[1].tile,
        load: 'noLoad',
      },
    ];
    const name = `${prefix} ${plan.cargoId} ${plan.source.name} to ${plan.destination.name}`;
    const routeResult = addRivalRoute(company, {
      name,
      transport: plan.transport,
      orders,
    });
    if (!routeResult.ok) {
      report.actions.push({
        kind: 'add_route',
        reason: 'growth',
        ok: false,
        transport: plan.transport,
        error: routeResult.error,
      });
      continue;
    }
    const route = routeResult.route;
    const buyResult = buyRivalVehicle(
      company,
      {
        transport: plan.transport,
        typeId: plan.vehicle.typeId,
        wagonTypeIds: plan.transport === 'train' ? wagonTypeIds : undefined,
        tile: plan.stops[0].routeTile,
        routeId: route.id,
      },
      { registry },
    );
    if (!buyResult.ok) {
      const index = company.routes.findIndex((item) => item.id === route.id);
      if (index !== -1) company.routes.splice(index, 1);
      report.actions.push({
        kind: 'add_route',
        reason: 'growth',
        ok: false,
        transport: plan.transport,
        routeId: route.id,
        error: 'Route removed after the vehicle purchase failed.',
      });
      report.actions.push({
        kind: 'buy_vehicle',
        reason: 'growth',
        ok: false,
        transport: plan.transport,
        routeId: route.id,
        cost: buyResult.cost,
        error: buyResult.error,
      });
      continue;
    }

    report.actions.push({
      kind: 'add_route',
      reason: 'growth',
      ok: true,
      transport: plan.transport,
      routeId: route.id,
    });
    report.actions.push({
      kind: 'buy_vehicle',
      reason: 'growth',
      ok: true,
      transport: plan.transport,
      vehicleId: buyResult.vehicle.id,
      routeId: route.id,
      cost: buyResult.cost,
    });
    report.routesAdded += 1;
    report.bought += 1;
  }

  return report;
}

// --- Wear and replacement ---

/** Return the wear reason that triggers replacement, or null when the vehicle is fit. */
export function rivalVehicleWearReason(
  vehicle: VehicleState,
  options: RivalFleetOptions = {},
): 'condition' | 'age' | null {
  const replaceCondition = readNumberOption(
    options.replaceCondition,
    RIVAL_FLEET_RULES.defaultReplaceCondition,
    'replaceCondition',
    0,
    1,
  );
  const replaceAgeDays = readNumberOption(
    options.replaceAgeDays,
    RIVAL_FLEET_RULES.defaultReplaceAgeDays,
    'replaceAgeDays',
    0,
  );
  const replaceAgeTicks = replaceAgeDays * SETTINGS.ticksPerDay;
  let weakest = Infinity;
  let oldest = 0;
  for (const unit of vehicle.units) {
    if (unit.condition < weakest) weakest = unit.condition;
    if (unit.ageTicks > oldest) oldest = unit.ageTicks;
  }
  if (weakest <= replaceCondition) return 'condition';
  if (replaceAgeTicks > 0 && oldest >= replaceAgeTicks) return 'age';
  return null;
}

/**
 * Replace one rival vehicle with a new vehicle of the same transport, type, wagons, name,
 * tile and route. Uses the RIV-001 buy and sell actions only. When cash covers the new
 * vehicle, it buys first and sells second. Otherwise it sells first and buys with the
 * resale credit. Failed replacements restore the original state as far as the actions allow.
 */
export function replaceRivalVehicle(
  company: RivalCompanyState,
  vehicleId: number,
  options: RivalFleetOptions = {},
): RivalReplaceVehicleResult {
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  if (!Number.isInteger(vehicleId) || vehicleId < 1) {
    return { ok: false, error: 'Vehicle ID must be a positive integer.' };
  }
  const vehicle = company.vehicles.find((item) => item.id === vehicleId);
  if (!vehicle) return { ok: false, error: `Unknown vehicle: ${vehicleId}.` };

  let cost = 0;
  for (const unit of vehicle.units) {
    const type = registry.byId.get(unit.typeId);
    if (!type) return { ok: false, error: `Unknown vehicle type: ${unit.typeId}.` };
    cost += type.purchaseCost;
  }
  const quote = quoteVehicleResale(vehicle, registry);
  if (!quote.ok) return { ok: false, error: quote.error };
  const resale = quote.resale;

  const wagonTypeIds =
    vehicle.transport === 'train' ? vehicle.units.slice(1).map((unit) => unit.typeId) : undefined;
  const buyRequest = {
    transport: vehicle.transport,
    typeId: vehicle.typeId,
    wagonTypeIds,
    name: vehicle.name,
    tile: { x: vehicle.tile.x, y: vehicle.tile.y },
    routeId: vehicle.routeId,
  };
  const note = `Replaced ${vehicle.name}`;

  if (Number.isFinite(company.cash) && company.cash >= cost) {
    const bought = buyRivalVehicle(company, buyRequest, { registry });
    if (!bought.ok) return { ok: false, error: bought.error };
    const sold = sellRivalVehicle(company, { vehicleId, note }, { registry });
    if (!sold.ok) {
      sellRivalVehicle(
        company,
        { vehicleId: bought.vehicle.id, note: 'Replacement rollback' },
        { registry },
      );
      return { ok: false, error: sold.error };
    }
    return {
      ok: true,
      oldVehicle: sold.vehicle,
      newVehicle: bought.vehicle,
      cost: bought.cost,
      resale: sold.resale,
    };
  }

  if (!Number.isFinite(company.cash) || company.cash + resale < cost) {
    return { ok: false, error: `Not enough cash to replace ${vehicle.name}.` };
  }
  const sold = sellRivalVehicle(company, { vehicleId, note }, { registry });
  if (!sold.ok) return { ok: false, error: sold.error };
  const bought = buyRivalVehicle(company, buyRequest, { registry });
  if (!bought.ok) {
    const oldWagons =
      sold.vehicle.transport === 'train'
        ? sold.vehicle.units.slice(1).map((unit) => unit.typeId)
        : undefined;
    buyRivalVehicle(
      company,
      {
        transport: sold.vehicle.transport,
        typeId: sold.vehicle.typeId,
        wagonTypeIds: oldWagons,
        name: sold.vehicle.name,
        tile: { x: sold.vehicle.tile.x, y: sold.vehicle.tile.y },
        routeId: sold.vehicle.routeId,
      },
      { registry },
    );
    return { ok: false, error: bought.error };
  }
  return {
    ok: true,
    oldVehicle: sold.vehicle,
    newVehicle: bought.vehicle,
    cost: bought.cost,
    resale: sold.resale,
  };
}

/** Replace every rival vehicle that reaches the condition or age limit. */
export function replaceWornRivalVehicles(
  company: RivalCompanyState,
  options: RivalFleetOptions = {},
): RivalFleetReport {
  const report = emptyReport();
  const vehicleIds = company.vehicles.map((vehicle) => vehicle.id);
  for (const vehicleId of vehicleIds) {
    const vehicle = company.vehicles.find((item) => item.id === vehicleId);
    if (!vehicle) continue;
    const reason = rivalVehicleWearReason(vehicle, options);
    if (reason === null) continue;
    const result = replaceRivalVehicle(company, vehicleId, options);
    if (result.ok) {
      report.actions.push({
        kind: 'replace_vehicle',
        reason,
        ok: true,
        transport: vehicle.transport,
        vehicleId,
        replacementVehicleId: result.newVehicle.id,
        routeId: result.newVehicle.routeId,
        cost: result.cost,
        resale: result.resale,
      });
      report.replaced += 1;
    } else {
      report.actions.push({
        kind: 'replace_vehicle',
        reason,
        ok: false,
        transport: vehicle.transport,
        vehicleId,
        routeId: vehicle.routeId,
        error: result.error,
      });
    }
  }
  return report;
}

// --- Loss response ---

/** Delivery income minus running costs for one vehicle, rounded to whole cents. */
export function rivalVehicleProfit(vehicle: VehicleState): number {
  return Math.round((vehicle.incomeTotal - vehicle.runningCostTotal) * 100) / 100;
}

/** True when a vehicle has running costs and its profit is below the loss tolerance. */
export function isRivalVehicleLosing(
  vehicle: VehicleState,
  options: RivalFleetOptions = {},
): boolean {
  const tolerance = readNumberOption(
    options.lossTolerance,
    RIVAL_FLEET_RULES.defaultLossTolerance,
    'lossTolerance',
    0,
  );
  if (!(vehicle.runningCostTotal > 0)) return false;
  return rivalVehicleProfit(vehicle) < -tolerance;
}

/** Sell every rival vehicle that lost money through the RIV-001 sell action. */
export function respondToRivalLosses(
  company: RivalCompanyState,
  options: RivalFleetOptions = {},
): RivalFleetReport {
  const report = emptyReport();
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const vehicleIds = company.vehicles.map((vehicle) => vehicle.id);
  for (const vehicleId of vehicleIds) {
    const vehicle = company.vehicles.find((item) => item.id === vehicleId);
    if (!vehicle || !isRivalVehicleLosing(vehicle, options)) continue;
    const result = sellRivalVehicle(
      company,
      { vehicleId, note: `Sold ${vehicle.name}: route loss` },
      { registry },
    );
    if (result.ok) {
      report.actions.push({
        kind: 'sell_vehicle',
        reason: 'loss',
        ok: true,
        transport: vehicle.transport,
        vehicleId,
        routeId: vehicle.routeId,
        resale: result.resale,
      });
      report.sold += 1;
    } else {
      report.actions.push({
        kind: 'sell_vehicle',
        reason: 'loss',
        ok: false,
        transport: vehicle.transport,
        vehicleId,
        routeId: vehicle.routeId,
        error: result.error,
      });
    }
  }
  return report;
}

// --- Stuck response ---

/** Return why a vehicle is stuck, or null when it can work or is simply idle. */
export function rivalVehicleStuckReason(
  company: RivalCompanyState,
  vehicle: VehicleState,
  stuckVehicleIds?: readonly number[],
): string | null {
  if (stuckVehicleIds && stuckVehicleIds.includes(vehicle.id)) {
    return 'Reported as stuck.';
  }
  if (typeof vehicle.alert === 'string' && vehicle.alert.length > 0) {
    return vehicle.alert;
  }
  if (vehicle.routeId === null) {
    return vehicle.status === 'waitingForRoute' ? 'Waiting for a route.' : null;
  }
  const route = company.routes.find((item) => item.id === vehicle.routeId);
  if (!route) return `Route ${vehicle.routeId} is missing.`;
  if (route.transport !== vehicle.transport) {
    return `Route ${route.id} is a ${route.transport} route, not a ${vehicle.transport} route.`;
  }
  if (route.orders.length === 0) return `Route ${route.id} has no orders.`;
  if (vehicle.status === 'waitingForRoute') return 'Vehicle is waiting for a route leg.';
  return null;
}

/**
 * Recover stuck rival vehicles. A stuck vehicle first moves to another route of the same
 * transport with a free slot, then is replaced on its own route, and finally is sold when
 * it has no usable route or replacement cannot be paid for.
 */
export function recoverStuckRivalVehicles(
  company: RivalCompanyState,
  options: RivalFleetOptions = {},
): RivalFleetReport {
  const report = emptyReport();
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const maxPerRoute = readCountOption(
    options.maxVehiclesPerRoute,
    RIVAL_FLEET_RULES.defaultMaxVehiclesPerRoute,
    'maxVehiclesPerRoute',
    1,
  );
  const vehicleIds = company.vehicles.map((vehicle) => vehicle.id);
  for (const vehicleId of vehicleIds) {
    const vehicle = company.vehicles.find((item) => item.id === vehicleId);
    if (!vehicle) continue;
    const stuckReason = rivalVehicleStuckReason(
      company,
      vehicle,
      options.stuckVehicleIds,
    );
    if (stuckReason === null) continue;

    const candidates = company.routes
      .filter(
        (route) =>
          route.transport === vehicle.transport &&
          route.id !== vehicle.routeId &&
          route.orders.length > 0,
      )
      .map((route) => ({
        route,
        load: company.vehicles.filter(
          (item) => item.routeId === route.id && item.id !== vehicle.id,
        ).length,
      }))
      .filter((item) => item.load < maxPerRoute)
      .sort((a, b) => a.load - b.load || a.route.id - b.route.id);
    if (candidates.length > 0) {
      const target = candidates[0].route;
      const assigned = assignRivalVehicle(company, vehicle.id, target.id);
      if (assigned.ok) {
        report.actions.push({
          kind: 'recover_vehicle',
          reason: `Reassigned: ${stuckReason}`,
          ok: true,
          transport: vehicle.transport,
          vehicleId: vehicle.id,
          routeId: target.id,
        });
        report.assigned += 1;
        report.recovered += 1;
        continue;
      }
    }

    const route =
      vehicle.routeId === null
        ? null
        : (company.routes.find((item) => item.id === vehicle.routeId) ?? null);
    const routeUsable =
      route !== null && route.transport === vehicle.transport && route.orders.length > 0;
    if (routeUsable) {
      const replaced = replaceRivalVehicle(company, vehicle.id, options);
      if (replaced.ok) {
        report.actions.push({
          kind: 'recover_vehicle',
          reason: `Replaced: ${stuckReason}`,
          ok: true,
          transport: vehicle.transport,
          vehicleId: vehicle.id,
          replacementVehicleId: replaced.newVehicle.id,
          routeId: route.id,
          cost: replaced.cost,
          resale: replaced.resale,
        });
        report.replaced += 1;
        report.recovered += 1;
        continue;
      }
    }

    const sold = sellRivalVehicle(
      company,
      { vehicleId: vehicle.id, note: `Sold ${vehicle.name}: stuck` },
      { registry },
    );
    if (sold.ok) {
      report.actions.push({
        kind: 'sell_vehicle',
        reason: 'recovery',
        ok: true,
        transport: vehicle.transport,
        vehicleId: vehicle.id,
        routeId: vehicle.routeId,
        resale: sold.resale,
      });
      report.sold += 1;
      report.recovered += 1;
    } else {
      report.actions.push({
        kind: 'sell_vehicle',
        reason: 'recovery',
        ok: false,
        transport: vehicle.transport,
        vehicleId: vehicle.id,
        routeId: vehicle.routeId,
        error: sold.error,
      });
    }
  }
  return report;
}

// --- Full turn ---

/**
 * Run one AI fleet turn: recover stuck vehicles, replace worn vehicles, sell losing
 * vehicles and grow with new profitable routes.
 */
export function manageRivalFleet(
  state: GameState,
  company: RivalCompanyState,
  options: RivalFleetOptions = {},
): RivalFleetReport {
  const report = emptyReport();
  mergeReport(report, recoverStuckRivalVehicles(company, options));
  mergeReport(report, replaceWornRivalVehicles(company, options));
  mergeReport(report, respondToRivalLosses(company, options));
  mergeReport(report, growRivalFleet(state, company, options));
  return report;
}
