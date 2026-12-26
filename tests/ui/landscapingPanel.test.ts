import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Renderer } from '../../src/render/renderer';
import type { SimActions } from '../../src/sim/core/actions';
import { Simulation } from '../../src/sim/simulation';
import type { TerraformHost, TerraformState } from '../../src/sim/world/terraform';
import { previewLevel, previewLower, previewRaise } from '../../src/sim/world/actions';
import type { Hud } from '../../src/ui/hud';
import {
  LandscapingPanel,
  createLandscapingPanel,
} from '../../src/ui/panels/buildTools';
import * as buildTools from '../../src/app/wiring/buildTools';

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

interface FakeEvent {
  type: string;
  target: FakeElement;
}

class FakeElement {
  parent: FakeElement | null = null;
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  title = '';
  type = '';
  value = '';
  min = '';
  max = '';
  step = '';
  disabled = false;
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type: string, fn: (event: FakeEvent) => void): void {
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
  blur(): void {}
  private fire(type: string): void {
    const event: FakeEvent = { type, target: this };
    let node: FakeElement | null = this;
    while (node) {
      for (const listener of [...node.listeners]) {
        if (listener.type === type) listener.fn(event);
      }
      node = node.parent;
    }
  }
  click(): void {
    if (this.disabled) return;
    this.fire('click');
  }
  change(value?: string): void {
    if (value !== undefined) this.value = value;
    this.fire('change');
  }
}

class FakeDocument {
  private readonly byId = new Map<string, FakeElement>();
  readonly documentElement: FakeElement;

