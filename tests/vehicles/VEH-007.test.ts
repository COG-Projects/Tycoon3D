import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import {
  COLOR_BLIND_SAFE_BASE_COLORS,
  CUSTOM_LIVERY_ID,
  DEFAULT_LIVERY_ID,
  LIVERIES,
  LIVERY_PATTERNS,
  LIVERY_TRANSPORTS,
  createCompanyLivery,
  createCustomLivery,
  getColorBlindSafeLiveries,
  getLivery,
  getTruckLiveryColors,
  getVehicleLiveryColors,
  isLiveryPattern,
  listLiveries,
  parseCompanyLivery,
  serializeCompanyLivery,
  validateCompanyLivery,
  type CompanyLivery,
  type LiveryPalette,
} from '../../src/data/vehicles/liveries';
import type {
  BoatVehicleType,
  PlaneVehicleType,
  TrainLocoVehicleType,
  TrainWagonVehicleType,
  TruckVehicleType,
  VehicleType,
} from '../../src/data/vehicles/types';

function byId(id: string): TruckVehicleType {
  const type = STAGE1_VEHICLE_TYPES.find((t) => t.id === id);
  if (!type) throw new Error(`Missing truck type ${id}`);
  return type;
}

const trainLoco: TrainLocoVehicleType = {
  id: 'livery_loco',
  name: 'Livery Loco',
  description: 'Test locomotive for liveries.',
  transport: 'train',
  role: 'loco',
  vehicleClass: 'freight',
  era: 1,
  introYear: 2000,
  purchaseCost: 12_000,
  runningCostPerDay: 6.5,
  reliability: 0.86,
  maxSpeed: 3.6,
  hill: 3,
  pullFree: 3,
  maxWagons: 5,
  primaryColor: 0x2f8f83,
  secondaryColor: 0xf1ede2,
  unlock: { starter: false, year: 2000, milestones: [], contract: null },
};

const trainWagon: TrainWagonVehicleType = {
  id: 'livery_wagon',
  name: 'Livery Wagon',
  description: 'Test wagon for liveries.',
  transport: 'train',
  role: 'wagon',
  vehicleClass: 'wagon',
  era: 1,
  introYear: 2000,
  purchaseCost: 2_400,
  runningCostPerDay: 1.2,
  reliability: 0.94,
  capacity: 34,
  speedLimit: 5.5,
  cargoClasses: ['general', 'heavy'],
  primaryColor: 0x2f8f83,
  secondaryColor: 0xf1ede2,
  unlock: { starter: false, year: 2000, milestones: [], contract: null },
};

const plane: PlaneVehicleType = {
  id: 'livery_plane',
  name: 'Livery Plane',
  description: 'Test aircraft for liveries.',
  transport: 'plane',
  vehicleClass: 'feeder',
  era: 1,
  introYear: 2000,
  purchaseCost: 12_000,
  runningCostPerDay: 7,
  reliability: 0.86,
  capacity: 12,
  speedTilesPerSec: 3.5,
  range: 32,
  minAirport: 'airstrip',
  cargoClasses: ['general', 'mail', 'chilled', 'heavy'],
  primaryColor: 0x4f7fc4,
  secondaryColor: 0xf4f0df,
  unlock: { starter: false, year: 2000, milestones: [], contract: null },
};

const boat: BoatVehicleType = {
  id: 'livery_boat',
  name: 'Livery Boat',
  description: 'Test ship for liveries.',
  transport: 'boat',
  vehicleClass: 'barge',
  era: 1,
  introYear: 2000,
  purchaseCost: 9_000,
  runningCostPerDay: 4.5,
  reliability: 0.87,
  capacity: 30,
  speedTilesPerSec: 1.8,
  draft: 0,
  cargoClasses: ['bulk', 'general'],
  primaryColor: 0x8a5a36,
  secondaryColor: 0xf4f0df,
  unlock: { starter: false, year: 2000, milestones: [], contract: null },
};

