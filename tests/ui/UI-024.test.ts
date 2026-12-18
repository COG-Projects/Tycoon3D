import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  IndustryInfoPanel,
  buildIndustryInfoView,
  createIndustryInfoPanel,
} from '../../src/ui/panels/industryInfo';
import { getIndustry, getRecipe } from '../../src/data/industries/catalog';
import type { GameState, IndustryState } from '../../src/sim/types';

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
  const rows = byClass(root, `industry-info-row-${key}`);
  expect(rows.length).toBe(1);
  const values = byClass(rows[0]!, 'industry-info-row-value');
  expect(values.length).toBe(1);
  return values[0]!.textContent;
}

// --- Fixtures ---

function makeIndustry(overrides: Partial<IndustryState> = {}): IndustryState {
  return {
    id: 1,
    typeId: 'farm',
    tile: { x: 3, y: 4 },
    rotation: 0,
    tiles: [
      { x: 3, y: 4 },
      { x: 4, y: 4 },
    ],
    stock: 6,
    inputStock: 0,
    ...overrides,
  };
}

function makeState(industries: IndustryState[] = [makeIndustry()]): GameState {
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
    industries,
    towns: [],
    depots: [],
    stations: [],
    truck: null,
    recipes: {},
    consumerDemand: {},
  } as unknown as GameState;
}

function snapshot(state: GameState): string {
  return JSON.stringify(state);
}

// --- Tests ---

