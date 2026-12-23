import { getOrientation, isOrientation, type Orientation } from '../../data/orientation';
import { SETTINGS } from '../../data/settings';
import { RAIL_VEHICLE_TYPES } from '../../data/vehicles/railRoster';
import { STAGE1_VEHICLE_TYPES } from '../../data/vehicles/stage1';
import type { VehicleType } from '../../data/vehicles/types';
import type { ActionResult, GameState, TileCoord } from '../types';
import {
  VEHICLE_REGISTRY,
  createVehicleRegistry,
  type VehicleRegistry,
} from '../unlocks/registry';
import { DEPOT_KIND_FOR_TRANSPORT } from './draftTypes';
import { validateVehicleDraft } from './drafts';
import {
  addVehicle,
  findTruckMirror,
  getFleetFromGameState,
  getLiveTruckView,
  removeVehicle,
  setLiveTruckView,
  syncFleetTruck,
} from './state';
import {
  isDepotKind,
  isTransportKind,
  type Depot,
  type DepotKind,
  type TransportKind,
  type VehicleState,
} from './types';

// Buy, sell and clone actions for vehicles of every transport kind. Plain TypeScript, no
// Three.js. Each action checks the vehicle type, the depot kind, the route and group and the
// funds before it changes the game state. Failed actions change nothing and return an error.
//
// Depots: the legacy GameState.depots entries are road depots. Rail depots, boatyards and
// hangars come from the owner cards of those buildings (RD-018 to RD-020) through
// VehicleActionOptions.fleetDepots, keyed by depot ID, until the save carries every depot kind.
//
// Money: actions change GameState.money, the live cash field used by the truck and building
// rules. Ledger entries belong to ECO-001 and ECO-004; sell returns the exact resale credit
// and accepts a resaleValue function so ECO-004 can plug in its full resale model.

function buildDefaultVehicleRegistry(): VehicleRegistry {
  const byId = new Map<string, VehicleType>();
  for (const type of VEHICLE_REGISTRY.types) byId.set(type.id, type);
  for (const type of STAGE1_VEHICLE_TYPES) if (!byId.has(type.id)) byId.set(type.id, type);
  for (const type of RAIL_VEHICLE_TYPES) if (!byId.has(type.id)) byId.set(type.id, type);
  return createVehicleRegistry([...byId.values()]);
}

// Types the fleet actions know now: VEHICLE_REGISTRY entries, the Stage 1 truck roster and the
// rail roster. Later rosters join when a card adds them to VEHICLE_REGISTRY, or a caller can
// pass its own registry in VehicleActionOptions.
export const FLEET_VEHICLE_REGISTRY: VehicleRegistry = buildDefaultVehicleRegistry();

export interface VehicleActionOptions {
  // Vehicle type registry to check buy, sell and clone against. Default: FLEET_VEHICLE_REGISTRY.
  registry?: VehicleRegistry;
  // Extra depots with kinds for rail, boats and planes. Legacy GameState.depots entries are
  // always road depots. When an ID is in both lists, this list wins.
  fleetDepots?: readonly Depot[];
  // Resale formula for sell. Default: getDefaultVehicleResaleValue. ECO-004 can pass its full
  // resale model here; values are rounded to whole dollars and clamped at 0.
  resaleValue?: (vehicle: VehicleState, registry: VehicleRegistry) => number;
}

export interface BuyVehicleRequest {
  transport: TransportKind;
  // Lead type ID: truck type, locomotive, aircraft or ship.
  typeId: string;
  // Depot of the matching kind where the vehicle is delivered and parked.
  depotId: number;
  // Train wagons in order behind the locomotive. Empty or missing buys a lone locomotive.
  wagonTypeIds?: string[];
  // Display name. Missing or blank picks the next free automatic name for the type.
  name?: string;
  // Route to assign, or null for none. A train or truck route must match the transport kind.
  routeId?: number | null;
  // Group to join, or null for none. Missing joins the route group when the route has one.
  groupId?: number | null;
}

export interface SellVehicleRequest {
  vehicleId: number;
  // Depot where the sale is booked. Its kind must match the vehicle transport.
  depotId: number;
}

export interface CloneVehicleRequest {
  vehicleId: number;
  // Depot of the matching kind where the copy is delivered and parked.
  depotId: number;
  // Display name for the copy. Missing or blank picks the next free automatic name.
  name?: string;
  // Route for the copy. Missing copies the source route; null leaves the copy unassigned.
  routeId?: number | null;
  // Group for the copy. Missing copies the source group; null leaves the copy ungrouped.
  groupId?: number | null;
}

