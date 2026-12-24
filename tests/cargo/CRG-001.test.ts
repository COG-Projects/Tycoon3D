import { describe, expect, test } from 'bun:test';
import {
  CARGO_AGE_PROFILES,
  CARGO_CATALOG,
  TOWN_DEMAND_TYPES,
  getCargo,
  type CargoClass,
} from '../../src/data/cargo/catalog';
import {
  STAGE1_CARGO_ROSTER,
  STAGE1_ROSTER_BY_ID,
  STAGE1_ROSTER_IDS,
  STAGE1_TOWN_DEMAND,
  ageProfileNameFor,
  getStage1CargoData,
  stage1CargosForTownDemand,
  stage1CargosInClass,
  stage1TownDemandFor,
} from '../../src/data/cargo/stage1';
import { CARGO_TYPES, getCargoType } from '../../src/data/cargoTypes';
import { ECONOMY } from '../../src/data/costs';
import { INDUSTRY_TYPES } from '../../src/data/industries';
import {
  INDUSTRY_CATALOG,
  INDUSTRY_CHAINS,
  RECIPE_CATALOG,
  type RecipeDef,
} from '../../src/data/industries/catalog';
import type { Orientation } from '../../src/data/orientation';
import { SETTINGS } from '../../src/data/settings';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../../src/sim/roads/maintenance';
import { getTruckType } from '../../src/data/truckTypes';
import { RAIL_LOCO_TYPES, RAIL_WAGON_TYPES } from '../../src/data/vehicles/railRoster';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { CARGO_CLASSES, type VehicleType } from '../../src/data/vehicles/types';
import {
  advanceConsumerDemand,
  consumerAcceptsCargo,
  createConsumerDemandState,
  deliverToConsumer,
} from '../../src/sim/cargo/consumerDemand';
import { canRunRecipe, createRecipeState, runRecipe } from '../../src/sim/cargo/recipes';
import {
  SIM_CARGO_BY_ID,
  SIM_CARGO_TYPES,
  cargoClassesOfVehicle,
  cargosForVehicle,
  getSimCargo,
  simCargoAgeProfile,
  simCargoClass,
  simCargoPayRate,
  simCargoTownDemand,
  simCargoTownGrowth,
  vehicleCarriesCargo,
  vehiclesForCargo,
} from '../../src/sim/cargo/types';
import {
  canCarryCargo,
  canCarryCargoClass,
  getLoadableUnits,
  getVehicleCapacity,
} from '../../src/sim/fleet/stats';
import { Simulation } from '../../src/sim/simulation';
import type { IndustryState, StationState, TileCoord, TruckState } from '../../src/sim/types';

const SEED = 2024;
const ROUTE_SEEDS = [
  2024, 42, 1337, 31337, 7, 1, 12345, 9917, 2025, 2026, 5555, 9001, 2, 3, 1000, 1019, 7777, 8888,
  424242, 99999,
] as const;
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

interface StopSpot {
  stationTile: TileCoord;
  entryTile: TileCoord;
  orientation: Orientation;
}

interface StopSetup extends StopSpot {
  station: StationState;
  truck: TruckState;
}

// Every free stop tile next to one industry, with each free entry tile around it.
function findStopSpots(sim: Simulation, industry: IndustryState): StopSpot[] {
  const spots: StopSpot[] = [];
  const seenStation = new Set<string>();
  for (const tile of industry.tiles) {
    for (const [dx, dy] of NEIGHBOURS) {
      const x = tile.x + dx;
      const y = tile.y + dy;
      if (!isFreeLand(sim, x, y)) continue;
      if (sim.adjacentIndustry(x, y)?.id !== industry.id) continue;
      const key = tileKey(x, y);
      if (seenStation.has(key)) continue;
      seenStation.add(key);
      for (const orientation of [0, 1, 2, 3] as const) {
        const entry = sim.entryTile({ x, y }, orientation);
        if (!isFreeLand(sim, entry.x, entry.y)) continue;
        spots.push({ stationTile: { x, y }, entryTile: entry, orientation });
      }
    }
  }
  return spots;
}

// Build a real truck stop next to one industry, a road on its entry tile and a truck on that road.
function setupStop(sim: Simulation, industry: IndustryState): StopSetup {
  for (const spot of findStopSpots(sim, industry)) {
    const stationResult = sim.buildStation(spot.stationTile.x, spot.stationTile.y, spot.orientation);
    if (!stationResult.ok) continue;
    const roadResult = sim.buildRoad(spot.entryTile.x, spot.entryTile.y);
    if (!roadResult.ok) throw new Error(`buildRoad failed: ${roadResult.error}`);
    const truckResult = sim.buyTruck(spot.entryTile.x, spot.entryTile.y);
    if (!truckResult.ok) throw new Error(`buyTruck failed: ${truckResult.error}`);
    const station = sim.stationAt(spot.stationTile.x, spot.stationTile.y);
    const truck = sim.state.truck;
    if (!station || !truck) throw new Error('Stop setup did not create a station and truck');
    expect(station.industryId).toBe(industry.id);
    expect(sim.isStationActive(station)).toBe(true);
    return { ...spot, station, truck };
  }
  throw new Error(`No free stop spot next to ${industry.typeId}`);
}

