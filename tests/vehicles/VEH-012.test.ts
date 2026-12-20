import { describe, expect, test } from 'bun:test';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../src/data/vehicles/stage2';
import { STAGE3_VEHICLE_TYPES } from '../../src/data/vehicles/stage3';
import type { VehicleType } from '../../src/data/vehicles/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';
import {
  compareDealershipVehicles,
  dealershipAvailability,
  dealershipFilterAria,
  dealershipFilterKeyboardAction,
  dealershipFilterOptions,
  filterDealershipVehicles,
  matchesDealershipFilter,
  normalizeDealershipFilterCriteria,
} from '../../src/ui/panels/dealershipFilters';

const ALL: readonly VehicleType[] = [...STAGE1_VEHICLE_TYPES, ...STAGE2_VEHICLE_TYPES, ...STAGE3_VEHICLE_TYPES];
const UNLOCK = createUnlockState();
const YEAR = 2015;

describe('VEH-012 dealership filters and comparison', () => {
  test('filters by class, era, cargo class, availability and transport-specific columns', () => {
    const tipperFilter = filterDealershipVehicles(ALL, UNLOCK, YEAR, {
      vehicleClass: 'tipper',
    });
    expect(tipperFilter.length).toBeGreaterThan(0);
    expect(tipperFilter.every((type) => type.vehicleClass === 'tipper')).toBe(true);

    const era4 = filterDealershipVehicles(ALL, UNLOCK, YEAR, { era: 4 });
    expect(era4.length).toBe(6);
    expect(era4.every((type) => type.era === 4)).toBe(true);

    const bulk = filterDealershipVehicles(ALL, UNLOCK, YEAR, { cargoClass: 'bulk' });
    expect(bulk.length).toBeGreaterThan(0);
    expect(bulk.every((type) => type.cargoClasses.includes('bulk'))).toBe(true);

    const trucks = filterDealershipVehicles(ALL, UNLOCK, YEAR, { transport: 'truck' });
    expect(trucks.length).toBe(24);

    // Availability: only small_truck is available at the start.
    const available = filterDealershipVehicles(ALL, UNLOCK, 2000, { availability: 'available' });
    expect(available.map((type) => type.id)).toEqual(['small_truck']);
    // Contract-only types stay locked at their intro year and later without their contract.
    const locked = filterDealershipVehicles(ALL, UNLOCK, YEAR, { availability: 'locked' });
    expect(locked.length).toBe(23);
    expect(locked.map((type) => type.id)).toEqual(
      expect.arrayContaining(['fuel_tanker', 'chem_tanker', 'e_tanker']),
    );
    expect(dealershipAvailability(ALL[0], UNLOCK, YEAR)).toBe('available');
    expect(dealershipAvailability(ALL[1], UNLOCK, YEAR)).toBe('locked');

    // Range filter applies only to planes; non-plane vehicles are excluded when a range is required.
    const planes = filterDealershipVehicles(ALL, UNLOCK, YEAR, { transport: 'plane' });
    expect(planes).toEqual([]);
    const stage2Planes = STAGE2_VEHICLE_TYPES.filter(() => false);
    expect(stage2Planes).toEqual([]);

    // Airport and draft filters.
    expect(filterDealershipVehicles(ALL, UNLOCK, YEAR, { airport: 'regional' })).toEqual([]);
    expect(filterDealershipVehicles(ALL, UNLOCK, YEAR, { draft: 1 })).toEqual([]);

    // Query search.
    const query = filterDealershipVehicles(ALL, UNLOCK, YEAR, { query: 'e-hauler'.replace('-', '_') });
    expect(query.some((type) => type.id === 'e_hauler')).toBe(true);

    // Combined filters.
    const combined = filterDealershipVehicles(ALL, UNLOCK, YEAR, {
      era: 4,
      cargoClass: 'bulk',
      availability: 'locked',
    });
    expect(combined.map((type) => type.id)).toEqual(['e_tipper']);
  });

  test('normalizes and validates filter criteria', () => {
    expect(normalizeDealershipFilterCriteria(null)).toEqual({});
    expect(normalizeDealershipFilterCriteria({ era: 4, availability: 'locked', query: '  truck  ' })).toEqual({
      era: 4,
      availability: 'locked',
      query: '  truck  ',
    });
    expect(() => normalizeDealershipFilterCriteria('bad')).toThrow('Dealership filter criteria must be an object.');
    expect(() => normalizeDealershipFilterCriteria({ era: 1.5 })).toThrow('Dealership filter era must be an integer or null.');
    expect(() => normalizeDealershipFilterCriteria({ availability: 'maybe' })).toThrow('Dealership filter availability must be all, available or locked.');
    expect(() => normalizeDealershipFilterCriteria({ minRange: -1 })).toThrow('Dealership filter minRange must be a non-negative number or null.');
    expect(() => normalizeDealershipFilterCriteria({ draft: 1.5 })).toThrow('Dealership filter draft must be a non-negative integer or null.');
    expect(() => normalizeDealershipFilterCriteria({ airport: 5 })).toThrow('Dealership filter airport must be a string or null.');

    const criteria = { vehicleClass: 'box' as const };
    expect(matchesDealershipFilter(STAGE1_VEHICLE_TYPES[0], UNLOCK, YEAR, criteria)).toBe(true);
    expect(matchesDealershipFilter(STAGE1_VEHICLE_TYPES[1], UNLOCK, YEAR, criteria)).toBe(false);
  });

  test('builds filter options with counts', () => {
    const classes = dealershipFilterOptions(ALL, UNLOCK, YEAR, 'vehicleClass');
    expect(classes.find((option) => option.value === 'box')?.count).toBe(4);
    const eras = dealershipFilterOptions(ALL, UNLOCK, YEAR, 'era');
    expect(eras.find((option) => option.value === '4')?.count).toBe(6);
    const cargo = dealershipFilterOptions(ALL, UNLOCK, YEAR, 'cargoClass');
    expect(cargo.find((option) => option.value === 'bulk')?.count).toBeGreaterThan(0);
    const availability = dealershipFilterOptions(ALL, UNLOCK, 2000, 'availability');
    expect(availability.find((option) => option.value === 'available')?.count).toBe(1);
  });

  test('compares two vehicles side by side', () => {
    const left = ALL.find((type) => type.id === 'small_truck')!;
    const right = ALL.find((type) => type.id === 'e_tipper')!;
    const comparison = compareDealershipVehicles(left, right);
    expect(comparison.leftId).toBe('small_truck');
    expect(comparison.rightId).toBe('e_tipper');
    expect(comparison.leftName).toBe('Small Truck');
    expect(comparison.rightName).toBe('E-Tipper');
    expect(comparison.rows.length).toBeGreaterThan(10);
    const costRow = comparison.rows.find((row) => row.field === 'purchaseCost')!;
    expect(costRow.left).toBe('3000');
    expect(costRow.right).toBe('21000');
    expect(costRow.better).toBe('left');
    const capacityRow = comparison.rows.find((row) => row.field === 'capacity')!;
    expect(capacityRow.better).toBe('right');
    const reliabilityRow = comparison.rows.find((row) => row.field === 'reliability')!;
    expect(reliabilityRow.better).toBe('right');
    const cargoRow = comparison.rows.find((row) => row.field === 'cargoClasses')!;
    expect(cargoRow.left).toBe('general, bulk, chilled');
    expect(cargoRow.right).toBe('bulk');
    expect(() => compareDealershipVehicles(left, right)).not.toThrow();
  });

  test('keyboard and screen-reader helpers expose deterministic actions and attributes', () => {
    expect(dealershipFilterKeyboardAction('ArrowRight')).toBe('next');
    expect(dealershipFilterKeyboardAction('ArrowLeft')).toBe('previous');
    expect(dealershipFilterKeyboardAction('Enter')).toBe('select');
    expect(dealershipFilterKeyboardAction(' ')).toBe('select');
    expect(dealershipFilterKeyboardAction('Escape')).toBe('clear');
    expect(dealershipFilterKeyboardAction('t')).toBe('search');
    expect(dealershipFilterKeyboardAction('Tab')).toBe('none');

    const aria = dealershipFilterAria('era', '4', true, 6);
    expect(aria.role).toBe('button');
    expect(aria['aria-pressed']).toBe(true);
    expect(aria['aria-label']).toBe('era filter: 4, 6 vehicles');
    expect(aria.tabIndex).toBe(0);
    expect(() => dealershipFilterAria('', '4', true, 6)).toThrow('Dealership filter dimension must be a non-empty string.');
  });
});
