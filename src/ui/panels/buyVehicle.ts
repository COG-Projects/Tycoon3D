import { getOrientation } from '../../data/orientation';
import { SETTINGS } from '../../data/settings';
import { dateFromDay } from '../../sim/date';
import { listAirports } from '../../sim/air/airports';
import { buyVehicle } from '../../sim/fleet/actions';
import { getLiveTruckView } from '../../sim/fleet/state';
import type { Depot, DepotKind, TransportKind } from '../../sim/fleet/types';
import { listRailDepots } from '../../sim/rail/depots';
import type { GameState, TileCoord, ActionResult } from '../../sim/types';
import { isVehicleAvailable, type VehicleRegistry } from '../../sim/unlocks/registry';
import { listDocks } from '../../sim/water/docks';
import { formatMoney } from '../core/widgets';
import {
  DEALERSHIP_DEPOT_KINDS,
  DEALERSHIP_DEPOT_LABELS,
  DEALERSHIP_NEEDS_DEPOT,
  DEALERSHIP_VEHICLE_REGISTRY,
  DealershipPanel,
  buildConsistView,
  type DealershipBuyOutcome,
  type DealershipBuyRequest,
} from './dealership';
import type {
  DealershipComparison,
  DealershipFilterCriteria,
  DealershipFilterOption,
} from './dealershipFilters';
import type { VehicleType } from '../../data/vehicles/types';

// UI-020 live vehicle purchase with model choice.
// The panel (UI-006 dealership) chooses a model or train consist; the game then buys that
// model when the player clicks a matching depot tile (all transport kinds) or a road tile
// (starter single-truck path). Fleet purchases go through buyVehicle from src/sim/fleet/actions.

export interface BuyVehicleSelection {
  readonly transport: TransportKind;
  readonly typeId: string;
  readonly typeName: string;
  readonly wagonTypeIds: readonly string[];
  readonly displayName: string;
  readonly cost: number;
  readonly depotKind: DepotKind;
  readonly depotLabel: string;
  readonly needsDepot: string;
}

export type BuySelectionResult =
  | { ok: true; selection: BuyVehicleSelection }
  | { ok: false; error: string };

export interface BuyAtTileCheck {
  ok: boolean;
  error?: string;
  depotId?: number;
  onRoad?: boolean;
  cost?: number;
}

export interface BuyAtTileOutcome {
  ok: boolean;
  error?: string;
  cost?: number;
  vehicleName?: string;
  vehicleId?: number;
  fleetCount?: number;
}

export interface BuyVehicleContext {
  registry?: VehicleRegistry;
  // Legacy single-truck purchase on a plain road tile. Supplied by main.ts.
  buyLegacyTruck?: (x: number, y: number, typeId: string) => ActionResult;
}

export interface BuyVehicleCallbacks {
  onSelect?: (selection: BuyVehicleSelection) => void;
}

export function gameYear(state: GameState): number {
  return dateFromDay(state.day, SETTINGS.startYear).year;
}

function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

function readTiles(value: unknown, fallback: TileCoord): TileCoord[] {
  if (!Array.isArray(value)) return [copyTile(fallback)];
  const tiles: TileCoord[] = [];
  for (const tile of value) {
    if (
      tile &&
      typeof tile === 'object' &&
      typeof (tile as TileCoord).x === 'number' &&
      typeof (tile as TileCoord).y === 'number'
    ) {
      tiles.push(copyTile(tile as TileCoord));
    }
  }
  return tiles.length > 0 ? tiles : [copyTile(fallback)];
}

