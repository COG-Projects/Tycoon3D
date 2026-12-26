import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getLiveTruckView } from '../../src/sim/fleet/state';
import { Simulation } from '../../src/sim/simulation';
import type { GameState, TileCoord } from '../../src/sim/types';
import {
  TUTORIAL_STEPS,
  TUTORIAL_STORAGE_KEY,
  TutorialPanel,
  buildTutorialView,
  createTutorialPanel,
  hasAnyOrders,
  hasBoughtTruck,
  hasBuiltDepot,
  hasBuiltRoad,
  hasBuiltStop,
  hasFirstUnlock,
  readTutorialDismissed,
  type TutorialStorage,
} from '../../src/ui/panels/tutorial';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.el.className = [...new Set(tokens)].join(' ');
  }
  remove(...names: string[]): void {
    this.el.className = this.tokens().filter((name) => !names.includes(name)).join(' ');
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.contains(name) : !!force;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

class FakeElement {
  parent: FakeElement | null = null;
  className = '';
  textContent = '';
  title = '';
  type = '';
  disabled = false;
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: unknown) => void }> = [];
  readonly classList = new FakeClassList(this);
  readonly ownerDocument: FakeDocument;

  constructor(readonly tagName: string, doc: FakeDocument) {
    this.ownerDocument = doc;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  addEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn);
  }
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
  click(): void {
    if (this.disabled) return;
    const payload = { type: 'click', target: this };
    for (const listener of [...this.listeners]) {
      if (listener.type === 'click') listener.fn(payload);
    }
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase(), this);
  }
}

function makeRoot(): { doc: FakeDocument; root: FakeElement } {
  const doc = new FakeDocument();
  return { doc, root: doc.createElement('div') };
}

function walk(node: FakeElement, visit: (el: FakeElement) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

function find(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement | null {
  let found: FakeElement | null = null;
  walk(root, (el) => {
    if (found === null && predicate(el)) found = el;
  });
  return found;
}

function byClass(root: FakeElement, className: string): FakeElement | null {
  return find(root, (el) => el.classList.contains(className));
}

function allText(root: FakeElement): string {
  let text = root.textContent ?? '';
  for (const child of root.children) text += '\n' + allText(child);
  return text;
}

class MemoryStorage implements TutorialStorage {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function makeStorage(): MemoryStorage {
  return new MemoryStorage();
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function freeTiles(sim: Simulation, count: number): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (let y = 0; y < sim.size && tiles.length < count; y++) {
    for (let x = 0; x < sim.size && tiles.length < count; x++) {
      if (isFreeLand(sim, x, y)) tiles.push({ x, y });
    }
  }
  if (tiles.length < count) throw new Error('Not enough free land tiles.');
  return tiles;
}

function freshSim(): Simulation {
  const sim = Simulation.newGame(41);
  sim.state.truck = null;
  sim.state.vehicles = [];
  sim.state.routes = [];
  sim.state.groups = [];
  sim.state.stations = [];
  sim.state.depots = [];
  sim.state.roads = new Array<boolean>(sim.state.mapSize * sim.state.mapSize).fill(false);
  sim.state.unlocks = { unlockedTypeIds: [], milestones: {}, completedContracts: [] };
  return sim;
}

function firstTileWhere(sim: Simulation, check: (x: number, y: number) => boolean): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (check(x, y)) return { x, y };
    }
  }
  throw new Error('No valid tile found.');
}

function fullRouteOrder() {
  return {
    id: 9001,
    stopId: 1,
    tile: { x: 1, y: 1 },
    load: 'load' as const,
    status: 'active' as const,
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  };
}

