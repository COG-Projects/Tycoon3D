import { describe, expect, test } from 'bun:test';
import { CARGO_CATALOG, getCargo } from '../../src/data/cargo/catalog';
import { CARGO_TYPES, getCargoType } from '../../src/data/cargoTypes';
import {
  INDUSTRY_MODEL_BUILDERS,
  INDUSTRY_TYPES,
  getIndustryType,
  type IndustryKind,
  type IndustryModel,
} from '../../src/data/industries';
import {
  INDUSTRY_CATALOG,
  getIndustry,
  recipesForIndustry,
} from '../../src/data/industries/catalog';
import { SETTINGS } from '../../src/data/settings';
import { validateGameState } from '../../src/save';
import { generateIndustries } from '../../src/sim/industryGen';
import { meetsPlacementHint, placementHintFor } from '../../src/sim/industryPlacement';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { IndustryState } from '../../src/sim/types';

const LEGACY_INDUSTRY_IDS = [
  'farm',
  'mill',
  'bakery',
  'market',
  'logging_camp',
  'sawmill',
  'furniture_workshop',
  'furniture_store',
] as const;

const LEGACY_CARGO_IDS = ['grain', 'flour', 'bread', 'logs', 'planks', 'furniture'] as const;

const PLACEMENT_SEEDS = [
  1, 2, 3, 7, 42, 1337, 2024, 9917, 12345, 31337, 424242, 1000, 1019, 5555, 7777, 8888, 9001,
  2025, 2026, 99999,
] as const;

const HILLS_TYPES = ['quarry', 'mine', 'coal_mine'] as const;
const WATER_TYPES = ['oil_well', 'refinery', 'power_plant', 'chemical_plant'] as const;

interface FrozenIndustry {
  id: string;
  name: string;
  kind: IndustryKind;
  description: string;
  model: IndustryModel;
  footprint: readonly (readonly [number, number])[];
  wallColor: number;
  roofColor: number;
  accentColor: number;
  inputCargoId: string | null;
  outputCargoId: string | null;
  productionPerDay: number;
  maxStock: number;
  inputCap: number;
}

interface FrozenCargo {
  id: string;
  name: string;
  description: string;
  payRatePerUnitPerTile: number;
  color: number;
}

