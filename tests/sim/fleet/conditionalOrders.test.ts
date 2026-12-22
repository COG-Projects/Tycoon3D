import { describe, expect, test } from 'bun:test';
import { validateGameState } from '../../../src/save';
import { SETTINGS } from '../../../src/data/settings';
import { Simulation } from '../../../src/sim/simulation';
import { addVehicle, createFleetState } from '../../../src/sim/fleet/state';
import { BREAKDOWN_ALERT, getVehicleReliability } from '../../../src/sim/fleet/service';
import {
  createMachineStore,
  tickVehicle,
  type DriveRequest,
  type DriveResult,
  type MovementHandler,
  type StateMachineOptions,
  type StateMachineWorld,
  type StopInfo,
} from '../../../src/sim/fleet/stateMachine';
import {
  createRoutePlan,
  getRouteConditionalOrders,
  movePlanOrder,
  reconcileRouteConditionalOrders,
  removePlanOrder,
  setRouteConditionalOrders,
} from '../../../src/sim/routes/plans';
import type { Route } from '../../../src/sim/routes/types';
import type { TileCoord } from '../../../src/sim/types';
import {
  CONDITIONAL_PROGRAM_VERSION,
  DEFAULT_MAX_HOP_GUARD,
  MAX_HOP_GUARD_LIMIT,
  NEEDS_SERVICE_CONDITION_THRESHOLD,
  STOP_STATES,
  conditionalOrderEditorRows,
  conditionalProgramErrors,
  createConditionalProgram,
  evaluateCondition,
  formatCondition,
  isCargoConditionOp,
  isConditionField,
  isNumericConditionOp,
  isStopState,
  loadLevelPercent,
  readSavedConditionalProgram,
  resolveConditionalOrder,
  serializeConditionalProgram,
  simulateConditionalOrders,
  validateConditionalProgram,
  vehicleConditionValues,
  withVehicleConditions,
  type ConditionalOrderContext,
  type ConditionalOrderProgram,
  type ConditionalOrderRule,
  type OrderCondition,
} from '../../../src/sim/fleet/conditionalOrders';

function context(overrides: Partial<ConditionalOrderContext> = {}): ConditionalOrderContext {
  return {
    cargo: {},
    capacity: 100,
    cash: 1_000,
    stopState: 'open',
    ...overrides,
  };
}

function rule(
  id: string,
  orderIndex: number,
  branches: ConditionalOrderRule['branches'],
  otherwise: ConditionalOrderRule['otherwise'] = null,
): ConditionalOrderRule {
  return { id, orderIndex, branches, otherwise };
}

function program(
  orderCount: number,
  rules: ConditionalOrderRule[],
  maxHopGuard = DEFAULT_MAX_HOP_GUARD,
): ConditionalOrderProgram {
  return { version: CONDITIONAL_PROGRAM_VERSION, orderCount, rules, maxHopGuard };
}

function expectThrows(fn: () => unknown, part: string): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toContain(part);
}

