import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { getCargoType } from '../../../src/data/cargoTypes';
import { SETTINGS } from '../../../src/data/settings';
import {
  BASE_ORDER_RULES,
  DEFAULT_ORDER_RULE,
  DEFAULT_WAIT_TICKS,
  ORDER_RULE_INFO,
  getOrderRuleInfo,
  getOrderRuleOptions,
  isBaseOrderRule,
  isKnownOrderRule,
  orderRuleDescription,
  orderRuleErrors,
  orderRuleLabel,
  orderRuleSummary,
  executeOrderService,
  planStopService,
  readSavedOrderRule,
  serializeOrderRule,
  setOrderRule,
  updateOrderRule,
  type OrderHold,
  type OrderRuleParseResult,
  type OrderServiceExecution,
  type OrderServicePlan,
  type OrderVehicleState,
  type SavedOrderRule,
  type StopGoods,
} from '../../../src/sim/fleet/orders';
import {
  addPlanOrder,
  copyRouteOrder,
  createRoutePlan,
  getRoutePlan,
  updatePlanOrder,
  validateRouteOrder,
  validateRoutePlan,
} from '../../../src/sim/routes/plans';
import type { OrderLoadRule, Route, RouteOrder } from '../../../src/sim/routes/types';

const DWELL = SETTINGS.stationDwellTicks;

function hold(
  cargoId: string | null,
  amount: number,
  free: number,
  accepts: readonly string[] | null = null,
): OrderHold {
  return { cargoId, amount, free, accepts };
}

function truck(
  capacity = 10,
  cargoId: string | null = null,
  amount = 0,
  accepts: readonly string[] | null = null,
): OrderVehicleState {
  return { holds: [hold(cargoId, amount, Math.max(0, capacity - amount), accepts)] };
}

function makePlan(order: unknown, vehicle: unknown, stop: unknown, options?: unknown): OrderServicePlan {
  const result = planStopService(order, vehicle, stop, options);
  if (!result.ok) throw new Error(`Expected a stop plan: ${result.errors.join(' ')}`);
  return result.plan;
}

function expectPlanErrors(result: { ok: boolean }, fragment: string): void {
  expect(result.ok).toBe(false);
  if ('errors' in result) {
    const errors = (result as { errors: string[] }).errors;
    expect(errors.join(' ')).toContain(fragment);
  }
}

function expectRuleOk(result: OrderRuleParseResult): SavedOrderRule {
  if (!result.ok) throw new Error(`Expected a valid rule: ${result.errors.join(' ')}`);
  return result.rule;
}

function makeExecution(order: unknown, vehicle: unknown, stop: unknown, options?: unknown): OrderServiceExecution {
  const result = executeOrderService(order, vehicle, stop, options);
  if (!result.ok) throw new Error(`Expected a stop execution: ${result.errors.join(' ')}`);
  return result.execution;
}

const GRAIN_FILTERED_TRANSFER: SavedOrderRule = { load: 'transfer', waitTicks: 0, cargoId: 'grain' };
const LOAD_RULE = { load: 'load', waitTicks: 0, cargoId: null } as const;
const FULL_RULE = { load: 'full', waitTicks: 0, cargoId: null } as const;
const NO_LOAD_RULE = { load: 'noLoad', waitTicks: 0, cargoId: null } as const;
const SKIP_RULE = { load: 'skip', waitTicks: 0, cargoId: null } as const;
const WAIT_RULE = { load: 'wait', waitTicks: 40, cargoId: null } as const;
const TRANSFER_RULE = { load: 'transfer', waitTicks: 0, cargoId: null } as const;
const NO_UNLOAD_RULE = { load: 'noUnload', waitTicks: 0, cargoId: null } as const;
const SKIP_ALWAYS_RULE = { load: 'skipAlways', waitTicks: 0, cargoId: null } as const;

const GRAIN_NAME = getCargoType('grain').name;
const MILK_NAME = getCargoType('milk').name;

// --- Rule metadata and editor text ---

describe('order rule metadata and editor text', () => {
  test('base rules, labels and descriptions match the order editor', () => {
    expect(BASE_ORDER_RULES).toEqual(['load', 'full', 'noLoad', 'skip', 'wait', 'noUnload', 'skipAlways']);
    expect(DEFAULT_ORDER_RULE).toBe('load');
    expect(DEFAULT_WAIT_TICKS).toBe(40);
    for (const rule of BASE_ORDER_RULES) {
      expect(isBaseOrderRule(rule)).toBe(true);
      expect(isKnownOrderRule(rule)).toBe(true);
    }
    expect(isBaseOrderRule('transfer')).toBe(false);
    expect(isKnownOrderRule('transfer')).toBe(true);
    expect(isBaseOrderRule('teleport')).toBe(false);
    expect(isKnownOrderRule('teleport')).toBe(false);
    expect(isBaseOrderRule(null)).toBe(false);

    expect(orderRuleLabel('load')).toBe('Load if available');
    expect(orderRuleLabel('full')).toBe('Full load');
    expect(orderRuleLabel('noLoad')).toBe('No load');
    expect(orderRuleLabel('skip')).toBe('Skip');
    expect(orderRuleLabel('wait')).toBe('Wait');
    expect(orderRuleLabel('transfer')).toBe('Transfer');
    expect(orderRuleLabel('noUnload')).toBe('No unload');
    expect(orderRuleLabel('skipAlways')).toBe('Skip always');
    for (const rule of [
      'load',
      'full',
      'noLoad',
      'skip',
      'wait',
      'transfer',
      'noUnload',
      'skipAlways',
    ] as OrderLoadRule[]) {
      const info = getOrderRuleInfo(rule);
      expect(info.rule).toBe(rule);
      expect(info.label).toBe(orderRuleLabel(rule));
      expect(info.description.length).toBeGreaterThan(10);
      expect(orderRuleDescription(rule)).toBe(info.description);
    }
    expect(() => getOrderRuleInfo('teleport')).toThrow('Unknown order rule: teleport.');
    expect(() => orderRuleLabel('teleport')).toThrow('Unknown order rule: teleport.');
    expect(() => orderRuleDescription('')).toThrow('Unknown order rule: .');

    // Rule behavior flags.
    expect(ORDER_RULE_INFO.load).toMatchObject({
      usesWaitTicks: false,
      allowsCargoFilter: true,
      loadsCargo: true,
      unloadsCargo: true,
      waitsForFullLoad: false,
    });
    expect(ORDER_RULE_INFO.full).toMatchObject({
      usesWaitTicks: false,
      allowsCargoFilter: false,
      loadsCargo: true,
      unloadsCargo: true,
      waitsForFullLoad: true,
    });
    expect(ORDER_RULE_INFO.noLoad).toMatchObject({ loadsCargo: false, unloadsCargo: true, usesWaitTicks: false });
    expect(ORDER_RULE_INFO.skip).toMatchObject({ loadsCargo: true, unloadsCargo: true, allowsCargoFilter: false });
    expect(ORDER_RULE_INFO.wait).toMatchObject({ usesWaitTicks: true, allowsCargoFilter: false, loadsCargo: true });
    expect(ORDER_RULE_INFO.transfer).toMatchObject({
      allowsCargoFilter: true,
      loadsCargo: false,
      unloadsCargo: true,
      waitsForFullLoad: false,
    });
    expect(ORDER_RULE_INFO.noUnload).toMatchObject({
      usesWaitTicks: false,
      allowsCargoFilter: false,
      loadsCargo: false,
      unloadsCargo: false,
      waitsForFullLoad: false,
    });
    expect(ORDER_RULE_INFO.skipAlways).toMatchObject({
      usesWaitTicks: false,
      allowsCargoFilter: false,
      loadsCargo: false,
      unloadsCargo: false,
      waitsForFullLoad: false,
    });
  });

  test('rule options and one-line summaries drive the order editor display', () => {
    const baseOptions = getOrderRuleOptions();
    expect(baseOptions.map((option) => option.rule)).toEqual([
      'load',
      'full',
      'noLoad',
      'skip',
      'wait',
      'noUnload',
      'skipAlways',
    ]);
    expect(baseOptions.map((option) => option.label)).toEqual([
      'Load if available',
      'Full load',
      'No load',
      'Skip',
      'Wait',
      'No unload',
      'Skip always',
    ]);
    const waitOption = baseOptions.find((option) => option.rule === 'wait')!;
    expect(waitOption.usesWaitTicks).toBe(true);
    expect(waitOption.allowsCargoFilter).toBe(false);
    const loadOption = baseOptions.find((option) => option.rule === 'load')!;
    expect(loadOption.usesWaitTicks).toBe(false);
    expect(loadOption.allowsCargoFilter).toBe(true);
    for (const option of baseOptions) expect(option.description.length).toBeGreaterThan(10);

    // Returned lists and option objects are fresh copies.
    baseOptions.pop();
    expect(getOrderRuleOptions()).toHaveLength(7);

    // The hub transfer picker keeps the legacy rule list; saved noUnload and skipAlways orders
    // are still listed by the view builder.
    const allOptions = getOrderRuleOptions(true);
    expect(allOptions.map((option) => option.rule)).toEqual(['load', 'full', 'noLoad', 'skip', 'wait', 'transfer']);

    expect(orderRuleSummary(LOAD_RULE)).toBe('Load if available');
    expect(orderRuleSummary({ load: 'load', waitTicks: 0, cargoId: 'grain' })).toBe('Load if available (grain)');
    expect(orderRuleSummary(FULL_RULE)).toBe('Full load');
    expect(orderRuleSummary(NO_LOAD_RULE)).toBe('No load');
    expect(orderRuleSummary(SKIP_RULE)).toBe('Skip');
    expect(orderRuleSummary(WAIT_RULE)).toBe('Wait 40 ticks');
    expect(orderRuleSummary({ load: 'wait', waitTicks: 12 })).toBe('Wait 12 ticks');
    expect(orderRuleSummary({ load: 'transfer', cargoId: 'milk' })).toBe('Transfer (milk)');
    expect(orderRuleSummary(NO_UNLOAD_RULE)).toBe('No unload');
    expect(orderRuleSummary(SKIP_ALWAYS_RULE)).toBe('Skip always');
    expect(() => orderRuleSummary({ load: 'wait', waitTicks: 0 })).toThrow('Invalid order rule:');
    expect(() => orderRuleSummary({ load: 'teleport' })).toThrow('Unknown order rule: teleport.');
  });
});

