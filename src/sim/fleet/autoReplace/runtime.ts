import { isTrainLocoType, type VehicleType } from '../../../data/vehicles/types';
import { recordLedgerEntry } from '../../economy/ledger';
import { getUnitResaleValue, getVehicleResaleValue, quoteVehicleResale, sellVehicleWithResale } from '../../economy/resale';
import type { GameState, LedgerEntry } from '../../types';
import type { VehicleRegistry } from '../../unlocks/registry';
import { buyVehicle, checkBuyVehicle, checkSellVehicle, type BuyVehicleRequest } from '../actions';
import { findTruckMirror } from '../state';
import { isTransportKind, type VehicleState } from '../types';
import { AUTO_REPLACE_RULES, checkNote, checkStateForLedger, fail, isNonEmptyString, isPositiveInt, isRecord, isUsableTile, isWholeNumber, resolveOptions, type AutoReplaceActionResult, type AutoReplaceChange, type AutoReplaceOptions, type AutoReplaceOutcome, type AutoReplaceQuote, type AutoReplaceRunResult, type MaintainCountOutcome, type MaintainCountRunResult, type ReplaceFailure, type ReplacePlan, type ReplaceVehicleRequest, type ResolvedOptions } from './types';
import { checkDepotFor, countVehiclesAtDepot, evaluateAutoReplaceTrigger, isAtDepot, parseAutoReplaceTrigger, parseTarget, readBook, targetShapeError } from './rules';

// --- Replace planning ---

function hasCargo(vehicle: VehicleState): boolean {
  if (!Array.isArray(vehicle.units)) return false;
  for (const unit of vehicle.units) {
    if (!isRecord(unit)) continue;
    const cargo = unit.cargo;
    if (isRecord(cargo) && typeof cargo.amount === 'number' && cargo.amount > 0) return true;
  }
  return false;
}

function makeUnitChange(
  units: VehicleState['units'],
  unitIndex: number,
  toType: VehicleType,
  registry: VehicleRegistry,
): { ok: true; change: AutoReplaceChange } | { ok: false; error: string } {
  const unit = units[unitIndex];
  if (!isRecord(unit) || !isPositiveInt(unit.id) || !isNonEmptyString(unit.typeId)) {
    return { ok: false, error: 'Vehicle unit is not valid.' };
  }
  const oldType = registry.byId.get(unit.typeId);
  if (!oldType) return { ok: false, error: `Unknown vehicle type: ${unit.typeId}.` };
  const resale = getUnitResaleValue(unit, oldType);
  return {
    ok: true,
    change: {
      unitIndex,
      unitId: unit.id,
      fromTypeId: unit.typeId,
      toTypeId: toType.id,
      cost: toType.purchaseCost,
      resale,
    },
  };
}

