import { describe, expect, test } from 'bun:test';
import { COSTS } from '../../src/data/costs';
import type { Renderer } from '../../src/render/renderer';
import {
  applyCursorTool,
  bindBuildToolUi,
  configureBuildTools,
  finishRoadPointer,
  handleEscapeKey,
  handlePointerToolDown,
  resetBuildToolsForWorld,
  roadMode,
  roadPreview,
  roadToolMode,
  roadToolsPanel,
  setHoverTile,
  setPointerPosition,
  setRoadModeFromHud,
  setRoadModeFromKey,
  setTool,
  updateHoverTileFromPointer,
} from '../../src/app/wiring/buildTools';
import {
  announceTileCursor,
  refreshPointerCursorInfo,
  resetInteraction,
  resetTileCursor,
  setTileCursorActive,
  updateHoverVisual,
  wireInputTools,
} from '../../src/app/wiring/inputTools';
import { createActions, type SimActions } from '../../src/sim/core/actions';
import type { RoadBuiltPayload } from '../../src/sim/core/events';
import {
  ROAD_TOOL_INFO,
  ROAD_TOOL_MODES,
  type RoadToolMode,
} from '../../src/sim/roads/buildTools';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';
import { formatMoney } from '../../src/ui/core/widgets';
import type { Hud } from '../../src/ui/hud';

// UI-084: live wiring tests for the Road / Ramp / Bridge / Tunnel road tools mounted in the
// HUD road panel. The wiring modules are imported directly and driven through a small fake
// DOM, a live Simulation and its SimActions wrapper (with the real road builders).

class FakeClassList {
  private readonly names = new Set<string>();

  add(...names: string[]): void {
    for (const name of names) this.names.add(name);
  }

  remove(...names: string[]): void {
    for (const name of names) this.names.delete(name);
  }

  contains(name: string): boolean {
    return this.names.has(name);
  }

  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.names.has(name) : force;
    if (next) this.names.add(name);
    else this.names.delete(name);
    return next;
  }
}

class FakeElement {
  readonly classList = new FakeClassList();
  readonly dataset: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly listeners = new Map<string, Array<(event?: unknown) => void>>();
  readonly attributes = new Map<string, string>();
  textContent = '';
  title = '';
  type = '';
  id = '';
  parent: FakeElement | null = null;

  constructor(readonly tagName: string) {}

  get className(): string {
    return [...(this.classList as unknown as { names: Set<string> }).names].join(' ');
  }

  set className(value: string) {
    this.classList.add(...String(value).split(/\s+/).filter(Boolean));
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        this.textContent += node;
        continue;
      }
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children.length = 0;
    this.append(...nodes);
  }

  addEventListener(type: string, fn: (event?: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(): void {}

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  click(): void {
    const event = { currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} };
    for (const fn of [...(this.listeners.get('click') ?? [])]) fn(event);
  }

  blur(): void {}
}

interface DomFixture {
  roadPanelEl: FakeElement;
  roadModesEl: FakeElement;
  roadHintEl: FakeElement;
  readoutEl: FakeElement;
}

function installDom(): DomFixture {
  const roadPanelEl = new FakeElement('section');
  roadPanelEl.id = 'road-panel';
  roadPanelEl.classList.add('hidden');
  const roadHintEl = new FakeElement('p');
  roadHintEl.id = 'road-hint';
  const roadModesEl = new FakeElement('div');
  roadModesEl.id = 'road-modes';
  roadPanelEl.append(roadHintEl, roadModesEl);
  const readoutEl = new FakeElement('p');
  readoutEl.id = 'tile-cursor-readout';
  const elements = new Map<string, FakeElement>([
    ['road-panel', roadPanelEl],
    ['road-modes', roadModesEl],
    ['road-hint', roadHintEl],
  ]);
  const documentElement = new FakeElement('html');
  const fakeDocument = {
    documentElement,
    getElementById: (id: string) => elements.get(id) ?? null,
    querySelector: (_selector: string) => null,
    querySelectorAll: (_selector: string) => [],
    createElement: (tag: string) => new FakeElement(tag),
  };
  const fakeWindow = {
    innerHeight: 900,
    innerWidth: 1440,
    addEventListener() {},
    removeEventListener() {},
  };
  const globals = globalThis as unknown as { document?: unknown; window?: unknown };
  globals.document = fakeDocument;
  globals.window = fakeWindow;
  return { roadPanelEl, roadModesEl, roadHintEl, readoutEl };
}