// --- Saved rule fields ---

describe('saved order rule fields', () => {
  test('reads saved rules with defaults and ignores the other order fields', () => {
    expect(readSavedOrderRule({})).toEqual({ ok: true, rule: { load: 'load', waitTicks: 0, cargoId: null } });
    expect(readSavedOrderRule({ load: 'load' })).toEqual({
      ok: true,
      rule: { load: 'load', waitTicks: 0, cargoId: null },
    });
    const parsed = readSavedOrderRule({
      id: 7,
      stopId: 3,
      tile: { x: 4, y: 5 },
      load: 'wait',
      waitTicks: 25,
      cargoId: '  grain  ',
      status: 'ghost',
      ghostTicks: 30,
    });
    // cargoId on wait is invalid: the order fields do not change the rule.
    expect(parsed.ok).toBe(false);

    const validWait = readSavedOrderRule({
      id: 7,
      stopId: 3,
      tile: { x: 4, y: 5 },
      load: 'wait',
      waitTicks: 25,
      cargoId: null,
      status: 'active',
      ghostTicks: 0,
    });
    expect(validWait).toEqual({ ok: true, rule: { load: 'wait', waitTicks: 25, cargoId: null } });

    const filtered = readSavedOrderRule({ id: 8, stopId: 2, tile: { x: 1, y: 1 }, load: 'load', waitTicks: 0, cargoId: '  grain  ' });
    expect(filtered).toEqual({ ok: true, rule: { load: 'load', waitTicks: 0, cargoId: 'grain' } });

    const validRules: Array<[SavedOrderRule, unknown]> = [
      [LOAD_RULE, { load: 'load', waitTicks: 0, cargoId: null }],
      [{ load: 'load', waitTicks: 0, cargoId: 'grain' }, { load: 'load', waitTicks: 0, cargoId: 'grain' }],
      [FULL_RULE, { load: 'full', waitTicks: 0, cargoId: null }],
      [NO_LOAD_RULE, { load: 'noLoad', waitTicks: 0, cargoId: null }],
      [SKIP_RULE, { load: 'skip', waitTicks: 0, cargoId: null }],
      [WAIT_RULE, { load: 'wait', waitTicks: 40, cargoId: null }],
      [{ load: 'wait', waitTicks: 1, cargoId: null }, { load: 'wait', waitTicks: 1, cargoId: null }],
      [{ load: 'transfer', waitTicks: 0, cargoId: 'milk' }, { load: 'transfer', waitTicks: 0, cargoId: 'milk' }],
      [TRANSFER_RULE, { load: 'transfer', waitTicks: 0, cargoId: null }],
      [NO_UNLOAD_RULE, { load: 'noUnload', waitTicks: 0, cargoId: null }],
      [SKIP_ALWAYS_RULE, { load: 'skipAlways', waitTicks: 0, cargoId: null }],
    ];
    for (const [expected, input] of validRules) {
      expect(orderRuleErrors(input)).toEqual([]);
      expect(expectRuleOk(readSavedOrderRule(input))).toEqual(expected);
    }

    // readSavedOrderRule returns a fresh object.
    const source = { load: 'load', waitTicks: 0, cargoId: 'grain' };
    const copy = expectRuleOk(readSavedOrderRule(source));
    source.cargoId = 'milk';
    expect(copy.cargoId).toBe('grain');
  });

  test('serializeOrderRule is a JSON-safe copy and rejects invalid rules', () => {
    const input = { load: 'load', waitTicks: 0, cargoId: 'grain', stopId: 4, tile: { x: 8, y: 2 } };
    const saved = serializeOrderRule(input);
    expect(saved).toEqual({ load: 'load', waitTicks: 0, cargoId: 'grain' });
    expect(Object.keys(saved).sort()).toEqual(['cargoId', 'load', 'waitTicks']);
    expect(saved).not.toBe(input);
    input.cargoId = 'milk';
    expect(saved.cargoId).toBe('grain');

    const roundTrip = readSavedOrderRule(JSON.parse(JSON.stringify(saved)));
    expect(roundTrip).toEqual({ ok: true, rule: saved });

    expect(() => serializeOrderRule({ load: 'wait', waitTicks: 0 })).toThrow(
      'Invalid order rule: Wait orders need waitTicks of at least 1.',
    );
    expect(() => serializeOrderRule(null)).toThrow('Invalid order rule: Order rule must be an object.');
    expect(() => serializeOrderRule({ load: 'teleport' })).toThrow('Invalid order rule: Unknown order rule: teleport.');
  });

  test('validation reports every broken rule field', () => {
    expect(orderRuleErrors(null)).toEqual(['Order rule must be an object.']);
    expect(orderRuleErrors('load')).toEqual(['Order rule must be an object.']);
    expect(orderRuleErrors([])).toEqual(['Order rule must be an object.']);

    expect(orderRuleErrors({ load: 'teleport' })).toContain('Unknown order rule: teleport.');
    expect(orderRuleErrors({ load: 5 })).toContain('Unknown order rule: 5.');
    expect(orderRuleErrors({ load: 'wait' })).toContain('Wait orders need waitTicks of at least 1.');
    expect(orderRuleErrors({ load: 'wait', waitTicks: 0 })).toContain('Wait orders need waitTicks of at least 1.');
    expect(orderRuleErrors({ load: 'wait', waitTicks: -3 })).toContain(
      'Order waitTicks must be a non-negative integer.',
    );
    expect(orderRuleErrors({ load: 'wait', waitTicks: 2.5 })).toContain(
      'Order waitTicks must be a non-negative integer.',
    );
    expect(orderRuleErrors({ load: 'wait', waitTicks: '5' })).toContain(
      'Order waitTicks must be a non-negative integer.',
    );
    expect(orderRuleErrors({ load: 'load', waitTicks: 4 })).toContain(
      'Order waitTicks must be 0 unless the rule is wait.',
    );
    expect(orderRuleErrors({ load: 'full', waitTicks: 1 })).toContain(
      'Order waitTicks must be 0 unless the rule is wait.',
    );
    expect(orderRuleErrors({ load: 'load', cargoId: '' })).toContain(
      'Order cargoId must be a non-empty string or null.',
    );
    expect(orderRuleErrors({ load: 'load', cargoId: '   ' })).toContain(
      'Order cargoId must be a non-empty string or null.',
    );
    expect(orderRuleErrors({ load: 'load', cargoId: 9 })).toContain(
      'Order cargoId must be a non-empty string or null.',
    );
    for (const rule of ['full', 'noLoad', 'skip', 'wait', 'noUnload', 'skipAlways'] as const) {
      const order =
        rule === 'wait'
          ? { load: rule, waitTicks: 5, cargoId: 'grain' }
          : { load: rule, waitTicks: 0, cargoId: 'grain' };
      expect(orderRuleErrors(order)).toContain('Order cargoId is only allowed on load or transfer rules.');
    }
    // Several problems are reported together.
    const many = orderRuleErrors({ load: 'wait', waitTicks: 0, cargoId: 'grain' });
    expect(many).toContain('Wait orders need waitTicks of at least 1.');
    expect(many).toContain('Order cargoId is only allowed on load or transfer rules.');

    const bad = readSavedOrderRule({ load: 'full', waitTicks: 2, cargoId: 'grain' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors).toContain('Order waitTicks must be 0 unless the rule is wait.');
      expect(bad.errors).toContain('Order cargoId is only allowed on load or transfer rules.');
    }
  });
});