function planReplace(
  state: GameState,
  request: ReplaceVehicleRequest,
  opts: ResolvedOptions,
): { ok: true; plan: ReplacePlan } | ReplaceFailure {
  if (!isRecord(state)) return fail('Game state is not valid.');
  if (!Array.isArray(state.vehicles)) {
    return fail('Game state needs a vehicle list to auto-replace.');
  }
  const raw: unknown = request;
  if (!isRecord(raw)) return fail('Auto-replace request must be an object.');
  if (!isPositiveInt(raw.vehicleId)) return fail('Vehicle ID must be a positive integer.');
  const vehicle = state.vehicles.find((candidate) => isRecord(candidate) && candidate.id === raw.vehicleId);
  if (!vehicle) return fail(`Unknown vehicle: ${raw.vehicleId}.`);

  const noteError = checkNote(raw.note);
  if (noteError) return fail(noteError);
  const stateError = checkStateForLedger(state);
  if (stateError) return fail(stateError);

  const transport = vehicle.transport;
  if (!isTransportKind(transport)) {
    return fail(`Unknown vehicle transport: ${String(transport)}.`);
  }

  // The legacy single truck is driven by the old truck simulation; fleet vehicles replace cleanly.
  // FLT-065: read the live truck mirror from fleet state, never the legacy truck field.
  const mirror = findTruckMirror(state);
  if (mirror !== null && mirror.id === vehicle.id) {
    return fail('The legacy truck cannot be auto-replaced; sell it and buy a fleet truck.');
  }

  // Only a stationary vehicle that is not in service or sold can be replaced.
  const status = vehicle.status;
  if (
    status === 'driving' ||
    (Array.isArray(vehicle.path) && vehicle.path.length > 0) ||
    (typeof vehicle.progress === 'number' && vehicle.progress > 0)
  ) {
    return fail(`Vehicle ${vehicle.name} is in transit and cannot be replaced.`);
  }
  if (status === 'servicing') {
    return fail(`Vehicle ${vehicle.name} is already being serviced or refitted.`);
  }
  if (status === 'dwelling' || status === 'queued') {
    return fail(`Vehicle ${vehicle.name} is busy at a stop and cannot be replaced.`);
  }
  if (status === 'sold') {
    return fail(`Vehicle ${vehicle.name} cannot be replaced while sold.`);
  }
  if (status !== 'idle' && status !== 'paused' && status !== 'waitingForRoute') {
    return fail(`Vehicle ${vehicle.name} cannot be replaced while ${String(status)}.`);
  }
  if (!Array.isArray(vehicle.units) || vehicle.units.length === 0) {
    return fail(`Vehicle ${vehicle.name} has no units.`);
  }
  if (hasCargo(vehicle)) {
    return fail(`Vehicle ${vehicle.name} is carrying cargo; unload it before replacement.`);
  }

  const targetResult = parseTarget(raw.target, transport, opts.registry);
  if (!targetResult.ok) return fail(targetResult.error);
  const parsedTarget = targetResult.parsed;
  const target = parsedTarget.target;

  const depotCheck = checkDepotFor(state, raw.depotId, transport, opts);
  if (!depotCheck.ok) return fail(depotCheck.error);
  const depot = depotCheck.depot;
  // The vehicle must be at the depot where the replacement is booked, the same rule as
  // FLT-010 service. The depot anchor tile, entry tile and every listed depot tile count.
  if (!isUsableTile(vehicle.tile) || !isAtDepot(vehicle.tile, depot)) {
    return fail(`Vehicle ${vehicle.name} must be parked at depot ${depot.id} to be auto-replaced.`);
  }

  // Route and order index checks (both whole replacement and in-place swaps rely on them).
  if (vehicle.routeId !== null) {
    if (!Array.isArray(state.routes)) return fail('Game state needs a route list.');
    const route = state.routes.find((candidate) => isRecord(candidate) && candidate.id === vehicle.routeId);
    if (!route) return fail(`Vehicle ${vehicle.name} has an unknown route.`);
    if (!Array.isArray(route.orders)) return fail(`Route ${route.id} has no order list.`);
    if (!isWholeNumber(vehicle.currentOrder) || vehicle.currentOrder < -1 || vehicle.currentOrder >= route.orders.length) {
      return fail(`Vehicle ${vehicle.name} has an invalid order index.`);
    }
  }

  const note = typeof raw.note === 'string' ? raw.note : undefined;
  const scope = target.scope;

  // --- Whole vehicle replacement: vehicle and consist scopes ---
  if (scope === 'vehicle' || scope === 'consist') {
    const leadType = parsedTarget.leadType;
    if (!leadType) return fail('Target vehicle type is missing.');
    const wagonTypes = scope === 'consist' ? parsedTarget.wagonTypes : [];
    let cost = leadType.purchaseCost;
    for (const wagon of wagonTypes) cost += wagon.purchaseCost;
    const resaleQuote = quoteVehicleResale(vehicle, opts.registry);
    if (!resaleQuote.ok) return fail(resaleQuote.error);
    const resale = resaleQuote.resale;
    const netCost = cost - resale;
    const extra = { cost, resale, netCost };

    const occupied = countVehiclesAtDepot(state, depot, vehicle.id);
    if (occupied >= opts.bays) {
      return fail(`Depot ${depot.id} has no free bay.`, extra);
    }

    if (state.money < cost) return fail('Not enough money for auto-replace.', extra);

    const buyRequest: BuyVehicleRequest = {
      transport,
      typeId: target.typeId,
      depotId: depot.id,
      name: vehicle.name,
      routeId: vehicle.routeId,
      groupId: vehicle.groupId,
    };
    if (transport === 'train') buyRequest.wagonTypeIds = parsedTarget.wagonTypes.map((wagon) => wagon.id);

    const buyCheck = checkBuyVehicle(state, buyRequest, {
      registry: opts.registry,
      fleetDepots: opts.fleetDepots,
    });
    if (!buyCheck.ok) return fail(buyCheck.error ?? 'Auto-replace purchase is not valid.', extra);

    const sellCheck = checkSellVehicle(
      state,
      { vehicleId: vehicle.id, depotId: depot.id },
      {
        registry: opts.registry,
        fleetDepots: opts.fleetDepots,
        resaleValue: (candidate) => getVehicleResaleValue(candidate, opts.registry),
      },
    );
    if (!sellCheck.ok) return fail(sellCheck.error ?? 'Auto-replace sale is not valid.', extra);

    const quote: AutoReplaceQuote = {
      vehicleId: vehicle.id,
      depotId: depot.id,
      transport,
      scope,
      cost,
      resale,
      netCost,
      targetTypeId: target.typeId,
      wagonTypeIds: parsedTarget.wagonTypes.map((wagon) => wagon.id),
      changes: [],
      replacesVehicle: true,
    };
    return {
      ok: true,
      plan: { ok: true, quote, vehicle, depot, note, buyRequest, changes: [] },
    };
  }

  // --- Train unit replacement: loco, wagons and wagon scopes (in place) ---
  const units = vehicle.units;
  const changes: AutoReplaceChange[] = [];
  if (scope === 'loco') {
    const locoType = parsedTarget.leadType;
    if (!locoType) return fail('Target vehicle type is missing.');
    if (!isTrainLocoType(locoType)) return fail(`Type ${locoType.id} is not a locomotive.`);
    const currentWagons = units.length - 1;
    if (currentWagons > locoType.maxWagons) {
      return fail(
        `Locomotive ${locoType.id} can pull at most ${locoType.maxWagons} wagons; this train has ${currentWagons}.`,
      );
    }
    const changeResult = makeUnitChange(units, 0, locoType, opts.registry);
    if (!changeResult.ok) return fail(changeResult.error);
    changes.push(changeResult.change);
  } else if (scope === 'wagons') {
    const currentWagons = units.length - 1;
    if (currentWagons < 1) return fail(`Vehicle ${vehicle.name} has no wagons.`);
    const locoUnit = units[0];
    const locoTypeId = isRecord(locoUnit) && isNonEmptyString(locoUnit.typeId) ? locoUnit.typeId : '';
    const locoType = opts.registry.byId.get(locoTypeId);
    if (!locoType) return fail(`Unknown vehicle type: ${locoTypeId}.`);
    const targetWagons = parsedTarget.target.scope === 'wagons' ? parsedTarget.target.wagonTypeIds : [];
    if (targetWagons.length !== currentWagons) {
      return fail(`Wagon set needs ${currentWagons} wagon type(s) to match this train.`);
    }
    if (isTrainLocoType(locoType) && currentWagons > locoType.maxWagons) {
      return fail(
        `Locomotive ${locoType.id} can pull at most ${locoType.maxWagons} wagons; this train has ${currentWagons}.`,
      );
    }
    for (let i = 0; i < parsedTarget.wagonTypes.length; i++) {
      const changeResult = makeUnitChange(units, i + 1, parsedTarget.wagonTypes[i], opts.registry);
      if (!changeResult.ok) return fail(changeResult.error);
      changes.push(changeResult.change);
    }
  } else {
    // scope === 'wagon'
    const currentWagons = units.length - 1;
    if (currentWagons < 1) return fail(`Vehicle ${vehicle.name} has no wagons.`);
    const wagonType = parsedTarget.leadType;
    if (!wagonType) return fail('Target vehicle type is missing.');
    if (target.scope !== 'wagon') return fail('Target vehicle type is missing.');
    let indices: number[];
    if ('wagonIndex' in target) {
      if (target.wagonIndex > currentWagons - 1) {
        return fail(`Wagon index ${target.wagonIndex} is out of range.`);
      }
      indices = [target.wagonIndex + 1];
    } else if ('fromTypeId' in target) {
      indices = [];
      for (let i = 1; i < units.length; i++) {
        const unit = units[i];
        if (isRecord(unit) && unit.typeId === target.fromTypeId) indices.push(i);
      }
      if (indices.length === 0) {
        return fail(`Vehicle ${vehicle.name} has no ${target.fromTypeId} wagons.`);
      }
    } else {
      indices = [];
    }
    for (const index of indices) {
      const changeResult = makeUnitChange(units, index, wagonType, opts.registry);
      if (!changeResult.ok) return fail(changeResult.error);
      changes.push(changeResult.change);
    }
  }

  let cost = 0;
  let resale = 0;
  for (const change of changes) {
    cost += change.cost;
    resale += change.resale;
  }
  const netCost = cost - resale;
  const extra = { cost, resale, netCost };
  if (state.money + resale < cost) return fail('Not enough money for auto-replace.', extra);

  const quote: AutoReplaceQuote = {
    vehicleId: vehicle.id,
    depotId: depot.id,
    transport,
    scope,
    cost,
    resale,
    netCost,
    targetTypeId: scope === 'wagons' ? null : ((target as { typeId?: string }).typeId ?? null),
    wagonTypeIds: scope === 'wagons' && target.scope === 'wagons' ? [...target.wagonTypeIds] : [],
    changes: changes.map((change) => ({ ...change })),
    replacesVehicle: false,
  };
  return { ok: true, plan: { ok: true, quote, vehicle, depot, note, changes } };
}