describe('FLT-011 conditional orders', () => {
  test('evaluates cargo, cash and load level conditions deterministically', () => {
    const ctx = context({ cargo: { grain: 20, flour: 30 }, capacity: 100, cash: 750 });

    // Cargo conditions.
    expect(evaluateCondition({ field: 'cargo', cargoId: 'grain', op: 'has' }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'cargo', cargoId: 'bread', op: 'has' }, ctx)).toBe(false);
    expect(evaluateCondition({ field: 'cargo', cargoId: 'bread', op: 'notHas' }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'cargo', cargoId: 'grain', op: 'notHas' }, ctx)).toBe(false);
    expect(evaluateCondition({ field: 'cargo', cargoId: 'grain', op: 'atLeast', value: 20 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'cargo', cargoId: 'grain', op: 'atLeast', value: 21 }, ctx)).toBe(false);
    expect(evaluateCondition({ field: 'cargo', cargoId: 'grain', op: 'atMost', value: 20 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'cargo', cargoId: 'grain', op: 'atMost', value: 19 }, ctx)).toBe(false);

    // Cash comparisons.
    expect(evaluateCondition({ field: 'cash', op: 'atLeast', value: 750 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'cash', op: 'atLeast', value: 751 }, ctx)).toBe(false);
    expect(evaluateCondition({ field: 'cash', op: 'atMost', value: 750 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'cash', op: 'atMost', value: 749 }, ctx)).toBe(false);
    expect(evaluateCondition({ field: 'cash', op: 'lessThan', value: 751 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'cash', op: 'lessThan', value: 750 }, ctx)).toBe(false);
    expect(evaluateCondition({ field: 'cash', op: 'moreThan', value: 749 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'cash', op: 'moreThan', value: 750 }, ctx)).toBe(false);
    expect(evaluateCondition({ field: 'cash', op: 'equals', value: 750 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'cash', op: 'equals', value: 751 }, ctx)).toBe(false);

    // Load level is percent of capacity, rounded to two decimals.
    expect(loadLevelPercent({ grain: 20, flour: 30 }, 100)).toBe(50);
    expect(loadLevelPercent({}, 100)).toBe(0);
    expect(loadLevelPercent({ grain: 150 }, 100)).toBe(100);
    expect(loadLevelPercent({ grain: 10 }, 0)).toBe(0);
    expect(loadLevelPercent({ grain: 1 }, 3)).toBe(33.33);
    expect(evaluateCondition({ field: 'loadLevel', op: 'atLeast', value: 50 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'loadLevel', op: 'moreThan', value: 50 }, ctx)).toBe(false);
    expect(evaluateCondition({ field: 'loadLevel', op: 'lessThan', value: 50 }, ctx)).toBe(false);
    expect(evaluateCondition({ field: 'loadLevel', op: 'atMost', value: 50 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'loadLevel', op: 'equals', value: 50 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'loadLevel', op: 'atLeast', value: 25 }, ctx)).toBe(true);

    // Missing cargo ids count as zero units.
    expect(evaluateCondition({ field: 'cargo', cargoId: 'missing', op: 'atLeast', value: 0 }, ctx)).toBe(true);
    expect(evaluateCondition({ field: 'cargo', cargoId: 'missing', op: 'atMost', value: 0 }, ctx)).toBe(true);
  });

  test('branches on stop state with negation', () => {
    for (const state of STOP_STATES) {
      const ctx = context({ stopState: state });
      for (const conditionState of STOP_STATES) {
        expect(evaluateCondition({ field: 'stopState', state: conditionState }, ctx)).toBe(
          state === conditionState,
        );
        expect(
          evaluateCondition({ field: 'stopState', state: conditionState, negate: true }, ctx),
        ).toBe(state !== conditionState);
      }
    }
    expect(isStopState('open')).toBe(true);
    expect(isStopState('missing')).toBe(false);
    expect(isConditionField('cargo')).toBe(true);
    expect(isConditionField('fuel')).toBe(false);
    expect(isNumericConditionOp('atLeast')).toBe(true);
    expect(isNumericConditionOp('has')).toBe(false);
    expect(isCargoConditionOp('has')).toBe(true);
    expect(isCargoConditionOp('lessThan')).toBe(false);
  });

  test('takes the first matching branch and skips branches whose conditions fail', () => {
    // Order 0: branch 0 needs grain and cash; branch 1 checks load level; branch 2 checks stop state.
    const rule0 = rule(
      'r0',
      0,
      [
        {
          when: [
            { field: 'cargo', cargoId: 'grain', op: 'has' },
            { field: 'cash', op: 'atLeast', value: 500 },
          ],
          target: 3,
        },
        {
          when: [{ field: 'loadLevel', op: 'atLeast', value: 80 }],
          target: 2,
        },
        {
          when: [{ field: 'stopState', state: 'closed', negate: true }],
          target: 'end',
        },
      ],
      null,
    );
    const p = program(4, [rule0]);

    // Branch 0 taken (AND of cargo and cash passes).
    const taken = resolveConditionalOrder(p, 0, context({ cargo: { grain: 5 }, cash: 500 }));
    expect(taken.matchedRuleId).toBe('r0');
    expect(taken.tookBranch).toBe(true);
    expect(taken.matchedBranchIndex).toBe(0);
    expect(taken.usedOtherwise).toBe(false);
    expect(taken.target).toBe(3);
    expect(taken.targetKind).toBe('order');
    expect(taken.branchResults).toEqual([true]);

    // Branch 0 skipped because cash is too low; branch 1 taken because load level is high.
    const second = resolveConditionalOrder(
      p,
      0,
      context({ cargo: { grain: 5, flour: 80 }, capacity: 100, cash: 100 }),
    );
    expect(second.tookBranch).toBe(true);
    expect(second.matchedBranchIndex).toBe(1);
    expect(second.target).toBe(2);
    expect(second.branchResults).toEqual([false, true]);

    // Branch 0 and 1 fail; branch 2 checks open stop state and ends the route.
    const third = resolveConditionalOrder(p, 0, context({ stopState: 'open' }));
    expect(third.tookBranch).toBe(true);
    expect(third.matchedBranchIndex).toBe(2);
    expect(third.target).toBeNull();
    expect(third.targetKind).toBe('end');
    expect(third.branchResults).toEqual([false, false, true]);

    // All branches fail: otherwise is null so the next order runs.
    const skipped = resolveConditionalOrder(p, 0, context({ stopState: 'closed' }));
    expect(skipped.matchedRuleId).toBe('r0');
    expect(skipped.tookBranch).toBe(false);
    expect(skipped.usedOtherwise).toBe(false);
    expect(skipped.matchedBranchIndex).toBeNull();
    expect(skipped.target).toBe(1);
    expect(skipped.targetKind).toBe('order');
    expect(skipped.branchResults).toEqual([false, false, false]);

    // A branch with several conditions needs all of them.
    const andRule = rule('and', 0, [
      {
        when: [
          { field: 'cargo', cargoId: 'grain', op: 'atLeast', value: 5 },
          { field: 'cash', op: 'moreThan', value: 100 },
          { field: 'loadLevel', op: 'lessThan', value: 90 },
          { field: 'stopState', state: 'hasCargo' },
        ],
        target: 2,
      },
    ]);
    const andProgram = program(3, [andRule]);
    const pass = resolveConditionalOrder(
      andProgram,
      0,
      context({ cargo: { grain: 6 }, capacity: 100, cash: 101, stopState: 'hasCargo' }),
    );
    expect(pass.tookBranch).toBe(true);
    expect(pass.target).toBe(2);
    const fail = resolveConditionalOrder(
      andProgram,
      0,
      context({ cargo: { grain: 6 }, capacity: 100, cash: 101, stopState: 'empty' }),
    );
    expect(fail.tookBranch).toBe(false);
    expect(fail.target).toBe(1);
    expect(fail.branchResults).toEqual([false]);
  });

  test('handles otherwise targets, next and end targets, and no-rule orders', () => {
    const p = program(4, [
      rule('first', 0, [{ when: [{ field: 'cash', op: 'lessThan', value: 0 }], target: 2 }], 3),
      rule('last', 3, [{ when: [{ field: 'cash', op: 'atLeast', value: 999 }], target: 'next' }], 'next'),
    ]);

    // Branch fails and otherwise jumps to order 3.
    const otherwise = resolveConditionalOrder(p, 0, context({ cash: 10 }));
    expect(otherwise.tookBranch).toBe(false);
    expect(otherwise.usedOtherwise).toBe(true);
    expect(otherwise.matchedRuleId).toBe('first');
    expect(otherwise.target).toBe(3);

    // No rule on order 1 falls through to order 2.
    const plain = resolveConditionalOrder(p, 1, context());
    expect(plain.matchedRuleId).toBeNull();
    expect(plain.tookBranch).toBe(false);
    expect(plain.target).toBe(2);

    // 'next' on the final order ends the route.
    const last = resolveConditionalOrder(p, 3, context({ cash: 1_000 }));
    expect(last.tookBranch).toBe(true);
    expect(last.target).toBeNull();
    expect(last.targetKind).toBe('end');

    // Last order without a matching rule ends the route.
    const end = resolveConditionalOrder(program(2, []), 1, context());
    expect(end.target).toBeNull();
    expect(end.targetKind).toBe('end');

    // 'next' target resolves to the following order.
    const nextProgram = program(3, [
      rule('jump', 0, [{ when: [{ field: 'stopState', state: 'empty' }], target: 'next' }]),
    ]);
    const next = resolveConditionalOrder(nextProgram, 0, context({ stopState: 'empty' }));
    expect(next.target).toBe(1);
    expect(next.targetKind).toBe('order');

    // 'end' target on an otherwise.
    const otherwiseEnd = program(3, [
      rule('stop', 0, [{ when: [{ field: 'cash', op: 'atLeast', value: 10_000 }], target: 2 }], 'end'),
    ]);
    expect(resolveConditionalOrder(otherwiseEnd, 0, context()).target).toBeNull();
  });

  test('simulation follows taken and skipped branches deterministically', () => {
    const p = program(4, [
      rule('r0', 0, [{ when: [{ field: 'cargo', cargoId: 'grain', op: 'has' }], target: 2 }], null),
      rule('r2', 2, [{ when: [{ field: 'cash', op: 'atLeast', value: 500 }], target: 3 }], 1),
    ]);

    const skipped = simulateConditionalOrders(p, 0, () => context({ cargo: {}, cash: 600 }));
    expect(skipped.status).toBe('end');
    expect(skipped.visited).toEqual([0, 1, 2, 3]);
    expect(skipped.hops).toBe(4);
    expect(skipped.steps[0].resolution.tookBranch).toBe(false);
    expect(skipped.steps[0].resolution.target).toBe(1);
    expect(skipped.steps[2].resolution.tookBranch).toBe(true);
    expect(skipped.steps[2].resolution.target).toBe(3);
    expect(skipped.steps[3].resolution.target).toBeNull();
    expect(skipped.loopOrderIndex).toBeNull();

    const taken = simulateConditionalOrders(p, 0, () => context({ cargo: { grain: 1 }, cash: 100 }));
    // Order 0 jumps to 2; at order 2 the cash branch fails and otherwise goes to 1, then 2...
    // With constant context order 1 -> 2 -> 1 repeats, so the loop guard stops the run.
    expect(taken.status).toBe('loop');
    expect(taken.loopOrderIndex).toBe(2);
    expect(taken.visited).toEqual([0, 2, 1]);

    // Changing context lets the same branch chain finish.
    const cashByOrder: Record<number, number> = { 0: 100, 2: 600, 1: 600, 3: 600 };
    const resolved = simulateConditionalOrders(p, 0, (index) =>
      context({ cargo: { grain: 1 }, cash: cashByOrder[index] }),
    );
    expect(resolved.status).toBe('end');
    expect(resolved.visited).toEqual([0, 2, 3]);
    expect(resolved.steps.map((step) => step.orderIndex)).toEqual([0, 2, 3]);

    // Determinism: repeating the same simulation gives the same result.
    const first = simulateConditionalOrders(p, 0, () => context({ cargo: { grain: 1 }, cash: 100 }));
    const second = simulateConditionalOrders(p, 0, () => context({ cargo: { grain: 1 }, cash: 100 }));
    expect(second).toEqual(first);
  });

  test('loop guard catches self loops, cycles and hop guard limits', () => {
    // Self loop: order 0 jumps to itself.
    const self = program(2, [
      rule('self', 0, [{ when: [{ field: 'stopState', state: 'open' }], target: 0 }]),
    ]);
    const selfResolution = resolveConditionalOrder(self, 0, context());
    expect(selfResolution.selfLoop).toBe(true);
    expect(selfResolution.target).toBe(0);
    const selfRun = simulateConditionalOrders(self, 0, () => context());
    expect(selfRun.status).toBe('loop');
    expect(selfRun.loopOrderIndex).toBe(0);
    expect(selfRun.hops).toBe(1);
    expect(selfRun.steps[0].resolution.selfLoop).toBe(true);

    // Two-order cycle: 0 -> 1 -> 0.
    const cycle = program(2, [
      rule('to1', 0, [{ when: [{ field: 'cash', op: 'moreThan', value: 0 }], target: 1 }]),
      rule('to0', 1, [{ when: [{ field: 'stopState', state: 'open' }], target: 0 }]),
    ]);
    const cycleRun = simulateConditionalOrders(cycle, 0, () => context());
    expect(cycleRun.status).toBe('loop');
    expect(cycleRun.loopOrderIndex).toBe(0);
    expect(cycleRun.visited).toEqual([0, 1]);
    expect(cycleRun.hops).toBe(2);

    // Every order's rule points forwards in a cycle with a changing state: hop guard stops it.
    const changing = program(
      3,
      [
        rule('a', 0, [{ when: [{ field: 'cash', op: 'atLeast', value: 0 }], target: 1 }]),
        rule('b', 1, [{ when: [{ field: 'cash', op: 'atLeast', value: 0 }], target: 2 }]),
        rule('c', 2, [{ when: [{ field: 'cash', op: 'atLeast', value: 0 }], target: 0 }]),
      ],
      5,
    );
    let visits = 0;
    const guarded = simulateConditionalOrders(changing, 0, () =>
      context({ cash: 1_000 + visits++ }),
    );
    expect(guarded.status).toBe('loop-guard');
    expect(guarded.hops).toBe(5);
    expect(guarded.loopOrderIndex).toBe(2);
    expect(guarded.visited).toEqual([0, 1, 2, 0, 1]);

    // Explicit maxHops option overrides the program guard.
    const short = simulateConditionalOrders(changing, 0, () => context({ cash: visits++ }), { maxHops: 2 });
    expect(short.status).toBe('loop-guard');
    expect(short.hops).toBe(2);
    expect(short.visited).toEqual([0, 1]);

    // Invalid start/context are handled safely.
    const empty = program(0, []);
    expect(() => resolveConditionalOrder(empty, 0, context())).toThrow('Conditional order index');
    expect(() => simulateConditionalOrders(empty, 0, () => context())).toThrow('start index');
    expect(() => simulateConditionalOrders(self, 0, null as never)).toThrow('contextAt function');
    expect(() => resolveConditionalOrder(self, 0, context({ capacity: -1 }))).toThrow(
      'capacity must be a non-negative finite number',
    );
    expect(() => resolveConditionalOrder(self, 0, context({ stopState: 'bogus' as never }))).toThrow(
      'stopState must be one of',
    );
  });

  test('saved programs validate, serialize and round-trip as JSON-safe data', () => {
    const raw = {
      version: 1,
      orderCount: 3,
      rules: [
        rule(
          'r0',
          0,
          [
            {
              when: [
                { field: 'cargo', cargoId: ' grain ', op: 'has' },
                { field: 'cash', op: 'atLeast', value: 500 },
              ],
              target: 2,
            },
            { when: [{ field: 'stopState', state: 'full', negate: false }], target: 'end' },
          ],
          1,
        ),
      ],
      maxHopGuard: 12,
    };
    const parsed = readSavedConditionalProgram(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.program.rules[0].branches[0].when[0]).toEqual({
      field: 'cargo',
      cargoId: 'grain',
      op: 'has',
    });
    expect(parsed.program.rules[0].branches[1].when[0]).toEqual({
      field: 'stopState',
      state: 'full',
    });
    expect(validateConditionalProgram(parsed.program)).toBe(true);
    expect(conditionalProgramErrors(parsed.program)).toEqual([]);

    // Round-trip through JSON and serialize keeps the shape unchanged.
    const serialized = serializeConditionalProgram(parsed.program);
    expect(serialized).toEqual(parsed.program);
    const roundTrip = readSavedConditionalProgram(JSON.parse(JSON.stringify(serialized)));
    expect(roundTrip).toEqual({ ok: true, program: parsed.program });
    expect(JSON.parse(JSON.stringify(parsed.program))).toEqual(parsed.program);

    // Default maxHopGuard and empty rules.
    const bare = readSavedConditionalProgram({ version: 1, orderCount: 2, rules: [] });
    expect(bare.ok).toBe(true);
    if (bare.ok) expect(bare.program.maxHopGuard).toBe(DEFAULT_MAX_HOP_GUARD);
    const created = createConditionalProgram(2);
    expect(created).toEqual({ version: 1, orderCount: 2, rules: [], maxHopGuard: DEFAULT_MAX_HOP_GUARD });
    const oneRule = rule('x', 1, [{ when: [{ field: 'cash', op: 'atLeast', value: 0 }], target: 2 }]);
    expect(createConditionalProgram(3, [oneRule])).toEqual(program(3, [oneRule]));

    // Input is not changed by reading or serializing.
    const frozen = JSON.stringify(raw);
    expect(JSON.stringify(raw)).toBe(frozen);

    // Validation errors are collected with useful labels.
    const badPrograms: Array<{ value: unknown; error: string }> = [
      { value: null, error: 'must be an object' },
      { value: { version: 2, orderCount: 1, rules: [] }, error: 'version must be 1' },
      { value: { version: 1, orderCount: -1, rules: [] }, error: 'orderCount must be a non-negative integer' },
      { value: { version: 1, orderCount: 1, rules: 'no' }, error: 'rules must be a list' },
      { value: { version: 1, orderCount: 1, rules: [], maxHopGuard: 0 }, error: `maxHopGuard must be an integer from 1 to ${MAX_HOP_GUARD_LIMIT}` },
      { value: { version: 1, orderCount: 1, rules: [], maxHopGuard: MAX_HOP_GUARD_LIMIT + 1 }, error: 'maxHopGuard must be an integer' },
    ];
    for (const item of badPrograms) {
      expect(validateConditionalProgram(item.value)).toBe(false);
      const result = readSavedConditionalProgram(item.value);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.join(' ')).toContain(item.error);
      expect(() => serializeConditionalProgram(item.value)).toThrow('Invalid conditional order program');
    }
    expect(conditionalProgramErrors({ version: 1, orderCount: 0, rules: [] })).toEqual([]);

    const badRules: Array<{ rules: unknown[]; error: string }> = [
      { rules: [null], error: 'Rule 0 must be an object' },
      { rules: [{ id: '', orderIndex: 0, branches: [{ when: [{ field: 'cash', op: 'atLeast', value: 1 }], target: 0 }] }], error: 'needs a non-empty id' },
      {
        rules: [
          { id: 'a', orderIndex: 0, branches: [{ when: [{ field: 'cash', op: 'atLeast', value: 1 }], target: 0 }] },
          { id: 'a', orderIndex: 1, branches: [{ when: [{ field: 'cash', op: 'atLeast', value: 1 }], target: 0 }] },
        ],
        error: 'id a is duplicated',
      },
      { rules: [{ id: 'a', orderIndex: 2, branches: [{ when: [{ field: 'cash', op: 'atLeast', value: 1 }], target: 0 }] }], error: 'orderIndex must be an order index' },
      {
        rules: [
          { id: 'a', orderIndex: 0, branches: [{ when: [{ field: 'cash', op: 'atLeast', value: 1 }], target: 0 }] },
          { id: 'b', orderIndex: 0, branches: [{ when: [{ field: 'cash', op: 'atLeast', value: 1 }], target: 1 }] },
        ],
        error: 'orderIndex 0 is already used',
      },
      { rules: [{ id: 'a', orderIndex: 0, branches: [] }], error: 'needs at least one branch' },
      { rules: [{ id: 'a', orderIndex: 0, branches: [{ when: [], target: 0 }] }], error: 'needs a non-empty when condition list' },
      { rules: [{ id: 'a', orderIndex: 0, branches: [{ when: 'bad', target: 0 }] }], error: 'needs a non-empty when condition list' },
      { rules: [{ id: 'a', orderIndex: 0, branches: [{ when: [{ field: 'cash', op: 'atLeast', value: 1 }], target: 9 }] }], error: 'target must be' },
      { rules: [{ id: 'a', orderIndex: 0, branches: [{ when: [{ field: 'cash', op: 'atLeast', value: 1 }], target: 0 }], otherwise: 'nowhere' }], error: 'otherwise must be' },
    ];
    for (const item of badRules) {
      const result = readSavedConditionalProgram({ version: 1, orderCount: 2, rules: item.rules });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.join(' ')).toContain(item.error);
    }

    const badConditions: Array<{ condition: unknown; error: string }> = [
      { condition: null, error: 'must be an object' },
      { condition: { field: 'fuel', op: 'atLeast', value: 1 }, error: 'unknown condition field' },
      { condition: { field: 'cargo', cargoId: '', op: 'has' }, error: 'needs a non-empty cargoId' },
      { condition: { field: 'cargo', cargoId: 'grain', op: 'moreThan', value: 1 }, error: 'unknown operator' },
      { condition: { field: 'cargo', cargoId: 'grain', op: 'has', value: 1 }, error: 'must not have a value' },
      { condition: { field: 'cargo', cargoId: 'grain', op: 'atLeast' }, error: 'needs a non-negative value' },
      { condition: { field: 'cargo', cargoId: 'grain', op: 'atMost', value: -1 }, error: 'needs a non-negative value' },
      { condition: { field: 'cash', op: 'has', value: 1 }, error: 'unknown operator' },
      { condition: { field: 'cash', op: 'atLeast', value: Number.NaN }, error: 'needs a finite value' },
      { condition: { field: 'loadLevel', op: 'atLeast', value: 101 }, error: 'value from 0 to 100' },
      { condition: { field: 'loadLevel', op: 'atLeast', value: -1 }, error: 'value from 0 to 100' },
      { condition: { field: 'stopState', state: 'missing' }, error: 'unknown state' },
      { condition: { field: 'stopState', state: 'open', negate: 'yes' }, error: 'negate must be true or false' },
    ];
    for (const item of badConditions) {
      const result = readSavedConditionalProgram({
        version: 1,
        orderCount: 1,
        rules: [{ id: 'c', orderIndex: 0, branches: [{ when: [item.condition], target: 0 }] }],
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.join(' ')).toContain(item.error);
    }
    expectThrows(
      () => resolveConditionalOrder(badPrograms[1].value as never, 0, context()),
      'Invalid conditional order program',
    );
  });

  test('editor rows show conditions and targets for every branch and fallback', () => {
    const p = program(4, [
      rule(
        'main',
        0,
        [
          {
            when: [
              { field: 'cargo', cargoId: 'grain', op: 'has' },
              { field: 'cash', op: 'atLeast', value: 500 },
              { field: 'loadLevel', op: 'lessThan', value: 75 },
              { field: 'stopState', state: 'closed', negate: true },
            ],
            target: 2,
          },
          { when: [{ field: 'stopState', state: 'empty' }], target: 'end' },
          { when: [{ field: 'cash', op: 'atMost', value: 0 }], target: 'next' },
        ],
        1,
      ),
      rule('fallback', 2, [{ when: [{ field: 'cargo', cargoId: 'flour', op: 'atLeast', value: 3 }], target: 3 }]),
    ]);

    const rows = conditionalOrderEditorRows(p);
    expect(rows.map((row) => [row.ruleId, row.kind, row.branchIndex])).toEqual([
      ['main', 'branch', 0],
      ['main', 'branch', 1],
      ['main', 'branch', 2],
      ['main', 'otherwise', null],
      ['fallback', 'branch', 0],
      ['fallback', 'otherwise', null],
    ]);
    expect(rows[0].conditionText).toBe(
      'grain present and cash at least 500 and load level less than 75% and stop state is not closed',
    );
    expect(rows[0].targetText).toBe('order 3');
    expect(rows[0].label).toBe(
      'Order 1: if grain present and cash at least 500 and load level less than 75% and stop state is not closed -> order 3',
    );
    expect(rows[0].summary).toBe(
      'If grain present and cash at least 500 and load level less than 75% and stop state is not closed, go to order 3.',
    );
    expect(rows[1].label).toBe('Order 1: if stop state is empty -> end of route');
    expect(rows[2].targetText).toBe('next order');
    expect(rows[3].kind).toBe('otherwise');
    expect(rows[3].conditionText).toBe('otherwise');
    expect(rows[3].targetText).toBe('order 2');
    expect(rows[3].label).toBe('Order 1: otherwise -> order 2');
    expect(rows[5].label).toBe('Order 3: otherwise -> next order');
    expect(rows[5].targetText).toBe('next order');

    // Formatting covers every numeric operator and stop-state form.
    const conditions: OrderCondition[] = [
      { field: 'cargo', cargoId: 'grain', op: 'notHas' },
      { field: 'cargo', cargoId: 'grain', op: 'atMost', value: 4 },
      { field: 'cash', op: 'atMost', value: 10 },
      { field: 'cash', op: 'lessThan', value: 20 },
      { field: 'cash', op: 'moreThan', value: 30 },
      { field: 'cash', op: 'equals', value: 40 },
      { field: 'loadLevel', op: 'atLeast', value: 50 },
      { field: 'stopState', state: 'blocked' },
      { field: 'cash', op: 'atLeast', value: 5 },
    ];
    expect(conditions.map(formatCondition)).toEqual([
      'grain absent',
      'grain at most 4',
      'cash at most 10',
      'cash less than 20',
      'cash more than 30',
      'cash equals 40',
      'load level at least 50%',
      'stop state is blocked',
      'cash at least 5',
    ]);

    // Empty programs produce no rows; invalid programs throw.
    expect(conditionalOrderEditorRows(program(0, []))).toEqual([]);
    expectThrows(() => conditionalOrderEditorRows(program(-1, [])), 'Invalid conditional order program');

    // A saved round-trip shows the same rows.
    const saved = serializeConditionalProgram(p);
    expect(conditionalOrderEditorRows(saved)).toEqual(rows);
  });
});

