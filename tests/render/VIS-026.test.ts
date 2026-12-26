import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { CameraRig } from '../../src/render/cameraRig';
import { TOP_DOWN_PITCH } from '../../src/render/core/cameraFollow';
import { tileCenterX, tileCenterZ } from '../../src/render/coords';
import {
  NetworkOverlayLayer,
  OVERLAY_KINDS,
  type FlowOverlayInput,
  type NetworkOverlayData,
  type OverlayMode,
} from '../../src/render/layers/overlays';
import {
  LIVE_OVERLAY_LABELS,
  LIVE_OVERLAY_ORDER,
  LiveViewController,
  LIVE_VIEW_HOTKEYS,
  isOverlayMode,
  nextOverlayMode,
  type LiveViewRenderer,
} from '../../src/render/liveView';
import { buyVehicle } from '../../src/sim/fleet/actions';
import { Simulation } from '../../src/sim/simulation';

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
}

interface FakeEvent {
  type: string;
  target: FakeElement | null;
}

class FakeElement {
  parent: FakeElement | null = null;
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: FakeEvent) => void }> = [];
  readonly classList = new FakeClassList(this);
  readonly ownerDocument: FakeDocument;

  constructor(readonly tagName: string, doc: FakeDocument) {
    this.ownerDocument = doc;
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }
  addEventListener(type: string, fn: (event: FakeEvent) => void): void {
    this.listeners.push({ type, fn });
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
  matches(selector: string): boolean {
    if (selector === '[data-live-action]') return this.dataset.liveAction !== undefined;
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    return this.tagName === selector.toUpperCase();
  }
  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
  }
  click(): void {
    const event: FakeEvent = { type: 'click', target: this };
    let node: FakeElement | null = this;
    while (node) {
      for (const listener of [...node.listeners]) {
        if (listener.type === 'click') listener.fn(event);
      }
      node = node.parent;
    }
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase(), this);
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