function executeWholeReplace(
  state: GameState,
  plan: ReplacePlan,
  opts: ResolvedOptions,
): AutoReplaceActionResult {
  const old = plan.vehicle;
  const buyRequest = plan.buyRequest;
  if (!buyRequest) return { ok: false, error: 'Auto-replace purchase plan is missing.' };
  const buyResult = buyVehicle(state, buyRequest, {
    registry: opts.registry,
    fleetDepots: opts.fleetDepots,
  });
  if (!buyResult.ok || !buyResult.vehicle) {
    return { ok: false, error: buyResult.error ?? 'Auto-replace purchase failed.' };
  }
  const newVehicle = buyResult.vehicle;
  const cost = buyResult.cost ?? plan.quote.cost;
  // Keep the old route progress: route and group are copied by the buy request.
  newVehicle.currentOrder = old.currentOrder;

  const purchaseEntry = recordLedgerEntry(state, {
    category: 'vehicle_purchase',
    amount: -cost,
    refId: newVehicle.id,
    note: plan.note ?? 'Auto-replace purchase',
  });
  const saleResult = sellVehicleWithResale(
    state,
    { vehicleId: old.id, depotId: plan.depot.id },
    {
      registry: opts.registry,
      fleetDepots: opts.fleetDepots,
      note: plan.note ?? `Auto-replace sale of ${old.name}`,
    },
  );
  if (!saleResult.ok) {
    return { ok: false, error: saleResult.error ?? 'Auto-replace sale failed.' };
  }
  const resale = saleResult.resale ?? plan.quote.resale;
  const entries: LedgerEntry[] = [purchaseEntry];
  if (saleResult.ledgerEntry) entries.push(saleResult.ledgerEntry);
  return {
    ok: true,
    quote: plan.quote,
    vehicle: newVehicle,
    soldVehicle: saleResult.vehicle,
    cost,
    resale,
    netCost: cost - resale,
    entries,
  };
}

