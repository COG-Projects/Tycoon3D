import { describe, expect, test } from 'bun:test';
import { ECONOMY } from '../../src/data/costs';
import { getCargo } from '../../src/data/cargo/catalog';
import { CARGO_TYPES, getCargoType } from '../../src/data/cargoTypes';
import { INDUSTRY_TYPES, getIndustryType, rotateOffset, type IndustryType } from '../../src/data/industries';
import { getIndustry, recipesForIndustry } from '../../src/data/industries/catalog';
import { getOrientation, type Orientation } from '../../src/data/orientation';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import { Simulation } from '../../src/sim/simulation';
import type { IndustryState, StationState, TileCoord, TruckState } from '../../src/sim/types';

// Twenty different maps. The tests do not assume how many live types exist, so the
// same checks keep working when CRG-019 widens the live industry and cargo roster.
const SEEDS = [
  1, 2, 3, 7, 42, 1337, 2024, 9917, 12345, 31337, 424242, 1000, 1019, 5555, 7777, 8888, 9001,
  2025, 2026, 99999,
] as const;

const BEHAVIOUR_SEED = 2024;
const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

function tileKey(x: number, y: number): string {
  return `${x},${y}`;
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

function liveIndustry(sim: Simulation, type: IndustryType): IndustryState {
  const industry = sim.state.industries.find((ind) => ind.typeId === type.id);
  if (!industry) throw new Error(`No live industry placed for ${type.id}`);
  return industry;
}

interface StopSetup {
  stationTile: TileCoord;
  entryTile: TileCoord;
  orientation: Orientation;
  station: StationState;
  truck: TruckState;
}

// Build a real truck stop next to one industry, a road on its entry tile and a truck on that road.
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
      expect(station.industryId).toBe(industry.id);
      expect(sim.isStationActive(station)).toBe(true);
      return { stationTile, entryTile, orientation, station, truck };
    }
  }
  throw new Error(`No free stop spot next to ${industry.typeId}`);
}

// Payment for a stop on the truck's own tile: distance floors to 1 tile and zero trip ticks
// gives the top time factor (see Simulation.payDelivery and ECONOMY in src/data/costs.ts).
function deliveryPayment(cargoId: string, amount: number): number {
  const cargo = getCargoType(cargoId);
  return Math.round(ECONOMY.deliveryFee + cargo.payRatePerUnitPerTile * amount * ECONOMY.timeFactorMax);
}