// --- Editor updates ---

describe('order editor rule updates', () => {
  test('switching rules sets sensible wait ticks and cargo filter defaults', () => {
    const filteredLoad: SavedOrderRule = { load: 'load', waitTicks: 0, cargoId: 'grain' };

    // load (filtered) -> wait: default wait ticks, cargo filter cleared.
    const toWait = expectRuleOk(setOrderRule(filteredLoad, 'wait'));
    expect(toWait).toEqual({ load: 'wait', waitTicks: 40, cargoId: null });
    expect(filteredLoad).toEqual({ load: 'load', waitTicks: 0, cargoId: 'grain' });

    // wait -> full: wait ticks cleared.
    expect(expectRuleOk(setOrderRule(toWait, 'full'))).toEqual({ load: 'full', waitTicks: 0, cargoId: null });

    // full -> wait: default wait ticks again.
    expect(expectRuleOk(setOrderRule(FULL_RULE, 'wait'))).toEqual({ load: 'wait', waitTicks: 40, cargoId: null });

    // wait -> wait keeps the chosen wait ticks.
    expect(expectRuleOk(setOrderRule({ load: 'wait', waitTicks: 12, cargoId: null }, 'wait'))).toEqual({
      load: 'wait',
      waitTicks: 12,
      cargoId: null,
    });

    // load <-> transfer keep the cargo filter; filters are cleared when moving to a rule that
    // does not allow them.
    expect(expectRuleOk(setOrderRule(filteredLoad, 'transfer'))).toEqual({
      load: 'transfer',
      waitTicks: 0,
      cargoId: 'grain',
    });
    expect(expectRuleOk(setOrderRule({ load: 'transfer', waitTicks: 0, cargoId: 'milk' }, 'load'))).toEqual({
      load: 'load',
      waitTicks: 0,
      cargoId: 'milk',
    });
    expect(expectRuleOk(setOrderRule(filteredLoad, 'full'))).toEqual({ load: 'full', waitTicks: 0, cargoId: null });
    expect(expectRuleOk(setOrderRule(filteredLoad, 'noLoad'))).toEqual({ load: 'noLoad', waitTicks: 0, cargoId: null });
    expect(expectRuleOk(setOrderRule(filteredLoad, 'skip'))).toEqual({ load: 'skip', waitTicks: 0, cargoId: null });
    expect(expectRuleOk(setOrderRule(filteredLoad, 'noUnload'))).toEqual({
      load: 'noUnload',
      waitTicks: 0,
      cargoId: null,
    });
    expect(expectRuleOk(setOrderRule(filteredLoad, 'skipAlways'))).toEqual({
      load: 'skipAlways',
      waitTicks: 0,
      cargoId: null,
    });
    expect(expectRuleOk(setOrderRule(FULL_RULE, 'load'))).toEqual({ load: 'load', waitTicks: 0, cargoId: null });
    expect(expectRuleOk(setOrderRule(GRAIN_FILTERED_TRANSFER, 'skip'))).toEqual({
      load: 'skip',
      waitTicks: 0,
      cargoId: null,
    });
  });

  test('updateOrderRule applies explicit fields and reports invalid patches', () => {
    const current: SavedOrderRule = { load: 'load', waitTicks: 0, cargoId: 'grain' };

    // Explicit wait ticks win over the default.
    expect(expectRuleOk(updateOrderRule(current, { load: 'wait', waitTicks: 15 }))).toEqual({
      load: 'wait',
      waitTicks: 15,
      cargoId: null,
    });
    // Changing only waitTicks on a wait order works.
    expect(expectRuleOk(updateOrderRule(WAIT_RULE, { waitTicks: 25 }))).toEqual({
      load: 'wait',
      waitTicks: 25,
      cargoId: null,
    });
    // Explicit cargo filter changes.
    expect(expectRuleOk(updateOrderRule(current, { load: 'transfer', cargoId: 'milk' }))).toEqual({
      load: 'transfer',
      waitTicks: 0,
      cargoId: 'milk',
    });
    expect(expectRuleOk(updateOrderRule(current, { cargoId: null }))).toEqual({
      load: 'load',
      waitTicks: 0,
      cargoId: null,
    });
    expect(expectRuleOk(updateOrderRule(current, { load: 'load' }))).toEqual(current);
    // Switching transfer -> load with an explicit new filter.
    expect(expectRuleOk(updateOrderRule({ load: 'transfer', waitTicks: 0, cargoId: 'grain' }, { load: 'load', cargoId: 'milk' }))).toEqual({
      load: 'load',
      waitTicks: 0,
      cargoId: 'milk',
    });
    // A missing current rule starts from the defaults.
    expect(expectRuleOk(updateOrderRule(undefined, { load: 'wait' }))).toEqual({
      load: 'wait',
      waitTicks: 40,
      cargoId: null,
    });
    expect(expectRuleOk(updateOrderRule(null, { cargoId: 'grain' }))).toEqual({
      load: 'load',
      waitTicks: 0,
      cargoId: 'grain',
    });

    // Explicit values still pass validation.
    expectPlanErrors(updateOrderRule(current, { load: 'wait', waitTicks: 0 }), 'Wait orders need waitTicks of at least 1.');
    expectPlanErrors(updateOrderRule(current, { waitTicks: 5 }), 'Order waitTicks must be 0 unless the rule is wait.');
    expectPlanErrors(updateOrderRule(WAIT_RULE, { waitTicks: 0 }), 'Wait orders need waitTicks of at least 1.');
    expectPlanErrors(updateOrderRule(current, { load: 'teleport' }), 'Unknown order rule: teleport.');
    expectPlanErrors(updateOrderRule(current, { cargoId: '' }), 'Order cargoId must be a non-empty string or null.');
    expectPlanErrors(updateOrderRule(current, { load: 'full', cargoId: 'grain' }), 'Order cargoId is only allowed on load or transfer rules.');

    // Patch shape checks.
    expectPlanErrors(updateOrderRule(current, null), 'Order rule patch must be an object.');
    expectPlanErrors(updateOrderRule(current, []), 'Order rule patch must be an object.');
    expectPlanErrors(updateOrderRule(current, {}), 'Order rule patch needs at least one field.');
    expectPlanErrors(updateOrderRule(current, { colour: 'red' }), 'Order rule patch has unknown field colour.');
    expectPlanErrors(updateOrderRule(current, { load: 'noLoad', extra: 1 }), 'Order rule patch has unknown field extra.');
    // Broken current rules are rejected, not repaired silently.
    expectPlanErrors(updateOrderRule({ load: 'wait', waitTicks: 0 }, { waitTicks: 10 }), 'Wait orders need waitTicks of at least 1.');
    expectPlanErrors(setOrderRule({ load: 'wait' }, 'load'), 'Wait orders need waitTicks of at least 1.');

    // The current rule is never changed by an update.
    expect(current).toEqual({ load: 'load', waitTicks: 0, cargoId: 'grain' });
    const updated = expectRuleOk(updateOrderRule(current, { waitTicks: 0, load: 'full' }));
    expect(updated).toEqual({ load: 'full', waitTicks: 0, cargoId: null });
    expect(current).toEqual({ load: 'load', waitTicks: 0, cargoId: 'grain' });
  });
});

// --- Stop service plans ---

