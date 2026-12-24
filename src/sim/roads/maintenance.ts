import {
  DEFAULT_ROAD_SURFACE,
  ROAD_SURFACE_IDS,
  getNextRoadSurface,
  getRoadSurfaceDef,
  getRoadSurfaceTier,
  isRoadSurfaceId,
  type RoadSurfaceId,
} from '../../data/roads';
import { SETTINGS } from '../../data/settings';
import { LEDGER_NOTE_MAX, recordMaintenanceExpense, recordUpgradeExpense } from '../economy/ledger';
import {
  ROAD_COST_RULES,
  calculateRoadMaintenanceCost,
  createRoadSurfaceCounts,
  getRoadUpgradeCost,
  type RoadSurfaceCounts,
} from '../economy/roadCosts';
import type { ActionResult, GameState, LedgerEntry, TileCoord } from '../types';

// RD-014 road maintenance and upgrades. Plain TypeScript, no Three.js.
//
// Upgraded road surfaces are stored on the optional GameState.roadUpkeep field as plain
// JSON: { version: 1, surfaces: [{ x, y, surface }], lastMaintenanceDay }. Dirt is the
// default surface and is not listed. The field is preserved by saveGame JSON and the save
// validators. Existing saves without the field treat every road as dirt with no maintenance
// billed yet.
//
// Road maintenance is billed in 30-day periods from the single road surface rate table
// (maintenancePerTilePerDay) and recorded as one `maintenance` ledger expense per charge
// through ECO-001. Upgrades pay
// one `upgrade` ledger expense for the whole batch and raise the tile surface tier.
//
// Low cash never deletes roads: when cash cannot cover a maintenance charge, the default
// policy leaves roads, ledger and billing day unchanged and returns skipped: true so the
// caller can retry when cash is available. Passing allowOverdraft: true records the expense
// even if cash goes negative, still without deleting any road.

export interface RoadSurfaceOverride {
  readonly x: number;
  readonly y: number;
  readonly surface: RoadSurfaceId;
}

export interface RoadUpkeepState {
  version: 1;
  surfaces: RoadSurfaceOverride[];
  // Last game day through which road maintenance has been paid. Starts at day 0.
  lastMaintenanceDay: number;
}

export interface ReadonlyRoadUpkeepState {
  readonly version: 1;
  readonly surfaces: readonly Readonly<RoadSurfaceOverride>[];
  readonly lastMaintenanceDay: number;
}

declare module '../types' {
  interface GameState {
    roadUpkeep?: RoadUpkeepState;
  }
}

export interface RoadMaintenanceQuote {
  readonly periodDays: number;
  readonly periodsDue: number;
  readonly daysDue: number;
  readonly amount: number;
  readonly lastMaintenanceDay: number;
  readonly billedThroughDay: number;
  readonly nextDueDay: number;
  readonly roadTiles: number;
  readonly surfaceCounts: RoadSurfaceCounts;
}

export interface RoadMaintenanceOptions {
  // Charge even when cash is lower than the amount (cash may go negative). Default false.
  allowOverdraft?: boolean;
  note?: string;
}

export interface RoadMaintenanceResult extends ActionResult {
  charged: number;
  periods: number;
  days: number;
  roadTiles: number;
  surfaceCounts?: RoadSurfaceCounts;
  quote?: RoadMaintenanceQuote;
  entry?: LedgerEntry;
  skipped?: boolean;
}

export interface RoadUpgradeTarget {
  readonly x: number;
  readonly y: number;
  readonly from: RoadSurfaceId;
  readonly to: RoadSurfaceId;
  readonly cost: number;
}

export interface RoadUpgradeQuote extends ActionResult {
  readonly targetSurface: RoadSurfaceId;
  readonly tiles: readonly RoadUpgradeTarget[];
  readonly totalCost: number;
  readonly surfaceCounts: RoadSurfaceCounts;
}

export interface RoadUpgradeOptions {
  note?: string;
}