describe('CRG-018 industry placement on seeded maps', () => {
  test('places every live industry type on 20 seeds with valid flat land footprints', () => {
    for (const seed of SEEDS) {
      const sim = Simulation.newGame(seed);
      const { industries, towns, heights, mapSize: size, roads } = sim.state;
      const liveTypes = new Map(INDUSTRY_TYPES.map((type) => [type.id, type]));
      const placedTypes = new Set(industries.map((ind) => ind.typeId));

      // Every live type must appear on each seed. No fixed roster size or count per map.
      for (const type of INDUSTRY_TYPES) {
        expect(placedTypes.has(type.id)).toBe(true);
      }

      const occupied = new Set<string>();
      const industryIds = new Set<number>();

      for (const ind of industries) {
        // Only live types are placed, with unique ids.
        const type = liveTypes.get(ind.typeId);
        expect(type).toBeDefined();
        if (!type) continue;
        expect(industryIds.has(ind.id)).toBe(false);
        industryIds.add(ind.id);

        // The stored tiles are the canonical footprint rotated around the anchor tile.
        expect(Number.isInteger(ind.rotation)).toBe(true);
        expect(ind.rotation).toBeGreaterThanOrEqual(0);
        expect(ind.rotation).toBeLessThanOrEqual(3);
        expect(ind.tiles).toHaveLength(type.footprint.length);
        expect(ind.tiles).toContainEqual(ind.tile);
        const actualKeys = ind.tiles.map((tile) => tileKey(tile.x, tile.y));
        expect(new Set(actualKeys).size).toBe(ind.tiles.length);
        const expectedKeys = type.footprint
          .map(([dx, dy]) => {
            const [rx, ry] = rotateOffset(dx, dy, ind.rotation);
            return tileKey(ind.tile.x + rx, ind.tile.y + ry);
          })
          .sort();
        expect(actualKeys.slice().sort()).toEqual(expectedKeys);

        // All tiles share one land height: no water tiles and no steps on the pad.
        expect(sim.inBounds(ind.tile.x, ind.tile.y)).toBe(true);
        const padHeight = heights[sim.index(ind.tile.x, ind.tile.y)];
        expect(padHeight).toBeGreaterThan(0);

        for (const tile of ind.tiles) {
          expect(sim.inBounds(tile.x, tile.y)).toBe(true);
          const index = sim.index(tile.x, tile.y);
          expect(heights[index]).toBe(padHeight);
          expect(roads[index]).toBe(false);

          // No tile belongs to two industries.
          const key = tileKey(tile.x, tile.y);
          expect(occupied.has(key)).toBe(false);
          occupied.add(key);

          // Towns are generated after industries and never use an industry tile.
          expect(sim.townBuildingAt(tile.x, tile.y)).toBeNull();

          // Road building uses the same rule: an industry footprint tile blocks a road.
          const roadCheck = sim.checkRoad(tile.x, tile.y);
          expect(roadCheck.ok).toBe(false);
          expect(roadCheck.error).toBe('An industry is on this tile.');
        }
      }

      // No town building from the later town pass overlaps any industry footprint tile.
      for (const town of towns) {
        for (const building of town.buildings) {
          expect(occupied.has(tileKey(building.tile.x, building.tile.y))).toBe(false);
        }
      }

      // New games start with no roads, so footprints cannot overlap roads either.
      expect(roads.some((road) => road)).toBe(false);
    }
  });

  test('industry placement is deterministic per seed and differs between seeds', () => {
    for (const seed of [SEEDS[0], SEEDS[9], SEEDS[19]]) {
      const a = Simulation.newGame(seed).state;
      const b = Simulation.newGame(seed).state;
      expect(b.industries).toEqual(a.industries);
      expect(b.towns).toEqual(a.towns);
    }

    const layout = (seed: number) =>
      Simulation.newGame(seed).state.industries.map((ind) => ({
        typeId: ind.typeId,
        tile: ind.tile,
        rotation: ind.rotation,
      }));
    expect(layout(SEEDS[0])).not.toEqual(layout(SEEDS[1]));
  });
});