describe('stop service plans for each rule', () => {
  test('load: unload accepted cargo, load what is available and dwell the normal stop time', () => {
    const stop: StopGoods = { unload: [{ cargoId: 'grain' }], available: { grain: 6 } };
    const plan = makePlan(LOAD_RULE, truck(10), stop);
    expect(plan).toEqual({
      rule: 'load',
      cargoFilter: null,
      action: 'service',
      unload: true,
      transfer: false,
      loadCargo: true,
      waitForFullLoad: false,
      dwellTicks: DWELL,
      alert: null,
    });

    // An empty stop is still served: load if available means load nothing and leave.
    expect(makePlan(LOAD_RULE, truck(10), {})).toEqual({
      rule: 'load',
      cargoFilter: null,
      action: 'service',
      unload: true,
      transfer: false,
      loadCargo: true,
      waitForFullLoad: false,
      dwellTicks: DWELL,
      alert: null,
    });

    // Dwell override and cargo filter pass through.
    expect(makePlan({ load: 'load', cargoId: 'grain' }, truck(10), stop, { dwellTicks: 9 })).toMatchObject({
      cargoFilter: 'grain',
      dwellTicks: 9,
    });
    expect(makePlan(LOAD_RULE, truck(10), stop, { dwellTicks: 0 }).dwellTicks).toBe(0);
  });

  test('full: waits for a full load only while the stop can fill the vehicle', () => {
    // Cargo waiting plus cargo still to come fills the truck: wait with zero dwell ticks.
    const fillable = makePlan(FULL_RULE, truck(10), { available: { grain: 4 }, refill: { grain: 6 } });
    expect(fillable).toEqual({
      rule: 'full',
      cargoFilter: null,
      action: 'service',
      unload: true,
      transfer: false,
      loadCargo: true,
      waitForFullLoad: true,
      dwellTicks: 0,
      alert: null,
    });
    expect(
      makePlan(FULL_RULE, truck(10), { available: { grain: 10 } }, { dwellTicks: 7 }).waitForFullLoad,
    ).toBe(true);

    // Not enough cargo and no refill: do not wait, show an alert, use the normal dwell.
    const short = makePlan(FULL_RULE, truck(10), { available: { grain: 4 } });
    expect(short.waitForFullLoad).toBe(false);
    expect(short.dwellTicks).toBe(DWELL);
    expect(short.alert).toBe(`Not enough ${GRAIN_NAME} here to fill the vehicle.`);
    expect(makePlan(FULL_RULE, truck(10), { available: { grain: 4 } }, { dwellTicks: 9 }).dwellTicks).toBe(9);

    // Empty stop: not enough cargo, alert names nothing compatible.
    expect(makePlan(FULL_RULE, truck(10), {}).alert).toBe('No compatible cargo here to fill the vehicle.');

    // Already full: no wait and no alert.
    const full = makePlan(FULL_RULE, truck(10, 'grain', 10), { available: { grain: 5 } });
    expect(full.waitForFullLoad).toBe(false);
    expect(full.alert).toBeNull();
    expect(full.dwellTicks).toBe(DWELL);

    // Full of cargo this stop knows nothing about: leave without an alert (already full).
    const fullOther = makePlan(FULL_RULE, truck(10, 'coal', 10), { available: { grain: 10 }, unload: [{ cargoId: 'grain' }] });
    expect(fullOther.waitForFullLoad).toBe(false);
    expect(fullOther.alert).toBeNull();

    // Partial cargo the stop does not unload: cannot load a different cargo into that hold.
    const partialOther = makePlan(
      FULL_RULE,
      truck(10, 'coal', 4),
      { available: { grain: 10 }, unload: [{ cargoId: 'grain' }] },
    );
    expect(partialOther.waitForFullLoad).toBe(false);
    expect(partialOther.alert).toBe('No compatible cargo here to fill the vehicle.');

    // Partial cargo the stop accepts for unloading: the hold empties and fills from the new cargo.
    const unloadThenFill = makePlan(
      FULL_RULE,
      truck(10, 'grain', 4),
      { unload: [{ cargoId: 'grain' }], available: { milk: 10 } },
    );
    expect(unloadThenFill.waitForFullLoad).toBe(true);
    expect(unloadThenFill.alert).toBeNull();

    // Partial cargo of the same type without unloading: only the free space needs filling.
    const topUp = makePlan(FULL_RULE, truck(10, 'grain', 4), { available: { grain: 6 } });
    expect(topUp.waitForFullLoad).toBe(true);
    // 5 units would only reach 9 of 10.
    expect(makePlan(FULL_RULE, truck(10, 'grain', 4), { available: { grain: 5 } }).alert).toBe(
      `Not enough ${GRAIN_NAME} here to fill the vehicle.`,
    );

    // Limited room at the stop: only some cargo unloads, so the hold still carries the rest.
    const limitedRoom = makePlan(
      FULL_RULE,
      truck(10, 'grain', 4),
      { unload: [{ cargoId: 'grain', room: 2 }], available: { grain: 8 } },
    );
    expect(limitedRoom.waitForFullLoad).toBe(true);
    // Room 0 means no unloading now, so the hold cannot switch cargo.
    const noRoom = makePlan(
      FULL_RULE,
      truck(10, 'grain', 4),
      { unload: [{ cargoId: 'grain', room: 0 }], available: { milk: 10 } },
    );
    expect(noRoom.waitForFullLoad).toBe(false);
    expect(noRoom.alert).toBe('No compatible cargo here to fill the vehicle.');
  });

  test('full: hold cargo compatibility and multi-wagon full loads', () => {
    // A hold that only accepts grain ignores ore.
    const onlyGrain = truck(10, null, 0, ['grain']);
    expect(makePlan(FULL_RULE, onlyGrain, { available: { iron_ore: 10 } }).alert).toBe(
      'No compatible cargo here to fill the vehicle.',
    );
    expect(makePlan(FULL_RULE, onlyGrain, { available: { grain: 10 } }).waitForFullLoad).toBe(true);

    // Two wagons: both compatible holds must be fillable from available plus refill per cargo
    // type. Each hold loads one cargo type at a time.
    const twoWagons: OrderVehicleState = {
      holds: [hold(null, 0, 10, ['grain', 'iron_ore']), hold(null, 0, 10, ['milk'])],
    };
    const bothFillable = makePlan(FULL_RULE, twoWagons, {
      available: { grain: 6, milk: 4 },
      refill: { grain: 4, milk: 6 },
    });
    expect(bothFillable.waitForFullLoad).toBe(true);

    const milkShort = makePlan(FULL_RULE, twoWagons, {
      available: { grain: 10, milk: 4 },
    });
    expect(milkShort.waitForFullLoad).toBe(false);
    expect(milkShort.alert).toBe(`Not enough ${MILK_NAME} here to fill the vehicle.`);

    // A wagon that cannot load any offered cargo does not hold up the full load wait.
    const mixed: OrderVehicleState = {
      holds: [hold(null, 0, 10, ['grain']), hold(null, 0, 10, ['milk'])],
    };
    expect(makePlan(FULL_RULE, mixed, { available: { grain: 10 } }).waitForFullLoad).toBe(true);

    // One cargo type can fill only one hold's worth: two general wagons need 20 units, 10 is short.
    const twoGeneral: OrderVehicleState = {
      holds: [hold(null, 0, 10, ['grain']), hold(null, 0, 10, ['grain'])],
    };
    const oneCargoType = makePlan(FULL_RULE, twoGeneral, { available: { grain: 10 } });
    expect(oneCargoType.waitForFullLoad).toBe(false);
    expect(oneCargoType.alert).toBe(`Not enough ${GRAIN_NAME} here to fill the vehicle.`);

    // Already loaded wagons: only the free space counts; a full hold needs nothing.
    const partlyLoaded: OrderVehicleState = {
      holds: [hold('grain', 10, 0, ['grain']), hold(null, 0, 10, ['milk'])],
    };
    expect(makePlan(FULL_RULE, partlyLoaded, { available: { milk: 10 } }).waitForFullLoad).toBe(true);

    // No holds at all cannot take a full load.
    expect(makePlan(FULL_RULE, { holds: [] }, { available: { grain: 10 } }).alert).toBe(
      'No compatible cargo here to fill the vehicle.',
    );

    // Unknown cargo ids fall back to the raw id in the alert.
    const unknownCargo = makePlan(FULL_RULE, truck(10), { available: { unobtainium: 3 } });
    expect(unknownCargo.alert).toBe('Not enough unobtainium here to fill the vehicle.');

    // Flexible wagons and shared supply: the answer does not depend on wagon order. One wagon
    // takes 4 milk and the other 6 grain.
    const flexible: OrderVehicleState = {
      holds: [hold(null, 0, 4, ['grain', 'milk']), hold(null, 0, 6, ['grain', 'milk'])],
    };
    const flexibleStop: StopGoods = { available: { grain: 6, milk: 4 } };
    expect(makePlan(FULL_RULE, flexible, flexibleStop).waitForFullLoad).toBe(true);
    const flexibleReversed: OrderVehicleState = {
      holds: [hold(null, 0, 6, ['grain', 'milk']), hold(null, 0, 4, ['grain', 'milk'])],
    };
    expect(makePlan(FULL_RULE, flexibleReversed, flexibleStop).waitForFullLoad).toBe(true);
    // Total supply below the combined free space: both wagon orders refuse the wait.
    const tightStop: StopGoods = { available: { grain: 6, milk: 3 } };
    expect(makePlan(FULL_RULE, flexible, tightStop).waitForFullLoad).toBe(false);
    expect(makePlan(FULL_RULE, flexibleReversed, tightStop).waitForFullLoad).toBe(false);
    expect(makePlan(FULL_RULE, flexible, tightStop).alert).toBe(`Not enough ${GRAIN_NAME} here to fill the vehicle.`);

    // Duplicate unload entries for one cargo add their room; one unlimited entry is unlimited.
    const duplicateRoom = makePlan(
      FULL_RULE,
      truck(10, 'grain', 4),
      { unload: [{ cargoId: 'grain', room: 1 }, { cargoId: 'grain', room: 3 }], available: { milk: 10 } },
    );
    expect(duplicateRoom.waitForFullLoad).toBe(true);
    expect(
      makePlan(FULL_RULE, truck(10, 'grain', 4), {
        unload: [{ cargoId: 'grain', room: 1 }, { cargoId: 'grain', room: null }],
        available: { milk: 10 },
      }).waitForFullLoad,
    ).toBe(true);
    // Rooms below the carried amount leave the hold full of grain, so milk cannot enter.
    expect(
      makePlan(FULL_RULE, truck(10, 'grain', 4), {
        unload: [{ cargoId: 'grain', room: 1 }, { cargoId: 'grain', room: 2 }],
        available: { milk: 10 },
      }).alert,
    ).toBe('No compatible cargo here to fill the vehicle.');
  });

  test('noLoad: unloads accepted cargo but never loads', () => {
    const plan = makePlan(NO_LOAD_RULE, truck(10), { unload: [{ cargoId: 'grain' }], available: { grain: 10 } });
    expect(plan).toEqual({
      rule: 'noLoad',
      cargoFilter: null,
      action: 'service',
      unload: true,
      transfer: false,
      loadCargo: false,
      waitForFullLoad: false,
      dwellTicks: DWELL,
      alert: null,
    });
    expect(makePlan(NO_LOAD_RULE, truck(10), {}, { dwellTicks: 6 }).dwellTicks).toBe(6);
    // Carrying cargo does not change the plan: the caller unloads what the stop accepts.
    expect(makePlan(NO_LOAD_RULE, truck(10, 'grain', 4), { unload: [{ cargoId: 'grain' }] }).loadCargo).toBe(false);
  });

  test('skip: skips when empty or full of other cargo, serves otherwise', () => {
    const grainStop: StopGoods = {
      unload: [{ cargoId: 'grain' }],
      available: { grain: 10 },
      refill: { grain: 2 },
    };

    // Empty vehicle: skip the stop completely.
    expect(makePlan(SKIP_RULE, truck(10), grainStop)).toEqual({
      rule: 'skip',
      cargoFilter: null,
      action: 'skip',
      unload: false,
      transfer: false,
      loadCargo: false,
      waitForFullLoad: false,
      dwellTicks: 0,
      alert: null,
    });
    expect(makePlan(SKIP_RULE, truck(10), grainStop, { dwellTicks: 9 }).dwellTicks).toBe(0);
    expect(makePlan(SKIP_RULE, truck(10), {}).action).toBe('skip');

    // Full of the stop's cargo: visit the stop.
    const fullGrain = makePlan(SKIP_RULE, truck(10, 'grain', 10), grainStop);
    expect(fullGrain.action).toBe('service');
    expect(fullGrain.unload).toBe(true);
    expect(fullGrain.loadCargo).toBe(true);
    expect(fullGrain.dwellTicks).toBe(DWELL);
    expect(fullGrain.alert).toBeNull();

    // Full of cargo the stop unloads (no loading offered): visit the stop.
    const fullAccepted = makePlan(SKIP_RULE, truck(10, 'grain', 10), { unload: [{ cargoId: 'grain' }] });
    expect(fullAccepted.action).toBe('service');

    // Full of another cargo the stop neither unloads nor offers: skip the stop.
    const fullCoal = makePlan(SKIP_RULE, truck(10, 'coal', 10), grainStop);
    expect(fullCoal.action).toBe('skip');
    expect(fullCoal.dwellTicks).toBe(0);
    expect(fullCoal.unload).toBe(false);
    expect(fullCoal.loadCargo).toBe(false);

    // Full of cargo the stop offers (even if it cannot unload it): not "another" cargo.
    const fullCoalOffered = makePlan(SKIP_RULE, truck(10, 'coal', 10), { available: { coal: 5 } });
    expect(fullCoalOffered.action).toBe('service');

    // Not full and not empty: always visit the stop.
    expect(makePlan(SKIP_RULE, truck(10, 'coal', 4), grainStop).action).toBe('service');
    expect(makePlan(SKIP_RULE, truck(10, 'grain', 4), grainStop).action).toBe('service');

    // Two full wagons where one carries useful cargo: visit the stop.
    const twoWagons: OrderVehicleState = {
      holds: [hold('coal', 10, 0), hold('grain', 10, 0)],
    };
    expect(makePlan(SKIP_RULE, twoWagons, grainStop).action).toBe('service');
    const twoWagonsOther: OrderVehicleState = {
      holds: [hold('coal', 10, 0), hold('stone', 10, 0)],
    };
    expect(makePlan(SKIP_RULE, twoWagonsOther, grainStop).action).toBe('skip');

    // Unload room 0 makes the cargo not useful right now: a full grain truck skips.
    const noRoomStop: StopGoods = { unload: [{ cargoId: 'grain', room: 0 }] };
    expect(makePlan(SKIP_RULE, truck(10, 'grain', 10), noRoomStop).action).toBe('skip');
  });

  test('noUnload: unloads nothing and loads nothing', () => {
    const stop: StopGoods = {
      unload: [{ cargoId: 'grain' }],
      available: { grain: 10 },
      refill: { grain: 5 },
    };
    const plan = makePlan(NO_UNLOAD_RULE, truck(10, 'grain', 4), stop);
    expect(plan).toEqual({
      rule: 'noUnload',
      cargoFilter: null,
      action: 'service',
      unload: false,
      transfer: false,
      loadCargo: false,
      waitForFullLoad: false,
      dwellTicks: DWELL,
      alert: null,
    });
    expect(makePlan(NO_UNLOAD_RULE, truck(10), stop).dwellTicks).toBe(DWELL);
    expect(makePlan(NO_UNLOAD_RULE, truck(10), stop, { dwellTicks: 3 }).dwellTicks).toBe(3);
  });

  test('skipAlways: passes every stop without service or dwell', () => {
    const stop: StopGoods = {
      unload: [{ cargoId: 'grain' }],
      available: { grain: 10 },
      refill: { grain: 5 },
    };
    expect(makePlan(SKIP_ALWAYS_RULE, truck(10), stop)).toEqual({
      rule: 'skipAlways',
      cargoFilter: null,
      action: 'skip',
      unload: false,
      transfer: false,
      loadCargo: false,
      waitForFullLoad: false,
      dwellTicks: 0,
      alert: null,
    });
    expect(makePlan(SKIP_ALWAYS_RULE, truck(10, 'grain', 10), stop).action).toBe('skip');
    expect(makePlan(SKIP_ALWAYS_RULE, truck(10), stop, { dwellTicks: 9 }).dwellTicks).toBe(0);
  });

  test('wait: loads if available and stays for waitTicks', () => {
    const plan = makePlan(WAIT_RULE, truck(10), { unload: [{ cargoId: 'grain' }], available: { grain: 5 } });
    expect(plan).toEqual({
      rule: 'wait',
      cargoFilter: null,
      action: 'service',
      unload: true,
      transfer: false,
      loadCargo: true,
      waitForFullLoad: false,
      dwellTicks: 40,
      alert: null,
    });
    // The rule waitTicks wins over the stop's normal dwell time.
    expect(makePlan({ load: 'wait', waitTicks: 12 }, truck(10), {}, { dwellTicks: 9 }).dwellTicks).toBe(12);
    expect(makePlan({ load: 'wait', waitTicks: 1 }, truck(10), {}).dwellTicks).toBe(1);
    // No waiting-for-full behavior even when the stop could fill the truck.
    expect(makePlan(WAIT_RULE, truck(10), { available: { grain: 10 } }).waitForFullLoad).toBe(false);
  });

  test('transfer: unloads matching cargo without payment and does not load', () => {
    const plan = makePlan(
      { load: 'transfer', waitTicks: 0, cargoId: 'grain' },
      truck(10, 'grain', 5),
      { unload: [{ cargoId: 'grain' }], available: { grain: 10 } },
    );
    expect(plan).toEqual({
      rule: 'transfer',
      cargoFilter: 'grain',
      action: 'service',
      unload: true,
      transfer: true,
      loadCargo: false,
      waitForFullLoad: false,
      dwellTicks: DWELL,
      alert: null,
    });
    expect(makePlan(TRANSFER_RULE, truck(10), { available: { grain: 10 } }).loadCargo).toBe(false);
    expect(makePlan(TRANSFER_RULE, truck(10), {}, { dwellTicks: 3 }).dwellTicks).toBe(3);
  });
});