export interface RoadUpgradeResult extends ActionResult {
  cost: number;
  upgraded: number;
  targetSurface?: RoadSurfaceId;
  tiles?: readonly RoadUpgradeTarget[];
  surfaceCounts?: RoadSurfaceCounts;
  entry?: LedgerEntry;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeCoord(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isInBounds(size: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

function fail(error: string): ActionResult {
  return Object.freeze({ ok: false, error });
}

function succeed(): ActionResult {
  return Object.freeze({ ok: true });
}

export function createRoadUpkeepState(): RoadUpkeepState {
  return { version: 1, surfaces: [], lastMaintenanceDay: 0 };
}

function isSurfaceOverrideShape(value: unknown): value is RoadSurfaceOverride {
  return (
    isRecord(value) &&
    isWholeCoord(value.x) &&
    isWholeCoord(value.y) &&
    value.x >= 0 &&
    value.y >= 0 &&
    isRoadSurfaceId(value.surface)
  );
}

// Shape check with optional map bounds and road-tile filtering.
export function isRoadUpkeepState(
  value: unknown,
  mapSize?: number,
  roads?: readonly boolean[],
): value is RoadUpkeepState {
  if (!isRecord(value) || value.version !== 1) return false;
  if (!Array.isArray(value.surfaces)) return false;
  if (!isWholeCoord(value.lastMaintenanceDay) || value.lastMaintenanceDay < 0) return false;
  if (!value.surfaces.every(isSurfaceOverrideShape)) return false;
  if (mapSize !== undefined) {
    if (!Number.isInteger(mapSize) || mapSize < 1) return false;
    if (roads !== undefined && (!Array.isArray(roads) || roads.length !== mapSize * mapSize)) {
      return false;
    }
    for (const entry of value.surfaces) {
      if (!isInBounds(mapSize, entry.x, entry.y)) return false;
      if (roads !== undefined && roads[entry.y * mapSize + entry.x] !== true) return false;
    }
  }
  return true;
}

function sanitizeInternal(
  value: unknown,
  mapSize: number,
  isRoad: (x: number, y: number) => boolean,
): RoadUpkeepState | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (!Array.isArray(value.surfaces)) return null;
  if (!isWholeCoord(value.lastMaintenanceDay) || value.lastMaintenanceDay < 0) return null;
  if (!Number.isInteger(mapSize) || mapSize < 1) return null;

  const byIndex = new Map<number, RoadSurfaceOverride>();
  for (const raw of value.surfaces) {
    if (!isSurfaceOverrideShape(raw)) continue;
    if (!isInBounds(mapSize, raw.x, raw.y)) continue;
    if (!isRoad(raw.x, raw.y)) continue;
    const index = raw.y * mapSize + raw.x;
    if (raw.surface === DEFAULT_ROAD_SURFACE) {
      byIndex.delete(index);
    } else {
      byIndex.set(index, { x: raw.x, y: raw.y, surface: raw.surface });
    }
  }
  const surfaces = [...byIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, entry]) => ({ x: entry.x, y: entry.y, surface: entry.surface }));
  return { version: 1, surfaces, lastMaintenanceDay: value.lastMaintenanceDay };
}

function snapshot(upkeep: RoadUpkeepState): ReadonlyRoadUpkeepState {
  return Object.freeze({
    version: 1 as const,
    surfaces: Object.freeze(
      upkeep.surfaces.map((entry) =>
        Object.freeze({ x: entry.x, y: entry.y, surface: entry.surface }),
      ),
    ),
    lastMaintenanceDay: upkeep.lastMaintenanceDay,
  });
}

function roadNetworkIsValid(state: GameState): boolean {
  if (!isRecord(state)) return false;
  if (!Number.isInteger(state.mapSize) || state.mapSize < 1) return false;
  const count = state.mapSize * state.mapSize;
  if (!Array.isArray(state.roads) || state.roads.length !== count) return false;
  for (let i = 0; i < count; i++) {
    if (typeof state.roads[i] !== 'boolean') return false;
  }
  return true;
}