  constructor() {
    this.documentElement = this.createElement('html');
  }
  add(id: string, tag = 'div', className = ''): FakeElement {
    const el = this.createElement(tag);
    el.className = className;
    this.byId.set(id, el);
    return el;
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }
  getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }
  querySelectorAll(_selector: string): FakeElement[] {
    return [];
  }
  querySelector(_selector: string): FakeElement | null {
    return null;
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

function fakeEl(tag = 'div'): FakeElement {
  return new FakeDocument().createElement(tag);
}

function walk(node: FakeElement, visit: (el: FakeElement) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

function find(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement | null {
  let found: FakeElement | null = null;
  walk(root, (el) => {
    if (!found && predicate(el)) found = el;
  });
  return found;
}

function makeHost(size = 3, flatHeight = 1, money = 1000, extra: Partial<TerraformState> = {}): TerraformHost {
  const heights = new Array<number>(size * size).fill(flatHeight);
  const roads = new Array<boolean>(size * size).fill(false);
  const state: TerraformState = {
    mapSize: size,
    heights,
    roads,
    money,
    industries: [],
    towns: [],
    depots: [],
    stations: [],
    ...extra,
  };
  return { state, roadVersion: 0, graphVersion: 0 };
}

function findTerraformTile(sim: Simulation): { x: number; y: number; height: number; levelTarget: number } {
  const size = sim.state.mapSize;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = y * size + x;
      const height = sim.state.heights[index];
      if (!Number.isInteger(height) || height < 1 || height > 4) continue;
      if (sim.state.roads[index]) continue;
      const raise = previewRaise(sim, x, y);
      if (!raise.ok || raise.cost !== 80 || raise.removedRoads.length > 0) continue;
      const lower = previewLower(sim, x, y);
      if (!lower.ok || lower.cost !== 60) continue;
      const levelTarget = height === 4 ? 3 : 4;
      const level = previewLevel(sim, x, y, levelTarget);
      if (!level.ok || level.removedRoads.length > 0) continue;
      return { x, y, height, levelTarget };
    }
  }
  throw new Error('No terraform test tile found');
}

describe('UI-083 Landscaping panel widget', () => {
  test('renders Raise, Lower and Level buttons with target height and callbacks', () => {
    const actions: string[] = [];
    const heights: number[] = [];
    const panel = createLandscapingPanel({
      onAction: (action) => actions.push(action),
      onTargetHeight: (height) => heights.push(height),
    });
    expect(panel).toBeInstanceOf(LandscapingPanel);
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    const buttons: FakeElement[] = [];
    walk(root, (el) => {
      if (el.tagName === 'BUTTON' && el.dataset.landscapingAction) buttons.push(el);
    });
    expect(buttons.map((button) => button.dataset.landscapingAction)).toEqual(['raise', 'lower', 'level']);
    expect(panel.getAction()).toBe('raise');
    const target = find(root, (el) => el.dataset.role === 'target-height') as FakeElement;
    expect(target.disabled).toBe(true);

    const levelButton = buttons.find((button) => button.dataset.landscapingAction === 'level') as FakeElement;
    levelButton.click();
    expect(panel.getAction()).toBe('level');
    expect(target.disabled).toBe(false);
    target.change('3');
    expect(panel.getTargetHeight()).toBe(3);
    expect(panel.setTargetHeight(99)).toBe(false);
    expect(panel.setTargetHeight(1.5)).toBe(false);
    expect(panel.getTargetHeight()).toBe(3);
    target.change('99');
    expect(target.value).toBe('3');
    expect(panel.setAction('dig')).toBe(false);
    expect(actions).toEqual(['level']);
    expect(heights).toEqual([3]);
  });

  test('shows cost and blocked reason for Raise, Lower and Level before click', () => {
    const host = makeHost(3, 1, 1000);
    const panel = createLandscapingPanel();
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    const status = () => find(root, (el) => el.dataset.role === 'status') as FakeElement;
    const detail = () => find(root, (el) => el.dataset.role === 'detail') as FakeElement;

    const raise = panel.showPreview(host, 1, 1);
    expect(raise?.ok).toBe(true);
    expect(raise?.cost).toBe(80);
    expect(panel.getStatusText()).toContain('Raise ready');
    expect(panel.getStatusText()).toContain('$80');
    expect(status().textContent).toContain('Raise ready');
    expect(status().dataset.state).toBe('valid');
    expect(detail().textContent).toContain('1 → 2');
    expect(host.state.money).toBe(1000);
    expect(host.state.heights[4]).toBe(1);

    panel.setAction('lower');
    expect(panel.getPreview()).toBeNull();
    const lower = panel.showPreview(host, 1, 1);
    expect(lower?.ok).toBe(true);
    expect(lower?.cost).toBe(60);
    expect(status().textContent).toContain('Lower ready');
    expect(status().textContent).toContain('$60');
    expect(detail().textContent).toContain('1 → 0');

    panel.setAction('level');
    panel.setTargetHeight(3);
    const level = panel.showPreview(host, 1, 1);
    expect(level?.ok).toBe(true);
    expect(level?.cost).toBe(140);
    expect(status().textContent).toContain('Level ready');
    expect(status().textContent).toContain('$140');
    expect(detail().textContent).toContain('1 → 3');
    expect(host.state.money).toBe(1000);

    // Blocked: not enough money shows the reason before any click.
    const poor = makeHost(3, 1, 10);
    panel.setAction('raise');
    const noMoney = panel.showPreview(poor, 1, 1);
    expect(noMoney?.ok).toBe(false);
    expect(status().textContent).toBe('Not enough money for terraforming.');
    expect(status().dataset.state).toBe('invalid');
    expect(status().classList.contains('invalid')).toBe(true);
    expect(poor.state.money).toBe(10);
    expect(poor.state.heights[4]).toBe(1);

    // Blocked: top height cannot be raised.
    const top = makeHost(3, 6, 1000);
    const atTop = panel.showPreview(top, 0, 0);
    expect(atTop?.ok).toBe(false);
    expect(status().textContent).toBe('Tile is already at the maximum height.');

    // Blocked: a structure tile cannot be terraformed.
    const built = makeHost(3, 1, 1000, { industries: [{ tiles: [{ x: 1, y: 1 }] }] });
    const onStructure = panel.showPreview(built, 1, 1);
    expect(onStructure?.ok).toBe(false);
    expect(status().textContent).toBe('Cannot terraform a tile with a structure on it.');
  });

  test('reports road removal in the preview and clears preview and DOM cleanly', () => {
    const host = makeHost(3, 1, 1000);
    host.state.roads[1 * 3 + 1] = true;
    const panel = createLandscapingPanel();
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    panel.setAction('level');
    panel.setTargetHeight(0);
    const preview = panel.showPreview(host, 1, 1);
    expect(preview?.ok).toBe(true);
    expect(preview?.roadEffect).toBe('removed');
    expect(panel.getDetailText()).toContain('1 road tile removed');
    expect(panel.getDetailText()).toContain('1 → 0');

    panel.setMessage('info', 'Level done for $90.');
    expect(panel.getStatusText()).toBe('Level done for $90.');
    expect(panel.getMessage()?.kind).toBe('info');

    expect(panel.showPreview(null, 0, 0)).toBeNull();
    expect(panel.getPreview()).toBeNull();
    panel.clearPreview();
    expect(panel.getStatusText()).toContain('Set the tile to the target height.');

    panel.unmount();
    expect(root.children.length).toBe(0);
  });
});

describe('UI-083 live Landscaping wiring', () => {
  let doc: FakeDocument;
  let toggle: FakeElement;
  let panelSection: FakeElement;
  let body: FakeElement;
  let sim: Simulation;
  let toasts: Array<{ message: string; kind?: string }>;
  let refreshCount: number;

  function setup(): { x: number; y: number; height: number; levelTarget: number } {
    doc = new FakeDocument();
    toggle = doc.add('btn-landscaping', 'button');
    panelSection = doc.add('landscaping-panel', 'section', 'panel hidden');
    body = doc.add('landscaping-body', 'div');
    (globalThis as { document?: unknown }).document = doc;
    sim = Simulation.newGame(1);
    toasts = [];
    refreshCount = 0;
    const hud = {
      toast(message: string, kind?: string) {
        toasts.push({ message, kind });
      },
      setTool(_tool: unknown) {},
      setRoadPanel(_open: boolean) {},
    } as unknown as Hud;
    buildTools.configureBuildTools({
      sim,
      actions: {} as SimActions,
      renderer: {} as Renderer,
      hud,
      getFleetCount: () => 0,
      refreshVisual: () => {
        refreshCount += 1;
      },
      announceCursor: () => {},
      cursorActive: () => false,
      setCursorActive: () => {},
    });
    buildTools.bindBuildToolUi();
    buildTools.resetBuildToolsForWorld();
    return findTerraformTile(sim);
  }

  test('HUD markup exposes the Landscaping toggle and panel outside the pinned toolbars', () => {
    const html = read('../../index.html');
    expect(html).toContain('id="btn-landscaping"');
    expect(html).toContain('id="landscaping-panel"');
    expect(html).toContain('id="landscaping-body"');
    const nav = html.match(/<nav id="landscaping-toolbar"[\s\S]*?<\/nav>/)?.[0] ?? '';
    expect(nav).toContain('Landscaping</button>');
    const toolbar = html.match(/<nav id="toolbar"[\s\S]*?<\/nav>/)?.[0] ?? '';
    expect([...toolbar.matchAll(/<button\b/g)]).toHaveLength(7);
    const panelBar = html.match(/<nav id="panel-bar"[\s\S]*?<\/nav>/)?.[0] ?? '';
    expect([...panelBar.matchAll(/<button\b/g)]).toHaveLength(5);
  });

  test('toggle opens the panel and click applies Raise with money, toast and view refresh', () => {
    const tile = setup();
    expect(find(body, (el) => el.dataset.landscapingAction === 'raise')).not.toBeNull();
    expect(find(body, (el) => el.dataset.landscapingAction === 'lower')).not.toBeNull();
    expect(find(body, (el) => el.dataset.landscapingAction === 'level')).not.toBeNull();
    expect(panelSection.classList.contains('hidden')).toBe(true);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    toggle.click();
    expect(buildTools.isLandscapingActive()).toBe(true);
    expect(panelSection.classList.contains('hidden')).toBe(false);
    expect(toggle.classList.contains('active')).toBe(true);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(buildTools.tool).toBe('view');

    buildTools.setHoverTile({ x: tile.x, y: tile.y });
    const preview = buildTools.buildToolPreview();
    expect(preview?.valid).toBe(true);
    expect(preview?.tiles).toEqual([{ x: tile.x, y: tile.y }]);
    expect(preview?.message).toContain('Raise ready');
    expect(preview?.message).toContain('$80');
    const status = find(body, (el) => el.dataset.role === 'status') as FakeElement;
    expect(status.textContent).toContain('Raise ready');
    expect(buildTools.getLandscapingPreview()?.ok).toBe(true);

    const moneyBefore = sim.state.money;
    const index = tile.y * sim.state.mapSize + tile.x;
    const refreshesBefore = refreshCount;
    buildTools.handlePointerToolDown({ x: tile.x, y: tile.y });
    expect(sim.state.heights[index]).toBe(tile.height + 1);
    expect(sim.state.money).toBe(moneyBefore - 80);
    expect(sim.roadVersion).toBe(1);
    expect(sim.graphVersion).toBe(1);
    expect(refreshCount).toBeGreaterThan(refreshesBefore);
    expect(buildTools.roadAnchor).toBeNull();
    expect(buildTools.roadPressing).toBe(false);
    const last = toasts[toasts.length - 1];
    expect(last?.kind).toBe('info');
    expect(last?.message).toBe('Raise done for $80.');
  });

  test('lower and level previews and applies use the real terraform actions', () => {
    const tile = setup();
    toggle.click();
    const index = tile.y * sim.state.mapSize + tile.x;

    buildTools.setLandscapingAction('lower');
    buildTools.setHoverTile({ x: tile.x, y: tile.y });
    let ghost = buildTools.buildToolPreview();
    expect(ghost?.valid).toBe(true);
    expect(ghost?.message).toContain('Lower ready');
    expect(ghost?.message).toContain('$60');
    let moneyBefore = sim.state.money;
    buildTools.handlePointerToolDown({ x: tile.x, y: tile.y });
    expect(sim.state.heights[index]).toBe(tile.height - 1);
    expect(sim.state.money).toBe(moneyBefore - 60);
    expect(toasts[toasts.length - 1]?.message).toBe('Lower done for $60.');

    expect(buildTools.setLandscapingTargetHeight(99)).toBe(false);
    expect(buildTools.setLandscapingTargetHeight(1.5)).toBe(false);
    buildTools.setLandscapingAction('level');
    expect(buildTools.landscapingCursorLabel()).toBe('Landscaping (level)');
    expect(buildTools.setLandscapingTargetHeight(tile.levelTarget)).toBe(true);
    buildTools.setHoverTile({ x: tile.x, y: tile.y });
    ghost = buildTools.buildToolPreview();
    expect(ghost?.valid).toBe(true);
    expect(ghost?.message).toContain('Level ready');
    moneyBefore = sim.state.money;
    buildTools.handlePointerToolDown({ x: tile.x, y: tile.y });
    expect(sim.state.heights[index]).toBe(tile.levelTarget);
    expect(sim.state.money).toBeLessThan(moneyBefore);
    expect(toasts[toasts.length - 1]?.message).toContain('Level done for');
    expect(buildTools.landscapingCursorLabel()).toBe('Landscaping (level)');
    buildTools.setLandscapingAction('dig');
    expect(buildTools.landscapingCursorLabel()).toBe('Landscaping (level)');
  });

  test('a blocked preview shows its reason before click and click changes nothing', () => {
    const tile = setup();
    toggle.click();
    sim.state.money = 5;
    buildTools.setHoverTile({ x: tile.x, y: tile.y });
    const ghost = buildTools.buildToolPreview();
    expect(ghost?.valid).toBe(false);
    expect(ghost?.message).toBe('Not enough money for terraforming.');
    const status = find(body, (el) => el.dataset.role === 'status') as FakeElement;
    expect(status.textContent).toBe('Not enough money for terraforming.');
    const index = tile.y * sim.state.mapSize + tile.x;
    const heightsBefore = [...sim.state.heights];
    buildTools.handlePointerToolDown({ x: tile.x, y: tile.y });
    expect(sim.state.money).toBe(5);
    expect(sim.state.heights).toEqual(heightsBefore);
    expect(sim.state.heights[index]).toBe(tile.height);
    const last = toasts[toasts.length - 1];
    expect(last?.kind).toBe('error');
    expect(last?.message).toBe('Not enough money for terraforming.');
  });

  test('switching actions while hovering refreshes the panel preview', () => {
    const tile = setup();
    toggle.click();
    buildTools.setHoverTile({ x: tile.x, y: tile.y });
    expect(buildTools.buildToolPreview()?.message).toContain('Raise ready');
    const lowerButton = find(body, (el) => el.dataset.landscapingAction === 'lower') as FakeElement;
    lowerButton.click();
    expect(buildTools.getLandscapingPreview()?.action).toBe('lower');
    const status = find(body, (el) => el.dataset.role === 'status') as FakeElement;
    expect(status.textContent).toContain('Lower ready');
    expect(status.textContent).toContain('$60');
  });

  test('landscaping apply never starts a road line and other tools close it', () => {
    const tile = setup();
    buildTools.setTool('road');
    expect(buildTools.tool).toBe('road');
    buildTools.setLandscapingActive(true);
    expect(buildTools.isLandscapingActive()).toBe(true);
    expect(buildTools.tool).toBe('view');
    expect(buildTools.roadAnchor).toBeNull();
    expect(buildTools.roadPressing).toBe(false);
    const index = tile.y * sim.state.mapSize + tile.x;
    buildTools.handlePointerToolDown({ x: tile.x, y: tile.y });
    expect(sim.state.heights[index]).toBe(tile.height + 1);
    expect(buildTools.roadAnchor).toBeNull();
    expect(sim.state.roads[index]).toBe(false);

    buildTools.handleEscapeKey();
    expect(buildTools.isLandscapingActive()).toBe(false);
    expect(panelSection.classList.contains('hidden')).toBe(true);

    buildTools.setLandscapingActive(true);
    buildTools.setTool('road');
    expect(buildTools.isLandscapingActive()).toBe(false);
    expect(panelSection.classList.contains('hidden')).toBe(true);
  });

  test('keyboard cursor apply and toggling off restore the normal hover preview', () => {
    const tile = setup();
    toggle.click();
    const index = tile.y * sim.state.mapSize + tile.x;
    const result = buildTools.applyCursorTool({ x: tile.x, y: tile.y });
    expect(result.ok).toBe(true);
    expect(result.message).toBe('Raise done for $80.');
    expect(sim.state.heights[index]).toBe(tile.height + 1);
    expect(buildTools.roadAnchor).toBeNull();

    toggle.click();
    expect(buildTools.isLandscapingActive()).toBe(false);
    expect(panelSection.classList.contains('hidden')).toBe(true);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(buildTools.getLandscapingPreview()).toBeNull();
    buildTools.setHoverTile({ x: tile.x, y: tile.y });
    expect(buildTools.buildToolPreview()).toBeNull();
  });
});