function freeGrid(sim: Simulation): Uint8Array {
  const size = sim.size;
  const grid = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (isFreeLand(sim, x, y)) grid[y * size + x] = 1;
    }
  }
  return grid;
}

interface Route {
  sim: Simulation;
  producerStop: StopSpot;
  buyerStop: StopSpot;
  road: TileCoord[];
}

// Find a seed where a producer stop and a buyer stop connect over free land, then build
// both stops, the road between their entry tiles and a truck on the producer entry tile.
function findRoute(producerTypeId: string, buyerTypeId: string): Route {
  for (const seed of ROUTE_SEEDS) {
    const sim = Simulation.newGame(seed);
    const producer = sim.state.industries.find((ind) => ind.typeId === producerTypeId);
    const buyer = sim.state.industries.find((ind) => ind.typeId === buyerTypeId);
    if (!producer || !buyer) continue;
    const size = sim.size;
    const free = freeGrid(sim);
    const producerSpots = findStopSpots(sim, producer);
    const buyerSpots = findStopSpots(sim, buyer);
    if (producerSpots.length === 0 || buyerSpots.length === 0) continue;

    let best: { p: StopSpot; b: StopSpot; road: TileCoord[] } | null = null;
    for (const p of producerSpots) {
      const start = p.entryTile.y * size + p.entryTile.x;
      if (free[start] !== 1) continue;
      const blocked = new Set<number>([p.stationTile.y * size + p.stationTile.x]);
      const prev = new Int32Array(size * size).fill(-1);
      const queue = new Int32Array(size * size);
      let head = 0;
      let tail = 0;
      prev[start] = start;
      queue[tail++] = start;
      while (head < tail) {
        const cur = queue[head++];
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
      for (const b of buyerSpots) {
        if (b.stationTile.x === p.stationTile.x && b.stationTile.y === p.stationTile.y) continue;
        if (b.entryTile.x === p.entryTile.x && b.entryTile.y === p.entryTile.y) continue;
        if (b.entryTile.x === p.stationTile.x && b.entryTile.y === p.stationTile.y) continue;
        if (b.stationTile.x === p.entryTile.x && b.stationTile.y === p.entryTile.y) continue;
        const goal = b.entryTile.y * size + b.entryTile.x;
        if (prev[goal] === -1) continue;
        const road: TileCoord[] = [];
        let cur = goal;
        let hitsBuyerStation = false;
        for (;;) {
          const x = cur % size;
          const y = (cur / size) | 0;
          if (x === b.stationTile.x && y === b.stationTile.y) hitsBuyerStation = true;
          road.push({ x, y });
          if (cur === start) break;
          cur = prev[cur];
        }
        if (hitsBuyerStation) continue;
        road.reverse();
        if (!best || road.length < best.road.length) best = { p, b, road };
      }
    }
    if (!best) continue;

    sim.state.money = 1_000_000;
    const stationA = sim.buildStation(best.p.stationTile.x, best.p.stationTile.y, best.p.orientation);
    if (!stationA.ok) throw new Error(`buildStation failed: ${stationA.error}`);
    const stationB = sim.buildStation(best.b.stationTile.x, best.b.stationTile.y, best.b.orientation);
    if (!stationB.ok) throw new Error(`buildStation failed: ${stationB.error}`);
    for (const tile of best.road) {
      const roadResult = sim.buildRoad(tile.x, tile.y);
      if (!roadResult.ok) throw new Error(`buildRoad failed: ${roadResult.error}`);
    }
    const truckResult = sim.buyTruck(best.p.entryTile.x, best.p.entryTile.y);
    if (!truckResult.ok) throw new Error(`buyTruck failed: ${truckResult.error}`);
    return { sim, producerStop: best.p, buyerStop: best.b, road: best.road };
  }
  throw new Error(`No road route found from ${producerTypeId} to ${buyerTypeId}`);
}

// Drive one real route: load at the producer stop, drive to the buyer stop, unload and get paid.
function driveRoute(producerTypeId: string, buyerTypeId: string, cargoId: string): void {
  const { sim, producerStop, buyerStop, road } = findRoute(producerTypeId, buyerTypeId);
  const truck = sim.state.truck;
  if (!truck) throw new Error('Route setup did not create a truck');
  expect(sim.addOrderAt(producerStop.stationTile.x, producerStop.stationTile.y).ok).toBe(true);
  expect(sim.addOrderAt(buyerStop.stationTile.x, buyerStop.stationTile.y).ok).toBe(true);
  const moneyBefore = sim.state.money;
  let loadedType: string | null = null;
  let loadedAmount = 0;
  let guard = 0;
  while (truck.trips === 0 && guard < 8000) {
    sim.tick();
    guard++;
    if (truck.trips === 0 && truck.cargo && truck.cargo.typeId === cargoId) {
      loadedType = truck.cargo.typeId;
      if (truck.cargo.amount > loadedAmount) loadedAmount = truck.cargo.amount;
    }
  }
  expect(truck.trips).toBe(1);
  expect(loadedType).toBe(cargoId);
  expect(loadedAmount).toBeGreaterThan(0);
  expect(Number.isInteger(loadedAmount)).toBe(true);
  expect(loadedAmount).toBeLessThanOrEqual(getTruckType(truck.typeId).capacity);

  // Payment uses the live cargo rate, the road distance and the trip time factor.
  const cargo = getSimCargo(cargoId);
  const distance = road.length - 1;
  expect(distance).toBeGreaterThan(0);
  const minPay = Math.round(
    ECONOMY.deliveryFee +
      cargo.payRatePerUnitPerTile * loadedAmount * distance * ECONOMY.timeFactorMin,
  );
  const maxPay = Math.round(
    ECONOMY.deliveryFee +
      cargo.payRatePerUnitPerTile * loadedAmount * distance * ECONOMY.timeFactorMax,
  );
  expect(Number.isInteger(truck.incomeTotal)).toBe(true);
  expect(truck.incomeTotal).toBeGreaterThanOrEqual(minPay);
  expect(truck.incomeTotal).toBeLessThanOrEqual(maxPay);
  // Daily road upkeep is charged once per game day rollover through the ECO-022 helper and
  // booked as one maintenance ledger entry per day (ECO-025).
  const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), sim.state.day);
  const upkeepLines = sim.state.ledger.filter((entry) => entry.category === 'maintenance');
  expect(upkeepLines.length).toBe(sim.state.day);
  expect(upkeepLines.every((entry) => entry.refId === null && entry.amount < 0)).toBe(true);
  const cents = (value: number): number => Math.round(value * 100) / 100;
  expect(cents(upkeepLines.reduce((sum, entry) => sum + entry.amount, 0))).toBe(cents(-upkeep));
  expect(cents(sim.state.money)).toBe(cents(moneyBefore + truck.incomeTotal - truck.runningCostTotal - upkeep));
}

