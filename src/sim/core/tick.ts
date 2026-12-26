import { getIndustryType } from '../../data/industries';
import { SETTINGS } from '../../data/settings';
import { getTruckType } from '../../data/truckTypes';
import { runtimeOutputCargos } from '../cargo/runtime';
import { tickConsumerDemand } from '../cargo/consumerDemand';
import { stationSupplyMultiplier } from '../cargo/rating';
import {
  PROGRESS_PER_BATCH,
  canRunRecipe,
  productionRecipesFor,
  progressPerTick,
  runRecipe,
} from '../cargo/recipes';
import { accrueLiveLoanInterest } from '../economy/loans';
import { expireLiveContracts, recordLiveContractDelivery } from '../economy/contracts';
import { recordMaintenanceExpense } from '../economy/ledger';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../roads/maintenance';
import { advanceLiveTownDemand } from '../towns/demand';
import { tickLiveRivals } from '../rivals/liveTick';
import { forceSellVehicleForInsolvency, tickLiveFleet } from '../fleet/liveTick';
import { findTruckMirror, getLiveTruckView } from '../fleet/state';
import { isStationActive } from './queries';
import type { SimContext } from './state';
import type { GameState } from '../types';
import { advanceTruck } from './systems';

// Stop ids on routes of active live vehicles. Only these stops are rated for live supply;
// unserved industries keep the legacy full production rate so old truck saves stay stable.
function liveServedStopIds(state: GameState): Set<number> {
  const routes = new Map(state.routes.map((route) => [route.id, route]));
  const groups = new Map(state.groups.map((group) => [group.id, group]));
  const stopIds = new Set<number>();
  const mirror = findTruckMirror(state);
  for (const vehicle of state.vehicles) {
    if (mirror !== null && vehicle.id === mirror.id) continue;
    if (vehicle.status === 'sold' || vehicle.routeId === null) continue;
    const route = routes.get(vehicle.routeId);
    if (!route) continue;
    const group =
      route.groupId !== null
        ? groups.get(route.groupId)
        : vehicle.groupId !== null
          ? groups.get(vehicle.groupId)
          : undefined;
    const orders = group?.sharedOrders ?? route.orders;
    for (const order of orders) {
      if (order.target === 'depot') continue;
      stopIds.add(order.stopId);
    }
  }
  return stopIds;
}

// One production rate multiplier for an industry type. Multiple linked stops share the
// industry runtime store, so the best-rated linked stop sets the supply rate.
function industrySupplyMultiplier(
  state: GameState,
  typeId: string,
  servedStopIds: ReadonlySet<number>,
  tick: number,
): number {
  let best = 0;
  let found = false;
  for (const station of state.stations) {
    if (!servedStopIds.has(station.id) || station.industryId === null) continue;
    const industry = state.industries.find((entry) => entry.id === station.industryId);
    if (!industry || industry.typeId !== typeId) continue;
    const multiplier = stationSupplyMultiplier(state, station.id, tick);
    if (!found || multiplier > best) {
      best = multiplier;
      found = true;
    }
  }
  return found ? best : 1;
}

// Advance production recipes at the stop supply multiplier and consumer demand at its
// normal rate. The recipe math matches tickRecipeState, with the fixed-point increment
// scaled by station rating.
function tickRatedIndustryRuntime(state: GameState, tick: number): void {
  const recipes = state.recipes ?? {};
  const servedStopIds = liveServedStopIds(state);
  for (const typeId of Object.keys(recipes).sort()) {
    const runtime = recipes[typeId];
    if (!runtime) continue;
    const multiplier = industrySupplyMultiplier(state, typeId, servedStopIds, tick);
    for (const recipe of productionRecipesFor(typeId)) {
      let progress =
        (runtime.progress[recipe.id] ?? 0) + Math.round(progressPerTick(recipe) * multiplier);
      while (progress >= PROGRESS_PER_BATCH) {
        if (!canRunRecipe(runtime, recipe)) {
          progress = PROGRESS_PER_BATCH;
          break;
        }
        runRecipe(runtime, recipe);
        progress -= PROGRESS_PER_BATCH;
      }
      runtime.progress[recipe.id] = progress;
    }
  }
  const demand = state.consumerDemand ?? {};
  for (const typeId of Object.keys(demand).sort()) {
    const runtime = demand[typeId];
    if (runtime) tickConsumerDemand(runtime);
  }
}