export interface VehicleActionResult extends ActionResult {
  // Bought or cloned vehicle, or the vehicle removed by sell. Missing on failure and on checks.
  vehicle?: VehicleState;
  // Total purchase price for buy and clone. Set when the request is valid, even if funds fail.
  cost?: number;
  // Resale credit for sell. Set when the request is valid.
  resale?: number;
}

// --- Default resale value ---

// The default resale model before ECO-004 owns the full formula. A new unit sells for its
// purchase price. Age, mileage and low condition each wear it, up to 75% in total, so a unit
// always keeps at least 25% of its price. A train is valued unit by unit: loco plus wagons.
const RESALE_AGE_DEPRECIATION_TICKS = SETTINGS.ticksPerDay * 365 * 10;
const RESALE_MILEAGE_DEPRECIATION = 10_000;
const RESALE_MAX_WEAR = 0.75;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function getDefaultVehicleResaleValue(
  vehicle: VehicleState,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): number {
  let total = 0;
  for (const unit of vehicle.units) {
    const type = registry.byId.get(unit.typeId) ?? FLEET_VEHICLE_REGISTRY.byId.get(unit.typeId);
    if (!type) continue;
    const ageWear = clamp01(unit.ageTicks / RESALE_AGE_DEPRECIATION_TICKS);
    const mileageWear = clamp01(unit.mileage / RESALE_MILEAGE_DEPRECIATION);
    const conditionWear = 1 - clamp01(unit.condition);
    const wear = (RESALE_MAX_WEAR * (ageWear + mileageWear + conditionWear)) / 3;
    total += type.purchaseCost * (1 - wear);
  }
  return Math.max(0, Math.round(total));
}

export function getVehicleResaleValue(
  vehicle: VehicleState,
  options: VehicleActionOptions = {},
): number {
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const calculate = options.resaleValue ?? getDefaultVehicleResaleValue;
  const raw = calculate(vehicle, registry);
  return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
}

// --- Auto names ---

// Next automatic name for a type: "Freight Hauler 4" after the highest existing number for
// that type name. Other names and custom names do not count.
export function nextVehicleName(vehicles: readonly VehicleState[], typeName: string): string {
  const prefix = `${typeName} `;
  let highest = 0;
  for (const vehicle of vehicles) {
    if (!vehicle.name.startsWith(prefix)) continue;
    const suffix = vehicle.name.slice(prefix.length);
    if (!/^\d+$/.test(suffix)) continue;
    const number = Number(suffix);
    if (Number.isSafeInteger(number) && number > highest) highest = number;
  }
  return `${prefix}${highest + 1}`;
}

// --- Internal plans ---

interface ResolvedDepot {
  id: number;
  kind: DepotKind;
  tile: TileCoord;
  orientation: Orientation;
  // Legacy GameState.depots road depots need a connected entry road.
  legacy: boolean;
}

interface PurchasePlan {
  ok: true;
  transport: TransportKind;
  typeId: string;
  wagonTypeIds: string[];
  name: string;
  cost: number;
  spawn: TileCoord;
  routeId: number | null;
  groupId: number | null;
}

interface PlanFailure {
  ok: false;
  error: string;
  cost?: number;
}

type PurchasePlanResult = PurchasePlan | PlanFailure;

type PurchaseVerb = 'Buying' | 'Cloning';

function fail(error: string, extra?: { cost?: number }): PlanFailure {
  return { ok: false, error, ...extra };
}

// Extra depots come from callers, so a malformed entry is ignored instead of throwing.
function isUsableFleetDepot(value: unknown): value is Depot {
  if (!isRecord(value)) return false;
  const tile = value.tile;
  return (
    isPositiveInt(value.id) &&
    isDepotKind(value.kind) &&
    isRecord(tile) &&
    typeof tile.x === 'number' &&
    Number.isInteger(tile.x) &&
    typeof tile.y === 'number' &&
    Number.isInteger(tile.y) &&
    isOrientation(value.orientation)
  );
}

function resolveDepot(
  game: GameState,
  depotId: number,
  options: VehicleActionOptions,
): ResolvedDepot | null {
  const extra = options.fleetDepots;
  if (extra) {
    const found = extra.find((depot) => isUsableFleetDepot(depot) && depot.id === depotId);
    if (found) {
      return {
        id: found.id,
        kind: found.kind,
        tile: { x: found.tile.x, y: found.tile.y },
        orientation: found.orientation,
        legacy: false,
      };
    }
  }
  const legacy = game.depots.find((depot) => depot.id === depotId);
  if (!legacy) return null;
  return {
    id: legacy.id,
    kind: 'road_depot',
    tile: { x: legacy.tile.x, y: legacy.tile.y },
    orientation: legacy.orientation,
    legacy: true,
  };
}

