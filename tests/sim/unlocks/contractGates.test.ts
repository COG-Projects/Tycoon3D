import { describe, expect, test } from 'bun:test';
import { SHIP_VEHICLE_TYPES } from '../../../src/data/vehicles/ships';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../../src/data/vehicles/stage2';
import { STAGE3_VEHICLE_TYPES } from '../../../src/data/vehicles/stage3';
import type { TruckVehicleType, VehicleType } from '../../../src/data/vehicles/types';
import type { UnlockState } from '../../../src/sim/fleet/types';
import {
  computeUnlockProgress,
  createUnlockState,
  createVehicleRegistry,
  getAvailableVehicles,
  isVehicleTypeAvailable,
  type UnlockProgress,
} from '../../../src/sim/unlocks/registry';
import { evaluateUnlock, getVehicleUnlockProgress } from '../../../src/sim/unlocks/rules';

const BASE_TRUCK = STAGE1_VEHICLE_TYPES[0] as TruckVehicleType;

function ruleType(id: string, unlock: VehicleType['unlock']): VehicleType {
  return {
    ...BASE_TRUCK,
    id,
    name: id,
    description: 'Rule fixture truck.',
    introYear: unlock.year ?? 2000,
    unlock,
  };
}

const SIGNAL_RULES: VehicleType[] = [
  ruleType('year_only', { starter: false, year: 2005, milestones: [], contract: null }),
  ruleType('milestone_only', {
    starter: false,
    year: null,
    milestones: [{ stat: 'routes', atLeast: 5 }],
    contract: null,
  }),
  ruleType('year_and_milestone', {
    starter: false,
    year: 2010,
    milestones: [{ stat: 'deliveries', atLeast: 50 }],
    contract: null,
  }),
  ruleType('contract_only_with_year', {
    starter: false,
    year: 2005,
    milestones: [],
    contract: 'fuel_run',
  }),
  ruleType('contract_only_no_year', {
    starter: false,
    year: null,
    milestones: [],
    contract: 'chem_run',
  }),
  ruleType('contract_and_milestones', {
    starter: false,
    year: 2010,
    milestones: [{ stat: 'routes', atLeast: 5 }],
    contract: 'clean_fuel',
  }),
  ruleType('contract_and_milestones_no_year', {
    starter: false,
    year: null,
    milestones: [{ stat: 'routes', atLeast: 5 }],
    contract: 'air_run',
  }),
];

function signalRule(id: string): VehicleType {
  const type = SIGNAL_RULES.find((item) => item.id === id);
  if (!type) throw new Error(`Missing rule fixture ${id}`);
  return type;
}

function stateWith(milestones: Record<string, number>, contracts: string[] = []): UnlockState {
  return { unlockedTypeIds: [], milestones: { ...milestones }, completedContracts: [...contracts] };
}

function expectBoth(
  type: VehicleType,
  state: UnlockState,
  year: number,
): UnlockProgress {
  const rules = evaluateUnlock(type, state, year);
  const registry = computeUnlockProgress(type, state, year);
  expect(registry).toEqual(rules);
  return rules;
}

