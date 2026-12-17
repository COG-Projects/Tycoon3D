import { BASE_VEHICLE_TYPES } from '../../data/vehicles/base';
import { RAIL_VEHICLE_TYPES } from '../../data/vehicles/railRoster';
import { getRailMaxWagons } from '../../data/vehicles/railTypes';
import { STAGE1_VEHICLE_TYPES } from '../../data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../data/vehicles/stage2';
import {
  CARGO_CLASSES,
  isBoatVehicleType,
  isPlaneVehicleType,
  isTrainLocoType,
  isTrainWagonType,
  isTruckVehicleType,
  type CargoClass,
  type TransportKind,
  type UnlockMilestoneStat,
  type VehicleClass,
  type VehicleEra,
  type VehicleType,
} from '../../data/vehicles/types';
import {
  getConsistCapacity,
  getConsistCapacityByCargoClass,
  getConsistEffectiveHill,
  getConsistPurchaseCost,
  getConsistRunningCostPerDay,
  getConsistSpeed,
  type TrainConsist,
} from '../../sim/fleet/consist';
import type { DepotKind, UnlockState } from '../../sim/fleet/types';
import {
  computeUnlockProgress,
  createVehicleRegistry,
  type MilestoneProgress,
  type UnlockProgress,
  type VehicleRegistry,
} from '../../sim/unlocks/registry';
import { formatMoney } from '../core/widgets';

// VEH-004 dealership cards: vehicle cards for every transport kind with stats, unlock needs and
// transport tabs. The train tab is a consist builder. View builders are pure and copy what they
// return. The panel only calls callbacks (actions) and never changes the unlock state or game
// state. Plain TypeScript and DOM APIs only, no Three.js.

export type DealershipTab = TransportKind;

export const DEALERSHIP_TABS = ['truck', 'train', 'plane', 'boat'] as const satisfies readonly TransportKind[];

export const DEALERSHIP_TAB_LABELS: Readonly<Record<TransportKind, string>> = {
  truck: 'Truck',
  train: 'Train',
  plane: 'Plane',
  boat: 'Boat',
};

// Depot kind needed to buy each transport kind (design section 3.5).
export const DEALERSHIP_DEPOT_KINDS: Readonly<Record<TransportKind, DepotKind>> = {
  truck: 'road_depot',
  train: 'rail_depot',
  plane: 'hangar',
  boat: 'boatyard',
};

export const DEALERSHIP_DEPOT_LABELS: Readonly<Record<DepotKind, string>> = {
  road_depot: 'road depot',
  rail_depot: 'rail depot',
  boatyard: 'boatyard',
  hangar: 'hangar',
};

export const DEALERSHIP_NEEDS_DEPOT: Readonly<Record<TransportKind, string>> = {
  truck: 'Needs a road depot.',
  train: 'Needs a rail depot.',
  plane: 'Needs a hangar.',
  boat: 'Needs a boatyard.',
};

const DRAFT_LABELS: readonly string[] = ['shore', 'coastal', 'deep'];

const MILESTONE_STAT_LABELS: Readonly<Record<UnlockMilestoneStat, string>> = {
  deliveries: 'deliveries',
  routes: 'routes',
  vehiclesOwned: 'vehicles owned',
  companyValue: 'company value',
  'ownedByTransport.truck': 'trucks owned',
  'ownedByTransport.train': 'trains owned',
  'ownedByTransport.plane': 'planes owned',
  'ownedByTransport.boat': 'ships owned',
  'unitsByCargoClass.general': 'general cargo units',
  'unitsByCargoClass.bulk': 'bulk cargo units',
  'unitsByCargoClass.liquid': 'liquid cargo units',
  'unitsByCargoClass.chilled': 'chilled cargo units',
  'unitsByCargoClass.heavy': 'heavy cargo units',
  'unitsByCargoClass.mail': 'mail cargo units',
};

export function isDealershipTab(value: unknown): value is TransportKind {
  return typeof value === 'string' && (DEALERSHIP_TABS as readonly string[]).includes(value);
}

function buildDefaultRegistry(): VehicleRegistry {
  const byId = new Map<string, VehicleType>();
  const lists: readonly (readonly VehicleType[])[] = [
    BASE_VEHICLE_TYPES,
    STAGE1_VEHICLE_TYPES,
    STAGE2_VEHICLE_TYPES,
    RAIL_VEHICLE_TYPES,
  ];
  for (const list of lists) {
    for (const type of list) if (!byId.has(type.id)) byId.set(type.id, type);
  }
  return createVehicleRegistry([...byId.values()]);
}

// Every vehicle type the data files hold now: trucks (base, stage 1 and stage 2) and the rail
// roster. Plane and boat rosters join this registry when their cards add the data.
export const DEALERSHIP_VEHICLE_REGISTRY: VehicleRegistry = buildDefaultRegistry();

// --- Formatting helpers ---

function classLabel(value: string): string {
  return value.length === 0 ? value : value.charAt(0).toUpperCase() + value.slice(1);
}

function formatSpeed(value: number): string {
  return `${value} tiles/s`;
}

function formatRate(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `$${rounded.toLocaleString('en-US', { maximumFractionDigits: 2 })}/day`;
}

