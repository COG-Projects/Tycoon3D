import { describe, expect, test } from 'bun:test';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../src/data/vehicles/stage2';
import {
  CARGO_CLASSES,
  TRUCK_CLASSES,
  VEHICLE_ERAS,
  isTruckVehicleType,
  type CargoClass,
  type TruckClass,
  type TruckVehicleType,
  type VehicleEra,
} from '../../src/data/vehicles/types';
import { canCarryCargo, canCarryCargoClass } from '../../src/sim/fleet/stats';
import {
  TRUCK_CLASS_RULES,
  TRUCK_VARIANT_RULES,
  compareTruckTypes,
  getClassCargoFit,
  getTruckClassLabel,
  getTruckClassRule,
  getTruckTypesForCargo,
  getTruckTypesForClass,
  getTruckTypesForEra,
  getTruckVariant,
  getTruckVariantRule,
  summarizeTruckRoster,
} from '../../src/sim/fleet/classRules';
import {
  computeUnlockProgress,
  createUnlockState,
  createVehicleRegistry,
  getLockedVehicles,
  listVehicles,
} from '../../src/sim/unlocks/registry';
import { completeContract, grantVehicleType } from '../../src/sim/unlocks/state';

const ALL_TRUCKS: readonly TruckVehicleType[] = [...STAGE1_VEHICLE_TYPES, ...STAGE2_VEHICLE_TYPES];

// Exact Stage 2 roster from docs/GAME_DESIGN.md section 4 (8 types, adds Articulated and Era 4).
interface ExpectedStage2 {
  id: string;
  name: string;
  vehicleClass: TruckClass;
  era: VehicleEra;
  introYear: number;
  purchaseCost: number;
  capacity: number;
  speedTilesPerSec: number;
  hill: 1 | 2 | 3 | 4 | 5;
  runningCostPerDay: number;
  reliability: number;
  cargoClasses: CargoClass[];
  year: number;
  milestones: { stat: string; atLeast: number }[];
  contract: string | null;
}

const EXPECTED: ExpectedStage2[] = [
  {
    id: 'yard_tractor',
    name: 'Yard Tractor',
    vehicleClass: 'articulated',
    era: 1,
    introYear: 2001,
    purchaseCost: 6_500,
    capacity: 16,
    speedTilesPerSec: 1.7,
    hill: 1,
    runningCostPerDay: 4,
    reliability: 0.84,
    cargoClasses: ['general', 'heavy'],
    year: 2001,
    milestones: [{ stat: 'ownedByTransport.truck', atLeast: 2 }],
    contract: null,
  },
  {
    id: 'road_hauler',
    name: 'Road Hauler',
    vehicleClass: 'articulated',
    era: 2,
    introYear: 2005,
    purchaseCost: 11_000,
    capacity: 24,
    speedTilesPerSec: 2,
    hill: 2,
    runningCostPerDay: 6,
    reliability: 0.85,
    cargoClasses: ['general', 'heavy'],
    year: 2005,
    milestones: [{ stat: 'ownedByTransport.truck', atLeast: 5 }],
    contract: null,
  },
  {
    id: 'heavy_tipper',
    name: 'Heavy Tipper',
    vehicleClass: 'tipper',
    era: 3,
    introYear: 2010,
    purchaseCost: 12_000,
    capacity: 24,
    speedTilesPerSec: 2.3,
    hill: 4,
    runningCostPerDay: 5,
    reliability: 0.9,
    cargoClasses: ['bulk'],
    year: 2010,
    milestones: [{ stat: 'unitsByCargoClass.bulk', atLeast: 100 }],
    contract: null,
  },
  {
    id: 'chem_tanker',
    name: 'Chem Tanker',
    vehicleClass: 'tanker',
    era: 3,
    introYear: 2010,
    purchaseCost: 13_500,
    capacity: 22,
    speedTilesPerSec: 2.5,
    hill: 4,
    runningCostPerDay: 5.2,
    reliability: 0.89,
    cargoClasses: ['liquid'],
    year: 2010,
    milestones: [],
    contract: 'chem_run',
  },
  {
    id: 'arctic_reefer',
    name: 'Arctic Reefer',
    vehicleClass: 'reefer',
    era: 3,
    introYear: 2010,
    purchaseCost: 14_000,
    capacity: 20,
    speedTilesPerSec: 2.8,
    hill: 4,
    runningCostPerDay: 5.4,
    reliability: 0.91,
    cargoClasses: ['chilled'],
    year: 2010,
    milestones: [{ stat: 'deliveries', atLeast: 40 }],
    contract: null,
  },
  {
    id: 'heavy_hauler',
    name: 'Heavy Hauler',
    vehicleClass: 'articulated',
    era: 3,
    introYear: 2010,
    purchaseCost: 19_000,
    capacity: 34,
    speedTilesPerSec: 2.2,
    hill: 3,
    runningCostPerDay: 8,
    reliability: 0.87,
    cargoClasses: ['general', 'heavy'],
    year: 2010,
    milestones: [{ stat: 'ownedByTransport.truck', atLeast: 15 }],
    contract: null,
  },
  {
    id: 'e_van',
    name: 'E-Van',
    vehicleClass: 'van',
    era: 4,
    introYear: 2015,
    purchaseCost: 15_000,
    capacity: 18,
    speedTilesPerSec: 3.6,
    hill: 5,
    runningCostPerDay: 2.2,
    reliability: 0.95,
    cargoClasses: ['general', 'mail'],
    year: 2015,
    milestones: [{ stat: 'deliveries', atLeast: 100 }],
    contract: null,
  },
  {
    id: 'e_box',
    name: 'E-Box',
    vehicleClass: 'box',
    era: 4,
    introYear: 2015,
    purchaseCost: 19_000,
    capacity: 26,
    speedTilesPerSec: 3,
    hill: 5,
    runningCostPerDay: 3,
    reliability: 0.94,
    cargoClasses: ['general', 'mail'],
    year: 2015,
    milestones: [{ stat: 'routes', atLeast: 8 }],
    contract: null,
  },
];

