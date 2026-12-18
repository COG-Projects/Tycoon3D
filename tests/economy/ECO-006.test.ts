import { describe, expect, test } from 'bun:test';
import {
  CONTRACT_DEFINITIONS,
  CONTRACT_GOALS,
  getContractDefinition,
  type ContractDefinition,
} from '../../src/data/economy/contracts';
import { CARGO_TYPES } from '../../src/data/cargoTypes';
import {
  acceptContract,
  advanceContracts,
  applyContractCompletions,
  applyContractEvents,
  cloneContractState,
  contractGoalLabel,
  createContractState,
  expireContracts,
  getActiveContract,
  isContractCompleted,
  isContractFailed,
  normalizeContractState,
  parseContractState,
  recordContractProgress,
  saveContractState,
  serializeContractState,
  type ContractState,
} from '../../src/sim/economy/contracts';
import { createUnlockState } from '../../src/sim/unlocks/registry';
import type { GameState } from '../../src/sim/types';

function gameState(): GameState {
  return {
    day: 12,
    money: 1_000,
    nextId: 1,
    ledger: [],
    unlocks: createUnlockState(),
  } as unknown as GameState;
}

describe('ECO-006 contracts and delivery goals', () => {
  test('contract definitions cover cargo, rail units and sea deliveries with exact data', () => {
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
    }
    expect(getContractDefinition('fuel_run')).toMatchObject({
      goal: 'cargo',
      cargo: 'fuel',
      amount: 120,
      deadlineDays: 20,
      reward: 6_000,
      unlock: 'fuel_tanker',
    });
    expect(getContractDefinition('chem_run').unlock).toBe('chem_tanker');
    expect(getContractDefinition('clean_fuel').unlock).toBe('e_tanker');
    expect(getContractDefinition('rail_haul')).toMatchObject({ goal: 'rail_units', cargo: null, amount: 200 });
    expect(getContractDefinition('sea_delivery')).toMatchObject({ goal: 'sea_deliveries', cargo: null, amount: 15 });
    expect(() => getContractDefinition('missing')).toThrow('Unknown contract');
    expect(contractGoalLabel('cargo')).toBe('Deliver cargo');
    expect(contractGoalLabel('rail_units')).toBe('Rail units');
    expect(contractGoalLabel('sea_deliveries')).toBe('Sea deliveries');
  });

  test('accepts a contract and tracks cargo progress without changing the input state', () => {
    const empty = createContractState();
    const accepted = acceptContract(empty, 'fuel_run', 10);
    expect(empty.active).toEqual([]);
    expect(accepted.event).toEqual({ type: 'contract_accepted', contractId: 'fuel_run', day: 10, deadlineDay: 30 });
    expect(accepted.state.active).toEqual([{ id: 'fuel_run', acceptedDay: 10, deadlineDay: 30, delivered: 0 }]);
    expect(getActiveContract(accepted.state, 'fuel_run')).toEqual(accepted.state.active[0]);
    expect(getActiveContract(accepted.state, 'chem_run')).toBeNull();

    // Wrong cargo and other transport do not count.
    const wrong = recordContractProgress(accepted.state, { cargoId: 'chemicals', units: 50, transport: 'truck' }, 11);
    expect(wrong.events).toEqual([]);
    expect(wrong.state.active[0].delivered).toBe(0);

    // Matching cargo counts and caps at the contract amount.
    const partial = recordContractProgress(accepted.state, { cargoId: 'fuel', units: 70, transport: 'truck' }, 12);
    expect(partial.events).toEqual([
      { type: 'contract_progress', contractId: 'fuel_run', day: 12, delivered: 70, amount: 120 },
    ]);
    expect(partial.completed).toEqual([]);
    expect(partial.state.active[0].delivered).toBe(70);
    expect(accepted.state.active[0].delivered).toBe(0);

    const finish = recordContractProgress(partial.state, { cargoId: 'fuel', units: 80, transport: 'truck' }, 13);
    expect(finish.events).toEqual([
      { type: 'contract_progress', contractId: 'fuel_run', day: 13, delivered: 120, amount: 120 },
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

    // Applying the same events again would pay again, so callers apply each event once.
    // A contract with no unlock only adds the contract ID.
    const clean = acceptContract(createContractState(), 'rail_haul', 1).state;
    const cleanDone = recordContractProgress(clean, { units: 200, transport: 'train' }, 2);
    const game2 = gameState();
    applyContractCompletions(game2, cleanDone.completed);
    expect(game2.money).toBe(6_000);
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
    const rail = recordContractProgress(truck.state, { cargoId: 'grain', units: 120, transport: 'train' }, 2);
    expect(rail.events).toEqual([
      { type: 'contract_progress', contractId: 'rail_haul', day: 2, delivered: 120, amount: 200 },
    ]);
    expect(rail.state.active.find((contract) => contract.id === 'rail_haul')?.delivered).toBe(120);
    expect(rail.state.active.find((contract) => contract.id === 'sea_delivery')?.delivered).toBe(0);

    // Boat deliveries count one per event by default, or by the deliveries field.
    const sea = recordContractProgress(rail.state, { cargoId: 'goods', units: 30, transport: 'boat' }, 3);
    expect(sea.events).toEqual([
      { type: 'contract_progress', contractId: 'sea_delivery', day: 3, delivered: 1, amount: 15 },
    ]);
    const seaBatch = recordContractProgress(sea.state, { units: 0, transport: 'boat', deliveries: 14 }, 4);
    expect(seaBatch.completed).toEqual([{ contractId: 'sea_delivery', reward: 7_000, unlock: null }]);
    expect(seaBatch.state.active.map((contract) => contract.id)).toEqual(['rail_haul']);
    expect(seaBatch.state.completed).toEqual(['sea_delivery']);

    const railDone = recordContractProgress(seaBatch.state, { units: 80, transport: 'train' }, 5);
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

    // Both can fail together on a late day.
    const allFailed = expireContracts(retry.state, 100);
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
});
