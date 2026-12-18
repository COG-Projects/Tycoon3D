import { describe, expect, test } from 'bun:test';

import { getIndustry } from '../../src/data/industries/catalog';
import {
  INDUSTRY_EVENT_SAVE_VERSION,
  advanceIndustryEvents,
  applyIndustryEvent,
  changeIndustryRecipes,
  closeIndustry,
  createIndustryEventWorld,
  expandIndustry,
  industryEventNotices,
  loadIndustryEvents,
  openIndustry,
  saveIndustryEvents,
  shrinkIndustry,
  type IndustryEventSeed,
} from '../../src/sim/cargo/events';

describe('CRG-006 industry events', () => {
  const seed: IndustryEventSeed = {
    id: 'farm-1',
    typeId: 'farm',
    stock: { grain: 2 },
    inputStock: {},
    outputCap: 10,
    inputCap: 4,
    catchmentRadius: 4,
  };

  test('expand grows stores and catchment and emits a notice', () => {
    const world = createIndustryEventWorld([seed], { seed: 1, day: 3 });
    const beforeCap = world.industries[0]!.outputCap;
    const beforeCatchment = world.industries[0]!.catchmentRadius;
    const notice = expandIndustry(world, 'farm-1');
    expect(notice.kind).toBe('expand');
    expect(notice.atDay).toBe(3);
    expect(world.industries[0]!.outputCap).toBeGreaterThan(beforeCap);
    expect(world.industries[0]!.catchmentRadius).toBe(beforeCatchment + 1);
    expect(industryEventNotices(world)).toHaveLength(1);
  });

  test('shrink reduces stores, trims stock and catchment', () => {
    const world = createIndustryEventWorld([{ ...seed, stock: { grain: 10 }, outputCap: 10 }], { day: 2 });
    const beforeCap = world.industries[0]!.outputCap;
    const beforeCatchment = world.industries[0]!.catchmentRadius;
    shrinkIndustry(world, 'farm-1');
    expect(world.industries[0]!.outputCap).toBeLessThan(beforeCap);
    expect(world.industries[0]!.catchmentRadius).toBeLessThanOrEqual(beforeCatchment);
    expect(world.industries[0]!.stock.grain).toBeLessThanOrEqual(world.industries[0]!.outputCap);
  });

  test('open and close change availability and stock', () => {
    const world = createIndustryEventWorld([seed], { day: 1 });
    const opened = openIndustry(world, {
      id: 'mill-1',
      typeId: 'mill',
      stock: {},
      outputCap: 5,
      inputCap: 5,
      catchmentRadius: 4,
    });
    expect(opened.kind).toBe('open');
    expect(world.industries.map((industry) => industry.id)).toContain('mill-1');

    const closedNotice = closeIndustry(world, 'farm-1');
    expect(closedNotice.kind).toBe('close');
    const closed = world.industries.find((industry) => industry.id === 'farm-1')!;
    expect(closed.open).toBe(false);
    expect(Object.keys(closed.stock)).toHaveLength(0);
  });

  test('recipe changes update the industry recipe list', () => {
    const world = createIndustryEventWorld([seed], { day: 4 });
    const notice = changeIndustryRecipes(world, 'farm-1', ['grow_grain']);
    expect(notice.kind).toBe('recipes');
    expect(world.industries[0]!.recipeIds).toEqual(['grow_grain']);
  });

  test('applyIndustryEvent dispatches all kinds', () => {
    const world = createIndustryEventWorld([seed], { day: 5 });
    const expandNotice = applyIndustryEvent(world, { kind: 'expand', industryId: 'farm-1' });
    expect(expandNotice.kind).toBe('expand');
    const closeNotice = applyIndustryEvent(world, { kind: 'close', industryId: 'farm-1' });
    expect(closeNotice.kind).toBe('close');
  });

  test('advancement is deterministic and emits notices', () => {
    const a = createIndustryEventWorld([{ ...seed, stock: { grain: 10 }, outputCap: 10 }], { seed: 7, day: 0 });
    const b = createIndustryEventWorld([{ ...seed, stock: { grain: 10 }, outputCap: 10 }], { seed: 7, day: 0 });
    const noticesA = advanceIndustryEvents(a, 14);
    const noticesB = advanceIndustryEvents(b, 14);
    expect(noticesA.map((notice) => notice.kind)).toEqual(noticesB.map((notice) => notice.kind));
    expect(a.day).toBe(14);
    expect(a.notices.length).toBeGreaterThan(0);
  });

  test('save and load round-trip preserves events state', () => {
    const world = createIndustryEventWorld([seed], { seed: 9, day: 6 });
    expandIndustry(world, 'farm-1');
    const saved = saveIndustryEvents(world);
    expect(saved.version).toBe(INDUSTRY_EVENT_SAVE_VERSION);
    const loaded = loadIndustryEvents(saved);
    expect(loaded.day).toBe(world.day);
    expect(loaded.industries).toEqual(world.industries);
    expect(loaded.notices).toEqual(world.notices);
    expect(loaded.rng).toEqual(world.rng);
  });

  test('catalog industry types remain valid', () => {
    const industry = getIndustry('farm');
    expect(industry.kind).toBe('producer');
  });
});