function executeUnitReplace(state: GameState, plan: ReplacePlan): AutoReplaceActionResult {
  const vehicle = plan.vehicle;
  const cost = plan.quote.cost;
  const resale = plan.quote.resale;
  for (const change of plan.changes) {
    const index = vehicle.units.findIndex((unit) => isRecord(unit) && unit.id === change.unitId);
    if (index === -1) continue;
    const unit = vehicle.units[index];
    unit.typeId = change.toTypeId;
    unit.condition = 1;
    unit.mileage = 0;
    unit.ageTicks = 0;
  }
  // The lead unit defines the vehicle type ID (loco swaps change it; wagon swaps do not).
  if (isRecord(vehicle.units[0]) && isNonEmptyString(vehicle.units[0].typeId)) {
    vehicle.typeId = vehicle.units[0].typeId;
  }
  state.money = state.money + resale - cost;
  const entries: LedgerEntry[] = [];
  if (resale > 0) {
    entries.push(
      recordLedgerEntry(state, {
        category: 'vehicle_sale',
        amount: resale,
        refId: vehicle.id,
        note: plan.note ?? `Auto-replace trade-in for ${vehicle.name}`,
      }),
    );
  }
  entries.push(
    recordLedgerEntry(state, {
      category: 'vehicle_purchase',
      amount: -cost,
      refId: vehicle.id,
      note: plan.note ?? 'Auto-replace purchase',
    }),
  );
  return {
    ok: true,
    quote: plan.quote,
    vehicle,
    cost,
    resale,
    netCost: cost - resale,
    entries,
  };
}