function industryForRecipe(recipeId: string): (typeof INDUSTRY_CATALOG)[number] | null {
  return INDUSTRY_CATALOG.find((industry) => industry.recipeIds.includes(recipeId)) ?? null;
}

function findProducerRecipe(cargoId: string): { industryId: string; recipe: RecipeDef } | null {
  for (const recipe of RECIPE_CATALOG) {
    const makes = [...recipe.outputs, ...recipe.byproducts].some((io) => io.cargoId === cargoId);
    if (!makes) continue;
    const industry = industryForRecipe(recipe.id);
    if (!industry || industry.kind === 'consumer') continue;
    return { industryId: industry.id, recipe };
  }
  return null;
}

function findProcessorRecipe(cargoId: string): { industryId: string; recipe: RecipeDef } | null {
  for (const recipe of RECIPE_CATALOG) {
    if (!recipe.inputs.some((io) => io.cargoId === cargoId)) continue;
    const industry = industryForRecipe(recipe.id);
    if (!industry || industry.kind !== 'processor') continue;
    return { industryId: industry.id, recipe };
  }
  return null;
}

function inputStockFor(recipe: RecipeDef): Record<string, number> {
  const stock: Record<string, number> = {};
  for (const io of recipe.inputs) stock[io.cargoId] = (stock[io.cargoId] ?? 0) + io.amount;
  return stock;
}