interface PreviewCall {
  tiles: TileCoord[];
  valid: boolean;
}

interface HoverCall {
  tile: TileCoord | null;
  kind: string;
}

class FakeRenderer {
  readonly buildPreviews: PreviewCall[] = [];
  readonly hovers: HoverCall[] = [];
  readonly placementGhosts: unknown[] = [];
  hover: HoverCall | null = null;
  readonly rig = {
    toggleIsometric() {},
    panByPixels() {},
  };

  setPlacementGhost(kind: unknown, tile: unknown, orientation: unknown): void {
    this.placementGhosts.push({ kind, tile, orientation });
  }

  setBuildPreview(tiles: readonly TileCoord[], valid: boolean): void {
    this.buildPreviews.push({ tiles: tiles.map((tile) => ({ x: tile.x, y: tile.y })), valid });
  }

  setHover(tile: TileCoord | null, kind: string): void {
    const call = { tile: tile ? { x: tile.x, y: tile.y } : null, kind };
    this.hovers.push(call);
    this.hover = call;
  }

  resize(): void {}
}

class FakeHud {
  readonly toasts: Array<{ text: string; kind: string }> = [];
  readonly cursorInfos: Array<{ text: string; x: number; y: number }> = [];
  readonly roadModes: string[] = [];
  readonly roadPanelOpen: boolean[] = [];
  readonly tools: string[] = [];
  cursorHidden = 0;

  constructor(private readonly roadPanelEl: FakeElement) {}

  setTool(tool: string): void {
    this.tools.push(tool);
  }

  setRoadPanel(open: boolean): void {
    this.roadPanelOpen.push(open);
    this.roadPanelEl.classList.toggle('hidden', !open);
  }

  setRoadMode(mode: string): void {
    this.roadModes.push(mode);
  }

  toast(text: string, kind = 'info'): void {
    this.toasts.push({ text, kind });
  }

  showCursorInfo(text: string, x: number, y: number): void {
    this.cursorInfos.push({ text, x, y });
  }

  hideCursorInfo(): void {
    this.cursorHidden += 1;
  }
}

interface LiveFixture {
  sim: Simulation;
  actions: SimActions;
  renderer: FakeRenderer;
  hud: FakeHud;
  dom: DomFixture;
  cursorActive: { value: boolean };
  announced: string[];
}

function setupLive(seed = 7, money = 50_000): LiveFixture {
  const dom = installDom();
  const sim = Simulation.newGame(seed);
  sim.state.money = money;
  const actions = createActions(sim);
  const renderer = new FakeRenderer();
  const hud = new FakeHud(dom.roadPanelEl);
  const cursorActive = { value: false };
  const announced: string[] = [];
  configureBuildTools({
    sim,
    actions,
    renderer: renderer as unknown as Renderer,
    hud: hud as unknown as Hud,
    getFleetCount: () => 0,
    refreshVisual: () => updateHoverVisual(),
    announceCursor: (result?: string) => {
      if (result) announced.push(result);
    },
    cursorActive: () => cursorActive.value,
    setCursorActive: (active: boolean) => {
      cursorActive.value = active;
    },
  });
  const canvas = {
    classList: new FakeClassList(),
    addEventListener() {},
    setPointerCapture() {},
    releasePointerCapture() {},
    hasPointerCapture: () => false,
    style: {},
  };
  wireInputTools({
    sim,
    actions,
    hud: hud as unknown as Hud,
    renderer: renderer as unknown as Renderer,
    canvas: canvas as unknown as HTMLCanvasElement,
    tileCursorReadoutEl: dom.readoutEl as unknown as HTMLElement,
    keys: new Set<string>(),
    keybinds: { resolveCode: (code: string) => code } as never,
    getLiveView: () => null,
    getCameraSettings: () => ({ zoomSpeed: 1, invertZoom: false }) as never,
    getSettingsController: () => null,
    getSaveUi: () => null,
    getMenu: () => ({ isOpen: false }) as never,
    getOnboarding: () => null,
  });
  resetTileCursor();
  resetInteraction();
  resetBuildToolsForWorld();
  bindBuildToolUi();
  return { sim, actions, renderer, hud, dom, cursorActive, announced };
}