function checkDepotFor(
  game: GameState,
  depotId: unknown,
  transport: TransportKind,
  verb: PurchaseVerb | 'Selling',
  options: VehicleActionOptions,
): { ok: true; depot: ResolvedDepot } | { ok: false; error: string } {
  const needed = DEPOT_KIND_FOR_TRANSPORT[transport];
  if (!isPositiveInt(depotId)) {
    return { ok: false, error: `${verb} a ${transport} needs a ${needed}.` };
  }
  const depot = resolveDepot(game, depotId, options);
  if (!depot) return { ok: false, error: `Unknown depot: ${depotId}.` };
  if (depot.kind !== needed) {
    return {
      ok: false,
      error: `${verb} a ${transport} needs a ${needed}; depot ${depotId} is a ${depot.kind}.`,
    };
  }
  return { ok: true, depot };
}

function inMap(game: GameState, tile: TileCoord): boolean {
  return (
    Number.isInteger(tile.x) &&
    Number.isInteger(tile.y) &&
    tile.x >= 0 &&
    tile.y >= 0 &&
    tile.x < game.mapSize &&
    tile.y < game.mapSize
  );
}

function depotEntryTile(depot: ResolvedDepot): TileCoord {
  if (!isOrientation(depot.orientation)) return { x: depot.tile.x, y: depot.tile.y };
  const info = getOrientation(depot.orientation);
  return { x: depot.tile.x + info.dx, y: depot.tile.y + info.dy };
}

// Where a bought vehicle starts. A legacy road depot needs a road on its entry tile and parks
// the vehicle there, the same rule as buyTruck. Other depots park on their entry tile when it
// is on the map, or on the depot tile otherwise.
function getPurchaseSpawn(
  game: GameState,
  depot: ResolvedDepot,
): { ok: true; tile: TileCoord } | { ok: false; error: string } {
  const entry = depotEntryTile(depot);
  if (depot.legacy) {
    if (!inMap(game, entry)) {
      return { ok: false, error: 'Depot is not connected: its entry tile needs a road.' };
    }
    const index = entry.y * game.mapSize + entry.x;
    if (!game.roads[index]) {
      return { ok: false, error: 'Depot is not connected: its entry tile needs a road.' };
    }
    return { ok: true, tile: entry };
  }
  if (inMap(game, entry)) return { ok: true, tile: entry };
  if (inMap(game, depot.tile)) return { ok: true, tile: { x: depot.tile.x, y: depot.tile.y } };
  return { ok: false, error: `Depot ${depot.id} is outside the map.` };
}