// --- Replace actions ---

// Check a single replacement without changing cash, vehicles or the ledger. Returns the quote
// (cost, resale, net cost and unit changes) when the replacement is allowed.
export function checkReplaceVehicle(
  state: GameState,
  request: ReplaceVehicleRequest,
  options: AutoReplaceOptions = {},
): AutoReplaceActionResult {
  const optsResult = resolveOptions(options);
  if (!optsResult.ok) return optsResult;
  const planResult = planReplace(state, request, optsResult.opts);
  if (!planResult.ok) return planResult;
  const quote = planResult.plan.quote;
  return { ok: true, quote, cost: quote.cost, resale: quote.resale, netCost: quote.netCost };
}

// Replace one vehicle with a chosen target. Whole replacement (vehicle and consist scopes)
// sells the old vehicle at the depot and buys the new one with the same route assignment.
// Train unit scopes (loco, wagons and wagon) swap units in place on the same vehicle. Failed
// calls change nothing.
export function replaceVehicle(
  state: GameState,
  request: ReplaceVehicleRequest,
  options: AutoReplaceOptions = {},
): AutoReplaceActionResult {
  const optsResult = resolveOptions(options);
  if (!optsResult.ok) return optsResult;
  const planResult = planReplace(state, request, optsResult.opts);
  if (!planResult.ok) return planResult;
  const plan = planResult.plan;
  return plan.buyRequest ? executeWholeReplace(state, plan, optsResult.opts) : executeUnitReplace(state, plan);
}

// --- Rule runs ---