describe('CRG-001 Stage 1 cargo data', () => {
  test('all 19 live cargos expose payment rate, class, age profile and town demand', () => {
    expect(CARGO_CATALOG.length).toBe(19);
    expect(STAGE1_ROSTER_IDS.length).toBe(19);
    expect(STAGE1_CARGO_ROSTER.length).toBe(19);
    expect(SIM_CARGO_TYPES.length).toBe(19);
    expect(STAGE1_ROSTER_IDS).toEqual(CARGO_CATALOG.map((cargo) => cargo.id));
    expect(STAGE1_CARGO_ROSTER.map((cargo) => cargo.id)).toEqual(STAGE1_ROSTER_IDS);
    expect(SIM_CARGO_TYPES.map((cargo) => cargo.id)).toEqual(STAGE1_ROSTER_IDS);
    expect(CARGO_TYPES.map((cargo) => cargo.id)).toEqual(STAGE1_ROSTER_IDS);
    expect(new Set(STAGE1_ROSTER_IDS).size).toBe(19);
    expect(STAGE1_ROSTER_BY_ID.size).toBe(19);
    expect(SIM_CARGO_BY_ID.size).toBe(19);

    for (const cargo of STAGE1_CARGO_ROSTER) {
      const catalog = getCargo(cargo.id);
      expect(cargo.name).toBe(catalog.name);
      expect(cargo.description).toBe(catalog.description);
      expect(cargo.cargoClass).toBe(catalog.cargoClass);
      expect(cargo.payRatePerUnitPerTile).toBe(catalog.payRatePerUnitPerTile);
      expect(cargo.color).toBe(catalog.color);
      expect(cargo.townDemand).toBe(catalog.townDemand);
      expect(cargo.age).toEqual(catalog.age);
      expect(CARGO_CLASSES).toContain(cargo.cargoClass);
      expect(cargo.payRatePerUnitPerTile).toBeGreaterThan(0);
      expect(Number.isFinite(cargo.payRatePerUnitPerTile)).toBe(true);
      expect(Number.isInteger(cargo.color)).toBe(true);
      expect(cargo.color).toBeGreaterThanOrEqual(0);
      expect(cargo.color).toBeLessThanOrEqual(0xffffff);

      // Age profile: full value for freshDays, then decayPerDay of full value per day,
      // and the cargo is worthless by spoilDays.
      expect(cargo.ageProfile).not.toBeNull();
      if (cargo.ageProfile) {
        expect(CARGO_AGE_PROFILES[cargo.ageProfile]).toEqual(cargo.age);
        expect(ageProfileNameFor(cargo.age)).toBe(cargo.ageProfile);
      }
      const age = cargo.age;
      expect(Number.isInteger(age.freshDays)).toBe(true);
      expect(age.freshDays).toBeGreaterThanOrEqual(0);
      expect(age.decayPerDay).toBeGreaterThan(0);
      expect(age.decayPerDay).toBeLessThanOrEqual(1);
      expect(Number.isInteger(age.spoilDays)).toBe(true);
      expect(age.spoilDays).toBeGreaterThan(age.freshDays);
      expect(age.freshDays + 1 / age.decayPerDay).toBeLessThanOrEqual(age.spoilDays + 1e-9);
      const valueAtSpoil = Math.max(0, 1 - age.decayPerDay * (age.spoilDays - age.freshDays));
      expect(valueAtSpoil).toBeLessThanOrEqual(1e-9);

      // Stage 1 data and simulation lookups return the same row.
      expect(STAGE1_ROSTER_BY_ID.get(cargo.id)).toBe(cargo);
      expect(getStage1CargoData(cargo.id)).toBe(cargo);
      const sim = getSimCargo(cargo.id);
      expect(SIM_CARGO_BY_ID.get(cargo.id)).toBe(sim);
      expect(sim.id).toBe(cargo.id);
      expect(sim.name).toBe(cargo.name);
      expect(sim.cargoClass).toBe(cargo.cargoClass);
      expect(sim.payRatePerUnitPerTile).toBe(cargo.payRatePerUnitPerTile);
      expect(sim.age).toEqual(cargo.age);
      expect(sim.townDemand).toBe(cargo.townDemand);
      expect(simCargoPayRate(cargo.id)).toBe(cargo.payRatePerUnitPerTile);
      expect(simCargoClass(cargo.id)).toBe(cargo.cargoClass);
      expect(simCargoAgeProfile(cargo.id)).toEqual(cargo.age);
      expect(simCargoTownDemand(cargo.id)).toBe(cargo.townDemand);

      const demand = stage1TownDemandFor(cargo.id);
      if (cargo.townDemand === null) {
        expect(demand).toBeNull();
        expect(sim.townGrowthPerUnit).toBe(0);
        expect(simCargoTownGrowth(cargo.id)).toBe(0);
      } else {
        expect(demand).not.toBeNull();
        expect(demand?.category).toBe(cargo.townDemand);
        expect(demand?.growthPerUnit).toBeGreaterThan(0);
        expect(sim.townGrowthPerUnit).toBe(demand?.growthPerUnit);
        expect(simCargoTownGrowth(cargo.id)).toBe(demand?.growthPerUnit);
      }

      // The live cargo table keeps the same values for every cargo.
      const legacy = getCargoType(cargo.id);
      expect(legacy.name).toBe(cargo.name);
      expect(legacy.description).toBe(cargo.description);
      expect(legacy.payRatePerUnitPerTile).toBe(cargo.payRatePerUnitPerTile);
      expect(legacy.color).toBe(cargo.color);

      // Every live cargo is part of at least one catalog chain.
      expect(
        INDUSTRY_CHAINS.some((chain) => chain.links.some((link) => link.cargoId === cargo.id)),
      ).toBe(true);
    }

    // All six cargo classes are covered, in catalog order.
    const classCounts: Record<string, number> = {};
    for (const cargoClass of CARGO_CLASSES) {
      const cargos = stage1CargosInClass(cargoClass);
      expect(cargos.length).toBeGreaterThan(0);
      expect(cargos).toEqual(STAGE1_CARGO_ROSTER.filter((cargo) => cargo.cargoClass === cargoClass));
      for (const cargo of cargos) expect(cargo.cargoClass).toBe(cargoClass);
      classCounts[cargoClass] = cargos.length;
    }
    expect(classCounts).toEqual({ general: 5, bulk: 5, liquid: 3, chilled: 3, heavy: 2, mail: 1 });

    // Town demand covers food, goods, fuel and mail with the catalog growth weights.
    expect(TOWN_DEMAND_TYPES.map((demand) => demand.category)).toEqual([
      'food',
      'goods',
      'fuel',
      'mail',
    ]);
    for (const category of ['food', 'goods', 'fuel', 'mail'] as const) {
      const cargos = STAGE1_TOWN_DEMAND[category];
      expect(cargos.length).toBeGreaterThan(0);
      expect(cargos).toEqual(stage1CargosForTownDemand(category));
      expect(cargos).toEqual(STAGE1_CARGO_ROSTER.filter((cargo) => cargo.townDemand === category));
      for (const cargo of cargos) expect(cargo.townDemand).toBe(category);
    }
    expect(STAGE1_TOWN_DEMAND.food.map((cargo) => cargo.id)).toEqual(['bread', 'milk']);
    expect(STAGE1_TOWN_DEMAND.goods.map((cargo) => cargo.id)).toEqual(['goods']);
    expect(STAGE1_TOWN_DEMAND.fuel.map((cargo) => cargo.id)).toEqual(['fuel']);
    expect(STAGE1_TOWN_DEMAND.mail.map((cargo) => cargo.id)).toEqual(['mail', 'parcels']);
    expect(simCargoTownGrowth('bread')).toBe(1);
    expect(simCargoTownGrowth('milk')).toBe(1);
    expect(simCargoTownGrowth('goods')).toBe(2);
    expect(simCargoTownGrowth('fuel')).toBe(1);
    expect(simCargoTownGrowth('mail')).toBe(1);
    expect(simCargoTownGrowth('parcels')).toBe(1);
    expect(simCargoTownGrowth('grain')).toBe(0);
    expect(simCargoTownGrowth('steel')).toBe(0);

    // Plain JSON data round-trips unchanged.
    expect(JSON.parse(JSON.stringify(STAGE1_CARGO_ROSTER))).toEqual(STAGE1_CARGO_ROSTER);
    expect(JSON.parse(JSON.stringify(SIM_CARGO_TYPES))).toEqual(SIM_CARGO_TYPES);

    // Unknown ids are rejected everywhere.
    expect(() => getStage1CargoData('not_a_cargo')).toThrow('Unknown Stage 1 cargo');
    expect(() => getSimCargo('not_a_cargo')).toThrow('Unknown Stage 1 cargo');
    expect(() => simCargoPayRate('not_a_cargo')).toThrow('Unknown Stage 1 cargo');
    expect(() => simCargoClass('not_a_cargo')).toThrow('Unknown Stage 1 cargo');
    expect(() => simCargoAgeProfile('not_a_cargo')).toThrow('Unknown Stage 1 cargo');
    expect(() => simCargoTownDemand('not_a_cargo')).toThrow('Unknown Stage 1 cargo');
    expect(() => simCargoTownGrowth('not_a_cargo')).toThrow('Unknown Stage 1 cargo');
    expect(() => stage1TownDemandFor('not_a_cargo')).toThrow('Unknown Stage 1 cargo');
    expect(() => vehicleCarriesCargo(STAGE1_VEHICLE_TYPES[0], 'not_a_cargo')).toThrow(
      'Unknown Stage 1 cargo',
    );
    expect(() => vehiclesForCargo('not_a_cargo', STAGE1_VEHICLE_TYPES)).toThrow(
      'Unknown Stage 1 cargo',
    );
  });

  test('Stage 1 cargo data is derived from the catalog at runtime', () => {
    expect(STAGE1_CARGO_ROSTER).toHaveLength(CARGO_CATALOG.length);
    expect(STAGE1_ROSTER_IDS).toEqual(CARGO_CATALOG.map((cargo) => cargo.id));
    expect(SIM_CARGO_TYPES.map((cargo) => cargo.id)).toEqual(STAGE1_ROSTER_IDS);
    for (const [index, cargo] of CARGO_CATALOG.entries()) {
      const stage1 = STAGE1_CARGO_ROSTER[index];
      expect(stage1).toMatchObject({
        id: cargo.id,
        name: cargo.name,
        description: cargo.description,
        cargoClass: cargo.cargoClass,
        payRatePerUnitPerTile: cargo.payRatePerUnitPerTile,
        color: cargo.color,
        townDemand: cargo.townDemand,
        age: cargo.age,
      });
      expect(stage1.ageProfile).toBe(ageProfileNameFor(cargo.age));
      expect(getStage1CargoData(cargo.id)).toBe(stage1);
      expect(STAGE1_ROSTER_BY_ID.get(cargo.id)).toBe(stage1);
      const simCargo = getSimCargo(cargo.id);
      expect(simCargo).toMatchObject(stage1);
      expect(SIM_CARGO_BY_ID.get(cargo.id)).toBe(simCargo);
      const demand = stage1TownDemandFor(cargo.id);
      expect(simCargo.townGrowthPerUnit).toBe(demand ? demand.growthPerUnit : 0);
    }
    // Every shared age profile backs at least one catalog cargo; no cargo carries a
    // profile value that is missing from the shared table.
    for (const profile of Object.values(CARGO_AGE_PROFILES)) {
      expect(CARGO_CATALOG.some((cargo) => cargo.age === profile)).toBe(true);
    }
    for (const cargo of CARGO_CATALOG) {
      expect(ageProfileNameFor(cargo.age)).not.toBeNull();
    }
  });
});