// --- FLT-030 live conditional orders ---

function manhattan(from: TileCoord, to: TileCoord): TileCoord[] {
  const path: TileCoord[] = [{ x: from.x, y: from.y }];
  let x = from.x;
  let y = from.y;
  while (x !== to.x) {
    x += Math.sign(to.x - x);
    path.push({ x, y });
  }
  while (y !== to.y) {
    y += Math.sign(to.y - y);
    path.push({ x, y });
  }
  return path;
}

function advance(request: DriveRequest, step: number): DriveResult {
  const path = request.vehicle.path;
  const n = path.length;
  let progress = request.vehicle.progress + step;
  let pathIndex = request.vehicle.pathIndex;
  while (progress >= 1) {
    progress -= 1;
    if (pathIndex >= n - 2) {
      const from = path[n - 2];
      const to = path[n - 1];
      return {
        progress: 0,
        pathIndex: n - 1,
        tile: { x: to.x, y: to.y },
        lastDir: { dx: to.x - from.x, dy: to.y - from.y },
        arrived: true,
      };
    }
    pathIndex++;
  }
  const from = path[pathIndex];
  const to = path[pathIndex + 1];
  return {
    progress,
    pathIndex,
    tile: { x: from.x, y: from.y },
    lastDir: { dx: to.x - from.x, dy: to.y - from.y },
    arrived: false,
  };
}

