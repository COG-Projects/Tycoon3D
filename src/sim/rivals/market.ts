// Rival contracts and market share (RIV-004). Plain TypeScript, no Three.js.
// All state and results are plain JSON data.
//
// Market share is tracked per cargo and per region. A region is a named rectangle of
// tiles (default: the four map quadrants). Every delivered cargo lot adds units to one
// company for one cargo in one region. Market share is the company's units divided by
// all units delivered for that cargo in that region. The player company has id 1.
//
// Rivals compete for contracts from the ECO-006 contract catalog. Each company sends one
// bid with the reward it asks for and the delivery days it promises. The lowest price
// wins; ties go to the shorter delivery time, then the lower company id. The winner gets
// an active award; the losers get nothing. An active award is completed or failed
// through the same state, and a failed contract can be contested again.
//
// The market state is pure data and never changes its input: every update returns a new
// state. marketShareView returns plain rows for the UI, sorted so the same state always
// draws the same table.

import { CARGO_BY_ID, getCargo } from '../../data/cargo/catalog';
import {
  getContractDefinition,
  type ContractDefinition,
} from '../../data/economy/contracts';

export const RIVAL_MARKET_SAVE_VERSION = 1;

export interface MarketRegion {
  id: string;
  name: string;
  /** Inclusive tile bounds. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface MarketCompany {
  id: number;
  name: string;
  /** True for the player company (id 1 when created with the helper). */
  isPlayer: boolean;
}

/** Units delivered per cargo id, region id and company id. Zero entries are omitted. */
export type MarketDelivered = Record<string, Record<string, Record<string, number>>>;

export interface ContractAward {
  contractId: string;
  companyId: number;
  /** Reward asked by the winner in dollars. */
  price: number;
  /** Delivery days promised by the winner. */
  deliveryDays: number;
  awardedDay: number;
  status: 'active' | 'completed' | 'failed';
  resolvedDay: number | null;
}

export interface RivalMarketState {
  version: typeof RIVAL_MARKET_SAVE_VERSION;
  day: number;
  companies: MarketCompany[];
  regions: MarketRegion[];
  delivered: MarketDelivered;
  awards: ContractAward[];
}

export interface MarketDeliveryInput {
  companyId: number;
  cargoId: string;
  regionId: string;
  units: number;
  day?: number;
}

export interface ContractBid {
  companyId: number;
  price: number;
  deliveryDays: number;
}

export interface ContractCompetitionResult {
  state: RivalMarketState;
  contractId: string;
  award: ContractAward;
  winner: ContractBid;
  losers: ContractBid[];
}

export interface MarketShareRow {
  cargoId: string;
  regionId: string;
  companyId: number;
  companyName: string;
  isPlayer: boolean;
  units: number;
  /** Share of all units for this cargo in this region, 0..1. */
  share: number;
  /** Share in percent, rounded to two decimals for display. */
  sharePercent: number;
}

export interface MarketShareCell {
  cargoId: string;
  regionId: string;
  totalUnits: number;
  leaderCompanyId: number | null;
  rows: MarketShareRow[];
}

export interface MarketCargoTotalRow {
  cargoId: string;
  companyId: number;
  companyName: string;
  isPlayer: boolean;
  units: number;
  share: number;
  sharePercent: number;
}

export interface RivalMarketView {
  day: number;
  /** One cell per cargo and region with at least one delivered unit. */
  cells: MarketShareCell[];
  /** Flat display rows in cell order, with the company totals first. */
  rows: MarketShareRow[];
  /** Totals across all regions per cargo and company. */
  cargoTotals: MarketCargoTotalRow[];
  /** Totals across all cargos per region and company. */
  regionTotals: MarketCargoTotalRow[];
  regions: readonly MarketRegion[];
  awards: readonly ContractAward[];
}