function stage2(id: string): TruckVehicleType {
  const type = STAGE2_VEHICLE_TYPES.find((t) => t.id === id);
  if (!type) throw new Error(`Missing Stage 2 type ${id}`);
  return type;
}

function truck(id: string): TruckVehicleType {
  const type = ALL_TRUCKS.find((t) => t.id === id);
  if (!type) throw new Error(`Missing truck type ${id}`);
  return type;
}

const TRUCK_REGISTRY = createVehicleRegistry(ALL_TRUCKS);

describe('VEH-010 Stage 2 truck roster', () => {
  test('adds 8 trucks so the truck roster reaches 20 types across 6 classes and 4 eras', () => {
    expect(STAGE2_VEHICLE_TYPES.length).toBe(8);
    expect(EXPECTED.length).toBe(8);
    expect(STAGE2_VEHICLE_TYPES.map((t) => t.id)).toEqual(EXPECTED.map((e) => e.id));
    expect(new Set(STAGE2_VEHICLE_TYPES.map((t) => t.id)).size).toBe(8);

    const stage1Ids = new Set(STAGE1_VEHICLE_TYPES.map((t) => t.id));
    for (const type of STAGE2_VEHICLE_TYPES) {
      expect(stage1Ids.has(type.id)).toBe(false);
      expect(type.transport).toBe('truck');
      expect(isTruckVehicleType(type)).toBe(true);
    }

    // Combined roster: 12 Stage 1 + 8 Stage 2 = 20 trucks, one per class per era except Era 4.
    expect(ALL_TRUCKS.length).toBe(20);
    expect(new Set(ALL_TRUCKS.map((t) => t.id)).size).toBe(20);
    expect(new Set(ALL_TRUCKS.map((t) => t.name)).size).toBe(20);

    const classes = [...new Set(ALL_TRUCKS.map((t) => t.vehicleClass))].sort();
    expect(classes).toEqual(['articulated', 'box', 'reefer', 'tanker', 'tipper', 'van']);
    expect(classes.length).toBe(6);
    for (const cls of classes) {
      expect(TRUCK_CLASSES).toContain(cls as TruckClass);
      expect(TRUCK_CLASS_RULES[cls as TruckClass].class).toBe(cls as TruckClass);
    }

    const eras = [...new Set(ALL_TRUCKS.map((t) => t.era))].sort((a, b) => a - b);
    expect(eras).toEqual([1, 2, 3, 4]);
    for (const era of eras) expect(VEHICLE_ERAS).toContain(era);

    expect(summarizeTruckRoster(ALL_TRUCKS)).toEqual({
      total: 20,
      byClass: { van: 4, box: 4, tipper: 3, tanker: 3, reefer: 3, articulated: 3 },
      byEra: { 1: 6, 2: 6, 3: 6, 4: 2 },
    });
    expect(summarizeTruckRoster(STAGE2_VEHICLE_TYPES)).toEqual({
      total: 8,
      byClass: { van: 1, box: 1, tipper: 1, tanker: 1, reefer: 1, articulated: 3 },
      byEra: { 1: 1, 2: 1, 3: 4, 4: 2 },
    });

    // Class and era selectors return the expected IDs in roster order.
    expect(getTruckTypesForClass(ALL_TRUCKS, 'articulated').map((t) => t.id)).toEqual([
      'yard_tractor',
      'road_hauler',
      'heavy_hauler',
    ]);
    expect(getTruckTypesForClass(ALL_TRUCKS, 'van').map((t) => t.id)).toEqual([
      'city_van',
      'courier_van',
      'metro_van',
      'e_van',
    ]);
    expect(getTruckTypesForClass(ALL_TRUCKS, 'box').map((t) => t.id)).toEqual([
      'small_truck',
      'box_truck',
      'freight_liner',
      'e_box',
    ]);
    expect(getTruckTypesForClass(ALL_TRUCKS, 'tipper').map((t) => t.id)).toEqual([
      'mini_tipper',
      'quarry_tipper',
      'heavy_tipper',
    ]);
    expect(getTruckTypesForClass(ALL_TRUCKS, 'tanker').map((t) => t.id)).toEqual([
      'farm_tanker',
      'fuel_tanker',
      'chem_tanker',
    ]);
    expect(getTruckTypesForClass(ALL_TRUCKS, 'reefer').map((t) => t.id)).toEqual([
      'ice_van',
      'cold_reefer',
      'arctic_reefer',
    ]);
    expect(getTruckTypesForEra(ALL_TRUCKS, 1).map((t) => t.id)).toEqual([
      'small_truck',
      'city_van',
      'mini_tipper',
      'farm_tanker',
      'ice_van',
      'yard_tractor',
    ]);
    expect(getTruckTypesForEra(ALL_TRUCKS, 2).map((t) => t.id)).toEqual([
      'courier_van',
      'box_truck',
      'quarry_tipper',
      'fuel_tanker',
      'cold_reefer',
      'road_hauler',
    ]);
    expect(getTruckTypesForEra(ALL_TRUCKS, 3).map((t) => t.id)).toEqual([
      'metro_van',
      'freight_liner',
      'heavy_tipper',
      'chem_tanker',
      'arctic_reefer',
      'heavy_hauler',
    ]);
    expect(getTruckTypesForEra(ALL_TRUCKS, 4).map((t) => t.id)).toEqual(['e_van', 'e_box']);
    expect(getTruckTypesForClass(ALL_TRUCKS, 'van').every((t) => getClassCargoFit(t).length > 0)).toBe(true);
  });

  test('Stage 2 ids, names and stats match docs/GAME_DESIGN.md', () => {
    for (const expected of EXPECTED) {
      const type = stage2(expected.id);
      expect(type.transport).toBe('truck');
      expect(type.name).toBe(expected.name);
      expect(type.vehicleClass).toBe(expected.vehicleClass);
      expect(type.era).toBe(expected.era);
      expect(type.introYear).toBe(expected.introYear);
      expect(type.purchaseCost).toBe(expected.purchaseCost);
      expect(type.capacity).toBe(expected.capacity);
      expect(type.speedTilesPerSec).toBeCloseTo(expected.speedTilesPerSec, 10);
      expect(type.hill).toBe(expected.hill);
      expect(type.runningCostPerDay).toBeCloseTo(expected.runningCostPerDay, 10);
      expect(type.reliability).toBeCloseTo(expected.reliability, 10);
      expect([...type.cargoClasses]).toEqual(expected.cargoClasses);
      expect(type.unlock.starter).toBe(false);
      expect(type.unlock.year).toBe(expected.year);
      expect(type.unlock.year).toBe(type.introYear);
      expect(type.unlock.milestones).toEqual(expected.milestones as TruckVehicleType['unlock']['milestones']);
      expect(type.unlock.contract).toBe(expected.contract);
      expect(type.description.trim().length).toBeGreaterThan(0);
      expect(type.id).toMatch(/^[a-z][a-z0-9_]*$/);
    }

    // Era windows: Era 1 2000-2004, Era 2 2005-2009, Era 3 2010-2014, Era 4 2015+.
    const eraWindow: Record<VehicleEra, [number, number]> = {
      1: [2000, 2004],
      2: [2005, 2009],
      3: [2010, 2014],
      4: [2015, 9999],
    };
    for (const type of ALL_TRUCKS) {
      const [min, max] = eraWindow[type.era];
      expect(type.introYear).toBeGreaterThanOrEqual(min);
      expect(type.introYear).toBeLessThanOrEqual(max);
      expect(type.purchaseCost).toBeGreaterThan(0);
      expect(Number.isInteger(type.purchaseCost)).toBe(true);
      expect(type.capacity).toBeGreaterThan(0);
      expect(Number.isInteger(type.capacity)).toBe(true);
      expect(type.speedTilesPerSec).toBeGreaterThan(0);
      expect(type.runningCostPerDay).toBeGreaterThan(0);
      expect(type.reliability).toBeGreaterThan(0);
      expect(type.reliability).toBeLessThanOrEqual(1);
      expect(type.hill).toBeGreaterThanOrEqual(1);
      expect(type.hill).toBeLessThanOrEqual(5);
      expect(type.cargoClasses.length).toBeGreaterThan(0);
      expect(new Set(type.cargoClasses).size).toBe(type.cargoClasses.length);
      for (const cargoClass of type.cargoClasses) expect(CARGO_CLASSES).toContain(cargoClass);
      for (const color of [type.cabColor, type.boxColor]) {
        expect(Number.isInteger(color)).toBe(true);
        expect(color).toBeGreaterThanOrEqual(0);
        expect(color).toBeLessThanOrEqual(0xffffff);
      }
      expect(JSON.parse(JSON.stringify(type))).toEqual(type);
    }
  });

  test('Stage 2 types pass registry validation and join the combined truck registry', () => {
    const stage2Only = createVehicleRegistry(STAGE2_VEHICLE_TYPES);
    expect(stage2Only.types.length).toBe(8);
    expect(stage2Only.byId.size).toBe(8);
    expect([...stage2Only.transports]).toEqual(['truck']);
    expect([...stage2Only.classes].sort()).toEqual([
      'articulated',
      'box',
      'reefer',
      'tanker',
      'tipper',
      'van',
    ]);
    expect([...stage2Only.eras]).toEqual([1, 2, 3, 4]);
    expect(stage2Only.byId.get('heavy_hauler')!.name).toBe('Heavy Hauler');

    expect(TRUCK_REGISTRY.types.length).toBe(20);
    expect(TRUCK_REGISTRY.byId.size).toBe(20);
    expect([...TRUCK_REGISTRY.transports]).toEqual(['truck']);
    expect([...TRUCK_REGISTRY.classes].sort()).toEqual([
      'articulated',
      'box',
      'reefer',
      'tanker',
      'tipper',
      'van',
    ]);
    expect([...TRUCK_REGISTRY.eras]).toEqual([1, 2, 3, 4]);

    // Locked list before any year or milestone progress has all 20 types; only small_truck is free.
    const lockedAtStart = getLockedVehicles(createUnlockState(), 2000, TRUCK_REGISTRY);
    expect(lockedAtStart.length).toBe(19);
    expect(lockedAtStart.some((t) => t.id === 'small_truck')).toBe(false);
    for (const expected of EXPECTED) {
      expect(lockedAtStart.some((t) => t.id === expected.id)).toBe(true);
    }
    const byClass = listVehicles({ transport: 'truck', vehicleClass: 'articulated' }, null, 0, TRUCK_REGISTRY);
    expect(byClass.map((t) => t.id)).toEqual(['yard_tractor', 'road_hauler', 'heavy_hauler']);
    const era4 = listVehicles({ transport: 'truck', era: 4 }, null, 0, TRUCK_REGISTRY);
    expect(era4.map((t) => t.id)).toEqual(['e_van', 'e_box']);
  });

  test('unlock needs match year, milestone and contract rules for each Stage 2 truck', () => {
    const milestoneCases: Array<{
      id: string;
      year: number;
      stat: string;
      atLeast: number;
      label: string;
    }> = [
      { id: 'yard_tractor', year: 2001, stat: 'ownedByTransport.truck', atLeast: 2, label: 'trucks owned' },
      { id: 'road_hauler', year: 2005, stat: 'ownedByTransport.truck', atLeast: 5, label: 'trucks owned' },
      { id: 'heavy_tipper', year: 2010, stat: 'unitsByCargoClass.bulk', atLeast: 100, label: 'bulk cargo units' },
      { id: 'arctic_reefer', year: 2010, stat: 'deliveries', atLeast: 40, label: 'deliveries' },
      { id: 'heavy_hauler', year: 2010, stat: 'ownedByTransport.truck', atLeast: 15, label: 'trucks owned' },
      { id: 'e_van', year: 2015, stat: 'deliveries', atLeast: 100, label: 'deliveries' },
      { id: 'e_box', year: 2015, stat: 'routes', atLeast: 8, label: 'routes' },
    ];

    for (const item of milestoneCases) {
      const type = truck(item.id);
      expect(type.unlock.year).toBe(item.year);
      expect(type.unlock.milestones).toEqual([{ stat: item.stat, atLeast: item.atLeast }]);
      expect(type.unlock.contract).toBeNull();

      // Before the year: locked even when the milestone is fully met.
      const earlyState = createUnlockState();
      earlyState.milestones[item.stat] = item.atLeast;
      const early = computeUnlockProgress(type, earlyState, item.year - 1);
      expect(early.unlocked).toBe(false);
      expect(early.requirementsMet).toBe(false);
      expect(early.year).toEqual({
        required: item.year,
        current: item.year - 1,
        met: false,
        remaining: 1,
      });
      expect(early.milestones).toEqual([
        {
          stat: item.stat,
          atLeast: item.atLeast,
          current: item.atLeast,
          remaining: 0,
          met: true,
        },
      ]);
      expect(early.remainingNeeds).toEqual([`Reach year ${item.year} (1 year to go)`]);

      // At the year with no milestone progress: locked with exact progress text.
      const fresh = computeUnlockProgress(type, createUnlockState(), item.year);
      expect(fresh.unlocked).toBe(false);
      expect(fresh.year.met).toBe(true);
      expect(fresh.milestones).toEqual([
        {
          stat: item.stat,
          atLeast: item.atLeast,
          current: 0,
          remaining: item.atLeast,
          met: false,
        },
      ]);
      expect(fresh.remainingNeeds).toEqual([
        `${item.label}: 0/${item.atLeast} (${item.atLeast} more needed)`,
      ]);

      // One short stays locked at the unlock year.
      const almost = createUnlockState();
      almost.milestones[item.stat] = item.atLeast - 1;
      const short = computeUnlockProgress(type, almost, item.year);
      expect(short.unlocked).toBe(false);
      expect(short.milestones[0].remaining).toBe(1);
      expect(short.remainingNeeds).toEqual([
        `${item.label}: ${item.atLeast - 1}/${item.atLeast} (1 more needed)`,
      ]);

      // At the year and the milestone target: unlocked through requirements.
      const ready = createUnlockState();
      ready.milestones[item.stat] = item.atLeast;
      const unlocked = computeUnlockProgress(type, ready, item.year);
      expect(unlocked.unlocked).toBe(true);
      expect(unlocked.via).toBe('requirements');
      expect(unlocked.requirementsMet).toBe(true);
      expect(unlocked.remainingNeeds).toEqual([]);
      // A year later without the milestone, it locks again: milestones are still required.
      const later = computeUnlockProgress(type, createUnlockState(), item.year + 3);
      expect(later.unlocked).toBe(false);
      expect(later.year.met).toBe(true);
    }

    // Chem Tanker: contract-only (chem_run) with no milestones. Year 2010 is its intro year,
    // not an unlock path, so only the completed contract opens it.
    const chem = truck('chem_tanker');
    expect(chem.unlock).toEqual({
      starter: false,
      year: 2010,
      milestones: [],
      contract: 'chem_run',
    });
    const chemEarly = computeUnlockProgress(chem, createUnlockState(), 2009);
    expect(chemEarly.unlocked).toBe(false);
    expect(chemEarly.remainingNeeds).toEqual(['or complete contract chem_run']);
    expect(chemEarly.contract).toEqual({ id: 'chem_run', completed: false });

    const chemContract = completeContract(createUnlockState(), 'chem_run');
    const chemByContract = computeUnlockProgress(chem, chemContract, 2009);
    expect(chemByContract.unlocked).toBe(true);
    expect(chemByContract.via).toBe('contract');
    expect(chemByContract.requirementsMet).toBe(false);
    expect(chemByContract.contract).toEqual({ id: 'chem_run', completed: true });
    expect(chemByContract.remainingNeeds).toEqual([]);

    for (const year of [2010, 2030]) {
      const chemYear = computeUnlockProgress(chem, createUnlockState(), year);
      expect(chemYear.unlocked).toBe(false);
      expect(chemYear.via).toBeNull();
      expect(chemYear.requirementsMet).toBe(false);
      expect(chemYear.remainingNeeds).toEqual(['or complete contract chem_run']);
    }

    // A grant unlocks any Stage 2 type early without moving the year or milestones.
    const granted = grantVehicleType(createUnlockState(), 'e_box');
    const eBoxGrant = computeUnlockProgress(truck('e_box'), granted, 2014);
    expect(eBoxGrant.unlocked).toBe(true);
    expect(eBoxGrant.via).toBe('granted');
    expect(eBoxGrant.year.met).toBe(false);
    expect(eBoxGrant.remainingNeeds).toEqual([]);

    // Unlocking by milestone never unlocks a different class member by accident.
    const truckState = createUnlockState();
    truckState.milestones['ownedByTransport.truck'] = 99;
    expect(computeUnlockProgress(truck('yard_tractor'), truckState, 2015).unlocked).toBe(true);
    expect(computeUnlockProgress(truck('road_hauler'), truckState, 2015).unlocked).toBe(true);
    expect(computeUnlockProgress(truck('heavy_hauler'), truckState, 2015).unlocked).toBe(true);
    expect(computeUnlockProgress(truck('e_van'), truckState, 2015).unlocked).toBe(false);
    expect(computeUnlockProgress(truck('heavy_tipper'), truckState, 2015).unlocked).toBe(false);
  });

  test('cargo compatibility matches the class roles and carries real cargo IDs', () => {
    // Each Stage 2 type carries its class role cargo classes.
    expect(stage2('yard_tractor').cargoClasses).toEqual(['general', 'heavy']);
    expect(stage2('road_hauler').cargoClasses).toEqual(['general', 'heavy']);
    expect(stage2('heavy_tipper').cargoClasses).toEqual(['bulk']);
    expect(stage2('chem_tanker').cargoClasses).toEqual(['liquid']);
    expect(stage2('arctic_reefer').cargoClasses).toEqual(['chilled']);
    expect(stage2('heavy_hauler').cargoClasses).toEqual(['general', 'heavy']);
    expect(stage2('e_van').cargoClasses).toEqual(['general', 'mail']);
    expect(stage2('e_box').cargoClasses).toEqual(['general', 'mail']);

    // Class rules describe the same cargo roles.
    expect(TRUCK_CLASS_RULES.van.cargoClasses).toEqual(['general', 'mail']);
    expect(TRUCK_CLASS_RULES.box.cargoClasses).toEqual(['general', 'mail']);
    expect(TRUCK_CLASS_RULES.tipper.cargoClasses).toEqual(['bulk']);
    expect(TRUCK_CLASS_RULES.tanker.cargoClasses).toEqual(['liquid']);
    expect(TRUCK_CLASS_RULES.reefer.cargoClasses).toEqual(['chilled']);
    expect(TRUCK_CLASS_RULES.articulated.cargoClasses).toEqual(['general', 'heavy']);
    for (const cls of TRUCK_CLASSES) {
      const rule = getTruckClassRule(cls);
      expect(rule.class).toBe(cls);
      expect(rule.label.trim().length).toBeGreaterThan(0);
      expect(rule.job.trim().length).toBeGreaterThan(0);
      expect(rule.cargoClasses.length).toBeGreaterThan(0);
      for (const cargoClass of rule.cargoClasses) expect(CARGO_CLASSES).toContain(cargoClass);
    }
    expect(getTruckClassLabel('articulated')).toBe('Articulated');
    expect(getTruckClassLabel('van')).toBe('Van');
    expect(getTruckClassLabel('tipper')).toBe('Tipper');
    expect(() => getTruckClassRule('spaceship' as unknown as TruckClass)).toThrow('Unknown truck class: spaceship.');
    expect(() => getTruckClassLabel(null as unknown as TruckClass)).toThrow('Unknown truck class: null.');

    // Predecessor Stage 1 types keep compatibility; small_truck stays the multi-class starter.
    expect(truck('small_truck').cargoClasses).toEqual(['general', 'bulk', 'chilled']);
    const fit = getClassCargoFit(truck('small_truck'));
    expect(fit).toEqual(['general']); // role fit for Box only; its extra classes stay in cargoClasses
    expect(canCarryCargoClass(truck('small_truck'), 'bulk')).toBe(true);
    expect(canCarryCargoClass(truck('small_truck'), 'chilled')).toBe(true);
    for (const type of STAGE2_VEHICLE_TYPES) {
      expect(getClassCargoFit(type)).toEqual([...TRUCK_CLASS_RULES[type.vehicleClass].cargoClasses]);
    }

    // Cargo class matrix: single-purpose classes carry only their class, nothing carries all six.
    for (const type of [stage2('heavy_tipper')]) {
      for (const cls of CARGO_CLASSES) {
        expect(canCarryCargoClass(type, cls)).toBe(cls === 'bulk');
      }
    }
    for (const type of [stage2('chem_tanker')]) {
      for (const cls of CARGO_CLASSES) {
        expect(canCarryCargoClass(type, cls)).toBe(cls === 'liquid');
      }
    }
    for (const type of [stage2('arctic_reefer')]) {
      for (const cls of CARGO_CLASSES) {
        expect(canCarryCargoClass(type, cls)).toBe(cls === 'chilled');
      }
    }
    for (const id of ['yard_tractor', 'road_hauler', 'heavy_hauler']) {
      const type = stage2(id);
      for (const cls of CARGO_CLASSES) {
        expect(canCarryCargoClass(type, cls)).toBe(cls === 'general' || cls === 'heavy');
      }
    }
    for (const id of ['e_van', 'e_box']) {
      const type = stage2(id);
      for (const cls of CARGO_CLASSES) {
        expect(canCarryCargoClass(type, cls)).toBe(cls === 'general' || cls === 'mail');
      }
    }
    for (const type of ALL_TRUCKS) {
      expect(CARGO_CLASSES.some((cls) => canCarryCargoClass(type, cls))).toBe(true);
      expect(CARGO_CLASSES.every((cls) => canCarryCargoClass(type, cls))).toBe(false);
    }

    // Real cargo IDs from the cargo catalog.
    expect(canCarryCargo(stage2('heavy_tipper'), 'grain')).toBe(true);
    expect(canCarryCargo(stage2('heavy_tipper'), 'stone')).toBe(true);
    expect(canCarryCargo(stage2('heavy_tipper'), 'iron_ore')).toBe(true);
    expect(canCarryCargo(stage2('heavy_tipper'), 'coal')).toBe(true);
    expect(canCarryCargo(stage2('heavy_tipper'), 'steel')).toBe(false);
    expect(canCarryCargo(stage2('heavy_tipper'), 'goods')).toBe(false);
    expect(canCarryCargo(stage2('heavy_tipper'), 'fuel')).toBe(false);

    expect(canCarryCargo(stage2('chem_tanker'), 'fuel')).toBe(true);
    expect(canCarryCargo(stage2('chem_tanker'), 'crude_oil')).toBe(true);
    expect(canCarryCargo(stage2('chem_tanker'), 'chemicals')).toBe(true);
    expect(canCarryCargo(stage2('chem_tanker'), 'milk')).toBe(false);
    expect(canCarryCargo(stage2('chem_tanker'), 'grain')).toBe(false);

    expect(canCarryCargo(stage2('arctic_reefer'), 'milk')).toBe(true);
    expect(canCarryCargo(stage2('arctic_reefer'), 'bread')).toBe(true);
    expect(canCarryCargo(stage2('arctic_reefer'), 'goods')).toBe(false);

    for (const id of ['yard_tractor', 'road_hauler', 'heavy_hauler']) {
      expect(canCarryCargo(stage2(id), 'steel')).toBe(true);
      expect(canCarryCargo(stage2(id), 'machinery')).toBe(true);
      expect(canCarryCargo(stage2(id), 'goods')).toBe(true);
      expect(canCarryCargo(stage2(id), 'furniture')).toBe(true);
      expect(canCarryCargo(stage2(id), 'grain')).toBe(false);
      expect(canCarryCargo(stage2(id), 'fuel')).toBe(false);
      expect(canCarryCargo(stage2(id), 'milk')).toBe(false);
    }

    for (const id of ['e_van', 'e_box']) {
      expect(canCarryCargo(stage2(id), 'goods')).toBe(true);
      expect(canCarryCargo(stage2(id), 'planks')).toBe(true);
      expect(canCarryCargo(stage2(id), 'mail')).toBe(true);
      expect(canCarryCargo(stage2(id), 'steel')).toBe(false);
      expect(canCarryCargo(stage2(id), 'fuel')).toBe(false);
    }

    // Roster selectors by cargo class return every compatible truck in roster order.
    const idsFor = (cls: CargoClass) => getTruckTypesForCargo(ALL_TRUCKS, cls).map((t) => t.id);
    expect(idsFor('heavy')).toEqual(['yard_tractor', 'road_hauler', 'heavy_hauler']);
    expect(idsFor('liquid')).toEqual(['farm_tanker', 'fuel_tanker', 'chem_tanker']);
    expect(idsFor('bulk')).toEqual(['small_truck', 'mini_tipper', 'quarry_tipper', 'heavy_tipper']);
    expect(idsFor('chilled')).toEqual(['small_truck', 'ice_van', 'cold_reefer', 'arctic_reefer']);
    expect(idsFor('mail')).toEqual([
      'city_van',
      'courier_van',
      'box_truck',
      'metro_van',
      'freight_liner',
      'e_van',
      'e_box',
    ]);
    expect(idsFor('general')).toEqual([
      'small_truck',
      'city_van',
      'courier_van',
      'box_truck',
      'metro_van',
      'freight_liner',
      'yard_tractor',
      'road_hauler',
      'heavy_hauler',
      'e_van',
      'e_box',
    ]);
    // Every Stage 2 type is found by at least one cargo class selector.
    for (const type of STAGE2_VEHICLE_TYPES) {
      expect(getTruckTypesForCargo(ALL_TRUCKS, type.cargoClasses[0]).some((t) => t.id === type.id)).toBe(true);
    }
  });

  test('heavy and electric variants have clear trade-offs against their class', () => {
    // Variant classification: Era 4 is electric, heavy_* is heavy, everything else is standard.
    for (const type of STAGE1_VEHICLE_TYPES) expect(getTruckVariant(type)).toBe('standard');
    expect(getTruckVariant(stage2('yard_tractor'))).toBe('standard');
    expect(getTruckVariant(stage2('road_hauler'))).toBe('standard');
    expect(getTruckVariant(stage2('heavy_tipper'))).toBe('heavy');
    expect(getTruckVariant(stage2('heavy_hauler'))).toBe('heavy');
    expect(getTruckVariant(stage2('e_van'))).toBe('electric');
    expect(getTruckVariant(stage2('e_box'))).toBe('electric');

    expect(TRUCK_VARIANT_RULES.standard.variant).toBe('standard');
    expect(TRUCK_VARIANT_RULES.heavy).toMatchObject({
      variant: 'heavy',
      label: 'Heavy',
      purchaseCost: 'higher',
      runningCost: 'higher',
      capacity: 'higher',
      hill: 'higher',
    });
    expect(TRUCK_VARIANT_RULES.electric).toMatchObject({
      variant: 'electric',
      label: 'Electric',
      purchaseCost: 'highest',
      runningCost: 'lower',
      capacity: 'higher',
      hill: 'higher',
    });
    for (const variant of ['standard', 'heavy', 'electric'] as const) {
      const rule = TRUCK_VARIANT_RULES[variant];
      expect(rule.summary.trim().length).toBeGreaterThan(0);
      expect(rule.unlock.trim().length).toBeGreaterThan(0);
    }
    expect(getTruckVariantRule(stage2('heavy_tipper'))).toBe(TRUCK_VARIANT_RULES.heavy);
    expect(getTruckVariantRule(stage2('e_van'))).toBe(TRUCK_VARIANT_RULES.electric);
    expect(getTruckVariantRule(truck('small_truck'))).toBe(TRUCK_VARIANT_RULES.standard);

    // Heavy variants: more capacity and hill power than every other truck in their class,
    // but they cost more to buy and more to run per day.
    for (const [heavyId, cls] of [
      ['heavy_tipper', 'tipper'],
      ['heavy_hauler', 'articulated'],
    ] as const) {
      const heavy = stage2(heavyId);
      for (const other of getTruckTypesForClass(ALL_TRUCKS, cls)) {
        if (other.id === heavy.id) continue;
        expect(heavy.capacity).toBeGreaterThan(other.capacity);
        expect(heavy.hill).toBeGreaterThan(other.hill);
        expect(heavy.purchaseCost).toBeGreaterThan(other.purchaseCost);
        expect(heavy.runningCostPerDay).toBeGreaterThan(other.runningCostPerDay);
        const delta = compareTruckTypes(heavy, other);
        expect(delta.capacity).toBeGreaterThan(0);
        expect(delta.hill).toBeGreaterThan(0);
        expect(delta.purchaseCost).toBeGreaterThan(0);
        expect(delta.runningCostPerDay).toBeGreaterThan(0);
        expect(delta.era).toBeGreaterThan(0);
      }
    }

    // Exact deltas for Heavy vs its closest predecessor.
    expect(compareTruckTypes(stage2('heavy_tipper'), truck('quarry_tipper'))).toEqual({
      purchaseCost: 5_200,
      runningCostPerDay: 1.4,
      capacity: 8,
      speedTilesPerSec: 0.2,
      hill: 1,
      reliability: 0.02,
      era: 1,
    });
    expect(compareTruckTypes(stage2('heavy_hauler'), truck('road_hauler'))).toEqual({
      purchaseCost: 8_000,
      runningCostPerDay: 2,
      capacity: 10,
      speedTilesPerSec: 0.2,
      hill: 1,
      reliability: 0.02,
      era: 1,
    });
    expect(compareTruckTypes(stage2('heavy_hauler'), stage2('yard_tractor'))).toEqual({
      purchaseCost: 12_500,
      runningCostPerDay: 4,
      capacity: 18,
      speedTilesPerSec: 0.5,
      hill: 2,
      reliability: 0.03,
      era: 2,
    });

    // Electric variants: highest purchase price in their class, but lower daily running cost,
    // higher capacity, higher hill rating and higher reliability than the Era 3 predecessor.
    for (const [electricId, predecessorId] of [
      ['e_van', 'metro_van'],
      ['e_box', 'freight_liner'],
    ] as const) {
      const electric = stage2(electricId);
      const predecessor = truck(predecessorId);
      const delta = compareTruckTypes(electric, predecessor);
      expect(delta.purchaseCost).toBeGreaterThan(0);
      expect(delta.runningCostPerDay).toBeLessThan(0);
      expect(delta.capacity).toBeGreaterThan(0);
      expect(delta.hill).toBeGreaterThan(0);
      expect(delta.reliability).toBeGreaterThan(0);
      expect(delta.era).toBe(1);
      for (const other of getTruckTypesForClass(ALL_TRUCKS, electric.vehicleClass)) {
        if (other.id === electric.id) continue;
        expect(electric.purchaseCost).toBeGreaterThan(other.purchaseCost);
        expect(electric.hill).toBeGreaterThan(other.hill);
        expect(electric.reliability).toBeGreaterThan(other.reliability);
        expect(electric.capacity).toBeGreaterThan(other.capacity);
      }
    }

    // Exact deltas for the E-series against the Era 3 trucks in their classes.
    expect(compareTruckTypes(stage2('e_van'), truck('metro_van'))).toEqual({
      purchaseCost: 6_500,
      runningCostPerDay: -1.2,
      capacity: 2,
      speedTilesPerSec: 0.2,
      hill: 1,
      reliability: 0.01,
      era: 1,
    });
    expect(compareTruckTypes(stage2('e_box'), truck('freight_liner'))).toEqual({
      purchaseCost: 8_500,
      runningCostPerDay: -1.4,
      capacity: 4,
      speedTilesPerSec: 0.2,
      hill: 1,
      reliability: 0.02,
      era: 1,
    });

    // Trade-off per capacity: electric costs more up front per capacity unit but runs cheaper.
    const costPerCapacity = (t: TruckVehicleType) => t.purchaseCost / t.capacity;
    const runPerCapacity = (t: TruckVehicleType) => t.runningCostPerDay / t.capacity;
    expect(costPerCapacity(stage2('e_van'))).toBeGreaterThan(costPerCapacity(truck('metro_van')));
    expect(runPerCapacity(stage2('e_van'))).toBeLessThan(runPerCapacity(truck('metro_van')));
    expect(costPerCapacity(stage2('e_box'))).toBeGreaterThan(costPerCapacity(truck('freight_liner')));
    expect(runPerCapacity(stage2('e_box'))).toBeLessThan(runPerCapacity(truck('freight_liner')));
    // The cheapest small van is still the City Van: E-Van trades price for speed, size and hill.
    expect(truck('city_van').runningCostPerDay).toBeLessThan(stage2('e_van').runningCostPerDay);
    expect(stage2('e_van').purchaseCost).toBeGreaterThan(truck('city_van').purchaseCost);

    // Electric trucks have the top hill rating and the highest reliability bracket in the roster.
    for (const type of ALL_TRUCKS) {
      if (type.era === 4) {
        expect(type.hill).toBe(5);
        expect(type.reliability).toBeGreaterThanOrEqual(0.94);
      } else {
        expect(type.hill).toBeLessThan(5);
        expect(type.reliability).toBeLessThanOrEqual(0.94);
      }
    }
    expect(Math.min(...STAGE1_VEHICLE_TYPES.map((t) => t.reliability))).toBeGreaterThan(0);
    expect(stage2('e_van').reliability).toBe(0.95);
    expect(stage2('e_van').runningCostPerDay).toBeLessThan(truck('metro_van').runningCostPerDay);
    expect(stage2('e_box').runningCostPerDay).toBeLessThan(truck('freight_liner').runningCostPerDay);

    // Every variant rule points at a real Stage 2 unlock need.
    expect(getTruckVariantRule(stage2('heavy_tipper')).unlock).toContain('100 bulk units');
    expect(getTruckVariantRule(stage2('heavy_hauler')).unlock).toContain('15 trucks');
    expect(getTruckVariantRule(stage2('e_van')).unlock).toContain('100 deliveries');
    expect(getTruckVariantRule(stage2('e_box')).unlock).toContain('8 routes');
    for (const type of STAGE2_VEHICLE_TYPES) {
      const variant = getTruckVariant(type);
      if (variant === 'electric') {
        expect(type.era).toBe(4);
        expect(type.unlock.year).toBe(2015);
        expect(type.unlock.milestones.length).toBe(1);
      } else if (variant === 'heavy') {
        expect(type.era).toBeLessThan(4);
        expect(type.unlock.milestones.length).toBe(1);
        expect(type.unlock.milestones[0].atLeast).toBeGreaterThanOrEqual(15);
      }
    }
  });
});
