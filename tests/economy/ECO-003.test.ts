import { describe, expect, test } from 'bun:test';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { createVehicleRegistry } from '../../src/sim/unlocks/registry';
import {
  calculateCompanyValue,
  companyValue,
  companyValueBreakdown,
  companyValueFromState,
  computeCompanyValue,
  getCompanyValue,
} from '../../src/sim/economy/companyValue';
import type { VehicleState } from '../../src/sim/fleet/types';
import type { GameState } from '../../src/sim/types';

const REGISTRY = createVehicleRegistry(STAGE1_VEHICLE_TYPES);

function vehicle(id: number, incomeTotal = 0): VehicleState {
  return {
    id,
    name: `Vehicle ${id}`,
    transport: 'truck',
    typeId: 'small_truck',
    units: [{ id: id * 10, typeId: 'small_truck', condition: 1, mileage: 0, ageTicks: 0, cargo: null }],
    routeId: null,
    groupId: null,
    tile: { x: 0, y: 0 },
    lastDir: { dx: 0, dy: 0 },
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'idle',
    dwellTicks: 0,
    dwellReason: null,
    alert: null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 0,
    trips: 0,
    incomeTotal,
    runningCostTotal: 0,
  };
}

describe('ECO-003 company value calculation', () => {
  test('sums cash, resale, infrastructure and contracts, then subtracts debt', () => {
    const breakdown = companyValueBreakdown({
      cash: 1_000,
      vehicles: [vehicle(1), vehicle(2)],
      registry: REGISTRY,
      infrastructure: 2_500,
      contracts: [{ value: 300 }, { reward: 200 }, { amount: 100, status: 'completed' }],
      debt: 400,
    });

    expect(breakdown.cash).toBe(1_000);
    expect(breakdown.resale).toBeGreaterThan(0);
    expect(breakdown.infrastructure).toBe(2_500);
    expect(breakdown.contracts).toBe(600);
    expect(breakdown.debt).toBe(400);
    expect(breakdown.total).toBe(
      1_000 + breakdown.resale + 2_500 + 600 - 400,
    );
    expect(calculateCompanyValue({
      cash: 1_000,
      vehicles: [vehicle(1), vehicle(2)],
      registry: REGISTRY,
      infrastructure: 2_500,
      contracts: [{ value: 300 }, { reward: 200 }, { amount: 100, status: 'completed' }],
      debt: 400,
    })).toBe(breakdown.total);

    // Alias exports agree.
    expect(companyValue({ cash: 1_000, debt: 400 })).toBe(600);
    expect(computeCompanyValue({ cash: 1_000, debt: 400 })).toBe(600);
    expect(getCompanyValue({ cash: 1_000, debt: 400 })).toBe(600);
    expect(calculateCompanyValue(1_000)).toBe(1_000);
  });

  test('accepts component overrides and state convenience', () => {
    const override = companyValueBreakdown({ override: 999_999, cash: 1, debt: 50 });
    expect(override).toEqual({ cash: 999_999, resale: 0, infrastructure: 0, contracts: 0, debt: 0, total: 999_999 });

    const valueOverride = companyValueBreakdown({ value: 42, cash: 1, debt: 50 });
    expect(valueOverride.total).toBe(42);

    // Resale and infrastructure can be passed directly.
    const direct = companyValueBreakdown({
      cash: 100,
      resaleValue: 250,
      infrastructureValue: 1_000,
      contractValue: 50,
      debt: 25,
    });
    expect(direct).toEqual({ cash: 100, resale: 250, infrastructure: 1_000, contracts: 50, debt: 25, total: 1_375 });

    // Infrastructure array supports value, cost and tile-based entries.
    const infra = companyValueBreakdown({
      infrastructure: [
        { value: 10 },
        { cost: 20 },
        { tiles: 3, valuePerTile: 5 },
        { tiles: 2, costPerTile: 4 },
      ],
    });
    expect(infra.infrastructure).toBe(10 + 20 + 15 + 8);

    // Contract array skips failed or expired contracts.
    const contracts = companyValueBreakdown({
      contracts: [
        { value: 10 },
        { reward: 20, status: 'failed' },
        { amount: 30, status: 'expired' },
        { value: 40, status: 'active' },
      ],
    });
    expect(contracts.contracts).toBe(10 + 40);

    // Debt can come from loans or company.debt.
    const loans = companyValueBreakdown({ cash: 500, loans: [{ balance: 100 }, { principal: 50 }] });
    expect(loans.debt).toBe(150);
    expect(loans.total).toBe(350);

    const companyDebt = companyValueBreakdown({ cash: 500, company: { debt: 75 } });
    expect(companyDebt.debt).toBe(75);
    expect(companyDebt.total).toBe(425);

    const state = {
      money: 800,
      vehicles: [vehicle(3)],
      company: { cash: 800, debt: 120 },
    } as unknown as GameState;
    expect(companyValueFromState(state, { infrastructureValue: 500, contractValue: 25 })).toBe(
      calculateCompanyValue({
        cash: 800,
        vehicles: [vehicle(3)],
        company: { cash: 800, debt: 120 },
        infrastructureValue: 500,
        contractValue: 25,
      }),
    );
  });

  test('returns zero for an empty company and validates bad input', () => {
    expect(companyValueBreakdown({})).toEqual({
      cash: 0,
      resale: 0,
      infrastructure: 0,
      contracts: 0,
      debt: 0,
      total: 0,
    });
    expect(companyValue({})).toBe(0);
    expect(() => companyValueBreakdown(null as never)).toThrow('Company value input must be an object or a number.');
    expect(() => companyValueBreakdown('bad' as never)).toThrow('Company value input must be an object or a number.');
    expect(() => companyValueFromState(null as never)).toThrow('Company value state must be an object.');
  });

  test('is deterministic and does not mutate input', () => {
    const input = {
      cash: 1_000,
      vehicles: [vehicle(1)],
      registry: REGISTRY,
      infrastructure: [{ value: 500 }],
      contracts: [{ value: 100 }],
      debt: 50,
      company: { cash: 1_000, debt: 50 },
    };
    const before = JSON.stringify(input);
    const first = companyValueBreakdown(input);
    const second = companyValueBreakdown(input);
    expect(second).toEqual(first);
    expect(JSON.stringify(input)).toBe(before);
    expect(first.total).toBe(1_000 + first.resale + 500 + 100 - 50);
  });
});