function roadChecker(state: GameState): (x: number, y: number) => boolean {
  const size = state.mapSize;
  return (x: number, y: number): boolean =>
    roadNetworkIsValid(state) && isInBounds(size, x, y) && state.roads[y * size + x] === true;
}

function ensureMutableUpkeep(state: GameState): RoadUpkeepState {
  const clean = sanitizeInternal(state.roadUpkeep, state.mapSize, roadChecker(state));
  if (!clean) {
    const fresh = createRoadUpkeepState();
    state.roadUpkeep = fresh;
    return fresh;
  }
  if (Number.isInteger(state.day) && state.day >= 0 && clean.lastMaintenanceDay > state.day) {
    clean.lastMaintenanceDay = state.day;
  }
  state.roadUpkeep = clean;
  return clean;
}

// Read the stored upkeep without changing the state. Null when absent or invalid.
export function readRoadUpkeepState(state: GameState): ReadonlyRoadUpkeepState | null {
  if (!roadNetworkIsValid(state)) return null;
  const clean = sanitizeInternal(state.roadUpkeep, state.mapSize, (x, y) => state.roads[y * state.mapSize + x] === true);
  return clean ? snapshot(clean) : null;
}

export function ensureRoadUpkeepState(state: GameState): ReadonlyRoadUpkeepState {
  return snapshot(ensureMutableUpkeep(state));
}

export function setRoadUpkeepState(state: GameState, value: unknown): ActionResult {
  if (!roadNetworkIsValid(state)) return fail('Invalid road network state.');
  const clean = sanitizeInternal(value, state.mapSize, (x, y) => state.roads[y * state.mapSize + x] === true);
  if (!clean) return fail('Invalid road upkeep state.');
  if (Number.isInteger(state.day) && state.day >= 0 && clean.lastMaintenanceDay > state.day) {
    clean.lastMaintenanceDay = state.day;
  }
  state.roadUpkeep = clean;
  return succeed();
}

// Remove surface overrides whose road tile was removed. Safe to call after road removals.
export function pruneRoadUpkeepState(state: GameState): ActionResult {
  if (!roadNetworkIsValid(state)) return fail('Invalid road network state.');
  if (state.roadUpkeep === undefined) return succeed();
  const clean = sanitizeInternal(state.roadUpkeep, state.mapSize, (x, y) => state.roads[y * state.mapSize + x] === true);
  if (!clean) {
    state.roadUpkeep = createRoadUpkeepState();
    return succeed();
  }
  state.roadUpkeep = clean;
  return succeed();
}

/** Surface of a road tile, or null when the tile has no road or is outside the map. */
export function getRoadSurface(state: GameState, x: number, y: number): RoadSurfaceId | null {
  if (!roadNetworkIsValid(state)) return null;
  const size = state.mapSize;
  if (!isWholeCoord(x) || !isWholeCoord(y) || !isInBounds(size, x, y)) return null;
  const index = y * size + x;
  if (state.roads[index] !== true) return null;
  const clean = sanitizeInternal(state.roadUpkeep, size, (tx, ty) => state.roads[ty * size + tx] === true);
  if (!clean) return DEFAULT_ROAD_SURFACE;
  const override = clean.surfaces.find((entry) => entry.y * size + entry.x === index);
  return override ? override.surface : DEFAULT_ROAD_SURFACE;
}

/** Tile counts per road surface for the whole network. */
export function getRoadSurfaceCounts(state: GameState): RoadSurfaceCounts {
  if (!roadNetworkIsValid(state)) throw new Error('Invalid road network state.');
  const size = state.mapSize;
  const counts: Record<RoadSurfaceId, number> = { dirt: 0, paved: 0, highway: 0 };
  const clean = sanitizeInternal(state.roadUpkeep, size, (x, y) => state.roads[y * size + x] === true);
  const overrides = new Map<number, RoadSurfaceId>();
  for (const entry of clean?.surfaces ?? []) {
    overrides.set(entry.y * size + entry.x, entry.surface);
  }
  for (let i = 0; i < state.roads.length; i++) {
    if (state.roads[i] !== true) continue;
    const surface = overrides.get(i) ?? DEFAULT_ROAD_SURFACE;
    counts[surface] += 1;
  }
  return Object.freeze({
    dirt: counts.dirt,
    paved: counts.paved,
    highway: counts.highway,
  });
}

