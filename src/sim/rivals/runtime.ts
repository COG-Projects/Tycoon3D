// Live rival runtime (RIV-012). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// This module wires rival companies, market state, scenario run and difficulty into the
// live game state as optional root fields:
// - state.difficulty: the chosen difficulty level (easy, normal, hard), shared with ECO-009;
// - state.rivals: rival company states saved with the RIV-001 company shape;
// - state.rivalMarket: market state saved with the RIV-004 market shape;
// - state.scenarioRun: scenario run state owned by the RIV-006 scenario framework.
//
// advanceRivalRuntime is the runtime helper callable from the tick. It is deterministic and
// idempotent: each rival's own day counter decides which day work is due, so calling it
// twice for the same game day changes nothing. It advances every rival one day (running
// costs through the shared RIV-001 ledger rules), runs manageRivalFleet at the difficulty
// expansion pace interval, refreshes the scenario run and syncs the market day.
//
// Save validation lives here too so src/save.ts can reject malformed optional fields and
// keep older saves (without these fields) valid.

import { DIFFICULTY_LEVELS, type DifficultyLevel } from '../../data/economy/difficulty';
import { SETTINGS } from '../../data/settings';
import { getRivalDifficultyProfile, rivalExpansionIntervalDays } from './difficulty';
import { getScenarioDef } from '../../data/scenarios/three';
import type { ScenarioDef } from '../../data/scenarios/framework';
import { getFiveScenarioDef } from '../scenarios/five';
import {
  refreshScenarioState,
  validateScenarioRun,
  type ScenarioRunState,
} from '../scenarios/framework';
import { validateDifficulty, getDifficulty } from '../economy/difficulty';
import type { GameState } from '../types';
import { FLEET_VEHICLE_REGISTRY } from '../fleet/actions';
import { fleetVehicleSpeed } from '../fleet/liveMovement';
import type { VehicleState } from '../fleet/types';
import {
  advanceRivalDay,
  recordRivalDelivery,
  validateRivalCompany,
  type RivalCompanyState,
} from './company';
import {
  createRivalMarketState,
  defaultMarketRegions,
  loadRivalMarket,
  recordMarketDeliveryAtTile,
  type MarketCompany,
  type RivalMarketState,
} from './market';
import { manageRivalFleet, type RivalFleetOptions, type RivalFleetReport } from './fleet';
import type { VehicleRegistry } from '../unlocks/registry';

export const RIVAL_RUNTIME_VERSION = 1;