function allElements(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (node: FakeElement): void => {
    out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

class FakeRenderer implements LiveViewRenderer {
  readonly rig: CameraRig;
  readonly layer = new NetworkOverlayLayer({ visible: false });
  mode: OverlayMode = 'none';
  refreshCount = 0;
  lastFlow: FlowOverlayInput = undefined;

  constructor() {
    this.rig = new CameraRig(new THREE.PerspectiveCamera(45, 1.5, 0.1, 800));
    // Real Renderer.rebuildWorld sets bounds from the map size; tests use a large bound.
    this.rig.setBounds(200);
  }

  setOverlayMode(mode: OverlayMode): OverlayMode {
    this.mode = mode;
    this.layer.setMode(mode);
    this.layer.setVisible(mode !== 'none');
    return this.mode;
  }

  getOverlayMode(): OverlayMode {
    return this.mode;
  }

  refreshOverlays(sim: Simulation, flow?: FlowOverlayInput): NetworkOverlayData | null {
    this.refreshCount += 1;
    this.lastFlow = flow;
    if (this.mode === 'none') return null;
    return this.layer.update(sim, flow);
  }
}

function makeSim(): Simulation {
  const sim = Simulation.newGame(21);
  const size = sim.state.mapSize;
  sim.state.money = 1_000_000;
  sim.state.roads = new Array<boolean>(size * size).fill(false);
  return sim;
}

function addTruck(sim: Simulation): void {
  const size = sim.state.mapSize;
  sim.state.roads[2 * size + 2] = true;
  const res = sim.buyTruck(2, 2);
  expect(res.ok).toBe(true);
}

describe('VIS-026 overlay mode helpers', () => {
  test('cycles none, routes, flow, catchment and all', () => {
    const order: OverlayMode[] = [];
    let mode: OverlayMode = 'none';
    for (let i = 0; i < LIVE_OVERLAY_ORDER.length; i++) {
      order.push(mode);
      mode = nextOverlayMode(mode);
    }
    expect(order).toEqual(['none', 'routes', 'flow', 'catchment', 'all']);
    expect(nextOverlayMode('all')).toBe('none');
    expect(LIVE_OVERLAY_ORDER.length).toBe(5);
    expect(Object.keys(LIVE_OVERLAY_LABELS)).toEqual(['none', 'routes', 'flow', 'catchment', 'all']);
    expect(isOverlayMode('routes')).toBe(true);
    expect(isOverlayMode('bad')).toBe(false);
    expect(LIVE_VIEW_HOTKEYS.overlay).toBe('KeyU');
  });
});

describe('VIS-026 live overlays', () => {
  test('starts on none and switches every mode on the renderer and overlay layer', () => {
    const sim = makeSim();
    const renderer = new FakeRenderer();
    const controller = new LiveViewController({ sim, renderer });
    expect(controller.mode).toBe('none');
    expect(renderer.getOverlayMode()).toBe('none');
    expect(renderer.layer.visible).toBe(false);
    expect(renderer.refreshOverlays(sim)).toBeNull();

    expect(controller.cycleOverlay()).toBe('routes');
    expect(renderer.layer.visible).toBe(true);
    expect(renderer.layer.isKindVisible('routes')).toBe(true);
    expect(renderer.layer.isKindVisible('flow')).toBe(false);
    expect(renderer.layer.isKindVisible('catchment')).toBe(false);
    expect(renderer.layer.data).not.toBeNull();

    expect(controller.cycleOverlay()).toBe('flow');
    expect(renderer.layer.isKindVisible('flow')).toBe(true);
    expect(renderer.layer.isKindVisible('routes')).toBe(false);

    expect(controller.cycleOverlay()).toBe('catchment');
    expect(renderer.layer.isKindVisible('catchment')).toBe(true);
    expect(renderer.layer.isKindVisible('flow')).toBe(false);

    expect(controller.cycleOverlay()).toBe('all');
    for (const kind of OVERLAY_KINDS) expect(renderer.layer.isKindVisible(kind)).toBe(true);

    expect(controller.cycleOverlay()).toBe('none');
    expect(renderer.layer.visible).toBe(false);
    expect(renderer.refreshOverlays(sim)).toBeNull();
  });

  test('setOverlayMode accepts each mode and ignores invalid input', () => {
    const sim = makeSim();
    const renderer = new FakeRenderer();
    const notes: string[] = [];
    const controller = new LiveViewController({
      sim,
      renderer,
      onNotify: (text) => notes.push(text),
    });
    for (const mode of ['routes', 'flow', 'catchment', 'all', 'none'] as OverlayMode[]) {
      expect(controller.setOverlayMode(mode)).toBe(mode);
      expect(renderer.getOverlayMode()).toBe(mode);
    }
    expect(notes[notes.length - 1]).toContain('None');
    expect(controller.setOverlayMode('bogus' as OverlayMode)).toBe('none');
    expect(renderer.refreshCount).toBeGreaterThan(0);
  });

  test('live HUD overview panel has buttons for every overlay mode and switches on click', () => {
    const sim = makeSim();
    const renderer = new FakeRenderer();
    const controller = new LiveViewController({ sim, renderer });
    const doc = new FakeDocument();
    const root = doc.createElement('div') as unknown as HTMLElement;
    controller.mountPanel(root);
    const fakeRoot = root as unknown as FakeElement;
    const buttons = allElements(fakeRoot).filter((el) => el.dataset.liveAction !== undefined);
    const actions = buttons.map((el) => el.dataset.liveAction);
    for (const mode of LIVE_OVERLAY_ORDER) expect(actions).toContain(`overlay:${mode}`);
    expect(actions).toContain('camera:topdown');
    expect(actions).toContain('camera:orbit');
    expect(actions).toContain('follow:stop');
    const flowButton = buttons.find((el) => el.dataset.liveAction === 'overlay:flow');
    expect(flowButton).toBeDefined();
    flowButton?.click();
    expect(controller.mode).toBe('flow');
    expect(renderer.mode).toBe('flow');
    const allButton = allElements(fakeRoot).find((el) => el.dataset.liveAction === 'overlay:all');
    allButton?.click();
    expect(controller.mode).toBe('all');
    const noneButton = allElements(fakeRoot).find((el) => el.dataset.liveAction === 'overlay:none');
    noneButton?.click();
    expect(controller.mode).toBe('none');
  });
});

describe('VIS-026 camera follow and top-down', () => {
  test('follow selected legacy truck and stop cleanly', () => {
    const sim = makeSim();
    addTruck(sim);
    const renderer = new FakeRenderer();
    const notes: string[] = [];
    const controller = new LiveViewController({ sim, renderer, onNotify: (text) => notes.push(text) });
    expect(controller.following).toBe(false);
    expect(controller.toggleFollowSelected()).toBe(true);
    expect(controller.following).toBe(true);
    expect(controller.followVehicleId).toBeNull();
    controller.update(0.016, new Set());
    const target = renderer.rig.target;
    expect(Math.abs(target.x - tileCenterX(2, sim.state.mapSize))).toBeLessThan(0.001);
    expect(Math.abs(target.z - tileCenterZ(2, sim.state.mapSize))).toBeLessThan(0.001);
    expect(notes.some((note) => note.startsWith('Following'))).toBe(true);
    controller.stopFollow();
    expect(controller.following).toBe(false);
    expect(controller.followVehicleId).toBeNull();
  });

  test('follows a selected fleet vehicle by ID', () => {
    const sim = makeSim();
    const size = sim.state.mapSize;
    sim.state.depots.push({ id: 1, tile: { x: 4, y: 4 }, orientation: 1 });
    sim.state.roads[4 * size + 5] = true;
    const bought = buyVehicle(sim.state, { transport: 'truck', typeId: 'small_truck', depotId: 1 });
    expect(bought.ok).toBe(true);
    const vehicle = sim.state.vehicles[sim.state.vehicles.length - 1] as { id: number; name: string; tile: { x: number; y: number } };
    const renderer = new FakeRenderer();
    const controller = new LiveViewController({ sim, renderer });
    controller.selectVehicle(vehicle.id);
    expect(controller.following).toBe(true);
    expect(controller.followVehicleId).toBe(vehicle.id);
    controller.update(0.016, new Set());
    expect(Math.abs(renderer.rig.target.x - tileCenterX(vehicle.tile.x, size))).toBeLessThan(0.001);
    expect(Math.abs(renderer.rig.target.z - tileCenterZ(vehicle.tile.y, size))).toBeLessThan(0.001);
    controller.selectVehicle(99999);
    expect(controller.following).toBe(true);
    expect(controller.followVehicleId).toBe(vehicle.id);
  });

  test('top-down locks yaw and pitch, ignores orbit, keeps pan and zoom, and restores orbit', () => {
    const sim = makeSim();
    const renderer = new FakeRenderer();
    const controller = new LiveViewController({ sim, renderer });
    renderer.rig.yaw = 0.7;
    renderer.rig.pitch = 0.8;
    expect(controller.toggleTopDown()).toBe('topDown');
    expect(controller.isTopDown).toBe(true);
    expect(renderer.rig.yaw).toBe(0);
    expect(renderer.rig.pitch).toBeCloseTo(TOP_DOWN_PITCH, 6);
    expect(controller.orbitBy(120, 60)).toBe(false);
    expect(renderer.rig.yaw).toBe(0);
    expect(renderer.rig.pitch).toBeCloseTo(TOP_DOWN_PITCH, 6);
    const x0 = renderer.rig.target.x;
    expect(controller.panByPixels(40, 0, 800)).toBe(true);
    expect(renderer.rig.target.x).not.toBe(x0);
    const d0 = renderer.rig.distance;
    expect(controller.zoomBy(-100)).toBe(true);
    expect(renderer.rig.distance).not.toBe(d0);
    controller.update(0.016, new Set(['KeyQ', 'KeyW', 'KeyD']));
    expect(renderer.rig.yaw).toBe(0);
    expect(renderer.rig.pitch).toBeCloseTo(TOP_DOWN_PITCH, 6);
    expect(controller.toggleTopDown()).toBe('orbit');
    expect(controller.isTopDown).toBe(false);
    expect(renderer.rig.yaw).toBe(0.7);
    expect(renderer.rig.pitch).toBe(0.8);
  });

  test('orbit works freely around a followed truck and zoom stays free', () => {
    const sim = makeSim();
    addTruck(sim);
    const renderer = new FakeRenderer();
    const controller = new LiveViewController({ sim, renderer });
    expect(controller.toggleFollowSelected()).toBe(true);
    const yaw0 = renderer.rig.yaw;
    expect(controller.orbitBy(50, 0)).toBe(true);
    expect(renderer.rig.yaw).not.toBe(yaw0);
    const d0 = renderer.rig.distance;
    expect(controller.zoomBy(120)).toBe(true);
    expect(renderer.rig.distance).not.toBe(d0);
  });

  test('isometric exits top-down and toggles the rig angle; pan releases follow', () => {
    const sim = makeSim();
    addTruck(sim);
    const renderer = new FakeRenderer();
    const controller = new LiveViewController({ sim, renderer });
    controller.toggleTopDown();
    controller.toggleIsometric();
    expect(controller.isTopDown).toBe(false);
    expect(renderer.rig.pitch).toBeCloseTo(Math.atan(1 / Math.SQRT2), 6);
    expect(controller.toggleFollowSelected()).toBe(true);
    expect(controller.following).toBe(true);
    expect(controller.panByPixels(10, 10, 800)).toBe(true);
    expect(controller.following).toBe(false);
  });
});

describe('VIS-026 wiring in renderer and main', () => {
  test('renderer owns the network overlay layer and mode switch', () => {
    const source = read('../../src/render/renderer.ts');
    expect(source).toContain("import {\n  NetworkOverlayLayer,");
    expect(source).toContain('readonly networkOverlays = new NetworkOverlayLayer({ visible: false })');
    expect(source).toContain('this.scene.add(this.networkOverlays.group)');
    expect(source).toContain('setOverlayMode(mode: OverlayMode): OverlayMode');
    expect(source).toContain('refreshOverlays(sim: Simulation, flow?: FlowOverlayInput)');
  });

  test('main wires live overlays, view panel controls and camera hotkeys', () => {
    const source = readMainWithWiring();
    expect(source).toContain("import { LiveViewController } from './render/liveView'");
    expect(source).toContain('liveView = new LiveViewController({');
    expect(source).toContain("hudShell.registerPanel('view'");
    expect(source).toContain('liveView?.mountPanel(liveViewHost)');
    expect(source).toContain('mountOverviewPanel(body');
    expect(source).toContain('mountOverviewMap(overviewHost');
    expect(source).toContain('createMinimapController');
    expect(source).toContain('createMapModesPanel');
    expect(source).toContain('modes.syncFromOverlay(liveView.mode)');
    expect(source).toContain('rig.setTarget(tileCenterX(tile.x, size), tileCenterZ(tile.y, size))');
    expect(source).toContain('refreshOverviewPanel();');
    expect(source).toContain("case 'KeyU':\n      liveView?.cycleOverlay();");
    expect(source).toContain("case 'KeyC':\n      liveView?.toggleTopDown();");
    expect(source).toContain("case 'KeyH':\n      liveView?.toggleFollowSelected();");
    expect(source).toContain('liveView.orbitBy(dx, dy)');
    expect(source).toContain('liveView.panByPixels(dx, dy, window.innerHeight)');
    expect(source).toContain('liveView.zoomBy(zoomDelta)');
    expect(source).toContain('liveView.toggleIsometric()');
    expect(source).toContain('startFrameLoop({');
    expect(source).toContain('liveView.update(dt, keys)');
    expect(source).toContain('liveView?.handleWorldReset()');
    expect(source).toContain('U cycles overlays, C toggles top-down, H follows the selected vehicle');
  });
});
