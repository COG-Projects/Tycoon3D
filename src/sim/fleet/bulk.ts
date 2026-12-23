// FLT-022 bulk fleet actions across trucks, trains, planes and boats. Plain TypeScript, no
// Three.js. One request selects many vehicle IDs and one action: sell, assign route, assign
// group, refit, send to depot, pause, resume or set an auto-replace rule.
//
// Every item is validated on its own. The result returns done, skipped and failed counts and
// one item outcome per vehicle (with a reason for skipped and failed items). Money changes
// only for done items: sell credits each done resale, refit charges each done refit cost, and
// the other actions cost nothing. The preview runs the same checks and returns the same item
// outcomes, total cost, total resale and expected money without changing the game state.
//
// Skipped means the vehicle is valid for the action but already in the wanted state, for
// example already paused, already on the route, already at the depot or already refitting.
// Failed means the item cannot be changed: unknown vehicle, wrong depot kind for the
// transport, route transport mismatch, vehicle in transit or busy, short cash, rule limit and
// so on. A batch can mix transport kinds; each kind needs a depot of its own kind, so a
// single depot leaves the other kinds in failed with a clear reason.
//
// Pause keeps the route slot, order index and cargo and clears any live leg; the daily
// running cost of a paused vehicle is halved in core/tick.ts. Resume sets the vehicle back to
// idle so the state machine plans its current order on the next tick. Send to depot parks
// the vehicle on the depot entry tile (or depot tile) and keeps its cargo. The legacy single
// truck mirror is refused for every action except sell, which clears the legacy truck.

import { getOrientation, isOrientation } from '../../data/orientation';
import type { GameState, TileCoord } from '../types';
import type { VehicleRegistry } from '../unlocks/registry';
import {
  FLEET_VEHICLE_REGISTRY,
  checkSellVehicle,
  sellVehicle,
  type VehicleActionOptions,
} from './actions';
import {
  addAutoReplaceRule,
  getAutoReplaceRules,
  type AutoReplaceTarget,
  type AutoReplaceTrigger,
} from './autoReplace';
import { DEPOT_KIND_FOR_TRANSPORT } from './draftTypes';
import { addVehicleToGroup } from './groups';
import {
  checkRefitVehicle,
  getRefitJobForVehicle,
  startRefit,
  type RefitVehicleRequest,
} from './refit';
import { findTruckMirror, getLiveTruckView, syncFleetTruck } from './state';
import {
  isCargoClass,
  isDepotKind,
  type CargoClass,
  type Depot,
  type DepotKind,
  type FleetState,
  type TransportKind,
  type VehicleState,
} from './types';

export const BULK_FLEET_ACTIONS = [
  'sell',
  'assignRoute',
  'assignGroup',
  'refit',
  'sendToDepot',
  'pause',
  'resume',
  'setAutoReplace',
] as const;

export type BulkFleetAction = (typeof BULK_FLEET_ACTIONS)[number];

export function isBulkFleetAction(value: unknown): value is BulkFleetAction {
  return typeof value === 'string' && (BULK_FLEET_ACTIONS as readonly string[]).includes(value);
}

export interface BulkFleetRequest {
  vehicleIds: readonly number[];
  action: BulkFleetAction;
  // Depot for sell, refit, sendToDepot and setAutoReplace. Its kind must match each vehicle.
  depotId?: number;
  // Target route for assignRoute, or null to remove the route.
  routeId?: number | null;
  // Target group for assignGroup, or null to remove the group.
  groupId?: number | null;
  // Refit target fields, passed to checkRefitVehicle / startRefit for each train or vehicle.
  cargoClass?: CargoClass;
  targetTypeId?: string;
  wagonIndex?: number;
  // Auto-replace rule fields for setAutoReplace. One rule is added per selected vehicle.
  trigger?: AutoReplaceTrigger;
  target?: AutoReplaceTarget;
}

export interface BulkFleetOptions {
  // Vehicle type registry. Default: FLEET_VEHICLE_REGISTRY (trucks and rail; pass a registry
  // with ship and aircraft types to run bulk actions on boats and planes).
  registry?: VehicleRegistry;
  // Extra depots with kinds for rail depots, boatyards and hangars. Legacy GameState.depots
  // entries are always road depots. When an ID is in both lists, this list wins.
  fleetDepots?: readonly Depot[];
  // Resale formula for sell, passed through to checkSellVehicle / sellVehicle.
  resaleValue?: (vehicle: VehicleState, registry: VehicleRegistry) => number;
}