// --- Combinations and input validation ---

describe('order rule combinations and input checks', () => {
  test('rule changes combined with cargo and stop changes give deterministic plans', () => {
    // A load order with a cargo filter shows the filter and still loads what is available.
    const filtered = makePlan({ load: 'load', waitTicks: 0, cargoId: 'milk' }, truck(10), {
      unload: [{ cargoId: 'grain' }],
      available: { grain: 4, milk: 8 },
    });
    expect(filtered.cargoFilter).toBe('milk');
    expect(filtered.loadCargo).toBe(true);
    expect(filtered.action).toBe('service');
    expect(filtered.alert).toBeNull();

    // Switching the same order to full clears the filter and waits for any compatible cargo.
    const fromFiltered = expectRuleOk(setOrderRule({ load: 'load', waitTicks: 0, cargoId: 'milk' }, 'full'));
    expect(fromFiltered).toEqual({ load: 'full', waitTicks: 0, cargoId: null });
    expect(makePlan(fromFiltered, truck(10), { available: { grain: 10 } }).waitForFullLoad).toBe(true);

    // Wait order with no cargo anywhere still waits its ticks and serves the stop.
    const waiting = makePlan(WAIT_RULE, truck(10), {}, { dwellTicks: 2 });
    expect(waiting.action).toBe('service');
    expect(waiting.dwellTicks).toBe(40);

    // Skip combined with the empty-truck rule: no dwell even when the stop has cargo and the
    // normal dwell is overridden. Same truck with one unit of cargo visits the stop.
    expect(makePlan(SKIP_RULE, truck(10), { available: { grain: 10 } }, { dwellTicks: 8 }).dwellTicks).toBe(0);
    expect(makePlan(SKIP_RULE, truck(10, 'grain', 1), { available: { grain: 10 } }, { dwellTicks: 8 })).toMatchObject({
      action: 'service',
      dwellTicks: 8,
      loadCargo: true,
    });

    // Full load where the cargo unloads first and refill finishes the load.
    const swap = makePlan(
      FULL_RULE,
      truck(10, 'grain', 10),
      { unload: [{ cargoId: 'grain' }], available: { milk: 5 }, refill: { milk: 5 } },
    );
    expect(swap.waitForFullLoad).toBe(true);
    expect(swap.alert).toBeNull();

    // Legacy order objects without cargoId or waitTicks follow the same rules.
    const legacyFull = { id: 4, stopId: 1, tile: { x: 2, y: 3 }, load: 'full', status: 'active', ghostTicks: 0 };
    expect(makePlan(legacyFull, truck(10), { available: { grain: 10 } }).waitForFullLoad).toBe(true);
    const legacyLoad = { id: 5, stopId: 1, tile: { x: 2, y: 3 }, load: 'load', status: 'active', ghostTicks: 0 };
    expect(makePlan(legacyLoad, truck(10), {}).rule).toBe('load');
  });

  test('invalid orders, options and malformed stop or vehicle data are handled safely', () => {
    expectPlanErrors(planStopService(null, truck(10), {}), 'Order rule must be an object.');
    expectPlanErrors(planStopService({ load: 'teleport' }, truck(10), {}), 'Unknown order rule: teleport.');
    expectPlanErrors(planStopService({ load: 'wait' }, truck(10), {}), 'Wait orders need waitTicks of at least 1.');
    expectPlanErrors(planStopService({ load: 'load', waitTicks: 3 }, truck(10), {}), 'Order waitTicks must be 0 unless the rule is wait.');
    expectPlanErrors(planStopService({ load: 'skip', cargoId: 'grain' }, truck(10), {}), 'Order cargoId is only allowed on load or transfer rules.');
    expectPlanErrors(planStopService({ load: 'full', cargoId: 'grain' }, truck(10), {}), 'Order cargoId is only allowed on load or transfer rules.');
    expectPlanErrors(planStopService(LOAD_RULE, truck(10), {}, { dwellTicks: -1 }), 'Dwell ticks must be a non-negative integer.');
    expectPlanErrors(planStopService(LOAD_RULE, truck(10), {}, { dwellTicks: 1.5 }), 'Dwell ticks must be a non-negative integer.');
    expectPlanErrors(planStopService(LOAD_RULE, truck(10), {}, { dwellTicks: '4' }), 'Dwell ticks must be a non-negative integer.');
    expectPlanErrors(planStopService(LOAD_RULE, truck(10), {}, 'fast'), 'Stop service options must be an object.');

    // Missing vehicle or stop data does not throw.
    expect(makePlan({ load: 'skip' }, undefined, undefined).action).toBe('skip');
    expect(makePlan({ load: 'load' }, undefined, undefined)).toMatchObject({
      action: 'service',
      unload: true,
      loadCargo: true,
      dwellTicks: DWELL,
    });
    expect(makePlan(FULL_RULE, undefined, undefined).alert).toBe('No compatible cargo here to fill the vehicle.');

    // Bad stop numbers are ignored rather than counted.
    const sanitizedStop = makePlan(FULL_RULE, truck(10), {
      available: { grain: -5, milk: 0 },
      refill: { grain: Number.NaN, milk: 0 },
      unload: [{ cargoId: 'grain', room: 0 }],
    });
    expect(sanitizedStop.waitForFullLoad).toBe(false);
    expect(sanitizedStop.alert).toBe('No compatible cargo here to fill the vehicle.');
    expect(
      makePlan(FULL_RULE, truck(10), { available: { grain: 'lots' } }).alert,
    ).toBe('No compatible cargo here to fill the vehicle.');

    // Unknown cargo ids in unload entries are ignored; non-object entries are skipped.
    const weirdStop: StopGoods = {
      unload: [{ cargoId: 'grain' }, { cargoId: '' }, null as unknown as { cargoId: string }],
      available: { grain: 10 },
    };
    expect(makePlan(LOAD_RULE, truck(10), weirdStop).action).toBe('service');

    // Malformed holds are skipped; empty holds mean no capacity.
    expect(makePlan(FULL_RULE, { holds: 'none' }, { available: { grain: 10 } }).alert).toBe(
      'No compatible cargo here to fill the vehicle.',
    );
    expect(
      makePlan(FULL_RULE, { holds: [null, { cargoId: 'grain', amount: 0, free: 10 }] }, { available: { grain: 10 } }).waitForFullLoad,
    ).toBe(true);
    // A hold with no cargo and accepts [] takes nothing.
    const noCargoAccepted = makePlan(FULL_RULE, { holds: [hold(null, 0, 10, [])] }, { available: { grain: 10 } });
    expect(noCargoAccepted.waitForFullLoad).toBe(false);
    expect(noCargoAccepted.alert).toBe('No compatible cargo here to fill the vehicle.');
    // Negative amounts and free space count as zero.
    const badNumbers = makePlan(FULL_RULE, { holds: [{ cargoId: 'grain', amount: -4, free: -2 }] }, { available: { grain: 10 } });
    expect(badNumbers.alert).toBe('No compatible cargo here to fill the vehicle.');
  });

});