// The live rival world fields live on the game state as optional extra root fields until a
// save schema card promotes them. JSON saves keep extra root fields, so they round-trip.
declare module '../types' {
  interface GameState {
    difficulty?: DifficultyLevel;
    rivals?: RivalCompanyState[];
    rivalMarket?: RivalMarketState;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isDifficulty(value: unknown): value is DifficultyLevel {
  return typeof value === 'string' && (DIFFICULTY_LEVELS as readonly string[]).includes(value);
}

/** Rival company id 1 belongs to the player company; rivals use ids of 2 and above. */
export const PLAYER_COMPANY_ID = 1;

// --- Scenario lookup ---

/** Find a scenario definition by id across the Stage 2 and Stage 3 scenario sets. */
export function findScenarioDef(id: string): ScenarioDef | null {
  if (typeof id !== 'string' || id.trim().length === 0) return null;
  try {
    return getFiveScenarioDef(id);
  } catch {
    // Not a Stage 3 / sandbox id; try the Stage 2 set.
  }
  try {
    return getScenarioDef(id);
  } catch {
    return null;
  }
}

// --- Live world setup ---

export interface RivalWorldSetup {
  difficulty: DifficultyLevel;
  rivals: RivalCompanyState[];
  market: RivalMarketState;
}

/** Market companies for a game state: the player company plus every rival. */
export function marketCompaniesForGame(
  state: GameState,
  rivals: readonly RivalCompanyState[],
): MarketCompany[] {
  const playerId =
    isRecord(state.company) && typeof state.company.id === 'number' && state.company.id >= 1
      ? state.company.id
      : PLAYER_COMPANY_ID;
  const playerName =
    isRecord(state.company) && typeof state.company.name === 'string' && state.company.name.length > 0
      ? state.company.name
      : 'Player';
  return [
    { id: playerId, name: playerName, isPlayer: true },
    ...rivals.map((rival) => ({ id: rival.id, name: rival.name, isPlayer: false })),
  ];
}

/** Create the live market state for a game: player plus rivals, no delivered units yet. */
export function createRivalMarketForGame(
  state: GameState,
  rivals: readonly RivalCompanyState[],
): RivalMarketState {
  if (!isRecord(state)) throw new Error('Game state must be an object.');
  if (!Array.isArray(rivals)) throw new Error('Rivals must be a list.');
  const companies = marketCompaniesForGame(state, rivals);
  return createRivalMarketState(companies, {
    regions: defaultMarketRegions(state.mapSize),
    day: state.day,
  });
}

/**
 * Attach the chosen difficulty, rival companies and market state to a new game state.
 * Rivals and market state are stored as fresh deep copies. Throws on an unknown difficulty,
 * an invalid rival company, or a rival that uses the player company id 1.
 */
export function attachRivalWorld(
  state: GameState,
  rivals: readonly RivalCompanyState[],
  difficulty: unknown = 'normal',
): RivalWorldSetup {
  if (!isRecord(state)) throw new Error('Game state must be an object.');
  if (!isDifficulty(difficulty)) throw new Error(`Unknown difficulty: ${String(difficulty)}.`);
  getRivalDifficultyProfile(difficulty);
  const out: RivalCompanyState[] = [];
  const ids = new Set<number>();
  (Array.isArray(rivals) ? rivals : []).forEach((raw, index) => {
    const errors = validateRivalCompany(raw);
    if (errors.length > 0) throw new Error(`Invalid rival ${index}: ${errors.join(' ')}`);
    const rival = raw as RivalCompanyState;
    if (rival.id === PLAYER_COMPANY_ID) {
      throw new Error(`Rival company id ${PLAYER_COMPANY_ID} belongs to the player company.`);
    }
    if (ids.has(rival.id)) throw new Error(`Duplicate rival company id ${rival.id}.`);
    ids.add(rival.id);
    out.push(JSON.parse(JSON.stringify(rival)) as RivalCompanyState);
  });
  state.difficulty = difficulty;
  state.rivals = out;
  state.rivalMarket = createRivalMarketForGame(state, out);
  return { difficulty, rivals: state.rivals, market: state.rivalMarket };
}

// --- Tick runtime ---

export interface RivalRuntimeOptions {
  /** Vehicle type lookup for daily running costs and fleet management. */
  registry?: VehicleRegistry;
  /** Extra options passed to manageRivalFleet. */
  fleet?: RivalFleetOptions;
  /** Run growth, replacement, loss and stuck management on the pace interval. Default true. */
  expand?: boolean;
}

export interface RivalRuntimeCompanyResult {
  id: number;
  /** Company day after this call. */
  day: number;
  /** Running cost charged during this call, in dollars. */
  runningCost: number;
  /** True when manageRivalFleet ran during this call. */
  expanded: boolean;
  fleet?: RivalFleetReport;
  errors: string[];
}

export interface RivalRuntimeResult {
  changed: boolean;
  day: number;
  rivals: RivalRuntimeCompanyResult[];
  /** Updated scenario run when the state has one, otherwise null. */
  scenario: ScenarioRunState | null;
  scenarioError: string | null;
  /** Market day after this call when the state has a market, otherwise null. */
  marketDay: number | null;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function fleetOptionsWithRegistry(options: RivalRuntimeOptions): RivalFleetOptions {
  const fleet: RivalFleetOptions = { ...(options.fleet ?? {}) };
  if (options.registry !== undefined) fleet.registry = options.registry;
  return fleet;
}

function rivalVehicleCapacity(vehicle: VehicleState, registry: VehicleRegistry): number {
  let capacity = 0;
  for (const unit of vehicle.units) {
    const type = registry.byId.get(unit.typeId);
    if (!type) continue;
    const value = (type as { capacity?: number }).capacity;
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) capacity += value;
  }
  return Math.floor(capacity);
}

// Run one abstract trip for every rival vehicle whose timer is due. The trip uses the
// route orders (cargo, pickup and delivery tiles), the vehicle capacity and speed, and the
// shared payment engine through recordRivalDelivery. A completed trip books one delivery
// ledger row and updates the market share at the delivery tile. Rival vehicles store the
// saved trip timer in vehicle.tripTicks as ticks until the next trip is due (a countdown),
// unlike player vehicles where tripTicks counts ticks since pickup.
function advanceRivalDeliveries(
  state: GameState,
  company: RivalCompanyState,
  registry: VehicleRegistry,
): number {
  let deliveries = 0;
  for (const vehicle of company.vehicles) {
    if (vehicle.status === 'sold') continue;
    if (vehicle.routeId === null) continue;
    const route = company.routes.find((item) => item.id === vehicle.routeId);
    if (!route || route.transport !== vehicle.transport || route.orders.length === 0) continue;
    const pickup = route.orders.find(
      (order) => typeof order.cargoId === 'string' && order.cargoId.length > 0,
    );
    if (!pickup || pickup.cargoId === null) continue;
    const delivery = [...route.orders].reverse().find((order) => order !== pickup) ?? pickup;
    const distanceTiles = Math.max(
      1,
      Math.abs(pickup.tile.x - delivery.tile.x) + Math.abs(pickup.tile.y - delivery.tile.y),
    );
    const speed = Math.max(0.0001, fleetVehicleSpeed(vehicle));
    const travelTicks = Math.max(1, Math.ceil((distanceTiles / speed) * SETTINGS.ticksPerSecond));
    const cycleTicks = Math.max(1, Math.round(travelTicks * 2 + 2 * SETTINGS.stationDwellTicks));
    const remaining = Math.max(0, Math.floor(vehicle.tripTicks)) - SETTINGS.ticksPerDay;
    if (remaining > 0) {
      vehicle.tripTicks = remaining;
      continue;
    }
    const capacity = rivalVehicleCapacity(vehicle, registry);
    const amount = Math.max(0, Math.min(capacity, SETTINGS.stopCargoCap));
    let ok = false;
    if (amount > 0) {
      const result = recordRivalDelivery(
        company,
        {
          vehicleId: vehicle.id,
          cargoId: pickup.cargoId,
          amount,
          distanceTiles,
          tripTicks: travelTicks,
          ageTicks: 0,
          note: `Delivered ${pickup.cargoId}`,
        },
        { registry },
      );
      ok = result.ok;
    }
    vehicle.tripTicks = cycleTicks;
    if (!ok) continue;
    vehicle.tripDistance = 0;
    if (isRecord(state.rivalMarket)) {
      try {
        state.rivalMarket = recordMarketDeliveryAtTile(state.rivalMarket, {
          companyId: company.id,
          cargoId: pickup.cargoId,
          tile: delivery.tile,
          units: amount,
          day: company.day,
        });
      } catch {
        // A delivery tile outside every market region still books its delivery income.
      }
    }
    deliveries += 1;
  }
  return deliveries;
}

/**
 * Advance rival companies, scenario goal tracking and market day from the current tick.
 * Deterministic: it reads only the game state and options, uses no clock and no random.
 * Idempotent for a given game day: a rival advances only while its day is behind
 * state.day, and fleet management runs once when the rival day crosses the difficulty
 * expansion interval. Safe to call on every tick.
 */
export function advanceRivalRuntime(
  state: GameState,
  options: RivalRuntimeOptions = {},
): RivalRuntimeResult {
  if (!isRecord(state)) throw new Error('Game state must be an object.');
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw new Error('Rival runtime options must be an object.');
  }
  if (!Number.isInteger(state.day) || state.day < 0) {
    throw new Error('Game state day must be a non-negative whole number.');
  }
  const difficulty = getDifficulty(state);
  const expand = options.expand !== false;
  const registry = options.registry ?? options.fleet?.registry;
  const interval = rivalExpansionIntervalDays(difficulty);
  const fleetOptions = fleetOptionsWithRegistry(options);