describe('VEH-020 contract-only unlock gates', () => {
  test('the five contract-gated vehicle types stay locked until their contract completes', () => {
    const truckGatedIds = ['fuel_tanker', 'chem_tanker', 'e_tanker'];
    const shipGatedIds = ['harbour_tanker', 'product_tanker'];
    const gatedIds = [...truckGatedIds, ...shipGatedIds];
    const trucks = createVehicleRegistry([
      ...STAGE1_VEHICLE_TYPES,
      ...STAGE2_VEHICLE_TYPES,
      ...STAGE3_VEHICLE_TYPES,
    ]);
    const ships = createVehicleRegistry(SHIP_VEHICLE_TYPES);
    const empty = createUnlockState();

    for (const id of gatedIds) {
      const registry = shipGatedIds.includes(id) ? ships : trucks;
      const type = registry.byId.get(id);
      expect(type).toBeDefined();
      if (!type) continue;
      expect(type.unlock.milestones).toEqual([]);
      expect(type.unlock.contract).not.toBeNull();
      expect(type.unlock.year).toBe(type.introYear);
      const contractId = type.unlock.contract as string;

      for (const year of [0, type.introYear - 1, type.introYear, type.introYear + 5, 2100]) {
        const progress = expectBoth(type, empty, year);
        expect(progress.unlocked).toBe(false);
        expect(progress.via).toBeNull();
        expect(progress.requirementsMet).toBe(false);
        expect(progress.year.required).toBe(type.introYear);
        expect(progress.contract).toEqual({ id: contractId, completed: false });
        expect(progress.remainingNeeds).toEqual([`or complete contract ${contractId}`]);
        expect(getVehicleUnlockProgress(id, empty, year, registry)).toEqual(progress);
        expect(isVehicleTypeAvailable(id, empty, year, registry)).toBe(false);
      }

      const done = stateWith({}, [contractId]);
      for (const year of [0, type.introYear, 2100]) {
        const progress = expectBoth(type, done, year);
        expect(progress.unlocked).toBe(true);
        expect(progress.via).toBe('contract');
        expect(progress.requirementsMet).toBe(false);
        expect(progress.contract).toEqual({ id: contractId, completed: true });
        expect(progress.remainingNeeds).toEqual([]);
      }
    }

    const truckAvailableAtEnd = getAvailableVehicles(empty, 2100, trucks).map((type) => type.id);
    for (const id of truckGatedIds) expect(truckAvailableAtEnd).not.toContain(id);
    const shipAvailableAtEnd = getAvailableVehicles(empty, 2100, ships).map((type) => type.id);
    for (const id of shipGatedIds) expect(shipAvailableAtEnd).not.toContain(id);

    const allContracts = [
      ...new Set(
        gatedIds.map((id) => {
          const registry = shipGatedIds.includes(id) ? ships : trucks;
          return registry.byId.get(id)?.unlock.contract;
        }),
      ),
    ].filter((id): id is string => Boolean(id));
    const completed = stateWith({}, allContracts);
    const truckAvailableWithContracts = getAvailableVehicles(completed, 0, trucks).map((type) => type.id);
    for (const id of truckGatedIds) expect(truckAvailableWithContracts).toContain(id);
    const shipAvailableWithContracts = getAvailableVehicles(completed, 0, ships).map((type) => type.id);
    for (const id of shipGatedIds) expect(shipAvailableWithContracts).toContain(id);
  });

  test('year-only, milestone-only and year plus milestone rules still open without a contract', () => {
    expect(signalRule('year_only').unlock.contract).toBeNull();
    const yearEarly = expectBoth(signalRule('year_only'), createUnlockState(), 2004);
    expect(yearEarly.unlocked).toBe(false);
    expect(yearEarly.remainingNeeds).toEqual(['Reach year 2005 (1 year to go)']);
    const yearDone = expectBoth(signalRule('year_only'), createUnlockState(), 2005);
    expect(yearDone.unlocked).toBe(true);
    expect(yearDone.via).toBe('requirements');
    expect(yearDone.requirementsMet).toBe(true);
    expect(yearDone.remainingNeeds).toEqual([]);

    const milestoneEmpty = expectBoth(signalRule('milestone_only'), createUnlockState(), 0);
    expect(milestoneEmpty.unlocked).toBe(false);
    expect(milestoneEmpty.year.required).toBeNull();
    expect(milestoneEmpty.remainingNeeds).toEqual(['routes: 0/5 (5 more needed)']);
    const milestoneDone = expectBoth(signalRule('milestone_only'), stateWith({ routes: 5 }), 0);
    expect(milestoneDone.unlocked).toBe(true);
    expect(milestoneDone.via).toBe('requirements');
    expect(milestoneDone.requirementsMet).toBe(true);
    expect(milestoneDone.remainingNeeds).toEqual([]);

    const bothEmpty = expectBoth(signalRule('year_and_milestone'), createUnlockState(), 2009);
    expect(bothEmpty.unlocked).toBe(false);
    expect(bothEmpty.remainingNeeds).toEqual([
      'Reach year 2010 (1 year to go)',
      'deliveries: 0/50 (50 more needed)',
    ]);
    const yearMet = expectBoth(signalRule('year_and_milestone'), stateWith({ deliveries: 50 }), 2009);
    expect(yearMet.unlocked).toBe(false);
    expect(yearMet.remainingNeeds).toEqual(['Reach year 2010 (1 year to go)']);
    const milestoneMet = expectBoth(signalRule('year_and_milestone'), stateWith({ deliveries: 49 }), 2010);
    expect(milestoneMet.unlocked).toBe(false);
    expect(milestoneMet.remainingNeeds).toEqual(['deliveries: 49/50 (1 more needed)']);
    const bothDone = expectBoth(
      signalRule('year_and_milestone'),
      stateWith({ deliveries: 50 }),
      2010,
    );
    expect(bothDone.unlocked).toBe(true);
    expect(bothDone.via).toBe('requirements');
    expect(bothDone.requirementsMet).toBe(true);
    expect(bothDone.remainingNeeds).toEqual([]);
  });

  test('rules with milestones plus a contract still open through year and milestones', () => {
    const combined = signalRule('contract_and_milestones');
    const early = expectBoth(combined, createUnlockState(), 2009);
    expect(early.unlocked).toBe(false);
    expect(early.remainingNeeds).toEqual([
      'Reach year 2010 (1 year to go)',
      'routes: 0/5 (5 more needed)',
      'or complete contract clean_fuel',
    ]);
    const byRequirements = expectBoth(combined, stateWith({ routes: 5 }), 2010);
    expect(byRequirements.unlocked).toBe(true);
    expect(byRequirements.via).toBe('requirements');
    expect(byRequirements.requirementsMet).toBe(true);
    expect(byRequirements.remainingNeeds).toEqual([]);
    const byContract = expectBoth(combined, stateWith({}, ['clean_fuel']), 2000);
    expect(byContract.unlocked).toBe(true);
    expect(byContract.via).toBe('contract');
    expect(byContract.requirementsMet).toBe(false);
    expect(byContract.remainingNeeds).toEqual([]);

    const noYear = signalRule('contract_and_milestones_no_year');
    const noYearLocked = expectBoth(noYear, createUnlockState(), 0);
    expect(noYearLocked.unlocked).toBe(false);
    expect(noYearLocked.year.required).toBeNull();
    expect(noYearLocked.remainingNeeds).toEqual([
      'routes: 0/5 (5 more needed)',
      'or complete contract air_run',
    ]);
    const noYearDone = expectBoth(noYear, stateWith({ routes: 5 }), 0);
    expect(noYearDone.unlocked).toBe(true);
    expect(noYearDone.via).toBe('requirements');
    expect(noYearDone.requirementsMet).toBe(true);
    const noYearContract = expectBoth(noYear, stateWith({}, ['air_run']), 0);
    expect(noYearContract.unlocked).toBe(true);
    expect(noYearContract.via).toBe('contract');
  });

  test('contract-only rules list only the contract line at every year', () => {
    const cases: Array<[string, number | null, string]> = [
      ['contract_only_with_year', 2005, 'fuel_run'],
      ['contract_only_no_year', null, 'chem_run'],
    ];
    for (const [id, requiredYear, contractId] of cases) {
      const type = signalRule(id);
      for (const year of [0, 2004, 2005, 2010, 2030]) {
        const locked = expectBoth(type, createUnlockState(), year);
        expect(locked.unlocked).toBe(false);
        expect(locked.via).toBeNull();
        expect(locked.requirementsMet).toBe(false);
        expect(locked.year.required).toBe(requiredYear);
        expect(locked.contract).toEqual({ id: contractId, completed: false });
        expect(locked.remainingNeeds).toEqual([`or complete contract ${contractId}`]);
        expect(locked.year.met).toBe(requiredYear === null || year >= requiredYear);
      }

      for (const year of [0, 2005, 2030]) {
        const byContract = expectBoth(type, stateWith({}, [contractId]), year);
        expect(byContract.unlocked).toBe(true);
        expect(byContract.via).toBe('contract');
        expect(byContract.requirementsMet).toBe(false);
        expect(byContract.remainingNeeds).toEqual([]);

        const granted = stateWith({});
        granted.unlockedTypeIds.push(id);
        const byGrant = expectBoth(type, granted, year);
        expect(byGrant.unlocked).toBe(true);
        expect(byGrant.via).toBe('granted');
        expect(byGrant.requirementsMet).toBe(false);
        expect(byGrant.remainingNeeds).toEqual([]);
      }
    }
  });

  test('evaluateUnlock and computeUnlockProgress return the same result for all rules and years', () => {
    const types: VehicleType[] = [
      ...SIGNAL_RULES,
      ruleType('starter_fixture', { starter: true, year: null, milestones: [], contract: null }),
    ];
    const states: UnlockState[] = [
      createUnlockState(),
      stateWith({ routes: 5 }),
      stateWith({ routes: 5, deliveries: 50 }),
      stateWith({}, ['fuel_run', 'chem_run', 'clean_fuel', 'air_run']),
      stateWith({ deliveries: 49 }, ['clean_fuel']),
    ];
    const years = [0, 1999, 2004, 2005, 2009.9, 2010, 2015, 2030, Number.NaN, Infinity, -Infinity];
    for (const type of types) {
      const granted = stateWith({});
      granted.unlockedTypeIds.push(type.id);
      const allStates = [...states, granted];
      for (const state of allStates) {
        for (const year of years) {
          expect(evaluateUnlock(type, state, year)).toEqual(
            computeUnlockProgress(type, state, year),
          );
        }
      }
    }
  });
});