describe('CRG-001 vehicle and cargo-class compatibility', () => {
  const FLEET: readonly VehicleType[] = [
    ...STAGE1_VEHICLE_TYPES,
    ...RAIL_LOCO_TYPES,
    ...RAIL_WAGON_TYPES,
  ];

  test('every live cargo fits at least one live vehicle and matches the fleet stat rules', () => {
    expect(FLEET.length).toBe(34);
    expect(new Set(FLEET.map((vehicle) => vehicle.id)).size).toBe(FLEET.length);

    const coveredClasses = new Set<CargoClass>();
    for (const vehicle of FLEET) {
      const classes = cargoClassesOfVehicle(vehicle);
      expect(classes).toEqual(CARGO_CLASSES.filter((cls) => canCarryCargoClass(vehicle, cls)));
      expect(cargosForVehicle(vehicle)).toEqual(
        SIM_CARGO_TYPES.filter((cargo) => canCarryCargo(vehicle, cargo.id)),
      );
      for (const cls of classes) coveredClasses.add(cls);
      for (const cargo of SIM_CARGO_TYPES) {
        expect(vehicleCarriesCargo(vehicle, cargo.id)).toBe(canCarryCargo(vehicle, cargo.id));
        expect(vehicleCarriesCargo(vehicle, cargo.id)).toBe(
          canCarryCargoClass(vehicle, cargo.cargoClass),
        );
        expect(vehicleCarriesCargo(vehicle, cargo.id)).toBe(classes.includes(cargo.cargoClass));
      }
    }
    expect([...coveredClasses].sort()).toEqual([...CARGO_CLASSES].sort());

    for (const cargo of SIM_CARGO_TYPES) {
      const carriers = vehiclesForCargo(cargo.id, FLEET);
      expect(carriers.length).toBeGreaterThan(0);
      expect(carriers).toEqual(FLEET.filter((vehicle) => canCarryCargo(vehicle, cargo.id)));
      for (const carrier of carriers) {
        expect(cargoClassesOfVehicle(carrier)).toContain(cargo.cargoClass);
      }
    }

    // Every truck type and every rail wagon carries at least one live cargo.
    for (const vehicle of [...STAGE1_VEHICLE_TYPES, ...RAIL_WAGON_TYPES]) {
      expect(cargosForVehicle(vehicle).length).toBeGreaterThan(0);
    }

    // Train locos carry no cargo.
    for (const loco of RAIL_LOCO_TYPES) {
      expect(cargoClassesOfVehicle(loco)).toEqual([]);
      expect(cargosForVehicle(loco)).toEqual([]);
      expect(getVehicleCapacity(loco)).toBe(0);
      for (const cargo of SIM_CARGO_TYPES) {
        expect(vehicleCarriesCargo(loco, cargo.id)).toBe(false);
        expect(getLoadableUnits(loco, cargo.id, 5)).toBe(0);
      }
    }
  });

  test('the starter truck carries the six legacy cargos and rejects other classes', () => {
    const small = STAGE1_VEHICLE_TYPES.find((vehicle) => vehicle.id === 'small_truck');
    expect(small).toBeDefined();
    if (!small) return;
    expect(cargoClassesOfVehicle(small)).toEqual(['general', 'bulk', 'chilled']);
    const capacity = getVehicleCapacity(small);
    expect(capacity).toBe(10);
    for (const legacyId of ['grain', 'flour', 'bread', 'logs', 'planks', 'furniture']) {
      expect(vehicleCarriesCargo(small, legacyId)).toBe(true);
      expect(getLoadableUnits(small, legacyId, 12)).toBe(Math.min(12, capacity));
      expect(getLoadableUnits(small, legacyId, 4)).toBe(4);
    }
    for (const cargoId of ['crude_oil', 'fuel', 'chemicals', 'steel', 'machinery', 'mail']) {
      expect(vehicleCarriesCargo(small, cargoId)).toBe(false);
      expect(getLoadableUnits(small, cargoId, 5)).toBe(0);
    }

    // Trucks cover five cargo classes; rail wagons cover heavy.
    const truckClasses = new Set(STAGE1_VEHICLE_TYPES.flatMap((v) => cargoClassesOfVehicle(v)));
    expect([...truckClasses].sort()).toEqual(['bulk', 'chilled', 'general', 'liquid', 'mail']);
    const wagonClasses = new Set(RAIL_WAGON_TYPES.flatMap((v) => cargoClassesOfVehicle(v)));
    expect(wagonClasses.has('heavy')).toBe(true);
    for (const cargo of SIM_CARGO_TYPES) {
      const truckCarriers = vehiclesForCargo(cargo.id, STAGE1_VEHICLE_TYPES);
      if (cargo.cargoClass === 'heavy') expect(truckCarriers).toEqual([]);
      else expect(truckCarriers.length).toBeGreaterThan(0);
    }
  });
});