function normalizeBaseState(state: GameState): string | null {
  if (!roadNetworkIsValid(state)) return 'Invalid road network state.';
  if (typeof state.money !== 'number' || !Number.isFinite(state.money)) {
    return 'Game cash must be a finite number.';
  }
  if (!isWholeCoord(state.day) || state.day < 0) {
    return 'Game day must be a non-negative integer.';
  }
  if (!isWholeCoord(state.nextId) || state.nextId < 1) {
    return 'Game nextId must be a positive integer.';
  }
  if (!Array.isArray(state.ledger)) return 'Game state needs a ledger list.';
  return null;
}

function resolveNote(note: unknown, fallback: string): { ok: true; note: string } | { ok: false; error: string } {
  if (note === undefined) return { ok: true, note: fallback };
  if (typeof note !== 'string') return { ok: false, error: 'Ledger note must be a string.' };
  if (note.length > LEDGER_NOTE_MAX) {
    return { ok: false, error: `Ledger note must be ${LEDGER_NOTE_MAX} characters or fewer.` };
  }
  return { ok: true, note };
}

function quoteFromState(state: GameState): RoadMaintenanceQuote {
  const size = state.mapSize;
  const clean = sanitizeInternal(state.roadUpkeep, size, (x, y) => state.roads[y * size + x] === true);
  const rawLast = clean ? clean.lastMaintenanceDay : 0;
  const lastMaintenanceDay =
    rawLast > state.day ? state.day : rawLast;
  const periodDays = ROAD_COST_RULES.maintenancePeriodDays;
  const elapsed = Math.max(0, state.day - lastMaintenanceDay);
  const periodsDue = Math.floor(elapsed / periodDays);
  const daysDue = periodsDue * periodDays;
  const surfaceCounts = getRoadSurfaceCounts(state);
  const roadTiles = surfaceCounts.dirt + surfaceCounts.paved + surfaceCounts.highway;
  const amount = calculateRoadMaintenanceCost(surfaceCounts, daysDue);
  const billedThroughDay = lastMaintenanceDay + daysDue;
  return Object.freeze({
    periodDays,
    periodsDue,
    daysDue,
    amount,
    lastMaintenanceDay,
    billedThroughDay,
    nextDueDay: billedThroughDay + periodDays,
    roadTiles,
    surfaceCounts,
  });
}

/** Quote the next periodic road maintenance charge (due every 30 days). */
export function getRoadMaintenanceQuote(state: GameState): RoadMaintenanceQuote {
  const error = normalizeBaseState(state);
  if (error) throw new Error(error);
  return quoteFromState(state);
}

/**
 * Charge periodic road maintenance. With enough cash (or allowOverdraft), pays every full
 * period due from cash, records one `maintenance` ledger expense and advances the billing
 * day. Low cash skips the charge (or overdrafts when allowed); roads are never deleted.
 */
