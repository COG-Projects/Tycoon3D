import { SETTINGS } from '../../data/settings';
import { createCompanyLivery, validateCompanyLivery } from '../../data/vehicles/liveries';
import { createIndustryRuntimeMaps } from '../cargo/runtime';
import { createFleetState, syncFleetFromTruck } from '../fleet/state';
import { createLiveFleetRuntime, type LiveFleetRuntime } from '../fleet/liveTick';
import type { FleetState } from '../fleet/types';
import { generateIndustries } from '../industryGen';
import { normalizeSeed } from '../rng';
import { generateHeights } from '../terrain';
import { generateTowns } from '../townGen';
import type { GameState, TileCoord } from '../types';

export const SAVE_VERSION = 14;

export const NEIGHBORS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export function sameTile(a: TileCoord, b: TileCoord): boolean {
  return a.x === b.x && a.y === b.y;
}

// Shared mutable state for the simulation modules. The Simulation class is a thin facade over this.
export interface SimContext {
  state: GameState;
  // Goes up each time roads change. The renderer watches it to rebuild road meshes.
  roadVersion: number;
  // Goes up each time industries, depots or truck stops change.
  structureVersion: number;
  // Goes up each time the road graph or a building entry changes. Trucks replan on a new version.
  graphVersion: number;
  // Cached road component labels, rebuilt when graphVersion changes.
  compVersion: number;
  comps: Int32Array;
  // Runtime-only live fleet state (order machines, hub transfer world, visit records, rail
  // blocks and the rail path cache). It is never saved and starts empty when a state is loaded.
  fleet?: LiveFleetRuntime;
}

export function createSimContext(state: GameState): SimContext {
  return {
    state,
    roadVersion: 0,
    structureVersion: 0,
    graphVersion: 0,
    compVersion: -1,
    comps: new Int32Array(0),
    fleet: createLiveFleetRuntime(state),
  };
}

// Fleet fields on a new game state sync from the legacy truck when read. Core systems and the
// Simulation facade both work on this state shape, so the fleet mirror stays in step for both.
function attachFleet(state: GameState, fleet: FleetState, initialNextId: number): void {
  let syncing = false;
  let nextId = initialNextId;
  const sync = (): void => {
    if (syncing) return;
    syncing = true;
    try {
      syncFleetFromTruck(state);
    } finally {
      syncing = false;
    }
  };
  const field = <K extends 'vehicles' | 'routes' | 'groups' | 'unlocks'>(key: K) => ({
    enumerable: true,
    configurable: true,
    get() {
      sync();
      return fleet[key];
    },
    set(value: FleetState[K]) {
      fleet[key] = value;
    },
  });
  Object.defineProperties(state, {
    nextId: {
      enumerable: true,
      configurable: true,
      get() {
        sync();
        return nextId;
      },
      set(value: number) {
        nextId = value;
      },
    },
    vehicles: field('vehicles'),
    routes: field('routes'),
    groups: field('groups'),
    unlocks: field('unlocks'),
  });
}

export function createNewGameState(seed?: number): GameState {
  // Normalise every explicit seed through the shared RNG seed rule (unsigned 32-bit; NaN
  // and other non-finite values become 0). No seed still gives a fresh random seed.
  const raw = seed === undefined ? (Math.random() * 0xffffffff) >>> 0 : seed;
  const s = normalizeSeed(raw);
  const size = SETTINGS.mapSize;
  const heights = generateHeights(size, s);
  const industries = generateIndustries(heights, size, s);
  const industryTiles = industries.flatMap((ind) => ind.tiles);
  const firstTownId = industries.reduce((max, ind) => Math.max(max, ind.id), 0) + 1;
  const towns = generateTowns(heights, size, s, industryTiles, firstTownId);
  const nextId = firstTownId + towns.length;
  const runtime = createIndustryRuntimeMaps(industries);
  const fleet = createFleetState();
  const state: GameState = {
    version: SAVE_VERSION,
    seed: s,
    mapSize: size,
    heights,
    roads: new Array<boolean>(size * size).fill(false),
    money: SETTINGS.startingMoney,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId,
    industries,
    towns,
    depots: [],
    stations: [],
    truck: null,
    company: {
      id: 1,
      name: 'Tycoon Transport',
      cash: SETTINGS.startingMoney,
      debt: 0,
      stats: {},
      livery: createCompanyLivery('company_red'),
    },
    vehicles: fleet.vehicles,
    routes: fleet.routes,
    groups: fleet.groups,
    unlocks: fleet.unlocks,
    ledger: [],
    recipes: runtime.recipes,
    consumerDemand: runtime.consumerDemand,
    fleetViews: [],
  };
  attachFleet(state, fleet, nextId);
  return state;
}

export function loadSimState(ctx: SimContext, state: GameState): void {
  // Older or hand-edited saves without a valid typed livery fall back to company_red.
  if (state.company && !validateCompanyLivery(state.company.livery)) {
    state.company = { ...state.company, livery: createCompanyLivery('company_red') };
  }
  ctx.state = state;
  ctx.fleet = createLiveFleetRuntime(state);
  ctx.roadVersion++;
  ctx.structureVersion++;
  ctx.graphVersion++;
}
