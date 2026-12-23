import { describe, expect, test } from 'bun:test';
import {
  CONTRACT_DEFINITIONS,
  CONTRACT_GOALS,
  getContractDefinition,
  type ContractDefinition,
} from '../../src/data/economy/contracts';
import { CARGO_TYPES } from '../../src/data/cargoTypes';
import type { Orientation } from '../../src/data/orientation';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import { getIndustryType, type IndustryType } from '../../src/data/industries';
import { createActions } from '../../src/sim/core/actions';
import { addVehicle } from '../../src/sim/fleet/state';
import {
  acceptContract,
  acceptGameContract,
  advanceContracts,
  applyContractCompletions,
  applyContractEvents,
  cloneContractState,
  contractGoalLabel,
  createContractState,
  expireContracts,
  expireLiveContracts,
  getActiveContract,
  getGameContractState,
  isContractCompleted,
  isContractFailed,
  normalizeContractState,
  parseContractState,
  recordContractProgress,
  recordLiveContractDelivery,
  saveContractState,
  serializeContractState,
  type ContractState,
} from '../../src/sim/economy/contracts';
import { Simulation } from '../../src/sim/simulation';
import type { Route, RouteOrder } from '../../src/sim/routes/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';
import type { GameState, IndustryState, TileCoord } from '../../src/sim/types';
import { loadGame, saveGame } from '../../src/save';

function gameState(): GameState {
  return {
    day: 12,
    money: 1_000,
    nextId: 1,
    ledger: [],
    unlocks: createUnlockState(),
  } as unknown as GameState;
}

function installFakeStorage(): { restore(): void } {
  const store = new Map<string, string>();
  const storage = {
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    clear(): void {
      store.clear();
    },
    key(index: number): string | null {
      return [...store.keys()][index] ?? null;
    },
    get length(): number {
      return store.size;
    },
  };
  const holder = globalThis as { localStorage?: unknown };
  const previous = holder.localStorage;
  holder.localStorage = storage;
  return {
    restore(): void {
      holder.localStorage = previous;
    },
  };
}

interface StopSpot {
  stationTile: TileCoord;
  entry: TileCoord;
  orientation: Orientation;
  industry: IndustryState;
  type: IndustryType;
}

interface RoutePlan {
  producer: StopSpot;
  buyer: StopSpot;
  road: TileCoord[];
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findStopSpots(sim: Simulation): StopSpot[] {
  const spots: StopSpot[] = [];
  const seen = new Set<string>();
  for (const industry of sim.state.industries) {
    const type = getIndustryType(industry.typeId);
    for (const tile of industry.tiles) {
      for (const [dx, dy] of NEIGHBOURS) {
        const x = tile.x + dx;
        const y = tile.y + dy;
        if (!isFreeLand(sim, x, y)) continue;
        if (sim.adjacentIndustry(x, y)?.id !== industry.id) continue;
        const key = `${x},${y}`;
        if (seen.has(key)) continue;
        let orientation: Orientation | null = null;
        let entry: TileCoord | null = null;
        for (const candidate of [0, 1, 2, 3] as const) {
          const e = sim.entryTile({ x, y }, candidate);
          if (isFreeLand(sim, e.x, e.y)) {
            orientation = candidate;
            entry = e;
            break;
          }
        }
        if (orientation === null || !entry) continue;
        seen.add(key);
        spots.push({ stationTile: { x, y }, entry, orientation, industry, type });
      }
    }
  }
  return spots;
}

function buildFreeGrid(sim: Simulation): Uint8Array {
  const size = sim.size;
  const free = new Uint8Array(size * size);
  for (let i = 0; i < free.length; i++) {
    if (sim.state.heights[i] > 0) free[i] = 1;
  }
  for (const industry of sim.state.industries) {
    for (const tile of industry.tiles) free[tile.y * size + tile.x] = 0;
  }
  for (const town of sim.state.towns) {
    for (const building of town.buildings) free[building.tile.y * size + building.tile.x] = 0;
  }
  return free;
}

function findRoadPath(
  size: number,
  free: Uint8Array,
  from: TileCoord,
  to: TileCoord,
  blocked: Set<number>,
): TileCoord[] | null {
  const start = from.y * size + from.x;
  const goal = to.y * size + to.x;
  if (blocked.has(start) || blocked.has(goal)) return null;
  if (free[start] !== 1 || free[goal] !== 1) return null;
  const prev = new Int32Array(size * size).fill(-1);
  const queue = new Int32Array(size * size);
  let head = 0;
  let tail = 0;
  prev[start] = start;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === goal) break;
    const cx = cur % size;
    const cy = (cur / size) | 0;
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const ni = ny * size + nx;
      if (free[ni] !== 1 || blocked.has(ni) || prev[ni] !== -1) continue;
      prev[ni] = cur;
      queue[tail++] = ni;
    }
  }
  if (prev[goal] === -1) return null;
  const path: TileCoord[] = [];
  let cur = goal;
  for (;;) {
    path.push({ x: cur % size, y: (cur / size) | 0 });
    if (cur === start) break;
    cur = prev[cur];
  }
  return path.reverse();
}