  let changed = false;
  const results: RivalRuntimeCompanyResult[] = [];
  const rivals = Array.isArray(state.rivals) ? state.rivals : [];
  for (const company of rivals) {
    const errors: string[] = [];
    let runningCost = 0;
    let expanded = false;
    let fleet: RivalFleetReport | undefined;
    let guard = 0;
    while (company.day < state.day && guard++ < 100000) {
      const previousDay = company.day;
      const dayResult = advanceRivalDay(company, { registry });
      if (!dayResult.ok) {
        errors.push(dayResult.error);
        break;
      }
      runningCost += dayResult.totalCost;
      changed = true;
      if (advanceRivalDeliveries(state, company, registry ?? FLEET_VEHICLE_REGISTRY) > 0) {
        changed = true;
      }
      const crossing =
        Math.floor(company.day / interval) > Math.floor(previousDay / interval);
      if (expand && crossing) {
        try {
          fleet = manageRivalFleet(state, company, fleetOptions);
          expanded = true;
          if (reportHasChanges(fleet)) changed = true;
        } catch (error) {
          errors.push(errorMessage(error));
        }
      }
    }
    results.push({
      id: company.id,
      day: company.day,
      runningCost: Math.round(runningCost * 100) / 100,
      expanded,
      ...(fleet === undefined ? {} : { fleet }),
      errors,
    });
  }