export function chargeRoadMaintenance(
  state: GameState,
  options: RoadMaintenanceOptions = {},
): RoadMaintenanceResult {
  const stateError = normalizeBaseState(state);
  if (stateError) {
    return { ok: false, error: stateError, charged: 0, periods: 0, days: 0, roadTiles: 0 };
  }
  if (!isRecord(options)) {
    return { ok: false, error: 'Maintenance options must be an object.', charged: 0, periods: 0, days: 0, roadTiles: 0 };
  }
  if (options.allowOverdraft !== undefined && typeof options.allowOverdraft !== 'boolean') {
    return {
      ok: false,
      error: 'allowOverdraft must be a boolean.',
      charged: 0,
      periods: 0,
      days: 0,
      roadTiles: 0,
    };
  }
  const fallbackNote = `Road maintenance (${ROAD_COST_RULES.maintenancePeriodDays}-day period)`;
  const noteResult = resolveNote(options.note, fallbackNote);
  if (!noteResult.ok) {
    return { ok: false, error: noteResult.error, charged: 0, periods: 0, days: 0, roadTiles: 0 };
  }

  const quote = quoteFromState(state);
  if (quote.periodsDue === 0) {
    return {
      ok: true,
      charged: 0,
      periods: 0,
      days: 0,
      roadTiles: quote.roadTiles,
      surfaceCounts: quote.surfaceCounts,
      quote,
      skipped: false,
    };
  }

  const overdraft = options.allowOverdraft === true;
  if (quote.amount > 0 && !overdraft && state.money < quote.amount) {
    return {
      ok: false,
      error: 'Not enough cash for road maintenance.',
      charged: 0,
      periods: quote.periodsDue,
      days: quote.daysDue,
      roadTiles: quote.roadTiles,
      surfaceCounts: quote.surfaceCounts,
      quote,
      skipped: true,
    };
  }

  const upkeep = ensureMutableUpkeep(state);
  let entry: LedgerEntry | undefined;
  if (quote.amount > 0) {
    const note =
      options.note === undefined
        ? `Road maintenance for ${quote.daysDue} day(s), ${quote.roadTiles} tile(s)`
        : noteResult.note;
    try {
      entry = recordMaintenanceExpense(state, { amount: quote.amount, refId: null, note });
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        charged: 0,
        periods: quote.periodsDue,
        days: quote.daysDue,
        roadTiles: quote.roadTiles,
        surfaceCounts: quote.surfaceCounts,
        quote,
        skipped: true,
      };
    }
  }
  upkeep.lastMaintenanceDay = quote.billedThroughDay;
  state.roadUpkeep = upkeep;
  return {
    ok: true,
    charged: quote.amount,
    periods: quote.periodsDue,
    days: quote.daysDue,
    roadTiles: quote.roadTiles,
    surfaceCounts: quote.surfaceCounts,
    quote,
    entry,
    skipped: false,
  };
}

// Backwards-friendly name for callers that process one day at a time.
export function processRoadMaintenance(
  state: GameState,
  options: RoadMaintenanceOptions = {},
): RoadMaintenanceResult {
  return chargeRoadMaintenance(state, options);
}

function emptySurfaceCounts(): RoadSurfaceCounts {
  return createRoadSurfaceCounts();
}

function failUpgradeQuote(
  error: string,
  targetSurface: RoadSurfaceId,
  surfaceCounts: RoadSurfaceCounts = emptySurfaceCounts(),
): RoadUpgradeQuote {
  return Object.freeze({
    ok: false,
    error,
    targetSurface,
    tiles: Object.freeze([]),
    totalCost: 0,
    surfaceCounts,
  });
}