describe('CRG-018 live industry and cargo parity with the catalog', () => {
  test('legacy live tables match their catalog entries for ids, names, rates, prices and colors', () => {
    // Iterate the live tables instead of fixing a roster length: CRG-019 widens both.
    for (const legacy of INDUSTRY_TYPES) {
      const catalog = getIndustry(legacy.id);
      expect(catalog.id).toBe(legacy.id);
      expect(catalog.name).toBe(legacy.name);
      expect(catalog.kind).toBe(legacy.kind);
      expect(catalog.wallColor).toBe(legacy.wallColor);
      expect(catalog.roofColor).toBe(legacy.roofColor);
      expect(catalog.accentColor).toBe(legacy.accentColor);

      const recipes = recipesForIndustry(legacy.id);
      if (legacy.outputCargoId === null) {
        expect(legacy.productionPerDay).toBe(0);
      } else {
        expect(legacy.productionPerDay).toBeGreaterThan(0);
        let primaryOutputRate = 0;
        let makesPrimaryOutput = false;
        for (const recipe of recipes) {
          expect(recipe.batchesPerDay).toBeGreaterThan(0);
          for (const io of [...recipe.outputs, ...recipe.byproducts]) {
            if (io.cargoId !== legacy.outputCargoId) continue;
            makesPrimaryOutput = true;
            primaryOutputRate += io.amount * recipe.batchesPerDay;
          }
        }
        expect(makesPrimaryOutput).toBe(true);
        expect(primaryOutputRate).toBeCloseTo(legacy.productionPerDay, 10);
      }

      if (legacy.inputCargoId !== null) {
        const takesInput = recipes.some((recipe) =>
          recipe.inputs.some((io) => io.cargoId === legacy.inputCargoId),
        );
        expect(takesInput).toBe(true);
      }
      for (const cargoId of [legacy.inputCargoId, legacy.outputCargoId]) {
        if (cargoId === null) continue;
        expect(() => getCargoType(cargoId)).not.toThrow();
        expect(getCargo(cargoId).id).toBe(cargoId);
      }
    }

    for (const legacy of CARGO_TYPES) {
      const catalog = getCargo(legacy.id);
      expect(catalog.id).toBe(legacy.id);
      expect(catalog.name).toBe(legacy.name);
      expect(catalog.payRatePerUnitPerTile).toBe(legacy.payRatePerUnitPerTile);
      expect(catalog.color).toBe(legacy.color);
      expect(getCargoType(legacy.id)).toBe(legacy);
    }

    // Live tables never contain duplicate ids.
    expect(new Set(INDUSTRY_TYPES.map((type) => type.id)).size).toBe(INDUSTRY_TYPES.length);
    expect(new Set(CARGO_TYPES.map((cargo) => cargo.id)).size).toBe(CARGO_TYPES.length);
  });

  test('live industries follow the simulation stock and production rules for their kind', () => {
    for (const type of INDUSTRY_TYPES) {
      const sim = Simulation.newGame(BEHAVIOUR_SEED);
      const ind = liveIndustry(sim, type);

      if (type.kind === 'producer') {
        expect(type.inputCargoId).toBeNull();
        expect(type.outputCargoId).not.toBeNull();
        expect(type.productionPerDay).toBeGreaterThan(0);
        expect(type.maxStock).toBeGreaterThan(0);
        expect(ind.inputStock).toBe(0);
        expect(ind.stock).toBeCloseTo(Math.min(type.maxStock, type.productionPerDay * 2), 10);

        // One day of ticks makes one day of output from zero stock.
        ind.stock = 0;
        for (let tick = 0; tick < SETTINGS.ticksPerDay; tick++) sim.tick();
        expect(ind.stock).toBeGreaterThan(0);
        expect(ind.stock).toBeCloseTo(Math.min(type.maxStock, type.productionPerDay), 10);

        // Stock fills to maxStock and stops there.
        ind.stock = 0;
        const daysToCap = Math.ceil(type.maxStock / type.productionPerDay) + 1;
        for (let tick = 0; tick < daysToCap * SETTINGS.ticksPerDay; tick++) sim.tick();
        expect(ind.stock).toBe(type.maxStock);
        sim.tick();
        expect(ind.stock).toBe(type.maxStock);
      } else if (type.kind === 'processor') {
        expect(type.inputCargoId).not.toBeNull();
        expect(type.outputCargoId).not.toBeNull();
        expect(type.productionPerDay).toBeGreaterThan(0);
        expect(type.maxStock).toBeGreaterThan(0);
        expect(type.inputCap).toBeGreaterThan(0);
        expect(ind.stock).toBeCloseTo(Math.min(type.maxStock, type.productionPerDay), 10);
        expect(ind.inputStock).toBeCloseTo(Math.min(type.inputCap, 3), 10);

        // No input means no output, even after a full day.
        ind.stock = 0;
        ind.inputStock = 0;
        for (let tick = 0; tick < SETTINGS.ticksPerDay; tick++) sim.tick();
        expect(ind.stock).toBe(0);
        expect(ind.inputStock).toBe(0);

        // Input turns into output at the daily rate, one tick at a time.
        const startingInput = Math.min(type.inputCap, type.maxStock, 4);
        ind.stock = 0;
        ind.inputStock = startingInput;
        for (let tick = 0; tick < SETTINGS.ticksPerDay; tick++) sim.tick();
        const firstDayOutput = Math.min(type.productionPerDay, startingInput, type.maxStock);
        expect(ind.stock).toBeCloseTo(firstDayOutput, 10);
        expect(ind.inputStock).toBeCloseTo(startingInput - firstDayOutput, 10);

        // Processing keeps going until the input is used up, then stops.
        const daysToFinish = Math.ceil(startingInput / type.productionPerDay) + 2;
        for (let tick = 0; tick < daysToFinish * SETTINGS.ticksPerDay; tick++) sim.tick();
        expect(ind.inputStock).toBeCloseTo(0, 8);
        expect(ind.stock).toBeCloseTo(startingInput, 8);

        // A full output store pauses processing and keeps the waiting input.
        ind.stock = type.maxStock;
        ind.inputStock = type.inputCap;
        sim.tick();
        expect(ind.stock).toBe(type.maxStock);
        expect(ind.inputStock).toBe(type.inputCap);
      } else {
        // Consumers buy cargo on delivery. The live sim keeps no stock for them and makes nothing.
        expect(type.inputCargoId).not.toBeNull();
        expect(type.outputCargoId).toBeNull();
        expect(type.productionPerDay).toBe(0);
        expect(type.maxStock).toBe(0);
        expect(ind.stock).toBe(0);
        expect(ind.inputStock).toBe(0);
        for (let tick = 0; tick < SETTINGS.ticksPerDay; tick++) sim.tick();
        expect(ind.stock).toBe(0);
        expect(ind.inputStock).toBe(0);
      }
    }
  });
});