function formatReliability(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function formatCargoClasses(classes: readonly CargoClass[]): string {
  return classes.length > 0 ? classes.join(', ') : 'none';
}

// --- Card view models ---

export interface DealershipStat {
  readonly label: string;
  readonly value: string;
}

export interface DealershipMilestoneView {
  readonly stat: UnlockMilestoneStat;
  readonly label: string;
  readonly current: number;
  readonly atLeast: number;
  readonly remaining: number;
  readonly met: boolean;
  readonly text: string;
}

export interface DealershipYearView {
  readonly required: number | null;
  readonly current: number;
  readonly met: boolean;
  readonly remaining: number;
  readonly text: string;
}

export interface DealershipContractView {
  readonly id: string | null;
  readonly name: string | null;
  readonly completed: boolean;
  readonly text: string;
}

export interface DealershipUnlockView {
  readonly locked: boolean;
  readonly via: UnlockProgress['via'];
  readonly year: DealershipYearView;
  readonly milestones: readonly DealershipMilestoneView[];
  readonly contract: DealershipContractView;
  // Exact remaining requirement lines from the VEH-002/VEH-003 unlock selectors. Empty when unlocked.
  readonly remainingNeeds: readonly string[];
}

export interface DealershipVehicleCard {
  readonly typeId: string;
  readonly name: string;
  readonly description: string;
  readonly transport: TransportKind;
  readonly vehicleClass: VehicleClass;
  readonly role: 'loco' | 'wagon' | null;
  readonly era: VehicleEra;
  readonly introYear: number;
  readonly purchaseCost: number;
  readonly runningCostPerDay: number;
  readonly reliability: number;
  // Raw stats per transport kind. A train locomotive has capacity 0 and no cargo classes.
  readonly capacity: number;
  readonly speed: number;
  readonly hill: number | null;
  readonly pullFree: number | null;
  readonly maxWagons: number | null;
  readonly range: number | null;
  readonly minAirport: string | null;
  readonly draft: number | null;
  readonly cargoClasses: readonly CargoClass[];
  readonly depotKind: DepotKind;
  readonly depotLabel: string;
  readonly buyHint: string;
  readonly summary: readonly string[];
  readonly stats: readonly DealershipStat[];
  readonly unlocked: boolean;
  readonly locked: boolean;
  readonly unlock: DealershipUnlockView;
}

export interface DealershipFirstLocked {
  readonly typeId: string;
  readonly name: string;
  readonly remainingNeeds: readonly string[];
}

export interface DealershipTabView {
  readonly transport: TransportKind;
  readonly label: string;
  readonly classes: readonly VehicleClass[];
  readonly depotKind: DepotKind;
  readonly totalCount: number;
  readonly availableCount: number;
  readonly lockedCount: number;
  readonly firstLocked: DealershipFirstLocked | null;
}

function statsFor(type: VehicleType): DealershipStat[] {
  const base: DealershipStat[] = [
    { label: 'Purchase cost', value: formatMoney(type.purchaseCost) },
    { label: 'Running cost', value: formatRate(type.runningCostPerDay) },
    { label: 'Reliability', value: formatReliability(type.reliability) },
  ];
  const cargo = (classes: readonly CargoClass[]): DealershipStat => ({
    label: 'Cargo classes',
    value: formatCargoClasses(classes),
  });

  if (isTrainLocoType(type)) {
    return [
      { label: 'Top speed', value: formatSpeed(type.maxSpeed) },
      { label: 'Hill', value: String(type.hill) },
      { label: 'Pull-free wagons', value: String(type.pullFree) },
      { label: 'Max wagons', value: String(getRailMaxWagons(type)) },
      ...base,
      { label: 'Capacity', value: '0 (wagons carry cargo)' },
      cargo([]),
    ];
  }
  if (isTrainWagonType(type)) {
    return [
      { label: 'Capacity', value: String(type.capacity) },
      { label: 'Speed limit', value: formatSpeed(type.speedLimit) },
      ...base,
      cargo(type.cargoClasses),
    ];
  }
  if (isTruckVehicleType(type)) {
    return [
      { label: 'Capacity', value: String(type.capacity) },
      { label: 'Top speed', value: formatSpeed(type.speedTilesPerSec) },
      { label: 'Hill', value: String(type.hill) },
      ...base,
      cargo(type.cargoClasses),
    ];
  }
  if (isPlaneVehicleType(type)) {
    return [
      { label: 'Capacity', value: String(type.capacity) },
      { label: 'Top speed', value: formatSpeed(type.speedTilesPerSec) },
      { label: 'Range', value: `${type.range} tiles` },
      { label: 'Min airport', value: classLabel(type.minAirport) },
      ...base,
      cargo(type.cargoClasses),
    ];
  }
  if (isBoatVehicleType(type)) {
    return [
      { label: 'Capacity', value: String(type.capacity) },
      { label: 'Top speed', value: formatSpeed(type.speedTilesPerSec) },
      { label: 'Draft', value: `${type.draft} (${DRAFT_LABELS[type.draft] ?? 'unknown'})` },
      ...base,
      cargo(type.cargoClasses),
    ];
  }
  return base;
}

function toMilestoneView(milestone: MilestoneProgress): DealershipMilestoneView {
  const label = MILESTONE_STAT_LABELS[milestone.stat] ?? milestone.stat;
  const text = milestone.met
    ? `${label}: ${milestone.current}/${milestone.atLeast} (met)`
    : `${label}: ${milestone.current}/${milestone.atLeast} (${milestone.remaining} more needed)`;
  return {
    stat: milestone.stat,
    label,
    current: milestone.current,
    atLeast: milestone.atLeast,
    remaining: milestone.remaining,
    met: milestone.met,
    text,
  };
}

function buildCard(
  type: VehicleType,
  progress: UnlockProgress,
  contractNames: Readonly<Record<string, string>> | undefined,
): DealershipVehicleCard {
  const contractId = progress.contract.id;
  let contractName: string | null = null;
  if (contractId !== null) {
    const mapped = contractNames === undefined ? undefined : contractNames[contractId];
    contractName = typeof mapped === 'string' && mapped.trim() !== '' ? mapped : contractId;
  }
  const contractText =
    contractId === null || contractName === null
      ? ''
      : progress.contract.completed
        ? `Contract ${contractName} (completed)`
        : `Contract ${contractName} (not completed)`;

  const year = progress.year;
  const yearText =
    year.required === null
      ? 'No year requirement'
      : year.met
        ? `Year ${year.required} (met: year ${year.current})`
        : `Year ${year.required} (${year.remaining} ${year.remaining === 1 ? 'year' : 'years'} to go)`;

  const unlock: DealershipUnlockView = {
    locked: !progress.unlocked,
    via: progress.via,
    year: {
      required: year.required,
      current: year.current,
      met: year.met,
      remaining: year.remaining,
      text: yearText,
    },
    milestones: progress.milestones.map(toMilestoneView),
    contract: {
      id: contractId,
      name: contractName,
      completed: progress.contract.completed,
      text: contractText,
    },
    remainingNeeds: [...progress.remainingNeeds],
  };

  const role: 'loco' | 'wagon' | null = type.transport === 'train' ? type.role : null;
  const capacity =
    type.transport === 'train' ? (type.role === 'wagon' ? type.capacity : 0) : type.capacity;
  const speed =
    type.transport === 'train'
      ? type.role === 'loco'
        ? type.maxSpeed
        : type.speedLimit
      : type.speedTilesPerSec;
  const hill =
    type.transport === 'truck'
      ? type.hill
      : type.transport === 'train' && type.role === 'loco'
        ? type.hill
        : null;
  const pullFree = type.transport === 'train' && type.role === 'loco' ? type.pullFree : null;
  const maxWagons =
    type.transport === 'train' && type.role === 'loco' ? getRailMaxWagons(type) : null;
  const range = type.transport === 'plane' ? type.range : null;
  const minAirport = type.transport === 'plane' ? type.minAirport : null;
  const draft = type.transport === 'boat' ? type.draft : null;
  const cargoClasses: CargoClass[] =
    type.transport === 'train' && type.role === 'loco' ? [] : [...type.cargoClasses];

  let summary: string[];
  if (type.transport === 'train') {
    summary =
      type.role === 'loco'
        ? ['Train', `Era ${type.era}`, classLabel(type.vehicleClass), 'Locomotive']
        : ['Train', `Era ${type.era}`, 'Wagon'];
  } else {
    summary = [DEALERSHIP_TAB_LABELS[type.transport], `Era ${type.era}`, classLabel(type.vehicleClass)];
  }

  const depotKind = DEALERSHIP_DEPOT_KINDS[type.transport];
  return {
    typeId: type.id,
    name: type.name,
    description: type.description,
    transport: type.transport,
    vehicleClass: type.vehicleClass,
    role,
    era: type.era,
    introYear: type.introYear,
    purchaseCost: type.purchaseCost,
    runningCostPerDay: type.runningCostPerDay,
    reliability: type.reliability,
    capacity,
    speed,
    hill,
    pullFree,
    maxWagons,
    range,
    minAirport,
    draft,
    cargoClasses,
    depotKind,
    depotLabel: DEALERSHIP_DEPOT_LABELS[depotKind],
    buyHint: DEALERSHIP_NEEDS_DEPOT[type.transport],
    summary,
    stats: statsFor(type),
    unlocked: progress.unlocked,
    locked: !progress.unlocked,
    unlock,
  };
}

// --- Train consist builder ---

export interface ConsistBuilderState {
  readonly locoTypeId: string | null;
  readonly wagonTypeIds: readonly string[];
}

export type ConsistBuilderResult =
  | { ok: true; builder: ConsistBuilderState }
  | { ok: false; error: string };

export interface DealershipConsistWagon {
  readonly typeId: string;
  readonly name: string;
  readonly capacity: number;
  readonly speedLimit: number;
  readonly purchaseCost: number;
  readonly cargoClasses: readonly CargoClass[];
}

export interface DealershipConsistBuyRequest {
  readonly transport: 'train';
  readonly typeId: string;
  readonly wagonTypeIds: readonly string[];
}

export interface DealershipConsistView {
  readonly locoTypeId: string;
  readonly locoName: string;
  readonly wagonTypeIds: readonly string[];
  readonly wagonCount: number;
  readonly maxWagons: number;
  readonly wagons: readonly DealershipConsistWagon[];
  readonly capacity: number;
  readonly capacityByCargoClass: Readonly<Record<CargoClass, number>>;
  readonly speed: number;
  // Effective hill with every wagon loaded and with no loaded wagons.
  readonly hill: number;
  readonly hillEmpty: number;
  readonly runningCostPerDay: number;
  readonly purchaseCost: number;
  readonly canAddWagon: boolean;
  readonly stats: readonly DealershipStat[];
  readonly buyRequest: DealershipConsistBuyRequest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readBuilder(builder: unknown): ConsistBuilderState | null {
  if (!isRecord(builder)) return null;
  const loco = builder.locoTypeId;
  if (loco !== null && typeof loco !== 'string') return null;
  const wagons = builder.wagonTypeIds;
  if (!Array.isArray(wagons) || wagons.some((id) => typeof id !== 'string')) return null;
  return { locoTypeId: loco, wagonTypeIds: [...(wagons as string[])] };
}

function cloneBuilder(builder: ConsistBuilderState): ConsistBuilderState {
  return { locoTypeId: builder.locoTypeId, wagonTypeIds: [...builder.wagonTypeIds] };
}

// Fresh builder with no locomotive and no wagons.
export function createConsistBuilder(locoTypeId: string | null = null): ConsistBuilderState {
  return { locoTypeId, wagonTypeIds: [] };
}

// Pick the locomotive for the consist. Refuses non-loco types and locomotives that cannot pull
// the wagons already chosen. Returns a new builder.
export function setConsistLoco(
  builder: unknown,
  locoTypeId: unknown,
  registry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY,
): ConsistBuilderResult {
  const base = readBuilder(builder);
  if (!base) return { ok: false, error: 'Consist builder is not valid.' };
  if (typeof locoTypeId !== 'string' || locoTypeId.trim() === '') {
    return { ok: false, error: `Unknown vehicle type: ${String(locoTypeId)}.` };
  }
  const type = registry.byId.get(locoTypeId);
  if (!type) return { ok: false, error: `Unknown vehicle type: ${locoTypeId}.` };
  if (!isTrainLocoType(type)) return { ok: false, error: `Type ${locoTypeId} is not a locomotive.` };
  const max = getRailMaxWagons(type);
  if (base.wagonTypeIds.length > max) {
    return { ok: false, error: `Locomotive ${type.id} can pull at most ${max} wagons.` };
  }
  return { ok: true, builder: { locoTypeId: type.id, wagonTypeIds: [...base.wagonTypeIds] } };
}

// Add one wagon behind the last wagon. Needs a locomotive and obeys its maxWagons.
export function addConsistWagon(
  builder: unknown,
  wagonTypeId: unknown,
  registry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY,
): ConsistBuilderResult {
  const base = readBuilder(builder);
  if (!base) return { ok: false, error: 'Consist builder is not valid.' };
  if (base.locoTypeId === null) return { ok: false, error: 'Choose a locomotive before adding wagons.' };
  const loco = registry.byId.get(base.locoTypeId);
  if (!loco || !isTrainLocoType(loco)) {
    return { ok: false, error: `Locomotive ${base.locoTypeId} is not valid.` };
  }
  if (typeof wagonTypeId !== 'string' || wagonTypeId.trim() === '') {
    return { ok: false, error: `Unknown vehicle type: ${String(wagonTypeId)}.` };
  }
  const type = registry.byId.get(wagonTypeId);
  if (!type) return { ok: false, error: `Unknown vehicle type: ${wagonTypeId}.` };
  if (!isTrainWagonType(type)) return { ok: false, error: `Type ${wagonTypeId} is not a wagon.` };
  const max = getRailMaxWagons(loco);
  if (base.wagonTypeIds.length >= max) {
    return { ok: false, error: `Locomotive ${loco.id} can pull at most ${max} wagons.` };
  }
  return { ok: true, builder: { locoTypeId: loco.id, wagonTypeIds: [...base.wagonTypeIds, type.id] } };
}

// Remove the wagon at index. Returns a new builder.
export function removeConsistWagon(builder: unknown, wagonIndex: number): ConsistBuilderResult {
  const base = readBuilder(builder);
  if (!base) return { ok: false, error: 'Consist builder is not valid.' };
  if (!Number.isInteger(wagonIndex) || wagonIndex < 0 || wagonIndex >= base.wagonTypeIds.length) {
    return { ok: false, error: `Wagon index ${String(wagonIndex)} is out of range.` };
  }
  const next = [...base.wagonTypeIds];
  next.splice(wagonIndex, 1);
  return { ok: true, builder: { locoTypeId: base.locoTypeId, wagonTypeIds: next } };
}

// Remove every wagon and keep the locomotive. Returns a new builder.
export function clearConsistWagons(builder: unknown): ConsistBuilderState {
  const base = readBuilder(builder);
  if (!base) throw new TypeError('Consist builder is not valid.');
  return { locoTypeId: base.locoTypeId, wagonTypeIds: [] };
}

// Keep only the picks that are valid and unlocked for the unlock state and year. A locked or
// invalid locomotive clears the recipe; locked, invalid or extra wagons are dropped.
export function sanitizeConsistBuilder(
  builder: unknown,
  unlockState: UnlockState,
  year: number,
  registry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY,
): ConsistBuilderState {
  const base = readBuilder(builder);
  if (!base || base.locoTypeId === null) return createConsistBuilder(null);
  const loco = registry.byId.get(base.locoTypeId);
  if (!loco || !isTrainLocoType(loco) || !computeUnlockProgress(loco, unlockState, year).unlocked) {
    return createConsistBuilder(null);
  }
  const max = getRailMaxWagons(loco);
  const wagons: string[] = [];
  for (const id of base.wagonTypeIds) {
    if (wagons.length >= max) break;
    const wagon = registry.byId.get(id);
    if (!wagon || !isTrainWagonType(wagon)) continue;
    if (!computeUnlockProgress(wagon, unlockState, year).unlocked) continue;
    wagons.push(id);
  }
  return { locoTypeId: loco.id, wagonTypeIds: wagons };
}

// Live consist stats for the builder recipe, or null when no valid locomotive is chosen.
export function buildConsistView(
  builder: unknown,
  registry: VehicleRegistry = DEALERSHIP_VEHICLE_REGISTRY,
): DealershipConsistView | null {
  const base = readBuilder(builder);
  if (!base || base.locoTypeId === null) return null;
  const loco = registry.byId.get(base.locoTypeId);
  if (!loco || !isTrainLocoType(loco)) return null;
  const maxWagons = getRailMaxWagons(loco);
  if (base.wagonTypeIds.length > maxWagons) return null;
  const wagonTypes = [];
  for (const id of base.wagonTypeIds) {
    const type = registry.byId.get(id);
    if (!type || !isTrainWagonType(type)) return null;
    wagonTypes.push(type);
  }

  const consist: TrainConsist = {
    loco: { typeId: loco.id, condition: 1 },
    wagons: wagonTypes.map((wagon) => ({ typeId: wagon.id, condition: 1, cargo: null })),
  };
  const capacity = getConsistCapacity(consist, registry);
  const byClass = getConsistCapacityByCargoClass(consist, registry);
  const capacityByCargoClass = {} as Record<CargoClass, number>;
  for (const cls of CARGO_CLASSES) capacityByCargoClass[cls] = byClass[cls];
  const speed = getConsistSpeed(consist, registry);
  const hill = getConsistEffectiveHill(consist, registry, wagonTypes.length);
  const hillEmpty = getConsistEffectiveHill(consist, registry, 0);
  const runningCostPerDay = getConsistRunningCostPerDay(consist, registry);
  const purchaseCost = getConsistPurchaseCost(consist, registry);
  const wagons: DealershipConsistWagon[] = wagonTypes.map((wagon) => ({
    typeId: wagon.id,
    name: wagon.name,
    capacity: wagon.capacity,
    speedLimit: wagon.speedLimit,
    purchaseCost: wagon.purchaseCost,
    cargoClasses: [...wagon.cargoClasses],
  }));
  const stats: DealershipStat[] = [
    { label: 'Capacity', value: String(capacity) },
    { label: 'Top speed', value: formatSpeed(speed) },
    { label: 'Hill (loaded)', value: String(hill) },
    { label: 'Hill (empty)', value: String(hillEmpty) },
    { label: 'Running cost', value: formatRate(runningCostPerDay) },
    { label: 'Purchase price', value: formatMoney(purchaseCost) },
  ];

  return {
    locoTypeId: loco.id,
    locoName: loco.name,
    wagonTypeIds: [...base.wagonTypeIds],
    wagonCount: wagonTypes.length,
    maxWagons,
    wagons,
    capacity,
    capacityByCargoClass,
    speed,
    hill,
    hillEmpty,
    runningCostPerDay,
    purchaseCost,
    canAddWagon: wagonTypes.length < maxWagons,
    stats,
    buyRequest: { transport: 'train', typeId: loco.id, wagonTypeIds: [...base.wagonTypeIds] },
  };
}

// --- Dealership view ---

export interface DealershipViewInput {
  unlockState: UnlockState;
  year: number;
  registry?: VehicleRegistry;
  transport?: TransportKind;
  contractNames?: Readonly<Record<string, string>>;
  consist?: ConsistBuilderState;
}

export interface DealershipView {
  readonly year: number;
  readonly transport: TransportKind;
  readonly tabs: readonly DealershipTabView[];
  // Cards of the active tab: available first, then locked, each in registry order.
  readonly cards: readonly DealershipVehicleCard[];
  readonly available: readonly DealershipVehicleCard[];
  readonly locked: readonly DealershipVehicleCard[];
  readonly firstLocked: DealershipFirstLocked | null;
  readonly consistBuilder: ConsistBuilderState;
  readonly consist: DealershipConsistView | null;
}

// Build the dealership view for one transport tab. Pure: the input state and registry are
// copied, never changed.
export function buildDealershipView(input: DealershipViewInput): DealershipView {
  if (
    !isRecord(input) ||
    !isRecord(input.unlockState) ||
    typeof input.year !== 'number' ||
    !Number.isFinite(input.year)
  ) {
    throw new TypeError('Dealership view needs an unlock state and a finite year.');
  }
  const transport = input.transport ?? 'truck';
  if (!isDealershipTab(transport)) {
    throw new TypeError(`Unknown dealership tab: ${String(transport)}.`);
  }
  const registry = input.registry ?? DEALERSHIP_VEHICLE_REGISTRY;

  const progressById = new Map<string, UnlockProgress>();
  for (const type of registry.types) {
    progressById.set(type.id, computeUnlockProgress(type, input.unlockState, input.year));
  }

  const tabs: DealershipTabView[] = DEALERSHIP_TABS.map((tabTransport) => {
    const tabTypes = registry.types.filter((type) => type.transport === tabTransport);
    const classes: VehicleClass[] = [];
    for (const type of tabTypes) {
      if (!classes.includes(type.vehicleClass)) classes.push(type.vehicleClass);
    }
    let availableCount = 0;
    let lockedCount = 0;
    let firstLocked: DealershipFirstLocked | null = null;
    for (const type of tabTypes) {
      const progress = progressById.get(type.id) as UnlockProgress;
      if (progress.unlocked) {
        availableCount++;
      } else {
        lockedCount++;
        if (firstLocked === null) {
          firstLocked = {
            typeId: type.id,
            name: type.name,
            remainingNeeds: [...progress.remainingNeeds],
          };
        }
      }
    }
    return {
      transport: tabTransport,
      label: DEALERSHIP_TAB_LABELS[tabTransport],
      classes,
      depotKind: DEALERSHIP_DEPOT_KINDS[tabTransport],
      totalCount: tabTypes.length,
      availableCount,
      lockedCount,
      firstLocked,
    };
  });

  const activeTypes = registry.types.filter((type) => type.transport === transport);
  const allCards = activeTypes.map((type) =>
    buildCard(type, progressById.get(type.id) as UnlockProgress, input.contractNames),
  );
  const available = allCards.filter((card) => card.unlocked);
  const locked = allCards.filter((card) => card.locked);
  const cards = [...available, ...locked];
  const firstLocked: DealershipFirstLocked | null =
    locked.length > 0
      ? {
          typeId: locked[0].typeId,
          name: locked[0].name,
          remainingNeeds: [...locked[0].unlock.remainingNeeds],
        }
      : null;

  if (input.consist !== undefined && readBuilder(input.consist) === null) {
    throw new TypeError('Consist builder is not valid.');
  }
  // Locked picks (for example from a new game) are dropped, so a locked vehicle can never be bought.
  const builder =
    input.consist === undefined
      ? createConsistBuilder(null)
      : sanitizeConsistBuilder(input.consist, input.unlockState, input.year, registry);
  const consist = transport === 'train' ? buildConsistView(builder, registry) : null;

  return {
    year: input.year,
    transport,
    tabs,
    cards,
    available,
    locked,
    firstLocked,
    consistBuilder: cloneBuilder(builder),
    consist,
  };
}

// --- Panel ---

export interface DealershipBuyRequest {
  readonly transport: TransportKind;
  readonly typeId: string;
  // Train wagons in order behind the locomotive. Set for train purchases only.
  readonly wagonTypeIds?: readonly string[];
}

export interface DealershipBuyOutcome {
  readonly ok: boolean;
  readonly error?: string;
}

export interface DealershipCallbacks {
  // Buy action for the vehicle (or train consist) the player chose. The panel never buys by itself.
  onBuy?: (request: DealershipBuyRequest) => DealershipBuyOutcome | void;
  onTabChange?: (transport: TransportKind) => void;
  onConsistChange?: (builder: ConsistBuilderState) => void;
}

export interface DealershipPanelInput {
  unlockState: UnlockState;
  year: number;
  registry?: VehicleRegistry;
  contractNames?: Readonly<Record<string, string>>;
}

export interface DealershipMessage {
  readonly kind: 'error' | 'info';
  readonly text: string;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// Dealership cards panel: transport tabs, available and locked cards with stats and unlock
// needs, and a consist builder on the train tab. It reads a view built from the unlock state
// and calls the buy/tab/consist callbacks. It never changes the game state or unlock state.
export class DealershipCardsPanel {
  readonly id = 'dealershipCards';

  private readonly callbacks: DealershipCallbacks;
  private root: HTMLElement | null = null;
  private input: DealershipPanelInput | null = null;
  private view: DealershipView | null = null;
  private tab: TransportKind = 'truck';
  private consist: ConsistBuilderState = createConsistBuilder(null);
  private message: DealershipMessage | null = null;

  constructor(callbacks: DealershipCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Dealership panel needs a root element.');
    }
    // Mounting again keeps one click listener: the same root just re-renders, a new root
    // takes over after the old root is cleared and detached.
    if (this.root === root) {
      this.render();
      return;
    }
    if (this.root) {
      if (typeof this.root.removeEventListener === 'function') {
        this.root.removeEventListener('click', this.onClick);
      }
      this.root.replaceChildren();
    }
    this.root = root;
    root.addEventListener('click', this.onClick);
    this.render();
  }

  unmount(): void {
    if (this.root) {
      if (typeof this.root.removeEventListener === 'function') {
        this.root.removeEventListener('click', this.onClick);
      }
      this.root.replaceChildren();
    }
    this.root = null;
  }

  // New unlock state or year from the game. The panel copies nothing from it and never changes it.
  update(input: DealershipPanelInput): void {
    if (
      !isRecord(input) ||
      !isRecord(input.unlockState) ||
      typeof input.year !== 'number' ||
      !Number.isFinite(input.year)
    ) {
      throw new TypeError('Dealership panel needs an unlock state and a finite year.');
    }
    this.input = input;
    // Drop picks that are no longer unlocked, for example after a new game starts.
    this.consist = sanitizeConsistBuilder(this.consist, input.unlockState, input.year, this.registry());
    this.message = null;
    this.render();
  }

  getTab(): TransportKind {
    return this.tab;
  }

  getConsist(): ConsistBuilderState {
    return cloneBuilder(this.consist);
  }

  getView(): DealershipView | null {
    return this.view;
  }

  getMessage(): DealershipMessage | null {
    return this.message ? { ...this.message } : null;
  }

  setTab(transport: TransportKind): void {
    if (!isDealershipTab(transport)) {
      this.fail(`Unknown dealership tab: ${String(transport)}.`);
      return;
    }
    if (this.tab === transport) return;
    this.tab = transport;
    this.message = null;
    this.callbacks.onTabChange?.(transport);
    this.render();
  }

  selectLoco(typeId: string): void {
    if (!this.availableForConsist(typeId)) return;
    const result = setConsistLoco(this.consist, typeId, this.registry());
    if (!result.ok) {
      this.fail(result.error);
      return;
    }
    this.consist = result.builder;
    this.message = null;
    this.callbacks.onConsistChange?.(this.getConsist());
    this.render();
  }

  addWagon(typeId: string): void {
    if (!this.availableForConsist(typeId)) return;
    const result = addConsistWagon(this.consist, typeId, this.registry());
    if (!result.ok) {
      this.fail(result.error);
      return;
    }
    this.consist = result.builder;
    this.message = null;
    this.callbacks.onConsistChange?.(this.getConsist());
    this.render();
  }

  // Consist picks need game data, a known type and an unlocked type. Locked cards stay locked.
  private availableForConsist(typeId: string): boolean {
    if (!this.input) {
      this.fail('Dealership has no game data.');
      return false;
    }
    const type = this.registry().byId.get(typeId);
    if (!type) {
      this.fail(`Unknown vehicle type: ${String(typeId)}.`);
      return false;
    }
    const progress = computeUnlockProgress(type, this.input.unlockState, this.input.year);
    if (!progress.unlocked) {
      this.fail(`Vehicle type ${type.id} is locked.`);
      return false;
    }
    return true;
  }

  removeWagon(index: number): void {
    const result = removeConsistWagon(this.consist, index);
    if (!result.ok) {
      this.fail(result.error);
      return;
    }
    this.consist = result.builder;
    this.message = null;
    this.callbacks.onConsistChange?.(this.getConsist());
    this.render();
  }

  clearWagons(): void {
    this.consist = clearConsistWagons(this.consist);
    this.message = null;
    this.callbacks.onConsistChange?.(this.getConsist());
    this.render();
  }

  // Buy the chosen vehicle on non-train tabs, or the built consist on the train tab.
  buy(typeId?: string): void {
    if (!this.input) {
      this.fail('Dealership has no game data.');
      return;
    }
    if (this.tab === 'train') {
      const recipe = sanitizeConsistBuilder(
        this.consist,
        this.input.unlockState,
        this.input.year,
        this.registry(),
      );
      const consist = buildConsistView(recipe, this.registry());
      if (!consist) {
        this.fail('Choose a locomotive before buying a train.');
        return;
      }
      this.dispatchBuy({
        transport: 'train',
        typeId: consist.locoTypeId,
        wagonTypeIds: [...consist.buyRequest.wagonTypeIds],
      });
      return;
    }
    const id = typeId ?? '';
    const type = id.trim() === '' ? undefined : this.registry().byId.get(id);
    if (!type) {
      this.fail(`Unknown vehicle type: ${String(typeId ?? '')}.`);
      return;
    }
    if (type.transport !== this.tab) {
      this.fail(`Vehicle type ${type.id} is not on the ${DEALERSHIP_TAB_LABELS[this.tab]} tab.`);
      return;
    }
    const progress = computeUnlockProgress(type, this.input.unlockState, this.input.year);
    if (!progress.unlocked) {
      this.fail(`Vehicle type ${type.id} is locked.`);
      return;
    }
    this.dispatchBuy({ transport: type.transport, typeId: type.id });
  }

  private readonly onClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const button =
      target && typeof target.closest === 'function'
        ? target.closest<HTMLButtonElement>('button[data-action]')
        : null;
    if (!button || button.disabled) return;
    const action = button.dataset.action;
    const typeId = button.dataset.typeId;
    if (action === 'tab') {
      const transport = button.dataset.transport;
      if (isDealershipTab(transport)) this.setTab(transport);
      return;
    }
    if (action === 'select-loco') {
      if (typeId !== undefined) this.selectLoco(typeId);
      return;
    }
    if (action === 'add-wagon') {
      if (typeId !== undefined) this.addWagon(typeId);
      return;
    }
    if (action === 'remove-wagon') {
      this.removeWagon(Number(button.dataset.index));
      return;
    }
    if (action === 'clear-wagons') {
      this.clearWagons();
      return;
    }
    if (action === 'buy') {
      if (this.tab === 'train') this.buy();
      else if (typeId !== undefined) this.buy(typeId);
    }
  };

  private registry(): VehicleRegistry {
    return this.input?.registry ?? DEALERSHIP_VEHICLE_REGISTRY;
  }

  private fail(text: string): void {
    this.message = { kind: 'error', text };
    this.render();
  }

  private dispatchBuy(request: DealershipBuyRequest): void {
    const callback = this.callbacks.onBuy;
    if (!callback) {
      this.fail('No buy action is connected.');
      return;
    }
    let outcome: DealershipBuyOutcome | void;
    try {
      outcome = callback(request);
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error));
      return;
    }
    if (outcome && outcome.ok === false) {
      this.fail(outcome.error && outcome.error.trim() !== '' ? outcome.error : 'Purchase failed.');
      return;
    }
    this.message = null;
    this.render();
  }

  private render(): void {
    const root = this.root;
    if (!root) return;
    root.replaceChildren();
    if (!this.input) {
      this.view = null;
      return;
    }
    const view = buildDealershipView({
      unlockState: this.input.unlockState,
      year: this.input.year,
      registry: this.input.registry,
      contractNames: this.input.contractNames,
      transport: this.tab,
      consist: this.consist,
    });
    this.view = view;

    const panel = el('div', 'dealership-panel');
    panel.append(this.renderTabs(view));
    panel.append(this.renderTabSummary(view));
    if (this.message) {
      const message = el('p', `dealership-message ${this.message.kind}`);
      message.textContent = this.message.text;
      panel.append(message);
    }
    panel.append(this.renderCards(view));
    if (view.transport === 'train') panel.append(this.renderConsist(view));
    root.append(panel);
  }

  private renderTabs(view: DealershipView): HTMLElement {
    const nav = el('div', 'dealership-tabs');
    for (const tab of view.tabs) {
      const button = el(
        'button',
        `dealership-tab${tab.transport === view.transport ? ' active' : ''}`,
      );
      button.type = 'button';
      button.dataset.action = 'tab';
      button.dataset.transport = tab.transport;
      button.textContent = `${tab.label} (${tab.availableCount}/${tab.totalCount})`;
      button.title = tab.firstLocked
        ? `First locked: ${tab.firstLocked.name} — ${tab.firstLocked.remainingNeeds.join('; ')}`
        : 'All types available';
      nav.append(button);
    }
    return nav;
  }

  // Visible mode line: transport, its classes and the first locked card with exact needs.
  private renderTabSummary(view: DealershipView): HTMLElement {
    const summary = el('p', 'dealership-tab-summary');
    const tab = view.tabs.find((entry) => entry.transport === view.transport);
    if (!tab) {
      summary.textContent = '';
      return summary;
    }
    const parts: string[] = [DEALERSHIP_TAB_LABELS[tab.transport]];
    parts.push(tab.classes.length > 0 ? `Classes: ${tab.classes.map(classLabel).join(', ')}` : 'Classes: none');
    if (tab.firstLocked) {
      const needs = tab.firstLocked.remainingNeeds.join('; ');
      parts.push(needs === '' ? `Next unlock: ${tab.firstLocked.name}` : `Next unlock: ${tab.firstLocked.name} — ${needs}`);
    } else if (tab.totalCount > 0) {
      parts.push('All types available');
    } else {
      parts.push('No types yet');
    }
    summary.textContent = parts.join(' · ');
    return summary;
  }

  private renderCards(view: DealershipView): HTMLElement {
    const list = el('div', 'dealership-cards');
    if (view.cards.length === 0) {
      const empty = el('p', 'dealership-empty');
      empty.textContent = `No ${DEALERSHIP_TAB_LABELS[view.transport].toLowerCase()} types yet.`;
      list.append(empty);
      return list;
    }
    for (const card of view.cards) list.append(this.renderCard(card));
    return list;
  }

  private renderCard(card: DealershipVehicleCard): HTMLElement {
    const section = el('section', `dealership-card ${card.unlocked ? 'available' : 'locked'}`);
    section.dataset.typeId = card.typeId;

    const head = el('div', 'dealership-card-head');
    const name = el('h3', 'dealership-card-name');
    name.textContent = card.name;
    const summary = el('p', 'dealership-card-summary');
    summary.textContent = card.summary.join(' · ');
    head.append(name, summary);

    const description = el('p', 'dealership-card-desc');
    description.textContent = card.description;

    const stats = el('ul', 'dealership-stats');
    for (const stat of card.stats) {
      const item = el('li', 'dealership-stat');
      item.dataset.label = stat.label;
      item.textContent = `${stat.label}: ${stat.value}`;
      stats.append(item);
    }
    section.append(head, description, stats);

    if (card.locked) section.append(this.renderUnlock(card));

    const actions = el('div', 'dealership-actions');
    if (card.unlocked && card.transport === 'train' && card.role !== null) {
      if (card.role === 'loco') {
        const selected = this.consist.locoTypeId === card.typeId;
        const button = el(
          'button',
          `dealership-action dealership-select-loco${selected ? ' active' : ''}`,
        );
        button.type = 'button';
        button.dataset.action = 'select-loco';
        button.dataset.typeId = card.typeId;
        button.textContent = selected ? 'Selected locomotive' : 'Use as locomotive';
        actions.append(button);
      } else {
        const button = el('button', 'dealership-action dealership-add-wagon');
        button.type = 'button';
        button.dataset.action = 'add-wagon';
        button.dataset.typeId = card.typeId;
        button.textContent = 'Add wagon to consist';
        actions.append(button);
      }
    } else {
      const button = el(
        'button',
        `dealership-action dealership-buy${card.locked ? ' locked' : ''}`,
      );
      button.type = 'button';
      button.dataset.action = 'buy';
      button.dataset.typeId = card.typeId;
      button.textContent = card.locked ? 'Locked' : 'Buy';
      button.disabled = card.locked;
      button.title = card.locked
        ? card.unlock.remainingNeeds.join('; ')
        : card.buyHint;
      actions.append(button);
    }
    const hint = el('p', 'dealership-depot-hint');
    hint.textContent = card.buyHint;
    actions.append(hint);
    section.append(actions);
    return section;
  }

  private renderUnlock(card: DealershipVehicleCard): HTMLElement {
    const block = el('div', 'dealership-unlock');
    const title = el('p', 'dealership-unlock-title');
    title.textContent = 'Locked';
    block.append(title);

    const year = el('p', 'dealership-unlock-year');
    year.textContent = card.unlock.year.text;
    year.dataset.met = String(card.unlock.year.met);
    block.append(year);

    if (card.unlock.contract.id !== null && card.unlock.contract.name !== null) {
      const contract = el('p', 'dealership-unlock-contract');
      contract.textContent = card.unlock.contract.text;
      contract.dataset.contractId = card.unlock.contract.id;
      contract.dataset.contractName = card.unlock.contract.name;
      contract.dataset.completed = String(card.unlock.contract.completed);
      block.append(contract);
    }

    if (card.unlock.milestones.length > 0) {
      const milestones = el('ul', 'dealership-milestones');
      for (const milestone of card.unlock.milestones) {
        const item = el('li', `dealership-milestone${milestone.met ? ' met' : ''}`);
        item.dataset.stat = milestone.stat;
        item.dataset.current = String(milestone.current);
        item.dataset.atLeast = String(milestone.atLeast);
        item.textContent = milestone.text;
        milestones.append(item);
      }
      block.append(milestones);
    }

    const needs = el('ul', 'dealership-needs');
    for (const need of card.unlock.remainingNeeds) {
      const item = el('li', 'dealership-need');
      item.textContent = need;
      needs.append(item);
    }
    block.append(needs);
    return block;
  }

  private renderConsist(view: DealershipView): HTMLElement {
    const section = el('section', 'dealership-consist');
    const title = el('h3', 'dealership-consist-title');
    title.textContent = 'Consist builder';
    section.append(title);
    const builder = view.consist;
    if (!builder) {
      const hint = el('p', 'dealership-consist-hint');
      hint.textContent = 'Choose an available locomotive to build a train.';
      section.append(hint);
      return section;
    }

    const summary = el('p', 'dealership-consist-summary');
    summary.textContent = `${builder.locoName} + ${builder.wagonCount} of ${builder.maxWagons} wagons`;
    section.append(summary);

    const wagons = el('ul', 'dealership-consist-wagons');
    if (builder.wagons.length === 0) {
      const empty = el('li', 'dealership-consist-empty');
      empty.textContent = 'No wagons yet.';
      wagons.append(empty);
    }
    builder.wagons.forEach((wagon, index) => {
      const item = el('li', 'dealership-consist-wagon');
      item.dataset.typeId = wagon.typeId;
      item.dataset.index = String(index);
      const text = el('span', 'dealership-consist-wagon-name');
      text.textContent = `${wagon.name} (${wagon.capacity}, ${wagon.cargoClasses.join(', ')})`;
      const remove = el('button', 'dealership-remove-wagon');
      remove.type = 'button';
      remove.dataset.action = 'remove-wagon';
      remove.dataset.index = String(index);
      remove.textContent = 'Remove';
      item.append(text, remove);
      wagons.append(item);
    });
    section.append(wagons);

    const stats = el('ul', 'dealership-consist-stats');
    for (const stat of builder.stats) {
      const item = el('li', 'dealership-consist-stat');
      item.dataset.label = stat.label;
      item.textContent = `${stat.label}: ${stat.value}`;
      stats.append(item);
    }
    section.append(stats);

    const actions = el('div', 'dealership-actions');
    const clear = el('button', 'dealership-clear-wagons');
    clear.type = 'button';
    clear.dataset.action = 'clear-wagons';
    clear.textContent = 'Clear wagons';
    clear.disabled = builder.wagons.length === 0;
    actions.append(clear);
    const buy = el('button', 'dealership-buy-consist');
    buy.type = 'button';
    buy.dataset.action = 'buy';
    buy.textContent = `Buy train (${formatMoney(builder.purchaseCost)})`;
    actions.append(buy);
    const hint = el('p', 'dealership-depot-hint');
    hint.textContent = DEALERSHIP_NEEDS_DEPOT.train;
    actions.append(hint);
    section.append(actions);
    return section;
  }
}