function planPurchase(
  game: GameState,
  request: BuyVehicleRequest,
  verb: PurchaseVerb,
  options: VehicleActionOptions,
): PurchasePlanResult {
  // Repair the legacy truck mirror first so checks and actions see the same fleet.
  syncFleetTruck(game);
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  if (!isRecord(request)) return fail('Vehicle request must be an object.');

  const transport = request.transport;
  if (!isTransportKind(transport)) {
    return fail(`Unknown vehicle transport: ${String(transport)}.`);
  }
  const neededKind = DEPOT_KIND_FOR_TRANSPORT[transport];
  if (!isPositiveInt(request.depotId)) {
    return fail(`${verb} a ${transport} needs a ${neededKind}.`);
  }

  const rawWagonTypeIds: unknown = request.wagonTypeIds;
  const draft: Record<string, unknown> = {
    name: request.name === undefined ? '' : request.name,
    transport,
    typeId: request.typeId,
    depotId: request.depotId,
    routeId: request.routeId === undefined ? null : request.routeId,
    groupId: request.groupId === undefined ? null : request.groupId,
  };
  if (transport === 'train') {
    draft.wagonTypeIds = rawWagonTypeIds === undefined ? [] : rawWagonTypeIds;
  } else if (rawWagonTypeIds !== undefined) {
    draft.wagonTypeIds = rawWagonTypeIds;
  }
  const draftCheck = validateVehicleDraft(draft, registry);
  if (!draftCheck.ok) return fail(draftCheck.errors.join(' '));

  const leadType = registry.byId.get(request.typeId);
  if (!leadType) return fail(`Unknown vehicle type: ${String(request.typeId)}.`);
  const wagonTypeIds: string[] =
    transport === 'train' && Array.isArray(rawWagonTypeIds) ? [...(rawWagonTypeIds as string[])] : [];

  const depotCheck = checkDepotFor(game, request.depotId, transport, verb, options);
  if (!depotCheck.ok) return fail(depotCheck.error);
  const spawnCheck = getPurchaseSpawn(game, depotCheck.depot);
  if (!spawnCheck.ok) return fail(spawnCheck.error);

  const routeId: number | null = request.routeId ?? null;
  const route = routeId === null ? null : (game.routes.find((r) => r.id === routeId) ?? null);
  if (routeId !== null) {
    if (!route) return fail(`Unknown route: ${routeId}.`);
    if (route.transport !== transport) {
      return fail(`Route ${routeId} is a ${route.transport} route, not a ${transport} route.`);
    }
  }
  const groupId: number | null =
    request.groupId !== undefined ? request.groupId : route !== null ? route.groupId : null;
  if (groupId !== null && !game.groups.some((g) => g.id === groupId)) {
    return fail(`Unknown group: ${groupId}.`);
  }

  let cost = leadType.purchaseCost;
  for (const wagonTypeId of wagonTypeIds) {
    const wagonType = registry.byId.get(wagonTypeId);
    if (wagonType) cost += wagonType.purchaseCost;
  }

  const requestedName = request.name;
  const name =
    typeof requestedName === 'string' && requestedName.trim().length > 0
      ? requestedName
      : nextVehicleName(game.vehicles, leadType.name);

  if (!Number.isFinite(game.money) || game.money < cost) {
    return fail(`Not enough money for a ${transport}.`, { cost });
  }

  return {
    ok: true,
    transport,
    typeId: leadType.id,
    wagonTypeIds,
    name,
    cost,
    spawn: spawnCheck.tile,
    routeId,
    groupId,
  };
}