// Every depot the live game knows, in the Depot shape fleet actions use. Legacy road depots
// keep the legacy rule inside buyVehicle; rail, boat and air depots come from their records.
export function collectFleetDepots(state: GameState): Depot[] {
  const depots: Depot[] = [];
  const seen = new Set<number>();
  const push = (depot: Depot): void => {
    if (seen.has(depot.id)) return;
    seen.add(depot.id);
    depots.push(depot);
  };
  for (const legacy of state.depots ?? []) {
    push({
      id: legacy.id,
      kind: 'road_depot',
      tile: copyTile(legacy.tile),
      orientation: legacy.orientation,
      tiles: [copyTile(legacy.tile)],
    });
  }
  for (const rail of listRailDepots(state)) {
    push({
      id: rail.id,
      kind: 'rail_depot',
      tile: copyTile(rail.tile),
      orientation: 0,
      tiles: readTiles(rail.tiles, rail.tile),
    });
  }
  for (const dock of listDocks(state)) {
    if (dock.kind !== 'boatyard') continue;
    push({
      id: dock.id,
      kind: 'boatyard',
      tile: copyTile(dock.tile),
      orientation: 0,
      tiles: readTiles(dock.tiles, dock.tile),
    });
  }
  for (const airport of listAirports(state)) {
    if (airport.kind !== 'hangar') continue;
    push({
      id: airport.id,
      kind: 'hangar',
      tile: copyTile(airport.tile),
      orientation: 0,
      tiles: readTiles(airport.tiles, airport.tile),
    });
  }
  return depots;
}

// Only extra depot kinds go through options.fleetDepots. Legacy road depots stay on the
// buyVehicle legacy path so they still need a connected entry road.
function extraFleetDepots(state: GameState): Depot[] {
  return collectFleetDepots(state).filter((depot) => depot.kind !== 'road_depot');
}

function depotHasTile(depot: Depot, x: number, y: number): boolean {
  if (depot.tile.x === x && depot.tile.y === y) return true;
  if ((depot.tiles ?? []).some((tile) => tile.x === x && tile.y === y)) return true;
  if (depot.kind === 'road_depot' && depot.orientation !== undefined) {
    const info = getOrientation(depot.orientation);
    return depot.tile.x + info.dx === x && depot.tile.y + info.dy === y;
  }
  return false;
}

export function findMatchingDepot(
  state: GameState,
  tile: TileCoord,
  transport: TransportKind,
): Depot | null {
  const needed = DEALERSHIP_DEPOT_KINDS[transport];
  return (
    collectFleetDepots(state).find(
      (depot) => depot.kind === needed && depotHasTile(depot, tile.x, tile.y),
    ) ?? null
  );
}

export function findAnyDepotAtTile(state: GameState, tile: TileCoord): Depot | null {
  return (
    collectFleetDepots(state).find((depot) => depotHasTile(depot, tile.x, tile.y)) ?? null
  );
}

function hasRoadAt(state: GameState, x: number, y: number): boolean {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (x < 0 || y < 0 || x >= state.mapSize || y >= state.mapSize) return false;
  return state.roads[y * state.mapSize + x] === true;
}

function isValidTile(state: GameState, tile: TileCoord): boolean {
  if (!tile || typeof tile !== 'object') return false;
  const { x, y } = tile;
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    x >= 0 &&
    y >= 0 &&
    x < state.mapSize &&
    y < state.mapSize
  );
}

// Turn a dealership buy request into the kept selection, checking type, unlock, consist and cost.
export function buildBuySelection(
  state: GameState,
  request: DealershipBuyRequest,
  registry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY,
): BuySelectionResult {
  if (!request || typeof request !== 'object') {
    return { ok: false, error: 'Choose a vehicle model.' };
  }
  const transport = request.transport;
  if (!['truck', 'train', 'plane', 'boat'].includes(transport)) {
    return { ok: false, error: `Unknown transport kind: ${String(transport)}.` };
  }
  const typeId = typeof request.typeId === 'string' ? request.typeId.trim() : '';
  if (typeId === '') return { ok: false, error: 'Choose a vehicle model.' };
  const type = registry.byId.get(typeId);
  if (!type) return { ok: false, error: `Unknown vehicle type: ${typeId}.` };
  if (type.transport !== transport) {
    return { ok: false, error: `Vehicle type ${typeId} is not a ${transport}.` };
  }
  const year = gameYear(state);
  const unlockState = state.unlocks ?? ({} as GameState['unlocks']);
  if (!isVehicleAvailable(type, unlockState, year)) {
    return { ok: false, error: `Vehicle type ${typeId} is locked.` };
  }
  let wagonTypeIds: string[] = [];
  let displayName = type.name;
  let cost = type.purchaseCost;
  if (transport === 'train') {
    wagonTypeIds = Array.isArray(request.wagonTypeIds)
      ? request.wagonTypeIds.filter((id): id is string => typeof id === 'string')
      : [];
    for (const wagonId of wagonTypeIds) {
      const wagon = registry.byId.get(wagonId);
      if (!wagon) return { ok: false, error: `Unknown wagon type: ${wagonId}.` };
      if (!isVehicleAvailable(wagon, unlockState, year)) {
        return { ok: false, error: `Wagon type ${wagonId} is locked.` };
      }
    }
    const consist = buildConsistView({ locoTypeId: typeId, wagonTypeIds }, registry);
    if (!consist) return { ok: false, error: 'Train consist is not valid.' };
    cost = consist.purchaseCost;
    displayName =
      consist.wagonCount > 0
        ? `${consist.locoName} + ${consist.wagonCount} wagon${consist.wagonCount === 1 ? '' : 's'}`
        : consist.locoName;
  }
  const depotKind = DEALERSHIP_DEPOT_KINDS[transport];
  return {
    ok: true,
    selection: {
      transport,
      typeId,
      typeName: type.name,
      wagonTypeIds,
      displayName,
      cost,
      depotKind,
      depotLabel: DEALERSHIP_DEPOT_LABELS[depotKind],
      needsDepot: DEALERSHIP_NEEDS_DEPOT[transport],
    },
  };
}

