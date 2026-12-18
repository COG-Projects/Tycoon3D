import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  TOWN_GROWTH_POINTS_PER_BUILDING,
  TownInfoPanel,
  buildTownInfoView,
  createTownInfoPanel,
} from '../../src/ui/panels/townInfo';
import type { GameState, TownState } from '../../src/sim/types';
import type { GameStateWithTownGrowth } from '../../src/sim/towns/growth';
import type { GameStateWithTownDemand, TownDemandState } from '../../src/sim/towns/demand';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

// --- Minimal DOM fakes ---

class FakeElement {
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;

  constructor(readonly tagName: string) {}

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }
}

let previousDocument: unknown;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = new FakeDocument();
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
});

function walk(root: FakeElement, visit: (node: FakeElement) => void): void {
  visit(root);
  for (const child of root.children) walk(child, visit);
}

function byClass(root: FakeElement, className: string): FakeElement[] {
  const out: FakeElement[] = [];
  walk(root, (node) => {
    if (node.className.split(/\s+/).includes(className)) out.push(node);
  });
  return out;
}

function one(root: FakeElement, className: string): FakeElement {
  const found = byClass(root, className);
  expect(found.length).toBe(1);
  return found[0]!;
}

function fieldValue(root: FakeElement, key: string): string {
  const rows = byClass(root, `town-info-row-${key}`);
  expect(rows.length).toBe(1);
  const values = byClass(rows[0]!, 'town-info-row-value');
  expect(values.length).toBe(1);
  return values[0]!.textContent;
}

// --- Fixtures ---

function makeTown(overrides: Partial<TownState> = {}): TownState {
  return {
    id: 1,
    name: 'Alden',
    kind: 'town',
    tile: { x: 10, y: 12 },
    buildings: [
      { tile: { x: 10, y: 12 }, variant: 0, floors: 2, rotation: 0 },
      { tile: { x: 11, y: 12 }, variant: 1, floors: 3, rotation: 0 },
      { tile: { x: 12, y: 12 }, variant: 2, floors: 1, rotation: 1 },
    ],
    ...overrides,
  };
}

function makeState(towns: TownState[] = [makeTown()]): GameState {
  return {
    version: 12,
    seed: 1,
    mapSize: 32,
    heights: [],
    roads: [],
    money: 1000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 10,
    industries: [],
    towns,
    depots: [],
    stations: [],
    truck: null,
  } as unknown as GameState;
}

function snapshot(state: GameState): string {
  return JSON.stringify(state);
}

// --- Tests ---