describe('CRG-001 existing goods routes in the live simulation', () => {
  test('the six legacy food and timber legs still produce, haul and pay end to end', () => {
    const legs: ReadonlyArray<readonly [string, string, string]> = [
      ['farm', 'mill', 'grain'],
      ['mill', 'bakery', 'flour'],
      ['bakery', 'market', 'bread'],
      ['logging_camp', 'sawmill', 'logs'],
      ['sawmill', 'furniture_workshop', 'planks'],
      ['furniture_workshop', 'furniture_store', 'furniture'],
    ];
    for (const [producerTypeId, buyerTypeId, cargoId] of legs) {
      driveRoute(producerTypeId, buyerTypeId, cargoId);
    }
  });
});

describe('CRG-001 Stage 1 chain cargos in the simulation paths', () => {
  test('all 19 live cargos are produced and consumed by the Stage 1 engines', () => {
    for (const cargo of SIM_CARGO_TYPES) {
      // Production: a catalog recipe of a live industry makes this cargo, as an output
      // or a by-product, when its inputs are on hand.
      const made = findProducerRecipe(cargo.id);
      expect(made).not.toBeNull();
      if (!made) continue;
      expect(INDUSTRY_CATALOG.some((industry) => industry.id === made.industryId)).toBe(true);
      const recipeState = createRecipeState(made.industryId, inputStockFor(made.recipe));
      expect(canRunRecipe(recipeState, made.recipe)).toBe(true);
      const before = recipeState.stock[cargo.id] ?? 0;
      const batch = runRecipe(recipeState, made.recipe);
      const madeOutputs = [...batch.outputs, ...batch.byproducts].filter(
        (io) => io.cargoId === cargo.id,
      );
      expect(madeOutputs.length).toBe(1);
      expect(recipeState.stock[cargo.id] ?? 0).toBe(before + madeOutputs[0].amount);

      // Consumption: a consumer demand recipe or a processor recipe takes this cargo.
      const consumer = INDUSTRY_CATALOG.find(
        (industry) => industry.kind === 'consumer' && consumerAcceptsCargo(industry.id, cargo.id),
      );
      if (consumer) {
        const demandState = createConsumerDemandState(consumer.id);
        expect(deliverToConsumer(demandState, cargo.id, 2)).toEqual({ accepted: 2, rejected: 0 });
        const twoDays = advanceConsumerDemand(demandState, 2 * SETTINGS.ticksPerDay);
        expect(twoDays.consumed[cargo.id] ?? 0).toBeGreaterThan(0);
        expect(demandState.consumed[cargo.id] ?? 0).toBe(twoDays.consumed[cargo.id] ?? 0);
      } else {
        const used = findProcessorRecipe(cargo.id);
        expect(used).not.toBeNull();
        if (!used) continue;
        const recipeState = createRecipeState(used.industryId, inputStockFor(used.recipe));
        expect(canRunRecipe(recipeState, used.recipe)).toBe(true);
        const before = recipeState.stock[cargo.id] ?? 0;
        const batch = runRecipe(recipeState, used.recipe);
        expect(batch.inputs.some((io) => io.cargoId === cargo.id)).toBe(true);
        const usedAmount = used.recipe.inputs.find((io) => io.cargoId === cargo.id)?.amount ?? 0;
        expect(usedAmount).toBeGreaterThan(0);
        expect(recipeState.stock[cargo.id] ?? 0).toBe(before - usedAmount);
      }
    }
  });

  test('the live simulation produces 17 primary outputs and delivers 15 primary inputs', () => {
    const liveProducers = INDUSTRY_TYPES.filter(
      (type) => type.outputCargoId !== null && type.productionPerDay > 0,
    );
    const liveBuyers = INDUSTRY_TYPES.filter((type) => type.inputCargoId !== null);
    const producedIds = new Set(liveProducers.map((type) => type.outputCargoId as string));
    const boughtIds = new Set(liveBuyers.map((type) => type.inputCargoId as string));
    expect(producedIds.size).toBe(17);
    expect(boughtIds.size).toBe(15);

    for (const cargo of SIM_CARGO_TYPES) {
      const producerType = liveProducers.find((type) => type.outputCargoId === cargo.id);
      if (producerType) {
        // Live production: the producer fills its linked stop and the truck loads the cargo.
        const sim = Simulation.newGame(SEED);
        const industry = sim.state.industries.find((ind) => ind.typeId === producerType.id);
        expect(industry).toBeDefined();
        if (!industry) continue;
        const stop = setupStop(sim, industry);
        for (let tick = 0; tick < SETTINGS.ticksPerDay; tick++) sim.tick();
        expect(stop.station.waiting).toBeGreaterThanOrEqual(1);
        expect(sim.addOrderAt(stop.stationTile.x, stop.stationTile.y).ok).toBe(true);
        expect(stop.truck.cargo).not.toBeNull();
        if (stop.truck.cargo) {
          expect(stop.truck.cargo.typeId).toBe(cargo.id);
          expect(Number.isInteger(stop.truck.cargo.amount)).toBe(true);
          expect(stop.truck.cargo.amount).toBeGreaterThan(0);
          expect(stop.truck.cargo.amount).toBeLessThanOrEqual(
            getTruckType(stop.truck.typeId).capacity,
          );
        }
        expect(stop.truck.trips).toBe(0);
      } else {
        // Chemicals and parcels are recipe outputs or by-products of live industries.
        expect(['chemicals', 'parcels']).toContain(cargo.id);
        const made = findProducerRecipe(cargo.id);
        expect(made).not.toBeNull();
        if (made) {
          expect(INDUSTRY_TYPES.some((type) => type.id === made.industryId)).toBe(true);
        }
      }

      const buyerType = liveBuyers.find((type) => type.inputCargoId === cargo.id);
      if (buyerType) {
        // Live delivery: the buyer stop unloads the cargo and pays the live cargo price.
        const sim = Simulation.newGame(SEED);
        const industry = sim.state.industries.find((ind) => ind.typeId === buyerType.id);
        expect(industry).toBeDefined();
        if (!industry) continue;
        const stop = setupStop(sim, industry);
        const amount = 2;
        stop.truck.cargo = { typeId: cargo.id, amount };
        const moneyBefore = sim.state.money;
        expect(sim.addOrderAt(stop.stationTile.x, stop.stationTile.y).ok).toBe(true);
        const payment = Math.round(
          ECONOMY.deliveryFee + cargo.payRatePerUnitPerTile * amount * ECONOMY.timeFactorMax,
        );
        expect(stop.truck.trips).toBe(1);
        expect(stop.truck.incomeTotal).toBe(payment);
        expect(sim.state.money).toBe(moneyBefore + payment);
        expect(stop.truck.cargo).toBeNull();
      } else {
        // Stone, machinery, goods and mail are secondary inputs in the catalog recipes.
        expect(['stone', 'machinery', 'goods', 'mail']).toContain(cargo.id);
      }
    }
  });

  test('the seven other live producer-to-buyer routes haul and pay end to end', () => {
    const legs: ReadonlyArray<readonly [string, string, string]> = [
      ['dairy', 'cold_store', 'milk'],
      ['mine', 'steel_mill', 'iron_ore'],
      ['coal_mine', 'power_plant', 'coal'],
      ['steel_mill', 'machine_works', 'steel'],
      ['oil_well', 'refinery', 'crude_oil'],
      ['refinery', 'fuel_depot', 'fuel'],
      ['chemical_plant', 'pharmacy', 'medicine'],
    ];
    for (const [producerTypeId, buyerTypeId, cargoId] of legs) {
      driveRoute(producerTypeId, buyerTypeId, cargoId);
    }
  });
});