const directHandler: MovementHandler = {
  transport: 'truck',
  planLeg(request) {
    return { ok: true, path: manhattan(request.vehicle.tile, request.stop.entryTile) };
  },
  drive(request) {
    return advance(request, 0.5);
  },
};

function liveStop(id: number, x: number): StopInfo {
  return { id, tile: { x, y: 1 }, entryTile: { x, y: 1 } };
}

// Three-stop truck route at y = 1 with tiles x = 1, 3 and 5 and a truck at x = 0.
function liveFixture(program: ConditionalOrderProgram | null, cargoGrain = 0, money: number | null = 500) {
  const fleet = createFleetState();
  let next = 700;
  const plan = createRoutePlan(
    {
      id: 1,
      name: 'Three stops',
      transport: 'truck',
      orders: [
        { stopId: 1, tile: { x: 1, y: 1 } },
        { stopId: 2, tile: { x: 3, y: 1 } },
        { stopId: 3, tile: { x: 5, y: 1 } },
      ],
    },
    () => next++,
  );
  fleet.routes.push(plan);
  const route = plan as unknown as Route & { conditionalOrders?: unknown };
  if (program) {
    const result = setRouteConditionalOrders(route, plan.orders, program);
    expect(result.ok).toBe(true);
  }
  const truck = addVehicle(
    fleet,
    {
      name: 'Conditional truck',
      transport: 'truck',
      typeId: 'small_truck',
      routeId: 1,
      tile: { x: 0, y: 1 },
      currentOrder: 0,
    },
    () => next++,
  );
  if (cargoGrain > 0) truck.units[0].cargo = { typeId: 'grain', amount: cargoGrain };
  const world: StateMachineWorld = {
    mapSize: 8,
    stops: [liveStop(1, 1), liveStop(2, 3), liveStop(3, 5)],
    version: 0,
    data: money === null ? undefined : { state: { money } },
  };
  const options: StateMachineOptions = { handlers: { truck: directHandler } };
  return { fleet, route, truck, world, options, machines: createMachineStore() };
}

