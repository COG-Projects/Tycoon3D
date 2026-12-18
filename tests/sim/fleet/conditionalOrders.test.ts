import { describe, expect, test } from 'bun:test';
import {
  CONDITIONAL_PROGRAM_VERSION,
  DEFAULT_MAX_HOP_GUARD,
  MAX_HOP_GUARD_LIMIT,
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