describe('CRG-018 live cargo flow through the running simulation', () => {
  test('live producers fill a linked stop and load their output cargo into a truck', () => {
    for (const type of INDUSTRY_TYPES) {
      if (type.kind !== 'producer') continue;
      const sim = Simulation.newGame(BEHAVIOUR_SEED);
      const ind = liveIndustry(sim, type);
      const { station, truck } = setupStop(sim, ind);
      const outputCargoId = type.outputCargoId;
      expect(outputCargoId).not.toBeNull();
      if (!outputCargoId) continue;
      const capacity = getTruckType(truck.typeId).capacity;

      // The connected stop pulls freshly made output from the industry.
      sim.tick();
      expect(station.waiting).toBeGreaterThan(0);
      expect(station.waiting).toBeLessThanOrEqual(SETTINGS.stopCargoCap);
      expect(ind.stock).toBeGreaterThanOrEqual(0);
      expect(ind.stock).toBeLessThanOrEqual(type.maxStock);
      expect(ind.stock + station.waiting).toBeLessThanOrEqual(type.maxStock + 1e-9);

      const waitingBefore = station.waiting;
      const moneyBefore = sim.state.money;
      expect(sim.addOrderAt(station.tile.x, station.tile.y).ok).toBe(true);

      expect(truck.cargo).not.toBeNull();
      if (!truck.cargo) continue;
      expect(truck.cargo.typeId).toBe(outputCargoId);
      expect(Number.isInteger(truck.cargo.amount)).toBe(true);
      expect(truck.cargo.amount).toBeGreaterThan(0);
      expect(truck.cargo.amount).toBeLessThanOrEqual(capacity);
      expect(station.waiting).toBeCloseTo(waitingBefore - truck.cargo.amount, 9);

      // Loading at a producer is pickup only: no delivery, trip or payment yet.
      expect(truck.trips).toBe(0);
      expect(truck.incomeTotal).toBe(0);
      expect(sim.state.money).toBe(moneyBefore);
    }
  });

  test('live processors and consumers accept input cargo and pay the live cargo price', () => {
    for (const type of INDUSTRY_TYPES) {
      if (type.kind === 'producer') continue;
      const sim = Simulation.newGame(BEHAVIOUR_SEED);
      const ind = liveIndustry(sim, type);
      const { station, truck } = setupStop(sim, ind);
      const inputCargoId = type.inputCargoId;
      expect(inputCargoId).not.toBeNull();
      if (!inputCargoId) continue;

      let amount = 2;
      if (type.kind === 'processor') {
        expect(type.inputCap).toBeGreaterThan(0);
        amount = Math.min(2, type.inputCap);
        // Leave room for the load and give the stop some output to load after unloading.
        ind.inputStock = Math.max(0, type.inputCap - amount);
        ind.stock = Math.min(type.maxStock, 2);
      } else {
        ind.stock = 0;
        ind.inputStock = 0;
      }

      // One tick moves processor output to the linked stop. Consumers stay empty.
      sim.tick();
      const inputBefore = ind.inputStock;
      truck.cargo = { typeId: inputCargoId, amount };
      const moneyBefore = sim.state.money;

      expect(sim.addOrderAt(station.tile.x, station.tile.y).ok).toBe(true);
      const payment = deliveryPayment(inputCargoId, amount);
      expect(truck.trips).toBe(1);
      expect(truck.incomeTotal).toBe(payment);
      expect(sim.state.money).toBe(moneyBefore + payment);

      if (type.kind === 'processor') {
        expect(type.outputCargoId).not.toBeNull();
        expect(type.maxStock).toBeGreaterThan(0);
        expect(ind.inputStock).toBeCloseTo(inputBefore + amount, 9);
        expect(truck.cargo).not.toBeNull();
        if (truck.cargo) {
          expect(truck.cargo.typeId).toBe(type.outputCargoId as string);
          expect(truck.cargo.amount).toBeGreaterThan(0);
          expect(truck.cargo.amount).toBeLessThanOrEqual(getTruckType(truck.typeId).capacity);
        }
      } else {
        // Consumer: the whole load is bought; the live sim stores no stock or output there.
        expect(ind.stock).toBe(0);
        expect(ind.inputStock).toBe(0);
        expect(truck.cargo).toBeNull();
      }
    }
  });

  test('live industries reject cargo they do not buy, and processors respect inputCap', () => {
    for (const type of INDUSTRY_TYPES) {
      const wrongCargo = CARGO_TYPES.find(
        (cargo) => cargo.id !== type.inputCargoId && cargo.id !== type.outputCargoId,
      );
      expect(wrongCargo).toBeDefined();
      if (!wrongCargo) continue;

      // Wrong cargo stays on the truck: no unload, no payment and no stock change.
      const sim = Simulation.newGame(BEHAVIOUR_SEED);
      const ind = liveIndustry(sim, type);
      const { station, truck } = setupStop(sim, ind);
      truck.cargo = { typeId: wrongCargo.id, amount: 2 };
      const moneyBefore = sim.state.money;
      const stockBefore = ind.stock;
      const inputBefore = ind.inputStock;
      expect(sim.addOrderAt(station.tile.x, station.tile.y).ok).toBe(true);
      expect(truck.cargo).toEqual({ typeId: wrongCargo.id, amount: 2 });
      expect(truck.trips).toBe(0);
      expect(truck.incomeTotal).toBe(0);
      expect(sim.state.money).toBe(moneyBefore);
      expect(ind.stock).toBe(stockBefore);
      expect(ind.inputStock).toBe(inputBefore);

      if (type.kind !== 'processor') continue;

      // A processor takes only what fits under inputCap and pays for the accepted units only.
      expect(type.inputCap).toBeGreaterThan(0);
      const inputCargoId = type.inputCargoId;
      expect(inputCargoId).not.toBeNull();
      if (!inputCargoId) continue;
      const capSim = Simulation.newGame(BEHAVIOUR_SEED);
      const capIndustry = liveIndustry(capSim, type);
      const capSetup = setupStop(capSim, capIndustry);
      capIndustry.inputStock = type.inputCap - 1;
      capSetup.truck.cargo = { typeId: inputCargoId, amount: 3 };
      const capMoneyBefore = capSim.state.money;

      expect(capSim.addOrderAt(capSetup.station.tile.x, capSetup.station.tile.y).ok).toBe(true);
      expect(capIndustry.inputStock).toBe(type.inputCap);
      expect(capSetup.truck.trips).toBe(1);
      expect(capSetup.truck.incomeTotal).toBe(deliveryPayment(inputCargoId, 1));
      expect(capSim.state.money).toBe(capMoneyBefore + deliveryPayment(inputCargoId, 1));
      // Two units stay on the truck; output cannot load while the truck still holds cargo.
      expect(capSetup.truck.cargo).toEqual({ typeId: inputCargoId, amount: 2 });
    }
  });
});