describe('UI-024 industry info view', () => {
  test('shows type, inputs, outputs and stock for a producer', () => {
    const state = makeState();
    const view = buildIndustryInfoView(state, 1)!;
    const def = getIndustry('farm');
    const recipe = getRecipe(def.recipeIds[0]!);
    expect(view.typeName).toBe(def.name);
    expect(view.kind).toBe('producer');
    expect(view.kindLabel).toBe('Producer');
    expect(view.tile).toEqual({ x: 3, y: 4 });
    expect(view.tileCount).toBe(2);
    expect(view.inputs).toEqual([]);
    expect(view.inputSummary).toBe('No inputs');
    expect(view.outputs.length).toBe(1);
    expect(view.outputs[0]!.perDay).toBe(recipe.outputs[0]!.amount * recipe.batchesPerDay);
    expect(view.demand.inputs).toEqual([]);
    expect(view.demand.outputs).toEqual(view.outputs);
    expect(view.demand.consumer).toBeNull();
    expect(view.demand.summary).toContain('needs no input');
    expect(view.outputStock).toBe(6);
    const line = view.stockLines.find((entry) => entry.role === 'output')!;
    expect(line.amount).toBe(6);
    expect(line.cap).toBe(10);
    expect(view.stockSummary).toContain(`6/10`);
    expect(view.kindSummary).toBe('Producer · 2 tiles');
  });

  test('shows inputs for a processor', () => {
    const state = makeState([makeIndustry({ id: 2, typeId: 'mill', stock: 2, inputStock: 7 })]);
    const view = buildIndustryInfoView(state, 2)!;
    const def = getIndustry('mill');
    const recipe = getRecipe(def.recipeIds[0]!);
    expect(view.typeName).toBe(def.name);
    expect(view.kind).toBe('processor');
    expect(view.kindLabel).toBe('Processor');
    expect(view.inputs.length).toBe(1);
    expect(view.inputs[0]!.cargoId).toBe(recipe.inputs[0]!.cargoId);
    expect(view.inputs[0]!.perDay).toBe(recipe.inputs[0]!.amount * recipe.batchesPerDay);
    expect(view.outputs.length).toBe(1);
    expect(view.inputSummary).toContain('/day');
    expect(view.outputSummary).toContain('/day');
    expect(view.demand.summary).toContain('Needs');
    expect(view.demand.summary).toContain('makes');
    const inputLine = view.stockLines.find((entry) => entry.role === 'input')!;
    const outputLine = view.stockLines.find((entry) => entry.role === 'output')!;
    expect(inputLine.amount).toBe(7);
    expect(inputLine.cap).toBe(10);
    expect(outputLine.amount).toBe(2);
    expect(outputLine.cap).toBe(10);
  });

  test('prefers runtime recipe stock over legacy stock fields', () => {
    const state = makeState([makeIndustry({ id: 2, typeId: 'mill', stock: 99, inputStock: 99 })]);
    state.recipes = {
      mill: {
        industryId: 'mill',
        stock: { grain: 4, flour: 5 },
        progress: {},
      },
    } as unknown as GameState['recipes'];
    const view = buildIndustryInfoView(state, 2)!;
    const inputLine = view.stockLines.find((entry) => entry.role === 'input')!;
    const outputLine = view.stockLines.find((entry) => entry.role === 'output')!;
    expect(inputLine.amount).toBe(4);
    expect(outputLine.amount).toBe(5);
    expect(view.outputStock).toBe(9);
    expect(view.stockSummary).toContain('4/10');
    expect(view.stockSummary).toContain('5/10');
  });

  test('shows consumer demand from the state', () => {
    const state = makeState([makeIndustry({ id: 3, typeId: 'market', stock: 0, inputStock: 0 })]);
    state.consumerDemand = {
      market: {
        industryId: 'market',
        stock: { bread: 3, goods: 1 },
        progress: {},
        consumed: { bread: 8, goods: 2 },
        delivered: { bread: 11, goods: 3 },
        demanded: { bread: 20, goods: 5 },
      },
    } as unknown as GameState['consumerDemand'];
    const view = buildIndustryInfoView(state, 3)!;
    const def = getIndustry('market');
    expect(def.kind).toBe('consumer');
    expect(view.kindLabel).toBe('Consumer');
    expect(view.demand.consumer).not.toBeNull();
    expect(view.demand.consumer!.totalStock).toBe(4);
    expect(view.demand.consumer!.totalDelivered).toBe(14);
    expect(view.demand.consumer!.totalConsumed).toBe(10);
    expect(view.outputs).toEqual([]);
    expect(view.outputs[0]).toBeUndefined();
    expect(view.inputs.length).toBeGreaterThan(0);
    expect(view.demand.summary).toContain('Buys');
    expect(view.demand.summary).toContain('14 units delivered');
    expect(view.demand.summary).toContain('10 units sold');
    expect(view.stockLines.every((line) => line.role === 'consumer' || line.role === 'input')).toBe(true);
    expect(view.stockLines.find((line) => line.cargoId === 'bread')!.amount).toBe(3);
  });

  test('handles consumer without demand state and producer with missing runtime maps', () => {
    const state = makeState([makeIndustry({ id: 3, typeId: 'market' })]);
    (state as unknown as { consumerDemand?: unknown }).consumerDemand = undefined;
    (state as unknown as { recipes?: unknown }).recipes = undefined;
    const view = buildIndustryInfoView(state, 3)!;
    expect(view.demand.consumer).toBeNull();
    expect(view.demand.summary).toContain('Buys');
    expect(view.stockLines.some((line) => line.amount === 0)).toBe(true);
  });

  test('handles unknown industry ids, invalid ids, malformed states and unknown types', () => {
    const state = makeState();
    expect(buildIndustryInfoView(state, 99)).toBeNull();
    expect(() => buildIndustryInfoView(state, 0)).toThrow(TypeError);
    expect(() => buildIndustryInfoView(state, 1.5)).toThrow(TypeError);
    expect(() => buildIndustryInfoView({} as GameState, 1)).toThrow(TypeError);

    const unknownType = makeState([makeIndustry({ id: 5, typeId: 'not_a_type', stock: 'bad' as unknown as number })]);
    const view = buildIndustryInfoView(unknownType, 5)!;
    expect(view.typeName).toBe('not_a_type');
    expect(view.kind).toBe('unknown');
    expect(view.kindLabel).toBe('Industry');
    expect(view.inputs).toEqual([]);
    expect(view.outputs).toEqual([]);
    expect(view.stockSummary).toBe('No stock');
    expect(view.outputStock).toBe(0);
  });

  test('never writes to the simulation state', () => {
    const state = makeState([
      makeIndustry({ id: 1, typeId: 'farm' }),
      makeIndustry({ id: 3, typeId: 'market' }),
    ]);
    const before = snapshot(state);
    const root = new FakeElement('DIV');
    const panel = createIndustryInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, industryId: 1 });
    panel.update({ state, industryId: 3 });
    panel.update({ state, industryId: 99 });
    panel.update({ state, industryId: null });
    expect(snapshot(state)).toBe(before);
  });

  test('source stays pure: no Three.js imports and no runtime mutation helpers', () => {
    const src = read('../../src/ui/panels/industryInfo.ts');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/from ['"]three['"]/);
    expect(code).not.toMatch(/createProductionWorld|tickRecipeState|tickConsumerDemand|deliverCargoToIndustry|takeIndustryStock/);
  });
});