describe('UI-011 tutorial steps and view builder', () => {
  test('defines the six onboarding steps in order with real shortcuts and guidance', () => {
    expect(TUTORIAL_STEPS.map((step) => step.id)).toEqual([
      'roads',
      'stops',
      'depot',
      'truck',
      'orders',
      'unlock',
    ]);
    for (const step of TUTORIAL_STEPS) {
      expect(step.title.length).toBeGreaterThan(3);
      expect(step.text.length).toBeGreaterThan(10);
      expect(step.hint.length).toBeGreaterThan(10);
      expect(step.shortcut.length).toBeGreaterThan(0);
    }
    const shortcuts = Object.fromEntries(TUTORIAL_STEPS.map((step) => [step.id, step.shortcut]));
    expect(shortcuts).toEqual({
      roads: '2',
      stops: '5',
      depot: '4',
      truck: '6',
      orders: '7',
      unlock: 'F',
    });
  });

  test('watches the live state and ticks each step off as the player does it', () => {
    const sim = freshSim();
    const state = sim.state;
    let view = buildTutorialView(state);
    expect(view.visible).toBe(true);
    expect(view.active).toBe(true);
    expect(view.blocking).toBe(false);
    expect(view.enabled).toBe(true);
    expect(view.skipped).toBe(false);
    expect(view.allDone).toBe(false);
    expect(view.currentStepId).toBe('roads');
    expect(view.currentIndex).toBe(0);
    expect(view.completedCount).toBe(0);
    expect(view.progressText).toBe('0 of 6 done');
    expect(view.steps.every((step) => !step.complete)).toBe(true);
    expect(view.steps[0]?.current).toBe(true);
    expect(view.title).toBe('Build a road');

    // 1. A built road completes the roads step.
    const [a, b] = freeTiles(sim, 2);
    expect(sim.buildRoad(a.x, a.y).ok).toBe(true);
    expect(sim.buildRoad(b.x, b.y).ok).toBe(true);
    expect(hasBuiltRoad(state)).toBe(true);
    view = buildTutorialView(state);
    expect(view.steps[0]?.complete).toBe(true);
    expect(view.currentStepId).toBe('stops');
    expect(view.completedCount).toBe(1);
    expect(view.progressText).toBe('1 of 6 done');
    expect(view.title).toBe('Place truck stops');

    // 2. A truck stop completes the stops step.
    const stopTile = firstTileWhere(sim, (x, y) => sim.checkStation(x, y).ok);
    expect(sim.buildStation(stopTile.x, stopTile.y).ok).toBe(true);
    expect(hasBuiltStop(state)).toBe(true);
    view = buildTutorialView(state);
    expect(view.steps[1]?.complete).toBe(true);
    expect(view.currentStepId).toBe('depot');

    // 3. A road depot completes the depot step.
    const depotTile = firstTileWhere(sim, (x, y) => sim.checkDepot(x, y).ok);
    expect(sim.buildDepot(depotTile.x, depotTile.y).ok).toBe(true);
    expect(hasBuiltDepot(state)).toBe(true);
    view = buildTutorialView(state);
    expect(view.steps[2]?.complete).toBe(true);
    expect(view.currentStepId).toBe('truck');

    // 4. The first truck completes the truck step.
    const buyTile = firstTileWhere(sim, (x, y) => sim.checkBuyTruck(x, y).ok);
    const bought = sim.buyTruck(buyTile.x, buyTile.y);
    expect(bought.ok).toBe(true);
    expect(hasBoughtTruck(state)).toBe(true);
    view = buildTutorialView(state);
    expect(view.steps[3]?.complete).toBe(true);
    expect(view.currentStepId).toBe('orders');

    // 5. Any route order completes the orders step.
    expect(hasAnyOrders(state)).toBe(false);
    state.routes.push({
      id: 77,
      name: 'Route 1',
      transport: 'truck',
      orders: [fullRouteOrder()],
      groupId: null,
    });
    expect(hasAnyOrders(state)).toBe(true);
    view = buildTutorialView(state);
    expect(view.steps[4]?.complete).toBe(true);
    expect(view.currentStepId).toBe('unlock');

    // 6. The first unlock completes the tutorial and hides the panel.
    expect(hasFirstUnlock(state)).toBe(false);
    state.unlocks.unlockedTypeIds.push('small_truck');
    expect(hasFirstUnlock(state)).toBe(false);
    state.unlocks.unlockedTypeIds.push('city_van');
    expect(hasFirstUnlock(state)).toBe(true);
    view = buildTutorialView(state);
    expect(view.allDone).toBe(true);
    expect(view.visible).toBe(false);
    expect(view.currentStepId).toBeNull();
    expect(view.currentIndex).toBe(-1);
    expect(view.completedCount).toBe(6);
    expect(view.progressText).toBe('6 of 6 done');
    expect(view.summary).toContain('Tutorial complete');
  });

  test('truck and orders steps complete from fleet vehicles and routes without a live truck view', () => {
    const sim = freshSim();
    const state = sim.state;
    expect(getLiveTruckView(state)).toBeNull();
    expect(hasBoughtTruck(state)).toBe(false);
    expect(hasAnyOrders(state)).toBe(false);

    // Fleet trucks live in state.vehicles; the tutorial reads fleet state, not a live truck field.
    state.vehicles.push({ id: 51, transport: 'truck' } as never);
    expect(getLiveTruckView(state)).toBeNull();
    expect(hasBoughtTruck(state)).toBe(true);
    expect(buildTutorialView(state).steps[3]?.complete).toBe(true);

    state.routes.push({
      id: 78,
      name: 'Fleet Route',
      transport: 'truck',
      orders: [fullRouteOrder()],
      groupId: null,
    });
    expect(hasAnyOrders(state)).toBe(true);
    const view = buildTutorialView(state);
    expect(view.steps[4]?.complete).toBe(true);
    expect(view.completedCount).toBe(2);
  });

  test('first unlock also comes from milestones, contracts or a completed contract', () => {
    const sim = freshSim();
    const state = sim.state;
    expect(hasFirstUnlock(state)).toBe(false);

    // First delivery milestone unlocks the City Van (year 2000 is already met).
    state.unlocks.milestones.deliveries = 1;
    expect(hasFirstUnlock(state)).toBe(true);

    // Reset and check a completed contract on its own.
    state.unlocks.milestones = {};
    state.unlocks.completedContracts.push('starter_contract');
    expect(hasFirstUnlock(state)).toBe(true);

    // An unknown granted type id still counts as an unlock.
    state.unlocks.completedContracts = [];
    state.unlocks.unlockedTypeIds.push('not_a_real_type');
    expect(hasFirstUnlock(state)).toBe(true);

    // Older or malformed states never throw.
    expect(hasFirstUnlock({} as GameState)).toBe(false);
    expect(hasBuiltRoad({} as GameState)).toBe(false);
    expect(hasBuiltStop({} as GameState)).toBe(false);
    expect(hasBuiltDepot({} as GameState)).toBe(false);
    expect(hasBoughtTruck({} as GameState)).toBe(false);
    expect(hasAnyOrders({} as GameState)).toBe(false);
    const empty = buildTutorialView({} as GameState);
    expect(empty.visible).toBe(true);
    expect(empty.currentStepId).toBe('roads');

    // A loaded late-game save hides the tutorial on its own.
    const late = freshSim();
    const [a] = freeTiles(late, 1);
    late.state.roads[a.y * late.state.mapSize + a.x] = true;
    late.state.stations.push({ id: 1, tile: a, orientation: 0, industryId: null } as never);
    late.state.depots.push({ id: 2, tile: a, orientation: 0 } as never);
    late.state.vehicles.push({ id: 3 } as never);
    late.state.routes.push({
      id: 4,
      name: 'Route',
      transport: 'truck',
      orders: [fullRouteOrder()],
      groupId: null,
    });
    late.state.unlocks.unlockedTypeIds.push('city_van');
    expect(buildTutorialView(late.state).visible).toBe(false);
  });

  test('skip and disable hide the tutorial without blocking the player', () => {
    const sim = freshSim();
    const skipped = buildTutorialView(sim.state, { skipped: true });
    expect(skipped.skipped).toBe(true);
    expect(skipped.visible).toBe(false);
    expect(skipped.active).toBe(false);
    expect(skipped.summary).toBe('Tutorial skipped.');
    const disabled = buildTutorialView(sim.state, { enabled: false });
    expect(disabled.enabled).toBe(false);
    expect(disabled.visible).toBe(false);
    expect(disabled.currentStepId).toBeNull();
  });
});