describe('UI-023 town info view', () => {
  test('shows name, kind, buildings and growth for a selected town', () => {
    const state: GameStateWithTownGrowth = {
      ...makeState(),
      townGrowth: {
        version: 1,
        towns: {
          '1': {
            townId: 1,
            supply: { delivered: { food: 4 }, byCategory: { food: 4, goods: 0, fuel: 0, mail: 0 }, growthPoints: 11 },
            spentGrowthPoints: 8,
            buildingsAdded: 1,
          },
        },
      },
    };
    const view = buildTownInfoView(state, 1);
    expect(view).not.toBeNull();
    expect(view!.name).toBe('Alden');
    expect(view!.kind).toBe('town');
    expect(view!.kindLabel).toBe('Town');
    expect(view!.buildingCount).toBe(3);
    expect(view!.targetBuildings).toBe(16);
    expect(view!.maxFloors).toBe(3);
    expect(view!.totalFloors).toBe(6);
    expect(view!.buildingsSummary).toBe('3 buildings of 16 for a town');
    expect(view!.growth.earnedPoints).toBe(11);
    expect(view!.growth.spentPoints).toBe(8);
    expect(view!.growth.availablePoints).toBe(3);
    expect(view!.growth.pointsPerBuilding).toBe(TOWN_GROWTH_POINTS_PER_BUILDING);
    expect(view!.growth.pointsToNextBuilding).toBe(5);
    expect(view!.growth.buildingsAdded).toBe(1);
    expect(view!.growth.canGrow).toBe(false);
    expect(view!.growth.remainingToTarget).toBe(13);
    expect(view!.growth.summary).toContain('3 points available');
    expect(view!.growth.summary).toContain('8 per building');
  });

  test('reports ready to grow when unspent points reach the threshold', () => {
    const state: GameStateWithTownGrowth = {
      ...makeState(),
      townGrowth: {
        version: 1,
        towns: {
          '1': {
            townId: 1,
            supply: { delivered: {}, byCategory: { food: 0, goods: 0, fuel: 0, mail: 0 }, growthPoints: 16 },
            spentGrowthPoints: 8,
            buildingsAdded: 1,
          },
        },
      },
    };
    const view = buildTownInfoView(state, 1)!;
    expect(view.growth.availablePoints).toBe(8);
    expect(view.growth.canGrow).toBe(true);
    expect(view.growth.pointsToNextBuilding).toBe(0);
  });

  test('uses zero growth values when growth state is missing or malformed', () => {
    const state = makeState();
    const view = buildTownInfoView(state, 1)!;
    expect(view.growth.earnedPoints).toBe(0);
    expect(view.growth.spentPoints).toBe(0);
    expect(view.growth.availablePoints).toBe(0);
    expect(view.growth.buildingsAdded).toBe(0);
    expect(view.growth.canGrow).toBe(false);
    expect(view.growth.pointsToNextBuilding).toBe(TOWN_GROWTH_POINTS_PER_BUILDING);

    const bad = { ...makeState(), townGrowth: { version: 1, towns: { '1': { supply: 'bad', spentGrowthPoints: -5 } } } } as unknown as GameState;
    const badView = buildTownInfoView(bad, 1)!;
    expect(badView.growth.earnedPoints).toBe(0);
    expect(badView.growth.spentPoints).toBe(0);
    expect(badView.growth.availablePoints).toBe(0);
  });

  test('reads town demand stock and deliveries without creating state', () => {
    const demand: TownDemandState = {
      version: 1,
      towns: {
        '1': {
          townId: 1,
          ticksIntoDay: 0,
          stock: { food: 5, goods: 2, fuel: 0, mail: 1 },
          delivered: { food: 7, goods: 2, fuel: 1, mail: 1 },
          consumed: { food: 2, goods: 0, fuel: 1, mail: 0 },
          shortage: { food: 0, goods: 1, fuel: 0, mail: 0 },
          deliveredByCargo: {},
          settledDays: 3,
          fullDays: 2,
          partialDays: 1,
          shortageDays: 0,
          lastDayDemand: 4,
          lastDayShortage: 1,
          lastSatisfaction: 0.75,
        },
      },
    };
    const state: GameStateWithTownDemand = { ...makeState(), townDemand: demand };
    const view = buildTownInfoView(state, 1)!;
    expect(view.demand.stock).toEqual({ food: 5, goods: 2, fuel: 0, mail: 1 });
    expect(view.demand.totalStock).toBe(8);
    expect(view.demand.totalDelivered).toBe(11);
    expect(view.demand.totalShortage).toBe(1);
    expect(view.demand.settledDays).toBe(3);

    const noDemand = makeState();
    const bareView = buildTownInfoView(noDemand, 1)!;
    expect(bareView.demand.totalStock).toBe(0);
    expect('townDemand' in noDemand).toBe(false);
  });

  test('handles unknown town id, invalid ids and malformed states', () => {
    const state = makeState();
    expect(buildTownInfoView(state, 99)).toBeNull();
    expect(() => buildTownInfoView(state, 0)).toThrow(TypeError);
    expect(() => buildTownInfoView(state, 1.5)).toThrow(TypeError);
    expect(() => buildTownInfoView({} as GameState, 1)).toThrow(TypeError);
  });

  test('builds a view for every town kind and handles unknown kinds and empty buildings', () => {
    const state = makeState([
      makeTown({ id: 1, name: 'Village A', kind: 'village', buildings: [], tile: { x: 1, y: 2 } }),
      makeTown({ id: 2, name: 'City B', kind: 'city' }),
    ]);
    const village = buildTownInfoView(state, 1)!;
    expect(village.kindLabel).toBe('Village');
    expect(village.buildingCount).toBe(0);
    expect(village.targetBuildings).toBe(7);
    expect(village.maxFloors).toBe(0);
    expect(village.buildingsSummary).toBe('0 buildings of 7 for a village');

    const city = buildTownInfoView(state, 2)!;
    expect(city.kindLabel).toBe('City');
    expect(city.targetBuildings).toBe(32);
  });

  test('never writes to the simulation state', () => {
    const state: GameStateWithTownGrowth & GameStateWithTownDemand = {
      ...makeState(),
      townGrowth: {
        version: 1,
        towns: {
          '1': {
            townId: 1,
            supply: { delivered: { food: 1 }, byCategory: { food: 1, goods: 0, fuel: 0, mail: 0 }, growthPoints: 4 },
            spentGrowthPoints: 0,
            buildingsAdded: 0,
          },
        },
      },
    };
    const before = snapshot(state);
    const root = new FakeElement('DIV');
    const panel = createTownInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, townId: 1 });
    panel.update({ state, townId: 99 });
    panel.update({ state, townId: null });
    expect(snapshot(state)).toBe(before);
    expect('townDemand' in state).toBe(false);
    expect(Object.keys(state.townGrowth!.towns)).toEqual(['1']);
  });

  test('source stays pure: no Three.js imports and no growth/demand helpers that create state', () => {
    const src = read('../../src/ui/panels/townInfo.ts');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/from ['"]three['"]/);
    expect(code).not.toMatch(/getTownGrowth(Progress)?\s*\(/);
    expect(code).not.toMatch(/getTownDemand(Progress)?\s*\(/);
    expect(code).not.toMatch(/getTownRating(Progress)?\s*\(/);
    expect(code).not.toMatch(/\.push\s*\(|\.splice\s*\(|\.sort\s*\(/);
  });
});

describe('UI-023 town info panel DOM', () => {
  test('renders name, kind, buildings and growth rows', () => {
    const state: GameStateWithTownGrowth = {
      ...makeState(),
      townGrowth: {
        version: 1,
        towns: {
          '1': {
            townId: 1,
            supply: { delivered: {}, byCategory: { food: 0, goods: 0, fuel: 0, mail: 0 }, growthPoints: 11 },
            spentGrowthPoints: 8,
            buildingsAdded: 1,
          },
        },
      },
    };
    const root = new FakeElement('DIV');
    const panel = new TownInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    expect(one(root, 'town-info-empty').textContent).toBe('Select a town to see its details.');

    panel.update({ state, townId: 1 });
    const rootEl = one(root, 'town-info');
    expect(rootEl.dataset.townId).toBe('1');
    expect(rootEl.dataset.kind).toBe('town');
    expect(rootEl.dataset.hasTown).toBe('true');
    expect(one(root, 'town-info-title').textContent).toBe('Alden');
    expect(one(root, 'town-info-kind-label').textContent).toBe('Town');
    expect(fieldValue(root, 'buildings')).toBe('3 buildings of 16 for a town');
    expect(fieldValue(root, 'growth')).toContain('3 points available');
    expect(fieldValue(root, 'growth')).toContain('8 per building');
    expect(fieldValue(root, 'next-building')).toBe('Needs 5 points');
    expect(fieldValue(root, 'center')).toBe('10, 12');
    expect(fieldValue(root, 'height')).toBe('Tallest 3 floors · 6 floors in total');
    expect(one(root, 'town-info-demand-stock').textContent).toBe('Stock: food 0 · goods 0 · fuel 0 · mail 0');
    expect(panel.getView()!.name).toBe('Alden');
    expect(panel.getMessage()).toBeNull();
  });

  test('shows ready-to-grow and unknown-town messages', () => {
    const state: GameStateWithTownGrowth = {
      ...makeState(),
      townGrowth: {
        version: 1,
        towns: {
          '1': {
            townId: 1,
            supply: { delivered: {}, byCategory: { food: 0, goods: 0, fuel: 0, mail: 0 }, growthPoints: 16 },
            spentGrowthPoints: 8,
            buildingsAdded: 1,
          },
        },
      },
    };
    const root = new FakeElement('DIV');
    const panel = createTownInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, townId: 1 });
    expect(fieldValue(root, 'next-building')).toBe('Ready to grow');

    panel.update({ state, townId: 42 });
    expect(one(root, 'town-info').dataset.hasTown).toBe('false');
    expect(one(root, 'town-info-message').textContent).toBe('Town 42 was not found.');
    expect(panel.getView()).toBeNull();
    expect(panel.getMessage()!.kind).toBe('info');

    panel.update({ state, townId: null });
    expect(one(root, 'town-info-empty').textContent).toBe('Select a town to see its details.');
  });

  test('remounts cleanly and unmount removes content', () => {
    const state = makeState();
    const root = new FakeElement('DIV');
    const panel = createTownInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, townId: 1 });
    panel.mount(root as unknown as HTMLElement);
    expect(byClass(root, 'town-info').length).toBe(1);
    panel.unmount();
    expect(root.children.length).toBe(0);
    expect(() => panel.mount(null as unknown as HTMLElement)).toThrow(TypeError);
  });
});