describe('UI-024 industry info panel DOM', () => {
  test('renders type, inputs, outputs, stock and demand rows', () => {
    const state = makeState([makeIndustry({ id: 2, typeId: 'mill', stock: 2, inputStock: 7 })]);
    const root = new FakeElement('DIV');
    const panel = new IndustryInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    expect(one(root, 'industry-info-empty').textContent).toBe('Select an industry to see its details.');

    panel.update({ state, industryId: 2 });
    const rootEl = one(root, 'industry-info');
    expect(rootEl.dataset.industryId).toBe('2');
    expect(rootEl.dataset.kind).toBe('processor');
    expect(rootEl.dataset.typeId).toBe('mill');
    expect(one(root, 'industry-info-title').textContent).toBe(getIndustry('mill').name);
    expect(one(root, 'industry-info-kind-label').textContent).toBe('Processor · 2 tiles');
    expect(fieldValue(root, 'inputs')).toContain('/day');
    expect(fieldValue(root, 'outputs')).toContain('/day');
    expect(fieldValue(root, 'stock')).toContain('7/10');
    expect(fieldValue(root, 'stock')).toContain('2/10');
    expect(fieldValue(root, 'demand')).toContain('Needs');
    expect(fieldValue(root, 'location')).toBe('3, 4');
    expect(byClass(root, 'industry-info-stock-line').length).toBe(2);
    expect(panel.getView()!.industryId).toBe(2);
    expect(panel.getMessage()).toBeNull();
  });

  test('renders consumer delivered and sold lines', () => {
    const state = makeState([makeIndustry({ id: 3, typeId: 'market' })]);
    state.consumerDemand = {
      market: {
        industryId: 'market',
        stock: { bread: 2 },
        progress: {},
        consumed: { bread: 4 },
        delivered: { bread: 6 },
        demanded: {},
      },
    } as unknown as GameState['consumerDemand'];
    const root = new FakeElement('DIV');
    const panel = createIndustryInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, industryId: 3 });
    expect(one(root, 'industry-info-consumer-delivered').textContent).toBe('Delivered 6 units');
    expect(one(root, 'industry-info-consumer-consumed').textContent).toBe('Sold 4 units');
  });

  test('shows unknown-industry message and empty state', () => {
    const state = makeState();
    const root = new FakeElement('DIV');
    const panel = createIndustryInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, industryId: 42 });
    expect(one(root, 'industry-info').dataset.hasIndustry).toBe('false');
    expect(one(root, 'industry-info-message').textContent).toBe('Industry 42 was not found.');
    expect(panel.getView()).toBeNull();
    expect(panel.getMessage()!.kind).toBe('info');

    panel.update({ state, industryId: null });
    expect(one(root, 'industry-info-empty').textContent).toBe('Select an industry to see its details.');
  });

  test('remounts cleanly and unmount removes content', () => {
    const state = makeState();
    const root = new FakeElement('DIV');
    const panel = createIndustryInfoPanel();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, industryId: 1 });
    panel.mount(root as unknown as HTMLElement);
    expect(byClass(root, 'industry-info').length).toBe(1);
    panel.unmount();
    expect(root.children.length).toBe(0);
    expect(() => panel.mount(null as unknown as HTMLElement)).toThrow(TypeError);
  });
});