describe('UI-011 TutorialPanel', () => {
  test('mounts, shows the current step, advances with the game and skips with the button', () => {
    const sim = freshSim();
    const storage = makeStorage();
    const { root } = makeRoot();
    const steps: string[] = [];
    const notes: string[] = [];
    let skippedCount = 0;
    const panel = createTutorialPanel({
      storage,
      onNotify: (text) => notes.push(text),
      onSkip: () => skippedCount++,
      onStep: (stepId) => steps.push(stepId),
    });
    expect(panel).toBeInstanceOf(TutorialPanel);
    panel.mount(root);

    // Before the first update the panel has no view and nothing is rendered.
    expect(panel.getView()).toBeNull();
    panel.update(sim.state);
    const container = byClass(root, 'tutorial-panel')!;
    expect(container).not.toBeNull();
    expect(panel.getView()?.currentStepId).toBe('roads');
    expect(steps).toEqual(['roads']);
    expect(container.classList.contains('hidden')).toBe(false);
    expect(container.dataset.tutorialState).toBe('active');
    expect(allText(root)).toContain('Build a road');
    expect(allText(root)).toContain('0 of 6 done');
    expect(allText(root)).toContain('Shortcut: 2');
    const rows = root.children.length > 0
      ? TUTORIAL_STEPS.map((step) => find(root, (el) => el.dataset.step === step.id))
      : [];
    expect(rows.every((row) => row !== null)).toBe(true);
    expect(rows[0]?.dataset.current).toBe('true');
    expect(rows[0]?.dataset.complete).toBe('false');
    expect(rows[0]?.classList.contains('current')).toBe(true);
    expect(rows[1]?.dataset.current).toBe('false');
    const skipButton = byClass(root, 'tutorial-skip') as FakeElement;
    expect(skipButton).not.toBeNull();
    expect(skipButton.textContent).toBe('Skip tutorial');
    expect(skipButton.disabled).toBe(false);

    // A repeated update on the same step does not repeat the step callback.
    panel.update(sim.state);
    expect(steps).toEqual(['roads']);

    // Do the road step: the panel ticks it off and moves to the stops step.
    const [a] = freeTiles(sim, 1);
    sim.state.roads[a.y * sim.state.mapSize + a.x] = true;
    panel.update(sim.state);
    expect(steps).toEqual(['roads', 'stops']);
    expect(rows[0]?.dataset.complete).toBe('true');
    expect(rows[0]?.classList.contains('complete')).toBe(true);
    expect(rows[0]?.children[0]?.textContent).toBe('✓');
    expect(rows[1]?.dataset.current).toBe('true');
    expect(allText(root)).toContain('Place truck stops');
    expect(allText(root)).toContain('1 of 6 done');
    expect(allText(root)).toContain('Shortcut: 5');

    // Click Skip: the panel hides, the choice is saved and callbacks fire once.
    skipButton.click();
    expect(skippedCount).toBe(1);
    expect(notes.length).toBe(1);
    expect(notes[0]).toContain('Tutorial skipped');
    expect(panel.isSkipped()).toBe(true);
    expect(container.classList.contains('hidden')).toBe(true);
    expect(container.dataset.tutorialState).toBe('skipped');
    expect(skipButton.disabled).toBe(true);
    const saved = JSON.parse(storage.getItem(TUTORIAL_STORAGE_KEY) as string);
    expect(saved).toMatchObject({ dismissed: true, reason: 'skipped' });
    skipButton.click();
    expect(skippedCount).toBe(1);

    // Later updates keep the panel hidden and a new panel starts skipped.
    panel.update(sim.state);
    expect(container.classList.contains('hidden')).toBe(true);
    const secondRoot = makeRoot().root;
    const second = new TutorialPanel({ storage });
    expect(second.isSkipped()).toBe(true);
    second.mount(secondRoot);
    second.update(sim.state);
    expect(second.getView()?.visible).toBe(false);
    expect(byClass(secondRoot, 'tutorial-panel')!.classList.contains('hidden')).toBe(true);

    // Restart clears the saved dismissal and shows the tutorial again.
    second.restart();
    expect(second.isSkipped()).toBe(false);
    expect(storage.getItem(TUTORIAL_STORAGE_KEY)).toBeNull();
    second.update(sim.state);
    expect(second.getView()?.visible).toBe(true);
    expect(byClass(secondRoot, 'tutorial-panel')!.classList.contains('hidden')).toBe(false);

    // Reset (new game or save load) keeps the dismissal choice and hides the view.
    second.reset();
    expect(second.getView()).toBeNull();
    expect(second.isSkipped()).toBe(false);
    second.unmount();
    expect(secondRoot.children.length).toBe(0);
  });

  test('finishing every step dismisses the tutorial for later games', () => {
    const sim = freshSim();
    const storage = makeStorage();
    const { root } = makeRoot();
    const notes: string[] = [];
    let finished = 0;
    const panel = new TutorialPanel({
      storage,
      onNotify: (text) => notes.push(text),
      onFinish: () => finished++,
    });
    panel.mount(root);

    // Complete the first five steps, then trigger the first unlock.
    sim.state.roads[0] = true;
    sim.state.stations.push({ id: 1, tile: { x: 0, y: 0 }, orientation: 0, industryId: null } as never);
    sim.state.depots.push({ id: 2, tile: { x: 0, y: 0 }, orientation: 0 } as never);
    sim.state.vehicles.push({ id: 5 } as never);
    sim.state.routes.push({
      id: 6,
      name: 'Route',
      transport: 'truck',
      orders: [fullRouteOrder()],
      groupId: null,
    });
    panel.update(sim.state);
    const container = byClass(root, 'tutorial-panel')!;
    expect(container.classList.contains('hidden')).toBe(false);
    expect(panel.getView()?.currentStepId).toBe('unlock');
    expect(finished).toBe(0);

    sim.state.unlocks.unlockedTypeIds.push('city_van');
    panel.update(sim.state);
    expect(finished).toBe(1);
    expect(notes.some((note) => note.includes('Tutorial complete'))).toBe(true);
    expect(panel.isSkipped()).toBe(true);
    expect(container.classList.contains('hidden')).toBe(true);
    expect(container.dataset.tutorialState).toBe('complete');
    expect(JSON.parse(storage.getItem(TUTORIAL_STORAGE_KEY) as string)).toMatchObject({
      dismissed: true,
      reason: 'completed',
    });
    // A later update never fires the finish callback again.
    panel.update(sim.state);
    expect(finished).toBe(1);
  });

  test('disabled tutorials, broken storage and missing roots are handled safely', () => {
    const sim = freshSim();
    const storage = makeStorage();
    const { root } = makeRoot();
    const disabled = new TutorialPanel({ storage, enabled: false });
    disabled.mount(root);
    disabled.update(sim.state);
    expect(disabled.getView()?.visible).toBe(false);
    expect(byClass(root, 'tutorial-panel')!.classList.contains('hidden')).toBe(true);
    expect(storage.getItem(TUTORIAL_STORAGE_KEY)).toBeNull();
    disabled.skip();
    expect(disabled.isSkipped()).toBe(true);

    // A storage that throws never stops the tutorial from hiding on skip.
    const broken: TutorialStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readTutorialDismissed(broken)).toBe(false);
    const notes: string[] = [];
    const fallbackRoot = makeRoot().root;
    const panel = new TutorialPanel({ storage: broken, onNotify: (text) => notes.push(text) });
    panel.mount(fallbackRoot);
    panel.update(sim.state);
    expect(panel.getView()?.visible).toBe(true);
    panel.skip();
    expect(panel.isSkipped()).toBe(true);
    expect(panel.getView()?.visible).toBe(false);
    expect(notes.length).toBe(1);

    // Malformed saved values mean not dismissed.
    const bad = makeStorage();
    bad.setItem(TUTORIAL_STORAGE_KEY, '{not json');
    expect(readTutorialDismissed(bad)).toBe(false);
    bad.setItem(TUTORIAL_STORAGE_KEY, 'false');
    expect(readTutorialDismissed(bad)).toBe(false);
    bad.setItem(TUTORIAL_STORAGE_KEY, 'true');
    expect(readTutorialDismissed(bad)).toBe(true);
    bad.setItem(TUTORIAL_STORAGE_KEY, JSON.stringify({ skipped: true }));
    expect(readTutorialDismissed(bad)).toBe(true);
    expect(readTutorialDismissed(bad, 'other.key')).toBe(false);

    // A bad mount root is rejected.
    expect(() => panel.mount(null as never)).toThrow(TypeError);
    expect(() => panel.mount({} as never)).toThrow(TypeError);

    // Mounting twice on the same root keeps one panel and refreshes it.
    const singleRoot = makeRoot().root;
    const mounted = new TutorialPanel({ storage: makeStorage() });
    mounted.mount(singleRoot);
    mounted.update(sim.state);
    mounted.mount(singleRoot);
    const panels: FakeElement[] = [];
    walk(singleRoot, (el) => {
      if (el.classList.contains('tutorial-panel')) panels.push(el);
    });
    expect(panels.length).toBe(1);
    mounted.unmount();
    expect(singleRoot.children.length).toBe(0);
  });
});

describe('UI-011 tutorial assets', () => {
  test('ships a focused stylesheet and stays free of Three.js or DOM globals at import time', () => {
    const css = read('../../src/ui/panels/tutorial.css');
    expect(css).toContain('.tutorial-panel');
    expect(css).toContain('.tutorial-panel.hidden');
    expect(css).toContain('.tutorial-step.complete');
    expect(css).toContain('.tutorial-step.current');
    expect(css).toContain('.tutorial-skip');
    expect(css).toContain('pointer-events: none');
    const source = read('../../src/ui/panels/tutorial.ts');
    expect(source).not.toMatch(/from\s+['"]three['"]/);
    expect(source).toMatch(/buildTutorialView/);
    expect(source).toMatch(/blocking:\s*false/);
  });
});