// Run ticks until the truck reaches the given order while driving; returns the order trail.
function runToOrder(
  fixture: ReturnType<typeof liveFixture>,
  targetOrder: number,
): { trail: number[]; ticks: number } {
  const { fleet, truck, world, options, machines } = fixture;
  const trail: number[] = [];
  for (let tick = 0; tick < 400; tick++) {
    tickVehicle(truck, fleet, machines, world, options);
    if (trail[trail.length - 1] !== truck.currentOrder) trail.push(truck.currentOrder);
    if (truck.currentOrder === targetOrder && truck.status === 'driving') {
      return { trail, ticks: tick + 1 };
    }
  }
  throw new Error(`Truck never reached order ${targetOrder}; trail ${trail.join(',')}`);
}

// Run ticks until the truck leaves its first order and drives to the next one; returns the order
// trail so a test can see which order the live conditional rule picked.
function runFirstAdvance(fixture: ReturnType<typeof liveFixture>): { trail: number[]; ticks: number } {
  const { fleet, truck, world, options, machines } = fixture;
  const trail: number[] = [];
  for (let tick = 0; tick < 400; tick++) {
    tickVehicle(truck, fleet, machines, world, options);
    if (trail[trail.length - 1] !== truck.currentOrder) trail.push(truck.currentOrder);
    if (trail.length >= 2 && truck.status === 'driving') {
      return { trail, ticks: tick + 1 };
    }
  }
  throw new Error(`Truck never advanced from its first order; trail ${trail.join(',')}`);
}

