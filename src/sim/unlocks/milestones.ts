import { AIRCRAFT_VEHICLE_TYPES } from '../../data/vehicles/aircraft';
import { RAIL_VEHICLE_TYPES } from '../../data/vehicles/railRoster';
import { SHIP_VEHICLE_TYPES } from '../../data/vehicles/ships';
import { ALL_TRUCK_TYPES } from '../../data/vehicles/stage3';
import { CARGO_CLASSES } from '../../data/vehicles/types';
import type {
  CargoClass,
  UnlockMilestoneStat,
  VehicleClass,
  VehicleEra,
  VehicleType,
} from '../../data/vehicles/types';
import { quoteVehicleResale } from '../economy/resale';
import { getVehicleCapacity } from '../fleet/stats';
import { TRANSPORT_KINDS } from '../fleet/types';
import type { TransportKind, UnlockState, VehicleState } from '../fleet/types';
import { createVehicleRegistry, type MilestoneProgress, type UnlockProgress, type VehicleRegistry } from './registry';
import { evaluateUnlock } from './rules';

// VEH-009 milestone unlock integration. Plain TypeScript, no Three.js.
// Company counters (deliveries, routes, vehicles, company value, owned-by-transport counts and
// cargo class units) feed the UnlockState milestones from VEH-002/VEH-003. Crossing a milestone
// emits one unlock event per vehicle type; the emitter never emits the same type twice.
// FLT-015: milestone counters include ownedByTransport[truck|train|plane|boat] and
// unitsByCargoClass[general|bulk|liquid|chilled|heavy|mail].

// --- Registry with every current vehicle type ---

function buildMilestoneRegistry(): VehicleRegistry {
  const byId = new Map<string, VehicleType>();
  const lists: readonly (readonly VehicleType[])[] = [
    ALL_TRUCK_TYPES,
    RAIL_VEHICLE_TYPES,
    AIRCRAFT_VEHICLE_TYPES,
    SHIP_VEHICLE_TYPES,
  ];
  for (const list of lists) {
    for (const type of list) if (!byId.has(type.id)) byId.set(type.id, type);
  }
  return createVehicleRegistry([...byId.values()]);
}

// Every vehicle type the data rosters hold: all trucks, the rail roster, aircraft and ships.
// One registry with unique type IDs feeds milestone progress, unlock detection and live\n// delivery unlock hooks.
export const MILESTONE_VEHICLE_REGISTRY: VehicleRegistry = buildMilestoneRegistry();

// --- Company milestone counters ---

export interface CompanyMilestoneCounters {
  deliveries: number;
  routes: number;
  vehiclesOwned: number;
  // Whole dollars: cash plus resale value of the owned fleet, or the larger company stat.
  companyValue: number;
  ownedByTransport: Record<TransportKind, number>;
  // Capacity units of the owned fleet that can carry each cargo class.
  unitsByCargoClass: Record<CargoClass, number>;
  contractsCompleted: number;
}

export interface MilestoneLedgerLine {
  readonly category: string;
  readonly amount: number;
}

// The part of a game state the counters read. GameState fits directly.
export interface MilestoneCompanySource {
  money: number;
  ledger?: readonly MilestoneLedgerLine[];
  routes?: readonly unknown[];
  vehicles: readonly VehicleState[];
  company?: { stats?: Readonly<Record<string, number>> };
  unlocks?: { completedContracts?: readonly string[] };
}