// Frozen values of the original eight live industries before the catalog widening (CRG-019).
const FROZEN_INDUSTRIES: readonly FrozenIndustry[] = [
  {
    id: 'farm',
    name: 'Farm',
    kind: 'producer',
    description: 'Grows grain. A truck stop next to the farm loads grain.',
    model: 'farm',
    footprint: [
      [-1, 0],
      [0, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
      [0, 2],
    ],
    wallColor: 0xf1e2c2,
    roofColor: 0xa64532,
    accentColor: 0xe0b84f,
    inputCargoId: null,
    outputCargoId: 'grain',
    productionPerDay: 1.5,
    maxStock: 10,
    inputCap: 0,
  },
  {
    id: 'mill',
    name: 'Grain Mill',
    kind: 'processor',
    description: 'Turns grain into flour. Its stop unloads grain and loads flour.',
    model: 'mill',
    footprint: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [1, 2],
      [2, 2],
    ],
    wallColor: 0xe3d6bd,
    roofColor: 0x8f4b38,
    accentColor: 0xd7a84b,
    inputCargoId: 'grain',
    outputCargoId: 'flour',
    productionPerDay: 1.4,
    maxStock: 10,
    inputCap: 10,
  },
  {
    id: 'bakery',
    name: 'Bakery',
    kind: 'processor',
    description: 'Bakes flour into bread. Its stop unloads flour and loads bread.',
    model: 'bakery',
    footprint: [
      [-1, 0],
      [0, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [0, 2],
    ],
    wallColor: 0xf0dfc0,
    roofColor: 0xa54a36,
    accentColor: 0xe6a23c,
    inputCargoId: 'flour',
    outputCargoId: 'bread',
    productionPerDay: 1.3,
    maxStock: 10,
    inputCap: 10,
  },
  {
    id: 'market',
    name: 'Market',
    kind: 'consumer',
    description:
      'Sells bread, goods and machinery. A truck stop next to it unloads them for money.',
    model: 'market',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [1, 1],
      [0, 2],
      [1, 2],
      [2, 2],
    ],
    wallColor: 0xf2e6c8,
    roofColor: 0x2f8f83,
    accentColor: 0xf0b13e,
    inputCargoId: 'bread',
    outputCargoId: null,
    productionPerDay: 0,
    maxStock: 0,
    inputCap: 0,
  },
  {
    id: 'logging_camp',
    name: 'Logging Camp',
    kind: 'producer',
    description: 'Cuts logs in the forest. A truck stop next to it loads logs.',
    model: 'logging_camp',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [1, 1],
      [0, 2],
      [1, 2],
    ],
    wallColor: 0xa5714a,
    roofColor: 0x4d5a3a,
    accentColor: 0xd9b27c,
    inputCargoId: null,
    outputCargoId: 'logs',
    productionPerDay: 1.5,
    maxStock: 10,
    inputCap: 0,
  },
  {
    id: 'sawmill',
    name: 'Sawmill',
    kind: 'processor',
    description: 'Cuts logs into planks. Its stop unloads logs and loads planks.',
    model: 'sawmill',
    footprint: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [2, 2],
      [3, 2],
    ],
    wallColor: 0xb28a62,
    roofColor: 0x8f4a3b,
    accentColor: 0xe0c18a,
    inputCargoId: 'logs',
    outputCargoId: 'planks',
    productionPerDay: 1.4,
    maxStock: 10,
    inputCap: 10,
  },
  {
    id: 'furniture_workshop',
    name: 'Furniture Workshop',
    kind: 'processor',
    description: 'Makes furniture from planks. Its stop unloads planks and loads furniture.',
    model: 'furniture_workshop',
    footprint: [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [0, 2],
      [1, 2],
      [2, 2],
    ],
    wallColor: 0xc98f66,
    roofColor: 0x4f5d68,
    accentColor: 0x3f8f86,
    inputCargoId: 'planks',
    outputCargoId: 'furniture',
    productionPerDay: 1.3,
    maxStock: 10,
    inputCap: 10,
  },
  {
    id: 'furniture_store',
    name: 'Furniture Store',
    kind: 'consumer',
    description: 'Buys furniture. A truck stop next to it unloads furniture for money.',
    model: 'furniture_store',
    footprint: [
      [0, 0],
      [1, 0],
      [2, 0],
      [2, 1],
      [2, 2],
      [1, 2],
    ],
    wallColor: 0xd8dde0,
    roofColor: 0x34495e,
    accentColor: 0x2f8f83,
    inputCargoId: 'furniture',
    outputCargoId: null,
    productionPerDay: 0,
    maxStock: 0,
    inputCap: 0,
  },
];

// Frozen values of the original six live cargo types before the catalog widening (CRG-019).
const FROZEN_CARGOS: readonly FrozenCargo[] = [
  {
    id: 'grain',
    name: 'Grain',
    description: 'Raw grain from farms. Mills turn it into flour.',
    payRatePerUnitPerTile: 1.45,
    color: 0xd9b04a,
  },
  {
    id: 'flour',
    name: 'Flour',
    description: 'Milled grain. Bakeries turn it into bread.',
    payRatePerUnitPerTile: 2.15,
    color: 0xf2e8cf,
  },
  {
    id: 'bread',
    name: 'Bread',
    description: 'Fresh bread for markets.',
    payRatePerUnitPerTile: 3.15,
    color: 0xc9853f,
  },
  {
    id: 'logs',
    name: 'Logs',
    description: 'Cut timber from logging camps. Sawmills turn it into planks.',
    payRatePerUnitPerTile: 1.35,
    color: 0x8a5a36,
  },
  {
    id: 'planks',
    name: 'Planks',
    description: 'Cut planks. Furniture workshops turn them into furniture.',
    payRatePerUnitPerTile: 2.05,
    color: 0xdcb780,
  },
  {
    id: 'furniture',
    name: 'Furniture',
    description: 'Finished furniture for furniture stores.',
    payRatePerUnitPerTile: 3.4,
    color: 0x2f8f83,
  },
];