export interface RivalMarketSave {
  version: typeof RIVAL_MARKET_SAVE_VERSION;
  day: number;
  companies: MarketCompany[];
  regions: MarketRegion[];
  delivered: MarketDelivered;
  awards: ContractAward[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function lexicalCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function roundShare(value: number): number {
  return Math.round(value * 100) / 100;
}

function cloneDelivered(delivered: MarketDelivered): MarketDelivered {
  const out: MarketDelivered = {};
  for (const [cargoId, regions] of Object.entries(delivered)) {
    const regionCopy: Record<string, Record<string, number>> = {};
    for (const [regionId, companies] of Object.entries(regions)) {
      regionCopy[regionId] = { ...companies };
    }
    out[cargoId] = regionCopy;
  }
  return out;
}

function cloneState(state: RivalMarketState): RivalMarketState {
  return {
    version: RIVAL_MARKET_SAVE_VERSION,
    day: state.day,
    companies: state.companies.map((company) => ({ ...company })),
    regions: state.regions.map((region) => ({ ...region })),
    delivered: cloneDelivered(state.delivered),
    awards: state.awards.map((award) => ({ ...award })),
  };
}

/** Four quadrant regions for a square map. Even maps split at mapSize / 2. */
export function defaultMarketRegions(mapSize = 128): MarketRegion[] {
  if (!Number.isInteger(mapSize) || mapSize < 2) {
    throw new Error('Market map size must be a whole number that is at least 2.');
  }
  const half = Math.floor(mapSize / 2);
  return [
    { id: 'nw', name: 'North West', minX: 0, minY: 0, maxX: half - 1, maxY: half - 1 },
    { id: 'ne', name: 'North East', minX: half, minY: 0, maxX: mapSize - 1, maxY: half - 1 },
    { id: 'sw', name: 'South West', minX: 0, minY: half, maxX: half - 1, maxY: mapSize - 1 },
    { id: 'se', name: 'South East', minX: half, minY: half, maxX: mapSize - 1, maxY: mapSize - 1 },
  ];
}

export interface CreateMarketOptions {
  regions?: readonly MarketRegion[];
  mapSize?: number;
  day?: number;
}

function validateRegions(regions: readonly MarketRegion[]): MarketRegion[] {
  if (!Array.isArray(regions) || regions.length === 0) {
    throw new Error('Market needs at least one region.');
  }
  const seen = new Set<string>();
  const clean: MarketRegion[] = [];
  for (const raw of regions) {
    if (!isRecord(raw)) throw new Error('Each market region must be an object.');
    const { id, name, minX, minY, maxX, maxY } = raw;
    if (typeof id !== 'string' || id.length === 0) throw new Error('Market region needs an id.');
    if (seen.has(id)) throw new Error(`Duplicate market region id: ${id}.`);
    seen.add(id);
    if (typeof name !== 'string' || name.length === 0) {
      throw new Error(`Market region ${id} needs a name.`);
    }
    if (!isNonNegativeInt(minX) || !isNonNegativeInt(minY)) {
      throw new Error(`Market region ${id} bounds must be non-negative whole numbers.`);
    }
    if (!isNonNegativeInt(maxX) || !isNonNegativeInt(maxY) || maxX < minX || maxY < minY) {
      throw new Error(`Market region ${id} has invalid bounds.`);
    }
    clean.push({ id, name, minX, minY, maxX, maxY });
  }
  return clean;
}

function validateCompanies(companies: readonly MarketCompany[]): MarketCompany[] {
  if (!Array.isArray(companies) || companies.length === 0) {
    throw new Error('Market needs at least one company.');
  }
  const seen = new Set<number>();
  const clean: MarketCompany[] = [];
  for (const raw of companies) {
    if (!isRecord(raw)) throw new Error('Each market company must be an object.');
    if (!isPositiveInt(raw.id)) throw new Error('Market company id must be a positive whole number.');
    if (seen.has(raw.id)) throw new Error(`Duplicate market company id: ${raw.id}.`);
    seen.add(raw.id);
    if (typeof raw.name !== 'string' || raw.name.length === 0) {
      throw new Error(`Market company ${raw.id} needs a name.`);
    }
    clean.push({ id: raw.id, name: raw.name, isPlayer: raw.isPlayer === true });
  }
  clean.sort((a, b) => a.id - b.id);
  return clean;
}

/** Create an empty market. Default regions: four quadrants of a 128 map. */
export function createRivalMarketState(
  companies: readonly MarketCompany[],
  options: CreateMarketOptions = {},
): RivalMarketState {
  const cleanCompanies = validateCompanies(companies);
  const regions = validateRegions(options.regions ?? defaultMarketRegions(options.mapSize ?? 128));
  const day = options.day ?? 0;
  if (!isNonNegativeInt(day)) throw new Error('Market day must be a whole number that is zero or more.');
  return {
    version: RIVAL_MARKET_SAVE_VERSION,
    day,
    companies: cleanCompanies,
    regions,
    delivered: {},
    awards: [],
  };
}

/** The region that contains a tile, or null when no region covers it. */
export function regionForTile(regions: readonly MarketRegion[], tile: { x: number; y: number }): MarketRegion | null {
  if (!isRecord(tile) || !Number.isInteger(tile.x) || !Number.isInteger(tile.y)) return null;
  for (const region of regions) {
    if (tile.x >= region.minX && tile.x <= region.maxX && tile.y >= region.minY && tile.y <= region.maxY) {
      return region;
    }
  }
  return null;
}

/** Raised when a market delivery or contract update is not valid. */
function assertCompany(state: RivalMarketState, companyId: number): MarketCompany {
  const company = state.companies.find((item) => item.id === companyId);
  if (!company) throw new Error(`Unknown market company: ${String(companyId)}.`);
  return company;
}

function assertRegion(state: RivalMarketState, regionId: string): MarketRegion {
  const region = state.regions.find((item) => item.id === regionId);
  if (!region) throw new Error(`Unknown market region: ${String(regionId)}.`);
  return region;
}

/**
 * Record delivered cargo units for one company, cargo and region.
 * Returns a new state with the updated units and day. Units must be a positive integer.
 */
export function recordMarketDelivery(
  state: RivalMarketState,
  delivery: MarketDeliveryInput,
): RivalMarketState {
  if (!isRecord(state)) throw new Error('Market state is missing.');
  if (!isRecord(delivery)) throw new Error('Market delivery is missing.');
  assertCompany(state, delivery.companyId);
  if (typeof delivery.cargoId !== 'string' || !CARGO_BY_ID.has(delivery.cargoId)) {
    throw new Error(`Unknown cargo: ${String(delivery.cargoId)}.`);
  }
  assertRegion(state, delivery.regionId);
  if (!isPositiveInt(delivery.units)) {
    throw new Error('Market delivery units must be a positive whole number.');
  }
  const day = delivery.day ?? state.day;
  if (!isNonNegativeInt(day)) {
    throw new Error('Market delivery day must be a whole number that is zero or more.');
  }
  const next = cloneState(state);
  if (day > next.day) next.day = day;
  const cargoBucket = next.delivered[delivery.cargoId] ?? (next.delivered[delivery.cargoId] = {});
  const regionBucket = cargoBucket[delivery.regionId] ?? (cargoBucket[delivery.regionId] = {});
  const key = String(delivery.companyId);
  regionBucket[key] = (regionBucket[key] ?? 0) + delivery.units;
  return next;
}

/** Record a delivery at a map tile; the region is found from the tile position. */
export function recordMarketDeliveryAtTile(
  state: RivalMarketState,
  input: Omit<MarketDeliveryInput, 'regionId'> & { tile: { x: number; y: number } },
): RivalMarketState {
  const region = regionForTile(state.regions, input.tile);
  if (!region) throw new Error('Delivery tile is outside every market region.');
  return recordMarketDelivery(state, {
    companyId: input.companyId,
    cargoId: input.cargoId,
    regionId: region.id,
    units: input.units,
    day: input.day,
  });
}

function companyUnits(state: RivalMarketState, cargoId: string, regionId: string, companyId: number): number {
  return state.delivered[cargoId]?.[regionId]?.[String(companyId)] ?? 0;
}

function totalUnits(state: RivalMarketState, cargoId: string, regionId: string): number {
  const bucket = state.delivered[cargoId]?.[regionId];
  if (!bucket) return 0;
  let total = 0;
  for (const units of Object.values(bucket)) total += units;
  return total;
}

/** Market share rows for one cargo and region, largest share first. Ties: lower company id. */
export function marketShareFor(state: RivalMarketState, cargoId: string, regionId: string): MarketShareRow[] {
  const total = totalUnits(state, cargoId, regionId);
  if (total <= 0) return [];
  const rows: MarketShareRow[] = [];
  for (const company of state.companies) {
    const units = companyUnits(state, cargoId, regionId, company.id);
    if (units <= 0) continue;
    const share = units / total;
    rows.push({
      cargoId,
      regionId,
      companyId: company.id,
      companyName: company.name,
      isPlayer: company.isPlayer,
      units,
      share,
      sharePercent: roundShare(share * 100),
    });
  }
  rows.sort((a, b) => b.units - a.units || a.companyId - b.companyId);
  return rows;
}

/** Company with the most delivered units for one cargo and region, or null when empty. */
export function marketLeaderFor(state: RivalMarketState, cargoId: string, regionId: string): number | null {
  const rows = marketShareFor(state, cargoId, regionId);
  return rows.length > 0 ? rows[0]!.companyId : null;
}

function aggregateViewRows(
  state: RivalMarketState,
  keyOf: (cargoId: string, regionId: string) => string,
  accepted: (cargoId: string, regionId: string) => boolean,
): MarketCargoTotalRow[] {
  const totals = new Map<string, Map<number, number>>();
  for (const [cargoId, regions] of Object.entries(state.delivered)) {
    for (const [regionId, companies] of Object.entries(regions)) {
      if (!accepted(cargoId, regionId)) continue;
      const key = keyOf(cargoId, regionId);
      let bucket = totals.get(key);
      if (!bucket) {
        bucket = new Map<number, number>();
        totals.set(key, bucket);
      }
      for (const company of state.companies) {
        const units = companies[String(company.id)] ?? 0;
        if (units > 0) bucket.set(company.id, (bucket.get(company.id) ?? 0) + units);
      }
    }
  }
  const rows: MarketCargoTotalRow[] = [];
  for (const [key, bucket] of [...totals.entries()].sort((a, b) => lexicalCompare(a[0], b[0]))) {
    let total = 0;
    for (const units of bucket.values()) total += units;
    if (total <= 0) continue;
    const entries = [...bucket.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    for (const [companyId, units] of entries) {
      const company = state.companies.find((item) => item.id === companyId)!;
      const share = units / total;
      rows.push({
        cargoId: key,
        companyId,
        companyName: company.name,
        isPlayer: company.isPlayer,
        units,
        share,
        sharePercent: roundShare(share * 100),
      });
    }
  }
  return rows;
}

/** Plain market share table for the UI, sorted by cargo, region, units and company id. */
export function marketShareView(state: RivalMarketState): RivalMarketView {
  const cells: MarketShareCell[] = [];
  const rows: MarketShareRow[] = [];
  const cargoIds = Object.keys(state.delivered).sort(lexicalCompare);
  for (const cargoId of cargoIds) {
    if (!CARGO_BY_ID.has(cargoId)) continue;
    const regionIds = Object.keys(state.delivered[cargoId] ?? {}).sort(lexicalCompare);
    for (const regionId of regionIds) {
      const total = totalUnits(state, cargoId, regionId);
      if (total <= 0) continue;
      const cellRows = marketShareFor(state, cargoId, regionId);
      cells.push({
        cargoId,
        regionId,
        totalUnits: total,
        leaderCompanyId: cellRows[0]?.companyId ?? null,
        rows: cellRows,
      });
      rows.push(...cellRows);
    }
  }
  const cargoTotals = aggregateViewRows(state, (cargoId) => cargoId, () => true).map((row) => ({
    ...row,
    cargoId: row.cargoId,
  }));
  const regionTotals = aggregateViewRows(
    state,
    (cargoId, regionId) => {
      void cargoId;
      return regionId;
    },
    () => true,
  );
  return {
    day: state.day,
    cells,
    rows,
    cargoTotals,
    regionTotals,
    regions: state.regions.map((region) => ({ ...region })),
    awards: state.awards.map((award) => ({ ...award })),
  };
}

/** Total delivered units for one cargo across every region, per company, sorted. */
export function cargoTotalsFor(state: RivalMarketState, cargoId: string): MarketCargoTotalRow[] {
  const rows = marketShareView(state).cargoTotals.filter((row) => row.cargoId === cargoId);
  return rows.map((row) => ({ ...row }));
}

/**
 * Rivals compete for a contract. Bids must name known companies once each, with a price
 * from 0 to the contract reward and delivery days from 1 to the deadline. The lowest
 * price wins; ties go to shorter delivery days, then lower company id. Completed
 * contracts and active awards cannot be contested. A failed award can be contested again.
 */
export function competeForContract(
  state: RivalMarketState,
  contractId: string,
  bids: readonly ContractBid[],
  day: number,
): ContractCompetitionResult {
  if (!isRecord(state)) throw new Error('Market state is missing.');
  const definition: ContractDefinition = getContractDefinition(contractId);
  if (!isNonNegativeInt(day)) throw new Error('Contract bid day must be a whole number that is zero or more.');
  if (!Array.isArray(bids) || bids.length === 0) {
    throw new Error(`Contract ${contractId} needs at least one bid.`);
  }
  const existing = state.awards.filter((award) => award.contractId === contractId);
  if (existing.some((award) => award.status === 'completed')) {
    throw new Error(`Contract ${contractId} is already completed.`);
  }
  if (existing.some((award) => award.status === 'active')) {
    throw new Error(`Contract ${contractId} is already active.`);
  }
  const seen = new Set<number>();
  const cleanBids: ContractBid[] = [];
  for (const raw of bids) {
    if (!isRecord(raw)) throw new Error('Each contract bid must be an object.');
    const companyId = raw.companyId;
    const price = raw.price;
    const deliveryDays = raw.deliveryDays;
    if (typeof companyId !== 'number' || !Number.isInteger(companyId)) {
      throw new Error('Contract bid company id must be a whole number.');
    }
    assertCompany(state, companyId);
    if (seen.has(companyId)) {
      throw new Error(`Company ${companyId} sent more than one bid for ${contractId}.`);
    }
    seen.add(companyId);
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) {
      throw new Error('Contract bid price must be a finite number that is zero or more.');
    }
    if (price > definition.reward) {
      throw new Error(`Contract bid price is above the reward of ${definition.reward}.`);
    }
    if (
      typeof deliveryDays !== 'number' ||
      !Number.isInteger(deliveryDays) ||
      deliveryDays < 1 ||
      deliveryDays > definition.deadlineDays
    ) {
      throw new Error(
        `Contract bid deliveryDays must be a whole number from 1 to ${definition.deadlineDays}.`,
      );
    }
    cleanBids.push({ companyId, price, deliveryDays });
  }
  cleanBids.sort((a, b) => a.price - b.price || a.deliveryDays - b.deliveryDays || a.companyId - b.companyId);
  const winner = cleanBids[0]!;
  const losers = cleanBids.slice(1);
  const next = cloneState(state);
  if (day > next.day) next.day = day;
  const award: ContractAward = {
    contractId,
    companyId: winner.companyId,
    price: winner.price,
    deliveryDays: winner.deliveryDays,
    awardedDay: day,
    status: 'active',
    resolvedDay: null,
  };
  next.awards.push(award);
  return {
    state: next,
    contractId,
    award: { ...award },
    winner: { ...winner },
    losers: losers.map((bid) => ({ ...bid })),
  };
}

/** Complete or fail the active award of a contract on a game day. */
export function resolveContractAward(
  state: RivalMarketState,
  contractId: string,
  outcome: 'completed' | 'failed',
  day: number,
): { state: RivalMarketState; award: ContractAward } {
  if (!isRecord(state)) throw new Error('Market state is missing.');
  getContractDefinition(contractId);
  if (outcome !== 'completed' && outcome !== 'failed') {
    throw new Error(`Unknown contract outcome: ${String(outcome)}.`);
  }
  if (!isNonNegativeInt(day)) throw new Error('Contract resolution day must be a whole number that is zero or more.');
  const next = cloneState(state);
  const active = [...next.awards].reverse().find((award) => award.contractId === contractId && award.status === 'active');
  if (!active) throw new Error(`Contract ${contractId} has no active award.`);
  if (day < active.awardedDay) {
    throw new Error('Contract resolution day is before the award day.');
  }
  active.status = outcome;
  active.resolvedDay = day;
  if (day > next.day) next.day = day;
  return { state: next, award: { ...active } };
}

// --- Save / load ---

function validateAward(raw: unknown, companyIds: ReadonlySet<number>): ContractAward {
  if (!isRecord(raw)) throw new Error('Invalid market save: award must be an object.');
  if (typeof raw.contractId !== 'string' || raw.contractId.length === 0) {
    throw new Error('Invalid market save: award needs a contract id.');
  }
  getContractDefinition(raw.contractId);
  if (!isPositiveInt(raw.companyId) || !companyIds.has(raw.companyId)) {
    throw new Error('Invalid market save: award company is unknown.');
  }
  if (typeof raw.price !== 'number' || !Number.isFinite(raw.price) || raw.price < 0) {
    throw new Error('Invalid market save: award price is invalid.');
  }
  if (!isPositiveInt(raw.deliveryDays)) {
    throw new Error('Invalid market save: award deliveryDays is invalid.');
  }
  if (!isNonNegativeInt(raw.awardedDay)) {
    throw new Error('Invalid market save: award day is invalid.');
  }
  if (raw.status !== 'active' && raw.status !== 'completed' && raw.status !== 'failed') {
    throw new Error('Invalid market save: award status is invalid.');
  }
  if (raw.resolvedDay !== null && !isNonNegativeInt(raw.resolvedDay)) {
    throw new Error('Invalid market save: award resolvedDay is invalid.');
  }
  return {
    contractId: raw.contractId,
    companyId: raw.companyId,
    price: raw.price,
    deliveryDays: raw.deliveryDays,
    awardedDay: raw.awardedDay,
    status: raw.status,
    resolvedDay: raw.resolvedDay as number | null,
  };
}

/** Save the market as a plain JSON object with a version. */
export function saveRivalMarket(state: RivalMarketState): RivalMarketSave {
  if (!isRecord(state)) throw new Error('Cannot save market: state must be an object.');
  const clean = loadRivalMarket({
    version: RIVAL_MARKET_SAVE_VERSION,
    day: state.day,
    companies: state.companies,
    regions: state.regions,
    delivered: state.delivered,
    awards: state.awards,
  });
  return {
    version: RIVAL_MARKET_SAVE_VERSION,
    day: clean.day,
    companies: clean.companies.map((company) => ({ ...company })),
    regions: clean.regions.map((region) => ({ ...region })),
    delivered: cloneDelivered(clean.delivered),
    awards: clean.awards.map((award) => ({ ...award })),
  };
}

/** Load and validate a versioned market save. Returns fresh objects. */
export function loadRivalMarket(raw: unknown): RivalMarketState {
  if (!isRecord(raw)) throw new Error('Invalid market save: must be an object.');
  if (raw.version !== RIVAL_MARKET_SAVE_VERSION) {
    throw new Error(`Invalid market save: unsupported version ${String(raw.version)}.`);
  }
  if (!isNonNegativeInt(raw.day)) throw new Error('Invalid market save: day must be a non-negative whole number.');
  const companies = validateCompanies(raw.companies as MarketCompany[]);
  const regions = validateRegions(raw.regions as MarketRegion[]);
  const companyIds = new Set(companies.map((company) => company.id));
  const regionIds = new Set(regions.map((region) => region.id));
  if (!isRecord(raw.delivered)) throw new Error('Invalid market save: delivered must be an object.');
  const delivered: MarketDelivered = {};
  for (const [cargoId, regionMap] of Object.entries(raw.delivered)) {
    if (!CARGO_BY_ID.has(cargoId)) throw new Error(`Invalid market save: unknown cargo ${cargoId}.`);
    if (!isRecord(regionMap)) throw new Error('Invalid market save: delivered cargo bucket must be an object.');
    const cleanRegions: Record<string, Record<string, number>> = {};
    for (const [regionId, companyMap] of Object.entries(regionMap)) {
      if (!regionIds.has(regionId)) throw new Error(`Invalid market save: unknown region ${regionId}.`);
      if (!isRecord(companyMap)) throw new Error('Invalid market save: delivered region bucket must be an object.');
      const cleanCompanies: Record<string, number> = {};
      for (const [companyId, units] of Object.entries(companyMap)) {
        if (!companyIds.has(Number(companyId))) {
          throw new Error(`Invalid market save: unknown company ${companyId}.`);
        }
        if (!isPositiveInt(units)) {
          throw new Error('Invalid market save: delivered units must be a positive whole number.');
        }
        cleanCompanies[companyId] = units;
      }
      if (Object.keys(cleanCompanies).length > 0) cleanRegions[regionId] = cleanCompanies;
    }
    if (Object.keys(cleanRegions).length > 0) delivered[cargoId] = cleanRegions;
  }
  if (!Array.isArray(raw.awards)) throw new Error('Invalid market save: awards must be a list.');
  const awards = raw.awards.map((award) => validateAward(award, companyIds));
  return {
    version: RIVAL_MARKET_SAVE_VERSION,
    day: raw.day,
    companies,
    regions,
    delivered,
    awards,
  };
}

/** Cargo display name for a cargo id, or the id itself when unknown. */
export function marketCargoName(cargoId: string): string {
  return CARGO_BY_ID.has(cargoId) ? getCargo(cargoId).name : cargoId;
}