export const MILESTONE_COUNTER_LABELS: Readonly<Record<UnlockMilestoneStat, string>> = {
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

export function milestoneStatLabel(stat: string): string {
  const label = (MILESTONE_COUNTER_LABELS as Readonly<Record<string, string>>)[stat];
  return label ?? stat;
}

export function emptyMilestoneCounters(): CompanyMilestoneCounters {
  const ownedByTransport = {} as Record<TransportKind, number>;
  for (const kind of TRANSPORT_KINDS) ownedByTransport[kind] = 0;
  const unitsByCargoClass = {} as Record<CargoClass, number>;
  for (const cls of CARGO_CLASSES) unitsByCargoClass[cls] = 0;
  return {
    deliveries: 0,
    routes: 0,
    vehiclesOwned: 0,
    companyValue: 0,
    ownedByTransport,
    unitsByCargoClass,
    contractsCompleted: 0,
  };
}

function finiteNonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function statValue(stats: Readonly<Record<string, number>> | undefined, key: string): number {
  if (!stats) return 0;
  return finiteNonNegative(stats[key]);
}

function isActiveVehicle(vehicle: VehicleState): boolean {
  return vehicle.status !== 'sold';
}

export function countOwnedTransport(vehicles: readonly VehicleState[]): Record<TransportKind, number> {
  if (!Array.isArray(vehicles)) throw new TypeError('countOwnedTransport needs a vehicle list.');
  const counts = {} as Record<TransportKind, number>;
  for (const kind of TRANSPORT_KINDS) counts[kind] = 0;
  for (const vehicle of vehicles) {
    if (!vehicle || !isActiveVehicle(vehicle)) continue;
    const kind = vehicle.transport as TransportKind;
    if ((TRANSPORT_KINDS as readonly string[]).includes(kind)) counts[kind] += 1;
  }
  return counts;
}

// Cargo units by class: each owned unit contributes its cargo capacity to every cargo class it
// can carry. Locomotives carry 0. Sold vehicles count 0. Unknown unit types count 0.
export function countUnitsByCargoClass(
  vehicles: readonly VehicleState[],
  registry: VehicleRegistry = MILESTONE_VEHICLE_REGISTRY,
): Record<CargoClass, number> {
  if (!Array.isArray(vehicles)) throw new TypeError('countUnitsByCargoClass needs a vehicle list.');
  const counts = {} as Record<CargoClass, number>;
  for (const cls of CARGO_CLASSES) counts[cls] = 0;
  for (const vehicle of vehicles) {
    if (!vehicle || !isActiveVehicle(vehicle) || !Array.isArray(vehicle.units)) continue;
    for (const unit of vehicle.units) {
      const type = registry.byId.get(unit.typeId);
      if (!type) continue;
      const capacity = getVehicleCapacity(type);
      if (!Number.isFinite(capacity) || capacity <= 0) continue;
      const classes = (type as { readonly cargoClasses?: readonly CargoClass[] }).cargoClasses;
      if (!Array.isArray(classes)) continue;
      for (const cls of classes as readonly CargoClass[]) {
        if ((CARGO_CLASSES as readonly string[]).includes(cls)) counts[cls] += capacity;
      }
    }
  }
  for (const cls of CARGO_CLASSES) counts[cls] = Math.round(counts[cls]);
  return counts;
}

// Whole-dollar resale value of the owned fleet. Vehicles with an unknown unit type count 0.
export function fleetResaleValue(
  vehicles: readonly VehicleState[],
  registry: VehicleRegistry = MILESTONE_VEHICLE_REGISTRY,
): number {
  if (!Array.isArray(vehicles)) throw new TypeError('fleetResaleValue needs a vehicle list.');
  let total = 0;
  for (const vehicle of vehicles) {
    if (!vehicle || !isActiveVehicle(vehicle)) continue;
    const quote = quoteVehicleResale(vehicle, registry);
    if (quote.ok && Number.isFinite(quote.resale) && quote.resale > 0) total += quote.resale;
  }
  return Math.round(total);
}

// Derive company milestone counters from the game state. Explicit company.stats values act as a
// floor (the larger number wins), so tracked and derived progress never reduce a counter.
export function collectCompanyMilestoneStats(
  source: MilestoneCompanySource,
  registry: VehicleRegistry = MILESTONE_VEHICLE_REGISTRY,
): CompanyMilestoneCounters {
  if (!isRecord(source)) throw new TypeError('collectCompanyMilestoneStats needs a company source.');
  if (!Array.isArray(source.vehicles)) throw new TypeError('Company source needs a vehicles list.');
  if (source.ledger !== undefined && !Array.isArray(source.ledger)) {
    throw new TypeError('Company source ledger must be a list.');
  }
  if (source.routes !== undefined && !Array.isArray(source.routes)) {
    throw new TypeError('Company source routes must be a list.');
  }
  const stats =
    isRecord(source.company) && isRecord(source.company.stats)
      ? (source.company.stats as Readonly<Record<string, number>>)
      : undefined;

  let deliveryLines = 0;
  if (Array.isArray(source.ledger)) {
    for (const entry of source.ledger) {
      if (!isRecord(entry)) continue;
      if (entry.category === 'delivery' && typeof entry.amount === 'number' && entry.amount > 0) {
        deliveryLines += 1;
      }
    }
  }

  const owned = countOwnedTransport(source.vehicles);
  const derivedBacked = source.vehicles.filter((vehicle) => vehicle && isActiveVehicle(vehicle)).length;
  const derivedUnits = countUnitsByCargoClass(source.vehicles, registry);
  const money = finiteNonNegative(source.money);
  const derivedValue = Math.max(0, Math.round(money + fleetResaleValue(source.vehicles, registry)));

  const counters = emptyMilestoneCounters();
  counters.deliveries = Math.max(deliveryLines, Math.floor(statValue(stats, 'deliveries')));
  counters.routes = Math.max(Array.isArray(source.routes) ? source.routes.length : 0, Math.floor(statValue(stats, 'routes')));
  counters.vehiclesOwned = Math.max(derivedBacked, Math.floor(statValue(stats, 'vehiclesOwned')));
  counters.companyValue = Math.max(derivedValue, Math.round(statValue(stats, 'companyValue')));
  for (const kind of TRANSPORT_KINDS) {
    counters.ownedByTransport[kind] = Math.max(
      owned[kind],
      Math.floor(statValue(stats, `ownedByTransport.${kind}`)),
    );
  }
  for (const cls of CARGO_CLASSES) {
    counters.unitsByCargoClass[cls] = Math.max(
      derivedUnits[cls],
      Math.round(statValue(stats, `unitsByCargoClass.${cls}`)),
    );
  }
  const completed = isRecord(source.unlocks) && Array.isArray(source.unlocks.completedContracts)
    ? source.unlocks.completedContracts.length
    : 0;
  counters.contractsCompleted = Math.max(completed, Math.floor(statValue(stats, 'contractsCompleted')));
  return counters;
}

// Flatten counters into the string keyed UnlockState.milestones record.
export function flattenMilestoneCounters(counters: CompanyMilestoneCounters): Record<string, number> {
  if (!isRecord(counters)) throw new TypeError('flattenMilestoneCounters needs counters.');
  const flattened: Record<string, number> = {
    deliveries: finiteNonNegative(counters.deliveries),
    routes: finiteNonNegative(counters.routes),
    vehiclesOwned: finiteNonNegative(counters.vehiclesOwned),
    companyValue: finiteNonNegative(counters.companyValue),
    contractsCompleted: finiteNonNegative(counters.contractsCompleted),
  };
  for (const kind of TRANSPORT_KINDS) {
    flattened[`ownedByTransport.${kind}`] =
      counters.ownedByTransport && kind in counters.ownedByTransport
        ? finiteNonNegative(counters.ownedByTransport[kind])
        : 0;
  }
  for (const cls of CARGO_CLASSES) {
    flattened[`unitsByCargoClass.${cls}`] =
      counters.unitsByCargoClass && cls in counters.unitsByCargoClass
        ? finiteNonNegative(counters.unitsByCargoClass[cls])
        : 0;
  }
  return flattened;
}

// --- Milestone progress and unlock detection ---

export interface MilestoneTypeProgress {
  readonly type: VehicleType;
  readonly progress: UnlockProgress;
}

export function buildMilestoneProgress(
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = MILESTONE_VEHICLE_REGISTRY,
): MilestoneTypeProgress[] {
  if (!isRecord(state) || !isRecord(state.milestones)) {
    throw new TypeError('Milestone progress needs an unlock state.');
  }
  if (typeof year !== 'number' || !Number.isFinite(year)) {
    throw new TypeError('Milestone progress needs a finite year.');
  }
  return registry.types.map((type) => ({ type, progress: evaluateUnlock(type, state, year) }));
}

// Vehicle types that were locked in previous and unlocked in next for the same year. Starter
// types are unlocked in both and never appear.
export function newlyUnlockedTypes(
  previous: UnlockState,
  next: UnlockState,
  year: number,
  registry: VehicleRegistry = MILESTONE_VEHICLE_REGISTRY,
): MilestoneTypeProgress[] {
  if (!isRecord(previous) || !isRecord(next) || !isRecord(previous.milestones) || !isRecord(next.milestones)) {
    throw new TypeError('newlyUnlockedTypes needs two unlock states.');
  }
  if (typeof year !== 'number' || !Number.isFinite(year)) {
    throw new TypeError('newlyUnlockedTypes needs a finite year.');
  }
  const unlocked: MilestoneTypeProgress[] = [];
  for (const type of registry.types) {
    const before = evaluateUnlock(type, previous, year);
    if (before.unlocked) continue;
    const after = evaluateUnlock(type, next, year);
    if (after.unlocked) unlocked.push({ type, progress: after });
  }
  return unlocked;
}

// --- Unlock events ---

export const UNLOCK_EVENT_TYPE = 'unlock' as const;

export interface UnlockEventOptions {
  readonly year: number;
  readonly day?: number | null;
}

export interface UnlockEvent {
  readonly type: typeof UNLOCK_EVENT_TYPE;
  readonly typeId: string;
  readonly name: string;
  readonly transport: TransportKind;
  readonly vehicleClass: VehicleClass;
  readonly era: VehicleEra;
  readonly via: UnlockProgress['via'];
  readonly year: number;
  readonly day: number | null;
  readonly milestones: readonly MilestoneProgress[];
}

export function createUnlockEvent(
  type: VehicleType,
  progress: UnlockProgress,
  options: UnlockEventOptions,
): UnlockEvent {
  if (!isRecord(type) || typeof type.id !== 'string' || type.id.length === 0) {
    throw new TypeError('Unlock event needs a vehicle type.');
  }
  if (!isRecord(progress) || typeof progress.unlocked !== 'boolean') {
    throw new TypeError('Unlock event needs unlock progress.');
  }
  if (!isRecord(options) || typeof options.year !== 'number' || !Number.isFinite(options.year)) {
    throw new TypeError('Unlock event needs a finite year.');
  }
  const day =
    typeof options.day === 'number' && Number.isFinite(options.day) && options.day >= 0
      ? Math.floor(options.day)
      : null;
  const milestones: MilestoneProgress[] = Array.isArray(progress.milestones)
    ? progress.milestones.map((entry) => ({ ...entry }))
    : [];
  return Object.freeze({
    type: UNLOCK_EVENT_TYPE,
    typeId: type.id,
    name: type.name,
    transport: type.transport,
    vehicleClass: type.vehicleClass,
    era: type.era,
    via: progress.via,
    year: options.year,
    day,
    milestones: Object.freeze(milestones),
  });
}

export type UnlockEventListener = (event: UnlockEvent) => void;

export interface MilestoneUnlockEmitterOptions {
  // Type IDs already announced in an earlier session. They never emit again.
  readonly announced?: Iterable<string>;
}

// Emits one unlock event per newly unlocked vehicle type and never repeats the same type ID.
// Listeners get a frozen event; a throwing listener never stops the other listeners.
export class MilestoneUnlockEmitter {
  private readonly listeners = new Set<UnlockEventListener>();
  private readonly seen = new Set<string>();
  private readonly recorded: UnlockEvent[] = [];

  constructor(options: MilestoneUnlockEmitterOptions = {}) {
    if (options.announced !== undefined) {
      for (const id of options.announced) {
        if (typeof id === 'string' && id.trim().length > 0) this.seen.add(id);
      }
    }
  }

  subscribe(listener: UnlockEventListener): () => void {
    if (typeof listener !== 'function') throw new TypeError('Unlock listener must be a function.');
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onUnlock(listener: UnlockEventListener): () => void {
    return this.subscribe(listener);
  }

  listenerCount(): number {
    return this.listeners.size;
  }

  get events(): readonly UnlockEvent[] {
    return [...this.recorded];
  }

  get announcedTypeIds(): readonly string[] {
    return [...this.seen];
  }

  hasAnnounced(typeId: string): boolean {
    return this.seen.has(typeId);
  }

  // Emit one unlock event. Returns null when the type is still locked or already announced.
  emitUnlock(type: VehicleType, progress: UnlockProgress, options: UnlockEventOptions): UnlockEvent | null {
    if (!isRecord(progress) || progress.unlocked !== true) return null;
    if (this.seen.has(type.id)) return null;
    const event = createUnlockEvent(type, progress, options);
    this.seen.add(type.id);
    this.recorded.push(event);
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error(`Unlock event listener failed for ${type.id}:`, error);
      }
    }
    return event;
  }

  // Emit events for every candidate type that has not been announced yet.
  emitNewUnlocks(candidates: readonly MilestoneTypeProgress[], options: UnlockEventOptions): UnlockEvent[] {
    if (!Array.isArray(candidates)) throw new TypeError('emitNewUnlocks needs a candidate list.');
    const emitted: UnlockEvent[] = [];
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== 'object') continue;
      const event = this.emitUnlock(candidate.type, candidate.progress, options);
      if (event !== null) emitted.push(event);
    }
    return emitted;
  }

  // Forget announced types and history. Useful when starting a fresh game with the same emitter.
  reset(): void {
    this.seen.clear();
    this.recorded.length = 0;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