function walk(root: FakeElement, out: FakeElement[] = []): FakeElement[] {
  for (const child of root.children) {
    out.push(child);
    walk(child, out);
  }
  return out;
}

function modeButtons(root: FakeElement): FakeElement[] {
  return walk(root).filter((el) => el.classList.contains('road-tool-btn'));
}

function statusEl(root: FakeElement): FakeElement {
  const el = walk(root).find((node) => node.classList.contains('road-tool-status'));
  if (!el) throw new Error('road-tool-status element not found');
  return el;
}

function clickMode(live: LiveFixture, mode: RoadToolMode): void {
  const button = modeButtons(live.dom.roadModesEl).find((el) => el.dataset.mode === mode);
  if (!button) throw new Error(`road mode button ${mode} not found`);
  button.click();
}

function tileFree(sim: Simulation, x: number, y: number): boolean {
  return (
    sim.inBounds(x, y) &&
    !sim.hasRoad(x, y) &&
    !sim.industryAt(x, y) &&
    !sim.depotAt(x, y) &&
    !sim.stationAt(x, y) &&
    !sim.townBuildingAt(x, y)
  );
}

// Find a flat, empty 9-tile horizontal strip and reset its heights and roads.
function freeStrip(sim: Simulation, width = 9): { x: number; y: number } {
  const size = sim.state.mapSize;
  for (let y = 2; y < size - 2; y += 1) {
    for (let x = 2; x + width <= size - 2; x += 1) {
      let ok = true;
      for (let dx = 0; dx < width; dx += 1) {
        if (!tileFree(sim, x + dx, y)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      for (let dx = 0; dx < width; dx += 1) {
        const i = y * size + x + dx;
        sim.state.heights[i] = 1;
        sim.state.roads[i] = false;
      }
      return { x, y };
    }
  }
  throw new Error('no free tile strip found');
}

function setStripHeights(sim: Simulation, strip: { x: number; y: number }, heights: number[]): void {
  const size = sim.state.mapSize;
  heights.forEach((height, dx) => {
    sim.state.heights[strip.y * size + strip.x + dx] = height;
  });
}

function tileIndex(sim: Simulation, tile: TileCoord): number {
  return tile.y * sim.state.mapSize + tile.x;
}

function setRoad(sim: Simulation, tile: TileCoord, on = true): void {
  sim.state.roads[tileIndex(sim, tile)] = on;
}

function tile(x: number, y: number): TileCoord {
  return { x, y };
}

describe('UI-084 live road tools', () => {
  test('mounts the Road / Ramp / Bridge / Tunnel buttons in the road panel and switches the live mode', () => {
    const live = setupLive();
    setTool('road');
    expect(live.dom.roadPanelEl.classList.contains('hidden')).toBe(false);

    const panel = roadToolsPanel();
    expect(panel).not.toBeNull();
    const buttons = modeButtons(live.dom.roadModesEl);
    expect(buttons.map((btn) => btn.dataset.mode)).toEqual([...ROAD_TOOL_MODES]);
    expect(buttons.map((btn) => btn.textContent)).toEqual(ROAD_TOOL_MODES.map((mode) => ROAD_TOOL_INFO[mode].label));
    expect(buttons[0].classList.contains('active')).toBe(true);
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[1].getAttribute('aria-pressed')).toBe('false');
    expect(statusEl(live.dom.roadModesEl).textContent).toBe(ROAD_TOOL_INFO.road.hint);

    clickMode(live, 'ramp');
    expect(roadToolMode).toBe('ramp');
    expect(panel?.getMode()).toBe('ramp');
    expect(buttons[1].classList.contains('active')).toBe(true);
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[0].classList.contains('active')).toBe(false);
    expect(buttons[0].getAttribute('aria-pressed')).toBe('false');
    expect(statusEl(live.dom.roadModesEl).textContent).toBe(ROAD_TOOL_INFO.ramp.hint);
    expect(live.hud.toasts.at(-1)).toEqual({
      text: `Ramp: ${ROAD_TOOL_INFO.ramp.hint}`,
      kind: 'info',
    });

    clickMode(live, 'bridge');
    expect(roadToolMode).toBe('bridge');
    clickMode(live, 'tunnel');
    expect(roadToolMode).toBe('tunnel');
    expect(panel?.getMode()).toBe('tunnel');

    // The existing Build / Remove toolbar mode returns the panel to the straight Road mode.
    setRoadModeFromHud('remove');
    expect(roadToolMode).toBe('road');
    expect(roadMode).toBe('remove');
    expect(panel?.getMode()).toBe('road');
    expect(buttons[0].classList.contains('active')).toBe(true);
    expect(live.hud.roadModes.at(-1)).toBe('remove');

    // Picking Ramp while Remove is active switches back to building.
    clickMode(live, 'ramp');
    expect(roadToolMode).toBe('ramp');
    expect(roadMode).toBe('build');
    expect(live.hud.roadModes.at(-1)).toBe('build');
    expect(buttons[1].classList.contains('active')).toBe(true);
    expect(buttons[0].classList.contains('active')).toBe(false);

    // B returns to the straight Road build mode from a span mode.
    setRoadModeFromKey('build');
    expect(roadToolMode).toBe('road');
    expect(roadMode).toBe('build');
    expect(panel?.getMode()).toBe('road');
    expect(buttons[0].classList.contains('active')).toBe(true);
  });

  test('ramp spans show ghost cost and validity and build through the live road actions', () => {
    const live = setupLive();
    const strip = freeStrip(live.sim);
    // Flat tiles x+3..x+5 for the rejected flat ramp, and a gentle slope at x..x+2.
    setStripHeights(live.sim, strip, [1, 1, 2, 1, 1, 1, 1, 1, 1]);
    setTool('road');
    clickMode(live, 'ramp');

    const flatFrom = tile(strip.x + 3, strip.y);
    const flatTo = tile(strip.x + 5, strip.y);
    const moneyStart = live.sim.state.money;
    const buildSpendStart = live.sim.state.buildSpend;
    const roadVersionStart = live.sim.roadVersion;
    const graphVersionStart = live.sim.graphVersion;
    const built: RoadBuiltPayload[] = [];
    live.actions.events.subscribe('roadBuilt', (event) => built.push(event.payload));

    // Flat ground is not a ramp: ghost invalid, hover bad, and the second click is rejected.
    handlePointerToolDown(flatFrom);
    finishRoadPointer();
    setHoverTile(flatTo);
    setPointerPosition(120, 80);
    updateHoverVisual();
    const status = statusEl(live.dom.roadModesEl);
    expect(live.renderer.buildPreviews.at(-1)).toEqual({ tiles: [], valid: false });
    expect(live.renderer.hover?.kind).toBe('bad');
    expect(status.textContent).toBe('Ramp needs a height change. Use road mode for flat ground.');
    expect(status.classList.contains('invalid')).toBe(true);
    expect(live.hud.cursorInfos.at(-1)?.text).toBe('Ramp needs a height change. Use road mode for flat ground.');

    handlePointerToolDown(flatTo);
    expect(live.sim.state.money).toBe(moneyStart);
    expect(live.sim.state.buildSpend).toBe(buildSpendStart);
    expect(live.sim.roadVersion).toBe(roadVersionStart);
    expect(live.sim.graphVersion).toBe(graphVersionStart);
    expect(built).toHaveLength(0);
    expect(live.hud.toasts.at(-1)).toEqual({
      text: 'Ramp needs a height change. Use road mode for flat ground.',
      kind: 'error',
    });
    for (let dx = 0; dx < 9; dx += 1) {
      expect(live.sim.state.roads[tileIndex(live.sim, tile(strip.x + dx, strip.y))]).toBe(false);
    }

    // Valid slope from x to x+2: ghost shows the cost and validity before the build.
    const from = tile(strip.x, strip.y);
    const to = tile(strip.x + 2, strip.y);
    const expectedCost = 3 * COSTS.roadPerTile;
    const readyMessage = `Ramp ready: ${formatMoney(expectedCost)}. Click the end tile (or release) to build. Esc cancels.`;
    handlePointerToolDown(from);
    finishRoadPointer();
    setHoverTile(to);
    updateHoverVisual();
    expect(live.renderer.buildPreviews.at(-1)).toEqual({
      tiles: [from, tile(strip.x + 1, strip.y), to],
      valid: true,
    });
    expect(live.renderer.hover?.kind).toBe('good');
    expect(status.textContent).toBe(`Ramp ready: ${formatMoney(expectedCost)}`);
    expect(status.classList.contains('valid')).toBe(true);
    expect(status.classList.contains('invalid')).toBe(false);
    expect(roadPreview()?.valid).toBe(true);
    expect(live.hud.cursorInfos.at(-1)?.text).toBe(readyMessage);

    // The pointer cursor readout picks up the same ramp ghost text without a new hover.
    live.hud.cursorInfos.length = 0;
    refreshPointerCursorInfo();
    expect(live.hud.cursorInfos.at(-1)?.text).toBe(readyMessage);

    // Second click builds the ramp through SimActions.buildRoadLine (roadBuilt event, replan).
    handlePointerToolDown(to);
    for (let dx = 0; dx <= 2; dx += 1) {
      expect(live.sim.hasRoad(strip.x + dx, strip.y)).toBe(true);
    }
    expect(live.sim.state.money).toBe(moneyStart - expectedCost);
    expect(live.sim.state.buildSpend).toBe(buildSpendStart + expectedCost);
    expect(live.sim.roadVersion).toBe(roadVersionStart + 1);
    expect(live.sim.graphVersion).toBe(graphVersionStart + 1);
    expect(built).toHaveLength(1);
    expect(built[0].cost).toBe(expectedCost);
    expect(built[0].tiles).toEqual([from, tile(strip.x + 1, strip.y), to]);
    expect(live.hud.toasts.at(-1)).toEqual({
      text: `Built ramp for ${formatMoney(expectedCost)}.`,
      kind: 'info',
    });
    expect(status.textContent).toBe(`Built ramp for ${formatMoney(expectedCost)}.`);
    expect(status.classList.contains('invalid')).toBe(false);
    expect(roadPreview()).toBeNull();
    expect(live.renderer.buildPreviews.at(-1)).toEqual({ tiles: [], valid: true });
  });

  test('bridge mode previews the water gap cost and validity and builds the bridge through the live actions', () => {
    const live = setupLive();
    const strip = freeStrip(live.sim);
    setStripHeights(live.sim, strip, [1, 1, 1, 0, 0, 0, 1, 1, 1]);
    const from = tile(strip.x + 2, strip.y);
    const to = tile(strip.x + 6, strip.y);
    setRoad(live.sim, from);
    setRoad(live.sim, to);
    setTool('road');
    clickMode(live, 'bridge');

    const expectedCost = 150 + 60 * 3;
    const gapTiles = [tile(strip.x + 3, strip.y), tile(strip.x + 4, strip.y), tile(strip.x + 5, strip.y)];
    const moneyStart = live.sim.state.money;
    const buildSpendStart = live.sim.state.buildSpend;
    const graphVersionStart = live.sim.graphVersion;
    const status = statusEl(live.dom.roadModesEl);

    handlePointerToolDown(from);
    finishRoadPointer();
    setHoverTile(to);
    setPointerPosition(50, 70);
    updateHoverVisual();
    expect(live.renderer.buildPreviews.at(-1)).toEqual({ tiles: gapTiles, valid: true });
    expect(live.renderer.hover?.kind).toBe('good');
    expect(status.textContent).toBe(`Bridge ready: ${formatMoney(expectedCost)}`);
    expect(status.classList.contains('valid')).toBe(true);
    expect(roadPreview()?.valid).toBe(true);
    expect(live.hud.cursorInfos.at(-1)?.text).toBe(
      `Bridge ready: ${formatMoney(expectedCost)}. Click the end tile (or release) to build. Esc cancels.`,
    );

    live.hud.cursorInfos.length = 0;
    refreshPointerCursorInfo();
    expect(live.hud.cursorInfos.at(-1)?.text).toBe(
      `Bridge ready: ${formatMoney(expectedCost)}. Click the end tile (or release) to build. Esc cancels.`,
    );

    // A bridge end without a road is rejected before the click.
    setHoverTile(gapTiles[1]);
    updateHoverVisual();
    expect(live.renderer.buildPreviews.at(-1)).toEqual({ tiles: [], valid: false });
    expect(live.renderer.hover?.kind).toBe('bad');
    expect(status.textContent).toBe('Bridge ends need a road.');
    expect(status.classList.contains('invalid')).toBe(true);
    expect(live.hud.cursorInfos.at(-1)?.text).toBe('Bridge ends need a road.');

    // Back to the valid end tile and click to build.
    setHoverTile(to);
    updateHoverVisual();
    expect(status.textContent).toBe(`Bridge ready: ${formatMoney(expectedCost)}`);
    handlePointerToolDown(to);
    const bridgeState = live.sim.state.bridges;
    expect(bridgeState?.bridges).toHaveLength(1);
    expect(bridgeState?.bridges[0].from).toEqual(from);
    expect(bridgeState?.bridges[0].to).toEqual(to);
    expect(bridgeState?.bridges[0].cost).toBe(expectedCost);
    expect(live.sim.state.money).toBe(moneyStart - expectedCost);
    expect(live.sim.state.buildSpend).toBe(buildSpendStart + expectedCost);
    expect(live.sim.graphVersion).toBe(graphVersionStart + 1);
    expect(live.sim.hasRoad(gapTiles[0].x, gapTiles[0].y)).toBe(false);
    expect(live.hud.toasts.at(-1)).toEqual({
      text: `Built bridge for ${formatMoney(expectedCost)}.`,
      kind: 'info',
    });
    expect(status.textContent).toBe(`Built bridge for ${formatMoney(expectedCost)}.`);
    expect(status.classList.contains('invalid')).toBe(false);
    expect(roadPreview()).toBeNull();
  });

  test('tunnel mode previews the hill span cost and builds the tunnel on the keyboard cursor path', () => {
    const live = setupLive();
    const strip = freeStrip(live.sim);
    setStripHeights(live.sim, strip, [1, 1, 1, 3, 3, 3, 1, 1, 1]);
    const from = tile(strip.x + 2, strip.y);
    const to = tile(strip.x + 6, strip.y);
    setRoad(live.sim, from);
    setRoad(live.sim, to);
    setTool('road');
    clickMode(live, 'tunnel');

    const expectedCost = 500 + 150 * 3 + 100 * 3;
    const interiorTiles = [tile(strip.x + 3, strip.y), tile(strip.x + 4, strip.y), tile(strip.x + 5, strip.y)];
    const moneyStart = live.sim.state.money;
    const buildSpendStart = live.sim.state.buildSpend;
    const roadVersionStart = live.sim.roadVersion;
    const graphVersionStart = live.sim.graphVersion;
    const status = statusEl(live.dom.roadModesEl);

    // Without an anchor, tunnel portals are existing road tiles.
    setHoverTile(from);
    updateHoverVisual();
    expect(live.renderer.hover?.kind).toBe('good');
    setHoverTile(tile(strip.x, strip.y));
    updateHoverVisual();
    expect(live.renderer.hover?.kind).toBe('bad');

    // First keyboard pick anchors the portal; the second pick builds the span.
    const startResult = applyCursorTool(from);
    expect(startResult.ok).toBe(true);
    expect(startResult.message).toBe(
      'Start tile set. Move the tile cursor and press Enter or Space to build the road. Escape cancels.',
    );

    setHoverTile(to);
    updateHoverVisual();
    expect(live.renderer.buildPreviews.at(-1)).toEqual({ tiles: interiorTiles, valid: true });
    expect(live.renderer.hover?.kind).toBe('good');
    expect(status.textContent).toBe(`Tunnel ready: ${formatMoney(expectedCost)}`);
    expect(status.classList.contains('valid')).toBe(true);
    expect(roadPreview()?.message).toBe(
      `Tunnel ready: ${formatMoney(expectedCost)}. Click the end tile (or release) to build. Esc cancels.`,
    );

    // A portal without a road shows the invalid reason and no build happens.
    setHoverTile(interiorTiles[1]);
    updateHoverVisual();
    expect(live.renderer.buildPreviews.at(-1)).toEqual({ tiles: [], valid: false });
    expect(live.renderer.hover?.kind).toBe('bad');
    expect(status.textContent).toBe('Tunnel portals need a road.');
    expect(status.classList.contains('invalid')).toBe(true);

    // Back to the valid portal and commit with the second keyboard pick.
    setHoverTile(to);
    const built = applyCursorTool(to);
    expect(built.ok).toBe(true);
    expect(built.message).toBe(`Built tunnel for ${formatMoney(expectedCost)}.`);
    const tunnelState = live.sim.state.tunnels;
    expect(tunnelState?.tunnels).toHaveLength(1);
    expect(tunnelState?.tunnels[0].from).toEqual(from);
    expect(tunnelState?.tunnels[0].to).toEqual(to);
    expect(tunnelState?.tunnels[0].cost).toBe(expectedCost);
    expect(live.sim.state.money).toBe(moneyStart - expectedCost);
    expect(live.sim.state.buildSpend).toBe(buildSpendStart + expectedCost);
    expect(live.sim.roadVersion).toBe(roadVersionStart);
    expect(live.sim.graphVersion).toBe(graphVersionStart + 1);
    expect(live.hud.toasts.at(-1)).toEqual({
      text: `Built tunnel for ${formatMoney(expectedCost)}.`,
      kind: 'info',
    });
    expect(status.textContent).toBe(`Built tunnel for ${formatMoney(expectedCost)}.`);
    expect(roadPreview()).toBeNull();
  });

  test('straight Road and Remove keep their live flow, drag build and announcements', () => {
    const live = setupLive();
    const strip = freeStrip(live.sim);
    setTool('road');
    const from = tile(strip.x, strip.y);
    const mid = tile(strip.x + 1, strip.y);
    const to = tile(strip.x + 2, strip.y);
    const status = statusEl(live.dom.roadModesEl);
    const built: RoadBuiltPayload[] = [];
    live.actions.events.subscribe('roadBuilt', (event) => built.push(event.payload));
    const moneyStart = live.sim.state.money;

    // Click-click build: the existing straight road preview and message stay in the live path.
    handlePointerToolDown(from);
    finishRoadPointer();
    setHoverTile(to);
    setPointerPosition(10, 20);
    updateHoverVisual();
    const readyMessage = `Build 3 road tiles: ${formatMoney(3 * COSTS.roadPerTile)}. Click the end tile (or release) to build. Esc cancels.`;
    expect(live.renderer.buildPreviews.at(-1)).toEqual({ tiles: [from, mid, to], valid: true });
    expect(live.renderer.hover?.kind).toBe('good');
    expect(status.textContent).toBe(ROAD_TOOL_INFO.road.hint);
    expect(roadPreview()?.message).toBe(readyMessage);
    expect(live.hud.cursorInfos.at(-1)?.text).toBe(readyMessage);
    handlePointerToolDown(to);
    for (const tileCoord of [from, mid, to]) {
      expect(live.sim.hasRoad(tileCoord.x, tileCoord.y)).toBe(true);
    }
    expect(built).toHaveLength(1);
    expect(built[0].cost).toBe(3 * COSTS.roadPerTile);
    expect(live.sim.state.money).toBe(moneyStart - 3 * COSTS.roadPerTile);
    expect(live.hud.toasts.at(-1)).toEqual({
      text: `Built 3 road tiles for ${formatMoney(3 * COSTS.roadPerTile)}.`,
      kind: 'info',
    });
    expect(roadToolMode).toBe('road');

    // Drag build with a new strip of tiles.
    const dragFrom = tile(strip.x + 3, strip.y);
    const dragTo = tile(strip.x + 5, strip.y);
    handlePointerToolDown(dragFrom);
    updateHoverTileFromPointer(dragFrom);
    updateHoverTileFromPointer(dragTo);
    setPointerPosition(40, 50);
    finishRoadPointer();
    for (let dx = 3; dx <= 5; dx += 1) {
      expect(live.sim.hasRoad(strip.x + dx, strip.y)).toBe(true);
    }
    expect(built).toHaveLength(2);
    expect(live.hud.toasts.at(-1)).toEqual({
      text: `Built 3 road tiles for ${formatMoney(3 * COSTS.roadPerTile)}.`,
      kind: 'info',
    });
    expect(roadPreview()).toBeNull();

    // Remove mode keeps its own preview, message and toast.
    setRoadModeFromHud('remove');
    expect(live.hud.roadModes.at(-1)).toBe('remove');
    handlePointerToolDown(mid);
    finishRoadPointer();
    setHoverTile(to);
    setPointerPosition(15, 25);
    updateHoverVisual();
    expect(roadPreview()?.message).toBe('Remove 2 road tiles. Click the end tile (or release) to remove. Esc cancels.');
    expect(live.renderer.hover?.kind).toBe('good');
    handlePointerToolDown(to);
    expect(live.sim.hasRoad(mid.x, mid.y)).toBe(false);
    expect(live.sim.hasRoad(to.x, to.y)).toBe(false);
    expect(live.sim.hasRoad(from.x, from.y)).toBe(true);
    expect(live.hud.toasts.at(-1)).toEqual({ text: 'Road removed.', kind: 'info' });
    expect(roadMode).toBe('remove');
    expect(roadToolMode).toBe('road');
  });

  test('Escape cancels a pending span ghost and the tile cursor readout names the active mode', () => {
    const live = setupLive();
    const strip = freeStrip(live.sim);
    setStripHeights(live.sim, strip, [1, 1, 2, 1, 1, 1, 1, 1, 1]);
    live.cursorActive.value = true;
    setTool('road');
    clickMode(live, 'ramp');
    const from = tile(strip.x, strip.y);
    const to = tile(strip.x + 2, strip.y);
    const status = statusEl(live.dom.roadModesEl);
    const moneyStart = live.sim.state.money;

    handlePointerToolDown(from);
    finishRoadPointer();
    setHoverTile(to);
    setPointerPosition(30, 40);
    updateHoverVisual();
    expect(status.textContent).toBe(`Ramp ready: ${formatMoney(3 * COSTS.roadPerTile)}`);

    handleEscapeKey();
    expect(live.announced.at(-1)).toBe('Road line cancelled.');
    expect(roadPreview()).toBeNull();
    expect(live.renderer.buildPreviews.at(-1)).toEqual({ tiles: [], valid: true });
    expect(status.textContent).toBe(ROAD_TOOL_INFO.ramp.hint);
    expect(status.classList.contains('valid')).toBe(false);
    expect(live.sim.state.money).toBe(moneyStart);
    // The next click starts a new anchor instead of building from the cancelled one.
    handlePointerToolDown(to);
    finishRoadPointer();
    expect(live.sim.state.money).toBe(moneyStart);
    for (let dx = 0; dx <= 2; dx += 1) {
      expect(live.sim.hasRoad(strip.x + dx, strip.y)).toBe(false);
    }

    // The keyboard tile cursor readout shows the active road mode label.
    live.cursorActive.value = false;
    clickMode(live, 'bridge');
    setTileCursorActive(true);
    announceTileCursor();
    expect(live.dom.readoutEl.textContent).toContain('Road (bridge)');
    clickMode(live, 'tunnel');
    announceTileCursor();
    expect(live.dom.readoutEl.textContent).toContain('Road (tunnel)');
    clickMode(live, 'ramp');
    announceTileCursor();
    expect(live.dom.readoutEl.textContent).toContain('Road (ramp)');
    resetTileCursor();
  });
});