  // Scenario run: refresh goals, deadline and win/loss against the live state.
  let scenario: ScenarioRunState | null = null;
  let scenarioError: string | null = null;
  if (state.scenarioRun !== undefined) {
    const runErrors = validateScenarioRun(state.scenarioRun);
    if (runErrors.length > 0) {
      scenarioError = `Invalid scenario run state: ${runErrors.join(' ')}`;
    } else {
      const def = findScenarioDef(state.scenarioRun.scenarioId);
      if (!def) {
        scenarioError = `Unknown scenario: ${state.scenarioRun.scenarioId}.`;
      } else {
        const before = JSON.stringify(state.scenarioRun);
        try {
          scenario = refreshScenarioState(def, state);
          if (JSON.stringify(scenario) !== before) changed = true;
        } catch (error) {
          scenarioError = errorMessage(error);
        }
      }
    }
  }

  // Market: keep the market day in line with the game day.
  let marketDay: number | null = null;
  if (state.rivalMarket !== undefined) {
    if (validateMarketField(state.rivalMarket).length === 0) {
      if (state.rivalMarket.day < state.day) {
        state.rivalMarket.day = state.day;
        changed = true;
      }
      marketDay = state.rivalMarket.day;
    }
  }

  return {
    changed,
    day: state.day,
    rivals: results,
    scenario,
    scenarioError,
    marketDay,
  };
}

function reportHasChanges(report: RivalFleetReport): boolean {
  return (
    report.routesAdded > 0 ||
    report.bought > 0 ||
    report.assigned > 0 ||
    report.sold > 0 ||
    report.replaced > 0 ||
    report.recovered > 0
  );
}

// --- Save validation ---

/** Check the optional state.rivals field. Empty list when valid. */
export function validateRivalsField(raw: unknown): string[] {
  if (!Array.isArray(raw)) return ['Rivals must be a list.'];
  const errors: string[] = [];
  const ids = new Set<number>();
  raw.forEach((item, index) => {
    const companyErrors = validateRivalCompany(item);
    if (companyErrors.length > 0) {
      for (const message of companyErrors) errors.push(`Rival ${index}: ${message}`);
      return;
    }
    const id = (item as RivalCompanyState).id;
    if (id === PLAYER_COMPANY_ID) {
      errors.push(`Rival ${index}: id ${PLAYER_COMPANY_ID} belongs to the player company.`);
    }
    if (ids.has(id)) errors.push(`Rival ${index}: duplicate rival id ${id}.`);
    ids.add(id);
  });
  return errors;
}

/** Check the optional state.rivalMarket field with the RIV-004 market save validator. */
export function validateMarketField(raw: unknown): string[] {
  try {
    loadRivalMarket(raw);
    return [];
  } catch (error) {
    return [errorMessage(error)];
  }
}

/**
 * Check the optional live rival world fields on a save: difficulty, rivals, rival market
 * and scenario run. Absent fields are valid so older saves keep loading. Returns an empty
 * list when valid, otherwise one message per problem.
 */
export function validateRivalWorldSave(data: unknown): string[] {
  if (!isRecord(data)) return ['Game state must be an object.'];
  const errors: string[] = [];
  if (data.difficulty !== undefined) errors.push(...validateDifficulty(data));
  if (data.rivals !== undefined) errors.push(...validateRivalsField(data.rivals));
  if (data.rivalMarket !== undefined) errors.push(...validateMarketField(data.rivalMarket));
  if (data.scenarioRun !== undefined) {
    // Scenario ids are not limited to the built-in sets: scenario definitions are data and
    // tests or future content may use custom ids. The run shape itself is validated.
    const runErrors = validateScenarioRun(data.scenarioRun);
    for (const message of runErrors) errors.push(`Scenario run: ${message}`);
  }
  return errors;
}

/**
 * Deep copy of the live rival world fields on a game state, for tests and callers that
 * need a detached snapshot. Missing fields stay missing.
 */
export function snapshotRivalWorld(state: GameState): {
  difficulty?: DifficultyLevel;
  rivals?: RivalCompanyState[];
  rivalMarket?: RivalMarketState;
  scenarioRun?: ScenarioRunState;
} {
  const out: {
    difficulty?: DifficultyLevel;
    rivals?: RivalCompanyState[];
    rivalMarket?: RivalMarketState;
    scenarioRun?: ScenarioRunState;
  } = {};
  if (state.difficulty !== undefined) out.difficulty = state.difficulty;
  if (state.rivals !== undefined) out.rivals = cloneJson(state.rivals);
  if (state.rivalMarket !== undefined) out.rivalMarket = cloneJson(state.rivalMarket);
  if (state.scenarioRun !== undefined) out.scenarioRun = cloneJson(state.scenarioRun);
  return out;
}