/** Quote and validate an upgrade for one or more road tiles to a higher surface tier. */
export function getRoadUpgradeQuote(
  state: GameState,
  tiles: readonly TileCoord[],
  targetSurface: RoadSurfaceId,
): RoadUpgradeQuote {
  if (!isRoadSurfaceId(targetSurface)) {
    return failUpgradeQuote(`Unknown road surface: ${String(targetSurface)}.`, targetSurface);
  }
  const networkError = normalizeBaseState(state);
  if (networkError) {
    return failUpgradeQuote(networkError, targetSurface);
  }
  const surfaceCounts = getRoadSurfaceCounts(state);
  if (!Array.isArray(tiles) || tiles.length === 0) {
    return failUpgradeQuote('At least one road tile is required.', targetSurface, surfaceCounts);
  }
  const size = state.mapSize;
  const seen = new Set<number>();
  const targets: RoadUpgradeTarget[] = [];
  let totalCost = 0;
  const targetTier = getRoadSurfaceTier(targetSurface);
  for (const tile of tiles) {
    if (!isRecord(tile) || !isWholeCoord(tile.x) || !isWholeCoord(tile.y)) {
      return failUpgradeQuote('Invalid road tile coordinate.', targetSurface, surfaceCounts);
    }
    if (!isInBounds(size, tile.x, tile.y)) {
      return failUpgradeQuote('Outside the map.', targetSurface, surfaceCounts);
    }
    const index = tile.y * size + tile.x;
    if (seen.has(index)) {
      return failUpgradeQuote(
        `Duplicate road tile at (${tile.x},${tile.y}).`,
        targetSurface,
        surfaceCounts,
      );
    }
    seen.add(index);
    if (state.roads[index] !== true) {
      return failUpgradeQuote(`No road on this tile (${tile.x},${tile.y}).`, targetSurface, surfaceCounts);
    }
    const from = getRoadSurface(state, tile.x, tile.y) ?? DEFAULT_ROAD_SURFACE;
    if (from === targetSurface) {
      return failUpgradeQuote(
        `Road tile (${tile.x},${tile.y}) is already ${getRoadSurfaceDef(targetSurface).name}.`,
        targetSurface,
        surfaceCounts,
      );
    }
    const fromTier = getRoadSurfaceTier(from);
    if (targetTier < fromTier) {
      return failUpgradeQuote(
        `Cannot downgrade road surface from ${from} to ${targetSurface}.`,
        targetSurface,
        surfaceCounts,
      );
    }
    const cost = getRoadUpgradeCost(from, targetSurface, 1);
    totalCost += cost;
    targets.push(Object.freeze({ x: tile.x, y: tile.y, from, to: targetSurface, cost }));
  }
  return Object.freeze({
    ok: true,
    targetSurface,
    tiles: Object.freeze(targets),
    totalCost: Math.round(totalCost * 100) / 100,
    surfaceCounts,
  });
}

/**
 * Upgrade road tiles to a higher surface tier. One `upgrade` ledger expense records the
 * total cost; roads stay in place and fail atomically when validation or cash fails.
 */
export function upgradeRoadTiles(
  state: GameState,
  tiles: readonly TileCoord[],
  targetSurface: RoadSurfaceId,
  options: RoadUpgradeOptions = {},
): RoadUpgradeResult {
  const stateError = normalizeBaseState(state);
  if (stateError) {
    return { ok: false, error: stateError, cost: 0, upgraded: 0 };
  }
  if (!isRecord(options)) {
    return { ok: false, error: 'Upgrade options must be an object.', cost: 0, upgraded: 0 };
  }
  const quote = getRoadUpgradeQuote(state, tiles, targetSurface);
  if (!quote.ok) {
    return {
      ok: false,
      error: quote.error ?? 'Invalid road upgrade.',
      cost: 0,
      upgraded: 0,
      targetSurface,
      tiles: quote.tiles,
      surfaceCounts: quote.surfaceCounts,
    };
  }
  const fallbackNote = `Upgraded ${quote.tiles.length} road tile(s) to ${getRoadSurfaceDef(targetSurface).name}`;
  const noteResult = resolveNote(options.note, fallbackNote);
  if (!noteResult.ok) {
    return {
      ok: false,
      error: noteResult.error,
      cost: 0,
      upgraded: 0,
      targetSurface,
      tiles: quote.tiles,
      surfaceCounts: quote.surfaceCounts,
    };
  }
  if (state.money < quote.totalCost) {
    return {
      ok: false,
      error: 'Not enough cash for road upgrade.',
      cost: 0,
      upgraded: 0,
      targetSurface,
      tiles: quote.tiles,
      surfaceCounts: quote.surfaceCounts,
    };
  }
  let entry: LedgerEntry;
  try {
    entry = recordUpgradeExpense(state, {
      amount: quote.totalCost,
      refId: null,
      note: noteResult.note,
    });
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      cost: 0,
      upgraded: 0,
      targetSurface,
      tiles: quote.tiles,
      surfaceCounts: quote.surfaceCounts,
    };
  }
  const upkeep = ensureMutableUpkeep(state);
  const size = state.mapSize;
  const byIndex = new Map<number, RoadSurfaceId>();
  for (const override of upkeep.surfaces) byIndex.set(override.y * size + override.x, override.surface);
  for (const target of quote.tiles) {
    const index = target.y * size + target.x;
    if (target.to === DEFAULT_ROAD_SURFACE) byIndex.delete(index);
    else byIndex.set(index, target.to);
  }
  upkeep.surfaces = [...byIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, surface]) => ({
      x: index % size,
      y: Math.floor(index / size),
      surface,
    }));
  state.roadUpkeep = upkeep;
  return {
    ok: true,
    cost: quote.totalCost,
    upgraded: quote.tiles.length,
    targetSurface,
    tiles: quote.tiles,
    surfaceCounts: getRoadSurfaceCounts(state),
    entry,
  };
}