describe('stop service execution', () => {
  test('load: unloads accepted cargo, loads the best available cargo and leaves the rest waiting', () => {
    const vehicle = truck(10, 'grain', 3);
    const stop = { unload: [{ cargoId: 'grain' }], available: { grain: 8, milk: 2 } };
    const execution = makeExecution(LOAD_RULE, vehicle, stop);
    expect(execution.plan.rule).toBe('load');
    // Unloading empties the hold; loading then takes the cargo with the most units left (grain).
    expect(execution.unloaded).toEqual([{ cargoId: 'grain', amount: 3 }]);
    expect(execution.transferred).toEqual([]);
    expect(execution.loaded).toEqual([{ cargoId: 'grain', amount: 8 }]);
    expect(execution.holds).toEqual([{ cargoId: 'grain', amount: 8, free: 2, accepts: null }]);
    expect(execution.available).toEqual({ milk: 2 });
    // Inputs are unchanged.
    expect(vehicle).toEqual({ holds: [{ cargoId: 'grain', amount: 3, free: 7, accepts: null }] });
    expect(stop.available).toEqual({ grain: 8, milk: 2 });

    // Capacity limits the load; extra units stay at the stop.
    const limited = makeExecution(LOAD_RULE, truck(10), { available: { grain: 15 } });
    expect(limited.loaded).toEqual([{ cargoId: 'grain', amount: 10 }]);
    expect(limited.holds[0]).toEqual({ cargoId: 'grain', amount: 10, free: 0, accepts: null });
    expect(limited.available).toEqual({ grain: 5 });

    // A cargo filter limits loading to that cargo.
    const filtered = makeExecution({ load: 'load', cargoId: 'milk' }, truck(10), {
      available: { grain: 9, milk: 4 },
    });
    expect(filtered.loaded).toEqual([{ cargoId: 'milk', amount: 4 }]);
    expect(filtered.holds[0]).toMatchObject({ cargoId: 'milk', amount: 4, free: 6 });
    expect(filtered.available).toEqual({ grain: 9 });

    // Wagons load their own accepted cargo.
    const train = { holds: [hold(null, 0, 10, ['grain']), hold(null, 0, 10, ['milk'])] };
    const loadedTrain = makeExecution(LOAD_RULE, train, { available: { milk: 4, grain: 6 } });
    expect(loadedTrain.loaded).toEqual([{ cargoId: 'grain', amount: 6 }, { cargoId: 'milk', amount: 4 }]);
    expect(loadedTrain.available).toEqual({});

    // One hold carries one cargo type at a time: it picks the largest pile and cannot mix.
    const mixed = makeExecution(LOAD_RULE, truck(10), { available: { milk: 4, grain: 6 } });
    expect(mixed.loaded).toEqual([{ cargoId: 'grain', amount: 6 }]);
    expect(mixed.available).toEqual({ milk: 4 });
  });

  test('full: loads waiting cargo and replanning with refill or leftovers decides the wait', () => {
    const producer = { available: { grain: 4 }, refill: { grain: 6 } };
    const started = makeExecution(FULL_RULE, truck(10), producer);
    expect(started.plan.waitForFullLoad).toBe(true);
    expect(started.loaded).toEqual([{ cargoId: 'grain', amount: 4 }]);
    expect(started.holds[0]).toMatchObject({ cargoId: 'grain', amount: 4, free: 6 });
    expect(started.available).toEqual({});
    // Re-planning after the moves with the stop's refill says to keep waiting.
    const next = makePlan(FULL_RULE, { holds: started.holds }, {
      available: started.available,
      refill: producer.refill,
    });
    expect(next.waitForFullLoad).toBe(true);

    // A stop that cannot finish the load: loads what is there and alerts.
    const short = makeExecution(FULL_RULE, truck(10), { available: { grain: 4 } });
    expect(short.plan.waitForFullLoad).toBe(false);
    expect(short.plan.alert).toBe(`Not enough ${GRAIN_NAME} here to fill the vehicle.`);
    expect(short.loaded).toEqual([{ cargoId: 'grain', amount: 4 }]);
    const afterShort = makePlan(FULL_RULE, { holds: short.holds }, { available: short.available });
    expect(afterShort.waitForFullLoad).toBe(false);

    // Enough cargo waiting right now fills the truck; replanning then sees a full vehicle.
    const fillNow = makeExecution(FULL_RULE, truck(10), { available: { grain: 12 } });
    expect(fillNow.plan.waitForFullLoad).toBe(true);
    expect(fillNow.loaded).toEqual([{ cargoId: 'grain', amount: 10 }]);
    expect(fillNow.holds[0]).toMatchObject({ amount: 10, free: 0 });
    expect(fillNow.available).toEqual({ grain: 2 });
    const afterFull = makePlan(FULL_RULE, { holds: fillNow.holds }, { available: fillNow.available });
    expect(afterFull.waitForFullLoad).toBe(false);
    expect(afterFull.alert).toBeNull();
    expect(afterFull.dwellTicks).toBe(DWELL);
  });

  test('noLoad, wait and skip move cargo as their rules say', () => {
    // noLoad unloads accepted cargo and never loads.
    const noLoad = makeExecution(NO_LOAD_RULE, truck(10, 'grain', 3), {
      unload: [{ cargoId: 'grain' }],
      available: { grain: 10 },
    });
    expect(noLoad.unloaded).toEqual([{ cargoId: 'grain', amount: 3 }]);
    expect(noLoad.loaded).toEqual([]);
    expect(noLoad.holds[0]).toEqual({ cargoId: null, amount: 0, free: 10, accepts: null });
    expect(noLoad.available).toEqual({ grain: 10 });

    // wait unloads, loads and keeps its waitTicks plan.
    const waiting = makeExecution({ load: 'wait', waitTicks: 12 }, truck(10, 'grain', 3), {
      unload: [{ cargoId: 'grain' }],
      available: { milk: 5 },
    });
    expect(waiting.plan.dwellTicks).toBe(12);
    expect(waiting.unloaded).toEqual([{ cargoId: 'grain', amount: 3 }]);
    expect(waiting.loaded).toEqual([{ cargoId: 'milk', amount: 5 }]);
    expect(waiting.available).toEqual({});

    // skip moves nothing for an empty vehicle, even at a busy stop.
    const skipped = makeExecution(SKIP_RULE, truck(10), {
      unload: [{ cargoId: 'grain' }],
      available: { grain: 10 },
    });
    expect(skipped.plan.action).toBe('skip');
    expect(skipped.unloaded).toEqual([]);
    expect(skipped.loaded).toEqual([]);
    expect(skipped.holds[0]).toEqual({ cargoId: null, amount: 0, free: 10, accepts: null });
    expect(skipped.available).toEqual({ grain: 10 });

    // A full grain truck at a grain stop is served: unload then reload.
    const servedSkip = makeExecution(SKIP_RULE, truck(10, 'grain', 10), {
      unload: [{ cargoId: 'grain' }],
      available: { grain: 10 },
    });
    expect(servedSkip.plan.action).toBe('service');
    expect(servedSkip.unloaded).toEqual([{ cargoId: 'grain', amount: 10 }]);
    expect(servedSkip.loaded).toEqual([{ cargoId: 'grain', amount: 10 }]);
    expect(servedSkip.holds[0]).toEqual({ cargoId: 'grain', amount: 10, free: 0, accepts: null });
  });

  test('transfer moves filtered cargo without loading and unload room is shared between holds', () => {
    const twoWagons = { holds: [hold('grain', 4, 6), hold('milk', 6, 4)] };
    const transfer = makeExecution({ load: 'transfer', cargoId: 'grain' }, twoWagons, {
      unload: [{ cargoId: 'grain' }, { cargoId: 'milk' }],
      available: { grain: 10 },
    });
    expect(transfer.plan.transfer).toBe(true);
    expect(transfer.plan.loadCargo).toBe(false);
    expect(transfer.unloaded).toEqual([{ cargoId: 'grain', amount: 4 }]);
    expect(transfer.transferred).toEqual([{ cargoId: 'grain', amount: 4 }]);
    expect(transfer.loaded).toEqual([]);
    expect(transfer.holds[0]).toEqual({ cargoId: null, amount: 0, free: 10, accepts: null });
    expect(transfer.holds[1]).toEqual({ cargoId: 'milk', amount: 6, free: 4, accepts: null });
    expect(transfer.available).toEqual({ grain: 10 });

    // Without a filter, every accepted cargo goes to the hub store.
    const transferAll = makeExecution(TRANSFER_RULE, twoWagons, {
      unload: [{ cargoId: 'grain' }, { cargoId: 'milk' }],
    });
    expect(transferAll.unloaded).toEqual([{ cargoId: 'grain', amount: 4 }, { cargoId: 'milk', amount: 6 }]);
    expect(transferAll.transferred).toEqual(transferAll.unloaded);
    expect(transferAll.holds.every((item) => item.cargoId === null && item.amount === 0 && item.free === 10)).toBe(true);

    // Unload room is shared between holds that carry the same cargo.
    const sharedRoom = makeExecution(
      { load: 'noLoad' },
      { holds: [hold('grain', 4, 6), hold('grain', 6, 4)] },
      { unload: [{ cargoId: 'grain', room: 5 }] },
    );
    expect(sharedRoom.unloaded).toEqual([{ cargoId: 'grain', amount: 5 }]);
    expect(sharedRoom.holds[0]).toMatchObject({ cargoId: null, amount: 0, free: 10 });
    expect(sharedRoom.holds[1]).toMatchObject({ cargoId: 'grain', amount: 5, free: 5 });

    // Duplicate unload entries add room: the hold empties and can load milk.
    const duplicateRoom = makeExecution(FULL_RULE, truck(10, 'grain', 4), {
      unload: [{ cargoId: 'grain', room: 1 }, { cargoId: 'grain', room: 3 }],
      available: { milk: 10 },
    });
    expect(duplicateRoom.unloaded).toEqual([{ cargoId: 'grain', amount: 4 }]);
    expect(duplicateRoom.loaded).toEqual([{ cargoId: 'milk', amount: 10 }]);
    expect(duplicateRoom.holds[0]).toEqual({ cargoId: 'milk', amount: 10, free: 0, accepts: null });

    // Invalid orders return the same validation errors as planStopService.
    const badExecution = executeOrderService({ load: 'wait' }, truck(10), {});
    expect(badExecution.ok).toBe(false);
    if (!badExecution.ok) expect(badExecution.errors).toContain('Wait orders need waitTicks of at least 1.');
  });

  test('noUnload and skipAlways move no cargo and keep their inputs unchanged', () => {
    const vehicle = truck(10, 'grain', 4);
    const stop = { unload: [{ cargoId: 'grain' }], available: { grain: 10 } };
    const before = JSON.stringify(vehicle);

    const noUnload = makeExecution(NO_UNLOAD_RULE, vehicle, stop);
    expect(noUnload.plan).toMatchObject({
      rule: 'noUnload',
      action: 'service',
      unload: false,
      loadCargo: false,
      dwellTicks: DWELL,
    });
    expect(noUnload.unloaded).toEqual([]);
    expect(noUnload.transferred).toEqual([]);
    expect(noUnload.loaded).toEqual([]);
    expect(noUnload.available).toEqual({ grain: 10 });
    expect(noUnload.holds).toEqual([{ cargoId: 'grain', amount: 4, free: 6, accepts: null }]);
    expect(JSON.stringify(vehicle)).toBe(before);

    const skipAlways = makeExecution(SKIP_ALWAYS_RULE, vehicle, stop);
    expect(skipAlways.plan).toMatchObject({
      rule: 'skipAlways',
      action: 'skip',
      unload: false,
      loadCargo: false,
      dwellTicks: 0,
    });
    expect(skipAlways.unloaded).toEqual([]);
    expect(skipAlways.transferred).toEqual([]);
    expect(skipAlways.loaded).toEqual([]);
    expect(skipAlways.available).toEqual({ grain: 10 });
    expect(skipAlways.holds).toEqual([{ cargoId: 'grain', amount: 4, free: 6, accepts: null }]);
    expect(JSON.stringify(vehicle)).toBe(before);
  });
});