function executePurchase(game: GameState, plan: PurchasePlan): VehicleActionResult {
  const fleet = getFleetFromGameState(game);
  const units = [
    { typeId: plan.typeId },
    ...plan.wagonTypeIds.map((typeId) => ({ typeId })),
  ];
  let vehicle: VehicleState;
  try {
    vehicle = addVehicle(
      fleet,
      {
        name: plan.name,
        transport: plan.transport,
        typeId: plan.typeId,
        units,
        routeId: plan.routeId,
        groupId: plan.groupId,
        tile: { x: plan.spawn.x, y: plan.spawn.y },
      },
      () => game.nextId++,
    );
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  game.money -= plan.cost;
  return { ok: true, vehicle, cost: plan.cost };
}

// --- Buy ---

// Check a buy request without changing money, vehicles, routes or groups. Returns the total
// cost when the vehicle, depot, route, group and funds are valid. Like every action here, it
// repairs a missing legacy truck mirror first on a plain legacy state, so IDs can advance.
export function checkBuyVehicle(
  game: GameState,
  request: BuyVehicleRequest,
  options: VehicleActionOptions = {},
): VehicleActionResult {
  const plan = planPurchase(game, request, 'Buying', options);
  if (!plan.ok) return plan;
  return { ok: true, cost: plan.cost };
}

// Buy a vehicle or train consist at a depot of the matching kind. Takes the purchase cost from
// GameState.money and adds the vehicle to the fleet with fresh units and IDs from nextId.
export function buyVehicle(
  game: GameState,
  request: BuyVehicleRequest,
  options: VehicleActionOptions = {},
): VehicleActionResult {
  const plan = planPurchase(game, request, 'Buying', options);
  if (!plan.ok) return plan;
  return executePurchase(game, plan);
}

// --- Sell ---

interface SellPlan {
  ok: true;
  vehicle: VehicleState;
  resale: number;
}

function planSell(
  game: GameState,
  request: SellVehicleRequest,
  options: VehicleActionOptions,
): SellPlan | PlanFailure {
  syncFleetTruck(game);
  if (!isRecord(request)) return fail('Vehicle sale request must be an object.');
  if (!isPositiveInt(request.vehicleId)) {
    return fail('Vehicle ID must be a positive integer.');
  }
  const vehicle = game.vehicles.find((v) => v.id === request.vehicleId);
  if (!vehicle) return fail(`Unknown vehicle: ${request.vehicleId}.`);
  const depotCheck = checkDepotFor(game, request.depotId, vehicle.transport, 'Selling', options);
  if (!depotCheck.ok) return fail(depotCheck.error);
  if (options.resaleValue) {
    return { ok: true, vehicle, resale: getVehicleResaleValue(vehicle, options) };
  }
  // A sale must never credit $0 because the registry lacks a unit type.
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const unknown = vehicle.units.find(
    (unit) =>
      !registry.byId.has(unit.typeId) && !FLEET_VEHICLE_REGISTRY.byId.has(unit.typeId),
  );
  if (unknown) {
    return fail(`Cannot value vehicle: unknown vehicle type ${unknown.typeId}.`);
  }
  return { ok: true, vehicle, resale: getDefaultVehicleResaleValue(vehicle, registry) };
}

// Remove a vehicle from the fleet at a depot of the matching kind and return its resale value.
// The vehicle leaves every group list. Shared route plans stay. Selling the legacy truck
// mirror also clears the legacy truck field so the next fleet sync does not bring the truck back.
export function sellVehicle(
  game: GameState,
  request: SellVehicleRequest,
  options: VehicleActionOptions = {},
): VehicleActionResult {
  const plan = planSell(game, request, options);
  if (!plan.ok) return plan;
  const mirror = getLiveTruckView(game) !== null ? findTruckMirror(game) : null;
  if (mirror !== null && mirror.id === plan.vehicle.id) {
    setLiveTruckView(game, null);
  }
  const removed = removeVehicle(getFleetFromGameState(game), plan.vehicle.id);
  if (!removed) return fail(`Unknown vehicle: ${plan.vehicle.id}.`);
  game.money += plan.resale;
  return { ok: true, vehicle: removed, resale: plan.resale };
}

// Check a sell request without changing money, vehicles, routes or groups. Returns the resale
// credit when the vehicle and depot are valid. Repairs a missing legacy truck mirror first.
export function checkSellVehicle(
  game: GameState,
  request: SellVehicleRequest,
  options: VehicleActionOptions = {},
): VehicleActionResult {
  const plan = planSell(game, request, options);
  if (!plan.ok) return plan;
  return { ok: true, resale: plan.resale };
}

// --- Clone ---

function planClone(
  game: GameState,
  request: CloneVehicleRequest,
  options: VehicleActionOptions,
): PurchasePlanResult {
  syncFleetTruck(game);
  if (!isRecord(request)) return fail('Vehicle clone request must be an object.');
  if (!isPositiveInt(request.vehicleId)) {
    return fail('Vehicle ID must be a positive integer.');
  }
  const source = game.vehicles.find((v) => v.id === request.vehicleId);
  if (!source) return fail(`Unknown vehicle: ${request.vehicleId}.`);
  const neededKind = DEPOT_KIND_FOR_TRANSPORT[source.transport];
  if (!isPositiveInt(request.depotId)) {
    return fail(`Cloning a ${source.transport} needs a ${neededKind}.`);
  }
  const buyRequest: BuyVehicleRequest = {
    transport: source.transport,
    typeId: source.typeId,
    depotId: request.depotId,
    name: request.name,
    routeId: request.routeId === undefined ? source.routeId : request.routeId,
    groupId: request.groupId === undefined ? source.groupId : request.groupId,
  };
  if (source.transport === 'train') {
    buyRequest.wagonTypeIds = source.units.slice(1).map((unit) => unit.typeId);
  }
  return planPurchase(game, buyRequest, 'Cloning', options);
}

// Check a clone request without changing money, vehicles, routes or groups. Returns the total
// purchase cost when the source vehicle, depot, route, group and funds are valid. Repairs a
// missing legacy truck mirror first.
export function checkCloneVehicle(
  game: GameState,
  request: CloneVehicleRequest,
  options: VehicleActionOptions = {},
): VehicleActionResult {
  const plan = planClone(game, request, options);
  if (!plan.ok) return plan;
  return { ok: true, cost: plan.cost };
}

// Clone a vehicle as a new vehicle of the same type and (for a train) the same consist recipe.
// The copy takes the source route and group unless the request overrides them. It has fresh
// units with full condition, no cargo, no live path and zero counters, and costs the full
// purchase price from GameState.money.
export function cloneVehicle(
  game: GameState,
  request: CloneVehicleRequest,
  options: VehicleActionOptions = {},
): VehicleActionResult {
  const plan = planClone(game, request, options);
  if (!plan.ok) return plan;
  return executePurchase(game, plan);
}

// --- Helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}
