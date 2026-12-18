import { describe, expect, test } from 'bun:test';
import { getCargo } from '../../src/data/cargo/catalog';
import { getIndustryType } from '../../src/data/industries';
import { getIndustry } from '../../src/data/industries/catalog';
import { getOrientation, type Orientation } from '../../src/data/orientation';
import { SETTINGS } from '../../src/data/settings';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import {
  consumerUnmetDemand,
  consumerDemandPerTick,
  type ConsumerDemandState,
} from '../../src/sim/cargo/consumerDemand';
import { PROGRESS_PER_BATCH, type RecipeRuntimeState } from '../../src/sim/cargo/recipes';
import { recordRuntimeDelivery } from '../../src/sim/cargo/runtime';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState, IndustryState, StationState, TileCoord, TruckState } from '../../src/sim/types';

const SEED = 2024;
const CURRENT_KEY = 'tycoon3d.save.v12';

interface MemoryStorage {
  restore: () => void;
  store: Map<string, string>;
}

function installMemoryStorage(): MemoryStorage {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
  return {
    store,
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

interface StopSetup {
  stationTile: TileCoord;
  entryTile: TileCoord;
  orientation: Orientation;
  station: StationState;
  truck: TruckState;
}

// Build a truck stop next to one industry, a road on its entry tile and a truck on that road.
function setupStop(sim: Simulation, industry: IndustryState): StopSetup {
  const candidates: TileCoord[] = [];
  for (const tile of industry.tiles) {
    for (const [dx, dy] of NEIGHBOURS) {
      const x = tile.x + dx;
      const y = tile.y + dy;
      if (!isFreeLand(sim, x, y)) continue;
      if (candidates.some((c) => c.x === x && c.y === y)) continue;
      if (sim.adjacentIndustry(x, y)?.id !== industry.id) continue;
      candidates.push({ x, y });
    }
  }
  candidates.sort((a, b) => a.y - b.y || a.x - b.x);

  for (const stationTile of candidates) {
    for (const orientation of [0, 1, 2, 3] as const) {
      const direction = getOrientation(orientation);
      const ex = stationTile.x + direction.dx;
      const ey = stationTile.y + direction.dy;
      if (!isFreeLand(sim, ex, ey)) continue;
      const entryTile = { x: ex, y: ey };
      const stationResult = sim.buildStation(stationTile.x, stationTile.y, orientation);
      if (!stationResult.ok) throw new Error(`buildStation failed: ${stationResult.error}`);
      const roadResult = sim.buildRoad(entryTile.x, entryTile.y);
      if (!roadResult.ok) throw new Error(`buildRoad failed: ${roadResult.error}`);
      const truckResult = sim.buyTruck(entryTile.x, entryTile.y);
      if (!truckResult.ok) throw new Error(`buyTruck failed: ${truckResult.error}`);
      const station = sim.stationAt(stationTile.x, stationTile.y);
      const truck = sim.state.truck;
      if (!station || !truck) throw new Error('Stop setup did not create a station and truck');
      return { stationTile, entryTile, orientation, station, truck };
    }
  }
  throw new Error(`No free stop spot next to ${industry.typeId}`);
}

function liveIndustry(sim: Simulation, typeId: string): IndustryState {
  const ind = sim.state.industries.find((v) => v.typeId === typeId);
  if (!ind) throw new Error(`No ${typeId} industry in the live game state`);
  return ind;
}

function isWholePositive(value: number | undefined): boolean {
  return value === undefined || (Number.isInteger(value) && value > 0);
}

describe('CRG-021 new game runtime state', () => {
  test('initializes recipe and consumer demand state for every live industry and validates', () => {
    expect(SAVE_VERSION).toBe(12);
    const state = Simulation.newGame(SEED).state;
    expect(state.version).toBe(12);
    expect(state.industries.length).toBe(24);

    let recipeCount = 0;
    let demandCount = 0;
    for (const ind of state.industries) {
      const def = getIndustry(ind.typeId);
      const live = getIndustryType(ind.typeId);
      if (def.kind === 'consumer') {
        demandCount++;
        expect(state.recipes[ind.typeId]).toBeUndefined();
        const demand = state.consumerDemand[ind.typeId];
        expect(demand).toBeDefined();
        if (!demand) continue;
        expect(demand.industryId).toBe(ind.typeId);
        expect(Object.keys(demand.progress).sort()).toEqual([...def.recipeIds].sort());
        for (const recipeId of def.recipeIds) expect(demand.progress[recipeId]).toBe(0);
        expect(demand.stock).toEqual({});
        expect(demand.consumed).toEqual({});
        expect(demand.delivered).toEqual({});
        expect(demand.demanded).toEqual({});
      } else {
        recipeCount++;
        expect(state.consumerDemand[ind.typeId]).toBeUndefined();
        const recipe = state.recipes[ind.typeId];
        expect(recipe).toBeDefined();
        if (!recipe) continue;
        expect(recipe.industryId).toBe(ind.typeId);
        expect(Object.keys(recipe.progress).sort()).toEqual([...def.recipeIds].sort());
        for (const recipeId of def.recipeIds) expect(recipe.progress[recipeId]).toBe(0);
        for (const [cargoId, amount] of Object.entries(recipe.stock)) {
          expect(getCargo(cargoId).id).toBe(cargoId);
          expect(isWholePositive(amount)).toBe(true);
          expect(amount).toBeLessThanOrEqual(Math.max(def.storage.inputCap, def.storage.outputCap));
        }
        // Legacy stock is mapped to whole units in the runtime state.
        if (live.outputCargoId) {
          const expectedOutput = Math.floor(ind.stock + 1e-9);
          expect(recipe.stock[live.outputCargoId] ?? 0).toBe(expectedOutput);
        }
        if (live.inputCargoId) {
          const expectedInput = Math.floor(ind.inputStock + 1e-9);
          expect(recipe.stock[live.inputCargoId] ?? 0).toBe(expectedInput);
        }
      }
    }
    expect(recipeCount).toBe(17);
    expect(demandCount).toBe(7);
    expect(Object.keys(state.recipes).length).toBe(recipeCount);
    expect(Object.keys(state.consumerDemand).length).toBe(demandCount);

    // New game and JSON-cloned state validate as v9.
    expect(validateGameState(state)).not.toBeNull();
    expect(validateGameState(JSON.parse(JSON.stringify(state)))).not.toBeNull();

    // Spot checks: farm starts with 3 grain, mill starts with 1 flour and 3 grain,
    // refinery starts with 3 crude oil and no fractional fuel.
    expect(state.recipes.farm.stock).toEqual({ grain: 3 });
    expect(state.recipes.mill.stock).toEqual({ flour: 1, grain: 3 });
    expect(state.recipes.refinery.stock).toEqual({ crude_oil: 3 });
  });
});

describe('CRG-021 deterministic ticking, production and by-products', () => {
  test('ticks recipes and consumer demand deterministically with whole-unit stock and fixed-point progress', () => {
    const a = Simulation.newGame(SEED);
    const b = Simulation.newGame(SEED);
    const farmBefore = a.state.recipes.farm.stock.grain ?? 0;
    const millBefore = { ...a.state.recipes.mill.stock };
    const postBefore = { ...a.state.recipes.post_office.stock };
    const marketDemandBefore = a.state.consumerDemand.market.demanded.bread ?? 0;

    for (let i = 0; i < 60; i++) {
      a.tick();
      b.tick();
    }
    expect(a.state).toEqual(b.state);

    // Producers and processors advance through the recipe engine.
    const farm = a.state.recipes.farm;
    expect(farm.stock.grain ?? 0).toBeGreaterThan(farmBefore);
    expect(isWholePositive(farm.stock.grain)).toBe(true);
    expect(farm.progress.grow_grain).toBeGreaterThanOrEqual(0);
    expect(farm.progress.grow_grain).toBeLessThanOrEqual(PROGRESS_PER_BATCH);

    const mill = a.state.recipes.mill;
    expect((mill.stock.flour ?? 0) + (mill.stock.grain ?? 0)).toBeGreaterThanOrEqual(
      (millBefore.flour ?? 0) + (millBefore.grain ?? 0),
    );
    expect(isWholePositive(mill.stock.flour)).toBe(true);
    expect(isWholePositive(mill.stock.grain)).toBe(true);

    // Refinery runs its multi-input recipe and makes fuel plus the chemicals by-product.
    const refinery = a.state.recipes.refinery;
    expect(refinery.stock.fuel ?? 0).toBeGreaterThan(0);
    expect(refinery.stock.chemicals ?? 0).toBeGreaterThan(0);
    expect(refinery.progress.refine_oil).toBe(PROGRESS_PER_BATCH);
    expect(isWholePositive(refinery.stock.crude_oil)).toBe(true);

    // Post office recipe makes both mail and parcels.
    const post = a.state.recipes.post_office;
    expect(post.stock.mail ?? 0).toBeGreaterThan(postBefore.mail ?? 0);
    expect(post.stock.parcels ?? 0).toBeGreaterThan(postBefore.parcels ?? 0);

    // Consumer demand accrues fixed-point demand for every market recipe.
    const market = a.state.consumerDemand.market;
    expect((market.demanded.bread ?? 0) - marketDemandBefore).toBe(
      3 * SETTINGS.ticksPerDay * consumerDemandPerTick('market').bread,
    );
    expect(market.demanded.goods).toBeGreaterThan(0);
    expect(market.demanded.machinery).toBeGreaterThan(0);
    for (const recipeId of Object.keys(market.progress)) {
      expect(Number.isInteger(market.progress[recipeId])).toBe(true);
      expect(market.progress[recipeId]).toBeGreaterThan(0);
      expect(market.progress[recipeId]).toBeLessThanOrEqual(PROGRESS_PER_BATCH);
    }
    // With no deliveries every consumer recipe pauses at one full batch of progress.
    expect(market.progress.sell_bread).toBe(PROGRESS_PER_BATCH);
    expect(consumerUnmetDemand(market).bread).toBeGreaterThan(0);
    expect(validateGameState(JSON.parse(JSON.stringify(a.state)))).not.toBeNull();
  });

  test('works in production chains: delivery feeds recipes, consumers consume, caps reject extras', () => {
    // Truck delivery into a processor feeds its recipe runtime state.
    const sim = Simulation.newGame(SEED);
    const millInd = liveIndustry(sim, 'mill');
    const millStop = setupStop(sim, millInd);
    const grainBefore = sim.state.recipes.mill.stock.grain ?? 0;
    const flourBefore = sim.state.recipes.mill.stock.flour ?? 0;
    millStop.truck.cargo = { typeId: 'grain', amount: 2 };
    expect(sim.addOrderAt(millStop.stationTile.x, millStop.stationTile.y).ok).toBe(true);
    expect(millStop.truck.trips).toBe(1);
    expect(sim.state.recipes.mill.stock.grain).toBe(grainBefore + 2);
    for (let i = 0; i < SETTINGS.ticksPerDay; i++) sim.tick();
    expect(sim.state.recipes.mill.stock.grain).toBeLessThan(grainBefore + 2);
    expect(sim.state.recipes.mill.stock.flour ?? 0).toBeGreaterThan(flourBefore);

    // Multi-input recipe: steel mill needs iron ore and stone; secondary input truck delivery
    // unloads and pays through the recipe engine.
    const steelSim = Simulation.newGame(SEED);
    const steelIndustry = liveIndustry(steelSim, 'steel_mill');
    const steelStop = setupStop(steelSim, steelIndustry);
    const steelBefore = { ...steelSim.state.recipes.steel_mill.stock };
    const steelMoneyBefore = steelSim.state.money;
    steelStop.truck.cargo = { typeId: 'stone', amount: 2 };
    expect(steelSim.addOrderAt(steelStop.stationTile.x, steelStop.stationTile.y).ok).toBe(true);
    expect(steelStop.truck.trips).toBe(1);
    expect(steelSim.state.money).toBeGreaterThan(steelMoneyBefore);
    expect(steelStop.truck.cargo).toBeNull();
    expect(steelSim.state.recipes.steel_mill.stock.stone).toBe(2);
    for (let i = 0; i < SETTINGS.ticksPerDay; i++) steelSim.tick();
    const steelAfter = steelSim.state.recipes.steel_mill.stock;
    expect(steelAfter.steel ?? 0).toBeGreaterThan(steelBefore.steel ?? 0);
    expect(steelAfter.stone).toBe(1);
    expect(steelAfter.iron_ore ?? 0).toBeLessThan(steelBefore.iron_ore ?? 0);

    // A by-product cargo can be hauled to the next processor, which turns it into medicine.
    const chainSim = Simulation.newGame(SEED);
    for (let i = 0; i < 60; i++) chainSim.tick();
    const chemicals = chainSim.state.recipes.refinery.stock.chemicals ?? 0;
    expect(chemicals).toBeGreaterThan(0);
    expect(chainSim.state.recipes.refinery.stock.chemicals).toBeGreaterThanOrEqual(1);
    const plant = liveIndustry(chainSim, 'chemical_plant');
    const plantStop = setupStop(chainSim, plant);
    const plantChemBefore = chainSim.state.recipes.chemical_plant.stock.chemicals ?? 0;
    const medicineBefore = chainSim.state.recipes.chemical_plant.stock.medicine ?? 0;
    plantStop.truck.cargo = { typeId: 'chemicals', amount: 1 };
    expect(chainSim.addOrderAt(plantStop.stationTile.x, plantStop.stationTile.y).ok).toBe(true);
    expect(plantStop.truck.trips).toBe(1);
    expect(chainSim.state.recipes.chemical_plant.stock.chemicals).toBe(plantChemBefore + 1);
    for (let i = 0; i < 60; i++) chainSim.tick();
    expect(chainSim.state.recipes.chemical_plant.stock.medicine ?? 0).toBeGreaterThan(
      medicineBefore,
    );

    // Consumer delivery: truck delivery fills demand stock, then demand ticks consume it.
    const marketSim = Simulation.newGame(SEED);
    const marketInd = liveIndustry(marketSim, 'market');
    const marketStop = setupStop(marketSim, marketInd);
    marketStop.truck.cargo = { typeId: 'bread', amount: 2 };
    expect(marketSim.addOrderAt(marketStop.stationTile.x, marketStop.stationTile.y).ok).toBe(true);
    expect(marketStop.truck.trips).toBe(1);
    const marketDemand = marketSim.state.consumerDemand.market;
    expect(marketDemand.delivered.bread).toBe(2);
    expect(marketDemand.stock.bread).toBe(2);
    // Demand accrues per tick; a delivered stock covers it as batches become due.
    for (let i = 0; i < 5; i++) marketSim.tick();
    const perTickBread = consumerDemandPerTick('market').bread ?? 0;
    expect(perTickBread).toBeGreaterThan(0);
    expect(consumerUnmetDemand(marketDemand).bread).toBe(5 * perTickBread);
    expect(marketDemand.consumed.bread).toBeUndefined();
    expect(marketDemand.stock.bread).toBe(2);
    for (let i = 0; i < SETTINGS.ticksPerDay - 5; i++) marketSim.tick();
    expect(marketDemand.consumed.bread).toBe(2);
    expect(marketDemand.stock.bread).toBeUndefined();
    expect(consumerUnmetDemand(marketDemand).bread ?? 0).toBe(0);

    // Consumer secondary recipe input: goods delivery to the market is accepted and paid.
    const goodsSim = Simulation.newGame(SEED);
    const goodsMarket = liveIndustry(goodsSim, 'market');
    const goodsStop = setupStop(goodsSim, goodsMarket);
    goodsStop.truck.cargo = { typeId: 'goods', amount: 2 };
    expect(goodsSim.addOrderAt(goodsStop.stationTile.x, goodsStop.stationTile.y).ok).toBe(true);
    expect(goodsStop.truck.trips).toBe(1);
    expect(goodsStop.truck.cargo).toBeNull();
    expect(goodsSim.state.consumerDemand.market.delivered.goods).toBe(2);
    expect(goodsSim.state.consumerDemand.market.stock.goods).toBe(2);

    // Consumer stock cap: whole units over the cap are rejected and stay out of stock.
    const capSim = Simulation.newGame(SEED);
    expect(recordRuntimeDelivery(capSim.state, 'market', 'bread', 7)).toEqual({
      accepted: 7,
      rejected: 0,
    });
    expect(recordRuntimeDelivery(capSim.state, 'market', 'bread', 5)).toEqual({
      accepted: 3,
      rejected: 2,
    });
    expect(recordRuntimeDelivery(capSim.state, 'market', 'bread', 1)).toEqual({
      accepted: 0,
      rejected: 1,
    });
    expect(capSim.state.consumerDemand.market.stock.bread).toBe(10);
    expect(capSim.state.consumerDemand.market.delivered.bread).toBe(10);
    expect(recordRuntimeDelivery(capSim.state, 'market', 'coal', 1)).toEqual({
      accepted: 0,
      rejected: 1,
    });
  });
});

describe('CRG-021 save v9, migration and validation', () => {
  test('save and load round-trip recipe and demand state under the v9 key', () => {
    const storage = installMemoryStorage();
    try {
      expect(CURRENT_KEY).toBe(`tycoon3d.save.v${SAVE_VERSION}`);
      const sim = Simulation.newGame(SEED);
      const marketInd = liveIndustry(sim, 'market');
      const marketStop = setupStop(sim, marketInd);
      marketStop.truck.cargo = { typeId: 'bread', amount: 2 };
      expect(sim.addOrderAt(marketStop.stationTile.x, marketStop.stationTile.y).ok).toBe(true);
      for (let i = 0; i < 25; i++) sim.tick();
      expect(sim.state.recipes.refinery.stock.chemicals ?? 0).toBeGreaterThanOrEqual(0);
      expect(sim.state.consumerDemand.market.consumed.bread ?? 0).toBeGreaterThanOrEqual(1);
      const snapshot = JSON.parse(JSON.stringify(sim.state)) as GameState;

      expect(saveGame(sim.state).ok).toBe(true);
      expect(storage.store.has(CURRENT_KEY)).toBe(true);
      expect(hasSave()).toBe(true);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(12);
      expect(loaded.state).toEqual(snapshot);
      expect(loaded.state.recipes).toEqual(snapshot.recipes);
      expect(loaded.state.consumerDemand).toEqual(snapshot.consumerDemand);

      // A restored simulation keeps ticking in step and runtime state stays deterministic.
      const restored = Simulation.newGame(SEED);
      restored.loadState(loaded.state);
      for (let i = 0; i < 20; i++) {
        sim.tick();
        restored.tick();
      }
      expect(restored.state).toEqual(sim.state);
      expect(validateGameState(JSON.parse(JSON.stringify(sim.state)))).not.toBeNull();
    } finally {
      storage.restore();
    }
  });

  test('v8 and older saves migrate to v9 with runtime state initialized from legacy stocks', () => {
    const fresh = Simulation.newGame(SEED).state;
    const clone = () => JSON.parse(JSON.stringify(fresh)) as Record<string, unknown>;

    // v8 save has no runtime maps.
    const v8 = clone();
    delete v8.recipes;
    delete v8.consumerDemand;
    v8.version = 8;
    const migrated = validateGameState(v8);
    expect(migrated).not.toBeNull();
    if (!migrated) return;
    expect(migrated.version).toBe(12);
    expect(migrated.industries).toEqual(fresh.industries);
    expect(Object.keys(migrated.recipes).length).toBe(17);
    expect(Object.keys(migrated.consumerDemand).length).toBe(7);
    expect(migrated.recipes.mill.stock).toEqual({ flour: 1, grain: 3 });
    expect(migrated.recipes.refinery.stock).toEqual({ crude_oil: 3 });
    expect(validateGameState(migrated)).not.toBeNull();

    // Same v8 save always gives the same runtime state.
    const again = validateGameState(v8);
    expect(again).not.toBeNull();
    if (again) {
      expect(again.recipes).toEqual(migrated.recipes);
      expect(again.consumerDemand).toEqual(migrated.consumerDemand);
    }

    // v8 save under the legacy key loads through loadGame and is copied to the v9 key.
    const storage = installMemoryStorage();
    try {
      storage.store.set('tycoon3d.save.v8', JSON.stringify(v8));
      expect(hasSave()).toBe(true);
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.state.version).toBe(12);
        expect(loaded.state.recipes).toEqual(migrated.recipes);
        expect(loaded.state.consumerDemand).toEqual(migrated.consumerDemand);
        expect(storage.store.has(CURRENT_KEY)).toBe(true);
      }
    } finally {
      storage.restore();
    }

    // Older v7, v6 and v5 saves also reach v9 and gain runtime maps.
    const v7 = clone();
    delete v7.recipes;
    delete v7.consumerDemand;
    delete v7.company;
    delete v7.vehicles;
    delete v7.routes;
    delete v7.groups;
    delete v7.unlocks;
    delete v7.ledger;
    v7.version = 7;
    const fromV7 = validateGameState(v7);
    expect(fromV7).not.toBeNull();
    if (fromV7) {
      expect(fromV7.version).toBe(12);
      expect(Object.keys(fromV7.recipes).length).toBe(17);
      expect(Object.keys(fromV7.consumerDemand).length).toBe(7);
    }

    const v6 = JSON.parse(JSON.stringify(v7)) as Record<string, unknown>;
    v6.towns = (v6.towns as Array<Record<string, unknown>>).map((t) => ({
      id: t.id,
      name: t.name,
      tile: t.tile,
    }));
    v6.version = 6;
    const fromV6 = validateGameState(v6);
    expect(fromV6).not.toBeNull();
    if (fromV6) {
      expect(fromV6.version).toBe(12);
      expect(Object.keys(fromV6.recipes).length).toBe(17);
    }

    const v5 = JSON.parse(JSON.stringify(v6)) as Record<string, unknown>;
    delete v5.towns;
    v5.version = 5;
    const fromV5 = validateGameState(v5);
    expect(fromV5).not.toBeNull();
    if (fromV5) {
      expect(fromV5.version).toBe(12);
      expect(fromV5.towns.length).toBeGreaterThanOrEqual(4);
      expect(Object.keys(fromV5.consumerDemand).length).toBe(7);
    }
  });

  test('rejects corrupt v9 recipe and consumer demand state', () => {
    const base = Simulation.newGame(SEED).state;
    const clone = () => JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
    const recipeData = (raw: Record<string, unknown>, typeId: string): RecipeRuntimeState =>
      ((raw.recipes as Record<string, RecipeRuntimeState>)[typeId] as RecipeRuntimeState);
    const demandData = (raw: Record<string, unknown>, typeId: string): ConsumerDemandState =>
      ((raw.consumerDemand as Record<string, ConsumerDemandState>)[typeId] as ConsumerDemandState);

    expect(validateGameState(base)).not.toBeNull();

    const missingRecipes = clone();
    delete missingRecipes.recipes;
    expect(validateGameState(missingRecipes)).toBeNull();

    const missingDemand = clone();
    delete missingDemand.consumerDemand;
    expect(validateGameState(missingDemand)).toBeNull();

    const missingType = clone();
    delete (missingType.recipes as Record<string, unknown>).farm;
    expect(validateGameState(missingType)).toBeNull();

    const wrongMap = clone();
    const farmRuntime = recipeData(wrongMap, 'farm');
    delete (wrongMap.recipes as Record<string, unknown>).farm;
    (wrongMap.consumerDemand as Record<string, unknown>).farm = farmRuntime;
    expect(validateGameState(wrongMap)).toBeNull();

    const wrongId = clone();
    recipeData(wrongId, 'farm').industryId = 'mill';
    expect(validateGameState(wrongId)).toBeNull();

    const negativeStock = clone();
    recipeData(negativeStock, 'farm').stock.grain = -1;
    expect(validateGameState(negativeStock)).toBeNull();

    const fractionalStock = clone();
    recipeData(fractionalStock, 'farm').stock.grain = 1.5;
    expect(validateGameState(fractionalStock)).toBeNull();

    const unknownCargo = clone();
    recipeData(unknownCargo, 'farm').stock.not_a_cargo = 1;
    expect(validateGameState(unknownCargo)).toBeNull();

    const overCap = clone();
    recipeData(overCap, 'farm').stock.grain = 11;
    expect(validateGameState(overCap)).toBeNull();

    const badProgress = clone();
    recipeData(badProgress, 'farm').progress.grow_grain = -1;
    expect(validateGameState(badProgress)).toBeNull();

    const hugeProgress = clone();
    recipeData(hugeProgress, 'mill').progress.mill_grain = PROGRESS_PER_BATCH + 1;
    expect(validateGameState(hugeProgress)).toBeNull();

    const missingProgress = clone();
    delete recipeData(missingProgress, 'mill').progress.mill_grain;
    expect(validateGameState(missingProgress)).toBeNull();

    const badConsumerStock = clone();
    demandData(badConsumerStock, 'market').stock.bread = 11;
    expect(validateGameState(badConsumerStock)).toBeNull();

    const badConsumerCargo = clone();
    demandData(badConsumerCargo, 'market').delivered.coal = 1;
    expect(validateGameState(badConsumerCargo)).toBeNull();

    const badConsumerAmount = clone();
    demandData(badConsumerAmount, 'market').demanded.bread = 1.5;
    expect(validateGameState(badConsumerAmount)).toBeNull();

    const badConsumerProgress = clone();
    demandData(badConsumerProgress, 'market').progress.sell_bread = PROGRESS_PER_BATCH + 1;
    expect(validateGameState(badConsumerProgress)).toBeNull();

    const missingDemandType = clone();
    delete (missingDemandType.consumerDemand as Record<string, unknown>).market;
    expect(validateGameState(missingDemandType)).toBeNull();
  });
});
