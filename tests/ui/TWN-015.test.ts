import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COSTS } from '../../src/data/costs';
import { fundTownBuildings, plantTrees } from '../../src/sim/towns/authority';
import { recordTownServiceVisits, townRatingView } from '../../src/sim/towns/rating';
import type { GameState, TownState } from '../../src/sim/types';
import { buildTownInfoView, TownInfoPanel } from '../../src/ui/panels/townInfo';
import { SelectionController } from '../../src/ui/panels/selection';
import type { Simulation } from '../../src/sim/simulation';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const readMainWithWiring = (): string =>
  [
    '../../src/main.ts',
    '../../src/app/wiring/hudPanels.ts',
    '../../src/app/wiring/inputTools.ts',
    '../../src/app/wiring/buildTools.ts',
    '../../src/app/wiring/settingsCamera.ts',
    '../../src/app/wiring/saveMenu.ts',
    '../../src/app/wiring/frameGlue.ts',
  ]
    .map((rel) => fileURLToPath(new URL(rel, import.meta.url)))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n'))
    .join('\n');

class FakeElement {
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  disabled = false;
  type = '';
  listeners = new Map<string, Array<() => void>>();
  style: Record<string, string> = {};
  id = '';
  ownerDocument: unknown = null;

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

  addEventListener(type: string, handler: () => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  click(): void {
    if (this.disabled) return;
    for (const handler of this.listeners.get('click') ?? []) handler();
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

function allText(root: FakeElement): string {
  let text = root.textContent;
  for (const child of root.children) text += `\n${allText(child)}`;
  return text;
}

function makeTown(): TownState {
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
  };
}

function makeState(towns: TownState[] = [makeTown()]): GameState {
  return {
    version: 12,
    seed: 1,
    mapSize: 32,
    heights: [],
    roads: [],
    money: 5_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 10,
    industries: [],
    towns,
    depots: [],
    stations: [],
    truck: null,
    ledger: [],
    recipes: {},
    consumerDemand: {},
    unlocks: {},
  } as unknown as GameState;
}

describe('TWN-015 town info rating, authority and action buttons', () => {
  test('builds a pure town info view with rating, authority and funded days', () => {
    const state = makeState();
    const fresh = buildTownInfoView(state, 1)!;
    expect(fresh.rating.rating).toBe(30);
    expect(fresh.rating.label).toBe('poor');
    expect(fresh.rating.labelText).toBe('Poor');
    expect(fresh.rating.visitsInWindow).toBe(0);
    expect(fresh.rating.growthPointsPerBuilding).toBe(9);
    expect(fresh.authority.authorityRating).toBe(500);
    expect(fresh.authority.fundBuildingsDays).toBe(0);
    expect(fresh.authority.fundBuildingsActive).toBe(false);
    expect(fresh.authority.canBuildStation).toBe(true);
    expect('townRating' in state).toBe(false);
    expect('townAuthority' in state).toBe(false);
    expect('townDemand' in state).toBe(false);

    recordTownServiceVisits(
      state,
      1,
      Array.from({ length: 8 }, (_, tick) => ({ tick, reliability: 1 })),
    );
    const beforeActions = buildTownInfoView(state, 1)!;
    expect(beforeActions.rating.rating).toBe(100);
    expect(beforeActions.rating.labelText).toBe('Excellent');
    expect('townDemand' in state).toBe(false);

    expect(plantTrees(state, 1).ok).toBe(true);
    expect(fundTownBuildings(state, 1).ok).toBe(true);
    const funded = buildTownInfoView(state, 1)!;
    const ratingView = townRatingView(state, 1);
    expect(funded.rating.rating).toBe(ratingView.rating);
    expect(funded.rating.growthFactor).toBeCloseTo(ratingView.growthFactor, 10);
    expect(funded.rating.growthPointsPerBuilding).toBe(ratingView.growthPointsPerBuilding);
    expect(funded.rating.growthPointsPerBuilding).toBe(3);
    expect(funded.authority.authorityRating).toBe(507);
    expect(funded.authority.fundBuildingsDays).toBe(90);
    expect(funded.authority.fundBuildingsActive).toBe(true);
    expect(state.money).toBe(5_000 - COSTS.plantTrees - COSTS.fundTownBuildings);
  });

  test('renders rating, authority and funded rows and calls the town action callbacks', () => {
    const state = makeState();
    const calls: Array<{ action: string; townId: number }> = [];
    const panel = new TownInfoPanel({
      onPlantTrees: (townId) => {
        calls.push({ action: 'plant-trees', townId });
        return plantTrees(state, townId);
      },
      onFundBuildings: (townId) => {
        calls.push({ action: 'fund-buildings', townId });
        return fundTownBuildings(state, townId);
      },
    });
    const root = new FakeElement('DIV');
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, townId: 1 });

    expect(allText(root)).toContain('Local rating');
    expect(allText(root)).toContain('Authority rating');
    expect(allText(root)).toContain('Funded days');
    expect(fieldValue(root, 'rating')).toBe('Poor (30)');
    expect(fieldValue(root, 'authority')).toBe('500');
    expect(fieldValue(root, 'funded')).toBe('0 days');

    const plantButton = one(root, 'town-info-action-plant-trees');
    expect(plantButton.textContent).toBe('Plant trees');
    expect(plantButton.dataset.action).toBe('plant-trees');
    expect(plantButton.dataset.townId).toBe('1');
    expect(plantButton.disabled).toBe(false);
    plantButton.click();
    expect(calls).toEqual([{ action: 'plant-trees', townId: 1 }]);
    expect(panel.getMessage()).toEqual({ kind: 'info', text: 'Trees planted.' });
    expect(fieldValue(root, 'authority')).toBe('507');
    expect(fieldValue(root, 'funded')).toBe('0 days');

    const fundButton = one(root, 'town-info-action-fund-buildings');
    expect(fundButton.textContent).toBe('Fund buildings');
    expect(fundButton.dataset.action).toBe('fund-buildings');
    expect(fundButton.dataset.townId).toBe('1');
    expect(fundButton.disabled).toBe(false);
    fundButton.click();
    expect(calls).toEqual([
      { action: 'plant-trees', townId: 1 },
      { action: 'fund-buildings', townId: 1 },
    ]);
    expect(panel.getMessage()).toEqual({ kind: 'info', text: 'Buildings funded.' });
    expect(fieldValue(root, 'funded')).toBe('90 days');
    expect(panel.getView()!.authority.fundBuildingsActive).toBe(true);
  });

  test('shows a clean panel error when a town action fails for short money', () => {
    const state = makeState();
    state.money = COSTS.plantTrees - 1;
    const panel = new TownInfoPanel({
      onPlantTrees: (townId) => plantTrees(state, townId),
      onFundBuildings: (townId) => fundTownBuildings(state, townId),
    });
    const root = new FakeElement('DIV');
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state, townId: 1 });
    one(root, 'town-info-action-plant-trees').click();
    expect(panel.getMessage()!.kind).toBe('error');
    expect(panel.getMessage()!.text).toContain('Not enough money');
    expect(fieldValue(root, 'authority')).toBe('500');
    expect(state.money).toBe(COSTS.plantTrees - 1);
  });

  test('buttons are disabled without callbacks and the selection host passes action seam callbacks', () => {
    const state = makeState();
    const bare = new TownInfoPanel();
    const bareRoot = new FakeElement('DIV');
    bare.mount(bareRoot as unknown as HTMLElement);
    bare.update({ state, townId: 1 });
    expect(one(bareRoot, 'town-info-action-plant-trees').disabled).toBe(true);
    expect(one(bareRoot, 'town-info-action-fund-buildings').disabled).toBe(true);
    one(bareRoot, 'town-info-action-plant-trees').click();
    expect(bare.getMessage()).toBeNull();

    const calls: Array<{ action: string; townId: number }> = [];
    const selection = new SelectionController({
      sim: { state } as unknown as Simulation,
      actions: {
        plantTrees: (townId) => {
          calls.push({ action: 'plantTrees', townId });
          return { ok: true };
        },
        fundTownBuildings: (townId) => {
          calls.push({ action: 'fundTownBuildings', townId });
          return { ok: true };
        },
      },
    });
    const selectionRoot = new FakeElement('DIV');
    selection.townPanel.mount(selectionRoot as unknown as HTMLElement);
    selection.townPanel.update({ state, townId: 1 });
    one(selectionRoot, 'town-info-action-plant-trees').click();
    one(selectionRoot, 'town-info-action-fund-buildings').click();
    expect(calls).toEqual([
      { action: 'plantTrees', townId: 1 },
      { action: 'fundTownBuildings', townId: 1 },
    ]);
  });

  test('main wires the town panel buttons to the simulation action seam', () => {
    const main = readMainWithWiring();
    expect(main).toContain('townPanelActions: {');
    expect(main).toContain('actions.plantTrees(townId)');
    expect(main).toContain('actions.fundTownBuildings(townId)');
    expect(main).toContain('selection?.refresh()');
  });
});