describe('VEH-007 liveries and company colors', () => {
  test('livery data is valid, unique and covers all transports and patterns', () => {
    expect(LIVERIES.length).toBeGreaterThanOrEqual(12);
    expect(new Set(LIVERIES.map((l) => l.id)).size).toBe(LIVERIES.length);
    expect(new Set(LIVERIES.map((l) => l.name)).size).toBe(LIVERIES.length);
    expect([...LIVERY_TRANSPORTS]).toEqual(['truck', 'train', 'plane', 'boat']);
    expect([...LIVERY_PATTERNS]).toEqual(['solid', 'stripe', 'split', 'band']);

    const pairs = new Set<string>();
    for (const livery of LIVERIES) {
      expect(livery.id.length).toBeGreaterThan(0);
      expect(livery.name.length).toBeGreaterThan(0);
      expect(livery.description.length).toBeGreaterThan(0);
      expect(Number.isInteger(livery.primaryColor)).toBe(true);
      expect(Number.isInteger(livery.secondaryColor)).toBe(true);
      expect(livery.primaryColor).toBeGreaterThanOrEqual(0);
      expect(livery.secondaryColor).toBeGreaterThanOrEqual(0);
      expect(livery.primaryColor).toBeLessThanOrEqual(0xffffff);
      expect(livery.secondaryColor).toBeLessThanOrEqual(0xffffff);
      expect(livery.primaryColor).not.toBe(livery.secondaryColor);
      expect(isLiveryPattern(livery.pattern)).toBe(true);
      expect(typeof livery.colorBlindSafe).toBe('boolean');
      pairs.add(`${livery.primaryColor}/${livery.secondaryColor}`);
    }
    expect(pairs.size).toBe(LIVERIES.length);

    expect(isLiveryPattern('checker')).toBe(false);
    expect(isLiveryPattern(7)).toBe(false);
    expect(getLivery(DEFAULT_LIVERY_ID)).toBe(LIVERIES[0]);
    expect(() => getLivery('no_such_livery')).toThrow('Unknown livery: no_such_livery');
  });

  test('color-blind-safe palettes exist and use only Okabe-Ito base colors', () => {
    const safe = getColorBlindSafeLiveries();
    expect(safe.length).toBeGreaterThanOrEqual(4);
    const baseColors = new Set<number>(COLOR_BLIND_SAFE_BASE_COLORS);
    expect(baseColors.size).toBeGreaterThanOrEqual(6);

    for (const livery of safe) {
      expect(livery.colorBlindSafe).toBe(true);
      expect(baseColors.has(livery.primaryColor)).toBe(true);
      expect(baseColors.has(livery.secondaryColor)).toBe(true);
      expect(livery.primaryColor).not.toBe(livery.secondaryColor);
      expect(livery.pattern).toBeString();
    }
    expect(safe.map((l) => l.id)).toContain('cb_orange_blue');

    const standard = listLiveries().filter((l) => !l.colorBlindSafe);
    expect(standard.length).toBeGreaterThanOrEqual(6);
    for (const livery of standard) {
      expect(livery.colorBlindSafe).toBe(false);
      expect(baseColors.has(livery.primaryColor) && baseColors.has(livery.secondaryColor)).toBe(false);
    }

    expect(listLiveries()).toEqual([...LIVERIES]);
    expect(listLiveries({ colorBlindSafeOnly: true })).toEqual(safe);
    expect(listLiveries({ colorBlindSafeOnly: false })).toEqual([...LIVERIES]);
  });

  test('livery selection returns fresh company livery data and supports custom colors', () => {
    const fallback = createCompanyLivery();
    expect(fallback).toEqual({
      liveryId: DEFAULT_LIVERY_ID,
      primaryColor: 0xd6493a,
      secondaryColor: 0xf1ede2,
      pattern: 'stripe',
      colorBlindSafe: false,
    });
    expect(fallback).not.toBe(LIVERIES[0]);

    const safe: CompanyLivery = createCompanyLivery('cb_orange_blue');
    expect(safe).toEqual({
      liveryId: 'cb_orange_blue',
      primaryColor: 0xe69f00,
      secondaryColor: 0x0072b2,
      pattern: 'stripe',
      colorBlindSafe: true,
    });
    expect(createCompanyLivery('cb_orange_blue')).not.toBe(safe);
    expect(createCompanyLivery('cb_yellow_blue').colorBlindSafe).toBe(true);
    expect(() => createCompanyLivery('missing_palette')).toThrow('Unknown livery: missing_palette');

    const custom = createCustomLivery(0x123456, 0xabcdef, 'band');
    expect(custom).toEqual({
      liveryId: CUSTOM_LIVERY_ID,
      primaryColor: 0x123456,
      secondaryColor: 0xabcdef,
      pattern: 'band',
      colorBlindSafe: false,
    });
    expect(createCustomLivery(0, 0xffffff)).toEqual({
      liveryId: CUSTOM_LIVERY_ID,
      primaryColor: 0,
      secondaryColor: 0xffffff,
      pattern: 'solid',
      colorBlindSafe: false,
    });
    expect(() => createCustomLivery(-1, 0xffffff)).toThrow('24-bit RGB');
    expect(() => createCustomLivery(0x1000000, 0xffffff)).toThrow('24-bit RGB');
    expect(() => createCustomLivery(1.5, 0xffffff)).toThrow('24-bit RGB');
    expect(() => createCustomLivery(Number.NaN, 0xffffff)).toThrow('24-bit RGB');
    expect(() => createCustomLivery(0x123456, 0x654321, 'checker' as 'solid')).toThrow('Unknown livery pattern');
  });

  test('trucks use the chosen livery colors; trains, planes and boats use company color plus type accent', () => {
    const small = byId('small_truck'); // base cab 0xd6493a, box 0xf1ede2
    const blue = createCompanyLivery('ocean_blue');
    expect(getTruckLiveryColors(blue, small)).toEqual({
      cabColor: 0x2f6fb0,
      boxColor: 0xf2f5f8,
      pattern: 'solid',
    });
    expect(getTruckLiveryColors(blue, small).cabColor).not.toBe(small.cabColor);
    expect(getTruckLiveryColors(blue, small).boxColor).not.toBe(small.boxColor);

    // Choosing another livery changes the truck render colors; type colors do not leak through.
    const safe = createCompanyLivery('cb_orange_blue');
    const tipper = byId('quarry_tipper');
    expect(getTruckLiveryColors(safe, tipper)).toEqual({
      cabColor: 0xe69f00,
      boxColor: 0x0072b2,
      pattern: 'stripe',
    });
    expect(getTruckLiveryColors(safe, tipper)).not.toEqual(getTruckLiveryColors(blue, tipper));

    // Truck generic colors map to cab and box.
    expect(getVehicleLiveryColors(safe, small)).toEqual({
      primaryColor: 0xe69f00,
      secondaryColor: 0x0072b2,
      pattern: 'stripe',
    });

    // Trains (loco and wagons), planes and boats: company primary with the type secondary accent.
    const otherTypes: VehicleType[] = [trainLoco, trainWagon, plane, boat];
    for (const type of otherTypes) {
      expect(type.transport).not.toBe('truck');
      expect(getVehicleLiveryColors(safe, type)).toEqual({
        primaryColor: safe.primaryColor,
        secondaryColor: type.secondaryColor,
        pattern: safe.pattern,
      });
    }
    expect(getVehicleLiveryColors(safe, trainLoco).secondaryColor).toBe(0xf1ede2);
    expect(getVehicleLiveryColors(safe, plane).secondaryColor).toBe(0xf4f0df);
    expect(getVehicleLiveryColors(safe, boat).secondaryColor).toBe(0xf4f0df);
    expect(getVehicleLiveryColors(safe, trainWagon).primaryColor).toBe(safe.primaryColor);

    // Custom colors also apply to trucks.
    const custom = createCustomLivery(0x112233, 0x445566, 'split');
    expect(getTruckLiveryColors(custom, byId('box_truck'))).toEqual({
      cabColor: 0x112233,
      boxColor: 0x445566,
      pattern: 'split',
    });
  });

  test('company livery saves and loads without loss and rejects invalid saved data', () => {
    for (const palette of LIVERIES as readonly LiveryPalette[]) {
      const livery = createCompanyLivery(palette.id);
      const serialized = serializeCompanyLivery(livery);
      expect(typeof serialized).toBe('string');
      const parsed = parseCompanyLivery(serialized);
      expect(parsed).toEqual(livery);
      expect(parsed).not.toBe(livery);
      expect(JSON.parse(serialized)).toEqual(livery);
    }

    const custom = createCustomLivery(0x102030, 0xf0e0d0, 'band');
    const customRoundTrip = parseCompanyLivery(serializeCompanyLivery(custom));
    expect(customRoundTrip).toEqual(custom);
    expect(customRoundTrip?.liveryId).toBe(CUSTOM_LIVERY_ID);

    expect(parseCompanyLivery('{bad json')).toBeNull();
    expect(parseCompanyLivery('null')).toBeNull();
    expect(parseCompanyLivery('[]')).toBeNull();
    expect(validateCompanyLivery(null)).toBeNull();
    expect(validateCompanyLivery({})).toBeNull();
    expect(validateCompanyLivery({ ...custom, liveryId: '' })).toBeNull();
    expect(validateCompanyLivery({ ...custom, primaryColor: -1 })).toBeNull();
    expect(validateCompanyLivery({ ...custom, secondaryColor: 0x1000000 })).toBeNull();
    expect(validateCompanyLivery({ ...custom, primaryColor: 1.5 })).toBeNull();
    expect(validateCompanyLivery({ ...custom, pattern: 'checker' })).toBeNull();
    expect(validateCompanyLivery({ ...custom, colorBlindSafe: true })).toBeNull();
    expect(validateCompanyLivery({ ...custom, liveryId: 'unknown' })).toBeNull();
    expect(validateCompanyLivery({ ...custom, liveryId: undefined })).toBeNull();

    // Preset liveries must keep exact palette values.
    const preset = createCompanyLivery('cb_sky_vermillion');
    expect(validateCompanyLivery({ ...preset, primaryColor: 0xffffff })).toBeNull();
    expect(validateCompanyLivery({ ...preset, secondaryColor: 0x000000 })).toBeNull();
    expect(validateCompanyLivery({ ...preset, pattern: 'solid' })).toBeNull();
    expect(validateCompanyLivery({ ...preset, colorBlindSafe: false })).toBeNull();
    expect(validateCompanyLivery(preset)).toEqual(preset);

    expect(() => serializeCompanyLivery({ ...preset, primaryColor: -5 })).toThrow('Company livery is not valid.');
    expect(() => serializeCompanyLivery({ ...custom, colorBlindSafe: true })).toThrow('Company livery is not valid.');
    expect(() => serializeCompanyLivery({ ...custom, liveryId: 'nope' })).toThrow('Company livery is not valid.');
  });

  test('livery source is plain TypeScript with no Three.js imports', () => {
    const root = path.resolve(import.meta.dir, '../..');
    const source = readFileSync(path.join(root, 'src/data/vehicles/liveries.ts'), 'utf8');
    expect(source).not.toMatch(/\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/);
  });
});