// One fixed simulation step (1 / ticksPerSecond seconds).
export function tick(ctx: SimContext): void {
  const s = ctx.state;

  // Town demand follows the live day clock: every town gets one tick per live tick and
  // settles its daily demand once on the live day rollover (TWN-009).
  advanceLiveTownDemand(s);

  let dayRolled = false;
  s.tickInDay++;
  if (s.tickInDay >= SETTINGS.ticksPerDay) {
    s.tickInDay = 0;
    s.day++;
    dayRolled = true;
    // ECO-011 insolvency rule: forced sale, with daily costs stopping at zero. When cash can
    // cover a vehicle's daily running cost it is charged normally. When cash cannot cover it,
    // the vehicle is sold at its wear-based resale value without needing a depot, the resale
    // is credited to cash through a vehicle_sale ledger entry, and the running cost is waived.
    // The resale cash is the recovery path: the player can rebuild, and cash never drains into
    // a dead end. Without a fleet mirror or a resale value the cost is waived as well.
    const liveTruck = getLiveTruckView(s);
    if (liveTruck) {
      const cost = getTruckType(liveTruck.typeId).runningCostPerDay;
      if (cost > 0) {
        if (s.money < cost) {
          const mirror = findTruckMirror(s);
          if (mirror) forceSellVehicleForInsolvency(s, mirror);
        } else {
          s.money -= cost;
          liveTruck.runningCostTotal += cost;
        }
      }
    }
    // ECO-025: charge one game day of road upkeep on every day rollover through the
    // ECO-022 helper. No roads or a zero charge leaves cash and ledger unchanged.
    // ECO-011: upkeep stops at zero, so it never takes cash below zero.
    const roadCounts = getRoadSurfaceCounts(s);
    const roadUpkeep = calculateRoadUpkeepCost(roadCounts, 1);
    const upkeepCharge = Math.min(roadUpkeep, Math.max(0, s.money));
    if (upkeepCharge > 0) {
      const roadTiles = roadCounts.dirt + roadCounts.paved + roadCounts.highway;
      recordMaintenanceExpense(s, {
        amount: upkeepCharge,
        refId: null,
        note: `Daily road upkeep for ${roadTiles} tile(s)`,
      });
    }
    // RIV-016: on the live day rollover once, advance rival companies, market state and
    // scenario goals. The runtime is idempotent per game day and safe for old saves.
    tickLiveRivals(s);
    // ECO-013: on live games, charge one day of active loan interest once per day rollover.
    // The accrual is idempotent per loan per day; states without live loans are untouched.
    accrueLiveLoanInterest(s);
    // ECO-014: expire active contracts whose deadline passed. Failed contracts stay in the
    // failed list with no reward so the player can retry them from the Contracts panel.
    expireLiveContracts(s);
  }

  // Legacy stock cache: producers make output from nothing; processors turn input into
  // output. Kept in step with the single-cargo legacy truck and old saves; live stations
  // and stops read recipe runtime stock (outputs and by-products) via stationRecipeSupply.
  for (const ind of s.industries) {
    const type = getIndustryType(ind.typeId);
    if (!type.outputCargoId || type.productionPerDay <= 0) continue;
    const rate = type.productionPerDay / SETTINGS.ticksPerDay;
    if (type.kind === 'processor') {
      const room = type.maxStock - ind.stock;
      if (room <= 0 || ind.inputStock <= 0) continue;
      const make = Math.min(rate, ind.inputStock, room);
      ind.inputStock -= make;
      ind.stock += make;
    } else {
      ind.stock = Math.min(type.maxStock, ind.stock + rate);
    }
  }

  // Recipe runtime state and consumer demand advance once per tick, deterministically.
  // Live-rated stops scale their linked industry supply rate by station rating (CRG-025).
  tickRatedIndustryRuntime(s, s.day * SETTINGS.ticksPerDay + s.tickInDay);

  // Legacy stop cache for the single legacy truck: an active stop linked to an industry
  // moves its primary recipe output cache (legacy stock) into waiting, up to the cap.
  // Live fleet stops load recipe outputs and by-products from recipe stock in liveTick.
  for (const st of s.stations) {
    if (st.industryId === null) continue;
    const ind = s.industries.find((v) => v.id === st.industryId);
    if (!ind) continue;
    const type = getIndustryType(ind.typeId);
    const recipeOutputs = runtimeOutputCargos(ind.typeId);
    if (!type.outputCargoId || !recipeOutputs.includes(type.outputCargoId) || type.maxStock <= 0) continue;
    if (!isStationActive(ctx, st)) continue;
    const room = SETTINGS.stopCargoCap - st.waiting;
    if (room <= 0) continue;
    const moved = Math.min(room, ind.stock);
    if (moved > 0) {
      st.waiting += moved;
      ind.stock -= moved;
    }
  }

  // The live truck runs its state machine through the fleet-backed truck view, so every
  // write lands directly in fleet state. Keep the lead unit counters in step (fleet-internal).
  const t = getLiveTruckView(s);
  if (t) {
    // ECO-014: the legacy single truck runs outside tickLiveFleet. A paid trip means cargo
    // left the truck this tick, so record that sale for active contracts.
    const cargoBefore = t.cargo ? { typeId: t.cargo.typeId, amount: t.cargo.amount } : null;
    const tripsBefore = t.trips;
    advanceTruck(ctx, t);
    if (t.trips > tripsBefore && cargoBefore) {
      const after = t.cargo;
      const delivered =
        after && after.typeId === cargoBefore.typeId
          ? Math.max(0, cargoBefore.amount - after.amount)
          : cargoBefore.amount;
      if (delivered > 0) {
        recordLiveContractDelivery(s, {
          transport: 'truck',
          sales: [{ cargoId: cargoBefore.typeId, amount: delivered }],
          day: s.day,
        });
      }
    }
  }
  const mirror = findTruckMirror(s);
  if (mirror) {
    const unit = mirror.units[0];
    if (unit) {
      unit.ageTicks = mirror.ticksActive;
      unit.mileage = Math.max(unit.mileage, mirror.tripDistance);
    }
  }

  // Every other fleet vehicle runs the live fleet tick: order state machine with real
  // movement handlers, stop service, hub transfers, refits, wear and reliability.
  tickLiveFleet(ctx, mirror, dayRolled);
}