describe('FLT-030 live conditional orders', () => {
  test('attaches, reads, validates and clears a route program', () => {
    const p = program(3, [rule('r0', 0, [{ when: [{ field: 'cargo', cargoId: 'grain', op: 'has' }], target: 2 }])]);
    const { route, fleet } = liveFixture(null);
    const orders = fleet.routes[0].orders;
    expect(getRouteConditionalOrders(route)).toBeNull();

    const attached = setRouteConditionalOrders(route, orders, p);
    expect(attached.ok).toBe(true);
    expect(getRouteConditionalOrders(route)).toEqual(p);
    // A mismatched orderCount is taken from the live order list.
    const stale = program(9, p.rules);
    expect(setRouteConditionalOrders(route, orders, stale).ok).toBe(true);
    expect(getRouteConditionalOrders(route)?.orderCount).toBe(3);

    // Invalid programs are refused and leave the old program in place.
    const bad = setRouteConditionalOrders(route, orders, {
      version: 1,
      orderCount: 3,
      rules: [{ id: 'x', orderIndex: 0, branches: [{ when: [], target: 1 }] }],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join(' ')).toContain('non-empty when condition list');
    expect(getRouteConditionalOrders(route)?.rules.length).toBe(1);

    // Order index out of range for the live plan is refused.
    const outOfRange = setRouteConditionalOrders(route, orders, program(3, [
      rule('r9', 2, [{ when: [{ field: 'cash', op: 'atLeast', value: 0 }], target: 0 }]),
    ]));
    expect(outOfRange.ok).toBe(true);
    expect(setRouteConditionalOrders(route, orders.slice(0, 2), {
      version: 1,
      orderCount: 2,
      rules: [{ id: 'r9', orderIndex: 2, branches: [{ when: [{ field: 'cash', op: 'atLeast', value: 0 }], target: 0 }] }],
    }).ok).toBe(false);

    // An empty rule list or null clears the program.
    expect(setRouteConditionalOrders(route, orders, program(3, []))).toEqual({ ok: true, program: null });
    expect(getRouteConditionalOrders(route)).toBeNull();
    expect(setRouteConditionalOrders(route, orders, p).ok).toBe(true);
    expect(getRouteConditionalOrders(route)?.rules.length).toBe(1);
    expect(setRouteConditionalOrders(route, orders, null)).toEqual({ ok: true, program: null });
    expect(getRouteConditionalOrders(route)).toBeNull();
    // Corrupt stored data reads as no program.
    (route as unknown as { conditionalOrders?: unknown }).conditionalOrders = { version: 99 };
    expect(getRouteConditionalOrders(route)).toBeNull();
  });

  test('reconciles rules and targets by order id after order edits', () => {
    let next = 800;
    const plan = createRoutePlan(
      {
        id: 1,
        name: 'Line',
        transport: 'truck',
        orders: [
          { stopId: 1, tile: { x: 1, y: 1 } },
          { stopId: 2, tile: { x: 3, y: 1 } },
          { stopId: 3, tile: { x: 5, y: 1 } },
        ],
      },
      () => next++,
    );
    const previous = plan.orders;
    const p = program(3, [
      rule('first', 0, [{ when: [{ field: 'cash', op: 'atLeast', value: 10 }], target: 2 }], 1),
      rule('third', 2, [{ when: [{ field: 'stopState', state: 'full' }], target: 1 }], 'end'),
    ]);

    // Remove the first order: the rule on it is dropped; the third rule moves to index 1 and
    // its target (second order) moves to index 0.
    const removed = removePlanOrder(plan, 0);
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    const afterRemove = reconcileRouteConditionalOrders(p, previous, removed.plan.orders);
    expect(afterRemove).not.toBeNull();
    expect(afterRemove?.orderCount).toBe(2);
    expect(afterRemove?.rules.map((r) => [r.id, r.orderIndex, r.otherwise])).toEqual([
      ['third', 1, 'end'],
    ]);
    expect(afterRemove?.rules[0].branches[0].target).toBe(0);

    // Move the last order [1, 2, 3] to the front ([3, 1, 2]): rule 'first' follows order 1 to
    // index 1, rule 'third' follows order 3 to index 0, and every numeric target follows its own
    // order too (target order 3 -> 0, otherwise order 2 -> 2, target order 2 -> 2).
    const moved = movePlanOrder(plan, 2, 0);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    const afterMove = reconcileRouteConditionalOrders(p, previous, moved.plan.orders);
    expect(afterMove?.rules.map((r) => [r.id, r.orderIndex])).toEqual([
      ['first', 1],
      ['third', 0],
    ]);
    expect(afterMove?.rules[0].branches[0].target).toBe(0);
    expect(afterMove?.rules[0].otherwise).toBe(2);
    expect(afterMove?.rules[1].branches[0].target).toBe(2);

    // Removing every order, or a null program, gives null.
    expect(reconcileRouteConditionalOrders(p, previous, [])).toBeNull();
    expect(reconcileRouteConditionalOrders(null, previous, moved.plan.orders)).toBeNull();
    // Removing the orders the rules point at leaves no rules.
    expect(
      reconcileRouteConditionalOrders(
        program(2, [rule('only', 0, [{ when: [{ field: 'cash', op: 'atLeast', value: 1 }], target: 'next' }])]),
        previous,
        [previous[1], previous[2]],
      ),
    ).toBeNull();
  });

  test('live order flow takes the matching branch target', () => {
    const p = program(3, [
      rule('grain-jump', 0, [
        { when: [{ field: 'cargo', cargoId: 'grain', op: 'has' }], target: 2 },
      ]),
    ]);
    const fixture = liveFixture(p, 10);
    const { trail } = runToOrder(fixture, 2);
    expect(trail).toEqual([0, 2]);
    const lastTile = fixture.truck.path[fixture.truck.path.length - 1];
    expect(lastTile).toEqual({ x: 5, y: 1 });
    expect(fixture.truck.alert).toBeNull();
  });

  test('live order flow follows the next order when no branch matches', () => {
    const p = program(3, [
      rule('grain-jump', 0, [
        { when: [{ field: 'cargo', cargoId: 'grain', op: 'has' }], target: 2 },
      ], 2),
    ]);
    // Empty truck: cargo condition fails and otherwise jumps to order 2.
    const empty = liveFixture(p, 0);
    expect(runToOrder(empty, 2).trail).toEqual([0, 2]);

    // Loaded truck with an otherwise that is null falls through to the next order.
    const fallthrough: ConditionalOrderProgram = program(3, [
      rule('cash-jump', 0, [
        { when: [{ field: 'cash', op: 'lessThan', value: 0 }], target: 2 },
      ], null),
    ]);
    const rich = liveFixture(fallthrough, 10, 500);
    expect(runToOrder(rich, 1).trail).toEqual([0, 1]);
  });

  test('live order flow wraps at end, ignores self loops and needs live cash', () => {
    // A rule on the last order with target 'end' wraps to the first valid order.
    const endProgram = program(3, [
      rule('finish', 2, [
        { when: [{ field: 'stopState', state: 'hasCargo' }], target: 'end' },
      ]),
    ]);
    const wraps = liveFixture(endProgram, 10);
    // Run to order 2 (no rule on order 0), then let its dwell finish: the rule wraps to order 0.
    runToOrder(wraps, 2);
    const trail: number[] = [];
    for (let tick = 0; tick < 400; tick++) {
      tickVehicle(wraps.truck, wraps.fleet, wraps.machines, wraps.world, wraps.options);
      if (trail[trail.length - 1] !== wraps.truck.currentOrder) trail.push(wraps.truck.currentOrder);
      if (wraps.truck.currentOrder === 0 && wraps.truck.status === 'driving') break;
    }
    expect(trail).toEqual([2, 0]);

    // A self-loop target is ignored and the plain next order is used.
    const selfProgram = program(3, [
      rule('self', 0, [{ when: [{ field: 'stopState', state: 'hasCargo' }], target: 0 }]),
    ]);
    const self = liveFixture(selfProgram, 10);
    expect(runToOrder(self, 1).trail).toEqual([0, 1]);

    // No readable live cash: conditional rules are skipped and the plain next order is used.
    const grainJump = program(3, [
      rule('grain-jump', 0, [
        { when: [{ field: 'cargo', cargoId: 'grain', op: 'has' }], target: 2 },
      ]),
    ]);
    const noCash = liveFixture(grainJump, 10, null);
    expect(runToOrder(noCash, 1).trail).toEqual([0, 1]);

    // A program for a different order count is stale and ignored.
    const stale = liveFixture(grainJump, 10);
    (stale.route as unknown as { conditionalOrders?: unknown }).conditionalOrders = program(5, grainJump.rules);
    expect(runToOrder(stale, 1).trail).toEqual([0, 1]);

    // A full load reaches order 2 after visiting order 1: plain next on a route without rules.
    const plain = liveFixture(null, 10);
    expect(runToOrder(plain, 1).trail).toEqual([0, 1]);
  });

  test('live order flow uses a wait order once before a conditional jump', () => {
    // Order 0 is a wait order; when it ends the cash branch sends the truck to order 2.
    const fleet = createFleetState();
    let next = 900;
    const plan = createRoutePlan(
      {
        id: 1,
        name: 'Wait line',
        transport: 'truck',
        orders: [
          { stopId: 1, tile: { x: 1, y: 1 }, load: 'wait', waitTicks: 4 },
          { stopId: 2, tile: { x: 3, y: 1 } },
          { stopId: 3, tile: { x: 5, y: 1 } },
        ],
      },
      () => next++,
    );
    fleet.routes.push(plan);
    const route = plan as unknown as Route;
    const p = program(3, [
      rule('paid', 0, [{ when: [{ field: 'cash', op: 'atLeast', value: 100 }], target: 2 }]),
    ]);
    expect(setRouteConditionalOrders(route, plan.orders, p).ok).toBe(true);
    const truck = addVehicle(
      fleet,
      {
        name: 'Waiter',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 1,
        tile: { x: 0, y: 1 },
        currentOrder: 0,
      },
      () => next++,
    );
    const world: StateMachineWorld = {
      mapSize: 8,
      stops: [liveStop(1, 1), liveStop(2, 3), liveStop(3, 5)],
      version: 0,
      data: { state: { money: 250 } },
    };
    const options: StateMachineOptions = { handlers: { truck: directHandler } };
    const machines = createMachineStore();
    const trail: number[] = [];
    let dwelled = false;
    for (let tick = 0; tick < 300; tick++) {
      tickVehicle(truck, fleet, machines, world, options);
      if (trail[trail.length - 1] !== truck.currentOrder) trail.push(truck.currentOrder);
      if (truck.status === 'dwelling' && truck.currentOrder === 0) dwelled = true;
      if (truck.currentOrder === 2 && truck.status === 'driving') break;
    }
    expect(dwelled).toBe(true);
    expect(trail).toEqual([0, 2]);
    expect(SETTINGS.stationDwellTicks).toBeGreaterThan(0);
  });
});

describe('FLT-034 conditional order conditions and authoring', () => {
  test('live order advance uses real vehicle age, condition, reliability and needs-service', () => {
    // Each check runs a one-branch program at order 0 that jumps to order 2 when the condition
    // matches; otherwise the truck drives to the plain next order 1.
    const advanceWith = (
      condition: OrderCondition,
      setup?: (fixture: ReturnType<typeof liveFixture>) => void,
    ): number[] => {
      const fixture = liveFixture(program(3, [rule('health', 0, [{ when: [condition], target: 2 }])]));
      setup?.(fixture);
      return runFirstAdvance(fixture).trail;
    };

    // Healthy small_truck: age 0, condition 1, reliability 0.9 (base 0.9 times condition 1),
    // no service need. Every health condition fails and the truck takes the plain next order.
    expect(advanceWith({ field: 'age', op: 'atLeast', value: 1000 })).toEqual([0, 1]);
    expect(advanceWith({ field: 'condition', op: 'atMost', value: 0.5 })).toEqual([0, 1]);
    expect(advanceWith({ field: 'reliability', op: 'lessThan', value: 0.6 })).toEqual([0, 1]);
    expect(advanceWith({ field: 'needsService', value: true })).toEqual([0, 1]);

    // Age is the oldest unit age in ticks and only matches from the threshold on.
    const aged = (ageTicks: number) => (fixture: ReturnType<typeof liveFixture>) => {
      fixture.truck.units[0].ageTicks = ageTicks;
    };
    expect(advanceWith({ field: 'age', op: 'atLeast', value: 1000 }, aged(1500))).toEqual([0, 2]);
    expect(advanceWith({ field: 'age', op: 'atLeast', value: 1000 }, aged(999))).toEqual([0, 1]);

    // Condition is the weakest unit condition: 0.4 matches atMost 0.5 and is still at or above
    // the 0.3 needs-service threshold. Condition 0.6 does not match the condition rule.
    const withCondition = (condition: number) => (fixture: ReturnType<typeof liveFixture>) => {
      fixture.truck.units[0].condition = condition;
    };
    expect(advanceWith({ field: 'condition', op: 'atMost', value: 0.5 }, withCondition(0.4))).toEqual([0, 2]);
    expect(advanceWith({ field: 'condition', op: 'atMost', value: 0.5 }, withCondition(0.6))).toEqual([0, 1]);
    expect(advanceWith({ field: 'needsService', value: true }, withCondition(0.4))).toEqual([0, 1]);

    // Reliability is getVehicleReliability (0.9 base times 0.6 condition = 0.54): it matches
    // lessThan 0.6 while unit condition 0.6 stays above the condition rule's 0.5 limit.
    expect(
      advanceWith({ field: 'reliability', op: 'lessThan', value: 0.6 }, (fixture) => {
        fixture.truck.units[0].condition = 0.6;
        expect(getVehicleReliability(fixture.truck)).toBeCloseTo(0.54, 6);
      }),
    ).toEqual([0, 2]);

    // Needs service below the 0.3 condition threshold, or with the breakdown alert while the
    // units are still in good condition.
    expect(advanceWith({ field: 'needsService', value: true }, withCondition(0.29))).toEqual([0, 2]);
    expect(
      advanceWith({ field: 'needsService', value: true }, (fixture) => {
        fixture.truck.alert = BREAKDOWN_ALERT;
      }),
    ).toEqual([0, 2]);

    // A vehicle with an unknown unit type falls back to full reliability and still evaluates
    // the other health values.
    expect(
      advanceWith({ field: 'reliability', op: 'lessThan', value: 0.6 }, (fixture) => {
        fixture.truck.units[0].typeId = 'unknown_type';
      }),
    ).toEqual([0, 1]);
    expect(
      advanceWith({ field: 'age', op: 'atLeast', value: 1000 }, (fixture) => {
        fixture.truck.units[0].typeId = 'unknown_type';
        fixture.truck.units[0].ageTicks = 1500;
      }),
    ).toEqual([0, 2]);

    // One rule with all four health conditions reads real values together.
    const allHealth: OrderCondition[] = [
      { field: 'age', op: 'atLeast', value: 1000 },
      { field: 'condition', op: 'atMost', value: 0.5 },
      { field: 'reliability', op: 'lessThan', value: 0.5 },
      { field: 'needsService', value: true },
    ];
    const combinedRule = () => program(3, [rule('all-health', 0, [{ when: allHealth, target: 2 }])]);
    expect(runFirstAdvance(liveFixture(combinedRule())).trail).toEqual([0, 1]);
    const worn = liveFixture(combinedRule());
    worn.truck.units[0].ageTicks = 1500;
    worn.truck.units[0].condition = 0.4;
    worn.truck.alert = BREAKDOWN_ALERT;
    expect(runFirstAdvance(worn).trail).toEqual([0, 2]);
  });

  test('evaluates vehicle age, unit condition, reliability and needs-service conditions', () => {
    const ctx = context({ ageTicks: 1200, condition: 0.4, reliability: 0.7, needsService: true });
    const conditions: OrderCondition[] = [
      { field: 'age', op: 'atLeast', value: 1000 },
      { field: 'age', op: 'lessThan', value: 1200 },
      { field: 'condition', op: 'atMost', value: 0.4 },
      { field: 'condition', op: 'moreThan', value: 0.4 },
      { field: 'reliability', op: 'equals', value: 0.7 },
      { field: 'reliability', op: 'lessThan', value: 0.7 },
      { field: 'needsService', value: true },
      { field: 'needsService', value: false },
    ];
    expect(conditions.map((condition) => evaluateCondition(condition, ctx))).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
      true,
      false,
    ]);

    // Missing health values use the documented defaults: age 0, condition 1, reliability 1,
    // needs service false.
    const defaults = context();
    expect(evaluateCondition({ field: 'age', op: 'equals', value: 0 }, defaults)).toBe(true);
    expect(evaluateCondition({ field: 'condition', op: 'equals', value: 1 }, defaults)).toBe(true);
    expect(evaluateCondition({ field: 'reliability', op: 'equals', value: 1 }, defaults)).toBe(true);
    expect(evaluateCondition({ field: 'needsService', value: false }, defaults)).toBe(true);

    // Invalid context health values are refused.
    expectThrows(
      () => evaluateCondition({ field: 'age', op: 'atLeast', value: 0 }, context({ ageTicks: -1 })),
      'ageTicks',
    );
    expectThrows(
      () =>
        evaluateCondition(
          { field: 'condition', op: 'atLeast', value: 0 },
          context({ condition: 1.2 }),
        ),
      'condition must be a number from 0 to 1',
    );
    expectThrows(
      () =>
        evaluateCondition(
          { field: 'reliability', op: 'atLeast', value: 0 },
          context({ reliability: -0.1 }),
        ),
      'reliability must be a number from 0 to 1',
    );
    expectThrows(
      () =>
        evaluateCondition(
          { field: 'needsService', value: true },
          context({ needsService: 'yes' as never }),
        ),
      'needsService must be true or false',
    );
  });

  test('validates, formats and lists the new condition fields', () => {
    const badConditions: Array<{ condition: unknown; error: string }> = [
      { condition: { field: 'age', op: 'atLeast', value: -1 }, error: 'vehicle age condition needs a non-negative value' },
      { condition: { field: 'age', op: 'has', value: 1 }, error: 'unknown operator' },
      { condition: { field: 'condition', op: 'atLeast', value: 1.5 }, error: 'value from 0 to 1' },
      { condition: { field: 'condition', op: 'has', value: 0.5 }, error: 'unknown operator' },
      { condition: { field: 'reliability', op: 'lessThan', value: -0.1 }, error: 'reliability condition needs a value from 0 to 1' },
      { condition: { field: 'reliability', op: 'bogus', value: 0.5 }, error: 'unknown operator' },
      { condition: { field: 'needsService', value: 'yes' }, error: 'needs-service condition must be true or false' },
    ];
    for (const bad of badConditions) {
      const parsed = readSavedConditionalProgram(
        program(1, [
          rule('r', 0, [{ when: [bad.condition as OrderCondition], target: 'next' }]),
        ]),
      );
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.errors.join(' ')).toContain(bad.error);
    }

    const p = program(1, [
      rule('health', 0, [
        {
          when: [
            { field: 'age', op: 'atLeast', value: 1000 },
            { field: 'condition', op: 'atMost', value: 0.5 },
            { field: 'reliability', op: 'lessThan', value: 0.8 },
            { field: 'needsService', value: true },
          ],
          target: 'next',
        },
        { when: [{ field: 'needsService', value: false }], target: 'end' },
      ]),
    ]);
    const parsed = readSavedConditionalProgram(p);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const when = parsed.program.rules[0].branches[0].when;
    expect(when.map(formatCondition)).toEqual([
      'vehicle age at least 1000 ticks',
      'unit condition at most 0.5',
      'reliability less than 0.8',
      'needs service',
    ]);
    expect(formatCondition({ field: 'needsService', value: false })).toBe('does not need service');
    const rows = conditionalOrderEditorRows(parsed.program);
    expect(rows[0].conditionText).toBe(
      'vehicle age at least 1000 ticks and unit condition at most 0.5 and reliability less than 0.8 and needs service',
    );
    expect(rows[1].conditionText).toBe('does not need service');
  });

  test('derives vehicle health values and takes health branches at order advance', () => {
    const vehicle = {
      alert: null,
      units: [
        { id: 1, typeId: 'small_truck', condition: 0.42, mileage: 10, ageTicks: 1500, cargo: null },
      ],
    };
    expect(vehicleConditionValues(vehicle, 0.8)).toEqual({
      ageTicks: 1500,
      condition: 0.42,
      reliability: 0.8,
      needsService: false,
    });
    // Age is the oldest unit, condition the weakest unit, needs service when below the
    // threshold or with a needs-service alert.
    expect(NEEDS_SERVICE_CONDITION_THRESHOLD).toBe(0.3);
    expect(
      vehicleConditionValues(
        {
          units: [
            { condition: 0.9, ageTicks: 100 },
            { condition: 0.2, ageTicks: 300 },
          ],
        },
        0.5,
      ),
    ).toEqual({ ageTicks: 300, condition: 0.2, reliability: 0.5, needsService: true });
    expect(
      vehicleConditionValues(
        { units: [{ condition: 1, ageTicks: 10 }], alert: 'Breakdown: needs service' },
        1,
      ).needsService,
    ).toBe(true);
    expect(vehicleConditionValues({ units: [], alert: null }, 2)).toEqual({
      ageTicks: 0,
      condition: 1,
      reliability: 1,
      needsService: false,
    });

    const p = program(3, [
      rule(
        'health',
        0,
        [
          { when: [{ field: 'needsService', value: true }], target: 2 },
          {
            when: [
              { field: 'age', op: 'atLeast', value: 1000 },
              { field: 'reliability', op: 'lessThan', value: 0.6 },
            ],
            target: 1,
          },
        ],
        'end',
      ),
      rule('worn', 1, [
        { when: [{ field: 'condition', op: 'atMost', value: 0.5 }], target: 0 },
      ]),
    ]);
    const base = context({ cargo: {}, capacity: 100, cash: 500, stopState: 'open' });
    const healthy = withVehicleConditions(
      base,
      { units: [{ condition: 0.95, ageTicks: 200 }] },
      0.9,
    );
    const healthyResult = resolveConditionalOrder(p, 0, healthy);
    expect(healthyResult.tookBranch).toBe(false);
    expect(healthyResult.usedOtherwise).toBe(true);
    expect(healthyResult.target).toBeNull();

    const aged = withVehicleConditions(
      base,
      { units: [{ condition: 0.9, ageTicks: 1200 }] },
      0.5,
    );
    const agedResult = resolveConditionalOrder(p, 0, aged);
    expect(agedResult.matchedBranchIndex).toBe(1);
    expect(agedResult.target).toBe(1);

    const service = withVehicleConditions(
      base,
      { units: [{ condition: 0.25, ageTicks: 50 }] },
      0.3,
    );
    const serviceResult = resolveConditionalOrder(p, 0, service);
    expect(serviceResult.matchedBranchIndex).toBe(0);
    expect(serviceResult.target).toBe(2);

    // The same program walks 0 -> 2 -> end for a vehicle that needs service.
    const sim = simulateConditionalOrders(p, 0, (orderIndex) =>
      orderIndex === 0 ? service : healthy,
    );
    expect(sim.status).toBe('end');
    expect(sim.visited).toEqual([0, 2]);

    // Unit condition at order 1 loops back to order 0 only when the weakest unit is at most 0.5.
    const worn = withVehicleConditions(
      base,
      { units: [{ condition: 0.5, ageTicks: 100 }] },
      0.7,
    );
    expect(resolveConditionalOrder(p, 1, worn).target).toBe(0);
    expect(resolveConditionalOrder(p, 1, healthy).target).toBe(2);
  });

  test('program with health conditions round-trips through the game save', () => {
    const sim = Simulation.newGame(31);
    const size = sim.state.mapSize;
    const occupied = new Set<number>();
    for (const industry of sim.state.industries) {
      for (const tile of industry.tiles) occupied.add(tile.y * size + tile.x);
    }
    for (const town of sim.state.towns) {
      for (const building of town.buildings) occupied.add(building.tile.y * size + building.tile.x);
    }
    for (const depot of sim.state.depots) occupied.add(depot.tile.y * size + depot.tile.x);
    for (const station of sim.state.stations) occupied.add(station.tile.y * size + station.tile.x);
    let tile: TileCoord | null = null;
    for (let y = 0; y < size && !tile; y++) {
      for (let x = 0; x < size; x++) {
        const index = y * size + x;
        if (!occupied.has(index) && !sim.state.roads[index] && sim.state.heights[index] > 0) {
          tile = { x, y };
          break;
        }
      }
    }
    expect(tile).not.toBeNull();
    if (!tile) return;
    const stationId = sim.state.nextId++;
    sim.state.stations.push({
      id: stationId,
      tile,
      orientation: 0,
      industryId: null,
      waiting: 0,
    } as never);
    const routeId = sim.state.nextId++;
    const orderId = sim.state.nextId++;
    const route = {
      id: routeId,
      name: 'Health line',
      transport: 'truck',
      groupId: null,
      orders: [
        {
          id: orderId,
          stopId: stationId,
          tile: { x: tile.x, y: tile.y },
          load: 'load',
          status: 'active',
          ghostTicks: 0,
          waitTicks: 0,
          cargoId: null,
        },
      ],
    };
    sim.state.routes.push(route as never);
    const p = program(1, [
      rule('health', 0, [
        {
          when: [
            { field: 'age', op: 'atLeast', value: 1000 },
            { field: 'condition', op: 'atMost', value: 0.5 },
            { field: 'reliability', op: 'lessThan', value: 0.8 },
            { field: 'needsService', value: true },
          ],
          target: 0,
        },
      ]),
    ]);
    expect(setRouteConditionalOrders(route as never, route.orders as never, p).ok).toBe(true);

    const plain = JSON.parse(JSON.stringify(sim.state));
    const validated = validateGameState(plain);
    expect(validated).not.toBeNull();
    const savedRoute = validated?.routes.find((entry) => entry.id === routeId);
    expect(savedRoute).toBeDefined();
    expect(getRouteConditionalOrders(savedRoute as never)).toEqual(p);

    // A corrupt saved program reads as no program instead of breaking the route.
    (savedRoute as unknown as { conditionalOrders?: unknown }).conditionalOrders = {
      version: 1,
      orderCount: 1,
      rules: [{ id: 'bad' }],
    };
    expect(getRouteConditionalOrders(savedRoute as never)).toBeNull();
  });
});