export function checkBuyAtTile(
  state: GameState,
  selection: BuyVehicleSelection,
  tile: TileCoord,
  registry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY,
): BuyAtTileCheck {
  if (!isValidTile(state, tile)) {
    return { ok: false, error: 'Click a tile on the map.' };
  }
  const type = registry.byId.get(selection.typeId);
  if (!type) return { ok: false, error: `Unknown vehicle type: ${selection.typeId}.` };
  const unlockState = state.unlocks ?? ({} as GameState['unlocks']);
  if (!isVehicleAvailable(type, unlockState, gameYear(state))) {
    return { ok: false, error: `Vehicle type ${selection.typeId} is locked.` };
  }
  if (state.money < selection.cost) {
    return {
      ok: false,
      error: `Not enough money for ${selection.displayName}: need ${formatMoney(selection.cost)}, have ${formatMoney(state.money)}.`,
    };
  }
  const depot = findMatchingDepot(state, tile, selection.transport);
  if (depot) return { ok: true, depotId: depot.id, cost: selection.cost };
  const other = findAnyDepotAtTile(state, tile);
  if (other) {
    return {
      ok: false,
      error: `Buying a ${selection.transport} needs a ${selection.depotLabel}; this tile has a ${DEALERSHIP_DEPOT_LABELS[other.kind]}.`,
    };
  }
  if (selection.transport === 'truck' && hasRoadAt(state, tile.x, tile.y)) {
    if (getLiveTruckView(state)) {
      return {
        ok: false,
        error: 'You already have a truck. Click a road depot to add another vehicle.',
      };
    }
    return { ok: true, onRoad: true, cost: selection.cost };
  }
  const roadHint = selection.transport === 'truck' ? ' or a road tile' : '';
  return {
    ok: false,
    error: `Buying a ${selection.transport} needs a ${selection.depotLabel}. Click a ${selection.depotLabel} tile${roadHint}.`,
  };
}

export function buyVehicleAtTile(
  state: GameState,
  selection: BuyVehicleSelection,
  tile: TileCoord,
  context: BuyVehicleContext = {},
): BuyAtTileOutcome {
  const registry = context.registry ?? DEALERSHIP_VEHICLE_REGISTRY;
  const check = checkBuyAtTile(state, selection, tile, registry);
  if (!check.ok) return { ok: false, error: check.error };
  if (check.onRoad) {
    if (!context.buyLegacyTruck) {
      return { ok: false, error: 'Road tile purchase is not connected.' };
    }
    const result = context.buyLegacyTruck(tile.x, tile.y, selection.typeId);
    if (!result.ok) {
      return { ok: false, error: result.error ?? 'Cannot buy a vehicle here.' };
    }
    return {
      ok: true,
      cost: selection.cost,
      vehicleName: selection.typeName,
      fleetCount: state.vehicles.length,
    };
  }
  if (check.depotId === undefined) {
    return { ok: false, error: `No matching ${selection.depotLabel} at this tile.` };
  }
  const depotId = check.depotId;
  const request =
    selection.transport === 'train'
      ? {
          transport: selection.transport,
          typeId: selection.typeId,
          depotId,
          wagonTypeIds: [...selection.wagonTypeIds],
        }
      : { transport: selection.transport, typeId: selection.typeId, depotId };
  const result = buyVehicle(state, request, {
    registry,
    fleetDepots: extraFleetDepots(state),
  });
  if (!result.ok) {
    return { ok: false, error: result.error ?? 'Purchase failed.', cost: selection.cost };
  }
  return {
    ok: true,
    cost: result.cost ?? selection.cost,
    vehicleName: result.vehicle?.name ?? selection.typeName,
    vehicleId: result.vehicle?.id,
    fleetCount: state.vehicles.length,
  };
}