/** Upgrade one road tile. Without targetSurface, moves up one tier (dirt -> paved -> highway). */
export function upgradeRoadTile(
  state: GameState,
  x: number,
  y: number,
  targetSurface?: RoadSurfaceId,
  options: RoadUpgradeOptions = {},
): RoadUpgradeResult {
  const stateError = normalizeBaseState(state);
  if (stateError) {
    return { ok: false, error: stateError, cost: 0, upgraded: 0 };
  }
  if (!isWholeCoord(x) || !isWholeCoord(y) || !isInBounds(state.mapSize, x, y)) {
    return { ok: false, error: 'Outside the map.', cost: 0, upgraded: 0 };
  }
  if (state.roads[y * state.mapSize + x] !== true) {
    return { ok: false, error: `No road on this tile (${x},${y}).`, cost: 0, upgraded: 0 };
  }
  let target = targetSurface;
  if (target === undefined) {
    const current = getRoadSurface(state, x, y) ?? DEFAULT_ROAD_SURFACE;
    const next = getNextRoadSurface(current);
    if (next === null) {
      return {
        ok: false,
        error: `Road is already at the highest surface (${ROAD_SURFACE_IDS[ROAD_SURFACE_IDS.length - 1]}).`,
        cost: 0,
        upgraded: 0,
        targetSurface: current,
      };
    }
    target = next;
  }
  return upgradeRoadTiles(state, [{ x, y }], target, options);
}

// --- ECO-022 live daily road upkeep rates and payback helper ---

// The one daily road upkeep rate table lives in src/data/roads.ts
// (maintenancePerTilePerDay): dirt $0.05, paved $0.12, highway $0.25 per tile per game day.
// These helpers are the one source for daily upkeep money. scripts/balance.ts and the live
// day-rollover charge (ECO-025) read them, so the harness and the game report the same
// upkeep numbers.
//
// One game day is 20 ticks at 10 ticks per second: 2 real seconds at 1x speed, so 30 game
// days pass per real minute (same rule as docs/design/fleet.md section 11 and the harness).
export const ROAD_GAME_DAYS_PER_MINUTE = 60 / (SETTINGS.ticksPerDay / SETTINGS.ticksPerSecond);
export const ROAD_PAYBACK_WINDOW_MINUTES = Object.freeze({ min: 5, max: 15 });

export type RoadPaybackWindow = 'within' | 'below' | 'above' | 'never';

export interface RoadPaybackInput {
  // Purchase price plus infrastructure built for the lane.
  readonly upfrontCost: number;
  // Cargo payment earned per game day.
  readonly revenuePerDay: number;
  // Vehicle running cost per game day, without road upkeep.
  readonly runningCostPerDay: number;
  // Road tiles the lane uses. Zero for modes that do not run on roads.
  readonly roadTiles: number;
  // Surface of the lane road. Defaults to dirt.
  readonly surface?: RoadSurfaceId;
}

export interface RoadPaybackQuote {
  readonly surface: RoadSurfaceId;
  readonly roadTiles: number;
  readonly maintenancePerTilePerDay: number;
  readonly upkeepPerDay: number;
  // Vehicle running cost plus road upkeep per game day.
  readonly dailyRunningCost: number;
  readonly dailyProfit: number;
  readonly paybackDays: number | null;
  readonly paybackMinutes: number | null;
  readonly paybackWindow: RoadPaybackWindow;
}

function nonNegativeCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

function upkeepDayCount(days: unknown): number {
  if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) {
    throw new Error('Upkeep days must be a non-negative finite number.');
  }
  return Math.floor(days);
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Daily road upkeep rate for one tile of a surface, retuned for the payback window. */
export function getRoadUpkeepPerTilePerDay(surface: RoadSurfaceId = DEFAULT_ROAD_SURFACE): number {
  if (!isRoadSurfaceId(surface)) {
    throw new Error(`Unknown road surface: ${String(surface)}.`);
  }
  return getRoadSurfaceDef(surface).maintenancePerTilePerDay;
}

/** Daily upkeep cost for one road surface over a number of tiles and days, to cents. */
export function getRoadUpkeepCost(surface: RoadSurfaceId, tiles = 1, days = 1): number {
  const rate = getRoadUpkeepPerTilePerDay(surface);
  const dayCount = upkeepDayCount(days);
  return roundCents(rate * nonNegativeCount(tiles) * dayCount);
}

/** Daily upkeep cost for a whole road network's surface counts over a number of days. */
export function calculateRoadUpkeepCost(
  counts: Partial<Record<RoadSurfaceId, number>>,
  days = 1,
): number {
  if (!isRecord(counts)) throw new Error('Road surface counts must be an object.');
  const dayCount = upkeepDayCount(days);
  let total = 0;
  for (const surface of ROAD_SURFACE_IDS) {
    const tiles = nonNegativeCount(counts[surface]);
    if (tiles === 0) continue;
    total += getRoadUpkeepPerTilePerDay(surface) * tiles * dayCount;
  }
  return roundCents(total);
}

/** Payback window class for a payback time in real minutes at 1x speed. */
export function getRoadPaybackWindow(paybackMinutes: number | null): RoadPaybackWindow {
  if (paybackMinutes === null || !Number.isFinite(paybackMinutes)) return 'never';
  if (paybackMinutes < ROAD_PAYBACK_WINDOW_MINUTES.min) return 'below';
  if (paybackMinutes > ROAD_PAYBACK_WINDOW_MINUTES.max) return 'above';
  return 'within';
}

/**
 * Payback quote for a lane that pays daily road upkeep at the retuned rates: upkeep is added
 * to the vehicle running cost, then the upfront cost is divided by the net daily profit.
 */
export function estimateRoadPayback(input: RoadPaybackInput): RoadPaybackQuote {
  if (!isRecord(input)) throw new Error('Road payback input must be an object.');
  const { upfrontCost, revenuePerDay, runningCostPerDay, roadTiles } = input;
  for (const [label, value] of [
    ['upfrontCost', upfrontCost],
    ['revenuePerDay', revenuePerDay],
    ['runningCostPerDay', runningCostPerDay],
    ['roadTiles', roadTiles],
  ] as const) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`${label} must be a non-negative finite number.`);
    }
  }
  const surface = input.surface ?? DEFAULT_ROAD_SURFACE;
  const rate = getRoadUpkeepPerTilePerDay(surface);
  const tiles = Math.floor(roadTiles);
  const counts: Partial<Record<RoadSurfaceId, number>> = {};
  counts[surface] = tiles;
  const upkeepPerDay = calculateRoadUpkeepCost(counts, 1);
  const dailyRunningCost = runningCostPerDay + upkeepPerDay;
  const dailyProfit = revenuePerDay - dailyRunningCost;
  const paybackDays = dailyProfit > 0 ? upfrontCost / dailyProfit : null;
  const paybackMinutes = paybackDays === null ? null : paybackDays / ROAD_GAME_DAYS_PER_MINUTE;
  return Object.freeze({
    surface,
    roadTiles: tiles,
    maintenancePerTilePerDay: rate,
    upkeepPerDay,
    dailyRunningCost,
    dailyProfit,
    paybackDays,
    paybackMinutes,
    paybackWindow: getRoadPaybackWindow(paybackMinutes),
  });
}