export type BulkFleetItemOutcome = 'done' | 'skipped' | 'failed';

export interface BulkFleetItemResult {
  vehicleId: number;
  outcome: BulkFleetItemOutcome;
  // Whole dollars charged for this item when done (refit only, otherwise 0).
  cost: number;
  // Whole dollars credited for this item when done (sell only, otherwise 0).
  resale: number;
  // Short reason for a skipped or failed item. Missing for done items.
  reason?: string;
}

export interface BulkFleetOutcome {
  // True when the request itself was valid and every item was checked. Item failures do not
  // make ok false; read done, skipped and failed for the item summary.
  ok: boolean;
  error?: string;
  action: BulkFleetAction | null;
  total: number;
  done: number;
  skipped: number;
  failed: number;
  totalCost: number;
  totalResale: number;
  moneyBefore: number;
  // Expected money for a preview, actual money after the batch for an applied action.
  moneyAfter: number;
  items: BulkFleetItemResult[];
}

interface ResolvedDepot {
  id: number;
  kind: DepotKind;
  tile: TileCoord;
  orientation: number;
  tiles: TileCoord[];
  entry: TileCoord | null;
}

// --- Small guards ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

function isPositiveInt(value: unknown): value is number {
  return isWholeNumber(value) && value >= 1;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function inMapSize(game: { mapSize?: unknown }, tile: TileCoord): boolean {
  const size = game.mapSize;
  if (!isWholeNumber(size) || size < 1) return false;
  return (
    Number.isInteger(tile.x) &&
    Number.isInteger(tile.y) &&
    tile.x >= 0 &&
    tile.y >= 0 &&
    tile.x < size &&
    tile.y < size
  );
}

function tilesEqual(a: TileCoord, b: TileCoord): boolean {
  return a.x === b.x && a.y === b.y;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (isRecord(a) && isRecord(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

// --- Depot helpers ---

function isUsableFleetDepot(value: unknown): value is Depot {
  if (!isRecord(value)) return false;
  const tile = value.tile;
  return (
    isPositiveInt(value.id) &&
    isDepotKind(value.kind) &&
    isRecord(tile) &&
    isWholeNumber(tile.x) &&
    isWholeNumber(tile.y) &&
    isOrientation(value.orientation)
  );
}

function entryTile(tile: TileCoord, orientation: unknown): TileCoord | null {
  if (!isOrientation(orientation)) return null;
  const info = getOrientation(orientation);
  return { x: tile.x + info.dx, y: tile.y + info.dy };
}

function collectTiles(found: Depot, tile: TileCoord): TileCoord[] {
  const tiles: TileCoord[] = [{ x: tile.x, y: tile.y }];
  const rawTiles: unknown = found.tiles;
  if (Array.isArray(rawTiles)) {
    for (const raw of rawTiles) {
      if (!isRecord(raw) || !isWholeNumber(raw.x) || !isWholeNumber(raw.y)) continue;
      const candidate = { x: raw.x, y: raw.y };
      if (!tiles.some((entry) => tilesEqual(entry, candidate))) tiles.push(candidate);
    }
  }
  return tiles;
}

function resolveDepot(
  game: GameState,
  depotId: number,
  fleetDepots: readonly Depot[] | undefined,
): ResolvedDepot | null {
  if (fleetDepots) {
    const found = fleetDepots.find((depot) => isUsableFleetDepot(depot) && depot.id === depotId);
    if (found) {
      const tile = { x: found.tile.x, y: found.tile.y };
      return {
        id: found.id,
        kind: found.kind,
        tile,
        orientation: found.orientation,
        tiles: collectTiles(found, tile),
        entry: entryTile(tile, found.orientation),
      };
    }
  }
  const rawDepots: unknown = game.depots;
  if (!Array.isArray(rawDepots)) return null;
  const legacy = rawDepots.find((depot) => isRecord(depot) && depot.id === depotId);
  if (!isRecord(legacy) || !isRecord(legacy.tile)) return null;
  const tile = { x: legacy.tile.x as number, y: legacy.tile.y as number };
  return {
    id: depotId,
    kind: 'road_depot',
    tile,
    orientation: typeof legacy.orientation === 'number' ? legacy.orientation : 0,
    tiles: [tile],
    entry: entryTile(tile, legacy.orientation),
  };
}

function parkTileForDepot(game: GameState, depot: ResolvedDepot): TileCoord | null {
  if (depot.entry && inMapSize(game, depot.entry)) return { ...depot.entry };
  if (inMapSize(game, depot.tile)) return { ...depot.tile };
  return null;
}

function isAtDepot(vehicle: VehicleState, depot: ResolvedDepot): boolean {
  if (!isRecord(vehicle.tile)) return false;
  if (tilesEqual(vehicle.tile, depot.tile)) return true;
  if (depot.entry && tilesEqual(vehicle.tile, depot.entry)) return true;
  return depot.tiles.some((tile) => tilesEqual(vehicle.tile, tile));
}

function isParkedAtDepot(vehicle: VehicleState, depot: ResolvedDepot): boolean {
  return (
    isAtDepot(vehicle, depot) &&
    vehicle.status !== 'driving' &&
    (!Array.isArray(vehicle.path) || vehicle.path.length === 0) &&
    vehicle.progress === 0
  );
}

// --- Vehicle helpers ---

function isLegacyTruckMirror(game: GameState, vehicleId: number): boolean {
  if (getLiveTruckView(game) === null) return false;
  const mirror = findTruckMirror(game);
  return mirror !== null && mirror.id === vehicleId;
}

function findVehicle(game: GameState, vehicleId: number): VehicleState | null {
  if (!Array.isArray(game.vehicles)) return null;
  return game.vehicles.find((entry) => entry.id === vehicleId) ?? null;
}

function findFleet(game: GameState): FleetState {
  return {
    vehicles: Array.isArray(game.vehicles) ? game.vehicles : [],
    routes: Array.isArray(game.routes) ? game.routes : [],
    groups: Array.isArray(game.groups) ? game.groups : [],
    stops: [],
    depots: [],
    cargoLots: [],
    unlocks: game.unlocks,
  };
}

function groupOfVehicle(fleet: FleetState, vehicle: VehicleState): number | null {
  if (vehicle.groupId !== null && fleet.groups.some((group) => group.id === vehicle.groupId)) {
    return vehicle.groupId;
  }
  for (const group of fleet.groups) {
    if (Array.isArray(group.vehicleIds) && group.vehicleIds.includes(vehicle.id)) return group.id;
  }
  return null;
}

function ungroupVehicle(fleet: FleetState, vehicle: VehicleState): void {
  for (const group of fleet.groups) {
    if (Array.isArray(group.vehicleIds) && group.vehicleIds.includes(vehicle.id)) {
      group.vehicleIds = group.vehicleIds.filter((id) => id !== vehicle.id);
    }
  }
  vehicle.groupId = null;
}

function clearLiveLeg(vehicle: VehicleState): void {
  vehicle.path = [];
  vehicle.pathIndex = 0;
  vehicle.progress = 0;
  vehicle.dwellTicks = 0;
  vehicle.dwellReason = null;
  vehicle.alert = null;
}

function assignRouteToVehicle(
  vehicle: VehicleState,
  routeId: number | null,
  route: { orders?: unknown } | null,
): void {
  clearLiveLeg(vehicle);
  vehicle.routeId = routeId;
  const orderCount = route && Array.isArray(route.orders) ? route.orders.length : 0;
  vehicle.currentOrder = routeId !== null && orderCount > 0 ? 0 : -1;
  if (vehicle.status !== 'paused' && vehicle.status !== 'servicing') {
    vehicle.status = 'idle';
  }
}

function moveVehicleToDepot(vehicle: VehicleState, tile: TileCoord): void {
  clearLiveLeg(vehicle);
  vehicle.tile = { x: tile.x, y: tile.y };
  if (vehicle.status !== 'paused' && vehicle.status !== 'servicing') {
    vehicle.status = 'idle';
  }
}

function pauseVehicle(vehicle: VehicleState): void {
  clearLiveLeg(vehicle);
  vehicle.status = 'paused';
}

function resumeVehicle(vehicle: VehicleState): void {
  if (vehicle.status === 'paused') vehicle.status = 'idle';
  vehicle.alert = null;
}

// --- Request validation ---

function labelFor(action: BulkFleetAction): string {
  switch (action) {
    case 'sell':
      return 'Selling';
    case 'assignRoute':
      return 'Assign route';
    case 'assignGroup':
      return 'Assign group';
    case 'refit':
      return 'Refit';
    case 'sendToDepot':
      return 'Send to depot';
    case 'pause':
      return 'Pause';
    case 'resume':
      return 'Resume';
    case 'setAutoReplace':
      return 'Set auto-replace';
  }
}

function checkBulkRequest(
  game: GameState,
  action: BulkFleetAction,
  request: Record<string, unknown>,
): string | null {
  const label = labelFor(action);
  if (
    action === 'sell' ||
    action === 'refit' ||
    action === 'sendToDepot' ||
    action === 'setAutoReplace'
  ) {
    if (!isPositiveInt(request.depotId)) {
      return `${label} needs a depot ID.`;
    }
  }
  if (action === 'assignRoute') {
    if (request.routeId === undefined) {
      return 'Assign route needs a route ID or null.';
    }
    if (request.routeId !== null) {
      if (!isPositiveInt(request.routeId)) {
        return 'Route ID must be a positive integer or null.';
      }
      const routes = Array.isArray(game.routes) ? game.routes : [];
      if (!routes.some((route) => isRecord(route) && route.id === request.routeId)) {
        return `Unknown route: ${request.routeId}.`;
      }
    }
  }
  if (action === 'assignGroup') {
    if (request.groupId === undefined) {
      return 'Assign group needs a group ID or null.';
    }
    if (request.groupId !== null) {
      if (!isPositiveInt(request.groupId)) {
        return 'Group ID must be a positive integer or null.';
      }
      const groups = Array.isArray(game.groups) ? game.groups : [];
      if (!groups.some((group) => isRecord(group) && group.id === request.groupId)) {
        return `Unknown group: ${request.groupId}.`;
      }
    }
  }
  if (action === 'refit') {
    if (request.cargoClass !== undefined && !isCargoClass(request.cargoClass)) {
      return `Unknown cargo class: ${String(request.cargoClass)}.`;
    }
    if (request.targetTypeId !== undefined && !isNonEmptyString(request.targetTypeId)) {
      return 'Target vehicle type must be a non-empty string.';
    }
    if (request.wagonIndex !== undefined && !isWholeNumber(request.wagonIndex)) {
      return 'Wagon index must be a whole number.';
    }
  }
  if (action === 'setAutoReplace') {
    if (!isRecord(request.trigger) || !isRecord(request.target)) {
      return 'Set auto-replace needs a trigger and a target.';
    }
  }
  return null;
}

// --- Auto-replace scratch state for previews ---

// Shallow copy of the game state with a private auto-replace book and its own nextId. The
// preview calls the real addAutoReplaceRule on this copy so checks, rule limits and generated
// IDs follow the same path without touching the live state or its arrays.
function makeAutoReplaceScratch(game: GameState): GameState {
  const rawBook: unknown = (game as GameState & { autoReplace?: unknown }).autoReplace;
  const scratch: Record<string, unknown> = { ...game };
  if (rawBook !== undefined) {
    try {
      scratch.autoReplace = JSON.parse(JSON.stringify(rawBook));
    } catch {
      scratch.autoReplace = rawBook;
    }
  }
  return scratch as unknown as GameState;
}

// --- Core batch runner ---

interface BatchItemState {
  removed: Set<number>;
  route: Map<number, number | null>;
  group: Map<number, number | null>;
  movedToDepot: Set<number>;
  paused: Set<number>;
  resumed: Set<number>;
  refitting: Set<number>;
}

function createBatchState(): BatchItemState {
  return {
    removed: new Set(),
    route: new Map(),
    group: new Map(),
    movedToDepot: new Set(),
    paused: new Set(),
    resumed: new Set(),
    refitting: new Set(),
  };
}

function failOutcome(
  error: string,
  action: BulkFleetAction | null,
  moneyBefore: number,
): BulkFleetOutcome {
  return {
    ok: false,
    error,
    action,
    total: 0,
    done: 0,
    skipped: 0,
    failed: 0,
    totalCost: 0,
    totalResale: 0,
    moneyBefore,
    moneyAfter: moneyBefore,
    items: [],
  };
}

function runBulk(
  game: GameState,
  request: unknown,
  options: BulkFleetOptions,
  apply: boolean,
): BulkFleetOutcome {
  const moneyBefore =
    isRecord(game) && typeof game.money === 'number' && Number.isFinite(game.money)
      ? game.money
      : 0;
  if (!isRecord(game)) return failOutcome('Game state must be an object.', null, moneyBefore);
  if (!Array.isArray(game.vehicles)) {
    return failOutcome('Game state needs a vehicle list.', null, moneyBefore);
  }
  if (!isRecord(request)) return failOutcome('Bulk request must be an object.', null, moneyBefore);
  const action = request.action;
  if (!isBulkFleetAction(action)) {
    return failOutcome(`Unknown bulk fleet action: ${String(action)}.`, null, moneyBefore);
  }
  const idsRaw: unknown = request.vehicleIds;
  if (!Array.isArray(idsRaw)) {
    return failOutcome('Bulk request needs a vehicleIds list.', action, moneyBefore);
  }
  const requestError = checkBulkRequest(game, action, request);
  if (requestError) return failOutcome(requestError, action, moneyBefore);

  // Repair a missing legacy truck mirror first so checks and actions share one fleet view.
  syncFleetTruck(game);

  const registry: VehicleRegistry =
    options && options.registry !== undefined ? options.registry : FLEET_VEHICLE_REGISTRY;
  const fleetDepots = options ? options.fleetDepots : undefined;
  const actionOptions: VehicleActionOptions = {
    registry,
    fleetDepots,
    resaleValue: options ? options.resaleValue : undefined,
  };
  const fleet = findFleet(game);
  const depotId = request.depotId as number;
  const routeId = (request.routeId === undefined ? null : request.routeId) as number | null;
  const groupId = (request.groupId === undefined ? null : request.groupId) as number | null;
  const autoScratch =
    action === 'setAutoReplace' && !apply ? makeAutoReplaceScratch(game) : null;

  const items: BulkFleetItemResult[] = [];
  let done = 0;
  let skipped = 0;
  let failed = 0;
  let totalCost = 0;
  let totalResale = 0;
  let virtualMoney = moneyBefore;
  const state = createBatchState();

  const push = (
    vehicleId: number,
    outcome: BulkFleetItemOutcome,
    reason?: string,
    cost = 0,
    resale = 0,
  ): void => {
    if (outcome === 'done') {
      done++;
      totalCost += cost;
      totalResale += resale;
    } else if (outcome === 'skipped') {
      skipped++;
    } else {
      failed++;
    }
    items.push({
      vehicleId,
      outcome,
      cost,
      resale,
      ...(reason ? { reason } : {}),
    });
  };

  for (const rawId of idsRaw as unknown[]) {
    if (!isPositiveInt(rawId)) {
      push(
        typeof rawId === 'number' && Number.isFinite(rawId) ? rawId : 0,
        'failed',
        'Vehicle ID must be a positive integer.',
      );
      continue;
    }
    const id = rawId;
    const vehicle = findVehicle(game, id);
    const legacy = isLegacyTruckMirror(game, id);

    switch (action) {
      case 'sell': {
        if (!vehicle || (!apply && state.removed.has(id))) {
          push(id, 'failed', `Unknown vehicle: ${id}.`);
          break;
        }
        if (apply) {
          const result = sellVehicle(game, { vehicleId: id, depotId }, actionOptions);
          if (result.ok) push(id, 'done', undefined, 0, result.resale ?? 0);
          else push(id, 'failed', result.error ?? 'Sell failed.');
        } else {
          const result = checkSellVehicle(game, { vehicleId: id, depotId }, actionOptions);
          if (result.ok) {
            const resale = result.resale ?? 0;
            state.removed.add(id);
            virtualMoney += resale;
            push(id, 'done', undefined, 0, resale);
          } else {
            push(id, 'failed', result.error ?? 'Sell failed.');
          }
        }
        break;
      }

      case 'assignRoute': {
        if (!vehicle) {
          push(id, 'failed', `Unknown vehicle: ${id}.`);
          break;
        }
        if (legacy) {
          push(id, 'failed', 'The legacy truck cannot be reassigned.');
          break;
        }
        const current =
          !apply && state.route.has(id) ? (state.route.get(id) as number | null) : vehicle.routeId;
        if (current === routeId) {
          push(
            id,
            'skipped',
            routeId === null ? 'Already has no route.' : 'Already assigned to this route.',
          );
          break;
        }
        const routes = Array.isArray(game.routes) ? game.routes : [];
        const route =
          routeId === null
            ? null
            : ((routes.find((entry) => entry.id === routeId) ?? null) as {
                id: number;
                transport: TransportKind;
                orders?: unknown;
              } | null);
        if (routeId !== null && route === null) {
          push(id, 'failed', `Unknown route: ${routeId}.`);
          break;
        }
        if (route && route.transport !== vehicle.transport) {
          push(
            id,
            'failed',
            `Route ${routeId} is a ${route.transport} route, not a ${vehicle.transport} route.`,
          );
          break;
        }
        if (apply) assignRouteToVehicle(vehicle, routeId, route);
        else state.route.set(id, routeId);
        push(id, 'done');
        break;
      }

      case 'assignGroup': {
        if (!vehicle) {
          push(id, 'failed', `Unknown vehicle: ${id}.`);
          break;
        }
        if (legacy) {
          push(id, 'failed', 'The legacy truck cannot change group.');
          break;
        }
        const current =
          !apply && state.group.has(id)
            ? (state.group.get(id) as number | null)
            : groupOfVehicle(fleet, vehicle);
        if (current === groupId) {
          push(id, 'skipped', groupId === null ? 'Already ungrouped.' : 'Already in this group.');
          break;
        }
        if (apply) {
          if (groupId === null) {
            ungroupVehicle(fleet, vehicle);
            push(id, 'done');
          } else {
            const result = addVehicleToGroup(fleet, groupId, id);
            if (result.ok) push(id, 'done');
            else push(id, 'failed', result.errors.join(' ') || 'Assign group failed.');
          }
        } else {
          state.group.set(id, groupId);
          push(id, 'done');
        }
        break;
      }

      case 'refit': {
        if (!vehicle) {
          push(id, 'failed', `Unknown vehicle: ${id}.`);
          break;
        }
        if (legacy) {
          push(id, 'failed', 'The legacy truck cannot be refitted; sell it and buy a fleet truck.');
          break;
        }
        if (getRefitJobForVehicle(game, id) || (!apply && state.refitting.has(id))) {
          push(id, 'skipped', 'Already being refitted.');
          break;
        }
        const refitRequest: RefitVehicleRequest = { vehicleId: id, depotId };
        if (request.cargoClass !== undefined) refitRequest.cargoClass = request.cargoClass as CargoClass;
        if (request.targetTypeId !== undefined) {
          refitRequest.targetTypeId = request.targetTypeId as string;
        }
        if (request.wagonIndex !== undefined) refitRequest.wagonIndex = request.wagonIndex as number;
        if (apply) {
          const result = startRefit(game, refitRequest, { registry, fleetDepots });
          if (result.ok) {
            push(id, 'done', undefined, result.cost ?? result.quote?.cost ?? 0, 0);
          } else {
            push(id, 'failed', result.error ?? 'Refit failed.');
          }
        } else {
          const result = checkRefitVehicle(game, refitRequest, { registry, fleetDepots });
          if (!result.ok) {
            push(id, 'failed', result.error ?? 'Refit failed.');
            break;
          }
          const cost = result.cost ?? result.quote?.cost ?? 0;
          if (virtualMoney < cost) {
            push(id, 'failed', 'Not enough money for a refit.');
            break;
          }
          virtualMoney -= cost;
          state.refitting.add(id);
          push(id, 'done', undefined, cost, 0);
        }
        break;
      }

      case 'sendToDepot': {
        if (!vehicle) {
          push(id, 'failed', `Unknown vehicle: ${id}.`);
          break;
        }
        if (legacy) {
          push(id, 'failed', 'The legacy truck cannot be sent to a fleet depot.');
          break;
        }
        const depot = resolveDepot(game, depotId, fleetDepots);
        if (!depot) {
          push(id, 'failed', `Unknown depot: ${depotId}.`);
          break;
        }
        const needed = DEPOT_KIND_FOR_TRANSPORT[vehicle.transport];
        if (depot.kind !== needed) {
          push(
            id,
            'failed',
            `Sending a ${vehicle.transport} needs a ${needed}; depot ${depot.id} is a ${depot.kind}.`,
          );
          break;
        }
        if (isParkedAtDepot(vehicle, depot) || (!apply && state.movedToDepot.has(id))) {
          push(id, 'skipped', 'Already at the depot.');
          break;
        }
        const target = parkTileForDepot(game, depot);
        if (!target) {
          push(id, 'failed', `Depot ${depot.id} is outside the map.`);
          break;
        }
        if (apply) moveVehicleToDepot(vehicle, target);
        else state.movedToDepot.add(id);
        push(id, 'done');
        break;
      }

      case 'pause': {
        if (!vehicle) {
          push(id, 'failed', `Unknown vehicle: ${id}.`);
          break;
        }
        if (legacy) {
          push(id, 'failed', 'The legacy truck cannot be paused.');
          break;
        }
        if (vehicle.status === 'paused' || (!apply && state.paused.has(id))) {
          push(id, 'skipped', 'Already paused.');
          break;
        }
        if (vehicle.status === 'servicing') {
          push(id, 'failed', `Vehicle ${vehicle.name} is being serviced or refitted.`);
          break;
        }
        if (vehicle.status === 'sold') {
          push(id, 'failed', `Vehicle ${vehicle.name} is sold.`);
          break;
        }
        if (apply) pauseVehicle(vehicle);
        else state.paused.add(id);
        push(id, 'done');
        break;
      }

      case 'resume': {
        if (!vehicle) {
          push(id, 'failed', `Unknown vehicle: ${id}.`);
          break;
        }
        if (legacy) {
          push(id, 'failed', 'The legacy truck cannot be resumed.');
          break;
        }
        if (vehicle.status !== 'paused' || (!apply && state.resumed.has(id))) {
          push(id, 'skipped', 'Not paused.');
          break;
        }
        if (apply) resumeVehicle(vehicle);
        else state.resumed.add(id);
        push(id, 'done');
        break;
      }

      case 'setAutoReplace': {
        if (!vehicle) {
          push(id, 'failed', `Unknown vehicle: ${id}.`);
          break;
        }
        if (legacy) {
          push(id, 'failed', 'The legacy truck cannot get an auto-replace rule.');
          break;
        }
        const targetState: GameState = apply ? game : (autoScratch as GameState);
        let existing: ReturnType<typeof getAutoReplaceRules>;
        try {
          existing = getAutoReplaceRules(targetState);
        } catch (error) {
          push(id, 'failed', error instanceof Error ? error.message : String(error));
          break;
        }
        const trigger = request.trigger as AutoReplaceTrigger;
        const target = request.target as AutoReplaceTarget;
        const duplicate = existing.some(
          (rule) =>
            rule.vehicleId === id &&
            rule.transport === vehicle.transport &&
            rule.depotId === depotId &&
            deepEqual(rule.trigger, trigger) &&
            deepEqual(rule.target, target),
        );
        if (duplicate) {
          push(id, 'skipped', 'An identical auto-replace rule already exists for this vehicle.');
          break;
        }
        const result = addAutoReplaceRule(
          targetState,
          { vehicleId: id, transport: vehicle.transport, trigger, target, depotId },
          { registry, fleetDepots },
        );
        if (result.ok) push(id, 'done');
        else push(id, 'failed', result.error ?? 'Auto-replace rule failed.');
        break;
      }
    }
  }

  const actualMoney =
    apply && typeof game.money === 'number' && Number.isFinite(game.money)
      ? game.money
      : moneyBefore;
  return {
    ok: true,
    action,
    total: items.length,
    done,
    skipped,
    failed,
    totalCost,
    totalResale,
    moneyBefore,
    moneyAfter: apply ? actualMoney : virtualMoney,
    items,
  };
}

// Check a bulk fleet request without changing the game state. Returns the item outcomes,
// done / skipped / failed counts, total cost, total resale and expected money after the
// batch. Money-affecting checks run in list order against a virtual cash balance.
export function previewBulkFleetAction(
  game: GameState,
  request: BulkFleetRequest | unknown,
  options: BulkFleetOptions = {},
): BulkFleetOutcome {
  return runBulk(game, request, options, false);
}

// Apply a bulk fleet request. Each done item changes the game state through the normal
// action for that vehicle: money changes only for done items, and failed or skipped items
// stay untouched. The returned counts and totals match previewBulkFleetAction for the state
// at the time of the call.
export function applyBulkFleetAction(
  game: GameState,
  request: BulkFleetRequest | unknown,
  options: BulkFleetOptions = {},
): BulkFleetOutcome {
  return runBulk(game, request, options, true);
}

// Default export helpers for small panels and tests.
export function getBulkActionLabel(action: BulkFleetAction): string {
  switch (action) {
    case 'sell':
      return 'Sell';
    case 'assignRoute':
      return 'Assign route';
    case 'assignGroup':
      return 'Assign group';
    case 'refit':
      return 'Refit';
    case 'sendToDepot':
      return 'Send to depot';
    case 'pause':
      return 'Pause';
    case 'resume':
      return 'Resume';
    case 'setAutoReplace':
      return 'Set auto-replace';
  }
}