export class BuyVehicleController {
  private readonly panel: DealershipPanel;
  private readonly callbacks: BuyVehicleCallbacks;
  private selection: BuyVehicleSelection | null = null;
  private latestState: GameState | null = null;
  private latestRegistry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY;

  constructor(callbacks: BuyVehicleCallbacks = {}) {
    this.callbacks = { ...callbacks };
    this.panel = new DealershipPanel({
      onBuy: (request: DealershipBuyRequest): DealershipBuyOutcome => this.choose(request),
    });
  }

  mountPicker(root: HTMLElement, state: GameState, registry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY): void {
    this.latestState = state;
    this.latestRegistry = registry;
    this.panel.mount(root);
    this.refreshPicker(state, registry);
  }

  // Re-read the picker from the live game state: the unlock state and the current game year
  // drive locked and available cards and the availability filter. Keeps the active filters
  // and the registry of the last mount unless another registry is passed.
  refreshPicker(state?: GameState, registry?: VehicleRegistry): void {
    const live = state ?? this.latestState;
    if (!live) return;
    const chosen = registry ?? this.latestRegistry;
    this.latestState = live;
    this.latestRegistry = chosen;
    this.panel.update({
      unlockState: live.unlocks ?? ({} as GameState['unlocks']),
      year: gameYear(live),
      registry: chosen,
    });
  }

  // --- Dealership filters and comparison (VEH-012) ---

  setFilters(criteria: unknown): DealershipFilterCriteria {
    return this.panel.setFilters(criteria);
  }

  clearFilters(): void {
    this.panel.clearFilters();
  }

  getFilters(): DealershipFilterCriteria {
    return this.panel.getFilters();
  }

  getFilteredTypes(): VehicleType[] {
    return this.panel.getFilteredTypes();
  }

  getFilterOptions(
    dimension: 'transport' | 'vehicleClass' | 'era' | 'cargoClass' | 'availability' | 'airport' | 'draft',
  ): DealershipFilterOption[] {
    return this.panel.getFilterOptions(dimension);
  }

  compareVehicles(leftId: string, rightId: string): DealershipComparison {
    return this.panel.compareVehicles(leftId, rightId);
  }

  getComparison(): DealershipComparison | null {
    return this.panel.getComparison();
  }

  clearComparison(): void {
    this.panel.clearComparison();
  }

  getPanel(): DealershipPanel {
    return this.panel;
  }

  getSelection(): BuyVehicleSelection | null {
    return this.selection;
  }

  clearSelection(): void {
    this.selection = null;
  }

  private choose(request: DealershipBuyRequest): DealershipBuyOutcome {
    if (!this.latestState) return { ok: false, error: 'Dealership has no game data.' };
    const built = buildBuySelection(this.latestState, request, DEALERSHIP_VEHICLE_REGISTRY);
    if (!built.ok) return { ok: false, error: built.error };
    this.selection = built.selection;
    this.callbacks.onSelect?.(built.selection);
    return { ok: true };
  }

  checkAtTile(
    state: GameState,
    tile: TileCoord,
    registry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY,
  ): BuyAtTileCheck {
    if (!this.selection) return { ok: false, error: 'Choose a vehicle model in the buy panel.' };
    return checkBuyAtTile(state, this.selection, tile, registry);
  }

  buyAtTile(state: GameState, tile: TileCoord, context: BuyVehicleContext = {}): BuyAtTileOutcome {
    if (!this.selection) return { ok: false, error: 'Choose a vehicle model in the buy panel.' };
    return buyVehicleAtTile(state, this.selection, tile, context);
  }
}