function countTypes(industries: readonly IndustryState[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const ind of industries) counts.set(ind.typeId, (counts.get(ind.typeId) ?? 0) + 1);
  return counts;
}

// Build a clean v7-shaped save with only the original eight industries. Works before and after
// FND-007 bumps SAVE_VERSION to 8: v8-only fields are left out and truck is null.
function makeV7LegacyFixture(): Record<string, unknown> {
  const fresh = Simulation.newGame(2024).state as unknown as Record<string, unknown>;
  const legacy = new Set<string>(LEGACY_INDUSTRY_IDS);
  const industries = (fresh.industries as IndustryState[]).filter((ind) => legacy.has(ind.typeId));
  return {
    version: 7,
    seed: fresh.seed,
    mapSize: fresh.mapSize,
    heights: fresh.heights,
    roads: fresh.roads,
    money: fresh.money,
    buildSpend: fresh.buildSpend,
    day: fresh.day,
    tickInDay: fresh.tickInDay,
    nextId: fresh.nextId,
    industries,
    towns: fresh.towns,
    depots: fresh.depots,
    stations: fresh.stations,
    truck: null,
  };
}

describe('CRG-020 legacy industry and cargo parity', () => {
  test('original 8 industry types keep frozen live values and match the catalog', () => {
    expect(INDUSTRY_TYPES.slice(0, LEGACY_INDUSTRY_IDS.length).map((type) => type.id)).toEqual([
      ...LEGACY_INDUSTRY_IDS,
    ]);
    expect(INDUSTRY_CATALOG.slice(0, LEGACY_INDUSTRY_IDS.length).map((def) => def.id)).toEqual([
      ...LEGACY_INDUSTRY_IDS,
    ]);

    for (const frozen of FROZEN_INDUSTRIES) {
      const live = getIndustryType(frozen.id);
      expect(live).toEqual(frozen);

      const catalog = getIndustry(frozen.id);
      expect(catalog.name).toBe(frozen.name);
      expect(catalog.kind).toBe(frozen.kind);
      expect(catalog.description).toBe(frozen.description);
      expect(catalog.model).toBe(frozen.model);
      expect(catalog.footprint).toEqual(frozen.footprint);
      expect(catalog.wallColor).toBe(frozen.wallColor);
      expect(catalog.roofColor).toBe(frozen.roofColor);
      expect(catalog.accentColor).toBe(frozen.accentColor);
      expect(catalog.storage.outputCap).toBe(frozen.maxStock);
      expect(catalog.storage.inputCap).toBe(frozen.inputCap);
      expect(INDUSTRY_MODEL_BUILDERS[catalog.model]).toBe(live.model);

      const recipes = recipesForIndustry(frozen.id);
      const inputs = recipes.flatMap((recipe) => recipe.inputs.map((io) => io.cargoId));
      const outputs = recipes.flatMap((recipe) =>
        [...recipe.outputs, ...recipe.byproducts].map((io) => io.cargoId),
      );
      if (frozen.inputCargoId === null) {
        expect(inputs).toEqual([]);
      } else {
        expect(inputs).toContain(frozen.inputCargoId);
      }
      if (frozen.outputCargoId === null) {
        expect(outputs).toEqual([]);
      } else {
        expect(outputs).toContain(frozen.outputCargoId);
        let rate = 0;
        for (const recipe of recipes) {
          for (const io of [...recipe.outputs, ...recipe.byproducts]) {
            if (io.cargoId === frozen.outputCargoId) rate += io.amount * recipe.batchesPerDay;
          }
        }
        expect(rate).toBeCloseTo(frozen.productionPerDay, 10);
      }
    }
  });

  test('original 6 cargo types keep frozen live values and match the catalog', () => {
    expect(CARGO_TYPES.slice(0, LEGACY_CARGO_IDS.length).map((cargo) => cargo.id)).toEqual([
      ...LEGACY_CARGO_IDS,
    ]);
    expect(CARGO_CATALOG.slice(0, LEGACY_CARGO_IDS.length).map((cargo) => cargo.id)).toEqual([
      ...LEGACY_CARGO_IDS,
    ]);

    for (const frozen of FROZEN_CARGOS) {
      const live = getCargoType(frozen.id);
      expect(live).toEqual(frozen);

      const catalog = getCargo(frozen.id);
      expect(catalog.name).toBe(frozen.name);
      expect(catalog.description).toBe(frozen.description);
      expect(catalog.payRatePerUnitPerTile).toBe(frozen.payRatePerUnitPerTile);
      expect(catalog.color).toBe(frozen.color);
    }
  });

  test('live placement rule: all 24 types appear once on each of 20 seeds; hints fall back only on synthetic maps without hills or water', () => {
    expect(INDUSTRY_TYPES.length).toBe(24);

    for (const seed of PLACEMENT_SEEDS) {
      const sim = Simulation.newGame(seed);
      const { industries, heights, mapSize: size } = sim.state;
      expect(industries.length).toBe(24);
      const counts = countTypes(industries);
      for (const type of INDUSTRY_TYPES) expect(counts.get(type.id)).toBe(1);

      // Real generated maps have hills and water, so every hills/near-water hint is met.
      for (const ind of industries) {
        const hint = placementHintFor(ind.typeId);
        if (hint.minPadHeight > 1 || hint.nearWater) {
          expect(meetsPlacementHint(ind.typeId, heights, size, ind.tiles)).toBe(true);
        }
      }
    }

    // Synthetic flat map: no hills and no water, so hills and near-water hints fall back.
    const size = SETTINGS.mapSize;
    const flat = new Array<number>(size * size).fill(1);
    const flatIndustries = generateIndustries(flat, size, 77);
    expect(flatIndustries.length).toBe(24);
    const flatCounts = countTypes(flatIndustries);
    for (const type of INDUSTRY_TYPES) expect(flatCounts.get(type.id)).toBe(1);
    for (const ind of flatIndustries) {
      const hint = placementHintFor(ind.typeId);
      if (hint.minPadHeight > 1 || hint.nearWater) {
        expect(meetsPlacementHint(ind.typeId, flat, size, ind.tiles)).toBe(false);
      }
    }

    // Synthetic hills-only map: hills hints hold, near-water hints fall back.
    const hillsOnly = new Array<number>(size * size).fill(1);
    for (let y = 10; y < 50; y++) {
      for (let x = 10; x < 50; x++) hillsOnly[y * size + x] = 2;
    }
    const hillIndustries = generateIndustries(hillsOnly, size, 88);
    expect(hillIndustries.length).toBe(24);
    const hillCounts = countTypes(hillIndustries);
    for (const type of INDUSTRY_TYPES) expect(hillCounts.get(type.id)).toBe(1);
    const byType = new Map(hillIndustries.map((ind) => [ind.typeId, ind]));
    for (const id of HILLS_TYPES) {
      const ind = byType.get(id);
      expect(ind).toBeDefined();
      if (ind) expect(meetsPlacementHint(id, hillsOnly, size, ind.tiles)).toBe(true);
    }
    for (const id of WATER_TYPES) {
      const ind = byType.get(id);
      expect(ind).toBeDefined();
      if (ind) expect(meetsPlacementHint(id, hillsOnly, size, ind.tiles)).toBe(false);
    }
  });

  test('v7 save fixture with the 8 legacy industries loads (validates at v7, migrates after FND-007)', () => {
    const fixture = makeV7LegacyFixture();
    expect(fixture.version).toBe(7);
    expect((fixture.industries as IndustryState[]).length).toBe(8);
    expect(
      (fixture.industries as IndustryState[]).map((ind) => ind.typeId).sort(),
    ).toEqual([...LEGACY_INDUSTRY_IDS].sort());

    const loaded = validateGameState(JSON.parse(JSON.stringify(fixture)));
    expect(loaded).not.toBeNull();
    if (!loaded) return;
    expect(loaded.version).toBe(SAVE_VERSION);
    expect(loaded.industries.length).toBe(8);
    expect(loaded.industries.map((ind) => ind.typeId).sort()).toEqual(
      [...LEGACY_INDUSTRY_IDS].sort(),
    );
    expect(loaded.money).toBe(fixture.money as number);
    expect(loaded.roads).toEqual(fixture.roads as boolean[]);
    expect(loaded.towns).toEqual(fixture.towns);
  });
});
