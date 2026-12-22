import { describe, expect, test } from 'bun:test';
import {
  CARGO_AGE_PROFILES,
  CARGO_CATALOG,
  getCargo,
  type CargoClass,
} from '../../src/data/cargo/catalog';
import {
  getStage2CargoData,
  STAGE2_AGE_PROFILE_NAMES,
  STAGE2_CARGO_BY_ID,
  STAGE2_CARGO_CLASSES,
  STAGE2_CARGO_ROSTER,
  STAGE2_MIN_CARGO_TYPES,
  STAGE2_ROSTER_IDS,
  stage2CargosForTownDemand,
  stage2CargosInClass,
  stage2CargosWithAgeProfile,
} from '../../src/data/cargo/stage2';
import {
  INDUSTRY_CHAINS,
  INDUSTRY_CATALOG,
  getIndustry,
} from '../../src/data/industries/catalog';
import {
  STAGE2_CARGO_ROUTES,
  stage2CargoRoute,
  stage2CargoStats,
  validateStage2CargoData,
  validateStage2ChainCoverage,
} from '../../src/sim/cargo/stage2';

describe('CRG-002 expanded cargo roster', () => {
  test('at least 12 cargo types exist with distinct classes, rates and age profiles', () => {
    expect(STAGE2_MIN_CARGO_TYPES).toBe(12);
    expect(STAGE2_CARGO_ROSTER.length).toBeGreaterThanOrEqual(STAGE2_MIN_CARGO_TYPES);
    expect(STAGE2_CARGO_ROSTER).toHaveLength(19);
    expect(STAGE2_ROSTER_IDS).toEqual(CARGO_CATALOG.map((cargo) => cargo.id));
    expect(validateStage2CargoData()).toEqual([]);

    const ids = STAGE2_CARGO_ROSTER.map((cargo) => cargo.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.isFrozen(STAGE2_CARGO_ROSTER)).toBe(true);
    expect(STAGE2_CARGO_ROSTER.every((cargo) => Object.isFrozen(cargo))).toBe(true);

    expect([...STAGE2_CARGO_CLASSES].sort()).toEqual(
      ['bulk', 'chilled', 'general', 'heavy', 'liquid', 'mail'].sort(),
    );
    expect([...STAGE2_AGE_PROFILE_NAMES].sort()).toEqual(
      Object.keys(CARGO_AGE_PROFILES).sort(),
    );
    expect(STAGE2_AGE_PROFILE_NAMES).toHaveLength(5);

    const stats = stage2CargoStats();
    expect(stats.cargoCount).toBe(19);
    expect(stats.distinctRates).toBe(19);
    expect(stats.classCounts).toEqual({
      general: 5,
      bulk: 5,
      liquid: 3,
      chilled: 3,
      heavy: 2,
      mail: 1,
    });
    expect(stats.ageProfileCounts).toEqual({
      dry: 14,
      post: 2,
      bread: 1,
      milk: 1,
      medicine: 1,
    });
    expect(stats.townDemandCounts).toEqual({ food: 2, goods: 1, fuel: 1, mail: 2 });
    expect(stats.producedCargoCount).toBe(19);
    expect(stats.consumedCargoCount).toBe(19);
    expect(stats.chainCoveredCargoCount).toBe(19);

    const rates = new Set(STAGE2_CARGO_ROSTER.map((cargo) => cargo.payRatePerUnitPerTile));
    expect(rates.size).toBe(STAGE2_CARGO_ROSTER.length);

    for (const cargo of STAGE2_CARGO_ROSTER) {
      const catalog = getCargo(cargo.id);
      expect(cargo.name).toBe(catalog.name);
      expect(cargo.cargoClass).toBe(catalog.cargoClass);
      expect(cargo.payRatePerUnitPerTile).toBe(catalog.payRatePerUnitPerTile);
      expect(cargo.color).toBe(catalog.color);
      expect(cargo.townDemand).toBe(catalog.townDemand);
      expect(cargo.age).toEqual(catalog.age);
      expect(cargo.ageProfile).not.toBeNull();
      expect(STAGE2_CARGO_BY_ID.get(cargo.id)).toBe(cargo);
      expect(getStage2CargoData(cargo.id)).toBe(cargo);
      expect(cargo.payRatePerUnitPerTile).toBeGreaterThan(0);
      expect(CARGO_AGE_PROFILES[cargo.ageProfile as keyof typeof CARGO_AGE_PROFILES].spoilDays)
        .toBe(cargo.age.spoilDays);
    }
    expect(() => getStage2CargoData('not_a_cargo')).toThrow('Unknown Stage 2 cargo');
  });

  test('data helpers group cargos by class, town demand and age profile', () => {
    const bulk = stage2CargosInClass('bulk' as CargoClass).map((cargo) => cargo.id);
    expect(bulk).toEqual(['grain', 'logs', 'stone', 'iron_ore', 'coal']);
    expect(stage2CargosInClass('heavy').map((cargo) => cargo.id)).toEqual([
      'steel',
      'machinery',
    ]);
    expect(stage2CargosInClass('mail').map((cargo) => cargo.id)).toEqual(['mail']);
    expect(stage2CargosForTownDemand('food').map((cargo) => cargo.id)).toEqual([
      'bread',
      'milk',
    ]);
    expect(stage2CargosForTownDemand('goods').map((cargo) => cargo.id)).toEqual(['goods']);
    expect(stage2CargosForTownDemand('fuel').map((cargo) => cargo.id)).toEqual(['fuel']);
    expect(stage2CargosForTownDemand('mail').map((cargo) => cargo.id)).toEqual([
      'mail',
      'parcels',
    ]);
    expect(stage2CargosWithAgeProfile('dry').map((cargo) => cargo.id)).toContain('grain');
    expect(stage2CargosWithAgeProfile('post').map((cargo) => cargo.id)).toEqual([
      'mail',
      'parcels',
    ]);
    expect(stage2CargosWithAgeProfile('medicine').map((cargo) => cargo.id)).toEqual([
      'medicine',
    ]);
  });

  test('all cargo types are produced and consumed by at least one industry', () => {
    expect(STAGE2_CARGO_ROUTES).toHaveLength(STAGE2_CARGO_ROSTER.length);
    expect(validateStage2ChainCoverage()).toEqual([]);

    for (const cargo of STAGE2_CARGO_ROSTER) {
      const route = stage2CargoRoute(cargo.id);
      expect(route.cargoId).toBe(cargo.id);
      expect(route.cargoClass).toBe(cargo.cargoClass);
      expect(route.payRatePerUnitPerTile).toBe(cargo.payRatePerUnitPerTile);
      expect(route.ageProfile).toBe(cargo.ageProfile);
      expect(route.townDemand).toBe(cargo.townDemand);
      expect(route.producerRecipes.length).toBeGreaterThan(0);
      expect(route.consumerRecipes.length).toBeGreaterThan(0);
      expect(route.producedBy.length).toBeGreaterThan(0);
      expect(route.consumedBy.length).toBeGreaterThan(0);
      expect(route.chains.length).toBeGreaterThan(0);
      for (const industryId of route.producedBy) {
        expect(getIndustry(industryId).kind).not.toBe('consumer');
      }
      for (const industryId of route.consumedBy) {
        expect(getIndustry(industryId).kind).not.toBe('producer');
      }
    }

    const grain = stage2CargoRoute('grain');
    expect(grain.producedBy).toEqual(['farm']);
    expect(grain.consumedBy).toEqual(['mill']);
    expect(grain.chains).toEqual(['food']);

    const bread = stage2CargoRoute('bread');
    expect(bread.producedBy).toEqual(['bakery']);
    expect(bread.consumedBy).toEqual(['market']);
    expect(bread.townDemand).toBe('food');

    const steel = stage2CargoRoute('steel');
    expect(steel.producedBy).toEqual(['steel_mill']);
    expect(steel.consumedBy).toEqual(['machine_works', 'factory']);
    expect(steel.chains).toEqual(['manufacturing', 'goods']);

    const fuel = stage2CargoRoute('fuel');
    expect(fuel.producedBy).toEqual(['refinery']);
    expect(fuel.consumedBy).toEqual(['fuel_depot', 'power_plant']);
    expect(fuel.townDemand).toBe('fuel');

    const chemicals = stage2CargoRoute('chemicals');
    expect(chemicals.producedBy).toEqual(['refinery']);
    expect(chemicals.consumedBy).toEqual(['chemical_plant']);
    expect(chemicals.chains).toEqual(['medicine']);

    const medicine = stage2CargoRoute('medicine');
    expect(medicine.producedBy).toEqual(['chemical_plant']);
    expect(medicine.consumedBy).toEqual(['pharmacy']);
    expect(medicine.ageProfile).toBe('medicine');

    const mail = stage2CargoRoute('mail');
    expect(mail.producedBy).toEqual(['post_office']);
    expect(mail.consumedBy).toEqual(['sorting_hub']);
    expect(mail.ageProfile).toBe('post');

    const parcels = stage2CargoRoute('parcels');
    expect(parcels.producedBy).toEqual(['post_office']);
    expect(parcels.consumedBy).toEqual(['sorting_hub']);
    expect(parcels.chains).toEqual(['mail']);
  });

  test('every catalog chain carries covered cargos with valid producer to consumer links', () => {
    const stats = stage2CargoStats();
    expect(stats.chainsUsed).toEqual(
      INDUSTRY_CHAINS.map((chain) => chain.id).sort(),
    );
    for (const chain of INDUSTRY_CHAINS) {
      const carried = STAGE2_CARGO_ROUTES.filter((route) => route.chains.includes(chain.id));
      expect(carried.length).toBeGreaterThan(0);
      for (const link of chain.links) {
        const route = stage2CargoRoute(link.cargoId);
        expect(route.producedBy).toContain(link.from);
        expect(route.consumedBy).toContain(link.to);
        expect(route.chains).toContain(chain.id);
      }
    }

    const planks = stage2CargoRoute('planks');
    expect(planks.chains).toEqual(['timber', 'goods']);
    expect(planks.consumedBy).toEqual(['furniture_workshop', 'factory']);
    expect(planks.producedBy).toEqual(['sawmill']);

    const goods = stage2CargoRoute('goods');
    expect(goods.producedBy).toEqual(['factory']);
    expect(goods.consumedBy).toEqual(['market']);
    expect(goods.chains).toEqual(['goods']);
    expect(goods.townDemand).toBe('goods');

    const machinery = stage2CargoRoute('machinery');
    expect(machinery.producedBy).toEqual(['machine_works']);
    expect(machinery.consumedBy).toEqual(['market']);
    expect(machinery.chains).toEqual(['manufacturing']);
  });

  test('validation reports short rosters, duplicate ids, bad rates and unknown cargos', () => {
    const shortErrors = validateStage2CargoData(STAGE2_CARGO_ROSTER.slice(0, 5));
    expect(shortErrors.some((error) => error.includes('at least 12 cargo types'))).toBe(true);
    expect(shortErrors.some((error) => error.includes('needs a '))).toBe(true);
    expect(shortErrors.some((error) => error.includes('distinct age profiles'))).toBe(true);

    const duplicate = STAGE2_CARGO_ROSTER[0];
    const duplicateErrors = validateStage2CargoData([...STAGE2_CARGO_ROSTER, duplicate]);
    expect(duplicateErrors.some((error) => error.includes('Duplicate Stage 2 cargo id'))).toBe(
      true,
    );

    const zeroRate = {
      ...STAGE2_CARGO_ROSTER[0],
      payRatePerUnitPerTile: 0,
    };
    const rateErrors = validateStage2CargoData([zeroRate, ...STAGE2_CARGO_ROSTER.slice(1)]);
    expect(rateErrors.some((error) => error.includes('positive pay rate'))).toBe(true);

    const badAge = {
      ...STAGE2_CARGO_ROSTER[0],
      age: { freshDays: 0, decayPerDay: 0, spoilDays: 0 },
      ageProfile: null,
    };
    const ageErrors = validateStage2CargoData([badAge, ...STAGE2_CARGO_ROSTER.slice(1)]);
    expect(ageErrors.some((error) => error.includes('decayPerDay'))).toBe(true);
    expect(ageErrors.some((error) => error.includes('ageProfile'))).toBe(true);

    const unknownErrors = validateStage2ChainCoverage(['grain', 'not_a_cargo']);
    expect(unknownErrors).toEqual(['Unknown cargo: not_a_cargo.']);
  });

  test('stage 2 cargo data and validation are deterministic and catalog-backed', () => {
    expect(validateStage2CargoData()).toEqual([]);
    expect(validateStage2CargoData(STAGE2_CARGO_ROSTER)).toEqual([]);
    expect(validateStage2ChainCoverage()).toEqual([]);
    // Repeated calls return the same values: no clock or unseeded random input.
    expect(stage2CargoStats()).toEqual(stage2CargoStats());
    expect(stage2CargosInClass('bulk' as CargoClass)).toEqual(
      stage2CargosInClass('bulk' as CargoClass),
    );
    for (const cargo of STAGE2_CARGO_ROSTER) {
      const catalog = getCargo(cargo.id);
      expect(catalog.id).toBe(cargo.id);
      expect(catalog.name).toBe(cargo.name);
      expect(catalog.cargoClass).toBe(cargo.cargoClass);
      expect(catalog.payRatePerUnitPerTile).toBe(cargo.payRatePerUnitPerTile);
      const route = stage2CargoRoute(cargo.id);
      expect(route.cargoId).toBe(cargo.id);
      expect(route.cargoClass).toBe(cargo.cargoClass);
      expect(route.payRatePerUnitPerTile).toBe(cargo.payRatePerUnitPerTile);
    }
    const industryCount: number = INDUSTRY_CATALOG.length;
    expect(industryCount).toBeGreaterThanOrEqual(18);
  });
});