describe('depot order targets', () => {
  const depotTile = { x: 4, y: 6 };
  const depotOrder = (overrides: Record<string, unknown> = {}): RouteOrder =>
    ({
      id: 31,
      stopId: 77,
      tile: { ...depotTile },
      target: 'depot',
      load: 'noLoad',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 0,
      cargoId: null,
      ...overrides,
    }) as RouteOrder;

  test('createRoutePlan and addPlanOrder build depot orders with no load rule', () => {
    let next = 200;
    const plan = createRoutePlan(
      {
        id: 9,
        name: 'Depot run',
        transport: 'truck',
        orders: [{ id: 210, stopId: 77, tile: depotTile, target: 'depot' }],
      },
      () => next++,
    );
    expect(plan.orders[0]).toEqual({
      id: 210,
      stopId: 77,
      tile: depotTile,
      target: 'depot',
      load: 'noLoad',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 0,
      cargoId: null,
    });
    expect(validateRouteOrder(plan.orders[0])).toEqual([]);
    expect(validateRoutePlan(plan)).toEqual({ ok: true, errors: [] });

    const added = addPlanOrder(plan, { stopId: 78, tile: { x: 8, y: 6 }, target: 'depot' }, undefined, () => next++);
    expect(added.ok).toBe(true);
    if (added.ok) {
      expect(added.plan.orders[1]).toMatchObject({ target: 'depot', load: 'noLoad', stopId: 78 });
      expect(validateRoutePlan(added.plan).ok).toBe(true);
    }

    // Stop orders keep their old shape with no target field.
    const stopPlan = createRoutePlan(
      { id: 10, name: 'Stop run', transport: 'truck', orders: [{ stopId: 1, tile: { x: 1, y: 1 } }] },
      () => 300,
    );
    expect(Object.keys(stopPlan.orders[0]).sort()).not.toContain('target');
  });

  test('depot orders cannot be combined with load rules or load fields', () => {
    for (const load of ['load', 'full', 'skip', 'wait', 'transfer', 'noUnload', 'skipAlways'] as const) {
      const errors = validateRouteOrder(depotOrder({ load, waitTicks: load === 'wait' ? 40 : 0 }));
      expect(errors.join(' ')).toContain('depot orders cannot be combined with load rules.');
    }
    expect(validateRouteOrder(depotOrder({ waitTicks: 3 })).join(' ')).toContain(
      'depot orders cannot use wait ticks.',
    );
    expect(validateRouteOrder(depotOrder({ cargoId: 'grain' })).join(' ')).toContain(
      'depot orders cannot use a cargo filter.',
    );
    expect(validateRouteOrder(depotOrder({ target: 'waypoint' })).join(' ')).toContain(
      'target must be stop or depot.',
    );

    const plan = createRoutePlan({
      id: 11,
      name: 'Stop run',
      transport: 'truck',
      orders: [{ id: 1, stopId: 1, tile: { x: 1, y: 1 }, load: 'noLoad' }],
    });
    const badAdd = addPlanOrder(
      plan,
      { stopId: 77, tile: depotTile, target: 'depot', load: 'load' },
      undefined,
      () => 2,
    );
    expect(badAdd.ok).toBe(false);
    if (!badAdd.ok) expect(badAdd.errors.join(' ')).toContain('depot orders cannot be combined with load rules.');

    expect(() =>
      createRoutePlan(
        {
          id: 12,
          name: 'Bad depot',
          transport: 'truck',
          orders: [{ id: 1, stopId: 77, tile: depotTile, target: 'depot', load: 'load' }],
        },
      ),
    ).toThrow('depot orders cannot be combined with load rules.');

    const converted = updatePlanOrder(plan, 0, { target: 'depot', waitTicks: 0 });
    expect(converted.ok).toBe(true);
    if (converted.ok) expect(converted.plan.orders[0]).toMatchObject({ target: 'depot', load: 'noLoad' });
    const badUpdate = updatePlanOrder(plan, 0, { target: 'depot', load: 'full' });
    expect(badUpdate.ok).toBe(false);
    if (!badUpdate.ok) expect(badUpdate.errors.join(' ')).toContain('depot orders cannot be combined with load rules.');
  });

  test('copy and JSON save round-trip keep the depot order', () => {
    const route: Route = {
      id: 13,
      name: 'Depot line',
      transport: 'truck',
      groupId: null,
      orders: [depotOrder()],
    };
    const saved = JSON.parse(JSON.stringify({ routes: [route] })) as { routes: unknown[] };
    expect(validateRoutePlan(saved.routes[0])).toEqual({ ok: true, errors: [] });
    const loaded = getRoutePlan(saved.routes[0]);
    expect(loaded.orders[0]).toEqual(route.orders[0]);
    expect(loaded.orders[0]?.target).toBe('depot');
    expect(loaded.orders[0]?.load).toBe('noLoad');

    const copy = copyRouteOrder(route.orders[0]);
    expect(copy).toEqual(route.orders[0]);
    expect(copy).not.toBe(route.orders[0]);
    expect(copy.target).toBe('depot');
    expect(copy.tile).not.toBe(route.orders[0].tile);
  });
});

describe('source purity', () => {
  test('rules module is plain TypeScript with no Three.js or render imports', () => {
    const source = readFileSync(new URL('../../../src/sim/fleet/orders.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/from\s+['"]three/);
    expect(source).not.toMatch(/import\s*\(\s*['"]three/);
    expect(source).not.toMatch(/from\s+['"][^'"]*\/render\//);
  });
});