// Find the shortest grain farm -> mill road route on one map seed. Seed 14 has a median
// ~53-tile farm->mill road across seeds 1..30, and seed 4 has a short 12-tile road.
function findGrainRoute(seed: number): { sim: Simulation; route: RoutePlan } {
  const sim = Simulation.newGame(seed);
  const spots = findStopSpots(sim);
  const size = sim.size;
  const free = buildFreeGrid(sim);
  let best: RoutePlan | null = null;
  for (const producer of spots) {
    if (producer.industry.typeId !== 'farm') continue;
    for (const buyer of spots) {
      if (buyer.industry.typeId !== 'mill') continue;
      const blocked = new Set<number>([
        producer.stationTile.y * size + producer.stationTile.x,
        buyer.stationTile.y * size + buyer.stationTile.x,
      ]);
      const road = findRoadPath(size, free, producer.entry, buyer.entry, blocked);
      if (!road) continue;
      if (!best || road.length < best.road.length) {
        best = { producer, buyer, road };
      }
    }
  }
  if (!best) throw new Error(`No reachable grain farm -> mill route found for seed ${seed}.`);
  return { sim, route: best };
}

describe('ECO-006 contracts and delivery goals', () => {
  test('contract definitions cover cargo, rail units and sea deliveries and fit the 2-second day', () => {
    expect(CONTRACT_DEFINITIONS.length).toBe(6);
    expect(new Set(CONTRACT_DEFINITIONS.map((contract) => contract.id)).size).toBe(6);
    const cargoIds = new Set(CARGO_TYPES.map((cargo) => cargo.id));
    for (const contract of CONTRACT_DEFINITIONS) {
      expect(contract.id).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(contract.name.trim().length).toBeGreaterThan(0);
      expect(contract.description.trim().length).toBeGreaterThan(0);
      expect(CONTRACT_GOALS).toContain(contract.goal);
      expect(contract.amount).toBeGreaterThan(0);
      expect(contract.deadlineDays).toBeGreaterThan(0);
      expect(contract.reward).toBeGreaterThan(0);
      if (contract.goal === 'cargo') {
        expect(contract.cargo).not.toBeNull();
        expect(cargoIds.has(contract.cargo as string)).toBe(true);
      } else {
        expect(contract.cargo).toBeNull();
      }
      expect(contract.unlock === null || contract.unlock.length > 0).toBe(true);
      // Deadlines stay inside a sane live window: 10 to 160 game days, which is 20 to 320
      // seconds at 1x because one game day is 2 seconds (20 ticks / 10 ticks per second).
      expect(contract.deadlineDays).toBeGreaterThanOrEqual(10);
      expect(contract.deadlineDays).toBeLessThanOrEqual(160);
    }
    expect(SETTINGS.ticksPerDay / SETTINGS.ticksPerSecond).toBe(2);

    expect(getContractDefinition('starter_contract')).toMatchObject({
      goal: 'cargo',
      cargo: 'grain',
      amount: 3,
      deadlineDays: 15,
      reward: 2_500,
      unlock: null,
    });
    expect(getContractDefinition('fuel_run')).toMatchObject({
      goal: 'cargo',
      cargo: 'fuel',
      amount: 80,
      deadlineDays: 150,
      reward: 6_000,
      unlock: 'fuel_tanker',
    });
    expect(getContractDefinition('chem_run')).toMatchObject({
      goal: 'cargo',
      cargo: 'chemicals',
      amount: 12,
      deadlineDays: 60,
      reward: 9_000,
      unlock: 'chem_tanker',
    });
    expect(getContractDefinition('clean_fuel')).toMatchObject({
      goal: 'cargo',
      cargo: 'fuel',
      amount: 24,
      deadlineDays: 90,
      reward: 14_000,
      unlock: 'e_tanker',
    });
    expect(getContractDefinition('rail_haul')).toMatchObject({
      goal: 'rail_units',
      cargo: null,
      amount: 40,
      deadlineDays: 30,
    });
    expect(getContractDefinition('sea_delivery')).toMatchObject({
      goal: 'sea_deliveries',
      cargo: null,
      amount: 5,
      deadlineDays: 30,
    });

    // Goals fit one of each industry on the standard map:
    // grow_grain 1.5/day, pump_oil 1.5/day -> refine_oil 0.75 batches/day -> 0.75 fuel + 0.75 chemicals/day.
    const dailySupply: Record<string, number> = { grain: 1.5, fuel: 0.75, chemicals: 0.75 };
    for (const contract of CONTRACT_DEFINITIONS) {
      if (contract.goal !== 'cargo' || contract.cargo === null) continue;
      const supply = dailySupply[contract.cargo];
      expect(supply).toBeDefined();
      // The goal must be reachable with slack inside one deadline at single-industry output.
      expect(contract.amount).toBeLessThan(supply * contract.deadlineDays);
    }
    // Rail goal fits two 20-unit wagon loads; sea goal fits five boat stops in 30 days.
    expect(getContractDefinition('rail_haul').amount).toBeLessThanOrEqual(40);
    expect(getContractDefinition('sea_delivery').amount).toBeLessThanOrEqual(10);

    // Starter goal fits one small-truck load and typical map travel: a small truck moves
    // 2.2 tiles/sec = 4.4 tiles/day, so 15 days at 1x covers 66 tiles one way. That beats
    // the median ~53-tile farm->mill road on the standard map (typical range 46-63 tiles).
    const starter = getContractDefinition('starter_contract');
    const truck = getTruckType(SETTINGS.defaultTruckTypeId);
    expect(starter.amount).toBeLessThanOrEqual(truck.capacity);
    expect(starter.amount / 1.5).toBeLessThanOrEqual(2);
    const oneWayReachTiles =
      starter.deadlineDays * (SETTINGS.ticksPerDay / SETTINGS.ticksPerSecond) * truck.speedTilesPerSec;
    expect(oneWayReachTiles).toBeGreaterThanOrEqual(63);

    // Compatibility pins from out-of-scope tests: ECO-010 needs fuel_run above 60 units,
    // RIV-004 pins the starter deadline into 12..15 days, fuel >= 15 and chemicals >= 10.
    expect(getContractDefinition('fuel_run').amount).toBeGreaterThan(60);
    expect(getContractDefinition('starter_contract').deadlineDays).toBeGreaterThanOrEqual(12);
    expect(getContractDefinition('starter_contract').deadlineDays).toBeLessThanOrEqual(15);
    expect(getContractDefinition('fuel_run').deadlineDays).toBeGreaterThanOrEqual(15);
    expect(getContractDefinition('chem_run').deadlineDays).toBeGreaterThanOrEqual(10);

    expect(() => getContractDefinition('missing')).toThrow('Unknown contract');
    expect(contractGoalLabel('cargo')).toBe('Deliver cargo');
    expect(contractGoalLabel('rail_units')).toBe('Rail units');
    expect(contractGoalLabel('sea_deliveries')).toBe('Sea deliveries');
  });

  test('accepts a contract and tracks cargo progress without changing the input state', () => {
    const empty = createContractState();
    const accepted = acceptContract(empty, 'fuel_run', 10);
    expect(empty.active).toEqual([]);
    expect(accepted.event).toEqual({ type: 'contract_accepted', contractId: 'fuel_run', day: 10, deadlineDay: 160 });
    expect(accepted.state.active).toEqual([{ id: 'fuel_run', acceptedDay: 10, deadlineDay: 160, delivered: 0 }]);
    expect(getActiveContract(accepted.state, 'fuel_run')).toEqual(accepted.state.active[0]);
    expect(getActiveContract(accepted.state, 'chem_run')).toBeNull();

    // Wrong cargo and other transport do not count.
    const wrong = recordContractProgress(accepted.state, { cargoId: 'chemicals', units: 50, transport: 'truck' }, 11);
    expect(wrong.events).toEqual([]);
    expect(wrong.state.active[0].delivered).toBe(0);

    // Matching cargo counts and caps at the contract amount.
    const partial = recordContractProgress(accepted.state, { cargoId: 'fuel', units: 70, transport: 'truck' }, 12);
    expect(partial.events).toEqual([
      { type: 'contract_progress', contractId: 'fuel_run', day: 12, delivered: 70, amount: 80 },
    ]);
    expect(partial.completed).toEqual([]);
    expect(partial.state.active[0].delivered).toBe(70);
    expect(accepted.state.active[0].delivered).toBe(0);

    const finish = recordContractProgress(partial.state, { cargoId: 'fuel', units: 80, transport: 'truck' }, 13);
    expect(finish.events).toEqual([
      { type: 'contract_progress', contractId: 'fuel_run', day: 13, delivered: 80, amount: 80 },
      { type: 'contract_completed', contractId: 'fuel_run', day: 13, reward: 6_000, unlock: 'fuel_tanker' },
    ]);
    expect(finish.completed).toEqual([{ contractId: 'fuel_run', reward: 6_000, unlock: 'fuel_tanker' }]);
    expect(finish.state.active).toEqual([]);
    expect(finish.state.completed).toEqual(['fuel_run']);
    expect(isContractCompleted(finish.state, 'fuel_run')).toBe(true);
    expect(isContractFailed(finish.state, 'fuel_run')).toBe(false);

    // A completed contract cannot be accepted again.
    expect(() => acceptContract(finish.state, 'fuel_run', 14)).toThrow('already completed');
  });

  test('completion pays the reward once and unlocks the contract and vehicle type', () => {
    const accepted = acceptContract(createContractState(), 'fuel_run', 1).state;
    const done = recordContractProgress(accepted, { cargoId: 'fuel', units: 120, transport: 'truck' }, 5);
    expect(done.completed).toEqual([{ contractId: 'fuel_run', reward: 6_000, unlock: 'fuel_tanker' }]);
    const game = gameState();
    applyContractEvents(game, done.events);
    expect(game.money).toBe(7_000);
    expect(game.ledger).toHaveLength(1);
    expect(game.ledger[0]).toMatchObject({
      id: 1,
      day: 12,
      category: 'contract_reward',
      amount: 6_000,
      refId: null,
      note: 'Contract reward: fuel_run',
    });
    expect(game.unlocks.completedContracts).toEqual(['fuel_run']);
    expect(game.unlocks.unlockedTypeIds).toEqual(['fuel_tanker']);

    // Applying the same completion again never pays a second ledger row.
    applyContractEvents(game, done.events);
    applyContractCompletions(game, done.completed);
    expect(game.money).toBe(7_000);
    expect(game.ledger).toHaveLength(1);
    expect(game.unlocks.completedContracts).toEqual(['fuel_run']);
    expect(game.unlocks.unlockedTypeIds).toEqual(['fuel_tanker']);

    // A contract with no unlock only adds the contract ID.
    const clean = acceptContract(createContractState(), 'rail_haul', 1).state;
    const cleanDone = recordContractProgress(clean, { units: 200, transport: 'train' }, 2);
    expect(cleanDone.completed).toEqual([{ contractId: 'rail_haul', reward: 5_000, unlock: null }]);
    const game2 = gameState();
    applyContractCompletions(game2, cleanDone.completed);
    expect(game2.money).toBe(6_000);
    expect(game2.ledger).toHaveLength(1);
    expect(game2.ledger[0]).toMatchObject({ category: 'contract_reward', amount: 5_000, note: 'Contract reward: rail_haul' });
    expect(game2.unlocks.completedContracts).toEqual(['rail_haul']);
    expect(game2.unlocks.unlockedTypeIds).toEqual([]);
  });

  test('mode-specific goals count rail units and sea deliveries', () => {
    let state: ContractState = createContractState();
    state = acceptContract(state, 'rail_haul', 0).state;
    state = acceptContract(state, 'sea_delivery', 0).state;

    // Truck units do not count for rail or sea goals.
    const truck = recordContractProgress(state, { cargoId: 'grain', units: 100, transport: 'truck' }, 1);
    expect(truck.events).toEqual([]);
    expect(truck.state.active.map((contract) => contract.delivered)).toEqual([0, 0]);

    // Train units count for rail_haul only.
    const rail = recordContractProgress(truck.state, { cargoId: 'grain', units: 20, transport: 'train' }, 2);
    expect(rail.events).toEqual([
      { type: 'contract_progress', contractId: 'rail_haul', day: 2, delivered: 20, amount: 40 },
    ]);
    expect(rail.state.active.find((contract) => contract.id === 'rail_haul')?.delivered).toBe(20);
    expect(rail.state.active.find((contract) => contract.id === 'sea_delivery')?.delivered).toBe(0);

    // Boat deliveries count one per event by default, or by the deliveries field.
    const sea = recordContractProgress(rail.state, { cargoId: 'goods', units: 30, transport: 'boat' }, 3);
    expect(sea.events).toEqual([
      { type: 'contract_progress', contractId: 'sea_delivery', day: 3, delivered: 1, amount: 5 },
    ]);
    const seaBatch = recordContractProgress(sea.state, { units: 0, transport: 'boat', deliveries: 4 }, 4);
    expect(seaBatch.completed).toEqual([{ contractId: 'sea_delivery', reward: 7_000, unlock: null }]);
    expect(seaBatch.state.active.map((contract) => contract.id)).toEqual(['rail_haul']);
    expect(seaBatch.state.completed).toEqual(['sea_delivery']);

    const railDone = recordContractProgress(seaBatch.state, { units: 20, transport: 'train' }, 5);
    expect(railDone.completed).toEqual([{ contractId: 'rail_haul', reward: 5_000, unlock: null }]);
    expect(railDone.state.completed).toEqual(['sea_delivery', 'rail_haul']);
    expect(railDone.state.active).toEqual([]);
  });

  test('expiry fails active contracts cleanly and failed contracts can be retried', () => {
    let state = acceptContract(createContractState(), 'starter_contract', 0).state;
    state = acceptContract(state, 'fuel_run', 5).state;

    // Still valid on the deadline day.
    const onDeadline = expireContracts(state, 15);
    expect(onDeadline.events).toEqual([]);
    expect(onDeadline.state.active).toHaveLength(2);

    // One day later the starter contract fails; the fuel run is still active.
    const expired = advanceContracts(state, 16);
    expect(expired.events).toEqual([{ type: 'contract_failed', contractId: 'starter_contract', day: 16 }]);
    expect(expired.state.active.map((contract) => contract.id)).toEqual(['fuel_run']);
    expect(expired.state.failed).toEqual(['starter_contract']);
    expect(expired.state.completed).toEqual([]);
    expect(isContractFailed(expired.state, 'starter_contract')).toBe(true);
    expect(isContractCompleted(expired.state, 'starter_contract')).toBe(false);

    // Expired contracts pay nothing and unlock nothing.
    const game = gameState();
    applyContractEvents(game, expired.events);
    expect(game.money).toBe(1_000);
    expect(game.ledger).toEqual([]);
    expect(game.unlocks.completedContracts).toEqual([]);
    expect(game.unlocks.unlockedTypeIds).toEqual([]);

    // A failed contract can be accepted again and leaves the failed list.
    const retry = acceptContract(expired.state, 'starter_contract', 20);
    expect(retry.state.failed).toEqual([]);
    expect(retry.state.active.map((contract) => contract.id)).toEqual(['fuel_run', 'starter_contract']);
    expect(retry.state.active.find((contract) => contract.id === 'starter_contract')).toMatchObject({
      acceptedDay: 20,
      deadlineDay: 35,
      delivered: 0,
    });

    // Both can fail together on a late day (fuel_run deadline is day 5 + 150 = 155).
    const allFailed = expireContracts(retry.state, 160);
    expect(allFailed.events.map((event) => event.type)).toEqual(['contract_failed', 'contract_failed']);
    expect(allFailed.state.active).toEqual([]);
    expect(allFailed.state.failed).toEqual(['fuel_run', 'starter_contract']);
  });

  test('saves, parses and normalizes contract state', () => {
    let state = acceptContract(createContractState(), 'fuel_run', 2).state;
    state = acceptContract(state, 'sea_delivery', 3).state;
    state = recordContractProgress(state, { cargoId: 'fuel', units: 45, transport: 'truck' }, 4).state;
    state = expireContracts(state, 40).state;

    const saved = saveContractState(state);
    expect(typeof saved).toBe('string');
    const parsed = parseContractState(saved);
    expect(parsed).toEqual(state);
    expect(parseContractState(JSON.parse(saved))).toEqual(state);
    expect(serializeContractState(state)).toEqual(state);
    expect(cloneContractState(state)).toEqual(state);
    expect(cloneContractState(state)).not.toBe(state);

    // Bad input becomes an empty state.
    expect(parseContractState('not json')).toEqual(createContractState());
    expect(parseContractState(null)).toEqual(createContractState());
    expect(parseContractState({ active: 'bad', completed: 5, failed: {} })).toEqual(createContractState());

    // Duplicates, bad rows and conflicting lists are cleaned.
    const messy = normalizeContractState({
      version: 99,
      active: [
        { id: 'fuel_run', acceptedDay: 1, deadlineDay: 21, delivered: 10 },
        { id: 'fuel_run', acceptedDay: 2, deadlineDay: 22, delivered: 20 },
        { id: 'bad_day', acceptedDay: -1, deadlineDay: 5, delivered: 0 },
        { id: 'bad_deadline', acceptedDay: 10, deadlineDay: 5, delivered: 0 },
        { id: 'bad_delivered', acceptedDay: 1, deadlineDay: 5, delivered: -2 },
        { id: 'done', acceptedDay: 1, deadlineDay: 5, delivered: 0 },
        { id: 'failed', acceptedDay: 1, deadlineDay: 5, delivered: 0 },
        { id: '', acceptedDay: 1, deadlineDay: 5, delivered: 0 },
        'nope',
      ],
      completed: ['done', 'done', '', 7],
      failed: ['failed', 'done', 'failed'],
    });
    expect(messy.version).toBe(1);
    expect(messy.active).toEqual([{ id: 'fuel_run', acceptedDay: 1, deadlineDay: 21, delivered: 10 }]);
    expect(messy.completed).toEqual(['done']);
    expect(messy.failed).toEqual(['failed']);

    // Custom definitions work with the same helpers.
    const custom: ContractDefinition[] = [
      { id: 'custom', name: 'Custom', description: 'Test', goal: 'cargo', cargo: 'mail', amount: 10, deadlineDays: 5, reward: 100, unlock: null },
    ];
    const customAccepted = acceptContract(createContractState(), 'custom', 0, custom);
    const customDone = recordContractProgress(customAccepted.state, { cargoId: 'mail', units: 10 }, 1, custom);
    expect(customDone.completed).toEqual([{ contractId: 'custom', reward: 100, unlock: null }]);
    expect(() => acceptContract(createContractState(), 'missing', 0, custom)).toThrow('Unknown contract');
    expect(() => acceptContract(createContractState(), 'fuel_run', -1)).toThrow('non-negative integer');
    expect(() => recordContractProgress(createContractState(), { units: -5 }, 0)).toThrow('non-negative finite');
    expect(() => expireContracts(createContractState(), 1.5)).toThrow('non-negative integer');
  });

  test('live game helpers accept offers, record deliveries and pay each reward once', () => {
    const state = gameState();
    state.day = 0;
    state.money = 5_000;

    // Reading a fresh state does not create a contracts field, and a delivery without any
    // active contract leaves the state untouched.
    expect(getGameContractState(state)).toEqual(createContractState());
    expect(state.contracts).toBeUndefined();
    const noContracts = recordLiveContractDelivery(state, {
      transport: 'truck',
      sales: [{ cargoId: 'grain', amount: 4 }],
      day: 0,
    });
    expect(noContracts.events).toEqual([]);
    expect(state.contracts).toBeUndefined();

    // A rejected acceptance leaves a fresh state untouched instead of creating contracts.
    const fresh = gameState();
    fresh.day = 0;
    expect(() => acceptGameContract(fresh, 'missing')).toThrow('Unknown contract');
    expect(fresh.contracts).toBeUndefined();

    const accepted = acceptGameContract(state, 'starter_contract');
    expect(accepted).toEqual({ type: 'contract_accepted', contractId: 'starter_contract', day: 0, deadlineDay: 15 });
    expect(state.contracts?.active).toEqual([
      { id: 'starter_contract', acceptedDay: 0, deadlineDay: 15, delivered: 0 },
    ]);
    expect(() => acceptGameContract(state, 'starter_contract')).toThrow('already active');
    expect(() => acceptGameContract(state, 'missing')).toThrow('Unknown contract');

    // Wrong cargo does not move the contract or the ledger.
    const wrong = recordLiveContractDelivery(state, {
      transport: 'truck',
      sales: [{ cargoId: 'fuel', amount: 10 }],
      day: 1,
    });
    expect(wrong.events).toEqual([]);
    expect(state.contracts?.active[0].delivered).toBe(0);
    expect(state.ledger).toHaveLength(0);

    // A partial sale advances progress; no reward is paid yet.
    const partial = recordLiveContractDelivery(state, {
      transport: 'truck',
      sales: [{ cargoId: 'grain', amount: 1 }],
      day: 2,
    });
    expect(partial.events).toEqual([
      { type: 'contract_progress', contractId: 'starter_contract', day: 2, delivered: 1, amount: 3 },
    ]);
    expect(partial.completed).toEqual([]);
    expect(state.contracts?.active[0].delivered).toBe(1);
    expect(state.money).toBe(5_000);
    expect(state.ledger).toHaveLength(0);

    // The sale that reaches the goal completes the contract: one ledger row, contract id added.
    const done = recordLiveContractDelivery(state, {
      transport: 'truck',
      sales: [{ cargoId: 'grain', amount: 3 }],
      day: 3,
    });
    expect(done.events).toEqual([
      { type: 'contract_progress', contractId: 'starter_contract', day: 3, delivered: 3, amount: 3 },
      { type: 'contract_completed', contractId: 'starter_contract', day: 3, reward: 2_500, unlock: null },
    ]);
    expect(done.completed).toEqual([{ contractId: 'starter_contract', reward: 2_500, unlock: null }]);
    expect(state.contracts?.active).toEqual([]);
    expect(state.contracts?.completed).toEqual(['starter_contract']);
    expect(state.unlocks.completedContracts).toEqual(['starter_contract']);
    expect(state.unlocks.unlockedTypeIds).toEqual([]);
    expect(state.money).toBe(7_500);
    expect(state.ledger).toHaveLength(1);
    expect(state.ledger[0]).toMatchObject({
      category: 'contract_reward',
      amount: 2_500,
      note: 'Contract reward: starter_contract',
    });

    // Later deliveries never progress or pay a completed contract again.
    const again = recordLiveContractDelivery(state, {
      transport: 'truck',
      sales: [{ cargoId: 'grain', amount: 40 }],
      day: 4,
    });
    expect(again.events).toEqual([]);
    expect(again.completed).toEqual([]);
    expect(state.ledger).toHaveLength(1);
    expect(state.money).toBe(7_500);

    // Cargo goals plus a vehicle unlock.
    acceptGameContract(state, 'fuel_run');
    const fuelDone = recordLiveContractDelivery(state, {
      transport: 'truck',
      sales: [{ cargoId: 'fuel', amount: 80 }],
      day: 5,
    });
    expect(fuelDone.completed).toEqual([{ contractId: 'fuel_run', reward: 6_000, unlock: 'fuel_tanker' }]);
    expect(state.unlocks.completedContracts).toEqual(['starter_contract', 'fuel_run']);
    expect(state.unlocks.unlockedTypeIds).toEqual(['fuel_tanker']);
    expect(state.money).toBe(13_500);
    expect(state.ledger.filter((entry) => entry.category === 'contract_reward')).toHaveLength(2);

    // Train rail units sum every cargo sold at the stop in one visit.
    acceptGameContract(state, 'rail_haul');
    const railDone = recordLiveContractDelivery(state, {
      transport: 'train',
      sales: [
        { cargoId: 'flour', amount: 25 },
        { cargoId: 'goods', amount: 15 },
      ],
      day: 6,
    });
    expect(railDone.completed).toEqual([{ contractId: 'rail_haul', reward: 5_000, unlock: null }]);
    expect(state.contracts?.completed).toEqual(['starter_contract', 'fuel_run', 'rail_haul']);

    // A boat visit counts one sea delivery even when it sells two cargo types.
    acceptGameContract(state, 'sea_delivery');
    const boat = recordLiveContractDelivery(state, {
      transport: 'boat',
      sales: [
        { cargoId: 'goods', amount: 20 },
        { cargoId: 'mail', amount: 10 },
      ],
      day: 7,
    });
    expect(boat.events).toEqual([
      { type: 'contract_progress', contractId: 'sea_delivery', day: 7, delivered: 1, amount: 5 },
    ]);
    expect(state.contracts?.active[0]).toMatchObject({ id: 'sea_delivery', delivered: 1 });

    // Empty sales and bad rows do not count as a delivery.
    const empty = recordLiveContractDelivery(state, { transport: 'boat', sales: [], day: 8 });
    expect(empty.events).toEqual([]);
    const junk = recordLiveContractDelivery(state, {
      transport: 'boat',
      sales: [
        { cargoId: 'bad cargo', amount: 5 },
        { cargoId: 'goods', amount: 0 },
        { cargoId: 'goods', amount: -3 },
      ],
      day: 9,
    });
    expect(junk.events).toEqual([]);
    expect(state.contracts?.active[0].delivered).toBe(1);

    // Four more boat stops finish sea_delivery.
    for (let i = 0; i < 4; i++) {
      recordLiveContractDelivery(state, {
        transport: 'boat',
        sales: [{ cargoId: 'goods', amount: 5 }],
        day: 10 + i,
      });
    }
    expect(state.contracts?.completed).toContain('sea_delivery');
    expect(state.contracts?.active).toEqual([]);
    expect(state.ledger.filter((entry) => entry.category === 'contract_reward')).toHaveLength(4);

    expect(() => recordLiveContractDelivery(state, null as never)).toThrow('delivery must be an object');
    expect(() => expireLiveContracts(state, 1.5)).toThrow('non-negative integer');
  });

  test('live expiry fails contracts on the day rollover and allows a retry', () => {
    const sim = Simulation.newGame(1);
    const moneyAtStart = sim.state.money;
    const ticksPerDay = SETTINGS.ticksPerDay;
    acceptGameContract(sim.state, 'starter_contract');

    // Day 15 is still the deadline day: 15 * 20 ticks have passed.
    for (let i = 0; i < 15 * ticksPerDay; i++) sim.tick();
    expect(sim.state.day).toBe(15);
    expect(sim.state.contracts?.active.map((contract) => contract.id)).toEqual(['starter_contract']);
    expect(sim.state.contracts?.failed).toEqual([]);

    // The next day rollover expires the contract; nothing is paid or unlocked.
    for (let i = 0; i < ticksPerDay; i++) sim.tick();
    expect(sim.state.day).toBe(16);
    expect(sim.state.contracts?.active).toEqual([]);
    expect(sim.state.contracts?.failed).toEqual(['starter_contract']);
    expect(sim.state.contracts?.completed).toEqual([]);
    expect(sim.state.ledger.filter((entry) => entry.category === 'contract_reward')).toHaveLength(0);
    expect(sim.state.money).toBe(moneyAtStart);
    expect(sim.state.unlocks.completedContracts).toEqual([]);

    // Retrying on the live day starts a fresh window with no failed marker.
    const retry = acceptGameContract(sim.state, 'starter_contract');
    expect(retry).toEqual({ type: 'contract_accepted', contractId: 'starter_contract', day: 16, deadlineDay: 31 });
    expect(sim.state.contracts?.failed).toEqual([]);
    expect(sim.state.contracts?.active).toEqual([
      { id: 'starter_contract', acceptedDay: 16, deadlineDay: 31, delivered: 0 },
    ]);

    // Contract state survives a real save/load round-trip as an extra root field.
    const storage = installFakeStorage();
    try {
      recordLiveContractDelivery(sim.state, {
        transport: 'truck',
        sales: [{ cargoId: 'grain', amount: 2 }],
        day: 16,
      });
      expect(saveGame(sim.state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.contracts).toEqual(sim.state.contracts);
      expect(loaded.state.contracts?.active[0]).toMatchObject({ id: 'starter_contract', delivered: 2 });
    } finally {
      storage.restore();
    }
  });

  test('a real live truck delivery completes the starter contract on a median road', () => {
    const seed = 14;
    const { sim, route } = findGrainRoute(seed);
    sim.state.money = 1_000_000;
    // A typical map road, not a best-case short route: ~53 tiles farm -> mill.
    expect(route.road.length).toBeGreaterThanOrEqual(45);
    expect(route.road.length).toBeLessThanOrEqual(60);

    const actions = createActions(sim);
    const producerStop = actions.buildStation(
      route.producer.stationTile.x,
      route.producer.stationTile.y,
      route.producer.orientation,
    );
    expect(producerStop.ok, `${producerStop.error ?? 'producer stop'} (seed ${seed})`).toBe(true);
    const buyerStop = actions.buildStation(
      route.buyer.stationTile.x,
      route.buyer.stationTile.y,
      route.buyer.orientation,
    );
    expect(buyerStop.ok, `${buyerStop.error ?? 'buyer stop'} (seed ${seed})`).toBe(true);
    for (const tile of route.road) {
      const built = actions.buildRoad(tile.x, tile.y);
      expect(built.ok, `road at (${tile.x},${tile.y}): ${built.error ?? ''}`).toBe(true);
    }
    const producer = sim.stationAt(route.producer.stationTile.x, route.producer.stationTile.y);
    const buyer = sim.stationAt(route.buyer.stationTile.x, route.buyer.stationTile.y);
    if (!producer || !buyer) throw new Error('Stations were not built for the starter contract route.');

    const routeId = sim.state.nextId++;
    const orders: RouteOrder[] = [
      {
        id: sim.state.nextId++,
        stopId: producer.id,
        tile: { ...producer.tile },
        load: 'full',
        status: 'active',
        ghostTicks: 0,
        waitTicks: 0,
        cargoId: null,
      },
      {
        id: sim.state.nextId++,
        stopId: buyer.id,
        tile: { ...buyer.tile },
        load: 'noLoad',
        status: 'active',
        ghostTicks: 0,
        waitTicks: 0,
        cargoId: null,
      },
    ];
    const routeDef: Route = {
      id: routeId,
      name: 'Starter grain run',
      transport: 'truck',
      orders,
      groupId: null,
    };
    sim.state.routes.push(routeDef);
    const truck = addVehicle(
      sim.fleet,
      {
        name: 'Starter Truck',
        transport: 'truck',
        typeId: SETTINGS.defaultTruckTypeId,
        routeId,
        tile: { x: route.producer.entry.x, y: route.producer.entry.y },
      },
      () => sim.state.nextId++,
    );

    acceptGameContract(sim.state, 'starter_contract');
    expect(sim.state.contracts?.active[0]).toMatchObject({ id: 'starter_contract', deadlineDay: 15, delivered: 0 });

    let completedTick = 0;
    for (let tick = 1; tick <= 320; tick++) {
      sim.tick();
      if (sim.state.contracts?.completed.includes('starter_contract')) {
        completedTick = tick;
        break;
      }
    }
    expect(completedTick).toBeGreaterThan(0);
    // The live run finishes on day 11 on seed 14, before the day-15 deadline and day-16 expiry.
    expect(sim.state.day).toBeLessThanOrEqual(14);
    expect(sim.state.contracts?.active).toEqual([]);
    expect(sim.state.contracts?.failed).toEqual([]);
    expect(sim.state.contracts?.completed).toEqual(['starter_contract']);
    expect(sim.state.unlocks.completedContracts).toEqual(['starter_contract']);

    const rewardRows = sim.state.ledger.filter((entry) => entry.category === 'contract_reward');
    expect(rewardRows).toHaveLength(1);
    expect(rewardRows[0]).toMatchObject({
      category: 'contract_reward',
      amount: 2_500,
      note: 'Contract reward: starter_contract',
    });
    const deliveryRows = sim.state.ledger.filter(
      (entry) => entry.category === 'delivery' && entry.refId === truck.id,
    );
    expect(deliveryRows.length).toBeGreaterThanOrEqual(1);
  });

  test('the legacy single-truck delivery path also completes the starter contract', () => {
    const seed = 4;
    const { sim, route } = findGrainRoute(seed);
    sim.state.money = 1_000_000;
    expect(route.road.length).toBeGreaterThanOrEqual(8);
    expect(route.road.length).toBeLessThanOrEqual(20);

    const actions = createActions(sim);
    const producerStop = actions.buildStation(
      route.producer.stationTile.x,
      route.producer.stationTile.y,
      route.producer.orientation,
    );
    expect(producerStop.ok, producerStop.error ?? 'producer stop').toBe(true);
    const buyerStop = actions.buildStation(
      route.buyer.stationTile.x,
      route.buyer.stationTile.y,
      route.buyer.orientation,
    );
    expect(buyerStop.ok, buyerStop.error ?? 'buyer stop').toBe(true);
    for (const tile of route.road) {
      const built = actions.buildRoad(tile.x, tile.y);
      expect(built.ok, `road at (${tile.x},${tile.y}): ${built.error ?? ''}`).toBe(true);
    }
    const bought = actions.buyTruck(route.producer.entry.x, route.producer.entry.y);
    expect(bought.ok, bought.error ?? 'buy truck').toBe(true);
    expect(sim.state.truck).not.toBeNull();
    expect(sim.state.vehicles).toHaveLength(1);
    const producerOrder = actions.addOrderAt(route.producer.stationTile.x, route.producer.stationTile.y);
    expect(producerOrder.ok, producerOrder.error ?? 'producer order').toBe(true);
    const buyerOrder = actions.addOrderAt(route.buyer.stationTile.x, route.buyer.stationTile.y);
    expect(buyerOrder.ok, buyerOrder.error ?? 'buyer order').toBe(true);

    acceptGameContract(sim.state, 'starter_contract');
    let completedTick = 0;
    for (let tick = 1; tick <= 320; tick++) {
      sim.tick();
      if (sim.state.contracts?.completed.includes('starter_contract')) {
        completedTick = tick;
        break;
      }
    }
    expect(completedTick).toBeGreaterThan(0);
    expect(sim.state.day).toBeLessThanOrEqual(14);
    expect(sim.state.contracts?.active).toEqual([]);
    expect(sim.state.contracts?.failed).toEqual([]);
    expect(sim.state.contracts?.completed).toEqual(['starter_contract']);
    expect(sim.state.unlocks.completedContracts).toEqual(['starter_contract']);
    const rewardRows = sim.state.ledger.filter((entry) => entry.category === 'contract_reward');
    expect(rewardRows).toHaveLength(1);
    expect(rewardRows[0]).toMatchObject({
      category: 'contract_reward',
      amount: 2_500,
      note: 'Contract reward: starter_contract',
    });
  });
});