function ruleFailure(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

// Run every auto-replace rule once. Each rule checks its due vehicles and tries a replacement.
// A failed replacement is reported in the results and does not stop the other rules.
export function runAutoReplace(
  state: GameState,
  options: AutoReplaceOptions = {},
): AutoReplaceRunResult {
  if (!isRecord(state)) return ruleFailure('Game state is not valid.');
  if (!Array.isArray(state.vehicles)) return ruleFailure('Game state needs a vehicle list to auto-replace.');
  const optsResult = resolveOptions(options);
  if (!optsResult.ok) return ruleFailure(optsResult.error);
  const read = readBook(state);
  if (!read.ok) return ruleFailure(read.error);
  const validationErrors = validateAutoReplace(state);
  if (validationErrors.length > 0) return ruleFailure(validationErrors[0]);
  const rules = read.book ? [...read.book.rules] : [];
  const results: AutoReplaceOutcome[] = [];
  let replaced = 0;
  let failed = 0;
  let totalCost = 0;
  let totalResale = 0;

  for (const rule of rules) {
    const candidateIds: number[] = [];
    if (rule.vehicleId !== null) {
      const vehicle = state.vehicles.find((candidate) => isRecord(candidate) && candidate.id === rule.vehicleId);
      if (!vehicle) {
        results.push({
          ruleId: rule.id,
          vehicleId: rule.vehicleId,
          replaced: false,
          error: `Unknown vehicle: ${rule.vehicleId}.`,
        });
        failed++;
        continue;
      }
      if (vehicle.transport !== rule.transport) {
        results.push({
          ruleId: rule.id,
          vehicleId: rule.vehicleId,
          replaced: false,
          error: `Vehicle ${vehicle.name} is a ${vehicle.transport}, not a ${rule.transport}.`,
        });
        failed++;
        continue;
      }
      let due = false;
      try {
        due = evaluateAutoReplaceTrigger(vehicle, rule.trigger, optsResult.opts.registry).due;
      } catch {
        due = false;
      }
      if (due) candidateIds.push(vehicle.id);
    } else {
      for (const vehicle of state.vehicles) {
        if (!isRecord(vehicle) || vehicle.transport !== rule.transport) continue;
        let due = false;
        try {
          due = evaluateAutoReplaceTrigger(vehicle, rule.trigger, optsResult.opts.registry).due;
        } catch {
          due = false;
        }
        if (due) candidateIds.push(vehicle.id);
      }
    }

    for (const vehicleId of candidateIds) {
      const vehicle = state.vehicles.find((candidate) => isRecord(candidate) && candidate.id === vehicleId);
      if (!vehicle) continue;
      const result = replaceVehicle(
        state,
        { vehicleId, depotId: rule.depotId, target: rule.target },
        options,
      );
      if (result.ok) {
        replaced++;
        totalCost += result.cost ?? 0;
        totalResale += result.resale ?? 0;
        results.push({
          ruleId: rule.id,
          vehicleId,
          replaced: true,
          resultVehicleId: result.vehicle ? result.vehicle.id : undefined,
          scope: result.quote?.scope,
          cost: result.cost,
          resale: result.resale,
        });
      } else {
        failed++;
        results.push({
          ruleId: rule.id,
          vehicleId,
          replaced: false,
          scope: result.quote?.scope,
          cost: result.cost,
          resale: result.resale,
          error: result.error ?? 'Auto-replace failed.',
        });
      }
    }
  }

  return { ok: true, results, replaced, failed, totalCost, totalResale };
}

function sameWagonRecipe(vehicle: VehicleState, wagonTypeIds: readonly string[]): boolean {
  if (!Array.isArray(vehicle.units)) return false;
  if (vehicle.units.length - 1 !== wagonTypeIds.length) return false;
  for (let i = 0; i < wagonTypeIds.length; i++) {
    const unit = vehicle.units[i + 1];
    if (!isRecord(unit) || unit.typeId !== wagonTypeIds[i]) return false;
  }
  return true;
}

// Run every maintain-count rule: keep up to N vehicles of a template on its route. A missing
// slot is filled by a normal buy at the rule depot when cash allows and a free bay exists.
// Each automated buy takes the full purchase price and adds one vehicle_purchase ledger entry.
export function runMaintainCount(
  state: GameState,
  options: AutoReplaceOptions = {},
): MaintainCountRunResult {
  if (!isRecord(state)) return ruleFailure('Game state is not valid.');
  if (!Array.isArray(state.vehicles)) return ruleFailure('Game state needs a vehicle list to auto-replace.');
  const optsResult = resolveOptions(options);
  if (!optsResult.ok) return ruleFailure(optsResult.error);
  const read = readBook(state);
  if (!read.ok) return ruleFailure(read.error);
  const validationErrors = validateAutoReplace(state);
  if (validationErrors.length > 0) return ruleFailure(validationErrors[0]);
  const opts = optsResult.opts;
  const rules = read.book ? [...read.book.maintain] : [];
  const results: MaintainCountOutcome[] = [];
  let bought = 0;
  let failed = 0;
  let totalCost = 0;

  for (const rule of rules) {
    if (!Array.isArray(state.routes)) return ruleFailure('Game state needs a route list.');
    const route = state.routes.find((candidate) => isRecord(candidate) && candidate.id === rule.routeId);
    if (!route) {
      results.push({ ruleId: rule.id, routeId: rule.routeId, bought: false, error: `Unknown route: ${rule.routeId}.` });
      failed++;
      continue;
    }
    const templateWagons = rule.wagonTypeIds;
    let existing = 0;
    for (const vehicle of state.vehicles) {
      if (!isRecord(vehicle)) continue;
      if (vehicle.transport !== rule.transport || vehicle.routeId !== rule.routeId) continue;
      if (vehicle.typeId !== rule.typeId) continue;
      if (rule.transport === 'train' && !sameWagonRecipe(vehicle, templateWagons)) continue;
      existing++;
    }
    const missing = rule.count - existing;
    for (let slot = 0; slot < missing; slot++) {
      const depotCheck = checkDepotFor(state, rule.depotId, rule.transport, opts);
      if (!depotCheck.ok) {
        results.push({ ruleId: rule.id, routeId: rule.routeId, bought: false, error: depotCheck.error });
        failed++;
        break;
      }
      const depot = depotCheck.depot;
      if (countVehiclesAtDepot(state, depot, null) >= opts.bays) {
        results.push({
          ruleId: rule.id,
          routeId: rule.routeId,
          bought: false,
          error: `Depot ${depot.id} has no free bay.`,
        });
        failed++;
        break;
      }
      const buyRequest: BuyVehicleRequest = {
        transport: rule.transport,
        typeId: rule.typeId,
        depotId: rule.depotId,
        routeId: rule.routeId,
      };
      if (rule.transport === 'train') buyRequest.wagonTypeIds = [...templateWagons];
      const buyCheck = checkBuyVehicle(state, buyRequest, {
        registry: opts.registry,
        fleetDepots: opts.fleetDepots,
      });
      if (!buyCheck.ok) {
        results.push({
          ruleId: rule.id,
          routeId: rule.routeId,
          bought: false,
          cost: buyCheck.cost,
          error: buyCheck.error ?? 'Maintain-count purchase is not valid.',
        });
        failed++;
        break;
      }
      const buyResult = buyVehicle(state, buyRequest, {
        registry: opts.registry,
        fleetDepots: opts.fleetDepots,
      });
      if (!buyResult.ok || !buyResult.vehicle) {
        results.push({
          ruleId: rule.id,
          routeId: rule.routeId,
          bought: false,
          cost: buyResult.cost,
          error: buyResult.error ?? 'Maintain-count purchase failed.',
        });
        failed++;
        break;
      }
      const newVehicle = buyResult.vehicle;
      const cost = buyResult.cost ?? buyCheck.cost ?? 0;
      recordLedgerEntry(state, {
        category: 'vehicle_purchase',
        amount: -cost,
        refId: newVehicle.id,
        note: 'Maintain-count purchase',
      });
      bought++;
      totalCost += cost;
      results.push({
        ruleId: rule.id,
        routeId: rule.routeId,
        bought: true,
        vehicleId: newVehicle.id,
        cost,
      });
    }
  }

  return { ok: true, results, bought, failed, totalCost };
}

// --- Validation ---

// Check the optional `autoReplace` rule book. Returns an empty list when valid or absent;
// otherwise one message per problem. Checks IDs, triggers, target shapes, counts and depots'
// positive IDs, but not whether a type or depot exists in a registry.
export function validateAutoReplace(state: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(state)) return ['Game state must be an object.'];
  const raw = state.autoReplace;
  if (raw === undefined) return errors;
  if (!isRecord(raw)) return ['Auto-replace book must be an object.'];

  const nextId = state.nextId;
  const ids = new Set<number>();
  const checkId = (id: unknown, label: string): void => {
    if (!isPositiveInt(id)) {
      errors.push(`${label} needs a positive integer id.`);
      return;
    }
    if (ids.has(id)) {
      errors.push(`${label} repeats id ${id}.`);
      return;
    }
    ids.add(id);
    if (isPositiveInt(nextId) && id >= nextId) {
      errors.push(`${label} id must be lower than nextId ${nextId}.`);
    }
  };

  const rulesRaw = raw.rules;
  if (!Array.isArray(rulesRaw)) {
    errors.push('Auto-replace rules must be a list.');
  } else {
    if (rulesRaw.length > AUTO_REPLACE_RULES.maxRulesPerCompany) {
      errors.push(`Auto-replace rules are limited to ${AUTO_REPLACE_RULES.maxRulesPerCompany}.`);
    }
    rulesRaw.forEach((rule: unknown, index: number) => {
      const label = `Auto-replace rule ${index}`;
      if (!isRecord(rule)) {
        errors.push(`${label} must be an object.`);
        return;
      }
      checkId(rule.id, label);
      if (rule.vehicleId !== null && !isPositiveInt(rule.vehicleId)) {
        errors.push(`${label} vehicleId must be a positive integer or null.`);
      }
      if (!isTransportKind(rule.transport)) {
        errors.push(`${label} transport is not valid.`);
      }
      const trigger = parseAutoReplaceTrigger(rule.trigger);
      if (!trigger.ok) errors.push(`${label}: ${trigger.error}`);
      const shapeError = targetShapeError(rule.target);
      if (shapeError) errors.push(`${label}: ${shapeError}`);
      if (!isPositiveInt(rule.depotId)) {
        errors.push(`${label} depotId must be a positive integer.`);
      }
    });
  }

  const maintainRaw = raw.maintain;
  if (!Array.isArray(maintainRaw)) {
    errors.push('Maintain rules must be a list.');
  } else {
    if (maintainRaw.length > AUTO_REPLACE_RULES.maxRulesPerCompany) {
      errors.push(`Maintain rules are limited to ${AUTO_REPLACE_RULES.maxRulesPerCompany}.`);
    }
    maintainRaw.forEach((rule: unknown, index: number) => {
      const label = `Maintain rule ${index}`;
      if (!isRecord(rule)) {
        errors.push(`${label} must be an object.`);
        return;
      }
      checkId(rule.id, label);
      if (!isPositiveInt(rule.routeId)) {
        errors.push(`${label} routeId must be a positive integer.`);
      }
      if (!isTransportKind(rule.transport)) {
        errors.push(`${label} transport is not valid.`);
      }
      if (!isNonEmptyString(rule.typeId)) {
        errors.push(`${label} typeId must be a non-empty string.`);
      }
      if (rule.wagonTypeIds !== undefined) {
        if (!Array.isArray(rule.wagonTypeIds) || !rule.wagonTypeIds.every((id: unknown) => isNonEmptyString(id))) {
          errors.push(`${label} wagonTypeIds must be a list of type IDs.`);
        } else if (rule.transport !== undefined && rule.transport !== 'train' && rule.wagonTypeIds.length > 0) {
          errors.push(`${label} only a train template takes wagon type IDs.`);
        }
      }
      if (!isWholeNumber(rule.count) || rule.count < 1) {
        errors.push(`${label} count must be a positive whole number.`);
      } else if (rule.count > AUTO_REPLACE_RULES.maxMaintainCount) {
        errors.push(`${label} count must be at most ${AUTO_REPLACE_RULES.maxMaintainCount}.`);
      }
      if (!isPositiveInt(rule.depotId)) {
        errors.push(`${label} depotId must be a positive integer.`);
      }
    });
  }
  return errors;
}
